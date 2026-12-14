import { readdir, readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { expect, test } from 'vitest-runner'
import { createHandler } from '../functions/notebook-service'
import { neonAdminBoardSchema } from '../shared/neon'

const databaseUrl = process.env.TEST_STUDENT_NAMES_DATABASE_URL
const integration = databaseUrl ? test : test.skip

integration(
  'registration checks the full register and serializes concurrent creates',
  async () => {
    const pool = new Pool({ connectionString: databaseUrl })
    const [admin, legacy, existing, course, enrollment, student] = Array.from({ length: 6 }, () =>
      crypto.randomUUID(),
    )
    const label = student.slice(0, 8)
    const inviteRequest = crypto.randomUUID()
    const handler = createHandler(pool, async () => admin, ['https://identity.example'])
    const call = (path: string, body: unknown) =>
      handler(
        new Request(`https://identity.example${path}`, {
          method: 'POST',
          headers: {
            authorization: 'Bearer fixture',
            origin: 'https://identity.example',
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
        }),
      )
    const rosterPath = '/api/admin/students'
    const coursePath = '/api/admin/students/enroll'
    const invitePath = '/api/admin/accounts/invite'
    const newStudent = {
      studentId: student,
      firstName: '  mArY\u00a0  jane ',
      lastName: label,
      teacherId: null,
      group: '',
      active: true,
    }
    const expectConflict = async (response: Response, error: string) => {
      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({ error })
    }

    try {
      for (const directory of ['railway', 'neon']) {
        for (const file of (await readdir(directory))
          .filter((file) => file.endsWith('.sql'))
          .sort()) {
          await pool.query((await readFile(`${directory}/${file}`, 'utf8')).replace(/^\uFEFF/, ''))
        }
      }
      await pool.query(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid, $1, 'Synthetic administrator', 'read_write')",
        [admin],
      )
      await pool.query(
        "INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1::text, 'administrator', $1::uuid)",
        [admin],
      )
      await pool.query('INSERT INTO students (id, name, active) VALUES ($1, $2, false)', [
        legacy,
        `Mary Jane ${label}`,
      ])
      await pool.query(
        'INSERT INTO students (id, name, first_name, last_name, father_name, birth_year) VALUES ($1, $2, $3, $4, $5, $6)',
        [existing, `Mary Jane ${label}`, 'Mary Jane', label, 'Álex Luis', 2009],
      )
      await pool.query("INSERT INTO courses (id, name) VALUES ($1, 'Synthetic course')", [course])

      await expectConflict(await call(rosterPath, newStudent), 'student_father_name_required')
      await expectConflict(
        await call(rosterPath, { ...newStudent, fatherName: ' áLEX\t luis ' }),
        'student_birth_year_required',
      )
      const qualified = { ...newStudent, fatherName: ' áLEX  luis ', birthYear: 2009 }
      const combined = { student: qualified, enrollment: { id: enrollment, courseId: course } }
      await expectConflict(await call(coursePath, combined), 'student_duplicate')
      expect(
        (await pool.query('SELECT id FROM course_enrollments WHERE id = $1', [enrollment]))
          .rowCount,
      ).toBe(0)
      qualified.birthYear = 2010
      expect((await call(coursePath, combined)).status).toBe(200)
      expect((await call(coursePath, combined)).status).toBe(200)
      const edited = await call(rosterPath, newStudent)
      expect(edited.status).toBe(200)
      expect(neonAdminBoardSchema.parse(await edited.json()).students).toContainEqual(
        expect.objectContaining({ studentId: student, fatherName: 'áLEX  luis', birthYear: 2010 }),
      )

      const newName = { firstName: 'Concurrent', lastName: label }
      const invite = {
        requestId: inviteRequest,
        people: [{ ...newName, phone: '+19955550172', phoneConfirmed: true, role: 'student' }],
      }
      const race = await Promise.all([
        call(rosterPath, { ...newStudent, ...newName, studentId: enrollment }),
        call(invitePath, invite),
      ])
      expect(race.map((response) => response.status).sort()).toEqual([200, 409])
      const failed = race.find((response) => response.status === 409)
      expect(failed).toBeDefined()
      if (failed) await expectConflict(failed, 'student_father_name_required')
      const duplicateInvite = {
        requestId: crypto.randomUUID(),
        people: [
          { ...invite.people[0], firstName: 'Mary Jane', fatherName: 'Álex Luis', birthYear: 2009 },
        ],
      }
      await expectConflict(await call(invitePath, duplicateInvite), 'student_duplicate')
      expect(
        (await pool.query('SELECT id FROM students WHERE name = $1', [`Concurrent ${label}`]))
          .rowCount,
      ).toBe(1)
    } finally {
      await pool.query('DELETE FROM course_enrollments WHERE course_id = $1', [course])
      await pool.query('DELETE FROM courses WHERE id = $1', [course])
      const invitations = await pool.query(
        'DELETE FROM app_accounts WHERE invitation_request_id = $1 RETURNING auth_user_id, student_id',
        [inviteRequest],
      )
      await pool.query('DELETE FROM neon_auth."user" WHERE id = ANY($1::uuid[])', [
        invitations.rows.map(({ auth_user_id }) => auth_user_id),
      ])
      await pool.query('DELETE FROM students WHERE id = ANY($1::uuid[])', [
        [
          legacy,
          existing,
          student,
          enrollment,
          ...invitations.rows.map(({ student_id }) => student_id),
        ],
      ])
      await pool.query('DELETE FROM app_accounts WHERE auth_user_id = $1', [admin])
      await pool.query('DELETE FROM teachers WHERE id = $1', [admin])
      await pool.end()
    }
  },
  30_000,
)
