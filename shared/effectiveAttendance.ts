import type { Attendance } from './ledger'
import type { Enrollment, NeonRosterStudent } from './neon'

export type AttendanceRecord = { value: Attendance; inferred?: true }

export function effectiveAttendance(
  records: readonly AttendanceRecord[],
  enrollments: readonly Pick<Enrollment, 'id' | 'courseId' | 'studentId' | 'active'>[],
  students: readonly Pick<NeonRosterStudent, 'studentId' | 'active'>[],
  peerDates?: Record<string, string[]>,
) {
  const active = new Set(
    students.filter((student) => student.active).map(({ studentId }) => studentId),
  )
  const byId = new Map(enrollments.map((entry) => [entry.id, entry]))
  const sessions = new Map<string, Set<string>>()
  const marked = new Map<string, Set<string>>()
  const result: AttendanceRecord[] = []
  for (const record of records) {
    if (record.inferred) continue
    result.push(record)
    const { enrollmentId, studentId, date } = record.value
    if (!enrollmentId) continue
    const entry = byId.get(enrollmentId)
    if (!entry || entry.studentId !== studentId) continue
    const dates = sessions.get(entry.courseId) ?? new Set<string>()
    dates.add(date)
    sessions.set(entry.courseId, dates)
    const own = marked.get(enrollmentId) ?? new Set<string>()
    own.add(date)
    marked.set(enrollmentId, own)
  }
  for (const { id, courseId, studentId, active: enrolled } of enrollments) {
    if (!enrolled || !active.has(studentId)) continue
    // Peer dates omit scoped marks so a local clear can remove its last session.
    const scopedDates = sessions.get(courseId)
    const peers = peerDates?.[id]
    const dates = peers?.length ? new Set([...(scopedDates ?? []), ...peers]) : scopedDates
    const own = marked.get(id)
    for (const date of dates ?? []) {
      if (own?.has(date)) continue
      result.push({
        inferred: true,
        value: { kind: 'attendance', studentId, enrollmentId: id, date, status: 'absent' },
      })
    }
  }
  return result
}
