import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { z } from 'zod'
import { createIdentity } from './integration-identity'
import { startIntegrationServer } from './integration-server'

const password = 'synthetic-messaging-fixture-password'
type Actor = { subject: string; cookie: string }

export async function messagingFixture(databaseUrl: string) {
  const maintenance = new Pool({ connectionString: databaseUrl })
  const name = `wartaq_messages_${randomBytes(8).toString('hex')}`
  const url = new URL(databaseUrl)
  url.pathname = `/${name}`
  const pool = new Pool({ connectionString: url.toString() })
  const servers: Awaited<ReturnType<typeof startIntegrationServer>>[] = []
  const secret = randomBytes(32).toString('hex')
  let created = false
  async function close() {
    try {
      await Promise.all(servers.map((server) => server.close()))
      await pool.end()
      if (created) await maintenance.query(`DROP DATABASE "${name}" WITH (FORCE)`)
    } finally {
      await maintenance.end()
    }
  }
  try {
    await maintenance.query(`CREATE DATABASE "${name}"`)
    created = true
    for (const directory of ['railway', 'neon']) {
      const migrations = (await readdir(directory)).filter((file) => file.endsWith('.sql')).sort()
      for (const migration of migrations) {
        await pool.query(
          (await readFile(`${directory}/${migration}`, 'utf8')).replace(/^\uFEFF/, ''),
        )
      }
    }
    async function start() {
      const server = await startIntegrationServer(url.toString(), secret)
      servers.push(server)
      return server.origin
    }
    const origin = await start()

    let phoneSuffix = 100
    const nextPhone = () => `+1202555${String(phoneSuffix++).padStart(4, '0')}`
    async function signIn(subject: string, phone: string) {
      const response = await fetch(`${origin}/api/auth/sign-in/phone`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ phone, password }),
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) throw new Error(`Fixture sign-in returned ${response.status}`)
      const cookie = response.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .find((value) => value.includes('session_token='))
      if (!cookie) throw new Error('Fixture sign-in did not set a session cookie')
      return { subject, cookie }
    }

    async function session(subject: string) {
      const token = randomBytes(32).toString('hex')
      await pool.query(
        'INSERT INTO neon_auth.session (token, "userId", "expiresAt") VALUES ($1, $2, now() + interval \'1 hour\')',
        [token, subject],
      )
      const signature = createHmac('sha256', secret).update(token).digest('base64')
      return {
        subject,
        cookie: `better-auth.session_token=${token}.${encodeURIComponent(signature)}`,
      }
    }

    async function staff(label: string, role: 'administrator' | 'teacher') {
      const subject = await createIdentity(pool, label, password)
      const phone = nextPhone()
      const id = randomUUID()
      await pool.query(
        'INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1, $2, $3, $4)',
        [id, subject, label, 'read_write'],
      )
      await pool.query(
        'INSERT INTO app_accounts (auth_user_id, role, teacher_id, verified_phone) VALUES ($1, $2, $3, $4)',
        [subject, role, id, phone],
      )
      return { ...(await session(subject)), id }
    }

    async function student(label: string, phoneSignIn = false) {
      const subject = await createIdentity(pool, label, password)
      const phone = nextPhone()
      const id = randomUUID()
      await pool.query('INSERT INTO students (id, name) VALUES ($1, $2)', [id, label])
      await pool.query(
        "INSERT INTO app_accounts (auth_user_id, role, student_id, verified_phone) VALUES ($1, 'student', $2, $3)",
        [subject, id, phone],
      )
      const actor = phoneSignIn ? await signIn(subject, phone) : await session(subject)
      return { ...actor, id }
    }

    async function withdrawnAccount(label: string) {
      const actor = await student(label)
      await pool.query('DELETE FROM app_accounts WHERE auth_user_id = $1', [actor.subject])
      return actor
    }

    async function course(label: string) {
      const id = randomUUID()
      await pool.query('INSERT INTO courses (id, name) VALUES ($1, $2)', [id, label])
      return id
    }

    async function enroll(courseId: string, studentId: string, teacherId: string | null) {
      const id = randomUUID()
      await pool.query(
        'INSERT INTO course_enrollments (id, course_id, student_id, teacher_id) VALUES ($1, $2, $3, $4)',
        [id, courseId, studentId, teacherId],
      )
      return id
    }

    return { close, pool, origin, start, withdrawnAccount, staff, student, course, enroll }
  } catch (error) {
    await close()
    throw error
  }
}

export function messagingRequest(
  origin: string,
  actor: Actor,
  path: string,
  body?: unknown,
  headers?: HeadersInit,
) {
  const requestHeaders = new Headers(headers)
  if (!requestHeaders.has('origin')) requestHeaders.set('origin', origin)
  if (!requestHeaders.has('cookie')) requestHeaders.set('cookie', actor.cookie)
  if (!requestHeaders.has('x-user-id')) requestHeaders.set('x-user-id', actor.subject)
  if (body !== undefined) requestHeaders.set('content-type', 'application/json')
  return fetch(`${origin}/api/messages/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  })
}

export const messageSchema = z.object({
  id: z.uuid(),
  sequence: z.number().int().positive(),
  body: z.string(),
  senderName: z.string(),
  mine: z.boolean(),
  createdAt: z.iso.datetime(),
})
export const messagePage = z.object({ messages: z.array(messageSchema), hasMore: z.boolean() })
export const sendResponse = z.object({ message: messageSchema })
