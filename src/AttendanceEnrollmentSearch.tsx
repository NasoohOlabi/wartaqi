import { useId } from 'react'
import type { NeonRosterStudent } from '../shared/neon'
import { useLanguage } from './useLanguage'
import type { useAttendanceEnrollment } from './useAttendanceEnrollment'

export type AttendanceEnrollmentSearchState = ReturnType<typeof useAttendanceEnrollment>

export function AttendanceEnrollmentSearch({
  state,
  matches,
  recordChoice,
}: {
  state: AttendanceEnrollmentSearchState
  matches: readonly NeonRosterStudent[]
  recordChoice: (studentId: string) => void
}) {
  const { language } = useLanguage()
  const heading = useId()
  const ar = language === 'ar'
  const action = ar ? 'تسجيل الطالب وإثبات حضوره' : 'Enroll and mark Present'
  const busyLabel = ar ? 'جارٍ تسجيل الطالب وإثبات حضوره…' : 'Enrolling and marking Present…'
  const message = {
    saved: ar ? 'تم تسجيل الطالب وإثبات حضوره.' : 'Student enrolled and marked Present.',
    conflict: ar
      ? 'تغيّرت بيانات التسجيل أو الحضور. راجع القائمة وحاول مجددًا.'
      : 'Enrollment or attendance changed. Review the list and try again.',
    failed: ar
      ? 'تعذّر تأكيد التسجيل والحضور. حاول مرة أخرى.'
      : 'Could not confirm enrollment and attendance. Try again.',
  }

  return (
    <>
      {matches.length > 0 && (
        <section aria-labelledby={heading} className="mt-4">
          <h2 id={heading}>{ar ? 'غير المسجلين' : 'Not enrolled'}</h2>
          <ul className="m-0 list-none p-0" role="list">
            {matches.map((student) => {
              const { studentId } = student
              const name = state.label(student)
              const busy = state.busy(studentId)
              return (
                <li
                  key={studentId}
                  className="flex flex-wrap items-center justify-between gap-2 border-b border-current/10 py-2"
                >
                  <bdi className="min-w-0 wrap-anywhere">{name}</bdi>
                  <button
                    className="secondary min-h-11 max-w-full whitespace-normal"
                    type="button"
                    aria-label={`${action}: ${name}`}
                    aria-busy={busy}
                    disabled={state.disabled || busy}
                    onClick={async () => {
                      if (await state.save(studentId)) recordChoice(studentId)
                    }}
                  >
                    {busy ? busyLabel : action}
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {state.feedback && (
        <p className="mt-2" role={state.feedback === 'saved' ? 'status' : 'alert'}>
          {message[state.feedback]}
        </p>
      )}
    </>
  )
}
