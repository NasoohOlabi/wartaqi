import { Toast } from '@base-ui/react/toast'
import { useLanguage } from './useLanguage'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { z } from 'zod'
import {
  attendanceScopeKey,
  eventSchema,
  makeEvent,
  projectEvents,
  type LedgerEvent,
  type Payload,
} from '../shared/ledger'
import { assignedEvents, validateAssignedPayloads } from '../shared/roster'
import {
  apiUrl,
  getNotebook,
  getNotebookView,
  savesNetworkData,
  type NotebookFocus,
  type NotebookView,
  postEvents,
  postCorrections,
  NeonRequestError,
  InvalidNotebookSnapshotError,
} from './neon'
import {
  allowOfflineAccess,
  authorizeLocalGrant,
  clearLegacyOfflineAccess,
  clearOfflineAccess,
  localGrant,
  offlineAccess,
} from './offlineAccess'
import {
  attendanceKey,
  cacheOfflineRoster,
  committedOverlay,
  getOfflineSnapshot,
  readOfflineSnapshotRevision,
  listPendingAttendance,
  listPendingStudent,
  snapshotGenerationNow,
  queueNotebookOperations,
  subscribeOfflineQueue,
  UnpreparedOfflineNotebook,
  snapshotKey,
  revalidateOfflineQueue,
  type PendingAttendance,
  type PendingStudent,
} from './offlineAttendanceStore'
import { syncOfflineAttendance, syncOfflineStudent } from './offlineAttendanceSync'
import { offlineNotebook, overlayNotebook } from './offlineNotebookData'
import { offlineAttendanceRecordSchema } from '../shared/offlineAttendance'
import {
  offlineProfileOperationSchema,
  offlineStudentOperationSchema,
  profileFields,
} from '../shared/offlineStudent'
import { subscribeWorkspaceChanges } from './syncStream'
import { deferPwaReload } from './pwa'
import type {
  Course,
  Enrollment,
  NeonTeacher,
  NeonRosterStudent,
  NeonSnapshot,
  teacherStudentUpdateSchema,
} from '../shared/neon'

export type SaveStudentProfile = (
  input: z.infer<typeof teacherStudentUpdateSchema>,
) => Promise<boolean>

const locksUnavailableMessage =
  'This browser cannot safely coordinate saves between tabs. Use a current browser with Web Locks support.'

async function withPendingLock<T>(key: string, run: () => Promise<T> | T): Promise<T> {
  return navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
    if (!lock) throw new Error('Another tab is saving this account. Wait and try again.')
    return run()
  })
}

type DrainRun = {
  result: Promise<boolean>
  settled: Promise<void>
  box: { readAfter: Promise<boolean> | null }
}

// Same skip rules as syncOfflineAttendance: a blocked row must not open a delivery.
function attendanceWillSend(rows: readonly PendingAttendance[], retryBlocked: boolean) {
  const blocked = new Set<string>()
  for (const item of rows) {
    const markKey = attendanceKey(item)
    if (item.outcome && !(retryBlocked && item.outcome.kind === 'forbidden')) {
      if (!item.editTime || item.outcome.kind !== 'conflict') blocked.add(markKey)
      continue
    }
    if (blocked.has(markKey)) continue
    return true
  }
  return false
}

function studentQueueKey(operation: PendingStudent['operation']) {
  switch (operation.kind) {
    case 'note':
      return operation.event.id
    case 'profile-v1':
    case 'contact':
      return operation.studentId
    default: {
      const _exhaustive: never = operation
      return _exhaustive
    }
  }
}

// Same skip rules as syncOfflineStudent.
function studentWillSend(rows: readonly PendingStudent[], retryBlocked: boolean) {
  const blocked = new Set<string>()
  for (const item of rows) {
    const queueKey = studentQueueKey(item.operation)
    if (blocked.has(queueKey)) continue
    if (item.outcome && !(retryBlocked && item.outcome.kind === 'forbidden')) {
      if (!(
        item.operation.kind === 'profile-v1' &&
        item.operation.editTime &&
        item.outcome.kind === 'conflict'
      ))
        blocked.add(queueKey)
      continue
    }
    return true
  }
  return false
}

export function useLedger(
  neon: { userId: string; teacher: NeonTeacher },
  startOffline = false,
  enabled = true,
  focus?: NotebookFocus,
) {
  const { t, language } = useLanguage()
  const neonUserId = neon.userId
  const [snapshotTeacher, setSnapshotTeacher] = useState<NeonTeacher>()
  const key = `halaqa-pending-neon:${apiUrl}:${snapshotTeacher?.id ?? neon.teacher.id}`
  const [events, setEvents] = useState<LedgerEvent[]>([])
  const [roster, setRoster] = useState<NeonRosterStudent[]>([])
  const [courses, setCourses] = useState<Course[]>([])
  const [enrollments, setEnrollments] = useState<Enrollment[]>([])
  const [peerSessionDates, setPeerSessionDates] = useState<NeonSnapshot['peerSessionDates']>()
  const [pending, setPending] = useState<LedgerEvent[]>([])
  const [storageBlocked, setStorageBlocked] = useState(() =>
    !navigator.locks ? locksUnavailableMessage : '',
  )
  const [loaded, setLoaded] = useState(false)
  useEffect(() => (loaded ? deferPwaReload() : undefined), [loaded])
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const { add: addToast, close: closeToast } = Toast.useToastManager()
  const savedToastTimer = useRef<number | undefined>(undefined)
  const languageRef = useRef(language)
  const [offline, setOffline] = useState(startOffline)
  const [offlineExpired, setOfflineExpired] = useState(false)
  const [offlinePrepared, setOfflinePrepared] = useState(false)
  const [offlinePendingCount, setOfflinePendingCount] = useState(0)
  const [offlineNeedsReview, setOfflineNeedsReview] = useState(false)
  // Delivery can resume before an online read has replaced the offline snapshot.
  const [delivering, setDelivering] = useState(false)
  const confirmed = useRef<NotebookView | undefined>(undefined)
  const confirmedGeneration = useRef(0)
  const persisted = useRef<NeonSnapshot | undefined>(undefined)
  const noteConfirmed = useCallback((snapshot: NotebookView | undefined) => {
    confirmed.current = snapshot
    confirmedGeneration.current = snapshotGenerationNow()
  }, [])
  const confirmedFocusKey = useRef<string | undefined>(undefined)
  const completeRead = useRef<{ controller: AbortController; timer: number } | undefined>(undefined)
  const focusKey = focus ? JSON.stringify(focus) : undefined
  const requestedFocus = useRef({ key: focusKey, value: focus })
  const [focused, setFocused] = useState<{
    key: string
    value: NonNullable<NotebookView['focus']>
  }>()
  useLayoutEffect(() => {
    requestedFocus.current = { key: focusKey, value: focus }
    languageRef.current = language
  })
  const visibleScope = useRef<string | null>(null)
  const syncWriting = useRef(false)
  const active = useRef<object | null>(null)
  const connected = useRef(false)
  const readInFlight = useRef<{
    result: Promise<boolean>
    controller: AbortController
    key: string
    scope: string
    complete: boolean
  } | null>(null)
  const manualRetry = useRef<Promise<boolean> | null>(null)
  const syncInFlight = useRef<Promise<boolean> | null>(null)
  const activeRun = useRef<DrainRun | null>(null)
  const syncSettled = useRef<Promise<void>>(Promise.resolve())
  const readEpoch = useRef(0)
  const publishedEpoch = useRef(0)
  const pendingEpoch = useRef(0)
  const writeEpoch = useRef(0)
  const syncAgain = useRef(false)
  const offlineRef = useRef(startOffline)
  const [invalidSnapshot, setInvalidSnapshot] = useState(false)
  const invalid = 0

  function announceSaved(isCurrent: () => boolean) {
    window.clearTimeout(savedToastTimer.current)
    savedToastTimer.current = window.setTimeout(() => {
      if (!isCurrent()) return
      addToast({
        id: 'ledger-saved',
        type: 'success',
        title: languageRef.current === 'ar' ? 'تم حفظ التغييرات.' : 'Changes saved.',
      })
    }, 600)
  }

  const stopCompleteRead = useCallback(() => {
    if (!completeRead.current) return
    window.clearTimeout(completeRead.current.timer)
    completeRead.current.controller.abort()
    completeRead.current = undefined
  }, [])
  const applySnapshot = useCallback((snapshot: NeonSnapshot) => {
    setSnapshotTeacher(snapshot.teacher)
    setEvents(snapshot.events)
    setRoster(snapshot.students)
    setCourses(snapshot.courses)
    setEnrollments(snapshot.enrollments)
    setPeerSessionDates(snapshot.peerSessionDates)
    setLoaded(true)
  }, [])
  useEffect(() => {
    try {
      const stored = localStorage.getItem(key)
      // Restore the external pending batch when this access session mounts.
      // oxlint-disable-next-line react/set-state-in-effect
      setPending(stored === null ? [] : z.array(eventSchema).min(1).parse(JSON.parse(stored)))
      setStorageBlocked(navigator.locks ? '' : locksUnavailableMessage)
    } catch {
      setStorageBlocked(
        'Pending storage is unavailable or a saved batch is corrupted. Keep a copy of browser storage and ask the manager for help before saving.',
      )
    }
  }, [key])

  const loadOffline = useCallback(
    async (preferStored = false) => {
      const session = active.current
      const key = snapshotKey(neonUserId)
      const lease = offlineAccess()
      const grant = localGrant(neonUserId)
      const epoch = ++pendingEpoch.current
      const hasAccess = grant
        ? grant.account.role !== 'student' && grant.account.canRead
        : lease?.userId === neonUserId && lease.teacher?.id === neon.teacher.id
      const [cached, attendance, students] = await Promise.all([
        hasAccess
          ? getOfflineSnapshot(neonUserId, key).then(
              (value) =>
                value ??
                (grant &&
                lease?.userId === neonUserId &&
                lease.teacher?.id === grant.account.id &&
                lease.teacher.role === grant.account.role &&
                lease.teacher.canWrite === grant.account.canWrite
                  ? getOfflineSnapshot(neonUserId, neonUserId)
                  : null),
            )
          : Promise.resolve(null),
        listPendingAttendance(neonUserId, key),
        listPendingStudent(neonUserId, key),
      ])
      if (!session || active.current !== session || epoch !== pendingEpoch.current) return false
      if (
        snapshotKey(neonUserId) !== key ||
        (!grant && JSON.stringify(offlineAccess()) !== JSON.stringify(lease))
      )
        return false
      setOfflinePendingCount(attendance.length + students.length)
      setOfflineNeedsReview([...attendance, ...students].some(({ outcome }) => outcome !== null))
      setOfflinePrepared(Boolean(cached))
      const base = visibleScope.current === key ? confirmed.current : undefined
      const currentFocus = base?.focus && confirmedFocusKey.current === requestedFocus.current.key
      const committed = committedOverlay(neonUserId, confirmedGeneration.current)
      const paintedAttendance = [...committed.attendance, ...attendance]
      const paintedStudents = [...committed.students, ...students]
      if (
        cached &&
        (preferStored ||
          !base ||
          persisted.current === base ||
          (base.focus && offlineRef.current && !currentFocus))
      ) {
        const local = offlineNotebook(
          cached,
          lease?.teacher ?? neon.teacher,
          paintedAttendance,
          paintedStudents,
        )
        // Invitation profiles belong to the live response only.
        if (preferStored && cached.notebook) {
          const stored = { ...cached.notebook, teacher: base?.teacher ?? cached.notebook.teacher }
          noteConfirmed(stored)
          persisted.current = stored
          confirmedFocusKey.current = undefined
        }
        visibleScope.current = key
        setFocused(undefined)
        applySnapshot(base ? { ...local, teacher: base.teacher } : local)
      } else if (
        base &&
        publishedEpoch.current !== readEpoch.current &&
        attendance.length + students.length === 0 &&
        committed.attendance.length === 0 &&
        committed.students.length === 0
      ) {
        // The queued write already settled. Keep the visible mark until a later snapshot applies.
      } else if (
        base &&
        (!base.focus || currentFocus) &&
        (!offlineRef.current || hasAccess) &&
        visibleScope.current === key
      ) {
        const focusKey = confirmedFocusKey.current
        if (base.focus && focusKey) setFocused({ key: focusKey, value: base.focus })
        applySnapshot(overlayNotebook(base, paintedAttendance, paintedStudents))
      }
      return Boolean(cached || (base && (!base.focus || currentFocus)))
    },
    [neonUserId, neon.teacher, applySnapshot, noteConfirmed],
  )

  async function observeSnapshotRevision(key: string): Promise<{ key: string; revision: number }> {
    const revision = await readOfflineSnapshotRevision(neonUserId, key)
    return { key, revision }
  }

  async function accept(
    snapshot: NotebookView,
    session: object,
    cacheKey: string,
    epoch: number,
    startedDuringDelivery: boolean,
    observed: { key: string; revision: number } | null,
    sinceGeneration: number,
    viewKey?: string,
  ): Promise<'accepted' | 'stale' | 'recheck'> {
    const isCurrent = () =>
      active.current === session &&
      snapshotKey(neonUserId) === cacheKey &&
      (!snapshot.focus || requestedFocus.current.key === viewKey)
    const publishable = () =>
      isCurrent() && !syncWriting.current && !startedDuringDelivery && epoch === readEpoch.current
    if (!isCurrent()) return 'stale'
    if (
      !snapshot.teacher.canRead ||
      (snapshot.teacher.expiresAt && Date.parse(snapshot.teacher.expiresAt) <= Date.now())
    ) {
      clearOfflineAccess()
      noteConfirmed(undefined)
      connected.current = false
      setLoaded(false)
      setOfflinePrepared(false)
      setOfflineExpired(true)
      return 'stale'
    }
    const grant = localGrant(neonUserId)
    if (
      grant &&
      (grant.account.id !== snapshot.teacher.id ||
        grant.account.role !== snapshot.teacher.role ||
        grant.account.canWrite !== snapshot.teacher.canWrite ||
        grant.account.expiresAt !== snapshot.teacher.expiresAt)
    ) {
      authorizeLocalGrant(neonUserId, snapshot.teacher)
      cacheKey = snapshotKey(neonUserId)
    }
    if (!publishable()) return 'stale'
    let attendance: PendingAttendance[] = []
    let students: PendingStudent[] = []
    let queueChanged = false
    let overlay: 'current' | 'raw' | 'skip' = 'skip'
    try {
      if (!snapshot.focus)
        queueChanged = await revalidateOfflineQueue(neonUserId, snapshot, cacheKey)
      if (!publishable()) return 'stale'
      const pendingAt = pendingEpoch.current
      const pending = await Promise.all([
        listPendingAttendance(neonUserId, cacheKey),
        listPendingStudent(neonUserId, cacheKey),
      ])
      attendance = pending[0]
      students = pending[1]
      if (!publishable()) return 'stale'
      overlay = pendingAt === pendingEpoch.current ? 'current' : 'skip'
    } catch {
      if (!publishable()) return 'stale'
      overlay = 'raw'
    }
    const committed = committedOverlay(neonUserId, sinceGeneration)
    visibleScope.current = cacheKey
    setInvalidSnapshot(false)
    connected.current = true
    offlineRef.current = false
    setOffline(false)
    setOfflineExpired(false)
    setReadError('')
    if (overlay !== 'skip') {
      noteConfirmed(snapshot)
      publishedEpoch.current = readEpoch.current
      confirmedFocusKey.current = snapshot.focus ? viewKey : undefined
      setFocused(snapshot.focus && viewKey ? { key: viewKey, value: snapshot.focus } : undefined)
      const paintedAttendance = [...committed.attendance, ...attendance]
      const paintedStudents = [...committed.students, ...students]
      // Publish the authorized response even when browser storage is unavailable.
      if (overlay === 'current')
        applySnapshot(overlayNotebook(snapshot, paintedAttendance, paintedStudents))
      else applySnapshot(overlayNotebook(snapshot, committed.attendance, committed.students))
    }
    // An early drain may already have seen the empty queue before revalidation.
    if (queueChanged && (attendance.length || students.length)) void drain()
    if (snapshot.focus || !observed) return 'accepted'
    try {
      const replaced = await cacheOfflineRoster(
        neonUserId,
        snapshot,
        observed,
        sinceGeneration,
        cacheKey,
      )
      if (!publishable()) return 'stale'
      if (replaced) {
        persisted.current = snapshot
        if (snapshot.teacher.canWrite) {
          allowOfflineAccess(
            neonUserId,
            snapshot.teacher.name,
            snapshot.teacher.expiresAt ? Date.parse(snapshot.teacher.expiresAt) : null,
            snapshot.teacher,
          )
        } else clearLegacyOfflineAccess()
      }
      await loadOffline(!replaced)
      if (publishable() && !replaced) return 'recheck'
    } catch {
      // Storage failure cannot hide a validated online response.
    }
    return publishable() ? 'accepted' : 'stale'
  }

  function readNotebook(recheckOnConflict = true, forceComplete = false): Promise<boolean> {
    const session = active.current
    if (!session) return Promise.resolve(false)
    const cacheKey = snapshotKey(neonUserId)
    const epoch = readEpoch.current
    const startedDuringDelivery = syncWriting.current
    const view = requestedFocus.current
    const focus =
      forceComplete || (confirmed.current && !confirmed.current.focus) ? undefined : view.value
    const key = JSON.stringify([cacheKey, focus])
    const previous = readInFlight.current
    if (previous?.scope === cacheKey && (previous.key === key || previous.complete))
      return previous.result
    previous?.controller.abort()
    const controller = new AbortController()
    const isCurrent = () =>
      !controller.signal.aborted &&
      active.current === session &&
      snapshotKey(neonUserId) === cacheKey
    const recheck = () => {
      if (recheckOnConflict && isCurrent() && !locked.current && !syncWriting.current)
        void readNotebook(false)
    }
    let recheckNeeded = false
    stopCompleteRead()
    const task = (async () => {
      try {
        const sinceGeneration = confirmedGeneration.current
        const observed = await observeSnapshotRevision(cacheKey).catch(() => null)
        if (!isCurrent()) return false
        const started = performance.now()
        const snapshot = await getNotebookView(neonUserId, focus, controller.signal)
        const rapid = performance.now() - started < 450
        if (
          !isCurrent() ||
          locked.current ||
          syncWriting.current ||
          startedDuringDelivery ||
          epoch !== readEpoch.current
        )
          return false
        const accepted = await accept(
          snapshot,
          session,
          cacheKey,
          epoch,
          startedDuringDelivery,
          observed,
          sinceGeneration,
          view.key,
        )
        recheckNeeded = accepted === 'recheck'
        if (
          accepted === 'accepted' &&
          snapshot.focus &&
          rapid &&
          !(view.value?.kind === 'history' && view.value.before) &&
          !savesNetworkData() &&
          document.visibilityState === 'visible'
        ) {
          const controller = new AbortController()
          const stillCurrent = () =>
            !controller.signal.aborted &&
            isCurrent() &&
            confirmed.current === snapshot &&
            !locked.current &&
            !syncWriting.current &&
            epoch === readEpoch.current &&
            requestedFocus.current.key === view.key
          const timer = window.setTimeout(() => {
            if (!stillCurrent()) {
              if (completeRead.current?.controller === controller) completeRead.current = undefined
              return
            }
            const sinceGeneration = confirmedGeneration.current
            void observeSnapshotRevision(cacheKey)
              .catch(() => null)
              .then((observed) => {
                if (!stillCurrent()) return
                const completeEpoch = readEpoch.current
                const completeDuringDelivery = syncWriting.current
                return getNotebookView(neonUserId, undefined, controller.signal).then(
                  async (complete) => {
                    if (!stillCurrent()) return
                    const accepted = await accept(
                      complete,
                      session,
                      cacheKey,
                      completeEpoch,
                      completeDuringDelivery,
                      observed,
                      sinceGeneration,
                    )
                    if (accepted === 'recheck') recheck()
                  },
                )
              })
              .catch(() => undefined)
              .finally(() => {
                if (completeRead.current?.controller === controller)
                  completeRead.current = undefined
              })
          }, 750)
          completeRead.current = { controller, timer }
        }
        return accepted !== 'stale'
      } catch (cause) {
        if (
          !isCurrent() ||
          (focus && requestedFocus.current.key !== view.key) ||
          startedDuringDelivery ||
          epoch !== readEpoch.current
        )
          return false
        if (cause instanceof NeonRequestError && (cause.status === 401 || cause.status === 403)) {
          if (cause.status === 403) clearOfflineAccess()
          noteConfirmed(undefined)
          connected.current = false
          setLoaded(false)
          setOfflinePrepared(false)
          setReadError(errorText(cause))
        } else if (!(cause instanceof InvalidNotebookSnapshotError)) {
          connected.current = false
          offlineRef.current = true
          setOffline(true)
          if (await loadOffline().catch(() => false)) setReadError('')
          else setReadError(errorText(cause))
        } else {
          connected.current = false
          setInvalidSnapshot(true)
          setReadError(errorText(cause))
        }
        return false
      }
    })()
    readInFlight.current = { result: task, controller, key, scope: cacheKey, complete: !focus }
    void task
      .finally(() => {
        if (readInFlight.current?.result === task) {
          readInFlight.current = null
          if (recheckNeeded) recheck()
        }
      })
      .catch(() => {})
    return task
  }

  function staffMayWrite() {
    const grant = localGrant(neonUserId)
    if (grant) return grant.account.role !== 'student' && grant.account.canWrite
    const lease = offlineAccess()
    const teacher = lease?.teacher
    return lease?.userId === neonUserId && teacher !== undefined && teacher.canWrite
  }

  function canAttemptDelivery(isCurrent: () => boolean) {
    return Boolean(
      active.current &&
      isCurrent() &&
      navigator.locks &&
      !storageBlocked &&
      staffMayWrite() &&
      (navigator.onLine || connected.current),
    )
  }

  function openDrain(retryBlocked = false): DrainRun {
    const inFlight = syncInFlight.current
    if (inFlight && !retryBlocked) {
      syncAgain.current = true
      if (activeRun.current) return activeRun.current
      return { result: inFlight, settled: syncSettled.current, box: { readAfter: null } }
    }
    const session = active.current
    const cacheKey = snapshotKey(neonUserId)
    const isCurrent = () => active.current === session && snapshotKey(neonUserId) === cacheKey
    if (!canAttemptDelivery(isCurrent))
      return {
        result: Promise.resolve(false),
        settled: Promise.resolve(),
        box: { readAfter: null },
      }
    if (inFlight) {
      const box: DrainRun['box'] = { readAfter: null }
      let retryResult: Promise<boolean> = Promise.resolve(false)
      const settled = syncSettled.current
        .then(async () => {
          if (!isCurrent()) return
          const next = openDrain(true)
          retryResult = next.result
          await next.settled
          box.readAfter = next.box.readAfter
        })
        .catch(() => {})
      return { result: settled.then(() => retryResult), settled, box }
    }
    const box: DrainRun['box'] = { readAfter: null }
    let sent = false
    let denied = false
    const task = (async () => {
      if (localStorage.getItem(key)) return false
      const [attendance, students] = await Promise.all([
        listPendingAttendance(neonUserId, cacheKey),
        listPendingStudent(neonUserId, cacheKey),
      ])
      if (!canAttemptDelivery(isCurrent)) return false
      if (!attendanceWillSend(attendance, retryBlocked) && !studentWillSend(students, retryBlocked))
        return true
      const refreshSnapshot = async () => {
        // A concurrent GET may have started before the commit. Follow it with a fresh read.
        const reading = readInFlight.current?.result
        if (reading) await reading
        if (!isCurrent()) return false
        return readNotebook()
      }
      syncWriting.current = true
      setDelivering(true)
      readEpoch.current += 1
      sent = true
      try {
        const outcomes = await Promise.allSettled([
          syncOfflineAttendance(neonUserId, retryBlocked, cacheKey),
          syncOfflineStudent(neonUserId, retryBlocked, cacheKey),
        ])
        if (!isCurrent()) return false
        const uploaded = outcomes.some(
          (result) =>
            result.status === 'fulfilled' &&
            result.value.some(
              (outcome) => outcome.kind === 'saved' || outcome.kind === 'unchanged',
            ),
        )
        if (uploaded) {
          const savedWriteEpoch = writeEpoch.current
          const [remainingMarks, remainingStudents] = await Promise.all([
            listPendingAttendance(neonUserId, cacheKey),
            listPendingStudent(neonUserId, cacheKey),
          ])
          if (
            isCurrent() &&
            writeEpoch.current === savedWriteEpoch &&
            !remainingMarks.length &&
            !remainingStudents.length
          )
            announceSaved(isCurrent)
        }
        denied = outcomes.some(
          (result) =>
            result.status === 'rejected' &&
            result.reason instanceof NeonRequestError &&
            (result.reason.status === 401 || result.reason.status === 403),
        )
        return outcomes.every((result) => result.status === 'fulfilled')
      } finally {
        if (sent) {
          readEpoch.current += 1
          syncWriting.current = false
          if (active.current === session) setDelivering(false)
          if (isCurrent()) {
            const follow = refreshSnapshot()
            box.readAfter = follow
            if (denied) await follow
            else void follow
          }
        }
      }
    })().catch(() => false)
    const run: DrainRun = { result: task, settled: Promise.resolve(), box }
    run.settled = task
      .finally(() => {
        if (syncInFlight.current !== task) return
        syncInFlight.current = null
        syncWriting.current = false
        if (activeRun.current === run) activeRun.current = null
        if (syncAgain.current && isCurrent()) {
          syncAgain.current = false
          const next = openDrain(false)
          return next.settled.then(() => {
            box.readAfter = next.box.readAfter ?? box.readAfter
          })
        }
      })
      .then(
        () => undefined,
        () => undefined,
      )
    activeRun.current = run
    syncInFlight.current = task
    syncSettled.current = run.settled
    return run
  }

  function drain(retryBlocked = false) {
    return openDrain(retryBlocked).result
  }

  async function requestRefresh(retryBlocked = false) {
    if (!enabled) return false
    if (manualRetry.current) {
      if (retryBlocked) return manualRetry.current
      await manualRetry.current
      return readNotebook()
    }
    if (retryBlocked) {
      const session = active.current
      const key = snapshotKey(neonUserId)
      const current = () => active.current === session && snapshotKey(neonUserId) === key
      const task = (async () => {
        // A joined automatic drain cannot retry blocked operations.
        await syncSettled.current
        if (!current()) return false
        const epoch = readEpoch.current
        const view = requestedFocus.current.key
        if (!(await readNotebook())) {
          if (!current() || (epoch === readEpoch.current && requestedFocus.current.key === view))
            return false
          await syncSettled.current
          if (!current() || !(await readNotebook())) return false
        }
        if (!current()) return false
        return drain(true)
      })()
      manualRetry.current = task
      try {
        return await task
      } finally {
        if (manualRetry.current === task) manualRetry.current = null
      }
    }
    const epochBefore = readEpoch.current
    const session = active.current
    const cacheKey = snapshotKey(neonUserId)
    const early = canAttemptDelivery(
      () => active.current === session && snapshotKey(neonUserId) === cacheKey,
    )
    const started = openDrain()
    const readOk = await readNotebook()
    const run = early ? started : openDrain()
    await run.settled
    if (readEpoch.current === epochBefore && readOk) return true
    if (readEpoch.current === epochBefore) return false
    if (run.box.readAfter) return run.box.readAfter
    const sameSession = active.current === session && snapshotKey(neonUserId) === cacheKey
    if (sameSession) return readNotebook()
    return false
  }

  const refreshRef = useRef(requestRefresh)
  useLayoutEffect(() => {
    refreshRef.current = requestRefresh
  })
  const refresh = useCallback((retryBlocked = false) => refreshRef.current(retryBlocked), [])
  const previousFocus = useRef(focusKey)
  useEffect(() => {
    if (previousFocus.current === focusKey) return
    previousFocus.current = focusKey
    if (!enabled || (confirmed.current && !confirmed.current.focus)) return
    void refresh()
  }, [enabled, focusKey, refresh])
  useEffect(() => {
    const visibility = () => {
      if (document.visibilityState !== 'visible') stopCompleteRead()
    }
    document.addEventListener('visibilitychange', visibility)
    return () => {
      stopCompleteRead()
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [stopCompleteRead])
  const refreshAfterWrite = useCallback(async () => {
    const session = active.current
    const cacheKey = snapshotKey(neonUserId)
    // The in-flight snapshot may have started before the write committed.
    await readInFlight.current?.result
    if (active.current !== session || snapshotKey(neonUserId) !== cacheKey) return false
    return refresh()
  }, [neonUserId, refresh])

  const onQueueChange = useEffectEvent(() => {
    void loadOffline()
      .then((prepared) => {
        if (!prepared && !navigator.onLine && active.current)
          setReadError('Offline access expired. Connect and sign in again.')
      })
      .catch(() => {})
  })
  const onProbe = useEffectEvent(async () => {
    await refresh()
  })
  const probeOfflineConnection = useEffectEvent(() => {
    if (offlineRef.current && document.visibilityState === 'visible') void refresh()
  })
  const onDisconnect = useEffectEvent(() => {
    readEpoch.current += 1
    connected.current = false
    offlineRef.current = true
    setOffline(true)
    setDelivering(false)
    void loadOffline().catch(() => {})
  })
  const checkOfflineAccess = useEffectEvent(() => {
    if (visibleScope.current && visibleScope.current !== snapshotKey(neonUserId)) {
      visibleScope.current = null
      noteConfirmed(undefined)
      persisted.current = undefined
      connected.current = false
      setLoaded(false)
      setOfflinePrepared(false)
      if (enabled && localGrant(neonUserId)) void refresh()
    }
    if (!offlineRef.current || localGrant(neonUserId) || offlineAccess()?.userId === neonUserId)
      return
    noteConfirmed(undefined)
    setOfflinePrepared(false)
    setOfflineExpired(true)
    setLoaded(false)
  })
  useEffect(() => {
    const session = {}
    active.current = session
    const unsubscribe = subscribeOfflineQueue(onQueueChange)
    queueMicrotask(() => {
      if (active.current === session) onQueueChange()
    })
    window.addEventListener('offline', onDisconnect)
    window.addEventListener('storage', checkOfflineAccess)
    const accessTimer = window.setInterval(checkOfflineAccess, 1000)
    return () => {
      active.current = null
      noteConfirmed(undefined)
      visibleScope.current = null
      readInFlight.current?.controller.abort()
      readInFlight.current = null
      manualRetry.current = null
      persisted.current = undefined
      connected.current = false
      syncAgain.current = false
      syncInFlight.current = null
      syncWriting.current = false
      unsubscribe()
      window.removeEventListener('offline', onDisconnect)
      window.removeEventListener('storage', checkOfflineAccess)
      window.clearInterval(accessTimer)
      window.clearTimeout(savedToastTimer.current)
      closeToast('ledger-saved')
    }
  }, [closeToast, neonUserId, noteConfirmed])
  useEffect(() => {
    if (!enabled) return
    const unsubscribe = subscribeWorkspaceChanges(neonUserId, onProbe)
    const retryTimer = window.setInterval(probeOfflineConnection, 5000)
    return () => {
      unsubscribe()
      window.clearInterval(retryTimer)
    }
  }, [enabled, neonUserId])

  async function send(batch: LedgerEvent[], retry = false): Promise<boolean> {
    if (locked.current || invalidSnapshot || !batch.length) return false
    const session = active.current
    const cacheKey = snapshotKey(neonUserId)
    const isCurrent = () => active.current === session && snapshotKey(neonUserId) === cacheKey
    if (!session) return false
    window.clearTimeout(savedToastTimer.current)
    locked.current = true
    readEpoch.current += 1
    setBusy(true)
    setError('')
    let writeStarted = false
    let readbackNeeded = false
    try {
      if (!navigator.locks) {
        setStorageBlocked(
          'This browser cannot safely coordinate saves between tabs. Use a current browser with Web Locks support.',
        )
        return false
      }
      const saved = await withPendingLock(key, async () => {
        if (!isCurrent()) return false
        let existing: string | null
        try {
          existing = localStorage.getItem(key)
        } catch {
          const reason =
            'Could not persist the pending batch. No write was sent; restore browser storage before saving.'
          setStorageBlocked(reason)
          throw new Error(reason)
        }
        if (
          !retry &&
          ((await listPendingAttendance(neonUserId, cacheKey)).length ||
            (await listPendingStudent(neonUserId, cacheKey)).length)
        )
          throw new Error('Review pending offline changes before saving online.')
        const serialized = JSON.stringify(batch)
        if (retry ? existing !== serialized : existing !== null) {
          const reason = 'The pending batch changed in another tab. Reload before retrying.'
          setStorageBlocked(reason)
          throw new Error(reason)
        }
        if (!retry) {
          try {
            localStorage.setItem(key, serialized)
          } catch {
            const reason =
              'Could not persist the pending batch. No write was sent; restore browser storage before saving.'
            setStorageBlocked(reason)
            throw new Error(reason)
          }
        }
        setPending(batch)
        if (!neon.teacher.canWrite) throw new Error('Your account has read-only access.')
        if (confirmed.current?.focus && batch.every(({ payload }) => payload.kind === 'reversal')) {
          writeStarted = true
          await postCorrections(neonUserId, batch)
          if (!isCurrent()) return false
          localStorage.removeItem(key)
          return true
        }
        const sinceGeneration = confirmedGeneration.current
        const observed = await observeSnapshotRevision(cacheKey).catch(() => null)
        const current = await getNotebook(neon.userId)
        if (!isCurrent()) return false
        applySnapshot(current)
        if (
          projectEvents([...current.events, ...batch]).conflicts >
          projectEvents(current.events).conflicts
        )
          throw new Error(
            'A pending ID conflicts with a saved record. Ask the manager to inspect it before retrying.',
          )
        const ids = new Set(current.events.map((event) => event.id))
        const remaining = batch.filter((event) => !ids.has(event.id))
        validateAssignedPayloads(
          remaining.map((event) => event.payload),
          current.students,
          current.events,
          current.enrollments,
          current.courses,
        )
        let snapshot = current
        if (remaining.length) {
          writeStarted = true
          snapshot = await postEvents(neon.userId, remaining)
        }
        if (!isCurrent()) return false
        noteConfirmed(snapshot)
        confirmedFocusKey.current = undefined
        publishedEpoch.current = readEpoch.current
        setFocused(undefined)
        applySnapshot(snapshot)
        if (observed && (localGrant(neonUserId) || offlineAccess()?.userId === neonUserId))
          await cacheOfflineRoster(neonUserId, snapshot, observed, sinceGeneration, cacheKey)
            .then((replaced) => {
              if (replaced && isCurrent()) persisted.current = snapshot
              readbackNeeded = !replaced
            })
            .catch(() => {})
        if (!isCurrent()) return false
        localStorage.removeItem(key)
        return true
      })
      if (!saved || !isCurrent()) return false
      setPending([])
      if (readbackNeeded || confirmed.current?.focus) queueMicrotask(() => void refreshAfterWrite())
      announceSaved(isCurrent)
      return true
    } catch (cause) {
      if (!isCurrent()) return false
      setError(
        `${errorText(cause)}${writeStarted ? ' The save may already have reached the server. Retry the same pending batch to avoid counting it twice.' : ''}`,
      )
      return false
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  async function save(payloads: Payload[], observedMark?: string | null): Promise<boolean> {
    if (storageBlocked || pending.length || !loaded || !payloads.length || locked.current)
      return false
    const session = active.current
    const cacheKey = snapshotKey(neonUserId)
    const access = snapshotTeacher ?? neon.teacher
    const isCurrent = () => active.current === session && snapshotKey(neonUserId) === cacheKey
    if (!session || !access.canWrite || visibleScope.current !== cacheKey) return false
    const queueable = payloads.every(
      (payload) =>
        payload.kind === 'note' || (payload.kind === 'attendance' && !!payload.enrollmentId),
    )
    try {
      if (!queueable) {
        if (offline) throw new Error('This action is unavailable offline.')
        return await send(payloads.map((payload) => makeEvent(neon.teacher.name, payload)))
      }
      const marks: z.infer<typeof offlineAttendanceRecordSchema>[] = []
      const notes: z.infer<typeof offlineStudentOperationSchema>[] = []
      const projection = projectEvents(events)
      validateAssignedPayloads(payloads, roster, events, enrollments, courses)
      for (const payload of payloads) {
        if (payload.kind === 'attendance') {
          const current = projection.attendanceVersions.get(attendanceScopeKey(payload))
          const event = makeEvent(neon.teacher.name, payload)
          marks.push(
            offlineAttendanceRecordSchema.parse({
              event,
              editTime: event.editTime,
              expectedEventId:
                observedMark === undefined ? (current?.event.id ?? null) : observedMark,
            }),
          )
        } else {
          notes.push(
            offlineStudentOperationSchema.parse({
              kind: 'note',
              event: makeEvent(neon.teacher.name, payload),
            }),
          )
        }
      }
      setError('')
      await prepareForEdit(cacheKey, isCurrent)
      await withPendingLock(key, async () => {
        if (!isCurrent() || (!localGrant(neonUserId) && offlineAccess()?.userId !== neonUserId))
          throw new Error('Offline access has expired or been withdrawn.')
        if (localStorage.getItem(key))
          throw new Error('Resolve the pending online batch before saving offline.')
        try {
          await queueWithSnapshot(cacheKey, isCurrent, () =>
            queueNotebookOperations(neonUserId, marks, notes, observedMark === undefined, cacheKey),
          )
        } catch {
          void loadOffline().catch(() => setOfflinePrepared(false))
          throw new Error(offlineStorageError)
        }
      })
      if (!isCurrent()) return true
      writeEpoch.current += 1
      window.clearTimeout(savedToastTimer.current)
      await loadOffline().catch(() => false)
      void drain()
      return true
    } catch (cause) {
      if (isCurrent()) setError(errorText(cause))
      return false
    }
  }

  async function prepareForEdit(cacheKey: string, isCurrent: () => boolean) {
    if (offlinePrepared && isCurrent()) return
    if (!offlineRef.current && isCurrent()) await readNotebook(true, true)
    const snapshot =
      isCurrent() && (await getOfflineSnapshot(neonUserId, cacheKey).catch(() => null))
    if (!snapshot) throw new Error(offlineStorageError)
  }

  async function queueWithSnapshot(
    cacheKey: string,
    isCurrent: () => boolean,
    queue: () => Promise<void>,
  ) {
    try {
      await queue()
    } catch (cause) {
      const base = confirmed.current
      if (!(cause instanceof UnpreparedOfflineNotebook) || !isCurrent() || !base || base.focus)
        throw cause
      const generation = confirmedGeneration.current
      const observed = await observeSnapshotRevision(cacheKey)
      if (!isCurrent() || confirmed.current !== base) throw cause
      // Re-create an evicted copy from the current authorized full view. The
      // operation itself retains the observations from the original form.
      if (observed.revision === 0)
        await cacheOfflineRoster(neonUserId, base, observed, generation, cacheKey)
      await queue()
    }
  }
  async function discard() {
    if (
      !window.confirm(
        t(
          'Stop retrying this batch? It may already exist on the server. Refresh and check the saved records before entering it again.',
        ),
      )
    )
      return
    if (!navigator.locks) {
      setStorageBlocked(
        'This browser cannot safely coordinate saves between tabs. Use a current browser with Web Locks support.',
      )
      return
    }
    try {
      await withPendingLock(key, () => {
        if (localStorage.getItem(key) !== JSON.stringify(pending))
          throw new Error('The pending batch changed in another tab. Reload before discarding.')
        localStorage.removeItem(key)
        setPending([])
        setError('')
      })
    } catch (cause) {
      setError(errorText(cause))
    }
  }

  const saveStudentProfile: SaveStudentProfile = async (input) => {
    const session = active.current
    const cacheKey = snapshotKey(neonUserId)
    const isCurrent = () => active.current === session && snapshotKey(neonUserId) === cacheKey
    if (
      !session ||
      visibleScope.current !== cacheKey ||
      !(snapshotTeacher ?? neon.teacher).canWrite ||
      storageBlocked ||
      invalidSnapshot ||
      pending.length ||
      !roster.some((student) => student.studentId === input.studentId)
    )
      return false
    const changed = profileFields.filter((field) => input[field] !== input.expected[field])
    if (!changed.length) return true
    const operation = offlineProfileOperationSchema.parse({
      kind: 'profile-v1',
      editTime: new Date().toISOString(),
      id: crypto.randomUUID(),
      studentId: input.studentId,
      clientTime: new Date().toISOString(),
      expected: Object.fromEntries(changed.map((field) => [field, input.expected[field]])),
      changes: Object.fromEntries(changed.map((field) => [field, input[field]])),
    })
    try {
      await prepareForEdit(cacheKey, isCurrent)
      await withPendingLock(key, async () => {
        if (!isCurrent() || (!localGrant(neonUserId) && offlineAccess()?.userId !== neonUserId))
          throw new Error('Offline access has expired or been withdrawn.')
        if (localStorage.getItem(key))
          throw new Error('Resolve the pending online batch before saving offline.')
        try {
          await queueWithSnapshot(cacheKey, isCurrent, () =>
            queueNotebookOperations(neonUserId, [], [operation], false, cacheKey),
          )
        } catch {
          void loadOffline().catch(() => setOfflinePrepared(false))
          throw new Error(offlineStorageError)
        }
      })
      if (!isCurrent()) return true
      writeEpoch.current += 1
      setError('')
      window.clearTimeout(savedToastTimer.current)
      await loadOffline().catch(() => false)
      void drain()
      return true
    } catch (cause) {
      if (isCurrent()) setError(errorText(cause))
      return false
    }
  }

  const historyPage = focused?.value.kind === 'history'
  const scopedEvents = useMemo(
    () => (historyPage ? events : assignedEvents(events, roster)),
    [events, historyPage, roster],
  )
  return {
    events: scopedEvents,
    roster,
    courses,
    enrollments,
    peerSessionDates,
    snapshotTeacher,
    pending,
    storageBlocked,
    loaded: loaded && (!focused || focused.key === focusKey),
    changingFocus: loaded && !!focused && focused.key !== focusKey,
    focus: focused?.key === focusKey ? focused?.value : undefined,
    busy,
    error: readError || error,
    invalid,
    invalidSnapshot,
    offline,
    offlineExpired,
    offlinePrepared,
    offlinePendingCount,
    offlineNeedsReview,
    delivering,
    saveStudentProfile,
    refresh,
    refreshAfterWrite,
    save,
    retry: () => (storageBlocked ? Promise.resolve(false) : send(pending, true)),
    discard,
  }
}
const offlineStorageError =
  'Could not save these changes on this device. Restore browser storage and try again.'

function errorText(cause: unknown) {
  return cause instanceof Error ? cause.message : 'The request failed.'
}
