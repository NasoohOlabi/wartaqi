import type { AttendanceRecord } from './effectiveAttendance'
import type { Status } from './ledger'

export const attendanceCohorts = ['first', 'repeat', 'returned', 'streak'] as const

export type AttendanceTrendPoint = {
  date: string
  total: number
} & Record<(typeof attendanceCohorts)[number], number>

export type AttendanceBucket = { days: number; students: number }
export type WeekdayAttendance = { date: string; sessions: number; averagePresent: number }

export function summarizeAttendance(
  students: readonly { studentId: string }[],
  records: readonly AttendanceRecord[],
) {
  const daysPresent = new Map(students.map(({ studentId }) => [studentId, 0]))
  const byDate = new Map<string, Map<string, Status>>()
  for (const { value } of records) {
    const { date, studentId, status } = value
    if (!daysPresent.has(studentId)) continue
    let marks = byDate.get(date)
    if (!marks) {
      marks = new Map()
      byDate.set(date, marks)
    }
    marks.set(studentId, status)
  }

  // An inferred absence comes from a session recorded by another authorized course member.
  const sessions = [...byDate].sort(([a], [b]) => a.localeCompare(b))
  const weekdays = new Map<number, { date: string; sessions: number; present: number }>()
  let previousRuns = new Map<string, number>()
  const trend = sessions.map(([date, marks]) => {
    const point: AttendanceTrendPoint = {
      date,
      total: 0,
      first: 0,
      repeat: 0,
      returned: 0,
      streak: 0,
    }
    const runs = new Map<string, number>()
    for (const [studentId, status] of marks) {
      if (status !== 'present') continue
      const priorDays = daysPresent.get(studentId) ?? 0
      const run = (previousRuns.get(studentId) ?? 0) + 1
      const cohort = run >= 3 ? 'streak' : run === 2 ? 'repeat' : priorDays ? 'returned' : 'first'
      point[cohort]++
      point.total++
      runs.set(studentId, run)
      daysPresent.set(studentId, priorDays + 1)
    }
    previousRuns = runs

    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay()
    const entry = weekdays.get(weekday) ?? { date, sessions: 0, present: 0 }
    entry.sessions++
    entry.present += point.total
    weekdays.set(weekday, entry)
    return point
  })

  const bucketCounts: number[] = [0]
  for (const days of daysPresent.values()) bucketCounts[days] = (bucketCounts[days] ?? 0) + 1
  const buckets: AttendanceBucket[] = Array.from({ length: bucketCounts.length }, (_, days) => ({
    days,
    students: bucketCounts[days] ?? 0,
  }))

  return {
    trend,
    daysPresent,
    buckets,
    weekdays: [...weekdays]
      .sort(([a], [b]) => a - b)
      .map(([, { date, sessions, present }]): WeekdayAttendance => ({
        date,
        sessions,
        averagePresent: present / sessions,
      })),
    recentSessions: sessions.slice(-6),
  }
}

export function recentlyMissingRegulars(
  recentSessions: ReturnType<typeof summarizeAttendance>['recentSessions'],
  studentIds: ReadonlySet<string>,
) {
  return [...studentIds]
    .flatMap((studentId) => {
      let priorPresent = 0
      let missedDates: string[] = []
      for (const [date, marks] of recentSessions) {
        const status = marks.get(studentId)
        if (status === 'present') {
          priorPresent++
          missedDates = []
        }
        if (status === 'absent') missedDates.push(date)
      }
      return priorPresent >= 2 && missedDates.length
        ? [{ studentId, priorPresent, missedDates }]
        : []
    })
    .sort((a, b) => b.missedDates.length - a.missedDates.length || b.priorPresent - a.priorPresent)
}
