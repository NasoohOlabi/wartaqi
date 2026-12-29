import { replaySyncBatches, type PendingSync, type SyncOutcome } from '@nasooholabi/sanad-core/sync'
import { ZodError } from 'zod'
import { offlineAttendanceResponseSchema } from '../shared/offlineAttendance'
import { offlineStudentOutcomeSchema } from '../shared/offlineStudent'
import { NeonRequestError, request } from './neon'
import { offlineWriteScope } from './offlineAccess'
import {
  attendanceKey,
  attendanceRecord,
  listPendingAttendance,
  listPendingStudent,
  recordAttendanceOutcomes,
  recordStudentOutcome,
  studentOperationId,
  snapshotKey,
  type AttendanceOutcome,
  type PendingAttendance,
  type PendingStudent,
  type StudentOperation,
  type StudentOutcome,
} from './offlineAttendanceStore'
import {
  attendanceLock,
  sameOfflineWriter,
  studentLock,
  withOfflineLock,
} from './sanadOfflineStorage'

type Mark = ReturnType<typeof attendanceRecord>

class InvalidSyncReceipt extends Error {}

function retryable(error: unknown) {
  // A malformed receipt or a local stale 409 can follow an already-applied write.
  // Leave the durable operation for recovery using its original identity.
  if (
    error instanceof InvalidSyncReceipt ||
    error instanceof ZodError ||
    error instanceof SyntaxError
  )
    return false
  if (error instanceof NeonRequestError) return error.status >= 500
  return !(error instanceof DOMException && error.name === 'AbortError')
}

function deliveryGuard(userId: string, cacheKey: string) {
  const scope = offlineWriteScope(userId)
  return () =>
    snapshotKey(userId) === cacheKey && sameOfflineWriter(userId, scope, offlineWriteScope(userId))
}

// Sanad requires JSON values. Existing IndexedDB rows can contain undefined optional
// fields, which are already omitted by the Wartaqi HTTP transport.
function wire<T>(value: T): T {
  return JSON.parse(JSON.stringify(value))
}

function syncOutcome<C extends AttendanceOutcome | StudentOutcome>(receipt: C): SyncOutcome<C> {
  const outcome: SyncOutcome<C> = {
    id: receipt.id,
    kind: receipt.kind === 'id_conflict' ? 'blocked' : receipt.kind,
    current: wire(receipt),
  }
  if ('current' in receipt && receipt.kind === 'unchanged')
    outcome.currentId = receipt.current?.eventId ?? null
  return outcome
}

function queuedAttendance(item: PendingAttendance): PendingSync<Mark, AttendanceOutcome> {
  return {
    operation: {
      id: item.event.id,
      key: attendanceKey(item),
      payload: wire(attendanceRecord(item)),
      expectedId: item.expectedEventId,
      ...(item.editTime && { editTime: item.editTime }),
    },
    outcome: item.outcome && syncOutcome(item.outcome),
  }
}

function studentReplayKey(operation: StudentOperation) {
  return operation.kind === 'note' ? operation.event.id : operation.studentId
}

function queuedStudent(item: PendingStudent): PendingSync<StudentOperation, StudentOutcome> {
  const { operation } = item
  return {
    operation: {
      id: studentOperationId(operation),
      key: studentReplayKey(operation),
      payload: wire(operation),
      ...(operation.kind === 'profile-v1' &&
        operation.editTime && { editTime: operation.editTime }),
    },
    outcome: item.outcome && syncOutcome(item.outcome),
  }
}

function willSend<T, C>(items: Iterable<PendingSync<T, C>>, retryForbidden: boolean) {
  const blocked = new Set<string>()
  for (const { operation, outcome } of items) {
    if (blocked.has(operation.key)) continue
    if (!outcome || (retryForbidden && outcome.kind === 'forbidden')) return true
    if (!(operation.editTime && outcome.kind === 'conflict')) blocked.add(operation.key)
  }
  return false
}

export function attendanceWillSend(items: PendingAttendance[], retryForbidden: boolean) {
  return willSend(items.map(queuedAttendance), retryForbidden)
}

export function studentWillSend(items: PendingStudent[], retryForbidden: boolean) {
  return willSend(items.map(queuedStudent), retryForbidden)
}

export async function syncOfflineAttendance(
  userId: string,
  retryForbidden = false,
  cacheKey = snapshotKey(userId),
) {
  const isCurrent = deliveryGuard(userId, cacheKey)
  const outcomes = await withOfflineLock(attendanceLock(userId), async () => {
    if (!isCurrent()) return []
    const delivered: AttendanceOutcome[] = []
    await replaySyncBatches({
      pending: (await listPendingAttendance(userId, cacheKey)).map(queuedAttendance),
      maxRecords: 100,
      // Wartaqi's existing attendance route limits batch count. The adapter adds
      // bookkeeping around the wire records so a generic byte limit cannot measure it.
      maxBytes: Number.MAX_SAFE_INTEGER,
      retryForbidden,
      continueTimedConflicts: true,
      isCurrent,
      retryable,
      async send({ records }) {
        const response = await request(
          '/api/attendance/sync',
          userId,
          {
            accountId: userId,
            records: records.map(({ payload, expectedId }) => ({
              ...payload,
              expectedEventId: expectedId,
            })),
          },
          false,
        )
        return {
          outcomes: offlineAttendanceResponseSchema.parse(response).outcomes.map(syncOutcome),
        }
      },
      async commit(records, receipts) {
        const deliveries = records.map(({ payload, expectedId }, i) => ({
          record: { ...payload, expectedEventId: expectedId ?? null },
          outcome: offlineAttendanceResponseSchema.shape.outcomes.element.parse(
            receipts[i]?.current,
          ),
        }))
        if (!(await recordAttendanceOutcomes(userId, deliveries, cacheKey, isCurrent))) return false
        if (isCurrent()) delivered.push(...deliveries.map(({ outcome }) => outcome))
        return true
      },
    })
    return delivered
  })
  return outcomes ?? []
}

export async function syncOfflineStudent(
  userId: string,
  retryForbidden = false,
  cacheKey = snapshotKey(userId),
) {
  const isCurrent = deliveryGuard(userId, cacheKey)
  const outcomes = await withOfflineLock(studentLock(userId), async () => {
    if (!isCurrent()) return []
    const delivered: StudentOutcome[] = []
    await replaySyncBatches({
      pending: (await listPendingStudent(userId, cacheKey)).map(queuedStudent),
      maxRecords: 1,
      retryForbidden,
      continueTimedConflicts: true,
      isCurrent,
      retryable,
      async send({ records: [record] }) {
        const operation = record.payload
        const parsed = offlineStudentOutcomeSchema.parse(
          await request(
            '/api/student/sync',
            userId,
            {
              accountId: userId,
              operation,
            },
            false,
          ),
        )
        if (
          operation.kind === 'profile-v1' &&
          ((parsed.kind === 'saved' && !parsed.profile) ||
            (parsed.kind === 'conflict' && (!parsed.profile || !parsed.profileConflicts?.length)))
        )
          throw new InvalidSyncReceipt(
            'The profile sync response did not include the saved values.',
          )
        return { outcomes: [syncOutcome(parsed)] }
      },
      async commit([record], [receipt]) {
        const outcome = offlineStudentOutcomeSchema.parse(receipt.current)
        if (!(await recordStudentOutcome(userId, record.payload, outcome, cacheKey, isCurrent)))
          return false
        if (isCurrent()) delivered.push(outcome)
        return true
      },
    })
    return delivered
  })
  return outcomes ?? []
}
