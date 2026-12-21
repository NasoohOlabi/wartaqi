import { Popover } from '@base-ui/react/popover'
import { useId, useState } from 'react'
import { rankAbsenceSessions } from '../shared/attendanceInsights'
import type { AttendanceRecord } from '../shared/effectiveAttendance'
import type { Student } from '../shared/ledger'
import { recentlyMissingRegulars, type summarizeAttendance } from '../shared/summaryAnalytics'
import { SummaryDistribution, SummaryTrend } from './SummaryCharts'
import { chartColors } from './summaryChartCanvas'
import { useLanguage } from './useLanguage'
import './SummaryInsights.css'

const shortWeekdayAr = ['أحد', 'اثن', 'ثلا', 'أرب', 'خمي', 'جمع', 'سبت']

export function SummaryInsights({
  analytics,
  students,
  currentStudentIds,
  scope,
  selectedDays,
  onSelectDays,
  onOpenStudent,
}: {
  analytics: ReturnType<typeof summarizeAttendance>
  students: Student[]
  currentStudentIds: ReadonlySet<string>
  scope: string
  selectedDays: number | null
  onSelectDays: (days: number | null) => void
  onOpenStudent: (studentId: string, trigger: HTMLElement) => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const weekdayTitle = useId()
  const followUpTitle = useId()
  const regulars = recentlyMissingRegulars(analytics.recentSessions, currentStudentIds)
  const names = new Map(students.map(({ studentId, name }) => [studentId, name]))
  const weekdays = new Intl.DateTimeFormat(ar ? 'ar-SY' : 'en', {
    weekday: 'long',
    timeZone: 'UTC',
  })
  const shortWeekdays = new Intl.DateTimeFormat(ar ? 'ar-SY' : 'en', {
    weekday: 'short',
    timeZone: 'UTC',
  })
  const dates = new Intl.DateTimeFormat(ar ? 'ar-SY-u-nu-arab' : 'en', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  })
  const numbers = new Intl.NumberFormat(ar ? 'ar-SY-u-nu-arab' : 'en', { maximumFractionDigits: 1 })
  const weekdayMax = analytics.weekdays.reduce((max, day) => Math.max(max, day.averagePresent), 1)

  if (!students.length) return null
  return (
    <div className="summary-analysis">
      {analytics.trend.length > 0 && (
        <SummaryTrend points={analytics.trend} ar={ar} scope={scope} />
      )}
      <div className="summary-analysis-pair">
        <SummaryDistribution
          buckets={analytics.buckets}
          ar={ar}
          scope={scope}
          selection={selectedDays}
          onSelect={onSelectDays}
        />
        {analytics.weekdays.length > 0 && (
          <section className="summary-analysis-card" aria-labelledby={weekdayTitle}>
            <h2 id={weekdayTitle}>{ar ? 'الحضور حسب أيام الأسبوع' : 'Attendance by weekday'}</h2>
            <ul className="summary-weekdays" role="list">
              {analytics.weekdays.map(({ date, averagePresent, sessions }) => {
                const day = new Date(`${date}T00:00:00Z`)
                const fullName = weekdays.format(day)
                const average = numbers.format(averagePresent)
                const averageLabel = ar ? 'متوسط الحضور' : 'Average present'
                const sessionsLabel = ar ? 'الجلسات' : 'Sessions'
                const sessionCount = numbers.format(sessions)
                return (
                  <li key={date}>
                    <Popover.Root>
                      <Popover.Trigger
                        className="summary-weekday-trigger"
                        aria-label={`${fullName} · ${averageLabel}: ${average} · ${sessionsLabel}: ${sessionCount}`}
                        openOnHover
                      >
                        <span className="font-semibold tabular-nums">{average}</span>
                        <span className="summary-weekday-plot" aria-hidden="true">
                          <span
                            style={{
                              blockSize: `${(averagePresent / weekdayMax) * 100}%`,
                              backgroundColor: chartColors.total,
                            }}
                          />
                        </span>
                        <span>
                          {ar ? shortWeekdayAr[day.getUTCDay()] : shortWeekdays.format(day)}
                        </span>
                      </Popover.Trigger>
                      <Popover.Portal>
                        <Popover.Positioner side="top" sideOffset={6} className="z-50">
                          <Popover.Popup className="summary-weekday-popup" dir={ar ? 'rtl' : 'ltr'}>
                            <Popover.Title className="font-semibold">{fullName}</Popover.Title>
                            <Popover.Description className="muted">
                              {averageLabel}: {average} · {sessionsLabel}: {sessionCount}
                            </Popover.Description>
                          </Popover.Popup>
                        </Popover.Positioner>
                      </Popover.Portal>
                    </Popover.Root>
                  </li>
                )
              })}
            </ul>
          </section>
        )}
      </div>
      {regulars.length > 0 && (
        <section className="summary-analysis-card" aria-labelledby={followUpTitle}>
          <h2 id={followUpTitle}>{ar ? 'منتظمون غابوا مؤخرًا' : 'Regulars to follow up'}</h2>
          <ul className="summary-regulars" role="list">
            {regulars.map(({ studentId, priorPresent, missedDates }) => (
              <li key={studentId}>
                <button
                  type="button"
                  className="summary-regular-name"
                  dir="auto"
                  onClick={(event) => onOpenStudent(studentId, event.currentTarget)}
                >
                  {names.get(studentId)}
                </button>
                <dl>
                  <div>
                    <dt>{ar ? 'جلسات حضرها مؤخرًا' : 'Recent sessions attended'}</dt>
                    <dd>{numbers.format(priorPresent)}</dd>
                  </div>
                  <div>
                    <dt>{ar ? 'الجلسات التي غاب عنها' : 'Missed sessions'}</dt>
                    <dd>
                      {missedDates.map((date) => (
                        <time key={date} dateTime={date}>
                          {dates.format(new Date(`${date}T00:00:00Z`))}
                        </time>
                      ))}
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

export function SummaryAbsences({
  students,
  records,
}: {
  students: Student[]
  records: AttendanceRecord[]
}) {
  const { language, t } = useLanguage()
  const [openDates, setOpenDates] = useState<string[]>([])
  const [showRemaining, setShowRemaining] = useState(false)
  const ar = language === 'ar'
  const names = new Map(students.map((student) => [student.studentId, student.name]))
  const grouped = new Map<
    string,
    { date: string; entries: AttendanceRecord[]; absent: number; excused: number; recorded: number }
  >()
  for (const record of records) {
    const { date, status } = record.value
    const day = grouped.get(date) ?? { date, entries: [], absent: 0, excused: 0, recorded: 0 }
    day.entries.push(record)
    if (status === 'absent') day.absent += 1
    if (status === 'excused') day.excused += 1
    if (!record.inferred) day.recorded += 1
    grouped.set(date, day)
  }
  const dates = rankAbsenceSessions([...grouped.values()])
  const max = Math.max(1, ...dates.map((date) => date.absent))

  function dateRow(day: (typeof dates)[number]) {
    return (
      <li key={day.date} className="border-b border-slate-300 py-3 @min-[72rem]/overview:py-1.5">
        <details
          onToggle={(event) => {
            const open = event.currentTarget.open
            setOpenDates((previous) =>
              open
                ? [...previous.filter((date) => date !== day.date), day.date]
                : previous.filter((date) => date !== day.date),
            )
          }}
        >
          <summary className="cursor-pointer min-h-11 py-2">
            <time dateTime={day.date} dir="ltr">
              {day.date}
            </time>
            {' · '}
            {ar
              ? `غائب: ${day.absent}، بعذر: ${day.excused}، مسجل: ${day.recorded}`
              : `Absent: ${day.absent}, Excused: ${day.excused}, Recorded: ${day.recorded}`}
          </summary>
          {openDates.includes(day.date) && (
            <ul className="space-y-1 pt-2">
              {day.entries.map(({ value }) => (
                <li
                  key={`${value.studentId}:${value.enrollmentId ?? ''}`}
                  className="flex flex-wrap justify-between gap-2"
                >
                  <span dir="auto">
                    {names.get(value.studentId) ?? (ar ? 'طالب غير معروف' : 'Unknown student')}
                  </span>
                  <span>{t(value.status)}</span>
                </li>
              ))}
            </ul>
          )}
        </details>
        <meter
          className="summary-insights-meter w-full @min-[72rem]/overview:block"
          min={0}
          max={max}
          value={day.absent}
          aria-label={
            ar ? `الغياب في ${day.date}: ${day.absent}` : `Absences on ${day.date}: ${day.absent}`
          }
        />
      </li>
    )
  }

  return (
    <section
      className="mb-8 @min-[72rem]/overview:mb-0"
      aria-label={ar ? 'الغياب حسب الجلسة' : 'Absences by session'}
    >
      <h3 className="font-semibold">{ar ? 'الغياب حسب الجلسة' : 'Absences by session'}</h3>
      <p className="muted">
        {ar
          ? 'الجلسات مرتبة حسب عدد حالات الغياب. افتح التاريخ لعرض الأسماء والحالات.'
          : 'Sessions are ranked by absences. Open a date to see names and attendance statuses.'}
      </p>
      {!dates.length ? (
        <p className="muted">{ar ? 'لا توجد سجلات حضور بعد.' : 'No attendance records yet.'}</p>
      ) : (
        <>
          {dates.every((date) => date.absent === 0) && (
            <p className="muted">{ar ? 'لا توجد حالات غياب.' : 'No absences.'}</p>
          )}
          <ol>{dates.slice(0, 5).map(dateRow)}</ol>
          {dates.length > 5 && (
            <details
              className="mt-3"
              onToggle={(event) => {
                const open = event.currentTarget.open
                setShowRemaining(open)
                if (!open) {
                  const remaining = new Set(dates.slice(5).map((day) => day.date))
                  setOpenDates((previous) => previous.filter((date) => !remaining.has(date)))
                }
              }}
            >
              <summary className="cursor-pointer min-h-11 py-2">
                {ar ? 'عرض بقية التواريخ' : 'Show remaining dates'}
              </summary>
              {showRemaining && <ol>{dates.slice(5).map(dateRow)}</ol>}
            </details>
          )}
        </>
      )}
    </section>
  )
}
