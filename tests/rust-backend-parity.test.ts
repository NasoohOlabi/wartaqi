import { expect, test } from 'vitest-runner'
import { createHash, randomBytes } from 'node:crypto'
import { Pool } from 'pg'
import { z } from 'zod'
import { neonSnapshotSchema } from '../shared/neon'
import { createIdentity } from './integration-identity'
import { startIntegrationServer } from './integration-server'
import { startRustBackend } from './rust-backend-server'

const databaseUrl = process.env.TEST_RAILWAY_DATABASE_URL
const binary = process.env.TEST_RUST_SYNC_BINARY
const parity = databaseUrl && binary ? test : test.skip

parity(
  'Rust and Node return identical role-scoped reads and write outcomes',
  async () => {
    if (!databaseUrl || !binary)
      throw new Error('A disposable database and Rust binary are required')
    const pool = new Pool({ connectionString: databaseUrl })
    let node: Awaited<ReturnType<typeof startIntegrationServer>> | undefined
    let rust: Awaited<ReturnType<typeof startRustBackend>> | undefined
    const uuid = () => crypto.randomUUID()
    const teacherId = uuid()
    const adminId = uuid()
    const studentId = uuid()
    const historicalId = uuid()
    const createdStudentIds = [uuid(), uuid()]
    const courseIds = Array.from({ length: 3 }, uuid)
    const enrollmentIds = Array.from({ length: 3 }, uuid)
    const users: string[] = []
    const receipts: string[] = []
    const telegramGrants: string[] = []
    const trace = randomBytes(9).toString('base64url')
    const password = 'synthetic-parity-password'
    try {
      const secret = randomBytes(32).toString('hex')
      const telegramWorkerSecret = randomBytes(32).toString('hex')
      node = await startIntegrationServer(databaseUrl, secret, telegramWorkerSecret)
      const { origin } = node
      rust = await startRustBackend(
        binary,
        databaseUrl,
        origin,
        secret,
        origin,
        telegramWorkerSecret,
      )
      const endpoints = [origin, rust.origin]
      for (const [role, id, phone] of [
        ['teacher', teacherId, '+12025550181'],
        ['administrator', adminId, '+12025550182'],
        ['student', studentId, '+12025550183'],
      ]) {
        const user = await createIdentity(pool, `Synthetic ${role}`, password)
        users.push(user)
        if (role === 'student') {
          await pool.query(
            "INSERT INTO students (id, teacher_id, name, group_name, active) VALUES ($1,$2,'Synthetic learner','Roster level',false)",
            [id, teacherId],
          )
        } else {
          await pool.query(
            "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1,$2,$3,'read_write')",
            [id, user, `Synthetic ${role}`],
          )
        }
        await pool.query(
          'INSERT INTO app_accounts (auth_user_id, role, teacher_id, student_id, verified_phone) VALUES ($1,$2,$3,$4,$5)',
          [user, role, role === 'student' ? null : id, role === 'student' ? id : null, phone],
        )
      }
      await pool.query(
        "INSERT INTO students (id,name,active) VALUES ($1,'Historical learner',false)",
        [historicalId],
      )
      for (const [index, name] of ['algebra', 'Álgebra', 'العربية'].entries()) {
        await pool.query('INSERT INTO courses (id,name) VALUES ($1,$2)', [courseIds[index], name])
        await pool.query(
          "INSERT INTO course_enrollments (id,course_id,student_id,level,practical,theory,notes,active) VALUES ($1,$2,$3,'',95,87.5,'Private grade note',$4)",
          [enrollmentIds[index], courseIds[index], studentId, index !== 2],
        )
      }
      const date = '2026-11-20'
      const early = uuid()
      const mark = (status: string | null, enrollmentId: string) => ({
        kind: 'attendance',
        studentId,
        date,
        status,
        enrollmentId,
      })
      const events = [
        { id: early, enrollment: enrollmentIds[0], payload: mark('early', enrollmentIds[0]) },
        { id: uuid(), enrollment: enrollmentIds[0], payload: mark(null, enrollmentIds[0]) },
        { id: uuid(), enrollment: enrollmentIds[1], payload: mark('excused', enrollmentIds[1]) },
        {
          id: uuid(),
          enrollment: null,
          payload: {
            kind: 'note',
            studentId,
            date,
            text: 'Private notebook note',
            tags: ['synthetic'],
          },
        },
      ]
      for (const { id, enrollment, payload } of events) {
        await pool.query(
          "INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload,enrollment_id) VALUES ($1,$2,$3,'Synthetic teacher','2026-11-20T06:05:04.123456Z',$4,$5)",
          [id, teacherId, studentId, payload, enrollment],
        )
      }

      const signIn = async (phone: string, userId: string, endpoint = origin) => {
        const response = await fetch(`${endpoint}/api/auth/sign-in/phone`, {
          method: 'POST',
          headers: { origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone, password }),
        })
        expect(response.status).toBe(200)
        const cookie = response.headers
          .getSetCookie()
          .map((item) => item.split(';')[0])
          .join('; ')
        return { origin, cookie, 'x-user-id': userId }
      }
      const teacher = await signIn('+12025550181', users[0])
      const admin = await signIn('+12025550182', users[1])
      const student = await signIn('+12025550183', users[2])
      // Conditional reads still check the current session, role and snapshot before 304.
      for (const [path, principal] of [
        ['/api/notebook', teacher],
        ['/api/admin', admin],
        ['/api/student/attendance', student],
      ] as const) {
        const first = await fetch(`${rust.origin}${path}`, { headers: principal })
        expect(first.status).toBe(200)
        const tag = first.headers.get('etag')
        expect(tag).toMatch(/^W\/"[a-f0-9]+"$/)
        if (!tag) throw new Error('Missing validator')
        const me = await fetch(`${rust.origin}/api/me`, { headers: principal })
        expect(me.status).toBe(200)
        expect(me.headers.get('etag')).toBeNull()
        const conditional = { ...principal, 'if-none-match': tag }
        expect((await fetch(`${rust.origin}${path}`, { headers: conditional })).status).toBe(304)
        expect(
          (
            await fetch(`${rust.origin}${path}`, {
              headers: {
                ...conditional,
                'x-user-id': users[1] === principal['x-user-id'] ? users[0] : users[1],
              },
            })
          ).status,
        ).toBe(401)
        await pool.query('UPDATE students SET name = name WHERE id = $1', [studentId])
        expect((await fetch(`${rust.origin}${path}`, { headers: conditional })).status).toBe(200)
        await pool.query('UPDATE app_accounts SET active = false WHERE auth_user_id = $1', [
          principal['x-user-id'],
        ])
        expect((await fetch(`${rust.origin}${path}`, { headers: conditional })).status).toBe(403)
        await pool.query('UPDATE app_accounts SET active = true WHERE auth_user_id = $1', [
          principal['x-user-id'],
        ])
      }
      const notebookUrl = `${rust.origin}/api/notebook`
      const teacherFirst = await fetch(notebookUrl, { headers: teacher })
      const teacherTag = teacherFirst.headers.get('etag')
      if (!teacherTag) throw new Error('Missing teacher validator')
      const teacherSnapshot = neonSnapshotSchema.parse(await teacherFirst.json())
      const gzipTeacher = { ...teacher, 'accept-encoding': 'gzip' }
      const identityTeacher = { ...teacher, 'accept-encoding': 'identity' }
      const [gzipA, gzipB, identity, administrator] = await Promise.all(
        [gzipTeacher, gzipTeacher, identityTeacher, admin].map((headers) =>
          fetch(notebookUrl, { headers }),
        ),
      )
      for (const response of [gzipA, gzipB, identity]) {
        expect(response.status).toBe(200)
        expect(neonSnapshotSchema.parse(await response.json())).toEqual(teacherSnapshot)
      }
      expect(gzipA.headers.get('content-encoding')).toBe('gzip')
      expect(gzipB.headers.get('content-encoding')).toBe('gzip')
      expect(identity.headers.get('content-encoding')).toBeNull()
      expect(administrator.status).toBe(200)
      expect(neonSnapshotSchema.parse(await administrator.json()).teacher.role).toBe(
        'administrator',
      )
      expect(
        (
          await fetch(notebookUrl, {
            headers: { ...admin, 'if-none-match': teacherTag },
          })
        ).status,
      ).toBe(200)
      const same = async (path: string, status: number, init?: RequestInit) => {
        const [baseline, candidate] = await Promise.all(
          endpoints.map((url) => fetch(`${url}${path}`, init)),
        )
        expect(baseline.status).toBe(status)
        expect(candidate.status).toBe(status)
        for (const header of [
          'content-type',
          'access-control-allow-origin',
          'vary',
          'cache-control',
        ]) {
          if (header === 'content-type') {
            // The Node reference omits the UTF-8 parameter the old web image sent.
            const jsonType = (value: string | null) =>
              value?.replace(/^application\/json\s*;\s*charset=utf-8$/i, 'application/json')
            expect(jsonType(candidate.headers.get(header))).toBe(
              jsonType(baseline.headers.get(header)),
            )
            continue
          }
          if (
            header === 'vary' &&
            status === 200 &&
            ['/api/notebook', '/api/admin', '/api/student/attendance'].includes(path)
          ) {
            const variants = (value: string | null) =>
              value
                ?.toLowerCase()
                .split(',')
                .map((token) => token.trim()) ?? []
            expect(new Set(variants(candidate.headers.get(header)))).toEqual(
              new Set([...variants(baseline.headers.get(header)), 'accept-encoding']),
            )
            continue
          }
          expect(candidate.headers.get(header)).toBe(
            header === 'cache-control' &&
              status === 200 &&
              ['/api/notebook', '/api/admin', '/api/student/attendance'].includes(path)
              ? 'private, no-store'
              : baseline.headers.get(header),
          )
        }
        const reply = async (response: Response): Promise<unknown> => {
          const body = await response.text()
          return body ? JSON.parse(body) : undefined
        }
        const expected = await reply(baseline)
        expect(await reply(candidate), `${path} response body`).toEqual(expected)
        return expected
      }
      await same('/api/me', 401)
      await same('/api/auth/get-session', 200)
      await same('/api/auth/get-session', 200, { headers: teacher })
      const rustTeacher = await signIn('+12025550181', users[0], rust.origin)
      await same('/api/auth/get-session', 200, { headers: rustTeacher })
      await same('/api/me', 200, { headers: rustTeacher })
      await same('/api/device-accounts', 200, { headers: teacher })
      await same('/api/device-accounts', 200, { headers: rustTeacher })
      const jsonPost = (headers: typeof teacher, body: unknown): RequestInit => ({
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      await same('/api/auth/update-user', 200, jsonPost(rustTeacher, { name: 'Native profile' }))
      await same('/api/auth/get-session', 200, { headers: rustTeacher })
      const changedPassword = 'updated-synthetic-password'
      const passwordChange = await fetch(
        `${rust.origin}/api/auth/change-password`,
        jsonPost(rustTeacher, { currentPassword: password, newPassword: changedPassword }),
      )
      expect(passwordChange.status).toBe(200)
      const loginWithNewPassword = await fetch(
        `${origin}/api/auth/sign-in/phone`,
        jsonPost(teacher, { phone: '+12025550181', password: changedPassword }),
      )
      expect(loginWithNewPassword.status).toBe(200)
      const signOut = await fetch(`${rust.origin}/api/auth/sign-out`, {
        method: 'POST',
        headers: rustTeacher,
      })
      expect(signOut.status).toBe(200)
      await same('/api/me', 401, { headers: rustTeacher })
      await same('/api/me', 200, { headers: teacher })
      await same('/api/diagnostics/telegram/conversations', 403, { headers: teacher })
      await same('/api/diagnostics/telegram/conversations?before=0', 400, { headers: admin })
      await same('/api/telegram/conversations', 401, { method: 'POST', body: '{}' })
      await same('/api/telegram/student', 401, { method: 'POST', body: '{}' })
      const conversationId = randomBytes(32).toString('hex')
      const turn = {
        trace,
        conversationId,
        question: 'Help with https://local.invalid?',
        reply: 'Use the help menu',
        delivery: 'sent',
        outcome: 'ok',
        promptVersion: 'wartaq-help-v1',
        model: 'synthetic',
        elapsedMs: 10,
      }
      const ingest = (body: unknown): RequestInit => ({
        method: 'POST',
        headers: {
          authorization: `Bearer ${telegramWorkerSecret}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      expect(await same('/api/telegram/conversations', 200, ingest(turn))).toEqual({ ok: true })
      await same('/api/telegram/conversations', 409, ingest({ ...turn, reply: 'Different' }))
      await same('/api/diagnostics/telegram/conversations', 200, { headers: admin })
      expect(
        await same(`/api/diagnostics/telegram/turns?conversation=${conversationId}`, 200, {
          headers: admin,
        }),
      ).toEqual({
        items: [expect.objectContaining({ trace, question: 'Help with [redacted]' })],
        nextCursor: null,
      })
      for (const endpoint of endpoints) {
        const issued = await fetch(
          `${endpoint}/api/telegram/student`,
          ingest({ action: 'login-phone', phone: '+12025550183' }),
        )
        expect(issued.status).toBe(200)
        const { token, role } = z
          .object({
            token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
            role: z.literal('student'),
          })
          .parse(await issued.json())
        telegramGrants.push(
          `wartaq:telegram:${createHash('sha256').update(token).digest('hex')}:${users[2]}`,
        )
        expect(role).toBe('student')
        await same('/api/telegram/student', 200, ingest({ action: 'attendance', token }))
        const other = endpoint === origin ? rust.origin : origin
        const revoked = await fetch(
          `${other}/api/telegram/student`,
          ingest({ action: 'unlink', token }),
        )
        expect(revoked.status).toBe(200)
        await same('/api/telegram/student', 403, ingest({ action: 'attendance', token }))
      }
      await same('/api/me', 401, { headers: { ...teacher, 'x-user-id': users[1] } })
      await same('/api/me', 403, { headers: { ...admin, origin: 'https://foreign.invalid' } })
      await same('/api/me', 405, { headers: teacher, method: 'POST' })
      for (const headers of [teacher, admin, student]) await same('/api/me', 200, { headers })
      await same('/api/notebook', 200, { headers: teacher })
      await same('/api/notebook', 200, { headers: admin })
      await same('/api/notebook', 403, { headers: student })
      await same('/api/admin', 200, { headers: admin })
      await same('/api/admin', 403, { headers: teacher })
      await same('/api/student/attendance', 403, { headers: admin })
      expect(await same('/api/student/attendance', 200, { headers: student })).toEqual({
        student: { studentId, name: 'Synthetic learner', group: 'Roster level' },
        attendance: [
          { date, status: 'excused', enrollmentId: enrollmentIds[1], course: 'Álgebra' },
        ],
      })

      const peer = uuid()
      const peerEnrollment = uuid()
      const peerWithdrawnCourse = uuid()
      const past = '2025-11-12'
      const portal = '/api/student/attendance'
      const insertPeerEvent = async (payload: object, enrollment: string | null = null) => {
        const id = uuid()
        const row = await pool.query(
          "INSERT INTO events (id,teacher_id,student_id,enrollment_id,actor,client_time,payload) VALUES ($1,$2,$3,$4,'Private peer teacher',now(),$5) RETURNING payload_packed",
          [id, teacherId, peer, enrollment, payload],
        )
        return { id, packed: row.rows[0].payload_packed }
      }
      const peerMark = (day: string, status: 'late' | null, enrollmentId?: string) =>
        insertPeerEvent(
          { kind: 'attendance', studentId: peer, date: day, status, enrollmentId },
          enrollmentId,
        )
      const reverse = (target: { id: string }) =>
        insertPeerEvent({ kind: 'reversal', targetId: target.id, reason: 'Undo peer mark' })
      try {
        await pool.query("INSERT INTO students (id,name,active) VALUES ($1,'Private peer',false)", [
          peer,
        ])
        await pool.query(
          'INSERT INTO course_enrollments (id,course_id,student_id,active) VALUES ($1,$2,$3,false),($4,$5,$3,true)',
          [peerEnrollment, courseIds[0], peer, peerWithdrawnCourse, courseIds[2]],
        )
        const initialPortal = await fetch(`${rust.origin}${portal}`, { headers: student })
        const firstTag = z.string().parse(initialPortal.headers.get('etag'))
        const explicit = await initialPortal.json()
        const historical = await insertPeerEvent(
          {
            kind: 'attendance',
            studentId: peer,
            date: past,
            status: 'late',
            enrollmentId: peerEnrollment,
            legacyField: true,
          },
          peerEnrollment,
        )
        const current = await peerMark(date, 'late', peerEnrollment)
        expect(historical.packed).toBe(false)
        expect(current.packed).toBe(true)
        expect((await peerMark(past, 'late')).packed).toBe(false)
        await peerMark(past, 'late', peerWithdrawnCourse)
        const inferred = (day: string) => ({
          date: day,
          status: 'absent',
          enrollmentId: enrollmentIds[0],
          course: 'algebra',
        })
        const bothDates = {
          ...explicit,
          attendance: [...explicit.attendance, inferred(past), inferred(date)],
        }
        const conditional = await fetch(`${rust.origin}${portal}`, {
          headers: { ...student, 'if-none-match': firstTag },
        })
        expect(conditional.status).toBe(200)
        expect(conditional.headers.get('etag')).not.toBe(firstTag)
        expect(await conditional.json()).toEqual(bothDates)
        expect(await same(portal, 200, { headers: student })).toEqual(bothDates)
        const { token } = z
          .object({ token: z.string() })
          .parse(
            await (
              await fetch(
                `${origin}/api/telegram/student`,
                ingest({ action: 'login', phone: '+12025550183' }),
              )
            ).json(),
          )
        telegramGrants.push(
          `wartaq:telegram:${createHash('sha256').update(token).digest('hex')}:${users[2]}`,
        )
        expect(
          await same('/api/telegram/student', 200, ingest({ action: 'attendance', token })),
        ).toEqual(bothDates)

        const teacherView = neonSnapshotSchema.parse(
          await same('/api/notebook', 200, { headers: teacher }),
        )
        expect(teacherView.peerSessionDates).toEqual({ [enrollmentIds[0]]: [past, date] })
        expect(teacherView.students.map(({ studentId }) => studentId)).not.toContain(peer)
        expect(teacherView.enrollments.map(({ id }) => id)).not.toContain(peerEnrollment)
        expect(teacherView.events.map(({ id }) => id)).toEqual(events.map(({ id }) => id))
        const replay = await same(
          '/api/events',
          200,
          jsonPost(teacher, {
            events: [{ ...teacherView.events[0], clientTime: '2026-11-20T06:05:04.123456Z' }],
          }),
        )
        expect(neonSnapshotSchema.parse(replay)).toEqual(teacherView)

        await pool.query(
          `INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload)
           SELECT gen_random_uuid(),$1::uuid,$2::uuid,'Synthetic teacher',now(),
                  jsonb_build_object('kind','contact_receipt','fingerprint',repeat('a',64))
           FROM generate_series(1,8001)`,
          [teacherId, peer],
        )
        const focused = await fetch(
          `${rust.origin}/api/notebook?focusView=student&focusStudent=${studentId}`,
          { headers: admin },
        )
        expect(focused.status).toBe(200)
        const focusedBody = await focused.json()
        expect(focusedBody.focus).toEqual({
          kind: 'student',
          sessionDates: { [enrollmentIds[0]]: [past, date] },
        })
        expect(neonSnapshotSchema.parse(focusedBody).events).toEqual(teacherView.events)

        const clear = await peerMark(date, null, peerEnrollment)
        expect(await same(portal, 200, { headers: student })).toEqual({
          ...explicit,
          attendance: [...explicit.attendance, inferred(past)],
        })
        await reverse(clear)
        expect(await same(portal, 200, { headers: student })).toEqual(bothDates)
        await reverse(current)
        await reverse(historical)
        expect(await same(portal, 200, { headers: student })).toEqual(explicit)
        expect(
          neonSnapshotSchema.parse(await same('/api/notebook', 200, { headers: teacher })).events,
        ).toEqual(teacherView.events)
      } finally {
        await pool.query('DELETE FROM events WHERE student_id=$1', [peer])
        await pool.query('DELETE FROM course_enrollments WHERE student_id=$1', [peer])
        await pool.query('DELETE FROM students WHERE id=$1', [peer])
      }

      const post = (headers: typeof teacher, body: unknown): RequestInit => ({
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const event = <T>(payload: T) => ({
        id: uuid(),
        actor: 'Synthetic teacher',
        clientTime: '2026-11-21T12:00:00.543210Z',
        receivedAt: '',
        payload,
      })
      const unscoped = event({ kind: 'attendance', studentId, date: '2026-11-21', status: 'late' })
      await same('/api/events', 403, post(teacher, { events: [unscoped] }))
      await pool.query(
        'INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload) VALUES ($1,$2,$3,$4,$5,$6)',
        [unscoped.id, teacherId, studentId, unscoped.actor, unscoped.clientTime, unscoped.payload],
      )
      await same('/api/events', 200, post(teacher, { events: [unscoped] }))
      const extra = event({
        kind: 'note',
        studentId,
        date,
        text: 'Rolled back note',
        tags: ['test'],
      })
      const different = { ...unscoped, payload: { ...unscoped.payload, status: 'absent' } }
      await same('/api/events', 409, post(teacher, { events: [extra, different] }))
      expect(
        (
          await pool.query('SELECT id FROM events WHERE id = ANY($1::uuid[])', [
            [unscoped.id, extra.id],
          ])
        ).rows,
      ).toEqual([{ id: unscoped.id }])

      const offline = event({ ...mark('present', enrollmentIds[0]), date: '2026-11-22' })
      const sync = (next: typeof offline) => ({
        accountId: users[0],
        records: [{ event: next, expectedEventId: null }],
      })
      expect(await same('/api/attendance/sync', 200, post(teacher, sync(offline)))).toEqual({
        outcomes: [
          { id: offline.id, kind: 'saved', current: { eventId: offline.id, status: 'present' } },
        ],
      })
      const stale = event({ ...mark('absent', enrollmentIds[0]), date: '2026-11-22' })
      expect(await same('/api/attendance/sync', 200, post(teacher, sync(stale)))).toEqual({
        outcomes: [
          { id: stale.id, kind: 'conflict', current: { eventId: offline.id, status: 'present' } },
        ],
      })
      expect(
        (
          await pool.query('SELECT id FROM events WHERE id = ANY($1::uuid[])', [
            [offline.id, stale.id],
          ])
        ).rows,
      ).toEqual([{ id: offline.id }])

      const gradePath = '/api/admin/enrollments/grades'
      const firstReceipt = uuid()
      receipts.push(firstReceipt)
      // Match the database clock used by adjacent unversioned writes, even on Docker hosts.
      async function editTimestamp() {
        const { rows } = await pool.query<{ edit: Date }>(
          "SELECT clock_timestamp() + interval '1 millisecond' AS edit",
        )
        return rows[0].edit.toISOString()
      }
      const grade = {
        kind: 'grade-edit',
        requestId: firstReceipt,
        editTime: await editTimestamp(),
        id: enrollmentIds[0],
        grant: { id: adminId, expiresAt: null },
        fields: {
          notes: { next: 'Updated grade note', previous: 'Private grade note' },
          practical: { next: 1e-7, previous: 95 },
        },
      }
      expect(await same(gradePath, 200, post(admin, grade))).toEqual({ status: 'accepted' })
      expect(
        await same(
          gradePath,
          200,
          post(admin, { ...grade, fields: { practical: { previous: 95, next: 20 } } }),
        ),
      ).toEqual({ status: 'blocked' })
      expect(
        (
          await pool.query('SELECT practical::float8, notes FROM course_enrollments WHERE id=$1', [
            enrollmentIds[0],
          ])
        ).rows,
      ).toEqual([{ practical: 1e-7, notes: 'Updated grade note' }])
      await same(
        '/api/admin/courses/settings',
        200,
        post(admin, {
          id: courseIds[0],
          attendanceMinimum: 73,
          practicalMinimum: 82,
          theoryMinimum: 79,
        }),
      )
      await same(
        '/api/admin/enrollments/handbook',
        200,
        post(admin, { id: enrollmentIds[0], handbookReceived: true }),
      )
      expect(
        (
          await pool.query('SELECT handbook_received FROM course_enrollments WHERE id=$1', [
            enrollmentIds[0],
          ])
        ).rows,
      ).toEqual([{ handbook_received: true }])
      const membership = { id: enrollmentIds[0], courseId: courseIds[0], studentId, active: false }
      await same('/api/admin/enrollments/membership', 200, post(admin, membership))
      expect(
        (
          await pool.query('SELECT active,handbook_received FROM course_enrollments WHERE id=$1', [
            enrollmentIds[0],
          ])
        ).rows,
      ).toEqual([{ active: false, handbook_received: true }])
      await same(
        '/api/admin/enrollments/membership',
        200,
        post(admin, { ...membership, active: true }),
      )
      const saveEnrollment = `${rust.origin}/api/admin/enrollments/save`
      const activeEnrollment = { ...membership, active: true }
      for (const [input, expectedLevel] of [
        [{ ...activeEnrollment, level: 'Explicit level' }, 'Explicit level'],
        [{ ...activeEnrollment, level: '' }, ''],
        [activeEnrollment, ''],
      ] as const) {
        expect((await fetch(saveEnrollment, post(admin, input))).status).toBe(200)
        expect(
          (
            await pool.query(
              'SELECT e.level, s.group_name FROM course_enrollments e JOIN students s ON s.id = e.student_id WHERE e.id = $1',
              [enrollmentIds[0]],
            )
          ).rows,
        ).toEqual([{ level: expectedLevel, group_name: 'Roster level' }])
      }
      expect(
        (await fetch(saveEnrollment, post(teacher, { ...activeEnrollment, level: 'Rejected' })))
          .status,
      ).toBe(403)
      expect(
        (await pool.query('SELECT level FROM course_enrollments WHERE id = $1', [enrollmentIds[0]]))
          .rows,
      ).toEqual([{ level: '' }])
      const readLevelEditState = async () =>
        (
          await pool.query(
            `SELECT e.level, e.teacher_id, e.active, e.practical, e.theory, e.handbook_received,
                    e.notes, s.group_name, sibling.level AS sibling_level
             FROM course_enrollments e JOIN students s ON s.id = e.student_id
             JOIN course_enrollments sibling ON sibling.id = $2 WHERE e.id = $1`,
            enrollmentIds.slice(0, 2),
          )
        ).rows[0]
      const levelEditState = await readLevelEditState()
      for (const [index, endpoint] of endpoints.entries()) {
        const path = `${endpoint}/api/admin/enrollments/assignment`
        const edit = {
          kind: 'level',
          courseId: courseIds[0],
          id: enrollmentIds[0],
          originalLevel: '',
          level: `Level ${index + 1}`,
        }
        expect((await fetch(path, post(teacher, edit))).status).toBe(403)
        expect((await fetch(path, post(admin, { ...edit, courseId: courseIds[1] }))).status).toBe(
          409,
        )
        const headers = { ...admin, 'X-Edit-Time': await editTimestamp(), 'X-Edit-Id': uuid() }
        expect((await fetch(path, post(headers, edit))).status).toBe(200)
        expect((await fetch(path, post(headers, edit))).status).toBe(200)
        expect((await fetch(path, post(admin, { ...edit, level: 'Stale' }))).status).toBe(409)
        expect(await readLevelEditState()).toEqual({ ...levelEditState, level: edit.level })
        expect(
          (await fetch(path, post(admin, { ...edit, originalLevel: edit.level, level: '' })))
            .status,
        ).toBe(200)
        expect(await readLevelEditState()).toEqual(levelEditState)
      }
      const [firstCourse, secondCourse] = courseIds.slice(0, 2).sort()
      for (const [index, endpoint] of endpoints.entries()) {
        const combined = {
          student: {
            studentId: createdStudentIds[index],
            firstName: 'Synthetic',
            lastName: `Multi-course enrollment ${index}`,
            group: '2',
            active: true,
            teacherId: null,
          },
          enrollments: [
            { id: uuid(), courseId: secondCourse, teacherId: null },
            { id: uuid(), courseId: firstCourse, teacherId },
          ],
        }
        const enroll = (principal: typeof admin, body: unknown) =>
          fetch(`${endpoint}/api/admin/students/enroll`, post(principal, body))
        expect((await enroll(teacher, combined)).status).toBe(403)
        expect(
          (
            await enroll(admin, {
              ...combined,
              enrollments: [
                { ...combined.enrollments[0], teacherId: uuid() },
                combined.enrollments[1],
              ],
            })
          ).status,
        ).toBe(400)
        expect(
          (
            await enroll(admin, {
              ...combined,
              enrollments: [
                { ...combined.enrollments[0], courseId: firstCourse },
                combined.enrollments[1],
              ],
            })
          ).status,
        ).toBe(400)
        const id = combined.student.studentId
        expect((await pool.query('SELECT id FROM students WHERE id = $1', [id])).rows).toEqual([])
        expect((await enroll(admin, combined)).status).toBe(200)
        expect((await enroll(admin, combined)).status).toBe(200)
        const duplicate = await enroll(admin, {
          student: { ...combined.student, studentId: uuid() },
          enrollments: combined.enrollments.map((entry) => ({ ...entry, id: uuid() })),
        })
        expect(duplicate.status).toBe(409)
        expect(await duplicate.json()).toEqual({ error: 'student_father_name_required' })
        expect(
          (
            await pool.query(
              `SELECT ce.id, ce.course_id, ce.teacher_id, ce.level, ce.active, s.teacher_id AS roster_teacher
               FROM course_enrollments ce JOIN students s ON s.id = ce.student_id
               WHERE ce.student_id = $1 ORDER BY ce.course_id`,
              [id],
            )
          ).rows,
        ).toEqual(
          [...combined.enrollments].reverse().map((entry) => ({
            id: entry.id,
            course_id: entry.courseId,
            teacher_id: entry.teacherId,
            level: '2',
            active: true,
            roster_teacher: null,
          })),
        )
      }
      const levelEnrollment = uuid()
      await pool.query(
        'INSERT INTO course_enrollments (id, course_id, student_id, level) VALUES ($1, $2, $3, $4)',
        [levelEnrollment, courseIds[0], historicalId, 'Course level'],
      )
      const levelProfile = {
        studentId: historicalId,
        firstName: 'Historical',
        lastName: 'learner',
        teacherId: null,
        active: false,
        location: 'Kept place',
      }
      const levelRow = async () =>
        (
          await pool.query(
            'SELECT name, first_name, last_name, group_name, active, location FROM students WHERE id = $1',
            [historicalId],
          )
        ).rows[0]
      await same(
        '/api/admin/students',
        200,
        post(admin, { ...levelProfile, group: 'Ignored level' }),
      )
      expect(await levelRow()).toEqual({
        name: 'Historical learner',
        first_name: 'Historical',
        last_name: 'learner',
        group_name: '',
        active: false,
        location: 'Kept place',
      })
      const corrected = {
        ...levelProfile,
        group: '  Edited level  ',
        expectedGroup: 'Promoted level ',
      }
      for (const endpoint of endpoints) {
        await pool.query('UPDATE students SET group_name = $2 WHERE id = $1', [
          historicalId,
          'Promoted level ',
        ])
        const response = await fetch(`${endpoint}/api/admin/students`, post(admin, corrected))
        expect(response.status).toBe(200)
        await response.json()
        expect((await levelRow()).group_name).toBe('Edited level')
      }
      await same(
        '/api/admin/students',
        409,
        post(admin, {
          ...levelProfile,
          firstName: 'Stale',
          group: 'Edited level',
          expectedGroup: 'Promoted level ',
        }),
      )
      await same(
        '/api/admin/students',
        409,
        post(admin, {
          ...levelProfile,
          group: 'Other level',
          expectedGroup: 'Promoted level ',
        }),
      )
      await same(
        '/api/admin/students',
        400,
        post(admin, { ...levelProfile, group: 'Edited level', expectedGroup: null }),
      )
      expect(await levelRow()).toEqual({
        name: 'Historical learner',
        first_name: 'Historical',
        last_name: 'learner',
        group_name: 'Edited level',
        active: false,
        location: 'Kept place',
      })
      expect(
        (await pool.query('SELECT level FROM course_enrollments WHERE id = $1', [levelEnrollment]))
          .rows[0].level,
      ).toBe('Course level')
      const missingId = uuid()
      await same(
        '/api/admin/students',
        400,
        post(admin, {
          studentId: missingId,
          firstName: 'Missing',
          lastName: 'student',
          teacherId: null,
          group: '1',
          active: true,
          expectedGroup: '',
        }),
      )
      expect((await pool.query('SELECT id FROM students WHERE id = $1', [missingId])).rows).toEqual(
        [],
      )
      const combinedId = uuid()
      await same(
        '/api/admin/students/enroll',
        400,
        post(admin, {
          student: {
            studentId: combinedId,
            firstName: 'Combined',
            lastName: 'student',
            teacherId: null,
            group: '1',
            active: true,
            expectedGroup: '1',
          },
          enrollment: { id: uuid(), courseId: courseIds[0], teacherId: null },
        }),
      )
      expect(
        (await pool.query('SELECT id FROM students WHERE id = $1', [combinedId])).rows,
      ).toEqual([])
      await same(
        '/api/admin/students',
        403,
        post(teacher, { ...levelProfile, group: 'Teacher level', expectedGroup: 'Edited level' }),
      )
      await same(
        '/api/admin/students',
        403,
        post(student, { ...levelProfile, group: 'Student level', expectedGroup: 'Edited level' }),
      )
      expect((await levelRow()).group_name).toBe('Edited level')
      await pool.query('DELETE FROM course_enrollments WHERE id = $1', [levelEnrollment])
      await same(
        '/api/admin/enrollments/assignment',
        200,
        post(admin, {
          kind: 'edit',
          id: enrollmentIds[0],
          courseId: courseIds[0],
          teacherId,
          level: 'Assigned level',
        }),
      )
      await same('/api/notebook', 200, { headers: admin })
      const expectedProfile = {
        firstName: 'Synthetic learner',
        lastName: '',
        group: 'Roster level',
        whatsapp: null,
        location: null,
        birthYear: null,
      }
      const profileUpdate = post(teacher, {
        ...expectedProfile,
        studentId,
        expected: expectedProfile,
        lastName: 'Updated',
        birthYear: 2005,
      })
      const profileSaved = await fetch(`${rust.origin}/api/student/update`, profileUpdate)
      expect(profileSaved.status).toBe(200)
      expect(await profileSaved.json()).toEqual({ saved: true })
      expect(
        (await pool.query('SELECT name, birth_year FROM students WHERE id=$1', [studentId])).rows,
      ).toEqual([{ name: 'Synthetic learner Updated', birth_year: 2005 }])
      await same('/api/student/update', 409, profileUpdate)
      await same('/api/student/update', 403, post(student, {}))
      const note = event({
        kind: 'note',
        studentId,
        date,
        text: 'Local offline note',
        tags: ['test'],
      })
      const studentSync = (operation: unknown) => post(teacher, { accountId: users[0], operation })
      await same('/api/student/sync', 200, studentSync({ kind: 'note', event: note }))
      expect(
        await same(
          '/api/student/sync',
          200,
          studentSync({
            kind: 'contact',
            id: uuid(),
            studentId,
            clientTime: note.clientTime,
            expectedWhatsapp: null,
            whatsapp: ' +12025550199 ',
          }),
        ),
      ).toMatchObject({ kind: 'conflict', currentWhatsapp: null })
      await same(
        '/api/student/sync',
        200,
        studentSync({
          kind: 'profile-v1',
          id: uuid(),
          studentId,
          clientTime: note.clientTime,
          expected: { location: null },
          changes: { location: ' Local classroom ' },
        }),
      )
      expect(
        (await pool.query('SELECT whatsapp, location FROM students WHERE id=$1', [studentId])).rows,
      ).toEqual([{ whatsapp: null, location: 'Local classroom' }])
      await same('/api/student/attendance', 200, { headers: student })
      expect(await same('/api/diagnostics', 400, post(teacher, {}))).toEqual({
        error: 'Website diagnostics retired',
      })
      await same('/api/diagnostics/journeys', 404, { headers: admin })
      await same('/api/diagnostics/events', 404, { headers: admin })
      expect(await same('/api/diagnostics/replay', 400, post(teacher, {}))).toEqual({
        error: 'Session replay retired',
      })
      await same('/api/diagnostics/replay', 404, { headers: admin })
      const settings = post(admin, {
        id: courseIds[0],
        attendanceMinimum: 60,
        practicalMinimum: 75,
        theoryMinimum: 75,
      })
      await same('/api/admin/courses/settings', 409, {
        ...settings,
        headers: {
          ...admin,
          'content-type': 'application/json',
          'x-edit-time': '2000-01-01T00:00:00.000Z',
          'x-edit-id': uuid(),
        },
      })
      const correction = {
        id: uuid(),
        actor: 'Synthetic administrator',
        clientTime: '2026-11-20T14:00:00.000Z',
        receivedAt: '',
        payload: { kind: 'reversal', targetId: events[3].id, reason: 'Synthetic correction' },
      }
      const rustOrigin = rust.origin
      const correct = (principal: typeof teacher, event = correction) =>
        fetch(`${rustOrigin}/api/events/correct`, jsonPost(principal, { events: [event] }))
      expect((await correct(teacher)).status).toBe(403)
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await correct(admin)
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ saved: 1 })
      }
      expect(
        (
          await correct(admin, {
            ...correction,
            payload: { ...correction.payload, reason: 'Conflicting retry' },
          })
        ).status,
      ).toBe(409)
      expect(
        (
          await correct(admin, {
            ...correction,
            id: uuid(),
            payload: { ...correction.payload, targetId: correction.id },
          })
        ).status,
      ).toBe(403)
      expect(
        (
          await pool.query('SELECT count(*)::int AS count FROM events WHERE id = $1', [
            correction.id,
          ])
        ).rows[0].count,
      ).toBe(1)
      await pool.query(
        "INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload) VALUES ($1,$2,$3,'Synthetic teacher',now(),$4)",
        [uuid(), teacherId, studentId, { kind: 'unknown' }],
      )
      await same('/api/student/attendance', 400, { headers: student })
      await same('/api/notebook', 400, { headers: teacher })
      await pool.query(
        'UPDATE app_accounts SET invitation_request_id = $2, invitation_requires_setup = true WHERE auth_user_id = $1',
        [users[2], uuid()],
      )
      await same('/api/student/attendance', 400, { headers: student })
      await same('/api/me', 200, { headers: student })
      await same('/api/me/invitation-profile', 400, jsonPost(student, { newPassword: password }))
      const otherStudentSession = await signIn('+12025550183', users[2], rust.origin)
      const invitation = await fetch(
        `${rust.origin}/api/me/invitation-profile`,
        jsonPost(student, { newPassword: changedPassword }),
      )
      expect(invitation.status).toBe(200)
      expect(await invitation.json()).toEqual({ saved: true, sessionRevoked: false })
      await same('/api/me', 200, { headers: student })
      await same('/api/me', 401, { headers: otherStudentSession })
      await pool.query(
        "UPDATE app_accounts SET expires_at = '2000-01-01T00:00:00Z' WHERE auth_user_id = $1",
        [users[0]],
      )
      await same('/api/me', 403, { headers: teacher })
      await pool.query('DELETE FROM neon_auth.session WHERE "userId" = $1', [users[2]])
      await same('/api/me', 401, { headers: student })
    } finally {
      await Promise.all([node?.close(), rust?.close()])
      await pool.query('DELETE FROM events WHERE student_id = $1', [studentId])
      await pool.query('DELETE FROM telegram_conversation_turns WHERE trace = $1', [trace])
      await pool.query('DELETE FROM neon_auth.verification WHERE identifier = ANY($1::text[])', [
        telegramGrants,
      ])
      await pool.query('DELETE FROM grade_sync_receipts WHERE request_id = ANY($1::uuid[])', [
        receipts,
      ])
      await pool.query('DELETE FROM app_accounts WHERE auth_user_id = ANY($1::text[])', [users])
      await pool.query(
        'DELETE FROM course_enrollments WHERE id = ANY($1::uuid[]) OR student_id = ANY($2::uuid[])',
        [enrollmentIds, [...createdStudentIds, historicalId]],
      )
      await pool.query('DELETE FROM courses WHERE id = ANY($1::uuid[])', [courseIds])
      await pool.query('DELETE FROM students WHERE id = ANY($1::uuid[])', [
        [studentId, historicalId, ...createdStudentIds],
      ])
      await pool.query('DELETE FROM teachers WHERE id = ANY($1::uuid[])', [[teacherId, adminId]])
      await pool.query('DELETE FROM neon_auth."user" WHERE id = ANY($1::uuid[])', [users])
      await pool.end()
    }
  },
  30_000,
)
