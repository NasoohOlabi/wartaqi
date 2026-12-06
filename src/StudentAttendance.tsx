import { today } from './queryState'
import { formatLevel } from './levelFormat'
import { TableControls, TableHeader } from './DataTable'
import { ActiveFilterChips } from './TableFilters'
import { useDataTable } from './useDataTable'
import { RefreshCw } from 'lucide-react'
import { useLanguage } from './useLanguage'
import type { Profile } from './ProfileMenu'
import { WorkspaceNavigation } from './WorkspaceNavigation'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { studentAttendanceReplica } from './roleReplica'
import type { CachedAccess } from './offlineAccess'
import { useRoleReplica } from './useRoleReplica'

function attendanceRate(present: number, recorded: number) {
  return `${((present / recorded) * 100).toFixed(1)}%`
}

export function StudentAttendance({
  userId,
  accountId,
  signOut,
  cached,
  profile,
}: {
  userId: string
  accountId: string
  cached?: CachedAccess
  signOut: () => void
  profile: Profile
}) {
  const { language, t, errorMessage } = useLanguage()
  const ar = language === 'ar'
  const { data, error, loading, refresh } = useRoleReplica(
    studentAttendanceReplica,
    userId,
    accountId,
  )
  const attendance = data?.attendance ?? []
  const recorded = attendance.length
  const counts = { present: 0, absent: 0, excused: 0 }
  const courses = new Map<string, { name: string; present: number; recorded: number }>()
  const previousRecord = ar ? 'سجل سابق' : 'Previous record'
  for (const item of attendance) {
    counts[item.status]++
    const key =
      item.course == null
        ? 'legacy'
        : item.enrollmentId
          ? `enrollment:${item.enrollmentId}`
          : `course:${item.course}`
    const name = item.course ?? previousRecord
    const course = courses.get(key) ?? { name, present: 0, recorded: 0 }
    course.recorded++
    if (item.status === 'present') course.present++
    courses.set(key, course)
  }
  const attendanceTable = useDataTable(
    'portal-attendance',
    [...attendance].sort((a, b) => b.date.localeCompare(a.date)),
    [
      {
        id: 'course',
        label: ar ? 'الدورة' : 'Course',
        value: (item) => item.course ?? previousRecord,
      },
      { id: 'date', filterMode: 'literal', label: t('Date'), value: (item) => item.date },
      {
        id: 'status',
        choices: [t('present'), t('absent'), t('excused')],
        label: ar ? 'الحالة' : 'Status',
        value: (item) => t(item.status),
      },
    ],
  )
  return (
    <div className="workspace">
      <WorkspaceNavigation
        administrator={false}
        student
        offline={!!cached}
        profile={profile}
        leave={signOut}
      />
      <main id="main-content" className="workspace-main" tabIndex={-1}>
        <WorkspacePageHeader
          title={ar ? 'حضوري' : 'My attendance'}
          actions={
            <div className="table-toolbar-actions">
              <button
                className="icon-button"
                aria-label={t('Refresh')}
                title={t('Refresh')}
                onClick={() => {
                  cached?.reconnect()
                  void refresh()
                }}
              >
                <RefreshCw size={20} strokeWidth={1.6} aria-hidden="true" focusable="false" />
              </button>
              {recorded > 0 && <TableControls model={attendanceTable} />}
            </div>
          }
        >
          {recorded > 0 && <ActiveFilterChips model={attendanceTable} ar={ar} />}
        </WorkspacePageHeader>
        {data && (
          <dl className="grid grid-cols-2 gap-2 break-words">
            <div>
              <dt>{ar ? 'الطالب' : 'Student'}</dt>
              <dd dir="auto">{data.student.name}</dd>
            </div>
            <div>
              <dt>{ar ? 'مستوى السجل' : 'Roster level'}</dt>
              <dd dir="auto">{formatLevel(data.student.group) || '—'}</dd>
            </div>
          </dl>
        )}
        {cached?.offline && <p role="status">{ar ? 'غير متصل' : 'Offline'}</p>}
        {loading && !data && !cached?.offline && (
          <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
        )}
        {cached?.offline && !data && (
          <p>{ar ? 'أعد الاتصال لعرض سجل الحضور.' : 'Connect to load your attendance.'}</p>
        )}
        {error && <p role="alert">{errorMessage(error)}</p>}
        {data && (
          <section className="panel student-details">
            {recorded > 0 && (
              <dl className="student-detail-fields student-detail-totals">
                <div>
                  <dt>{t('present')}</dt>
                  <dd>{counts.present}</dd>
                </div>
                <div>
                  <dt>{t('absent')}</dt>
                  <dd>{counts.absent}</dd>
                </div>
                <div>
                  <dt>{t('excused')}</dt>
                  <dd>{counts.excused}</dd>
                </div>
                <div>
                  <dt>{ar ? 'الجلسات المسجلة' : 'Recorded sessions'}</dt>
                  <dd>{recorded}</dd>
                </div>
                <div>
                  <dt>{ar ? 'نسبة الحضور' : 'Attendance rate'}</dt>
                  <dd>
                    <bdi>{attendanceRate(counts.present, recorded)}</bdi>
                  </dd>
                </div>
              </dl>
            )}
            {courses.size > 1 && (
              <details className="mt-2">
                <summary className="min-h-11 cursor-pointer py-3">
                  {ar ? 'الحضور حسب الدورة' : 'Attendance by course'}
                </summary>
                <ul className="space-y-2 pb-3">
                  {[...courses].map(([key, course]) => (
                    <li key={key} className="flex flex-wrap gap-x-2">
                      <bdi className="[overflow-wrap:anywhere]">{course.name}</bdi>
                      <bdi>
                        {course.present}/{course.recorded} (
                        {attendanceRate(course.present, course.recorded)})
                      </bdi>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {!attendance.some((item) => item.date === today()) && (
              <p>
                {ar
                  ? '\u0644\u0627 \u064a\u0648\u062c\u062f \u0633\u062c\u0644 \u062d\u0636\u0648\u0631 \u0644\u0644\u064a\u0648\u0645.'
                  : 'No attendance recorded today.'}
              </p>
            )}
            {attendanceTable.rows.length > 0 ? (
              <table className="mobile-record-table role-table">
                <TableHeader model={attendanceTable} />
                <tbody>
                  {attendanceTable.rows.map((item) => (
                    <tr key={`${item.enrollmentId ?? 'legacy'}:${item.date}`}>
                      <td data-label={ar ? 'الدورة' : 'Course'}>{item.course ?? previousRecord}</td>
                      <td data-label={t('Date')}>
                        <bdi>{item.date}</bdi>
                      </td>
                      <td data-label={ar ? 'الحالة' : 'Status'}>{t(item.status)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : recorded > 0 ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <p role="status">
                  {ar
                    ? 'لا توجد سجلات حضور تطابق عوامل التصفية الحالية.'
                    : 'No attendance records match the current filters.'}
                </p>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => attendanceTable.table.resetColumnFilters()}
                >
                  {ar ? 'مسح التصفية' : 'Clear filters'}
                </button>
              </div>
            ) : (
              <p>{ar ? 'لا توجد سجلات حضور بعد.' : 'No attendance records yet.'}</p>
            )}
          </section>
        )}
      </main>
    </div>
  )
}
