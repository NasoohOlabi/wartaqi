import { CalendarDays, ChevronLeft, ChevronRight, UserRoundPlus } from 'lucide-react'
import type { ReactNode } from 'react'
import { useState } from 'react'
import type { Attendance } from '../shared/ledger'
import type { NeonRosterStudent } from '../shared/neon'
import { useLanguage } from './useLanguage'
import { openChildView, setQuery, today, whatsAppInbox } from './queryState'
import { WhatsAppIcon } from './PhoneNumber'
import { shiftIsoDate } from './dateStep'
import { studentDisplayNames } from './studentDisplayName'
import {
  TeacherDashboardSearch,
  TeacherStudentActions,
  type TeacherDashboardContext,
} from './TeacherDashboardActions'
import './dashboard.css'

const followupGroupLimit = 5

export function SessionDateStepper({
  date,
  className = '',
  includePicker = false,
}: {
  date: string
  className?: string
  includePicker?: boolean
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const previous = ar ? 'اليوم السابق' : 'Previous day'
  const next = ar ? 'اليوم التالي' : 'Next day'
  const todayLabel = ar ? 'العودة لليوم' : 'Today'
  const currentDay = today()
  const previousDay = shiftIsoDate(date, -1)
  const nextDay = shiftIsoDate(date, 1)
  return (
    <div
      className={`${includePicker ? 'session-date-control' : 'session-date-stepper'} ${className}`}
      role="group"
      aria-label={ar ? 'التنقل بين الأيام' : 'Date navigation'}
    >
      <button
        type="button"
        className="secondary size-11 shrink-0 p-0"
        aria-label={previous}
        title={previous}
        disabled={previousDay === date}
        onClick={() => setQuery({ date: previousDay })}
      >
        <ChevronLeft className="icon-directional mx-auto" size={18} aria-hidden="true" />
      </button>
      {includePicker ? (
        <div className="session-date-field">
          <input
            aria-label={t('Session date')}
            type="date"
            required
            value={date}
            onChange={(event) => {
              if (event.target.value) setQuery({ date: event.target.value })
            }}
          />
          <CalendarDays size={16} aria-hidden="true" />
        </div>
      ) : (
        <button
          type="button"
          className="secondary min-w-11 px-2 text-sm"
          aria-label={todayLabel}
          title={todayLabel}
          disabled={date === currentDay}
          onClick={() => setQuery({ date: currentDay })}
        >
          {todayLabel}
        </button>
      )}
      <button
        type="button"
        className="secondary size-11 shrink-0 p-0"
        aria-label={next}
        title={next}
        disabled={nextDay === date}
        onClick={() => setQuery({ date: nextDay })}
      >
        <ChevronRight className="icon-directional mx-auto" size={18} aria-hidden="true" />
      </button>
    </div>
  )
}

function SessionTodayButton({ date }: { date: string }) {
  const { language } = useLanguage()
  const label = language === 'ar' ? 'اليوم' : 'Today'
  const currentDay = today()
  const isToday = date === currentDay
  return (
    <button
      type="button"
      className="session-today"
      aria-disabled={isToday}
      onClick={() => {
        if (!isToday) setQuery({ date: currentDay })
      }}
    >
      {label}
    </button>
  )
}

export function NotebookDashboard({
  projected,
  marked,
  date,
  canAdd,
  canRecord,
  whatsAppCourse,
  onAttendance,
  onAdd,
  onStudent,
  teacher,
  active = true,
  children,
}: {
  projected: { students: NeonRosterStudent[]; attendance: { value: Attendance }[] }
  marked: number
  date: string
  canAdd: boolean
  canRecord: boolean
  whatsAppCourse?: string
  onAttendance: (unmarked?: boolean) => void
  onAdd: () => void
  onStudent: (studentId: string, trigger: HTMLElement) => void
  teacher?: TeacherDashboardContext
  active?: boolean
  children?: ReactNode
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const addStudentLabel = t('Add student')
  const reviewAbsences = ar ? 'مراجعة الغياب عبر واتساب' : 'Review absences in WhatsApp'
  const studentLabel = studentDisplayNames(projected.students)
  const [showAll, setShowAll] = useState(false)
  const [selected, setSelected] = useState<{
    studentId: string
    trigger: HTMLElement
    date: string
  } | null>(null)
  const { students } = projected
  const selection = active && selected?.date === date ? selected : null
  const selectedStudent = students.find((student) => student.studentId === selection?.studentId)
  if (selected && (!teacher || !selectedStudent)) setSelected(null)
  function chooseStudent(studentId: string, trigger: HTMLElement) {
    if (teacher) setSelected({ studentId, trigger, date })
    else onStudent(studentId, trigger)
  }
  const ids = new Set(students.map((student) => student.studentId))
  const records = projected.attendance.filter(
    ({ value }) => ids.has(value.studentId) && value.date <= date,
  )
  const dates = [
    ...new Set(
      projected.attendance.filter(({ value }) => value.date <= date).map(({ value }) => value.date),
    ),
  ]
    .sort()
    .slice(-6)
  const marksByStudent = new Map<string, Map<string, Attendance['status']>>()
  for (const { value } of records) {
    const marks = marksByStudent.get(value.studentId) ?? new Map<string, Attendance['status']>()
    marks.set(value.date, value.status)
    marksByStudent.set(value.studentId, marks)
  }
  const rows = students
    .map((student) => {
      const marks = marksByStudent.get(student.studentId)
      return { student, missedDates: dates.filter((day) => marks?.get(day) === 'absent') }
    })
    .filter(({ missedDates }) => missedDates.length > 0)
    .sort(
      (a, b) =>
        b.missedDates.length - a.missedDates.length ||
        a.student.name.localeCompare(b.student.name, language),
    )
  const groupsByDates = new Map<string, { missedDates: string[]; students: NeonRosterStudent[] }>()
  for (const { student, missedDates } of rows) {
    const key = missedDates.join(',')
    const group = groupsByDates.get(key)
    if (group) group.students.push(student)
    else groupsByDates.set(key, { missedDates, students: [student] })
  }
  const groups = [...groupsByDates]
  const counts = { present: 0, absent: 0, excused: 0 }
  for (const { value } of records) if (value.date === date) counts[value.status]++
  const unmarked = students.length - marked
  const numberFormatter = new Intl.NumberFormat(language)
  const dateFormatter = new Intl.DateTimeFormat(ar ? 'ar' : 'en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'numeric',
    timeZone: 'UTC',
  })
  const number = (value: number) => numberFormatter.format(value)
  const formatDate = (value: string) => dateFormatter.format(new Date(`${value}T00:00:00Z`))
  const dateLabels = new Map(dates.map((day) => [day, formatDate(day)]))
  return (
    <section className="dashboard" aria-label={ar ? 'الرئيسية' : 'Dashboard'}>
      <section className="dashboard-actions">
        <div className="dashboard-session">
          <SessionDateStepper date={date} includePicker />
          <div className="dashboard-session-meta">
            <div className="dashboard-status" role="status">
              {!canRecord && (
                <p>{ar ? 'الحضور متاح للعرض فقط هنا.' : 'Attendance is view-only here.'}</p>
              )}
              {students.length === 0 && canRecord && (
                <p>
                  {ar ? 'لا يوجد طلاب حاليون في هذا العرض.' : 'No current students in this view.'}
                </p>
              )}
              {students.length > 0 && (
                <>
                  {dates.includes(date) && (
                    <p>
                      {ar
                        ? `${number(counts.present)} حاضر، ${number(counts.absent)} غائب`
                        : `${number(counts.present)} present, ${number(counts.absent)} absent`}
                      {counts.excused > 0 &&
                        (ar
                          ? `، ${number(counts.excused)} بعذر`
                          : `, ${number(counts.excused)} excused`)}
                    </p>
                  )}
                  {canRecord && (
                    <p>
                      <span className="inline-block">
                        {ar ? `${number(marked)} مسجل،` : `${number(marked)} marked,`}
                      </span>{' '}
                      <span className="inline-block">
                        {ar ? `${number(unmarked)} غير مسجل` : `${number(unmarked)} unmarked`}
                      </span>
                    </p>
                  )}
                </>
              )}
            </div>
            <SessionTodayButton date={date} />
          </div>
        </div>
        <div className="dashboard-buttons max-lg:w-full">
          <button
            className="primary dashboard-primary min-w-0 flex-1 leading-tight"
            onClick={() => onAttendance(canRecord && marked > 0 && unmarked > 0)}
          >
            {canRecord && marked > 0 && unmarked > 0
              ? ar
                ? `\u0645\u062a\u0627\u0628\u0639\u0629 \u0627\u0644\u062d\u0636\u0648\u0631 (${unmarked})`
                : `Continue attendance · ${unmarked} unmarked`
              : ar
                ? '\u062a\u0633\u062c\u064a\u0644 \u0627\u0644\u062d\u0636\u0648\u0631'
                : 'Take attendance'}
          </button>
          {whatsAppCourse && dates.length > 0 && (
            <button
              type="button"
              className="secondary dashboard-whatsapp-action"
              aria-label={reviewAbsences}
              title={reviewAbsences}
              onClick={() =>
                openChildView({
                  ...whatsAppInbox,
                  waPage: 'absences',
                  waDate: date,
                  waCourse: whatsAppCourse,
                })
              }
            >
              <WhatsAppIcon />
            </button>
          )}
          {canAdd && (
            <button
              className="secondary inline-flex size-11 shrink-0 items-center justify-center p-0"
              aria-label={addStudentLabel}
              title={addStudentLabel}
              onClick={onAdd}
            >
              <UserRoundPlus size={22} aria-hidden="true" />
            </button>
          )}
        </div>
      </section>
      {teacher && (
        <TeacherDashboardSearch
          students={students}
          scope={teacher.searchScope}
          studentLabel={studentLabel}
          onStudent={chooseStudent}
        />
      )}
      <section className="panel dashboard-insight">
        <h2>{ar ? 'طلاب للمتابعة' : 'Students to follow up'}</h2>
        <p className="muted">
          {ar
            ? 'تواريخ الغياب المشتركة في آخر ست جلسات مسجلة حتى التاريخ المحدد.'
            : 'Shared missed dates across the last six recorded sessions through the selected date.'}
        </p>
        {!dates.length ? (
          <p className="muted">{ar ? 'لا توجد بيانات حضور بعد.' : 'No attendance data yet.'}</p>
        ) : !groups.length ? (
          <p className="muted">
            {ar
              ? 'لا توجد حالات غياب تحتاج للمتابعة في هذه الفترة.'
              : 'No absences to follow up in this window.'}
          </p>
        ) : (
          <>
            <ol className="dashboard-followups" role="list">
              {(showAll ? groups : groups.slice(0, followupGroupLimit)).map(
                ([key, { missedDates, students }]) => (
                  <li key={key}>
                    <div className="dashboard-followup-heading">
                      <strong>
                        {ar
                          ? `${number(missedDates.length)} غياب`
                          : `${number(missedDates.length)} ${missedDates.length === 1 ? 'absence' : 'absences'}`}
                      </strong>
                      <ul
                        className="dashboard-strip"
                        role="list"
                        aria-label={ar ? 'تواريخ الغياب' : 'Missed dates'}
                      >
                        {missedDates.map((day) => (
                          <li key={day} className="dashboard-mark">
                            <time dateTime={day}>{dateLabels.get(day)}</time>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <ul className="dashboard-followup-students" role="list">
                      {students.map((student) => (
                        <li key={student.studentId}>
                          <button
                            className="dashboard-student"
                            aria-haspopup={teacher ? 'dialog' : undefined}
                            onClick={(event) =>
                              chooseStudent(student.studentId, event.currentTarget)
                            }
                            dir="auto"
                          >
                            {studentLabel(student)}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </li>
                ),
              )}
            </ol>
            {groups.length > followupGroupLimit && (
              <button
                className="secondary dashboard-show-all"
                aria-expanded={showAll}
                onClick={() => setShowAll(!showAll)}
              >
                {showAll
                  ? ar
                    ? 'عرض أقل'
                    : 'Show less'
                  : ar
                    ? `عرض كل مجموعات الغياب (${number(groups.length)})`
                    : `Show all groups (${number(groups.length)})`}
              </button>
            )}
          </>
        )}
      </section>
      {teacher && selectedStudent && selection && (
        <TeacherStudentActions
          studentId={selectedStudent.studentId}
          studentName={studentLabel(selectedStudent)}
          date={date}
          context={teacher}
          onClose={() => {
            setSelected(null)
            selection.trigger.focus({ preventScroll: true })
          }}
          onProfile={() => onStudent(selectedStudent.studentId, selection.trigger)}
        />
      )}
      {children}
    </section>
  )
}
