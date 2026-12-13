import type { projectEvents } from './ledger'
import type { Course, Enrollment, NeonRosterStudent } from './neon'

export function courseReadiness({
  course,
  enrollments,
  students,
  attendance,
  recordedEnrollmentIds,
}: {
  course: Course
  enrollments: Enrollment[]
  students: NeonRosterStudent[]
  attendance: ReturnType<typeof projectEvents>['attendance']
  recordedEnrollmentIds?: string[]
}) {
  const activeStudents = new Map(
    students.filter((student) => student.active).map((student) => [student.studentId, student]),
  )
  const marked = new Set(
    recordedEnrollmentIds ??
      attendance.flatMap(({ value }) => (value.enrollmentId ? [value.enrollmentId] : [])),
  )
  // A single surviving course mark supplies a result for all active members.
  const hasSession = enrollments.some(
    (entry) => entry.courseId === course.id && marked.has(entry.id),
  )
  const rows = enrollments.flatMap((entry) => {
    const student = activeStudents.get(entry.studentId)
    if (!entry.active || entry.courseId !== course.id || !student) return []
    return [{ entry, student }]
  })
  return {
    total: rows.length,
    theory: rows.filter(({ entry }) => entry.theory === null),
    practical: rows.filter(({ entry }) => entry.practical === null),
    attendance: hasSession ? [] : rows,
    lowTheory: rows.filter(
      ({ entry }) => entry.theory !== null && entry.theory < course.theoryMinimum,
    ),
    lowPractical: rows.filter(
      ({ entry }) => entry.practical !== null && entry.practical < course.practicalMinimum,
    ),
  }
}
