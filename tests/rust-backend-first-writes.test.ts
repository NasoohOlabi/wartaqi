import { randomBytes, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { expect, test } from 'vitest-runner'
import { neonSnapshotSchema } from '../shared/neon'
import { createIdentity } from './integration-identity'
import { startNodeIntegrationServer } from './integration-server'
import { startRustBackend } from './rust-backend-server'

const databaseUrl = process.env.TEST_RAILWAY_DATABASE_URL
const binary = process.env.TEST_RUST_SYNC_BINARY
const parity = databaseUrl && binary ? test : test.skip

parity(
  'Node and Rust commit equivalent first writes on independent migrated databases',
  async () => {
    if (!databaseUrl || !binary) throw new Error('Disposable Postgres and Rust binary required')
    const maintenance = new Pool({ connectionString: databaseUrl })
    const names: string[] = []
    const pools: Pool[] = []
    const servers: { close: () => Promise<void> }[] = []
    const [adminId, studentId, courseId, enrollmentId, requestId] = Array.from({ length: 5 }, () =>
      randomUUID(),
    )
    const phone = '+12025550180'
    const password = 'first-write-parity-fixture'
    const date = '2026-11-21'
    const event = (payload: Record<string, unknown>) => ({
      id: randomUUID(),
      actor: 'Synthetic administrator',
      clientTime: `${date}T12:00:00.000Z`,
      receivedAt: '',
      payload,
    })
    const attendance = { kind: 'attendance', studentId, enrollmentId, date }
    const present = event({ ...attendance, status: 'present' })
    const clear = event({ ...attendance, status: null })
    const note = event({
      kind: 'note',
      studentId,
      date,
      text: 'Synthetic note',
      tags: ['synthetic'],
    })
    const reversal = event({ kind: 'reversal', targetId: note.id, reason: 'Synthetic correction' })
    const rolledBack = event({ ...note.payload, text: 'This note must roll back' })

    async function fixture(url: string) {
      const name = `first_write_parity_${randomBytes(12).toString('hex')}`
      await maintenance.query(`CREATE DATABASE "${name}"`)
      names.push(name)
      const target = new URL(url)
      target.pathname = `/${name}`
      const pool = new Pool({ connectionString: target.toString() })
      pools.push(pool)
      for (const directory of ['railway', 'neon']) {
        const files = (await readdir(directory)).filter((file) => file.endsWith('.sql')).sort()
        for (const file of files) {
          const migration = await readFile(`${directory}/${file}`, 'utf8')
          await pool.query(migration.replace(/^\uFEFF/, ''))
        }
      }
      const accountId = await createIdentity(pool, 'Synthetic administrator', password)
      await pool.query(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1, $2, 'Synthetic administrator', 'read_write')",
        [adminId, accountId],
      )
      await pool.query(
        "INSERT INTO app_accounts (auth_user_id, role, teacher_id, verified_phone) VALUES ($1, 'administrator', $2, $3)",
        [accountId, adminId, phone],
      )
      await pool.query("INSERT INTO students (id, name) VALUES ($1, 'Synthetic learner')", [
        studentId,
      ])
      await pool.query("INSERT INTO courses (id, name) VALUES ($1, 'Synthetic course')", [courseId])
      await pool.query(
        'INSERT INTO course_enrollments (id, course_id, student_id) VALUES ($1, $2, $3)',
        [enrollmentId, courseId, studentId],
      )
      return { pool, accountId, url: target.toString() }
    }

    try {
      const reference = await fixture(databaseUrl)
      const candidate = await fixture(databaseUrl)
      const secret = randomBytes(32).toString('hex')
      const node = await startNodeIntegrationServer(reference.url, secret)
      servers.push(node)
      const rust = await startRustBackend(binary, candidate.url, node.origin, secret)
      servers.push(rust)
      const editTime = new Date().toISOString()

      for (const { runtime, endpoint, accountId, pool } of [
        { runtime: 'Node', endpoint: node.origin, ...reference },
        { runtime: 'Rust', endpoint: rust.origin, ...candidate },
      ]) {
        const post = (path: string, body: unknown, cookie?: string) =>
          fetch(`${endpoint}${path}`, {
            method: 'POST',
            headers: {
              origin: node.origin,
              'Content-Type': 'application/json',
              'x-user-id': accountId,
              ...(cookie && { cookie }),
            },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(10_000),
          }).catch((cause: unknown) => {
            throw new Error(`${runtime} POST ${path} failed`, { cause })
          })
        const signIn = await post('/api/auth/sign-in/phone', { phone, password })
        expect(signIn.status, `${runtime} phone sign-in`).toBe(200)
        const cookie = signIn.headers
          .getSetCookie()
          .map((item) => item.split(';')[0])
          .join('; ')
        async function expectWrite(path: string, body: unknown, status: number, reply?: unknown) {
          const response = await post(path, body, cookie)
          expect(response.status, `${runtime} POST ${path}`).toBe(status)
          if (reply !== undefined)
            expect(await response.json(), `${runtime} POST ${path}`).toEqual(reply)
          return response
        }

        for (const [mark, expectedEventId] of [
          [present, null],
          [clear, present.id],
        ] as const) {
          await expectWrite(
            '/api/attendance/sync',
            { accountId, records: [{ event: mark, expectedEventId }] },
            200,
            {
              outcomes: [
                {
                  id: mark.id,
                  kind: 'saved',
                  current: { eventId: mark.id, status: mark.payload.status },
                },
              ],
            },
          )
        }
        const noteResponse = await expectWrite('/api/events', { events: [note] }, 200)
        expect(
          neonSnapshotSchema.parse(await noteResponse.json()).events.map(({ id }) => id),
        ).toEqual([present.id, clear.id, note.id])
        // The reference appended reversals through the general ledger endpoint.
        if (runtime === 'Node') {
          const correction = await expectWrite('/api/events', { events: [reversal] }, 200)
          expect(
            neonSnapshotSchema.parse(await correction.json()).events.map(({ id }) => id),
          ).toEqual([present.id, clear.id, note.id, reversal.id])
        } else {
          await expectWrite('/api/events/correct', { events: [reversal] }, 200, { saved: 1 })
        }
        await expectWrite(
          '/api/events',
          {
            events: [
              rolledBack,
              { ...note, payload: { ...note.payload, text: 'Conflicting retry' } },
            ],
          },
          409,
        )
        await expectWrite(
          '/api/admin/enrollments/grades',
          {
            kind: 'grade-edit',
            requestId,
            editTime,
            id: enrollmentId,
            grant: { id: adminId, expiresAt: null },
            fields: { practical: { previous: null, next: 87.5 } },
          },
          200,
          { status: 'accepted' },
        )
        const ledger = await pool.query(
          'SELECT id, wartaq_event_payload(payload, payload_packed, student_id, enrollment_id) AS payload FROM events ORDER BY sequence',
        )
        expect(ledger.rows).toEqual(
          [present, clear, note, reversal].map(({ id, payload }) => ({ id, payload })),
        )
        const grade = await pool.query(
          'SELECT practical::float8, edit_time, edit_id FROM course_enrollments WHERE id = $1',
          [enrollmentId],
        )
        expect(grade.rows).toEqual([
          { practical: 87.5, edit_time: new Date(editTime), edit_id: requestId },
        ])
        const receipt = await pool.query('SELECT request_id FROM grade_sync_receipts')
        expect(receipt.rows).toEqual([{ request_id: requestId }])
      }
    } finally {
      try {
        for (const server of servers) await server.close()
        for (const pool of pools) await pool.end()
        for (const name of names) await maintenance.query(`DROP DATABASE "${name}"`)
      } finally {
        await maintenance.end()
      }
    }
  },
  60_000,
)
