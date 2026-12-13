import { z } from 'zod'

export const attendanceStatuses = ['present', 'absent', 'excused', 'unmarked'] as const
type AttendanceStatus = (typeof attendanceStatuses)[number]

export const attendanceStatusLabels = {
  en: { present: 'Present', absent: 'Absent', excused: 'Excused', unmarked: 'Unmarked' },
  ar: { present: 'حاضر', absent: 'غائب', excused: 'معذور', unmarked: 'لم يُسجل' },
}

const sessionMessages = {
  en: { empty: 'No students in this session.', notice: 'Open Attendance to see the rest.' },
  ar: { empty: 'لا يوجد طلاب.', notice: 'افتح الحضور لعرض البقية.' },
}

type AttendanceRow = { name: string; status: AttendanceStatus }
export type SessionAnswer = {
  course: string | undefined
  date: string
  rows: AttendanceRow[]
  filter?: { status: AttendanceStatus; total: number }
  notice?: string
  empty?: string
}

// Keep this grammar aligned with rust-agent/src/attendance.rs::render.
const sessionHeading = /^(?:(.+) — )?(\d{4}-\d{2}-\d{2})$/u
const isoDate = z.iso.date()
const sessionRowLimit = 30
const invalidLabel = /[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/u

function isLabel(value: string) {
  return value.trim().length > 0 && value.length <= 200 && !invalidLabel.test(value)
}

export function hasSessionHeading(text: string) {
  return sessionHeading.test(text.split(/\r?\n/u, 1)[0])
}

export function parseSessionAnswer(text: string): SessionAnswer | undefined {
  if (text.length > 3500) return
  const [heading, ...lines] = text.split(/\r?\n/u)
  const match = sessionHeading.exec(heading)
  if (!match || lines.length === 0) return
  const [, course, date] = match
  if (!isoDate.safeParse(date).success || (course !== undefined && !isLabel(course))) return

  for (const language of ['en', 'ar'] as const) {
    const { empty, notice } = sessionMessages[language]
    if (lines.length === 1 && lines[0] === empty) {
      return { course, date, rows: [], empty }
    }

    // Both the row limit and the UTF-16 reply budget can end a session early.
    const hasNotice = lines.at(-1) === notice
    const rowLines = hasNotice ? lines.slice(0, -1) : [...lines]
    let filter: SessionAnswer['filter']
    const first = rowLines[0] ?? ''
    const filteredStatus = attendanceStatuses.find((status) =>
      first.startsWith(attendanceStatusLabels[language][status] + ': '),
    )
    if (filteredStatus && /: [1-9]\d{0,4}$/u.test(first)) {
      filter = { status: filteredStatus, total: Number(first.split(': ')[1]) }
      rowLines.shift()
    }
    if (!rowLines.length || rowLines.length > sessionRowLimit) continue

    const rows: AttendanceRow[] = []
    for (const line of rowLines) {
      const separator = line.lastIndexOf(': ')
      if (separator <= 0) break
      const name = line.slice(0, separator)
      const mark = line.slice(separator + 2)
      const status = attendanceStatuses.find(
        (value) => attendanceStatusLabels[language][value] === mark,
      )
      if (!status || (filter && status !== filter.status) || !isLabel(name)) break
      rows.push({ name, status })
    }

    if (rows.length !== rowLines.length) continue
    if (filter && (hasNotice ? filter.total <= rows.length : filter.total !== rows.length)) continue
    return { course, date, rows, filter, notice: hasNotice ? notice : undefined }
  }
}
