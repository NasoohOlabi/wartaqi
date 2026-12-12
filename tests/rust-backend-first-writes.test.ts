import { randomBytes, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { Pool } from 'pg'
import { expect, test } from 'vitest-runner'
import { z } from 'zod'
import { attendanceScopeKey, projectEvents, type Payload } from '../shared/ledger'
import { neonSnapshotSchema } from '../shared/neon'
import { notebookSummarySchema } from '../src/notebookSummary'
import { createIdentity } from './integration-identity'
import { startNodeIntegrationServer } from './integration-server'
import { startRustBackend } from './rust-backend-server'

const databaseUrl = process.env.TEST_RAILWAY_DATABASE_URL
const binary = process.env.TEST_RUST_SYNC_BINARY
const parity = databaseUrl && binary ? test : test.skip

parity(
  'Node and Rust commit equivalent first writes and focused Rust reads match the full notebook',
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

    async function verifyNotebookFocus(pool: Pool, endpoint: string, headers: HeadersInit) {
      const snapshotPayload = {
        kind: 'student',
        studentId,
        name: 'Synthetic learner',
        group: '',
        active: true,
      } satisfies Payload
      async function padHistory(count: number) {
        await pool.query(
          `INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload)
           SELECT gen_random_uuid(), $1, $2, 'Synthetic administrator', now(), $3
           FROM generate_series(1, $4::int)`,
          [adminId, studentId, snapshotPayload, count],
        )
      }
      async function append(payload: Payload, clientTime: string) {
        const id = randomUUID()
        await pool.query(
          `INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload, enrollment_id)
           VALUES ($1, $2, $3, 'Synthetic administrator', $4, $5, $6)`,
          [
            id,
            adminId,
            studentId,
            clientTime,
            payload,
            payload.kind === 'attendance' ? (payload.enrollmentId ?? null) : null,
          ],
        )
        return id
      }
      const viewSchema = neonSnapshotSchema.extend({ focus: z.unknown().optional() })
      async function readView(path: string, previousTag?: string) {
        const requestHeaders = new Headers(headers)
        if (previousTag) requestHeaders.set('if-none-match', previousTag)
        const response = await fetch(`${endpoint}/api/notebook${path}`, {
          headers: requestHeaders,
          signal: AbortSignal.timeout(10_000),
        })
        expect(response.status, path).toBe(200)
        return { view: viewSchema.parse(await response.json()), tag: response.headers.get('etag') }
      }

      const cutoff = 8_000
      const pageSize = 100
      // Reuse the four first-write records, including the selected day's clear.
      // Leave space for four more records and a page between the correction and its target.
      await padHistory(cutoff - 4 - 4 - pageSize)
      const legacyDate = '2026-11-20'
      const legacyId = await append(
        { kind: 'attendance', studentId, enrollmentId, date: legacyDate, status: 'early' },
        `${legacyDate}T14:00:00Z`,
      )
      const overriddenId = await append(
        { kind: 'attendance', studentId, enrollmentId, date: legacyDate, status: 'absent' },
        `${legacyDate}T09:00:00Z`,
      )
      const survivingNoteId = await append(
        { kind: 'note', studentId, date, text: 'Surviving note', tags: ['synthetic'] },
        `${date}T15:00:00Z`,
      )
      await padHistory(pageSize)
      const correctionId = await append(
        { kind: 'reversal', targetId: overriddenId, reason: 'Correct the older mark' },
        `${legacyDate}T07:00:00Z`,
      )

      const summaryPath = `?focusView=summary&focusCourse=${courseId}`
      const atCutoff = await readView(summaryPath)
      expect(atCutoff.view.events).toHaveLength(cutoff)
      expect(atCutoff.view.focus).toBeUndefined()
      if (!atCutoff.tag) throw new Error('Missing notebook validator at 8,000 events')

      await padHistory(1)
      const full = (await readView('')).view
      expect(full.events).toHaveLength(cutoff + 1)
      expect(full.focus).toBeUndefined()
      expect(full.events.slice(0, -1)).toEqual(atCutoff.view.events)
      const canonical = projectEvents(full.events)
      expect(canonical.attendance.map(({ event, value }) => [event.id, value.status])).toEqual([
        [legacyId, 'present'],
      ])
      expect(
        canonical.attendanceVersions.get(attendanceScopeKey({ studentId, enrollmentId, date })),
      ).toMatchObject({ event: { id: clear.id }, value: null })
      expect(canonical.notes.map(({ event }) => event.id)).toEqual([survivingNoteId])
      expect(canonical.reversed.has(overriddenId)).toBe(true)

      const summary = await readView(summaryPath, atCutoff.tag)
      expect(summary.tag).toMatch(/^W\/"[a-f0-9]+"$/)
      expect(summary.tag).not.toBe(atCutoff.tag)
      expect(summary.view.events).toEqual([])
      const decoded = z
        .object({ kind: z.literal('summary'), summary: notebookSummarySchema })
        .parse(summary.view.focus)
      expect(decoded.summary.attendance).toEqual(
        canonical.attendance.map(({ value }) => ({ value })),
      )
      expect(decoded.summary.noteCounts).toEqual(new Map([[studentId, canonical.notes.length]]))

      const session = (
        await readView(`?focusView=session&focusDate=${date}&focusCourse=${courseId}`)
      ).view
      expect(session.focus).toEqual({ kind: 'session', recordedEnrollmentIds: [enrollmentId] })
      expect(projectEvents(session.events).attendanceVersions).toEqual(canonical.attendanceVersions)

      const historyFocusSchema = z.object({
        kind: z.literal('history'),
        nextBefore: z.string().regex(/^[1-9]\d*$/),
        reversedIds: z.array(z.uuid()),
      })
      const historyPath = `?focusView=history&focusCourse=${courseId}&focusStudent=${studentId}`
      const newer = (await readView(historyPath)).view
      const newerFocus = historyFocusSchema.parse(newer.focus)
      expect(newer.events).toEqual(full.events.slice(-pageSize))
      expect(newer.events.some(({ id }) => id === correctionId)).toBe(true)
      expect(newerFocus.reversedIds).toEqual([])

      const older = (await readView(`${historyPath}&focusBefore=${newerFocus.nextBefore}`)).view
      expect(older.events).toEqual(full.events.slice(-2 * pageSize, -pageSize))
      expect(older.events.some(({ id }) => id === overriddenId)).toBe(true)
      expect(historyFocusSchema.parse(older.focus).reversedIds).toEqual([overriddenId])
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
        if (runtime === 'Rust') {
          // Simulate another sync holding a different mark while we retry the batch.
          const peer = await pool.connect()
          try {
            await peer.query('BEGIN')
            await peer.query(
              "SELECT pg_advisory_xact_lock_shared(hashtextextended('attendance-ledger', 0))",
            )
            await peer.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1))', [
              `mark:${randomUUID()}:2026-11-18`,
            ])
            await expectWrite(
              '/api/attendance/sync',
              {
                accountId,
                records: [
                  { event: present, expectedEventId: null },
                  { event: clear, expectedEventId: present.id },
                ],
              },
              200,
            )
          } finally {
            await peer.query('ROLLBACK')
            peer.release()
          }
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
        if (runtime === 'Rust')
          await verifyNotebookFocus(pool, endpoint, {
            cookie,
            origin: node.origin,
            'x-user-id': accountId,
          })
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
