import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'
import { makeEvent } from '../shared/ledger'
import { createMemoryCoordinator } from '@nasooholabi/sanad-core/sync'

import { neonSnapshotSchema } from '../shared/neon'
import { offlineAttendanceRecordSchema } from '../shared/offlineAttendance'
import { gradePath } from '../shared/gradeSync'
import { localGrant, grantStorageKey } from '../src/offlineAccess'
import { overlayNotebook } from '../src/offlineNotebookData'
import { legacyStaffBatch, legacyStaffBatchKey } from '../src/sanadOfflineLegacy'
import { prepareProfileEdit } from '../src/sanadOfflineJournal'

type Key = string | Key[]
type Range = { lower: Key; upper: Key }
type Row = { key: Key; value: unknown }
type Store = Map<string, Row>
type Stores = Map<string, Store>
type PendingRequest<T> = { result?: T; onsuccess?: () => void }
type Cursor = Row & { continue(): void; update(value: unknown): void; delete(): void }

function compare(left: Key, right: Key): number {
  if (typeof left === 'string') return typeof right === 'string' ? left.localeCompare(right) : -1
  if (typeof right === 'string') return 1
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const order = compare(left[i], right[i])
    if (order) return order
  }
  return left.length - right.length
}

/** Model asynchronous IDB requests and atomic completion without a browser or new dependency. */
function offlineBrowser() {
  const values = new Map<string, string>()
  const localStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() {
      return values.size
    },
  }
  const window = Object.assign(new EventTarget(), {
    location: new URL('https://synthetic.example/app'),
  })
  const databases = new Map<string, { stores: Stores; version: number }>()
  const lockNames: string[] = []
  const locks = createMemoryCoordinator()
  let transactionTail = Promise.resolve()
  let nextFailure: Error | undefined

  function transact(stores: Stores, mode: string) {
    const requests: (() => void)[] = []
    let error: Error | undefined
    let aborted = false
    const tx = {
      onabort: () => {},
      oncomplete: () => {},
      get error() {
        return error
      },
      abort() {
        aborted = true
      },
      objectStore(name: string) {
        const run = <T>(action: (rows: Store) => T) => {
          const request: PendingRequest<T> = {}
          const enqueue = () =>
            requests.push(() => {
              const rows = working.get(name)
              if (!rows) throw new Error('Missing store ' + name)
              request.result = action(rows)
              request.onsuccess?.()
            })
          enqueue()
          return { request, enqueue }
        }
        const include = (key: Key, range?: Range) =>
          !range || (compare(key, range.lower) >= 0 && compare(key, range.upper) <= 0)
        const ordered = (rows: Store, range?: Range) =>
          [...rows.values()]
            .filter(({ key }) => include(key, range))
            .sort((a, b) => compare(a.key, b.key))
        const cursor = (range?: Range) => {
          let current: Row | undefined
          const { request, enqueue } = run((rows): Cursor | null => {
            const row = ordered(rows, range).find(
              ({ key }) => !current || compare(key, current.key) > 0,
            )
            current = row
            return row
              ? {
                  ...structuredClone(row),
                  continue: enqueue,
                  update(value: unknown) {
                    rows.set(JSON.stringify(row.key), {
                      key: row.key,
                      value: structuredClone(value),
                    })
                  },
                  delete() {
                    rows.delete(JSON.stringify(row.key))
                  },
                }
              : null
          })
          return request
        }
        return {
          get: (key: Key) =>
            run((rows) => structuredClone(rows.get(JSON.stringify(key))?.value)).request,
          getAll: (range?: Range) =>
            run((rows) => ordered(rows, range).map(({ value }) => structuredClone(value))).request,
          getAllKeys: (range?: Range) =>
            run((rows) => ordered(rows, range).map(({ key }) => structuredClone(key))).request,
          put: (value: unknown, key: Key) =>
            run((rows) => {
              rows.set(JSON.stringify(key), { key, value: structuredClone(value) })
              return key
            }).request,
          add: (value: unknown, key: Key) =>
            run((rows) => {
              if (rows.has(JSON.stringify(key))) throw new Error('Duplicate key')
              rows.set(JSON.stringify(key), { key, value: structuredClone(value) })
              return key
            }).request,
          delete: (key: Key) => run((rows) => rows.delete(JSON.stringify(key))).request,
          openCursor: cursor,
          openKeyCursor: cursor,
        }
      },
    }
    let working: Stores
    transactionTail = transactionTail.then(() => {
      working = structuredClone(stores)
      try {
        for (const run of requests) {
          if (aborted) break
          run()
        }
        if (mode === 'readwrite' && nextFailure) {
          error = nextFailure
          nextFailure = undefined
          aborted = true
        }
      } catch (cause) {
        error = cause as Error
        aborted = true
      }
      if (aborted) tx.onabort()
      else {
        if (mode === 'readwrite') for (const [name, rows] of working) stores.set(name, rows)
        tx.oncomplete()
      }
    })
    return tx
  }

  vi.stubGlobal('localStorage', localStorage)
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const result = await request(
      url.pathname,
      new Headers(init?.headers).get('X-User-Id'),
      JSON.parse(String(init?.body)),
    )
    return result instanceof Response ? result : Response.json(result)
  })
  vi.stubGlobal('window', window)
  vi.stubGlobal('navigator', {
    onLine: true,
    locks: {
      request<T>(
        name: string,
        options: { ifAvailable?: boolean },
        run: (lock: object | null) => Promise<T>,
      ) {
        lockNames.push(name)
        return locks
          .run(name, async () => ({ value: await run({}) }), options)
          .then((value) => (value ? value.value : run(null)))
      },
    },
  })
  vi.stubGlobal('IDBKeyRange', { bound: (lower: Key, upper: Key) => ({ lower, upper }) })
  vi.stubGlobal('indexedDB', {
    open(name: string, version: number) {
      const current = databases.get(name) ?? { stores: new Map<string, Store>(), version: 0 }
      databases.set(name, current)
      const request = {
        result: {
          objectStoreNames: { contains: (store: string) => current.stores.has(store) },
          createObjectStore: (store: string) => current.stores.set(store, new Map()),
          transaction: (_stores: string | string[], mode: string) => transact(current.stores, mode),
          close() {},
        },
        onupgradeneeded: (_event: { oldVersion: number }) => {},
        onsuccess: () => {},
        transaction: {
          abort() {
            throw new Error('Upgrade aborted')
          },
        },
      }
      queueMicrotask(() => {
        if (current.version < version) {
          request.onupgradeneeded({ oldVersion: current.version })
          current.version = version
        } else if (current.version > version) throw new Error('Unexpected database version')
        request.onsuccess()
      })
      return request
    },
  })
  function seed(name: string, version: number, stores: string[]) {
    const existing = new Map(stores.map((store) => [store, new Map<string, Row>()]))
    databases.set(name, { stores: existing, version })
    return {
      write(store: string, key: Key, value: unknown) {
        existing.get(store)?.set(JSON.stringify(key), { key, value: structuredClone(value) })
      },
      read(store: string, key: Key) {
        return structuredClone(existing.get(store)?.get(JSON.stringify(key))?.value)
      },
    }
  }
  return {
    localStorage,
    window,
    lockNames,
    seed,
    abortNextWrite(reason: Error) {
      nextFailure = reason
    },
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
const request = vi.fn<(path: string, user: string | null, body: unknown) => Promise<unknown>>()
let browser: ReturnType<typeof offlineBrowser>
let offline: typeof import('../src/offlineAttendanceStore')
let sync: typeof import('../src/offlineAttendanceSync')
let grades: typeof import('../src/gradeSync')

beforeEach(async () => {
  vi.resetModules()
  browser = offlineBrowser()
  offline = await import('../src/offlineAttendanceStore')
  sync = await import('../src/offlineAttendanceSync')
  grades = await import('../src/gradeSync')
})
afterEach(() => request.mockReset())

const id = () => crypto.randomUUID()
const date = '2026-12-10'
const staffDatabase = 'halaqa-offline-attendance'
const userId = 'synthetic-staff-user'

function staff(
  browser: ReturnType<typeof offlineBrowser>,
  role: 'teacher' | 'administrator' = 'teacher',
) {
  const account = {
    id: id(),
    name: 'Synthetic Staff',
    canRead: true,
    canWrite: true,
    expiresAt: null,
    role,
  }
  const generation = id()
  browser.localStorage.setItem(grantStorageKey, JSON.stringify({ userId, generation, account }))
  const studentId = id()
  const enrollmentId = id()
  const courseId = id()
  const snapshot = neonSnapshotSchema.parse({
    teacher: account,
    students: [
      {
        kind: 'student',
        studentId,
        name: 'Synthetic Student',
        firstName: 'Synthetic',
        lastName: 'Student',
        group: '',
        active: true,
      },
    ],
    courses: [{ id: courseId, name: 'Synthetic Course', open: true }],
    enrollments: [
      {
        id: enrollmentId,
        studentId,
        courseId,
        level: '',
        practical: null,
        theory: null,
        active: true,
      },
    ],
    events: [],
  })
  const scope = { id: account.id, generation, role }
  const db = browser.seed(staffDatabase, 2, ['rosters', 'snapshots', 'pending', 'studentPending'])
  return { account, scope, snapshot, db, studentId, enrollmentId, generation }
}

function mark(
  studentId: string,
  enrollmentId: string,
  status: 'present' | 'absent' | 'excused',
  expectedEventId: string | null = null,
) {
  const event = makeEvent('Synthetic Staff', {
    kind: 'attendance',
    studentId,
    enrollmentId,
    date,
    status,
  })
  return offlineAttendanceRecordSchema.parse({ event, expectedEventId, editTime: event.editTime })
}

test('replays a legacy mark, durably rebases its successor and preserves a concurrent append', async () => {
  const { scope, snapshot, studentId, enrollmentId } = staff(browser)
  const db = browser.seed(staffDatabase, 1, ['rosters', 'snapshots', 'pending'])
  const key = offline.snapshotKey(userId)
  const first = mark(studentId, enrollmentId, 'present')
  const legacy = { ...first, event: { ...first.event, editTime: undefined }, editTime: undefined }
  const second = mark(studentId, enrollmentId, 'absent', first.event.id)
  const third = mark(studentId, enrollmentId, 'excused')
  const canonicalId = id()
  const generation = offline.snapshotGenerationNow()
  expect(await offline.cacheOfflineRoster(userId, snapshot, { key, revision: 0 }, generation)).toBe(
    true,
  )
  db.write('pending', userId, [
    { ...legacy, outcome: null },
    { ...second, outcome: null, scope },
  ])
  expect(await offline.revalidateOfflineQueue(userId, snapshot)).toBe(true)
  const before = await offline.readOfflineSnapshotRevision(userId)
  request
    .mockImplementationOnce(async (_path, _user, body) => {
      expect(JSON.stringify(body)).toBe(JSON.stringify({ accountId: userId, records: [legacy] }))
      await offline.queueNotebookOperations(userId, [third], [], true, key)
      return {
        outcomes: [
          {
            id: first.event.id,
            kind: 'unchanged',
            current: { eventId: canonicalId, status: 'present' },
          },
        ],
      }
    })
    .mockImplementationOnce(async (_path, _user, body) => {
      const rebased = { ...second, expectedEventId: canonicalId }
      expect(body).toEqual({ accountId: userId, records: [rebased] })
      expect(await offline.listPendingAttendance(userId)).toEqual([
        { ...rebased, outcome: null },
        { ...third, expectedEventId: second.event.id, outcome: null },
      ])
      expect(await offline.readOfflineSnapshotRevision(userId)).toBe(before + 1)
      return {
        outcomes: [
          {
            id: second.event.id,
            kind: 'saved',
            current: { eventId: second.event.id, status: 'absent' },
          },
        ],
      }
    })

  expect((await sync.syncOfflineAttendance(userId)).map(({ id: eventId }) => eventId)).toEqual([
    first.event.id,
    second.event.id,
  ])
  expect(request).toHaveBeenCalledTimes(2)
  expect(browser.lockNames).toEqual(['halaqa-offline-sync:' + userId])
  expect(await offline.listPendingAttendance(userId)).toEqual([
    { ...third, expectedEventId: second.event.id, outcome: null },
  ])
  expect(
    await offline.cacheOfflineRoster(userId, snapshot, { key, revision: before }, generation),
  ).toBe(false)
  const saved = await offline.getOfflineSnapshot(userId)
  expect(saved?.attendance).toEqual([
    { studentId, enrollmentId, date, eventId: second.event.id, status: 'absent' },
  ])
  expect(saved?.notebook?.events).toEqual([second.event])
})

test('rolls back a failed attendance acknowledgement and later retries the exact stored edit', async () => {
  const { db, scope, snapshot, studentId, enrollmentId } = staff(browser)
  const key = offline.snapshotKey(userId)
  const first = mark(studentId, enrollmentId, 'present')
  const after = mark(studentId, enrollmentId, 'excused', first.event.id)
  const rows = [first, after].map((record) => ({ ...record, outcome: null, scope }))
  const applied = {
    id: first.event.id,
    kind: 'saved',
    current: { eventId: first.event.id, status: 'present' },
  }
  await offline.cacheOfflineRoster(
    userId,
    snapshot,
    { key, revision: 0 },
    offline.snapshotGenerationNow(),
  )
  db.write('pending', userId, rows)
  const before = offline.snapshotGenerationNow()
  request.mockImplementationOnce(async () => {
    browser.abortNextWrite(new Error('Synthetic disk failure'))
    return { outcomes: [applied] }
  })
  await expect(sync.syncOfflineAttendance(userId)).rejects.toThrow('Synthetic disk failure')
  expect(request).toHaveBeenCalledTimes(1)
  expect(db.read('pending', userId)).toEqual(rows)
  expect(await offline.readOfflineSnapshotRevision(userId)).toBe(1)
  expect(offline.committedOverlay(userId, before).attendance).toEqual([])

  // The earlier event was already applied. Its receipt can report a newer current event.
  const newer = id()
  request
    .mockResolvedValueOnce({
      outcomes: [{ ...applied, current: { eventId: newer, status: 'absent' } }],
    })
    .mockResolvedValueOnce({
      outcomes: [{ id: after.event.id, kind: 'id_conflict', current: null }],
    })
  expect((await sync.syncOfflineAttendance(userId)).map(({ kind }) => kind)).toEqual([
    'saved',
    'id_conflict',
  ])
  expect(request.mock.calls[0][2]).toEqual(request.mock.calls[1][2])
  expect(request.mock.calls[2][2]).toEqual({ accountId: userId, records: [after] })
  expect(offline.committedOverlay(userId, before).attendance).toEqual([])
  expect((await offline.getOfflineSnapshot(userId))?.attendance[0]?.eventId).toBe(newer)
  expect((await offline.listPendingAttendance(userId))[0]?.outcome?.kind).toBe('id_conflict')
  await sync.syncOfflineAttendance(userId, true)
  expect(request).toHaveBeenCalledTimes(3)
})

test('rejects a mismatched batch receipt before acknowledging any row', async () => {
  const { db, scope, studentId, enrollmentId } = staff(browser)
  const first = mark(studentId, enrollmentId, 'present')
  const other = mark(studentId, id(), 'excused')
  const rows = [first, other].map((record) => ({ ...record, outcome: null, scope }))
  db.write('pending', userId, rows)
  request.mockResolvedValue({
    outcomes: [
      { id: first.event.id, kind: 'saved', current: null },
      { id: id(), kind: 'saved', current: null },
    ],
  })
  await expect(sync.syncOfflineAttendance(userId)).rejects.toThrow('did not match')
  expect(db.read('pending', userId)).toEqual(rows)
  expect(request).toHaveBeenCalledTimes(1)
})

test('quarantines ineligible rows and rejects a receipt after the active grant changes', async () => {
  const { db, scope, snapshot, studentId, enrollmentId, account, generation } = staff(browser)
  const inScope = mark(studentId, enrollmentId, 'present')
  const inaccessible = mark(id(), enrollmentId, 'absent')
  const otherWriter = { ...scope, id: id() }
  db.write('pending', userId, [
    { ...inScope, scope, outcome: null },
    { ...inaccessible, scope, outcome: null },
    { ...mark(studentId, enrollmentId, 'excused'), scope: otherWriter, outcome: null },
  ])
  expect(await offline.revalidateOfflineQueue(userId, snapshot)).toBe(true)
  expect(await offline.listPendingAttendance(userId)).toEqual([{ ...inScope, outcome: null }])
  request.mockImplementationOnce(async () => {
    browser.localStorage.setItem(
      grantStorageKey,
      JSON.stringify({ userId, account, generation: id() }),
    )
    return { outcomes: [{ id: inScope.event.id, kind: 'saved', current: null }] }
  })
  expect(await sync.syncOfflineAttendance(userId)).toEqual([])
  expect(await offline.listPendingAttendance(userId)).toEqual([])
  expect(db.read('pending', userId)).toEqual([
    { ...inScope, scope, outcome: null },
    { ...inaccessible, scope, outcome: null, quarantined: true },
    expect.objectContaining({ scope: otherWriter }),
  ])
  expect(localGrant(userId)?.generation).not.toBe(generation)
})

test('holds the profile receipt across readback and rejects a malformed success without another POST', async () => {
  const { snapshot, studentId, db } = staff(browser)
  const key = offline.snapshotKey(userId)
  const start = offline.snapshotGenerationNow()
  await offline.cacheOfflineRoster(userId, snapshot, { key, revision: 0 }, start)
  const operation = prepareProfileEdit({
    studentId,
    expected: { firstName: 'Synthetic' },
    changes: { firstName: 'Submitted' },
  })
  await offline.queueNotebookOperations(userId, [], [operation], false)
  const stored = db.read('studentPending', userId)
  request.mockResolvedValueOnce({ id: operation.id, kind: 'saved', currentWhatsapp: null })
  await expect(sync.syncOfflineStudent(userId)).rejects.toThrow('did not include the saved values')
  expect(db.read('studentPending', userId)).toEqual(stored)
  expect(request).toHaveBeenCalledTimes(1)

  const profile = {
    firstName: 'Canonical',
    lastName: 'Student',
    birthYear: null,
    location: null,
    whatsapp: null,
  }
  request.mockResolvedValueOnce({ id: operation.id, kind: 'saved', currentWhatsapp: null, profile })
  expect(await sync.syncOfflineStudent(userId)).toEqual([
    { id: operation.id, kind: 'saved', currentWhatsapp: null, profile },
  ])
  expect(request.mock.calls[0][2]).toEqual({ accountId: userId, operation })
  expect(request.mock.calls[1]).toEqual(request.mock.calls[0])
  expect(await offline.listPendingStudent(userId)).toEqual([])
  expect((await offline.getOfflineSnapshot(userId))?.notebook?.students[0].name).toBe(
    'Canonical Student',
  )
  const accepted = offline.committedOverlay(userId, start)
  expect(overlayNotebook(snapshot, accepted.attendance, accepted.students).students[0].name).toBe(
    'Canonical Student',
  )
})

test('leaves old grade operations intact on stale local 409 and explicitly recovers the original grant', async () => {
  const { account, generation } = staff(browser, 'administrator')
  const scope = grades.gradeScope(userId)!
  const db = browser.seed('wartaq-grade-sync', 1, ['grades'])
  const operation = {
    kind: 'grade-edit' as const,
    requestId: id(),
    id: id(),
    grant: { id: account.id, expiresAt: null },
    fields: { practical: { previous: 51, next: 72 } },
  }
  const before = { operation, label: 'Synthetic', outcome: null }
  const key = [userId, generation, operation.id]
  db.write('grades', key, before)
  request.mockImplementationOnce(async () => {
    browser.window.dispatchEvent(
      Object.assign(new Event('storage'), {
        key: 'halaqa-session-change',
        newValue: id(),
      }),
    )
    return { status: 'accepted' }
  })
  await grades.replayGrades(scope)
  expect(request.mock.calls).toEqual([[gradePath, userId, operation]])
  expect(db.read('grades', key)).toEqual(before)

  request.mockResolvedValueOnce(Response.json({ error: 'conflict' }, { status: 409 }))
  await grades.replayGrades(scope)
  const blocked = { ...before, outcome: { status: 'blocked' as const } }
  expect(db.read('grades', key)).toEqual(blocked)
  const newGrant = { ...account, expiresAt: new Date(Date.now() + 60_000).toISOString() }
  browser.localStorage.setItem(
    grantStorageKey,
    JSON.stringify({ userId, generation: id(), account: newGrant }),
  )
  const renewed = grades.gradeScope(userId)!
  await grades.replayGrades(renewed, true)
  expect(request).toHaveBeenCalledTimes(2)
  request.mockResolvedValueOnce({ status: 'accepted' })
  await grades.retryRecoveredGrade(renewed, { ...blocked, generation })
  expect(request.mock.calls[2]).toEqual([
    gradePath,
    userId,
    {
      kind: 'recover-grade-edit',
      operation,
      grant: { id: account.id, expiresAt: newGrant.expiresAt },
    },
  ])
  expect(db.read('grades', key)).toBeUndefined()
})

test('never deletes a newer grade row when an older receipt completes', async () => {
  const { generation } = staff(browser, 'administrator')
  const scope = grades.gradeScope(userId)!
  const db = browser.seed('wartaq-grade-sync', 1, ['grades'])
  const enrollmentId = id()
  const key = [userId, generation, enrollmentId]
  const previous = { practical: null, theory: null, notes: '' }
  const next = { ...previous, theory: 88 }
  await grades.queueGradeEdit({ scope, id: enrollmentId, label: 'Synthetic', previous, next })
  const item = db.read('grades', key) as Parameters<typeof grades.resolveGradeEdit>[1]
  expect(item.operation).toMatchObject({
    id: enrollmentId,
    editTime: expect.any(String),
    fields: { theory: { previous: null, next: 88 } },
  })
  const replacement = { ...item, operation: { ...item.operation, requestId: id() } }
  request.mockImplementationOnce(async () => {
    db.write('grades', key, replacement)
    return { status: 'accepted' }
  })
  const accepted = vi.fn()
  browser.window.addEventListener('wartaq-grade-accepted', accepted)
  await grades.replayGrades(scope)
  expect(db.read('grades', key)).toEqual(replacement)
  expect(accepted).not.toHaveBeenCalled()
  await grades.resolveGradeEdit(scope, { ...item, generation }, false)
  expect(db.read('grades', key)).toEqual(replacement)
  request.mockResolvedValueOnce({ status: 'accepted' })
  await grades.replayGrades(scope)
  expect(request.mock.calls.map((call) => call[2])).toEqual([item.operation, replacement.operation])
  expect(db.read('grades', key)).toBeUndefined()
  expect(accepted).toHaveBeenCalledTimes(1)
})

test('preserves and conditionally clears a pre-Sanad pending batch under its existing tab lock', async () => {
  const key = legacyStaffBatchKey('https://synthetic.example', id())
  const elsewhere = legacyStaffBatchKey('https://synthetic.example', id())
  const event = makeEvent('Synthetic Staff', {
    kind: 'reversal',
    targetId: id(),
    reason: 'Duplicate mark',
  })
  const raw = JSON.stringify([event], null, 2)
  browser.localStorage.setItem(key, raw)
  browser.localStorage.setItem(elsewhere, 'corrupted but belongs to a different account')
  const guard = legacyStaffBatch(key)
  await guard.lock(async () => {
    const shown = guard.readForRetry()!
    expect(shown.records).toEqual([event])
    expect(shown.raw).toBe(raw)
    await expect(guard.lock(() => {})).rejects.toThrow('Another tab')
    browser.localStorage.setItem(key, JSON.stringify([event]))
    expect(() => guard.clear(shown)).toThrow('changed in another tab')
    guard.clear(guard.readForRetry()!)
  })
  expect(browser.localStorage.getItem(key)).toBeNull()
  expect(browser.localStorage.getItem(elsewhere)).toBe(
    'corrupted but belongs to a different account',
  )
  browser.localStorage.setItem(key, '')
  expect(() => guard.readForRetry()).toThrow('corrupted')
  expect(browser.lockNames).toEqual([key, key])
})

test('retries ambiguous delivery with the same body and accepts an already-applied mark once', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { db, scope, snapshot, studentId, enrollmentId } = staff(browser)
  const key = offline.snapshotKey(userId)
  const record = mark(studentId, enrollmentId, 'present')
  await offline.cacheOfflineRoster(
    userId,
    snapshot,
    { key, revision: 0 },
    offline.snapshotGenerationNow(),
  )
  db.write('pending', userId, [{ ...record, scope, outcome: null }])
  const server = new Map<string, unknown>()
  const started = Promise.withResolvers<void>()
  request
    .mockImplementationOnce(async (_path, _user, body) => {
      server.set(record.event.id, body)
      started.resolve()
      throw new TypeError('Connection closed after the synthetic commit')
    })
    .mockImplementationOnce(async (_path, _user, body) => {
      expect(body).toEqual(server.get(record.event.id))
      return {
        outcomes: [
          {
            id: record.event.id,
            kind: 'saved',
            current: { eventId: record.event.id, status: 'present' },
          },
        ],
      }
    })
  const delivery = sync.syncOfflineAttendance(userId)
  await started.promise
  expect(await offline.listPendingAttendance(userId)).toEqual([{ ...record, outcome: null }])
  await vi.advanceTimersByTimeAsync(500)
  expect((await delivery).map(({ id: saved }) => saved)).toEqual([record.event.id])
  expect(request.mock.calls).toEqual([
    ['/api/attendance/sync', userId, { accountId: userId, records: [record] }],
    ['/api/attendance/sync', userId, { accountId: userId, records: [record] }],
  ])
  expect(await offline.listPendingAttendance(userId)).toEqual([])
  expect((await offline.getOfflineSnapshot(userId))?.notebook?.events).toEqual([record.event])
})

test('only continues a conflicted mark chain when the predecessor has an edit time', async () => {
  const { db, scope, studentId, enrollmentId } = staff(browser)
  const first = mark(studentId, enrollmentId, 'present')
  const second = mark(studentId, enrollmentId, 'absent', first.event.id)
  const receipt = {
    id: first.event.id,
    kind: 'conflict' as const,
    current: { eventId: id(), status: 'excused' as const },
  }
  db.write('pending', userId, [
    { ...first, editTime: undefined, outcome: receipt, scope },
    { ...second, outcome: null, scope },
  ])
  expect(sync.attendanceWillSend(await offline.listPendingAttendance(userId), false)).toBe(false)
  expect(await sync.syncOfflineAttendance(userId, true)).toEqual([])
  expect(request).not.toHaveBeenCalled()

  db.write('pending', userId, [
    { ...first, outcome: receipt, scope },
    { ...second, outcome: null, scope },
  ])
  expect(sync.attendanceWillSend(await offline.listPendingAttendance(userId), false)).toBe(true)
  request.mockResolvedValueOnce({
    outcomes: [
      {
        id: second.event.id,
        kind: 'saved',
        current: { eventId: second.event.id, status: 'absent' },
      },
    ],
  })
  expect((await sync.syncOfflineAttendance(userId)).map(({ id: saved }) => saved)).toEqual([
    second.event.id,
  ])
  expect(request.mock.calls).toEqual([
    ['/api/attendance/sync', userId, { accountId: userId, records: [second] }],
  ])
  expect(await offline.listPendingAttendance(userId)).toEqual([{ ...first, outcome: receipt }])
})
