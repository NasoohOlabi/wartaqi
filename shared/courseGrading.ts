import type { Attendance } from './ledger'
import type { Course, Enrollment } from './neon'

type AttendanceRows = { value: Attendance }[]

function attendancePercent(present: number, total: number) {
  return total ? (present / total) * 100 : null
}

export function courseAttendanceRatios(attendance: AttendanceRows) {
  const counts = new Map<string, { present: number; total: number }>()
  for (const { value } of attendance) {
    if (!value.enrollmentId) continue
    const count = counts.get(value.enrollmentId) ?? { present: 0, total: 0 }
    count.total++
    if (value.status === 'present') count.present++
    counts.set(value.enrollmentId, count)
  }
  return (entry: Enrollment) => {
    const count = counts.get(entry.id)
    return count ? attendancePercent(count.present, count.total) : null
  }
}

export function courseAttendance(attendance: AttendanceRows, entry: Enrollment) {
  const rows = attendance.filter(({ value }) => value.enrollmentId === entry.id)
  const present = rows.filter(({ value }) => value.status === 'present').length
  const absent = rows.filter(({ value }) => value.status === 'absent').length
  const excused = rows.filter(({ value }) => value.status === 'excused').length
  return {
    present,
    absent,
    excused,
    total: rows.length,
    ratio: attendancePercent(present, rows.length),
  }
}

export function savedGradeResult(course: Course, entry: Enrollment, ratio: number | null) {
  if (entry.practical === null || entry.theory === null || ratio === null) return 'pending'
  return entry.practical >= course.practicalMinimum &&
    entry.theory >= course.theoryMinimum &&
    ratio >= course.attendanceMinimum
    ? 'pass'
    : 'fail'
}

export function effectiveGradeResult(course: Course, entry: Enrollment, ratio: number | null) {
  const decision = entry.gradeDecisions.at(-1)
  return decision && decision.result !== 'calculated'
    ? decision.result
    : savedGradeResult(course, entry, ratio)
}

export function missingCourseScores(entries: Enrollment[]) {
  return entries.filter(
    (entry) => entry.active && (entry.practical === null || entry.theory === null),
  )
}
