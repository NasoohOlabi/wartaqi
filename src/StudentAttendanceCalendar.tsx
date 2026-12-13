import { Button } from '@base-ui/react/button'
import { Check, ChevronLeft, ChevronRight, Minus, X } from 'lucide-react'
import { useId, useState } from 'react'
import { attendanceScopeKey, statuses, type Status } from '../shared/ledger'
import type { AttendanceRecord } from '../shared/effectiveAttendance'
import { useLanguage } from './useLanguage'

type CalendarSelection = { kind: 'month'; month: string } | { kind: 'day'; date: string }

const markIcons = { present: Check, absent: X, excused: Minus }

function AttendanceMark({ status }: { status: Status }) {
  const Icon = markIcons[status]
  return (
    <Icon
      className="student-calendar-mark"
      data-status={status}
      strokeWidth={2.5}
      aria-hidden="true"
      focusable="false"
    />
  )
}

function monthOf(date: string) {
  return date.slice(0, 7)
}

function utcDate(date: string) {
  return new Date(`${date}T00:00:00Z`)
}

export function StudentAttendanceCalendar({
  records,
  courseName,
}: {
  records: AttendanceRecord[]
  courseName: (enrollmentId: string | undefined) => string
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const monthId = useId()
  const dayId = useId()
  const [selection, setSelection] = useState<CalendarSelection>()
  const recordsByDay = new Map<string, AttendanceRecord[]>()
  for (const record of records) {
    const date = record.value.date
    const day = recordsByDay.get(date)
    if (day) day.push(record)
    else recordsByDay.set(date, [record])
  }
  const dates = [...recordsByDay.keys()].sort()
  const firstDate = dates[0]
  const lastDate = dates.at(-1)
  if (!firstDate || !lastDate)
    return <p className="muted">{ar ? 'لا توجد سجلات حضور' : 'No attendance records'}</p>

  const firstMonth = monthOf(firstDate)
  const lastMonth = monthOf(lastDate)
  const preferredMonth =
    selection?.kind === 'month' ? selection.month : monthOf(selection?.date ?? lastDate)
  const month = preferredMonth < firstMonth ? firstMonth : preferredMonth
  const displayedMonth = month > lastMonth ? lastMonth : month
  const monthStart = utcDate(`${displayedMonth}-01`)
  const selectedDate =
    selection?.kind === 'day' &&
    monthOf(selection.date) === displayedMonth &&
    recordsByDay.has(selection.date)
      ? selection.date
      : dates.findLast((date) => monthOf(date) === displayedMonth)
  const selectedRecords = selectedDate ? recordsByDay.get(selectedDate) : undefined

  const firstWeekday = ar ? 6 : 1
  const daysBefore = (monthStart.getUTCDay() - firstWeekday + 7) % 7
  const monthEnd = new Date(monthStart)
  monthEnd.setUTCMonth(monthStart.getUTCMonth() + 1, 0)
  const daysInMonth = monthEnd.getUTCDate()
  const weeks = Array.from({ length: Math.ceil((daysBefore + daysInMonth) / 7) }, (_, week) =>
    Array.from({ length: 7 }, (_, weekday) => week * 7 + weekday - daysBefore + 1),
  )

  const locale = ar ? 'ar-SY-u-nu-arab' : 'en-GB'
  const dateOptions = { calendar: 'gregory', timeZone: 'UTC' }
  const monthFormatter = new Intl.DateTimeFormat(locale, {
    ...dateOptions,
    month: 'long',
    year: 'numeric',
  })
  const dayFormatter = new Intl.DateTimeFormat(locale, {
    ...dateOptions,
    dateStyle: 'full',
  })
  const shortWeekday = new Intl.DateTimeFormat(locale, { ...dateOptions, weekday: 'short' })
  const longWeekday = new Intl.DateTimeFormat(locale, { ...dateOptions, weekday: 'long' })
  const weekdays = Array.from({ length: 7 }, (_, weekday) => {
    const date = new Date(monthStart)
    date.setUTCDate(weekday - daysBefore + 1)
    return { short: shortWeekday.format(date), long: longWeekday.format(date) }
  })
  const numberFormatter = new Intl.NumberFormat(locale)
  const markList = new Intl.ListFormat(locale)
  const labels = {
    present: ar ? t('present') : 'Present',
    absent: ar ? t('absent') : 'Absent',
    excused: ar ? t('excused') : 'Excused',
  }
  const previousMonth = ar ? 'الشهر السابق' : 'Previous month'
  const nextMonth = ar ? 'الشهر التالي' : 'Next month'

  function showMonth(delta: number) {
    const month = new Date(monthStart)
    month.setUTCMonth(month.getUTCMonth() + delta)
    setSelection({ kind: 'month', month: monthOf(month.toISOString()) })
  }

  return (
    <div className="student-calendar">
      <div className="student-calendar-month">
        <Button
          className="icon-button"
          aria-label={previousMonth}
          title={previousMonth}
          disabled={displayedMonth === firstMonth}
          onClick={() => showMonth(-1)}
        >
          <ChevronLeft className="icon-directional" size={20} aria-hidden="true" />
        </Button>
        <h3 id={monthId} aria-live="polite">
          {monthFormatter.format(monthStart)}
        </h3>
        <Button
          className="icon-button"
          aria-label={nextMonth}
          title={nextMonth}
          disabled={displayedMonth === lastMonth}
          onClick={() => showMonth(1)}
        >
          <ChevronRight className="icon-directional" size={20} aria-hidden="true" />
        </Button>
      </div>
      <table className="student-calendar-grid" aria-labelledby={monthId}>
        <thead>
          <tr>
            {weekdays.map(({ short, long }) => (
              <th key={long} scope="col" aria-label={long}>
                {short}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]}>
              {week.map((day) => {
                if (day < 1 || day > daysInMonth) return <td key={day} />
                const date = `${displayedMonth}-${String(day).padStart(2, '0')}`
                const dayRecords = recordsByDay.get(date)
                if (!dayRecords)
                  return (
                    <td key={day}>
                      <span className="student-calendar-day student-calendar-unmarked">
                        <time dateTime={date}>{numberFormatter.format(day)}</time>
                      </span>
                    </td>
                  )
                const dayStatuses = new Set(dayRecords.map(({ value }) => value.status))
                const marks = statuses.filter((status) => dayStatuses.has(status))
                return (
                  <td key={day}>
                    <Button
                      className="student-calendar-day"
                      aria-label={`${dayFormatter.format(utcDate(date))}${ar ? '،' : ','} ${markList.format(marks.map((status) => labels[status]))}`}
                      aria-pressed={selectedDate === date}
                      onClick={() => setSelection({ kind: 'day', date })}
                    >
                      <time dateTime={date}>{numberFormatter.format(day)}</time>
                      <span className="student-calendar-indicators">
                        {marks.map((status) => (
                          <AttendanceMark key={status} status={status} />
                        ))}
                      </span>
                    </Button>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <ul
        className="student-calendar-legend"
        aria-label={ar ? 'علامات الحضور' : 'Attendance marks'}
      >
        {statuses.map((status) => (
          <li key={status}>
            <AttendanceMark status={status} />
            {labels[status]}
          </li>
        ))}
      </ul>
      <div aria-live="polite">
        {selectedDate && selectedRecords ? (
          <section className="student-calendar-details" aria-labelledby={dayId}>
            <h4 id={dayId}>
              <time dateTime={selectedDate}>{dayFormatter.format(utcDate(selectedDate))}</time>
            </h4>
            <ul>
              {selectedRecords.map(({ value }) => (
                <li key={attendanceScopeKey(value)}>
                  <bdi>{courseName(value.enrollmentId)}</bdi>
                  <span>
                    <AttendanceMark status={value.status} />
                    {labels[value.status]}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <p className="muted">
            {ar ? 'لا توجد سجلات حضور في هذا الشهر' : 'No attendance records this month'}
          </p>
        )}
      </div>
    </div>
  )
}
