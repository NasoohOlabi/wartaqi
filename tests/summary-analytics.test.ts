import { describe, expect, it } from 'vitest-runner'
import type { AttendanceRecord } from '../shared/effectiveAttendance'
import type { Status } from '../shared/ledger'
import {
  attendanceCohorts,
  recentlyMissingRegulars,
  summarizeAttendance,
} from '../shared/summaryAnalytics'

const roster = ['a', 'b', 'c', 'd'].map((studentId) => ({ studentId }))

function mark(studentId: string, date: string, status: Status, inferred?: true): AttendanceRecord {
  return { value: { kind: 'attendance', studentId, date, status }, inferred }
}

describe('course summary analytics', () => {
  it('uses chronological recorded sessions, including zero attendance and peer-only dates', () => {
    const records = [
      mark('a', '2026-01-28', 'present'),
      mark('a', '2026-01-07', 'present'),
      mark('a', '2026-01-14', 'present'),
      mark('b', '2026-01-14', 'present'),
      mark('a', '2026-01-15', 'present'),
      mark('b', '2026-01-15', 'excused'),
      mark('a', '2026-01-21', 'absent', true),
      mark('a', '2026-01-22', 'excused'),
      mark('b', '2026-01-28', 'present'),
      mark('other-course-student', '2026-01-25', 'present'),
    ]
    const summary = summarizeAttendance(roster, records)
    expect(summary.trend).toEqual([
      { date: '2026-01-07', total: 1, first: 1, repeat: 0, returned: 0, streak: 0 },
      { date: '2026-01-14', total: 2, first: 1, repeat: 1, returned: 0, streak: 0 },
      { date: '2026-01-15', total: 1, first: 0, repeat: 0, returned: 0, streak: 1 },
      { date: '2026-01-21', total: 0, first: 0, repeat: 0, returned: 0, streak: 0 },
      { date: '2026-01-22', total: 0, first: 0, repeat: 0, returned: 0, streak: 0 },
      { date: '2026-01-28', total: 2, first: 0, repeat: 0, returned: 2, streak: 0 },
    ])
    for (const point of summary.trend)
      expect(attendanceCohorts.reduce((sum, cohort) => sum + point[cohort], 0)).toBe(point.total)
    expect(summary.weekdays).toEqual([
      { date: '2026-01-07', sessions: 4, averagePresent: 1.25 },
      { date: '2026-01-15', sessions: 2, averagePresent: 0.5 },
    ])
    expect(summary.daysPresent).toEqual(
      new Map([
        ['a', 4],
        ['b', 2],
        ['c', 0],
        ['d', 0],
      ]),
    )
    expect(summary.buckets).toEqual([
      { days: 0, students: 2 },
      { days: 1, students: 0 },
      { days: 2, students: 1 },
      { days: 3, students: 0 },
      { days: 4, students: 1 },
    ])
  })

  it('includes a single recorded weekday and keeps zero-day students even with no marks', () => {
    expect(summarizeAttendance(roster, [mark('a', '2026-01-12', 'excused')]).weekdays).toEqual([
      { date: '2026-01-12', sessions: 1, averagePresent: 0 },
    ])
    expect(summarizeAttendance(roster, [])).toMatchObject({
      trend: [],
      weekdays: [],
      buckets: [{ days: 0, students: 4 }],
    })
  })

  it('follows up current regulars for recent absences since their last present mark', () => {
    const early = '2026-01-01'
    const first = '2026-01-02'
    const second = '2026-01-03'
    const third = '2026-01-04'
    const fourth = '2026-01-05'
    const fifth = '2026-01-06'
    const last = '2026-01-07'
    const { recentSessions } = summarizeAttendance(roster, [
      mark('d', early, 'present'),
      ...roster
        .filter(({ studentId }) => studentId !== 'd')
        .map(({ studentId }) => mark(studentId, first, 'present')),
      ...roster.map(({ studentId }) => mark(studentId, second, 'present')),
      mark('a', third, 'absent', true),
      mark('b', third, 'excused'),
      mark('c', third, 'absent'),
      mark('d', third, 'absent'),
      mark('a', fourth, 'excused'),
      mark('b', fourth, 'excused'),
      mark('a', fifth, 'absent'),
      mark('c', fifth, 'absent'),
      mark('b', last, 'excused'),
    ])
    expect(recentlyMissingRegulars(recentSessions, new Set(['a', 'b', 'd']))).toEqual([
      { studentId: 'a', priorPresent: 2, missedDates: [third, fifth] },
    ])
    const resumed = recentSessions.with(-1, [last, new Map([['a', 'present']])])
    expect(recentlyMissingRegulars(resumed, new Set(['a']))).toEqual([])
  })
})
