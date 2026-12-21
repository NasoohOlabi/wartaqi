import { offlineStudentOutcomeSchema } from '../shared/offlineStudent'
import { NeonRequestError, request } from './neon'
import { offlineWriteScope } from './offlineAccess'
import {
  attendanceKey,
  listPendingAttendance,
  listPendingStudent,
  recordStudentOutcome,
  studentOperationId,
  recordAttendanceOutcome,
  snapshotKey,
  syncResponseSchema,
} from './offlineAttendanceStore'

async function sendQueuedOperation(
  path: string,
  userId: string,
  isCurrent: () => boolean,
  body: unknown,
): Promise<unknown> {
  for (let attempt = 0; ; attempt += 1) {
    if (!isCurrent()) throw new Error('Your access changed.')
    try {
      return await request(path, userId, body, false)
    } catch (cause) {
      if (attempt === 2 || (cause instanceof NeonRequestError && cause.status < 500)) throw cause
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt))
    }
  }
}

function deliveryGuard(userId: string, cacheKey: string) {
  const scope = offlineWriteScope(userId)
  return () => {
    const active = offlineWriteScope(userId)
    return (
      scope !== null &&
      active?.generation === scope.generation &&
      active.id === scope.id &&
      active.role === scope.role &&
      snapshotKey(userId) === cacheKey
    )
  }
}

export async function syncOfflineAttendance(
  userId: string,
  retryForbidden = false,
  cacheKey = snapshotKey(userId),
) {
  if (!navigator.locks)
    throw new Error('This browser cannot safely coordinate offline sync between tabs.')
  const isCurrent = deliveryGuard(userId, cacheKey)
  return navigator.locks.request(`halaqa-offline-sync:${userId}`, async () => {
    if (!isCurrent()) return []
    const pending = await listPendingAttendance(userId, cacheKey)
    const outcomes = []
    const blocked = new Set<string>()
    const accepted = new Map<string, string | null>()
    // Never send two edits to one mark before the first outcome is durable.
    for (let index = 0; index < pending.length;) {
      if (!isCurrent()) break
      const keys = new Set<string>()
      const batch: typeof pending = []
      while (index < pending.length && batch.length < 100) {
        const item = pending[index]
        const key = attendanceKey(item)
        if (keys.has(key)) break
        index++
        if (item.outcome && !(retryForbidden && item.outcome.kind === 'forbidden')) {
          if (!item.editTime || item.outcome.kind !== 'conflict') blocked.add(key)
          continue
        }
        if (blocked.has(key)) continue
        keys.add(key)
        batch.push(item)
      }
      if (!batch.length) continue
      const records = batch.map(({ event, expectedEventId, expectedRevision, editTime }) => ({
        event,
        expectedRevision,
        editTime,
        expectedEventId:
          expectedEventId && accepted.has(expectedEventId)
            ? (accepted.get(expectedEventId) ?? null)
            : expectedEventId,
      }))
      const result = await sendQueuedOperation('/api/attendance/sync', userId, isCurrent, {
        accountId: userId,
        records,
      })
      const response = syncResponseSchema.parse(result)
      if (
        response.outcomes.length !== batch.length ||
        response.outcomes.some((outcome, i) => outcome.id !== batch[i].event.id)
      )
        throw new Error('The attendance sync response did not match the queued records.')
      for (const [i, outcome] of response.outcomes.entries()) {
        if (!isCurrent()) return outcomes
        const item = batch[i]
        await recordAttendanceOutcome(userId, outcome, cacheKey)
        outcomes.push(outcome)
        if (outcome.kind === 'unchanged')
          accepted.set(item.event.id, outcome.current?.eventId ?? null)
        else if (outcome.kind !== 'saved' && !(item.editTime && outcome.kind === 'conflict'))
          blocked.add(attendanceKey(item))
      }
    }
    return outcomes
  })
}

export async function syncOfflineStudent(
  userId: string,
  retryForbidden = false,
  cacheKey = snapshotKey(userId),
) {
  if (!navigator.locks)
    throw new Error('This browser cannot safely coordinate offline sync between tabs.')
  const isCurrent = deliveryGuard(userId, cacheKey)
  return navigator.locks.request(`halaqa-offline-student-sync:${userId}`, async () => {
    if (!isCurrent()) return []
    const pending = await listPendingStudent(userId, cacheKey)
    const outcomes = []
    const blocked = new Set<string>()
    for (const item of pending) {
      if (!isCurrent()) break
      const operation = item.operation
      const key = operation.kind === 'note' ? operation.event.id : operation.studentId
      if (blocked.has(key)) continue
      if (item.outcome && !(retryForbidden && item.outcome.kind === 'forbidden')) {
        if (!(
          operation.kind === 'profile-v1' &&
          operation.editTime &&
          item.outcome?.kind === 'conflict'
        ))
          blocked.add(key)
        continue
      }
      const result = await sendQueuedOperation('/api/student/sync', userId, isCurrent, {
        accountId: userId,
        operation,
      })
      const outcome = offlineStudentOutcomeSchema.parse(result)
      if (outcome.id !== studentOperationId(operation))
        throw new Error('The student sync response did not match the queued record.')
      if (
        operation.kind === 'profile-v1' &&
        ((outcome.kind === 'saved' && !outcome.profile) ||
          (outcome.kind === 'conflict' && (!outcome.profile || !outcome.profileConflicts?.length)))
      )
        throw new Error('The profile sync response did not include the saved values.')
      if (!isCurrent()) return outcomes
      await recordStudentOutcome(userId, outcome, cacheKey)
      outcomes.push(outcome)
      if (
        outcome.kind !== 'saved' &&
        !(operation.kind === 'profile-v1' && operation.editTime && outcome.kind === 'conflict')
      )
        blocked.add(key)
    }
    return outcomes
  })
}
