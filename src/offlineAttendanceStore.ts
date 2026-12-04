import { z } from 'zod'
import { attendanceScopeKey, makeEvent, projectEvents, statusSchema } from '../shared/ledger'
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
import { localGrant } from './offlineAccess'
import { applyStudentProfile } from './offlineNotebookData'

export function snapshotKey(userId: string) {
  const grant = localGrant(userId)
  return grant ? JSON.stringify([userId, grant.generation]) : userId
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

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('halaqa-offline-attendance', 2)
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
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('Offline storage is blocked by another tab.'))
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

function queueKey(userId: string) {
  return userId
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

export async function listPendingAttendance(userId: string): Promise<PendingAttendance[]> {
  return transaction('pending', 'readonly', (store, done) => {
    const request = store.get(queueKey(userId))
    request.onsuccess = () => done(z.array(pendingSchema).parse(request.result ?? []))
  })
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
      const request = pending.get(queueKey(userId))
      request.onsuccess = () => {
        const queue = z.array(pendingSchema).parse(request.result ?? [])
        const item = queue.find((entry) => entry.event.id === outcome.id)
        if (!item) return
        const writeQueue = () => {
          pending.put(
            queue.flatMap((entry) =>
              entry.event.id !== outcome.id
                ? [
                    outcome.kind === 'unchanged' &&
                    attendanceKey(entry) === attendanceKey(item) &&
                    entry.expectedEventId === outcome.id
                      ? { ...entry, expectedEventId: outcome.current?.eventId ?? null }
                      : entry,
                  ]
                : outcome.kind === 'saved' || outcome.kind === 'unchanged'
                  ? []
                  : [{ ...entry, outcome }],
            ),
            queueKey(userId),
          )
        }
        if (outcome.kind === 'saved' || outcome.kind === 'unchanged') {
          if (outcome.kind === 'saved' || outcome.current?.eventId === item.event.id)
            holdCommittedAttendance(userId, item)
          else advanceSnapshotGeneration()
          const snapshotRequest = tx.objectStore('snapshots').get(cacheKey)
          snapshotRequest.onsuccess = () => {
            if (snapshotRequest.result === undefined) return
            const snapshot = offlineSnapshotSchema.parse(snapshotRequest.result)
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
            putBumpedSnapshot(tx.objectStore('snapshots'), snapshot, cacheKey)
            writeQueue()
          }
          const cursorRequest = tx.objectStore('rosters').openCursor()
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result
            if (!cursor) return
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
        } else writeQueue()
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
) {
  if (!navigator.locks)
    throw new Error('This browser cannot safely coordinate offline sync between tabs.')
  return navigator.locks.request(`halaqa-offline-sync:${userId}`, async () => {
    const queue = await listPendingAttendance(userId)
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
        const get = pending.get(queueKey(userId))
        get.onsuccess = () => {
          const fresh = z.array(pendingSchema).parse(get.result ?? [])
          const freshChain = fresh.filter((item) => attendanceKey(item) === key)
          if (JSON.stringify(freshChain) !== JSON.stringify(chain)) {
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
                },
              ]
            : []
          pending.put(
            [...fresh.filter((item) => attendanceKey(item) !== key), ...replacement],
            queueKey(userId),
          )
          const cacheKey = snapshotKey(userId)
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
  return transaction('snapshots', 'readonly', (store, done) => {
    const request = store.get(key)
    request.onsuccess = () => done(offlineSnapshotSchema.safeParse(request.result).data ?? null)
  })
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

function snapshotForReplace(snapshot: OfflineSnapshot, userId: string, sinceGeneration: number) {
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
  applyCommittedOverlay(next, userId, sinceGeneration)
  return next
}

function applyCommittedOverlay(snapshot: OfflineSnapshot, userId: string, sinceGeneration: number) {
  const committed = committedOverlay(userId, sinceGeneration)
  for (const item of committed.attendance) {
    const payload = item.event.payload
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
    switch (operation.kind) {
      case 'note': {
        const payload = operation.event.payload
        if (
          !snapshot.notes.some((note) => note.id === operation.event.id) &&
          snapshot.students.some((student) => student.id === payload.studentId)
        ) {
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
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['snapshots', 'rosters'], 'readwrite')
    const request = tx.objectStore('snapshots').get(key)
    let replaced = false
    request.onsuccess = () => {
      const stored = revisionOf(request.result)
      const matches = observed.key === key ? stored === observed.revision : stored === 0
      if (!matches) return
      const snapshots = tx.objectStore('snapshots')
      const next = snapshotForReplace(snapshot, userId, sinceGeneration)
      snapshots.put({ ...next, revision: observed.key === key ? observed.revision : 0 }, key)
      if (key !== userId) snapshots.delete(userId)
      deleteUserRosters(tx, userId)
      replaced = true
    }
    tx.oncomplete = () => {
      if (replaced) {
        heldCommits = heldCommits.filter(
          (commit) => commit.userId !== userId || commit.generation > sinceGeneration,
        )
      }
      resolve()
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
  finish: (error?: unknown) => void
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
  ).then(
    () => job.finish(),
    (error: unknown) => job.finish(error),
  )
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
  return new Promise<void>((finish, reject) => {
    parkedSnapshotReplace = {
      db,
      userId,
      snapshot,
      key,
      observed,
      sinceGeneration,
      claimed: false,
      finish: (error) => {
        if (error)
          reject(error instanceof Error ? error : new Error('Offline snapshot replace failed.'))
        else finish()
      },
    }
    void hold.then(
      () => {
        const job = claimParkedSnapshotReplace()
        if (job) runParkedSnapshotReplace(job)
      },
      (error: unknown) => {
        const job = claimParkedSnapshotReplace()
        if (job) job.finish(error)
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
  const students = input.students.filter((student) => student.active)
  const studentIds = new Set(students.map((student) => student.studentId))
  const enrollments = input.enrollments.filter((item) => studentIds.has(item.studentId))
  const projected = projectEvents(input.events)
  const snapshot = offlineSnapshotSchema.parse({
    notebook: { ...input, teacher: { ...input.teacher, invitationProfile: undefined } },
    students: students.map((student) => ({
      id: student.studentId,
      name: student.name,
      group: student.group,
      level:
        enrollments.find((item) => item.active && item.studentId === student.studentId)?.level ??
        '',
      phone: student.whatsapp || null,
    })),
    courses: input.courses.map((course) => ({
      id: course.id,
      name: course.name,
      open: course.open,
      enrollments: enrollments
        .filter((item) => item.courseId === course.id)
        .map((item) => ({
          id: item.id,
          studentId: item.studentId,
          level: item.level,
          active: item.active,
        })),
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
    if (held)
      await finishHeldSnapshotReplace(held, db, userId, snapshot, key, observed, sinceGeneration)
    else await replaceSnapshotIfCurrent(db, userId, snapshot, key, observed, sinceGeneration)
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
export type PendingStudent = z.infer<typeof pendingStudentSchema>
export type StudentOperation = z.infer<typeof offlineStudentOperationSchema>
export type StudentOutcome = z.infer<typeof offlineStudentOutcomeSchema>
export function studentOperationId(operation: StudentOperation) {
  return operation.kind === 'note' ? operation.event.id : operation.id
}

// Screen overlay only. IndexedDB replaces compare the stored snapshot revision.
let snapshotGeneration = 0
type HeldCommit =
  | { userId: string; generation: number; attendance: PendingAttendance }
  | { userId: string; generation: number; student: PendingStudent }
let heldCommits: HeldCommit[] = []

export function snapshotGenerationNow() {
  return snapshotGeneration
}

function advanceSnapshotGeneration() {
  snapshotGeneration += 1
  return snapshotGeneration
}

function holdCommittedAttendance(userId: string, item: PendingAttendance) {
  heldCommits.push({
    userId,
    generation: advanceSnapshotGeneration(),
    attendance: { ...item, outcome: null },
  })
}

function holdCommittedStudent(userId: string, item: PendingStudent) {
  heldCommits.push({
    userId,
    generation: advanceSnapshotGeneration(),
    student: { ...item, outcome: null },
  })
}

export function committedOverlay(userId: string, generation: number) {
  const attendance: PendingAttendance[] = []
  const students: PendingStudent[] = []
  for (const commit of heldCommits) {
    if (commit.userId !== userId || commit.generation <= generation) continue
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
export async function listPendingStudent(userId: string): Promise<PendingStudent[]> {
  return transaction('studentPending', 'readonly', (store, done) => {
    const request = store.get(userId)
    request.onsuccess = () => done(z.array(pendingStudentSchema).parse(request.result ?? []))
  })
}
export async function queueStudentOperation(userId: string, operation: StudentOperation) {
  const value = pendingStudentSchema.parse({ operation, outcome: null })
  await transaction<void>('studentPending', 'readwrite', (store, done) => {
    const request = store.get(userId)
    request.onsuccess = () => {
      const queue = z.array(pendingStudentSchema).parse(request.result ?? [])
      const studentId = value.operation.kind === 'contact' ? value.operation.studentId : null
      const previous = studentId
        ? queue.findLast(
            (entry) =>
              entry.operation.kind === 'contact' && entry.operation.studentId === studentId,
          )
        : undefined
      const operation =
        value.operation.kind === 'contact' && previous?.operation.kind === 'contact'
          ? { ...value.operation, expectedWhatsapp: previous.operation.whatsapp }
          : value.operation
      store.put([...queue, { ...value, operation }], userId)
      done()
    }
  })
  notifyQueueChanged()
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
        const queue = z.array(pendingStudentSchema).parse(request.result ?? [])
        const item = queue.find((entry) => studentOperationId(entry.operation) === outcome.id)
        if (!item) return
        const writeQueue = () => {
          pending.put(
            queue.flatMap((entry) =>
              studentOperationId(entry.operation) !== outcome.id
                ? [entry]
                : outcome.kind === 'saved'
                  ? []
                  : [{ ...entry, outcome }],
            ),
            userId,
          )
        }
        if (outcome.kind !== 'saved') {
          writeQueue()
          return
        }
        holdCommittedStudent(userId, item)
        const snapshotRequest = tx.objectStore('snapshots').get(cacheKey)
        snapshotRequest.onsuccess = () => {
          if (snapshotRequest.result === undefined) return
          const snapshot = offlineSnapshotSchema.parse(snapshotRequest.result)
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
          putBumpedSnapshot(tx.objectStore('snapshots'), snapshot, cacheKey)
          writeQueue()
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
export async function resolveStudentConflict(
  userId: string,
  id: string,
  choice: 'server' | 'local',
  field?: ProfileField,
) {
  if (!navigator.locks)
    throw new Error('This browser cannot safely coordinate offline sync between tabs.')
  const cacheKey = snapshotKey(userId)
  return navigator.locks.request(`halaqa-offline-student-sync:${userId}`, async () => {
    if (snapshotKey(userId) !== cacheKey) throw new Error('Your access changed.')
    const db = await openDatabase()
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['studentPending', 'snapshots'], 'readwrite')
        const pending = tx.objectStore('studentPending')
        const request = pending.get(userId)
        request.onsuccess = () => {
          const queue = z.array(pendingStudentSchema).parse(request.result ?? [])
          const item = queue.find(
            (entry) =>
              studentOperationId(entry.operation) === id && entry.outcome?.kind === 'conflict',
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
              entry.operation.kind === 'contact' && entry.operation.studentId === studentId,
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
                  },
                ]
              : []
          pending.put(
            [
              ...queue.filter(
                (entry) =>
                  !(entry.operation.kind === 'contact' && entry.operation.studentId === studentId),
              ),
              ...replacement,
            ],
            userId,
          )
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
  previousTapSnapshotKey?: string,
) {
  const marks = attendance.map((entry) => pendingSchema.parse({ ...entry, outcome: null }))
  const operations = students.map((operation) =>
    pendingStudentSchema.parse({ operation, outcome: null }),
  )
  const db = await openDatabase()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(['pending', 'studentPending', 'snapshots'], 'readwrite')
      const markStore = tx.objectStore('pending')
      // An earlier tap can move from pending to the saved snapshot before this write.
      const snapshotRequest =
        marks.length && previousTapSnapshotKey
          ? tx.objectStore('snapshots').get(previousTapSnapshotKey)
          : null
      const queueMarks = (snapshot: OfflineSnapshot | null) => {
        const markRequest = markStore.get(userId)
        markRequest.onsuccess = () => {
          const queue = z.array(pendingSchema).parse(markRequest.result ?? [])
          const versions = snapshot?.notebook
            ? projectEvents(snapshot.notebook.events).attendanceVersions
            : undefined
          for (const item of marks) {
            const previous = queue.findLast((entry) => attendanceKey(entry) === attendanceKey(item))
            const payload = item.event.payload
            const scope = attendanceScopeKey(payload)
            const currentId = versions
              ? versions.get(scope)?.event.id
              : snapshot?.attendance.find((entry) => attendanceScopeKey(entry) === scope)?.eventId
            queue.push({
              ...item,
              expectedEventId:
                previous?.event.id ?? (snapshot ? (currentId ?? null) : item.expectedEventId),
              ...(previous ? { expectedRevision: undefined } : {}),
            })
          }
          markStore.put(queue, userId)
        }
      }
      if (snapshotRequest)
        snapshotRequest.onsuccess = () =>
          queueMarks(offlineSnapshotSchema.safeParse(snapshotRequest.result).data ?? null)
      else queueMarks(null)
      const studentStore = tx.objectStore('studentPending')
      const studentRequest = studentStore.get(userId)
      studentRequest.onsuccess = () => {
        const queue = z.array(pendingStudentSchema).parse(studentRequest.result ?? [])
        queue.push(...operations)
        studentStore.put(queue, userId)
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error ?? new Error('Offline storage transaction aborted.'))
    })
  } finally {
    db.close()
  }
  notifyQueueChanged()
}
