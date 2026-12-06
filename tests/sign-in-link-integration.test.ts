import { randomInt, randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { expect, test } from 'vitest-runner'
import { z } from 'zod'
import { signInLinkResponseSchema } from '../shared/invitations'
import { createIdentity } from './integration-identity'
import { startIntegrationServer } from './integration-server'

const databaseUrl = process.env.TEST_RAILWAY_DATABASE_URL
const integration = databaseUrl ? test : test.skip
const syntheticPhone = () => `+199${randomInt(100000000, 1000000000)}`

integration(
  'roster accounts sign in through one-use links and can add a password',
  async () => {
    if (!databaseUrl) throw new Error('Disposable database required')
    const pool = new Pool({ connectionString: databaseUrl })
    const studentId = randomUUID()
    const teacherId = randomUUID()
    let adminId: string | undefined
    let server: Awaited<ReturnType<typeof startIntegrationServer>> | undefined
    try {
      const adminPhone = syntheticPhone()
      const studentPhone = syntheticPhone()
      const password = 'Synthetic-integration-password'
      adminId = await createIdentity(pool, 'Synthetic administrator', password)
      await pool.query(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1, $2, 'Synthetic administrator', 'read_write')",
        [teacherId, adminId],
      )
      await pool.query(
        "INSERT INTO app_accounts (auth_user_id, role, teacher_id, verified_phone) VALUES ($1, 'administrator', $2, $3)",
        [adminId, teacherId, adminPhone],
      )
      server = await startIntegrationServer(databaseUrl)
      const { origin } = server
      const post = (path: string, value: unknown, headers: Record<string, string> = {}) =>
        fetch(`${origin}${path}`, {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json', ...headers },
          body: JSON.stringify(value),
        })
      const phoneSignIn = '/api/auth/sign-in/phone'
      const inviteSignIn = '/api/auth/sign-in/invitation'
      const admin = await post(phoneSignIn, { phone: adminPhone, password })
      expect(admin.status).toBe(200)
      const adminHeaders = {
        cookie: admin.headers.getSetCookie()[0]?.split(';')[0] ?? '',
        'x-user-id': adminId,
      }
      const save = await post(
        '/api/admin/students',
        {
          studentId,
          firstName: 'Synthetic',
          lastName: 'Student',
          teacherId: null,
          group: '',
          active: true,
          whatsapp: studentPhone,
        },
        adminHeaders,
      )
      expect(save.status).toBe(200)
      const eligible = await pool.query(
        'SELECT auth_user_id FROM app_accounts WHERE student_id = $1 AND verified_phone = $2',
        [studentId, studentPhone],
      )
      const authUserId = z.uuid().parse(eligible.rows[0]?.auth_user_id)
      const invite = await post(
        '/api/admin/accounts/create-sign-in-link',
        { authUserId },
        adminHeaders,
      )
      expect(invite.status).toBe(200)
      expect(invite.headers.get('cache-control')).toContain('no-store')
      const { code } = signInLinkResponseSchema.parse(await invite.json())
      const contents = await pool.query(
        'SELECT identifier, value FROM neon_auth.verification WHERE value LIKE $1',
        [`${authUserId}:%`],
      )
      expect(contents.rowCount).toBe(1)
      expect(JSON.stringify(contents.rows)).not.toContain(code)
      const accepted = await post(inviteSignIn, { code })
      expect(accepted.status).toBe(200)
      expect(accepted.headers.get('cache-control')).toContain('no-store')
      expect(await accepted.json()).toMatchObject({ user: { id: authUserId } })
      expect((await post(inviteSignIn, { code })).status).toBe(401)
      const recipientHeaders = {
        cookie: accepted.headers.getSetCookie()[0]?.split(';')[0] ?? '',
        'x-user-id': authUserId,
      }
      const currentAccount = () =>
        fetch(`${origin}/api/me`, { headers: recipientHeaders }).then((response) => response.json())
      expect(await currentAccount()).toMatchObject({
        account: { role: 'student', id: studentId, canSetPassword: true },
      })
      expect((await post(phoneSignIn, { phone: studentPhone, password })).status).toBe(401)
      expect(
        (await post('/api/auth/set-password', { newPassword: password }, recipientHeaders)).status,
      ).toBe(200)
      expect(await currentAccount()).not.toMatchObject({ account: { canSetPassword: true } })
      expect((await post(phoneSignIn, { phone: studentPhone, password })).status).toBe(200)
    } finally {
      await server?.close()
      const recipient = await pool.query(
        'SELECT auth_user_id FROM app_accounts WHERE student_id = $1',
        [studentId],
      )
      const recipientId = z.uuid().optional().parse(recipient.rows[0]?.auth_user_id)
      if (recipientId)
        await pool.query('DELETE FROM neon_auth.verification WHERE starts_with(value, $1)', [
          `${recipientId}:`,
        ])
      await pool.query('DELETE FROM app_accounts WHERE student_id = $1 OR auth_user_id = $2', [
        studentId,
        adminId,
      ])
      await pool.query('DELETE FROM students WHERE id = $1', [studentId])
      await pool.query('DELETE FROM teachers WHERE id = $1', [teacherId])
      await pool.query('DELETE FROM neon_auth."user" WHERE id IN ($1, $2)', [adminId, recipientId])
      await pool.end()
    }
  },
  20000,
)
