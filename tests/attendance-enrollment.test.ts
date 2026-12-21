import { randomBytes, randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { expect, test } from 'vitest-runner'
import {
  attendanceEnrollmentPath,
  attendanceEnrollmentSchema,
  type AttendanceEnrollment,
} from '../shared/attendanceEnrollment'
import { createIdentity } from './integration-identity'
import { startNodeIntegrationServer } from './integration-server'
import { startRustBackend } from './rust-backend-server'

const database = process.env.TEST_RAILWAY_DATABASE_URL
const binary = process.env.TEST_RUST_SYNC_BINARY
const integration = database ? test : test.skip
const date = '2026-10-10'
const timestamp = (ahead = 0) => new Date(Date.now() + ahead).toISOString()
const attempt = (courseId: string, studentId: string): AttendanceEnrollment => ({
  courseId,
  studentId,
  attendance: { id: randomUUID(), date, clientTime: timestamp(10_000) },
})

test('enrollment accepts a date and stable event identity with no implicit record edits', () => {
  const body = attempt(randomUUID(), randomUUID())
  expect(attendanceEnrollmentSchema.parse(body)).toEqual(body)
  expect(attendanceEnrollmentSchema.safeParse({ ...body, active: true }).success).toBe(false)
  for (const attendance of [
    { ...body.attendance, date: '2026-02-29' },
    { ...body.attendance, clientTime: '0000-01-01T00:00:00Z' },
    { ...body.attendance, status: 'excused' },
  ]) {
    expect(attendanceEnrollmentSchema.safeParse({ ...body, attendance }).success).toBe(false)
  }
})

integration(
  'attendance enrollment commits and replays across runtimes and rolls back conflicts',
  async () => {
    if (!database) throw new Error('A migrated, disposable PostgreSQL database is required')
    const pool = new Pool({ connectionString: database })
    const secret = randomBytes(32).toString('hex')
    const password = 'synthetic-attendance-enrollment-password'
    const teachers = [randomUUID(), randomUUID(), randomUUID()]
    const users: string[] = []
    const courses = [randomUUID(), randomUUID()]
    const [course, closedCourse] = courses
    const students = Array.from({ length: 5 }, () => randomUUID())
    const [fresh, returning, stale, inactive, concurrent] = students
    const servers: { close: () => Promise<void> }[] = []
    try {
      const node = await startNodeIntegrationServer(database, secret).catch((cause) => {
        throw new Error('Node attendance fixture failed to start', { cause })
      })
      servers.push(node)
      const rust = binary
        ? await startRustBackend(binary, database, node.origin, secret)
        : undefined
      if (rust) servers.push(rust)
      const endpoints = rust ? [node.origin, rust.origin] : [node.origin]
      const credentials: Record<string, string>[] = []
      for (const [index, teacher] of teachers.entries()) {
        const role = index === 2 ? 'teacher' : 'administrator'
        const name = `Synthetic enrollment ${role} ${index}`
        const phone = `+1202555016${index}`
        const user = await createIdentity(pool, name, password)
        users.push(user)
        await pool.query(
          "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1,$2,$3,'read_write')",
          [teacher, user, name],
        )
        await pool.query(
          'INSERT INTO app_accounts (auth_user_id,role,teacher_id,verified_phone) VALUES ($1,$2,$3,$4)',
          [user, role, teacher, phone],
        )
        const signedIn = await fetch(`${node.origin}/api/auth/sign-in/phone`, {
          method: 'POST',
          headers: { origin: node.origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone, password }),
        })
        expect(signedIn.status).toBe(200)
        const cookie = signedIn.headers
          .getSetCookie()
          .map((value) => value.split(';')[0])
          .join('; ')
        credentials.push({ origin: node.origin, cookie, 'X-User-Id': user })
      }
      const [admin, secondAdmin, teacher] = credentials
      for (const [index, id] of courses.entries()) {
        await pool.query("INSERT INTO courses (id,name,open) VALUES ($1,'Synthetic course',$2)", [
          id,
          index === 0,
        ])
      }
      for (const student of students) {
        await pool.query(
          "INSERT INTO students (id,name,group_name,active,teacher_id) VALUES ($1,'Synthetic learner','Roster level',$2,$3)",
          [student, student !== inactive, teachers[2]],
        )
      }
      const returningMembership = randomUUID()
      const staleMembership = randomUUID()
      const decision = {
        requestId: randomUUID(),
        result: 'pass',
        note: 'Synthetic decision',
        actor: users[0],
        at: timestamp(),
      }
      for (const [student, id] of [
        [returning, returningMembership],
        [stale, staleMembership],
      ]) {
        await pool.query(
          `INSERT INTO course_enrollments
         (id,course_id,student_id,level,active,teacher_id,practical,theory,notes,handbook_received,grade_decisions)
         VALUES ($1,$2,$3,'',false,$4,76,88,'Synthetic grade note',true,$5)`,
          [id, course, student, teachers[2], JSON.stringify([decision])],
        )
      }
      const seedPresent = async (
        studentId: string,
        enrollmentId: string,
        date: string,
        time: string,
      ) => {
        const id = randomUUID()
        await pool.query(
          `INSERT INTO events (id,teacher_id,student_id,actor,client_time,edit_time,payload,enrollment_id)
         VALUES ($1,$2,$3,'Synthetic enrollment administrator 0',$4,$4,$5,$6)`,
          [
            id,
            teachers[0],
            studentId,
            time,
            {
              kind: 'attendance',
              studentId,
              enrollmentId,
              date,
              status: 'present',
            },
            enrollmentId,
          ],
        )
        return id
      }
      const earlierMark = await seedPresent(
        returning,
        returningMembership,
        '2026-10-09',
        timestamp(),
      )
      const newerMark = await seedPresent(stale, staleMembership, date, timestamp(60_000))

      async function post(endpoint: string, body: AttendanceEnrollment, principal = admin) {
        return fetch(`${endpoint}${attendanceEnrollmentPath}`, {
          method: 'POST',
          headers: { ...principal, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        }).catch((cause) => {
          throw new Error('Attendance enrollment request failed', { cause })
        })
      }
      const events = async (student: string) =>
        (
          await pool.query(
            `SELECT id, wartaq_event_payload(payload,payload_packed,student_id,enrollment_id) AS payload
         FROM events WHERE student_id=$1 ORDER BY sequence`,
            [student],
          )
        ).rows
      const membership = async (student: string) =>
        (
          await pool.query(
            `SELECT id, active, level, teacher_id, practical::float8, theory::float8, notes, handbook_received, grade_decisions
         FROM course_enrollments WHERE course_id=$1 AND student_id=$2`,
            [course, student],
          )
        ).rows[0]
      const first = endpoints[0]
      const second = endpoints.at(-1) ?? first

      for (const endpoint of endpoints) {
        expect((await post(endpoint, attempt(course, fresh), teacher)).status).toBe(403)
        expect((await post(endpoint, attempt(closedCourse, fresh))).status).toBe(409)
        expect((await post(endpoint, attempt(course, stale))).status).toBe(409)
      }
      expect(await membership(stale)).toMatchObject({ active: false, id: staleMembership })
      expect((await events(stale)).map(({ id }) => id)).toEqual([newerMark])
      expect(await membership(fresh)).toBeUndefined()
      expect(await events(fresh)).toEqual([])

      const legacy = attempt(course, inactive)
      expect((await post(second, legacy)).status).toBe(200)
      expect(await membership(inactive)).toMatchObject({ active: true })
      expect((await events(inactive)).map(({ id }) => id)).toEqual([legacy.attendance.id])

      const initial = attempt(course, fresh)
      expect(await (await post(first, initial)).json()).toEqual({ saved: true })
      expect(await (await post(second, initial)).json()).toEqual({ saved: true })
      expect(await membership(fresh)).toMatchObject({ active: true, level: 'Roster level' })
      expect((await events(fresh)).map(({ id }) => id)).toEqual([initial.attendance.id])
      const collision = { ...initial, attendance: { ...initial.attendance, date: '2026-10-11' } }
      expect((await post(second, collision)).status).toBe(409)
      expect((await post(first, attempt(course, fresh))).status).toBe(409)

      const reactivation = attempt(course, returning)
      expect(await (await post(second, reactivation)).json()).toEqual({ saved: true })
      expect(await membership(returning)).toEqual({
        id: returningMembership,
        active: true,
        level: '',
        teacher_id: teachers[2],
        practical: 76,
        theory: 88,
        notes: 'Synthetic grade note',
        handbook_received: true,
        grade_decisions: [decision],
      })
      const recorded = await events(returning)
      expect(recorded.map(({ id }) => id)).toEqual([earlierMark, reactivation.attendance.id])
      expect(recorded[1].payload).toMatchObject({
        kind: 'attendance',
        date,
        status: 'present',
        enrollmentId: returningMembership,
      })

      const withdrawal = await fetch(`${first}/api/admin/enrollments/membership`, {
        method: 'POST',
        headers: {
          ...admin,
          'Content-Type': 'application/json',
          'X-Edit-Time': timestamp(25_000),
          'X-Edit-Id': randomUUID(),
        },
        body: JSON.stringify({
          courseId: course,
          studentId: returning,
          id: returningMembership,
          active: false,
        }),
      })
      expect(withdrawal.status).toBe(200)
      expect(await (await post(first, reactivation)).json()).toEqual({ saved: true })
      expect(await membership(returning)).toMatchObject({ active: false, id: returningMembership })
      expect(await events(returning)).toEqual(recorded)

      const responses = await Promise.all([
        post(first, attempt(course, concurrent)),
        post(second, attempt(course, concurrent), secondAdmin),
      ])
      expect(responses.map(({ status }) => status).sort()).toEqual([200, 409])
      expect(await events(concurrent)).toHaveLength(1)
    } finally {
      await Promise.all(servers.map((server) => server.close()))
      await pool.query('DELETE FROM events WHERE student_id=ANY($1::uuid[])', [students])
      await pool.query('DELETE FROM course_enrollments WHERE course_id=ANY($1::uuid[])', [courses])
      await pool.query('DELETE FROM courses WHERE id=ANY($1::uuid[])', [courses])
      await pool.query('DELETE FROM students WHERE id=ANY($1::uuid[])', [students])
      await pool.query('DELETE FROM app_accounts WHERE auth_user_id=ANY($1::text[])', [users])
      await pool.query('DELETE FROM teachers WHERE id=ANY($1::uuid[])', [teachers])
      await pool.query('DELETE FROM neon_auth."user" WHERE id=ANY($1::uuid[])', [users])
      await pool.end()
    }
  },
  60_000,
)
