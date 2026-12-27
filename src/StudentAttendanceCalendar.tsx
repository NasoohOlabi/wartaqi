import { Button } from '@base-ui/react/button'
import { Check, ChevronLeft, ChevronRight, Eraser, Minus, X } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { attendanceScopeKey, statuses, type Status } from '../shared/ledger'
import type { AttendanceRecord } from '../shared/effectiveAttendance'
import { today } from './queryState'
import { useAttendanceDateConfirmation } from './useAttendanceDateConfirmation'
import { useLanguage } from './useLanguage'

type CalendarSelection = { kind: 'month'; month: string } | { kind: 'day'; date: string }
type CalendarEditor = {
  disabled: boolean
  save: (date: string, status: Status | null) => Promise<boolean>
}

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
  initialDate,
  editor,
  viewAction,
}: {
  records: AttendanceRecord[]
  courseName: (enrollmentId: string | undefined) => string
  initialDate?: string
  editor?: CalendarEditor
  viewAction?: ReactNode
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
  if (!editor && (!firstDate || !lastDate))
    return <p className="muted">{ar ? 'لا توجد سجلات حضور' : 'No attendance records'}</p>

  const defaultDate =
    initialDate && (editor || recordsByDay.has(initialDate)) ? initialDate : (lastDate ?? today())
  const firstMonth = editor ? '0001-01' : monthOf(firstDate)
  const lastMonth = editor ? '9999-12' : monthOf(lastDate ?? defaultDate)
  const preferredDate = selection?.kind === 'day' ? selection.date : defaultDate
  const preferredMonth = selection?.kind === 'month' ? selection.month : monthOf(preferredDate)
  const month = preferredMonth < firstMonth ? firstMonth : preferredMonth
  const displayedMonth = month > lastMonth ? lastMonth : month
  const monthStart = utcDate(`${displayedMonth}-01`)
  const selectedDate =
    selection?.kind !== 'month' &&
    monthOf(preferredDate) === displayedMonth &&
    (editor || recordsByDay.has(preferredDate))
      ? preferredDate
      : (dates.findLast((date) => monthOf(date) === displayedMonth) ??
        (editor ? `${displayedMonth}-01` : undefined))
  const selectedRecords = selectedDate ? recordsByDay.get(selectedDate) : undefined
  const selectedMark = selectedRecords?.find((record) => !record.inferred)?.value.status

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
        <h3 id={monthId} aria-live="polite">
          {monthFormatter.format(monthStart)}
        </h3>
        <div className="student-calendar-month-actions">
          <Button
            className="icon-button"
            aria-label={previousMonth}
            title={previousMonth}
            disabled={displayedMonth === firstMonth}
            onClick={() => showMonth(-1)}
          >
            <ChevronLeft className="icon-directional" size={20} aria-hidden="true" />
          </Button>
          <Button
            className="icon-button"
            aria-label={nextMonth}
            title={nextMonth}
            disabled={displayedMonth === lastMonth}
            onClick={() => showMonth(1)}
          >
            <ChevronRight className="icon-directional" size={20} aria-hidden="true" />
          </Button>
          {viewAction}
        </div>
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
                if (!dayRecords && !editor)
                  return (
                    <td key={day}>
                      <span className="student-calendar-day student-calendar-unmarked">
                        <time dateTime={date}>{numberFormatter.format(day)}</time>
                      </span>
                    </td>
                  )
                const dayStatuses = new Set(dayRecords?.map(({ value }) => value.status))
                const marks = statuses.filter((status) => dayStatuses.has(status))
                const markLabel = marks.length
                  ? markList.format(marks.map((status) => labels[status]))
                  : t('Not marked')
                return (
                  <td key={day}>
                    <Button
                      className={`student-calendar-day${dayRecords ? '' : ' student-calendar-unmarked'}`}
                      aria-label={`${dayFormatter.format(utcDate(date))}${ar ? '،' : ','} ${markLabel}`}
                      aria-pressed={selectedDate === date}
                      onClick={() => setSelection({ kind: 'day', date })}
                    >
                      <time dateTime={date}>{numberFormatter.format(day)}</time>
                      {!!marks.length && (
                        <span className="student-calendar-indicators">
                          {marks.map((status) => (
                            <AttendanceMark key={status} status={status} />
                          ))}
                        </span>
                      )}
                    </Button>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {editor && selectedDate && (
        <AttendanceDayEditor
          date={selectedDate}
          dateLabel={dayFormatter.format(utcDate(selectedDate))}
          marks={labels}
          status={selectedMark}
          inferred={selectedRecords?.some((record) => record.inferred)}
          {...editor}
        />
      )}
      {!editor && (
        <>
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
        </>
      )}
    </div>
  )
}

function AttendanceDayEditor({
  date,
  dateLabel,
  marks,
  status,
  inferred,
  disabled,
  save,
}: CalendarEditor & {
  date: string
  dateLabel: string
  marks: Record<Status, string>
  status?: Status
  inferred?: boolean
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const radioName = useId()
  const dateId = useId()
  const [saving, setSaving] = useState(false)
  const { confirmAttendanceDate, attendanceDateDialog } = useAttendanceDateConfirmation(
    disabled ? 'read-only' : 'calendar',
    date,
  )
  const clearLabel = ar ? 'مسح علامة الحضور' : 'Clear attendance mark'

  async function changeMark(next: Status | null) {
    if (disabled || saving || !(await confirmAttendanceDate())) return
    setSaving(true)
    try {
      await save(date, next)
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="student-calendar-editor" aria-labelledby={dateId}>
      <div className="student-calendar-selection-heading" aria-live="polite">
        <h4 id={dateId}>
          <time dateTime={date}>{dateLabel}</time>
        </h4>
        {inferred && (
          <span>
            {marks.absent} · {t('Not marked')}
          </span>
        )}
      </div>
      <div
        className="student-calendar-choices"
        role="radiogroup"
        aria-label={ar ? 'حالة الحضور' : 'Attendance status'}
        aria-describedby={dateId}
      >
        {statuses.map((choice) => (
          <label key={choice} className="student-calendar-choice">
            <input
              type="radio"
              name={radioName}
              value={choice}
              checked={status === choice}
              disabled={disabled || saving}
              onChange={() => void changeMark(choice)}
            />
            <AttendanceMark status={choice} />
            {marks[choice]}
          </label>
        ))}
      </div>
      <button
        type="button"
        className="icon-button student-calendar-clear"
        aria-label={clearLabel}
        title={clearLabel}
        disabled={disabled || saving || !status}
        onClick={() => void changeMark(null)}
      >
        <Eraser size={20} aria-hidden="true" />
      </button>
      {attendanceDateDialog}
    </section>
  )
}
