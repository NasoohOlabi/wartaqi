import { afterAll, expect, test } from 'vitest-runner'
import { Pool } from 'pg'
import { z } from 'zod'
import { neonAdminBoardSchema } from '../shared/neon'
import { startIntegrationServer } from './integration-server'
import { createIdentity } from './integration-identity'

// Set only to a disposable database with the Railway and application migrations applied.
const databaseUrl = process.env.TEST_RAILWAY_DATABASE_URL
const integration = databaseUrl ? test : test.skip
let server: Awaited<ReturnType<typeof startIntegrationServer>> | undefined
let pool: Pool | undefined
let userId = ''
let adminId = ''
const adminTeacherId = crypto.randomUUID()
const teacherId = crypto.randomUUID()
const studentId = crypto.randomUUID()
const courseId = crypto.randomUUID()
const enrollmentId = crypto.randomUUID()
const password = 'synthetic-password-12345'

afterAll(async () => {
  await server?.close()
  if (!pool) return
  await pool.query('DELETE FROM events WHERE student_id = $1', [studentId])
  if (userId) {
    await pool.query('DELETE FROM app_accounts WHERE auth_user_id = $1', [userId])
    await pool.query('DELETE FROM neon_auth."user" WHERE id = $1', [userId])
  }
  if (adminId) {
    await pool.query('DELETE FROM app_accounts WHERE auth_user_id = $1', [adminId])
    await pool.query('DELETE FROM neon_auth."user" WHERE id = $1', [adminId])
  }
  await pool.query('DELETE FROM teachers WHERE id = $1', [adminTeacherId])
  await pool.query('DELETE FROM course_enrollments WHERE id = $1', [enrollmentId])
  await pool.query('DELETE FROM courses WHERE id = $1', [courseId])
  await pool.query('DELETE FROM students WHERE id = $1', [studentId])
  await pool.query('DELETE FROM teachers WHERE id = $1', [teacherId])
  await pool.end()
})

integration(
  'same-origin sessions enforce approval, roles, origin and sign out',
  async () => {
    if (!databaseUrl) throw new Error('Disposable database is required')
    pool = new Pool({ connectionString: databaseUrl })
    server = await startIntegrationServer(databaseUrl)
    const { origin } = server
    const phone = '+12025550205'
    userId = await createIdentity(pool, 'Synthetic user', password)
    await pool.query(
      "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1, $2, 'Synthetic teacher', 'read_write')",
      [teacherId, userId],
    )
    await pool.query(
      "INSERT INTO app_accounts (auth_user_id, role, teacher_id, verified_phone) VALUES ($1, 'teacher', $2, $3)",
      [userId, teacherId, phone],
    )
    const signUp = await fetch(`${origin}/api/auth/sign-in/phone`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ phone, password }),
    })
    expect(signUp.status).toBe(200)
    const cookie = signUp.headers.get('set-cookie')?.split(';')[0]
    const headers = { cookie: cookie ?? '', 'x-user-id': userId }
    const aged = await pool.query(
      `UPDATE neon_auth.session SET "expiresAt" = now() + interval '5 days'
       WHERE "userId" = $1 RETURNING "expiresAt"`,
      [userId],
    )
    expect(aged.rowCount).toBe(1)
    expect((await fetch(`${origin}/api/me`, { headers })).status).toBe(200)
    const unchanged = await pool.query(
      'SELECT "expiresAt" FROM neon_auth.session WHERE "userId" = $1',
      [userId],
    )
    expect(unchanged.rows[0].expiresAt).toEqual(aged.rows[0].expiresAt)
    const renewed = await fetch(`${origin}/api/auth/get-session`, {
      headers: { cookie: cookie ?? '' },
    })
    expect(renewed.status).toBe(200)
    expect(
      renewed.headers
        .getSetCookie()
        .some((value) => value.startsWith('better-auth.session_token=')),
    ).toBe(true)
    const refreshed = await pool.query(
      'SELECT "expiresAt" FROM neon_auth.session WHERE "userId" = $1',
      [userId],
    )
    expect(refreshed.rows[0].expiresAt.getTime()).toBeGreaterThan(aged.rows[0].expiresAt.getTime())
    await pool.query('DELETE FROM app_accounts WHERE auth_user_id = $1', [userId])
    expect((await fetch(`${origin}/api/me`, { headers })).status).toBe(403)
    expect(
      (
        await fetch(`${origin}/api/me`, {
          headers: { ...headers, 'x-user-id': crypto.randomUUID() },
        })
      ).status,
    ).toBe(401)
    expect(
      (
        await fetch(`${origin}/api/events`, {
          method: 'POST',
          headers: { ...headers, origin: 'https://evil.example' },
        })
      ).status,
    ).toBe(403)
    await pool.query(
      "INSERT INTO students (id, teacher_id, name) VALUES ($1, $2, 'Synthetic student')",
      [studentId, teacherId],
    )
    await pool.query(
      "INSERT INTO app_accounts (auth_user_id, role, student_id, verified_phone) VALUES ($1, 'student', $2, $3)",
      [userId, studentId, phone],
    )
    expect((await fetch(`${origin}/api/student/attendance`, { headers })).status).toBe(200)
    expect((await fetch(`${origin}/api/notebook`, { headers })).status).toBe(403)
    expect((await fetch(`${origin}/api/admin`, { headers })).status).toBe(403)
    const deniedReset = () =>
      fetch(`${origin}/api/admin/accounts/reset-password`, {
        method: 'POST',
        headers: { ...headers, origin, 'content-type': 'application/json' },
        body: JSON.stringify({
          authUserId: crypto.randomUUID(),
          password,
          passwordConfirmation: password,
        }),
      })
    expect((await deniedReset()).status).toBe(403)
    await pool.query(
      "UPDATE app_accounts SET role = 'teacher', student_id = NULL, teacher_id = $2 WHERE auth_user_id = $1",
      [userId, teacherId],
    )
    await pool.query("INSERT INTO courses (id, name) VALUES ($1, 'Synthetic course')", [courseId])
    await pool.query(
      'INSERT INTO course_enrollments (id, course_id, student_id) VALUES ($1, $2, $3)',
      [enrollmentId, courseId, studentId],
    )
    await pool.query("UPDATE teachers SET access_mode = 'read_only' WHERE id = $1", [teacherId])
    await pool.query(
      "UPDATE course_enrollments SET practical = 91, theory = 82, notes = 'private grade note' WHERE id = $1",
      [enrollmentId],
    )
    await pool.query(
      'UPDATE courses SET attendance_minimum = 65, practical_minimum = 75, theory_minimum = 85 WHERE id = $1',
      [courseId],
    )
    const updateStudent = (body: unknown) =>
      fetch(`${origin}/api/student/update`, {
        method: 'POST',
        headers: { ...headers, origin, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const details = {
      studentId,
      firstName: 'Updated',
      lastName: 'Student',
      group: '2',
      whatsapp: null,
      location: 'Here',
      birthYear: 2000,
      expected: {
        firstName: 'Synthetic student',
        lastName: '',
        group: '',
        whatsapp: null,
        location: null,
        birthYear: null,
      },
    }
    expect((await updateStudent({ ...details, whatsapp: '123' })).status).toBe(403)
    expect((await updateStudent(details)).status).toBe(200)
    expect((await updateStudent(details)).status).toBe(409)
    expect((await updateStudent({ ...details, studentId: crypto.randomUUID() })).status).toBe(403)
    expect((await updateStudent({ ...details, teacherId })).status).toBe(400)
    const updated = await pool.query(
      'SELECT name, group_name, whatsapp, location, birth_year FROM students WHERE id = $1',
      [studentId],
    )
    expect(updated.rows[0]).toMatchObject({
      name: 'Updated Student',
      group_name: '',
      whatsapp: null,
      location: 'Here',
      birth_year: 2000,
    })
    const notebook = await (await fetch(`${origin}/api/notebook`, { headers })).json()
    expect(notebook.enrollments[0]).toMatchObject({
      practical: null,
      theory: null,
      notes: '',
      gradeDecisions: [],
    })
    expect(notebook.courses[0]).toMatchObject({
      attendanceMinimum: 70,
      practicalMinimum: 80,
      theoryMinimum: 80,
    })
    expect(notebook.students[0]).toMatchObject({ location: 'Here', birthYear: 2000 })
    expect(
      (
        await fetch(`${origin}/api/admin/enrollments/grades`, {
          method: 'POST',
          headers: { ...headers, origin, 'content-type': 'application/json' },
          body: JSON.stringify({ id: enrollmentId, practical: 0, theory: 0 }),
        })
      ).status,
    ).toBe(403)
    const event = {
      id: crypto.randomUUID(),
      actor: 'Synthetic teacher',
      clientTime: new Date().toISOString(),
      receivedAt: '',
      payload: {
        kind: 'attendance',
        studentId,
        enrollmentId,
        date: '2026-11-15',
        status: 'present',
      },
    }
    const save = () =>
      fetch(`${origin}/api/events`, {
        method: 'POST',
        headers: { ...headers, origin, 'content-type': 'application/json' },
        body: JSON.stringify({ events: [event] }),
      })
    expect((await save()).status).toBe(200)
    expect((await save()).status).toBe(200)
    const stored = await pool.query('SELECT count(*)::int AS count FROM events WHERE id = $1', [
      event.id,
    ])
    expect(z.object({ count: z.literal(1) }).safeParse(stored.rows[0]).success).toBe(true)
    expect((await fetch(`${origin}/api/notebook`, { headers })).status).toBe(200)
    expect((await deniedReset()).status).toBe(403)
    await pool.query('UPDATE app_accounts SET active = false WHERE auth_user_id = $1', [userId])
    expect((await fetch(`${origin}/api/me`, { headers })).status).toBe(403)
    expect(
      (
        await fetch(`${origin}/api/auth/sign-out`, {
          method: 'POST',
          headers: { ...headers, origin },
        })
      ).status,
    ).toBe(200)
    expect((await fetch(`${origin}/api/me`, { headers })).status).toBe(401)
    await pool.query('UPDATE app_accounts SET active = true WHERE auth_user_id = $1', [userId])
    const signIn = await fetch(`${origin}/api/auth/sign-in/phone`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ phone, password }),
    })
    expect(signIn.status).toBe(200)
    const targetCookie = signIn.headers.get('set-cookie')?.split(';')[0] ?? ''
    const adminPhone = '+12025550206'
    adminId = await createIdentity(pool, 'Synthetic administrator', password)
    await pool.query(
      "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1, $2, 'Administrator', 'read_write')",
      [adminTeacherId, adminId],
    )
    await pool.query(
      "INSERT INTO app_accounts (auth_user_id, role, teacher_id, verified_phone) VALUES ($1, 'administrator', $2, $3)",
      [adminId, adminTeacherId, adminPhone],
    )
    const adminSignUp = await fetch(`${origin}/api/auth/sign-in/phone`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ phone: adminPhone, password }),
    })
    expect(adminSignUp.status).toBe(200)
    const adminCookie = adminSignUp.headers.get('set-cookie')?.split(';')[0] ?? ''
    const adminHeaders = { cookie: adminCookie, 'x-user-id': adminId }
    const renamed = await fetch(`${origin}/api/auth/update-user`, {
      method: 'POST',
      headers: { ...adminHeaders, origin, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Updated administrator' }),
    })
    expect(renamed.status).toBe(200)
    const directory = await fetch(`${origin}/api/admin`, { headers: adminHeaders })
    expect(directory.status).toBe(200)
    const { accounts } = neonAdminBoardSchema.parse(await directory.json())
    expect(accounts.find((account) => account.authUserId === adminId)).toMatchObject({
      name: 'Administrator',
      profileName: 'Updated administrator',
      role: 'administrator',
    })
    const resetPassword = crypto.randomUUID()
    const reset = (
      cookie: string,
      id: string,
      body: unknown,
      requestOrigin = origin,
      path = 'reset-password-generated',
    ) =>
      fetch(`${origin}/api/admin/accounts/${path}`, {
        method: 'POST',
        headers: {
          cookie,
          'x-user-id': id,
          origin: requestOrigin,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      })
    const body = { authUserId: userId }
    const manualBody = {
      authUserId: userId,
      password: resetPassword,
      passwordConfirmation: resetPassword,
    }
    expect((await reset('', '', body)).status).toBe(401)
    expect((await reset(targetCookie, userId, body)).status).toBe(403)
    expect((await reset(adminCookie, adminId, body, 'https://evil.example')).status).toBe(403)
    expect((await reset(adminCookie, adminId, { ...body, authUserId: adminId })).status).toBe(403)
    expect(
      (
        await reset(
          adminCookie,
          adminId,
          { ...manualBody, passwordConfirmation: 'wrong' },
          origin,
          'reset-password',
        )
      ).status,
    ).toBe(400)
    const before = await pool.query(
      'SELECT role, active, expires_at, teacher_id, student_id FROM app_accounts WHERE auth_user_id = $1',
      [userId],
    )
    const generated = await reset(adminCookie, adminId, body)
    expect(generated.status).toBe(200)
    expect(generated.headers.get('cache-control')).toBe('no-store')
    const credentials = z
      .object({
        loginMethod: z.literal('phone'),
        loginIdentifier: z.literal(phone),
        temporaryPassword: z.string().min(16).max(128),
      })
      .parse(await generated.json())
    expect(
      (await fetch(`${origin}/api/me`, { headers: { cookie: targetCookie, 'x-user-id': userId } }))
        .status,
    ).toBe(401)
    const after = await pool.query(
      'SELECT role, active, expires_at, teacher_id, student_id FROM app_accounts WHERE auth_user_id = $1',
      [userId],
    )
    expect(after.rows).toEqual(before.rows)
    expect(
      (await pool.query('SELECT count(*)::int AS count FROM events WHERE id = $1', [event.id]))
        .rows[0].count,
    ).toBe(1)
    const login = (value: string) =>
      fetch(`${origin}/api/auth/sign-in/phone`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ phone, password: value }),
      })
    expect((await login(password)).ok).toBe(false)
    const temporaryLogin = await login(credentials.temporaryPassword)
    expect(temporaryLogin.status).toBe(200)
    const temporaryHeaders = {
      cookie: temporaryLogin.headers.get('set-cookie')?.split(';')[0] ?? '',
      'x-user-id': userId,
    }
    expect(
      (await (await fetch(`${origin}/api/me`, { headers: temporaryHeaders })).json()).account
        .temporaryPasswordLogin,
    ).toEqual({ phone })
    expect((await reset(adminCookie, adminId, manualBody, origin, 'reset-password')).status).toBe(
      200,
    )
    expect((await login(credentials.temporaryPassword)).ok).toBe(false)
    const manualLogin = await login(resetPassword)
    expect(manualLogin.status).toBe(200)
    const manualHeaders = {
      cookie: manualLogin.headers.get('set-cookie')?.split(';')[0] ?? '',
      'x-user-id': userId,
    }
    expect(
      (await (await fetch(`${origin}/api/me`, { headers: manualHeaders })).json()).account
        .temporaryPasswordLogin,
    ).toBeUndefined()
    const generatedAgain = await reset(adminCookie, adminId, body)
    const next = z.object({ temporaryPassword: z.string() }).parse(await generatedAgain.json())
    const nextLogin = await login(next.temporaryPassword)
    const nextHeaders = {
      cookie: nextLogin.headers.get('set-cookie')?.split(';')[0] ?? '',
      'x-user-id': userId,
      origin,
      'content-type': 'application/json',
    }
    const rotation = await fetch(`${origin}/api/me/invitation-profile`, {
      method: 'POST',
      headers: nextHeaders,
      body: JSON.stringify({ newPassword: 'synthetic-personal-password' }),
    })
    expect(rotation.status).toBe(200)
    expect(
      (await (await fetch(`${origin}/api/me`, { headers: nextHeaders })).json()).account
        .temporaryPasswordLogin,
    ).toBeUndefined()
  },
  180000,
)
