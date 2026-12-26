import { attendanceRate } from './attendanceRate'
import { useLanguage } from './useLanguage'

export function AttendanceTotals({
  counts,
  recorded,
}: {
  counts: Record<'present' | 'absent' | 'excused', number>
  recorded: number
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  return (
    <dl className="student-detail-fields student-detail-totals">
      {(['present', 'absent', 'excused'] as const).map((status) => (
        <div key={status}>
          <dt>{t(status)}</dt>
          <dd>{counts[status]}</dd>
        </div>
      ))}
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
  )
}
