import { readSnapshot } from '@nasooholabi/sanad-core/indexeddb'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import {
  applyGradeChanges,
  gradeChanges,
  gradeOperationSchema,
  gradeOutcomeSchema,
  gradeReviewSchema,
  gradePath,
  type GradeValues,
} from '../shared/gradeSync'
import { NeonRequestError, request } from './neon'
import { localGrant } from './offlineAccess'
import { prepareGradeEdit } from './sanadOfflineJournal'
import { offlineLocks, offlineTransaction, sameOfflineWriter } from './sanadOfflineStorage'

const changedEvent = 'wartaq-grade-queue-change'
export const gradeAcceptedEvent = 'wartaq-grade-accepted'
const pendingSchema = z.object({
  operation: gradeOperationSchema,
  label: z.string(),
  outcome: gradeReviewSchema.nullable(),
})
export type PendingGrade = z.infer<typeof pendingSchema>
type QueuedGrade = PendingGrade & { generation: string }

export function gradeScope(userId: string) {
  const grant = localGrant(userId)
  return grant?.account.role === 'administrator' && grant.account.canWrite ? grant : null
}

type Scope = NonNullable<ReturnType<typeof gradeScope>>

function inScope(scope: Scope) {
  const current = gradeScope(scope.userId)
  return (
    current?.account.expiresAt === scope.account.expiresAt &&
    sameOfflineWriter(
      scope.userId,
      current && { ...current.account, generation: current.generation },
      { ...scope.account, generation: scope.generation },
    )
  )
}

function gradeKey(scope: Scope, enrollmentId: string, generation = scope.generation) {
  return [scope.userId, generation, enrollmentId]
}

const database = { name: 'wartaq-grade-sync', version: 1, stores: ['grades'] }
const gradeKeySchema = z.tuple([z.string(), z.uuid(), z.uuid()])

async function pendingGrades(scope: Scope) {
  if (!inScope(scope)) return []
  const range = IDBKeyRange.bound(
    [scope.userId, scope.generation],
    [scope.userId, scope.generation, []],
  )
  const { keys, values } = await offlineTransaction(
    database,
    'grades',
    'readonly',
    (
      tx,
      done: (result: { keys: IDBRequest<IDBValidKey[]>; values: IDBRequest<unknown[]> }) => void,
    ) => {
      const store = tx.objectStore('grades')
      done({ keys: store.getAllKeys(range), values: store.getAll(range) })
    },
  )
  if (!inScope(scope)) return []
  return z
    .array(pendingSchema)
    .parse(values.result)
    .filter(({ operation }, index) => {
      const key = gradeKeySchema.parse(keys.result[index])
      return (
        key[2] === operation.id &&
        operation.grant.id === scope.account.id &&
        operation.grant.expiresAt === scope.account.expiresAt
      )
    })
}

async function recoveredGrades(scope: Scope): Promise<QueuedGrade[]> {
  if (!inScope(scope)) return []
  const items = await offlineTransaction(
    database,
    'grades',
    'readonly',
    (tx, done: (value: QueuedGrade[]) => void, onSuccess) => {
      const result: QueuedGrade[] = []
      const range = IDBKeyRange.bound([scope.userId], [scope.userId, []])
      onSuccess(tx.objectStore('grades').openCursor(range), (cursor) => {
        if (!cursor || !inScope(scope)) return done(result)
        const key = gradeKeySchema.safeParse(cursor.key)
        const grade = pendingSchema.safeParse(cursor.value)
        if (
          key.success &&
          grade.success &&
          key.data[1] !== scope.generation &&
          key.data[2] === grade.data.operation.id &&
          grade.data.operation.grant.id === scope.account.id
        )
          result.push({ ...grade.data, generation: key.data[1] })
        cursor.continue()
      })
    },
  )
  return inScope(scope) ? items : []
}

function notifyQueueChanged() {
  window.dispatchEvent(new Event(changedEvent))
  try {
    localStorage.setItem(changedEvent, crypto.randomUUID())
  } catch {
    // Same-tab notification remains available after the write commits.
  }
}

export function subscribeGradeQueue(refresh: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === changedEvent) refresh()
  }
  window.addEventListener(changedEvent, refresh)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(changedEvent, refresh)
    window.removeEventListener('storage', onStorage)
  }
}

export function useGradeQueue(userId: string, kind: 'current' | 'recover' | 'hidden' = 'current') {
  const generation = kind === 'hidden' ? undefined : gradeScope(userId)?.generation
  const [snapshot, setSnapshot] = useState<{ generation: string; items: QueuedGrade[] }>()
  useEffect(() => {
    const scope = gradeScope(userId)
    if (!scope || scope.generation !== generation) return
    let active = true
    let version = 0
    function refresh() {
      if (!scope) return
      const requested = ++version
      const load =
        kind === 'recover'
          ? recoveredGrades(scope)
          : pendingGrades(scope).then((items) =>
              items.map((item) => ({ ...item, generation: scope.generation })),
            )
      void load
        .then((items) => {
          if (active && requested === version && inScope(scope))
            setSnapshot({ generation: scope.generation, items })
        })
        .catch(() => {})
    }
    refresh()
    const unsubscribe = subscribeGradeQueue(refresh)
    return () => {
      active = false
      unsubscribe()
    }
  }, [userId, generation, kind])
  return snapshot && snapshot.generation === generation ? snapshot.items : []
}

export async function queueGradeEdit({
  scope,
  id,
  label,
  previous,
  next,
}: {
  scope: Scope
  id: string
  label: string
  previous: GradeValues
  next: GradeValues
}) {
  if (!offlineLocks.available?.()) throw new Error('Browser does not support safe grade sync')
  const fields = gradeChanges(previous, next)
  if (!Object.keys(fields).length) return
  const item: PendingGrade = {
    operation: prepareGradeEdit({
      id,
      grant: { id: scope.account.id, expiresAt: scope.account.expiresAt },
      fields,
    }),
    label,
    outcome: null,
  }
  await offlineTransaction(database, 'grades', 'readwrite', (tx, done: (value: void) => void) => {
    if (!inScope(scope)) throw new Error('Grade access changed')
    tx.objectStore('grades').add(item, gradeKey(scope, id))
    done()
  })
  notifyQueueChanged()
}

function gradeLock(scope: Scope) {
  return JSON.stringify(['wartaq-grade-sync', scope.userId, scope.account.id])
}

export async function replayGrades(scope: Scope, retryBlocked = false) {
  if (!inScope(scope) || !navigator.onLine || !offlineLocks.available?.()) return
  await offlineLocks.run(gradeLock(scope), async () => {
    for (const item of await pendingGrades(scope)) {
      if (!inScope(scope) || !navigator.onLine) return
      if (item.outcome && !(retryBlocked && item.outcome.status === 'blocked')) continue
      if (!(await deliverGrade(scope, item, gradeKey(scope, item.operation.id)))) return
    }
  })
}

async function deliverGrade(scope: Scope, item: PendingGrade, key: string[], recover = false) {
  const body = recover
    ? {
        kind: 'recover-grade-edit',
        operation: item.operation,
        grant: { id: scope.account.id, expiresAt: scope.account.expiresAt },
      }
    : item.operation
  let outcome: z.infer<typeof gradeOutcomeSchema>
  try {
    outcome = gradeOutcomeSchema.parse(await request(gradePath, scope.userId, body))
  } catch (error) {
    if (
      !(error instanceof NeonRequestError) ||
      error.stale ||
      ![400, 409, 413, 422].includes(error.status)
    )
      return false
    outcome = { status: 'blocked' }
  }
  if (!inScope(scope)) return false
  if (outcome.status === 'blocked' && item.outcome?.status === 'blocked') return true
  const replacement = outcome.status === 'accepted' ? null : { ...item, outcome }
  if (!(await updateExactGrade(scope, key, item, replacement))) return false
  if (outcome.status === 'accepted' && inScope(scope))
    window.dispatchEvent(new CustomEvent(gradeAcceptedEvent, { detail: scope.generation }))
  notifyQueueChanged()
  return true
}

function updateExactGrade(
  scope: Scope,
  key: string[],
  expected: PendingGrade,
  next: PendingGrade | null,
) {
  return offlineTransaction(
    database,
    'grades',
    'readwrite',
    (tx, done: (value: boolean) => void, onSuccess) => {
      const store = tx.objectStore('grades')
      onSuccess(store.get(key), (raw) => {
        const current = pendingSchema.safeParse(raw)
        if (
          !inScope(scope) ||
          !current.success ||
          JSON.stringify(current.data) !== JSON.stringify(expected)
        )
          return done(false)
        if (next) store.put(next, key)
        else store.delete(key)
        done(true)
      })
    },
  )
}

export async function retryRecoveredGrade(scope: Scope, item: QueuedGrade) {
  if (!inScope(scope) || !navigator.onLine || !offlineLocks.available?.()) return
  await offlineLocks.run(gradeLock(scope), async () => {
    if (!inScope(scope)) return
    const key = gradeKey(scope, item.operation.id, item.generation)
    const current = pendingSchema.safeParse(await readSnapshot(database, 'grades', key))
    if (
      !current.success ||
      current.data.operation.requestId !== item.operation.requestId ||
      current.data.operation.grant.id !== scope.account.id ||
      current.data.outcome?.status === 'conflict' ||
      !inScope(scope)
    )
      return
    if (!(await deliverGrade(scope, current.data, key, true)))
      throw new Error('Grade recovery unavailable')
  })
}

export async function resolveGradeEdit(scope: Scope, item: QueuedGrade, keepMine: boolean) {
  if (!inScope(scope) || !offlineLocks.available?.()) return
  await offlineLocks.run(gradeLock(scope), async () => {
    if (!inScope(scope)) return
    const key = gradeKey(scope, item.operation.id, item.generation)
    const current = pendingSchema.safeParse(await readSnapshot(database, 'grades', key))
    if (
      !current.success ||
      JSON.stringify(current.data) !== JSON.stringify(pendingSchema.parse(item)) ||
      current.data.operation.grant.id !== scope.account.id ||
      !inScope(scope)
    )
      return
    const outcome = current.data.outcome
    if (keepMine && outcome?.status === 'conflict') {
      const desired = applyGradeChanges(outcome.current, current.data.operation.fields)
      const fields = gradeChanges(outcome.current, desired)
      const operation = prepareGradeEdit({
        id: current.data.operation.id,
        grant: current.data.operation.grant,
        fields,
      })
      const next = { ...current.data, operation, outcome: null }
      if (await updateExactGrade(scope, key, current.data, next)) notifyQueueChanged()
    } else if (!keepMine) {
      if (await updateExactGrade(scope, key, current.data, null)) notifyQueueChanged()
    }
  })
}
