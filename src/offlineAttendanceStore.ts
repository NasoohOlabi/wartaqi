import { z } from 'zod'
import { makeEvent, projectEvents, statusSchema } from '../shared/ledger'
import { neonSnapshotSchema, type NeonSnapshot } from '../shared/neon'
import {
  offlineProfileOperationSchema,
  offlineStudentOperationSchema,
  offlineStudentOutcomeSchema,
  profileFields,
  type EditableProfile,
  type ProfileField,
} from '../shared/offlineStudent'
import {
  offlineAttendanceOutcomeSchema,
  offlineAttendanceRecordSchema,
  offlineAttendanceResponseSchema,
} from '../shared/offlineAttendance'
import { localGrant, offlineAccess, offlineWriteScope } from './offlineAccess'
import { applyStudentProfile } from './offlineNotebookData'

export function snapshotKey(userId: string) {
  const grant = localGrant(userId)
  return grant ? JSON.stringify([userId, grant.generation]) : userId
}

const scopedSnapshotKeySchema = z.tuple([z.string(), z.uuid()])

function scopedSnapshotKey(key: string) {
  try {
    return scopedSnapshotKeySchema.safeParse(JSON.parse(key)).data
  } catch {
    return undefined
  }
}

function canReadSnapshot(userId: string, key: string) {
  const grant = localGrant(userId)
  if (grant) {
    if (grant.account.role === 'student') return false
    if (JSON.stringify([userId, grant.generation]) === key) return true
    const lease = offlineAccess()
    return (
      key === userId &&
      lease?.userId === userId &&
      lease.teacher?.id === grant.account.id &&
      lease.teacher.role === grant.account.role &&
      lease.teacher.canWrite === grant.account.canWrite
    )
  }
  return key === userId && offlineAccess()?.userId === userId
}

const revisionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('unknown') }),
  z.object({
    kind: z.literal('confirmed'),
    eventId: z.uuid().nullable(),
    status: statusSchema.nullable(),
  }),
])
export const preparedRosterSchema = z.object({
  courseId: z.uuid(),
  courseName: z.string(),
  date: z.iso.date(),
  students: z.array(
    z.object({
      studentId: z.uuid(),
      enrollmentId: z.uuid(),
      name: z.string(),
      group: z.string(),
      level: z.string(),
      revision: revisionSchema,
    }),
  ),
})
export type PreparedRoster = z.infer<typeof preparedRosterSchema>

export const syncResponseSchema = offlineAttendanceResponseSchema
export type AttendanceOutcome = z.infer<typeof offlineAttendanceOutcomeSchema>
const pendingSchema = offlineAttendanceRecordSchema.extend({
  outcome: offlineAttendanceOutcomeSchema.nullable(),
})
export type PendingAttendance = z.infer<typeof pendingSchema>

const queueScopeSchema = z.object({
  generation: z.string(),
  id: z.uuid(),
  role: z.enum(['teacher', 'administrator']),
})
const queueMetadata = {
  scope: queueScopeSchema.optional(),
  quarantined: z.literal(true).optional(),
}
const attendanceQueueSchema = z.array(pendingSchema.extend(queueMetadata))
type QueueScope = z.infer<typeof queueScopeSchema>
type QueueMetadata = { scope?: QueueScope; quarantined?: true }

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('halaqa-offline-attendance', 2)
    let blocked = false
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('rosters'))
        request.result.createObjectStore('rosters')
      if (!request.result.objectStoreNames.contains('pending'))
        request.result.createObjectStore('pending')
      if (!request.result.objectStoreNames.contains('snapshots'))
        request.result.createObjectStore('snapshots')
      if (!request.result.objectStoreNames.contains('studentPending'))
        request.result.createObjectStore('studentPending')
    }
    request.onsuccess = () => {
      if (blocked) {
        request.result.close()
        return
      }
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => {
      blocked = true
      reject(new Error('Offline storage is blocked by another tab.'))
    }
  })
}

async function transaction<T>(
  store: 'rosters' | 'pending' | 'snapshots' | 'studentPending',
  mode: IDBTransactionMode,
  run: (object: IDBObjectStore, done: (value: T) => void) => void,
): Promise<T> {
  const db = await openDatabase()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode)
      let result: T
      run(tx.objectStore(store), (value) => {
        result = value
      })
      tx.oncomplete = () => resolve(result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('Offline storage transaction aborted.'))
    })
  } finally {
    db.close()
  }
}

function activeQueueScope(userId: string, key: string) {
  return snapshotKey(userId) === key ? offlineWriteScope(userId) : null
}

function isQueueScopeCurrent(userId: string, key: string, scope: QueueScope) {
  const active = activeQueueScope(userId, key)
  return (
    active?.generation === scope.generation && active.id === scope.id && active.role === scope.role
  )
}

function requireQueueScope(userId: string, key: string) {
  const scope = activeQueueScope(userId, key)
  if (!scope) throw new Error('Offline access has expired or been withdrawn.')
  return scope
}

function belongsToQueue(item: QueueMetadata, scope: QueueScope) {
  return (
    !item.quarantined &&
    item.scope?.generation === scope.generation &&
    item.scope.id === scope.id &&
    item.scope.role === scope.role
  )
}

function acceptsOutcome(item: QueueMetadata, userId: string, key: string) {
  return (
    item.scope &&
    (JSON.stringify([userId, item.scope.generation]) === key ||
      (key === userId && activeQueueScope(userId, key)?.generation === item.scope.generation))
  )
}

const queueChangeEvent = 'halaqa-offline-queue-change'

function notifyQueueChanged() {
  window.dispatchEvent(new Event(queueChangeEvent))
  try {
    localStorage.setItem(queueChangeEvent, crypto.randomUUID())
  } catch {
    // The committed change is still visible in this tab.
  }
}

export function subscribeOfflineQueue(refresh: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === queueChangeEvent) refresh()
  }
  window.addEventListener(queueChangeEvent, refresh)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(queueChangeEvent, refresh)
    window.removeEventListener('storage', onStorage)
  }
}

export async function listPendingAttendance(
  userId: string,
  key = snapshotKey(userId),
): Promise<PendingAttendance[]> {
  const scope = activeQueueScope(userId, key)
  if (!scope) return []
  const queue = await transaction<z.infer<typeof attendanceQueueSchema>>(
    'pending',
    'readonly',
    (store, done) => {
      const request = store.get(userId)
      request.onsuccess = () => done(attendanceQueueSchema.parse(request.result ?? []))
    },
  )
  return isQueueScopeCurrent(userId, key, scope)
    ? queue.filter((item) => belongsToQueue(item, scope)).map((item) => pendingSchema.parse(item))
    : []
}
export function attendanceKey(item: PendingAttendance) {
  const payload = item.event.payload
  return JSON.stringify([payload.studentId, payload.enrollmentId, payload.date])
}
export async function recordAttendanceOutcome(
  userId: string,
  outcome: AttendanceOutcome,
  cacheKey = snapshotKey(userId),
) {
  const db = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['pending', 'rosters', 'snapshots'], 'readwrite')
      const pending = tx.objectStore('pending')
      const request = pending.get(userId)
      request.onsuccess = () => {
        const queue = attendanceQueueSchema.parse(request.result ?? [])
        const item = queue.find(
          (entry) => entry.event.id === outcome.id && acceptsOutcome(entry, userId, cacheKey),
        )
        if (!item) return
        const scope = activeQueueScope(userId, cacheKey)
        const current = scope && belongsToQueue(item, scope)
        const settled = outcome.kind === 'saved' || outcome.kind === 'unchanged'
        if (!settled && !current) return
        pending.put(
          queue.flatMap((entry) =>
            entry !== item
              ? [
                  outcome.kind === 'unchanged' &&
                  entry.scope?.generation === item.scope?.generation &&
                  attendanceKey(entry) === attendanceKey(item) &&
                  entry.expectedEventId === outcome.id
                    ? { ...entry, expectedEventId: outcome.current?.eventId ?? null }
                    : entry,
                ]
              : settled
                ? []
                : [{ ...entry, outcome }],
          ),
          userId,
        )
        if (settled && current) {
          if (outcome.kind === 'saved' || outcome.current?.eventId === item.event.id)
            holdCommittedAttendance(cacheKey, scope.generation, item)
          else advanceSnapshotGeneration()
          updateOfflineSnapshot(tx.objectStore('snapshots'), cacheKey, (snapshot) => {
            const payload = item.event.payload
            snapshot.attendance = snapshot.attendance.filter(
              (entry) =>
                !(
                  entry.studentId === payload.studentId &&
                  entry.enrollmentId === payload.enrollmentId &&
                  entry.date === payload.date
                ),
            )
            if (outcome.current?.status)
              snapshot.attendance.push({
                studentId: payload.studentId,
                enrollmentId: payload.enrollmentId,
                date: payload.date,
                eventId: outcome.current.eventId,
                status: outcome.current.status,
              })
            if (
              snapshot.notebook &&
              outcome.current?.eventId === item.event.id &&
              !snapshot.notebook.events.some((event) => event.id === item.event.id)
            ) {
              snapshot.notebook.events.push(item.event)
            }
          })
          const cursorRequest = tx.objectStore('rosters').openCursor()
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result
            if (!cursor) return
            if (!isQueueScopeCurrent(userId, cacheKey, scope)) return
            if (typeof cursor.key === 'string') {
              const key: unknown = JSON.parse(cursor.key)
              const roster = preparedRosterSchema.parse(cursor.value)
              if (
                Array.isArray(key) &&
                key[0] === userId &&
                roster.date === item.event.payload.date
              ) {
                const students = roster.students.map((student) =>
                  student.enrollmentId === item.event.payload.enrollmentId
                    ? {
                        ...student,
                        revision: {
                          kind: 'confirmed' as const,
                          eventId: outcome.current?.eventId ?? null,
                          status: outcome.current?.status ?? null,
                        },
                      }
                    : student,
                )
                cursor.update({ ...roster, students })
              }
            }
            cursor.continue()
          }
        }
      }
      tx.oncomplete = () => {
        if (import.meta.env.MODE === 'verification') releaseParkedSnapshotReplace()
        resolve()
      }
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('Offline storage transaction aborted.'))
    })
  } finally {
    db.close()
  }
  notifyQueueChanged()
}

export async function resolveAttendanceConflict(
  userId: string,
  id: string,
  choice: 'server' | 'local',
  cacheKey = snapshotKey(userId),
) {
  if (!navigator.locks)
    throw new Error('This browser cannot safely coordinate offline sync between tabs.')
  const scope = requireQueueScope(userId, cacheKey)
  return navigator.locks.request(`halaqa-offline-sync:${userId}`, async () => {
    const queue = await listPendingAttendance(userId, cacheKey)
    const conflict = queue.find((item) => item.event.id === id && item.outcome?.kind === 'conflict')
    if (!conflict || !conflict.outcome) throw new Error('This conflict is no longer available.')
    const key = attendanceKey(conflict)
    const chain = queue.filter((item) => attendanceKey(item) === key)
    const latest = chain.at(-1)
    if (!latest) throw new Error('This conflict is no longer available.')
    const current = conflict.outcome.current
    const db = await openDatabase()
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['pending', 'rosters', 'snapshots'], 'readwrite')
        const pending = tx.objectStore('pending')
        const get = pending.get(userId)
        get.onsuccess = () => {
          const fresh = attendanceQueueSchema.parse(get.result ?? [])
          const freshChain = fresh.filter(
            (item) => belongsToQueue(item, scope) && attendanceKey(item) === key,
          )
          if (
            !isQueueScopeCurrent(userId, cacheKey, scope) ||
            JSON.stringify(freshChain.map((item) => pendingSchema.parse(item))) !==
              JSON.stringify(chain)
          ) {
            tx.abort()
            return
          }
          const event =
            choice === 'local' ? makeEvent(latest.event.actor, latest.event.payload) : null
          const replacement = event
            ? [
                {
                  ...latest,
                  event,
                  editTime: event.editTime,
                  expectedEventId: current?.eventId ?? null,
                  expectedRevision: undefined,
                  outcome: null,
                  scope,
                },
              ]
            : []
          pending.put(
            [...fresh.filter((item) => !freshChain.includes(item)), ...replacement],
            userId,
          )
          const snapshotRequest = tx.objectStore('snapshots').get(cacheKey)
          snapshotRequest.onsuccess = () => {
            if (snapshotRequest.result === undefined) return
            const snapshot = offlineSnapshotSchema.parse(snapshotRequest.result)
            const payload = latest.event.payload
            snapshot.attendance = snapshot.attendance.filter(
              (entry) =>
                !(
                  entry.studentId === payload.studentId &&
                  entry.enrollmentId === payload.enrollmentId &&
                  entry.date === payload.date
                ),
            )
            if (current?.status)
              snapshot.attendance.push({
                studentId: payload.studentId,
                enrollmentId: payload.enrollmentId,
                date: payload.date,
                eventId: current.eventId,
                status: current.status,
              })
            putBumpedSnapshot(tx.objectStore('snapshots'), snapshot, cacheKey)
          }
          const cursorRequest = tx.objectStore('rosters').openCursor()
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result
            if (!cursor) return
            if (typeof cursor.key === 'string') {
              const rosterKeyValue: unknown = JSON.parse(cursor.key)
              const roster = preparedRosterSchema.parse(cursor.value)
              if (
                Array.isArray(rosterKeyValue) &&
                rosterKeyValue[0] === userId &&
                roster.date === latest.event.payload.date
              ) {
                cursor.update({
                  ...roster,
                  students: roster.students.map((student) =>
                    student.enrollmentId === latest.event.payload.enrollmentId
                      ? {
                          ...student,
                          revision: {
                            kind: 'confirmed',
                            eventId: current?.eventId ?? null,
                            status: current?.status ?? null,
                          },
                        }
                      : student,
                  ),
                })
              }
            }
            cursor.continue()
          }
        }
        tx.oncomplete = () => {
          if (import.meta.env.MODE === 'verification') releaseParkedSnapshotReplace()
          resolve()
        }
        tx.onerror = () => reject(tx.error)
        tx.onabort = () =>
          reject(tx.error ?? new Error('The pending attendance changed. Reload and try again.'))
      })
    } finally {
      db.close()
    }
    notifyQueueChanged()
  })
}

const offlineSnapshotSchema = z.object({
  revision: z.number().int().nonnegative().optional(),
  notebook: neonSnapshotSchema.optional(),
  students: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      group: z.string(),
      level: z.string(),
      phone: z.string().nullable(),
    }),
  ),
  courses: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      open: z.boolean().default(true),
      enrollments: z.array(
        z.object({
          id: z.uuid(),
          studentId: z.uuid(),
          level: z.string(),
          active: z.boolean().default(true),
        }),
      ),
    }),
  ),
  attendance: z.array(
    z.object({
      studentId: z.uuid(),
      enrollmentId: z.uuid().optional(),
      date: z.iso.date(),
      eventId: z.uuid(),
      status: statusSchema,
    }),
  ),
  notes: z.array(
    z.object({
      id: z.uuid(),
      studentId: z.string(),
      date: z.iso.date(),
      text: z.string(),
      tags: z.array(z.string()),
    }),
  ),
})
export type OfflineSnapshot = z.infer<typeof offlineSnapshotSchema>

export async function getOfflineSnapshot(
  userId: string,
  key = snapshotKey(userId),
): Promise<OfflineSnapshot | null> {
  if (!canReadSnapshot(userId, key)) return null
  const snapshot = await transaction<OfflineSnapshot | null>(
    'snapshots',
    'readonly',
    (store, done) => {
      const request = store.get(key)
      request.onsuccess = () => done(offlineSnapshotSchema.safeParse(request.result).data ?? null)
    },
  )
  return canReadSnapshot(userId, key) ? snapshot : null
}

const snapshotRevisionSchema = z.object({
  revision: z.number().int().nonnegative().optional(),
})

function revisionOf(value: unknown) {
  const parsed = snapshotRevisionSchema.safeParse(value)
  return parsed.success ? (parsed.data.revision ?? 0) : 0
}

function putBumpedSnapshot(store: IDBObjectStore, snapshot: OfflineSnapshot, key: string) {
  snapshot.revision = (snapshot.revision ?? 0) + 1
  store.put(snapshot, key)
}

function updateOfflineSnapshot(
  store: IDBObjectStore,
  key: string,
  update: (snapshot: OfflineSnapshot) => void,
) {
  const request = store.get(key)
  request.onsuccess = () => {
    const snapshot = offlineSnapshotSchema.safeParse(request.result).data
    if (!snapshot) {
      // A focused view can save before a full offline copy exists.
      store.put({ revision: revisionOf(request.result) + 1 }, key)
      return
    }
    update(snapshot)
    putBumpedSnapshot(store, snapshot, key)
  }
}

type SnapshotObservation = { key: string; revision: number }

function deleteUserRosters(tx: IDBTransaction, userId: string) {
  const cursorRequest = tx.objectStore('rosters').openCursor()
  cursorRequest.onsuccess = () => {
    const cursor = cursorRequest.result
    if (!cursor) return
    if (typeof cursor.key === 'string') {
      const rosterKey: unknown = JSON.parse(cursor.key)
      if (Array.isArray(rosterKey) && rosterKey[0] === userId) cursor.delete()
    }
    cursor.continue()
  }
}

function snapshotForReplace(
  snapshot: OfflineSnapshot,
  userId: string,
  key: string,
  sinceGeneration: number,
) {
  const next: OfflineSnapshot = {
    ...snapshot,
    attendance: snapshot.attendance.map((entry) => ({ ...entry })),
    notes: snapshot.notes.map((note) => ({ ...note, tags: [...note.tags] })),
    students: snapshot.students.map((student) => ({ ...student })),
    courses: snapshot.courses.map((course) => ({
      ...course,
      enrollments: course.enrollments.map((entry) => ({ ...entry })),
    })),
    notebook: snapshot.notebook
      ? {
          ...snapshot.notebook,
          events: [...snapshot.notebook.events],
          students: [...snapshot.notebook.students],
        }
      : undefined,
  }
  applyCommittedOverlay(next, userId, key, sinceGeneration)
  return next
}

function applyCommittedOverlay(
  snapshot: OfflineSnapshot,
  userId: string,
  key: string,
  sinceGeneration: number,
) {
  const committed = committedOverlay(userId, sinceGeneration, key)
  for (const item of committed.attendance) {
    const payload = item.event.payload
    if (
      !snapshot.students.some(({ id }) => id === payload.studentId) ||
      !snapshot.courses.some(({ enrollments }) =>
        enrollments.some(
          ({ id, studentId }) => id === payload.enrollmentId && studentId === payload.studentId,
        ),
      )
    )
      continue
    const status = payload.status
    if (status && !snapshot.attendance.some((entry) => entry.eventId === item.event.id))
      snapshot.attendance.push({
        studentId: payload.studentId,
        enrollmentId: payload.enrollmentId,
        date: payload.date,
        eventId: item.event.id,
        status,
      })
    if (snapshot.notebook && !snapshot.notebook.events.some((event) => event.id === item.event.id))
      snapshot.notebook.events.push(item.event)
  }
  for (const item of committed.students) {
    const operation = item.operation
    if (
      !snapshot.students.some(
        ({ id }) =>
          id ===
          (operation.kind === 'note' ? operation.event.payload.studentId : operation.studentId),
      )
    )
      continue
    switch (operation.kind) {
      case 'note': {
        const payload = operation.event.payload
        if (!snapshot.notes.some((note) => note.id === operation.event.id)) {
          snapshot.notes.push({ ...payload, id: operation.event.id })
          if (
            snapshot.notebook &&
            !snapshot.notebook.events.some((event) => event.id === operation.event.id)
          )
            snapshot.notebook.events.push(operation.event)
        }
        break
      }
      case 'contact':
        updateSavedStudent(snapshot, operation.studentId, { whatsapp: operation.whatsapp })
        break
      case 'profile-v1':
        updateSavedStudent(snapshot, operation.studentId, operation.changes)
        break
      default: {
        const _exhaustive: never = operation
        return _exhaustive
      }
    }
  }
}

export function readOfflineSnapshotRevision(
  userId: string,
  key = snapshotKey(userId),
): Promise<number> {
  return transaction<number>('snapshots', 'readonly', (store, done) => {
    const request = store.get(key)
    request.onsuccess = () => {
      done(revisionOf(request.result))
    }
  })
}

function replaceSnapshotIfCurrent(
  db: IDBDatabase,
  userId: string,
  snapshot: OfflineSnapshot,
  key: string,
  observed: SnapshotObservation,
  sinceGeneration: number,
) {
  return new Promise<boolean>((resolve, reject) => {
    const tx = db.transaction(['snapshots', 'rosters'], 'readwrite')
    const snapshots = tx.objectStore('snapshots')
    const request = snapshots.get(key)
    let replaced = false
    request.onsuccess = () => {
      const stored = revisionOf(request.result)
      const matches = observed.key === key ? stored === observed.revision : stored === 0
      if (!matches || snapshotKey(userId) !== key || !canReadSnapshot(userId, key)) return
      const next = snapshotForReplace(snapshot, userId, key, sinceGeneration)
      try {
        snapshots.put({ ...next, revision: stored + 1 }, key)
      } catch {
        tx.abort()
        return
      }
      const obsolete = snapshots.openKeyCursor()
      obsolete.onsuccess = () => {
        const cursor = obsolete.result
        if (!cursor || snapshotKey(userId) !== key) return
        if (typeof cursor.key === 'string' && cursor.key !== key) {
          const scopedKey = scopedSnapshotKey(cursor.key)
          if (cursor.key === userId || scopedKey?.[0] === userId) snapshots.delete(cursor.key)
        }
        cursor.continue()
      }
      deleteUserRosters(tx, userId)
      replaced = true
    }
    tx.oncomplete = () => {
      if (replaced && snapshotKey(userId) === key) {
        heldCommits = heldCommits.filter((commit) =>
          commit.key === key
            ? commit.generation > sinceGeneration
            : commit.key !== userId && scopedSnapshotKey(commit.key)?.[0] !== userId,
        )
      }
      resolve(replaced)
    }
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error ?? new Error('Offline storage transaction aborted.'))
  })
}

type ParkedSnapshotReplace = {
  db: IDBDatabase
  userId: string
  snapshot: OfflineSnapshot
  key: string
  observed: SnapshotObservation
  sinceGeneration: number
  claimed: boolean
  resolve: (replaced: boolean) => void
  reject: (error: unknown) => void
}
let parkedSnapshotReplace: ParkedSnapshotReplace | undefined

function claimParkedSnapshotReplace() {
  const job = parkedSnapshotReplace
  if (!job || job.claimed) return undefined
  job.claimed = true
  parkedSnapshotReplace = undefined
  return job
}

function runParkedSnapshotReplace(job: ParkedSnapshotReplace) {
  void replaceSnapshotIfCurrent(
    job.db,
    job.userId,
    job.snapshot,
    job.key,
    job.observed,
    job.sinceGeneration,
  ).then(job.resolve, job.reject)
}

function releaseParkedSnapshotReplace() {
  const job = claimParkedSnapshotReplace()
  if (job) runParkedSnapshotReplace(job)
}

function snapshotReplaceHold() {
  if (!('__wartaqHoldSnapshotReplace' in globalThis)) return undefined
  const value: unknown = Reflect.get(globalThis, '__wartaqHoldSnapshotReplace')
  if (!(value instanceof Promise)) return undefined
  return value.then(() => undefined)
}

function finishHeldSnapshotReplace(
  hold: Promise<void>,
  db: IDBDatabase,
  userId: string,
  snapshot: OfflineSnapshot,
  key: string,
  observed: SnapshotObservation,
  sinceGeneration: number,
) {
  Reflect.set(globalThis, '__wartaqSnapshotReplaceWaiting', true)
  return new Promise<boolean>((resolve, reject) => {
    parkedSnapshotReplace = {
      db,
      userId,
      snapshot,
      key,
      observed,
      sinceGeneration,
      claimed: false,
      resolve,
      reject,
    }
    void hold.then(
      () => {
        const job = claimParkedSnapshotReplace()
        if (job) runParkedSnapshotReplace(job)
      },
      (error: unknown) => {
        const job = claimParkedSnapshotReplace()
        if (job) job.reject(error)
      },
    )
  })
}

export async function cacheOfflineRoster(
  userId: string,
  input: NeonSnapshot,
  observed: SnapshotObservation,
  sinceGeneration: number,
  key = snapshotKey(userId),
) {
  const { students } = input
  const studentIds = new Set(students.map((student) => student.studentId))
  const levels = new Map<string, string>()
  const courseEnrollments = new Map<string, OfflineSnapshot['courses'][number]['enrollments']>()
  for (const { id, courseId, studentId, level, active } of input.enrollments) {
    if (!studentIds.has(studentId)) continue
    if (active && !levels.has(studentId)) levels.set(studentId, level)
    let enrollments = courseEnrollments.get(courseId)
    if (!enrollments) {
      enrollments = []
      courseEnrollments.set(courseId, enrollments)
    }
    enrollments.push({ id, studentId, level, active })
  }
  const projected = projectEvents(input.events)
  const snapshot = offlineSnapshotSchema.parse({
    notebook: { ...input, teacher: { ...input.teacher, invitationProfile: undefined } },
    students: students.map((student) => ({
      id: student.studentId,
      name: student.name,
      group: student.group,
      level: levels.get(student.studentId) ?? '',
      phone: student.whatsapp || null,
    })),
    courses: input.courses.map((course) => ({
      id: course.id,
      name: course.name,
      open: course.open,
      enrollments: courseEnrollments.get(course.id) ?? [],
    })),
    attendance: projected.attendance
      .filter(({ value }) => studentIds.has(value.studentId))
      .map(({ event, value }) => ({ ...value, eventId: event.id })),
    notes: projected.notes
      .filter(({ value }) => studentIds.has(value.studentId))
      .map(({ event, value }) => ({ ...value, id: event.id })),
  })
  const db = await openDatabase()
  try {
    const held = import.meta.env.MODE === 'verification' ? snapshotReplaceHold() : undefined
    return held
      ? await finishHeldSnapshotReplace(held, db, userId, snapshot, key, observed, sinceGeneration)
      : await replaceSnapshotIfCurrent(db, userId, snapshot, key, observed, sinceGeneration)
  } finally {
    if (import.meta.env.MODE === 'verification') {
      Reflect.set(globalThis, '__wartaqSnapshotReplaceWaiting', false)
      Reflect.set(globalThis, '__wartaqSnapshotReplaceSettled', true)
    }
    db.close()
  }
}

const pendingStudentSchema = z.object({
  operation: offlineStudentOperationSchema,
  outcome: offlineStudentOutcomeSchema.nullable(),
})
const studentQueueSchema = z.array(pendingStudentSchema.extend(queueMetadata))
export type PendingStudent = z.infer<typeof pendingStudentSchema>
export type StudentOperation = z.infer<typeof offlineStudentOperationSchema>
export type StudentOutcome = z.infer<typeof offlineStudentOutcomeSchema>
export function studentOperationId(operation: StudentOperation) {
  return operation.kind === 'note' ? operation.event.id : operation.id
}

function revalidatedQueue<T extends QueueMetadata & { outcome: unknown }>(
  queue: T[],
  scope: QueueScope,
  eligible: (item: T) => boolean,
) {
  let changed = false
  const items = queue.map((item) => {
    const current = belongsToQueue(item, scope)
    if (item.scope && (item.scope.id !== scope.id || item.scope.role !== scope.role)) return item
    if (!eligible(item)) {
      if (!current) return item
      changed = true
      return { ...item, quarantined: true }
    }
    if (current) return item
    changed = true
    return { ...item, scope, outcome: null, quarantined: undefined }
  })
  return { changed, items }
}

// Only a complete, authenticated notebook response establishes eligibility for an older edit.
export async function revalidateOfflineQueue(
  userId: string,
  snapshot: NeonSnapshot & { focus?: unknown },
  cacheKey = snapshotKey(userId),
) {
  const grant = localGrant(userId)
  const scope = activeQueueScope(userId, cacheKey)
  if (
    snapshot.focus ||
    !scope ||
    grant?.generation !== scope.generation ||
    scope.id !== snapshot.teacher.id ||
    scope.role !== snapshot.teacher.role ||
    grant.account.expiresAt !== snapshot.teacher.expiresAt ||
    !snapshot.teacher.canRead ||
    !snapshot.teacher.canWrite
  )
    return false

  const students = new Set(snapshot.students.map(({ studentId }) => studentId))
  const courses = new Set(snapshot.courses.filter((course) => course.open).map(({ id }) => id))
  const enrollments = new Map(
    snapshot.enrollments
      .filter(({ active, courseId }) => active && courses.has(courseId))
      .map(({ id, studentId }) => [id, studentId]),
  )
  const db = await openDatabase()
  try {
    const changed = await new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(['pending', 'studentPending'], 'readwrite')
      const marks = tx.objectStore('pending')
      const operations = tx.objectStore('studentPending')
      const savedMarks = marks.get(userId)
      const savedOperations = operations.get(userId)
      let changed = false
      savedOperations.onsuccess = () => {
        if (!isQueueScopeCurrent(userId, cacheKey, scope)) return
        const attendance = revalidatedQueue(
          attendanceQueueSchema.parse(savedMarks.result ?? []),
          scope,
          ({ event }) => {
            const { enrollmentId, studentId } = event.payload
            return students.has(studentId) && enrollments.get(enrollmentId) === studentId
          },
        )
        const edits = revalidatedQueue(
          studentQueueSchema.parse(savedOperations.result ?? []),
          scope,
          ({ operation }) =>
            students.has(
              operation.kind === 'note' ? operation.event.payload.studentId : operation.studentId,
            ),
        )
        if (attendance.changed) marks.put(attendance.items, userId)
        if (edits.changed) operations.put(edits.items, userId)
        changed = attendance.changed || edits.changed
      }
      tx.oncomplete = () => resolve(changed)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('Offline storage transaction aborted.'))
    })
    if (changed) notifyQueueChanged()
    return changed && isQueueScopeCurrent(userId, cacheKey, scope)
  } finally {
    db.close()
  }
}

// Screen overlay only. IndexedDB replaces compare the stored snapshot revision.
let snapshotGeneration = 0
type HeldCommit =
  | { key: string; scope: string; generation: number; attendance: PendingAttendance }
  | { key: string; scope: string; generation: number; student: PendingStudent }
let heldCommits: HeldCommit[] = []

export function snapshotGenerationNow() {
  return snapshotGeneration
}

function advanceSnapshotGeneration() {
  snapshotGeneration += 1
  return snapshotGeneration
}

function holdCommittedAttendance(key: string, scope: string, item: PendingAttendance) {
  heldCommits.push({
    key,
    scope,
    generation: advanceSnapshotGeneration(),
    attendance: { ...item, outcome: null },
  })
}

function holdCommittedStudent(key: string, scope: string, item: PendingStudent) {
  heldCommits.push({
    key,
    scope,
    generation: advanceSnapshotGeneration(),
    student: { ...item, outcome: null },
  })
}

export function committedOverlay(userId: string, generation: number, key = snapshotKey(userId)) {
  const attendance: PendingAttendance[] = []
  const students: PendingStudent[] = []
  const scope = activeQueueScope(userId, key)
  for (const commit of heldCommits) {
    if (commit.key !== key || commit.scope !== scope?.generation || commit.generation <= generation)
      continue
    if ('attendance' in commit) attendance.push(commit.attendance)
    else students.push(commit.student)
  }
  return { attendance, students }
}

function updateSavedStudent(
  snapshot: OfflineSnapshot,
  studentId: string,
  patch: Partial<EditableProfile>,
) {
  if (snapshot.notebook)
    snapshot.notebook.students = snapshot.notebook.students.map((student) =>
      student.studentId === studentId ? applyStudentProfile(student, patch) : student,
    )
  snapshot.students = snapshot.students.map((student) =>
    student.id === studentId
      ? {
          ...student,
          name:
            patch.firstName === undefined
              ? student.name
              : [patch.firstName, patch.lastName].filter(Boolean).join(' '),
          phone: patch.whatsapp === undefined ? student.phone : patch.whatsapp,
        }
      : student,
  )
}
export async function listPendingStudent(
  userId: string,
  key = snapshotKey(userId),
): Promise<PendingStudent[]> {
  const scope = activeQueueScope(userId, key)
  if (!scope) return []
  const queue = await transaction<z.infer<typeof studentQueueSchema>>(
    'studentPending',
    'readonly',
    (store, done) => {
      const request = store.get(userId)
      request.onsuccess = () => done(studentQueueSchema.parse(request.result ?? []))
    },
  )
  return isQueueScopeCurrent(userId, key, scope)
    ? queue
        .filter((item) => belongsToQueue(item, scope))
        .map((item) => pendingStudentSchema.parse(item))
    : []
}
export async function recordStudentOutcome(
  userId: string,
  outcome: StudentOutcome,
  cacheKey = snapshotKey(userId),
) {
  const db = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['studentPending', 'snapshots'], 'readwrite')
      const pending = tx.objectStore('studentPending')
      const request = pending.get(userId)
      request.onsuccess = () => {
        const queue = studentQueueSchema.parse(request.result ?? [])
        const item = queue.find(
          (entry) =>
            studentOperationId(entry.operation) === outcome.id &&
            acceptsOutcome(entry, userId, cacheKey),
        )
        if (!item) return
        const scope = activeQueueScope(userId, cacheKey)
        const current = scope && belongsToQueue(item, scope)
        if (outcome.kind !== 'saved' && !current) return
        pending.put(
          queue.flatMap((entry) =>
            entry !== item ? [entry] : outcome.kind === 'saved' ? [] : [{ ...entry, outcome }],
          ),
          userId,
        )
        if (outcome.kind !== 'saved' || !current) return
        holdCommittedStudent(cacheKey, scope.generation, item)
        updateOfflineSnapshot(tx.objectStore('snapshots'), cacheKey, (snapshot) => {
          const operation = item.operation
          if (operation.kind === 'contact') {
            updateSavedStudent(snapshot, operation.studentId, { whatsapp: outcome.currentWhatsapp })
          } else if (operation.kind === 'profile-v1') {
            if (outcome.profile) updateSavedStudent(snapshot, operation.studentId, outcome.profile)
          } else if (
            !snapshot.notes.some((note) => note.id === operation.event.id) &&
            snapshot.students.some((student) => student.id === operation.event.payload.studentId)
          ) {
            snapshot.notes.push({ ...operation.event.payload, id: operation.event.id })
            if (
              snapshot.notebook &&
              !snapshot.notebook.events.some((event) => event.id === operation.event.id)
            )
              snapshot.notebook.events.push(operation.event)
          }
        })
      }
      tx.oncomplete = () => {
        if (import.meta.env.MODE === 'verification') releaseParkedSnapshotReplace()
        resolve()
      }
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('Offline storage transaction aborted.'))
    })
  } finally {
    db.close()
  }
  notifyQueueChanged()
}
export async function resolveStudentConflict(
  userId: string,
  id: string,
  choice: 'server' | 'local',
  field?: ProfileField,
  cacheKey = snapshotKey(userId),
) {
  if (!navigator.locks)
    throw new Error('This browser cannot safely coordinate offline sync between tabs.')
  const scope = requireQueueScope(userId, cacheKey)
  return navigator.locks.request(`halaqa-offline-student-sync:${userId}`, async () => {
    if (!isQueueScopeCurrent(userId, cacheKey, scope)) throw new Error('Your access changed.')
    const db = await openDatabase()
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['studentPending', 'snapshots'], 'readwrite')
        const pending = tx.objectStore('studentPending')
        const request = pending.get(userId)
        request.onsuccess = () => {
          if (!isQueueScopeCurrent(userId, cacheKey, scope)) {
            tx.abort()
            return
          }
          const queue = studentQueueSchema.parse(request.result ?? [])
          const item = queue.find(
            (entry) =>
              belongsToQueue(entry, scope) &&
              studentOperationId(entry.operation) === id &&
              entry.outcome?.kind === 'conflict',
          )
          if (!item || item.operation.kind === 'note' || !item.outcome) {
            tx.abort()
            return
          }
          const studentId = item.operation.studentId
          const saveCurrent = (patch: Partial<EditableProfile>) => {
            const snapshots = tx.objectStore('snapshots')
            const request = snapshots.get(cacheKey)
            request.onsuccess = () => {
              if (request.result === undefined) return
              const snapshot = offlineSnapshotSchema.parse(request.result)
              updateSavedStudent(snapshot, studentId, patch)
              putBumpedSnapshot(snapshots, snapshot, cacheKey)
            }
          }
          if (item.operation.kind === 'profile-v1') {
            const current = item.outcome.profile
            if (!field || !current || !item.outcome.profileConflicts?.includes(field)) {
              tx.abort()
              return
            }
            const expected = { ...item.operation.expected, [field]: current[field] }
            const changes = { ...item.operation.changes }
            if (choice === 'server') {
              delete expected[field]
              delete changes[field]
            }
            const replacementId = crypto.randomUUID()
            const remainingConflicts = item.outcome.profileConflicts.filter((key) => key !== field)
            const replacement = profileFields.some((key) => changes[key] !== undefined)
              ? [
                  {
                    operation: offlineProfileOperationSchema.parse({
                      ...item.operation,
                      id: replacementId,
                      clientTime: new Date().toISOString(),
                      editTime: new Date().toISOString(),
                      expected,
                      changes,
                    }),
                    outcome: remainingConflicts.length
                      ? { ...item.outcome, id: replacementId, profileConflicts: remainingConflicts }
                      : null,
                    scope,
                  },
                ]
              : []
            pending.put(
              queue.flatMap((entry) => (entry === item ? replacement : [entry])),
              userId,
            )
            saveCurrent(current)
            return
          }
          const chain = queue.filter(
            (entry) =>
              belongsToQueue(entry, scope) &&
              entry.operation.kind === 'contact' &&
              entry.operation.studentId === studentId,
          )
          const latest = chain.at(-1)?.operation
          if (!latest || latest.kind !== 'contact') {
            tx.abort()
            return
          }
          const current = item.outcome.currentWhatsapp
          const replacement =
            choice === 'local'
              ? [
                  {
                    operation: {
                      ...latest,
                      id: crypto.randomUUID(),
                      clientTime: new Date().toISOString(),
                      expectedWhatsapp: current,
                    },
                    outcome: null,
                    scope,
                  },
                ]
              : []
          pending.put([...queue.filter((entry) => !chain.includes(entry)), ...replacement], userId)
          saveCurrent({ whatsapp: current })
        }
        tx.oncomplete = () => {
          if (import.meta.env.MODE === 'verification') releaseParkedSnapshotReplace()
          resolve()
        }
        tx.onerror = () => reject(tx.error)
        tx.onabort = () =>
          reject(tx.error ?? new Error('The pending contact changed. Reload and try again.'))
      })
    } finally {
      db.close()
    }
    notifyQueueChanged()
  })
}
export async function queueNotebookOperations(
  userId: string,
  attendance: Omit<PendingAttendance, 'outcome'>[],
  students: StudentOperation[],
  followsLocalTap: boolean,
  cacheKey = snapshotKey(userId),
) {
  const queueScope = requireQueueScope(userId, cacheKey)
  const marks = attendance.map((entry) => pendingSchema.parse({ ...entry, outcome: null }))
  const operations = students.map((operation) =>
    pendingStudentSchema.parse({ operation, outcome: null }),
  )
  const db = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['pending', 'studentPending', 'snapshots'], 'readwrite', {
        durability: 'strict',
      })
      const snapshots = tx.objectStore('snapshots')
      const snapshotRequest = snapshots.get(cacheKey)
      let missingSnapshot = false
      const needSnapshot = () => {
        missingSnapshot = true
        tx.abort()
      }
      const putOperations = () => {
        if (!isQueueScopeCurrent(userId, cacheKey, queueScope)) {
          tx.abort()
          return
        }
        if (marks.length) queueMarks()
        if (operations.length) queueStudents()
        function queueMarks() {
          const markStore = tx.objectStore('pending')
          const markRequest = markStore.get(userId)
          markRequest.onsuccess = () => {
            if (!isQueueScopeCurrent(userId, cacheKey, queueScope)) {
              tx.abort()
              return
            }
            const queue = attendanceQueueSchema.parse(markRequest.result ?? [])
            const recentlyCommitted = followsLocalTap
              ? committedOverlay(userId, 0, cacheKey).attendance
              : []
            for (const item of marks) {
              const sameMark = (entry: PendingAttendance) =>
                attendanceKey(entry) === attendanceKey(item)
              const previous = followsLocalTap
                ? queue.findLast((entry) => belongsToQueue(entry, queueScope) && sameMark(entry))
                : undefined
              // Only a known local predecessor can advance the observation.
              const committed = recentlyCommitted.findLast(sameMark)
              queue.push({
                ...item,
                expectedEventId: previous?.event.id ?? committed?.event.id ?? item.expectedEventId,
                ...(previous || committed ? { expectedRevision: undefined } : {}),
                scope: queueScope,
              })
            }
            markStore.put(queue, userId)
          }
        }
        function queueStudents() {
          const studentStore = tx.objectStore('studentPending')
          const studentRequest = studentStore.get(userId)
          studentRequest.onsuccess = () => {
            if (!isQueueScopeCurrent(userId, cacheKey, queueScope)) {
              tx.abort()
              return
            }
            const queue = studentQueueSchema.parse(studentRequest.result ?? [])
            queue.push(...operations.map((operation) => ({ ...operation, scope: queueScope })))
            studentStore.put(queue, userId)
          }
        }
      }
      const prepared = (value: unknown) =>
        z.object({ students: z.array(z.unknown()), courses: z.array(z.unknown()) }).safeParse(value)
          .success
      snapshotRequest.onsuccess = () => {
        if (prepared(snapshotRequest.result)) {
          putOperations()
        } else if (cacheKey !== userId && canReadSnapshot(userId, userId)) {
          // A matching legacy lease can migrate its prepared data with the edit.
          const legacy = snapshots.get(userId)
          legacy.onsuccess = () => {
            if (!canReadSnapshot(userId, userId) || !prepared(legacy.result)) {
              needSnapshot()
              return
            }
            snapshots.put(legacy.result, cacheKey)
            putOperations()
          }
        } else needSnapshot()
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () =>
        reject(
          missingSnapshot
            ? new UnpreparedOfflineNotebook()
            : (tx.error ?? new Error('Offline storage transaction aborted.')),
        )
    })
  } finally {
    db.close()
  }
  notifyQueueChanged()
}

export class UnpreparedOfflineNotebook extends Error {}
