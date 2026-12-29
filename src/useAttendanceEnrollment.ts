import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  attendanceEnrollmentPath,
  attendanceEnrollmentResult,
  type AttendanceEnrollment,
} from '../shared/attendanceEnrollment'
import type { Enrollment, NeonRosterStudent } from '../shared/neon'
import { newEditVersion } from './accountRequest'
import { NeonRequestError, request } from './neon'
import { captureAccountRequestScope } from './sanadQuery'
import { studentDisplayNames } from './studentDisplayName'
import { createStaffStudentSearch, isStudentNameSearch } from './studentSearch'

type Feedback = 'saved' | 'conflict' | 'failed'

export function useAttendanceEnrollment({
  userId,
  courseId,
  date,
  roster,
  memberships,
  enabled,
  disabled,
  confirmAttendanceDate,
  refreshAfterWrite,
}: {
  userId: string
  courseId: string
  date: string
  roster: NeonRosterStudent[]
  memberships: Enrollment[]
  enabled: boolean
  disabled: boolean
  confirmAttendanceDate: () => Promise<boolean>
  refreshAfterWrite: () => Promise<boolean>
}) {
  const scope = `${userId}:${courseId}:${date}`
  const candidates = useMemo(() => {
    if (!enabled) return []
    const enrolled = new Set(
      memberships.filter(({ active }) => active).map((entry) => entry.studentId),
    )
    return roster.filter(({ studentId }) => !enrolled.has(studentId))
  }, [enabled, memberships, roster])
  const search = useMemo(() => createStaffStudentSearch(candidates), [candidates])
  const label = useMemo(() => studentDisplayNames(enabled ? roster : []), [enabled, roster])
  const current = useRef({ scope, enabled, disabled, candidates })
  useLayoutEffect(() => {
    current.current = { scope, enabled, disabled, candidates }
    return () => {
      current.current.enabled = false
    }
  }, [scope, enabled, disabled, candidates])

  const attempts = useRef(
    new Map<
      string,
      { edit: ReturnType<typeof newEditVersion>; saved: boolean; isCurrent: () => boolean }
    >(),
  )
  const confirmations = useRef(new Set<string>())
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set())
  const [feedback, setFeedback] = useState<{ scope: string; kind: Feedback }>()
  const keyFor = (studentId: string) => `${scope}:${studentId}`

  async function save(studentId: string) {
    const allowed = () => {
      const state = current.current
      return (
        state.scope === scope &&
        state.enabled &&
        !state.disabled &&
        navigator.onLine &&
        state.candidates.some((student) => student.studentId === studentId)
      )
    }
    const key = keyFor(studentId)
    if (!allowed() || confirmations.current.has(key)) return false
    const isCurrent = captureAccountRequestScope(userId)
    confirmations.current.add(key)
    try {
      if (!(await confirmAttendanceDate()) || !allowed() || !isCurrent()) return false
      setPending((previous) => new Set(previous).add(key))
      setFeedback(undefined)
      const previous = attempts.current.get(key)
      const attempt = previous?.isCurrent()
        ? previous
        : { edit: newEditVersion(), saved: false, isCurrent }
      const { edit } = attempt
      const body: AttendanceEnrollment = {
        courseId,
        studentId,
        attendance: { id: edit.id, date, clientTime: edit.time },
      }
      attempts.current.set(key, attempt)
      try {
        if (!attempt.saved) {
          attendanceEnrollmentResult.parse(
            await request(attendanceEnrollmentPath, userId, body, true, edit),
          )
          attempt.saved = true
        }
        if (!isCurrent()) return false
        if (!(await refreshAfterWrite())) throw new Error('Attendance refresh failed')
        if (!isCurrent()) return false
        attempts.current.delete(key)
        if (current.current.scope === scope) setFeedback({ scope, kind: 'saved' })
        return true
      } catch (error) {
        if (!isCurrent() || (error instanceof NeonRequestError && error.stale)) {
          attempts.current.delete(key)
          return false
        }
        const conflict = error instanceof NeonRequestError && error.status === 409
        if (conflict) {
          attempts.current.delete(key)
          await refreshAfterWrite().catch(() => false)
        }
        if (current.current.scope === scope)
          setFeedback({ scope, kind: conflict ? 'conflict' : 'failed' })
        return false
      } finally {
        setPending((previous) => {
          const next = new Set(previous)
          next.delete(key)
          return next
        })
      }
    } finally {
      confirmations.current.delete(key)
    }
  }

  return {
    find: (query: string, choices: ReadonlyMap<string, number>) =>
      isStudentNameSearch(query) ? search(query, choices) : [],
    label,
    disabled,
    busy: (studentId: string) => pending.has(keyFor(studentId)),
    feedback: enabled && feedback?.scope === scope ? feedback.kind : undefined,
    save,
  }
}
