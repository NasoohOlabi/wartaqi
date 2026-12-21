import { useMemo, useState } from 'react'
import { ArrowRightLeft, Search } from 'lucide-react'
import type { Student } from '../shared/ledger'
import { createStudentNameFilter } from './studentSearch'
import { useLanguage } from './useLanguage'

export type ChartGroupOption = { id: string; name: string; count: number }

export function MoveChartStudents({
  active,
  groups,
  studentGroups,
  students,
  onMove,
}: {
  active: string
  groups: ChartGroupOption[]
  studentGroups: ReadonlyMap<string, string>
  students: Student[]
  onMove: (studentIds: ReadonlySet<string>, destination: string) => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const activeHasStudents = groups.some(({ id, count }) => id === active && count > 0)
  const [source, setSource] = useState(activeHasStudents ? active : '')
  const [destination, setDestination] = useState(activeHasStudents ? '' : active)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const sorted = useMemo(
    () => [...students].sort((a, b) => a.name.localeCompare(b.name, language)),
    [language, students],
  )
  const findStudent = useMemo(() => createStudentNameFilter(sorted), [sorted])
  const available = sorted.filter(
    ({ studentId }) => !source || studentGroups.get(studentId) === source,
  )
  const visible = findStudent(query, available)
  const selectedIds = available
    .filter(({ studentId }) => selected.has(studentId))
    .map(({ studentId }) => studentId)
  const moving = selectedIds.filter((id) => studentGroups.get(id) !== destination)
  const allVisible = visible.length > 0 && visible.every(({ studentId }) => selected.has(studentId))
  const validDestination = groups.some(({ id }) => id === destination && id !== source)
  const number = new Intl.NumberFormat(language)

  function setChecked(ids: string[], checked: boolean) {
    setSelected((previous) => {
      const next = new Set(previous)
      for (const id of ids) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }

  if (groups.length === 1) {
    return (
      <p className="muted">
        {ar ? 'أضف مجموعة لنقل الطلاب إليها.' : 'Add a group to move students into it.'}
      </p>
    )
  }

  return (
    <div className="space-y-2">
      <label>
        {ar ? 'الطلاب من' : 'Students from'}
        <select
          value={source}
          onChange={(event) => {
            const id = event.target.value
            setSource(id)
            setSelected(new Set())
            if (destination === id) setDestination('')
          }}
        >
          <option value="">{ar ? 'كل المجموعات' : 'All groups'}</option>
          {groups
            .filter(({ count }) => count > 0)
            .map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
        </select>
      </label>
      <label>
        {ar ? 'البحث عن طالب' : 'Find a student'}
        <span className="relative block">
          <Search
            className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2"
            size={18}
            aria-hidden="true"
          />
          <input
            className="w-full ps-9"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </span>
      </label>
      <label className="min-h-11 flex-row items-center gap-2">
        <input
          type="checkbox"
          checked={allVisible}
          disabled={!visible.length}
          onChange={(event) =>
            setChecked(
              visible.map(({ studentId }) => studentId),
              event.target.checked,
            )
          }
        />
        {ar ? 'تحديد الطلاب الظاهرين' : 'Select visible students'}
      </label>
      {visible.length ? (
        <ul className="attendance-chart-students max-h-56 overflow-y-auto overscroll-contain rounded-md border">
          {visible.map(({ studentId, name }) => (
            <li className="attendance-chart-student" key={studentId}>
              <label className="min-h-11 flex-row items-center gap-2 px-2 py-1">
                <input
                  type="checkbox"
                  checked={selected.has(studentId)}
                  onChange={(event) => setChecked([studentId], event.target.checked)}
                />
                <bdi className="min-w-0 wrap-anywhere">{name}</bdi>
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{ar ? 'لا يوجد طلاب مطابقون.' : 'No matching students.'}</p>
      )}
      <p className="muted" role="status">
        {ar
          ? `الطلاب المحددون (${number.format(selectedIds.length)})`
          : `${number.format(selectedIds.length)} selected`}
      </p>
      <label>
        {ar ? 'النقل إلى مجموعة' : 'Move to group'}
        <select value={destination} onChange={(event) => setDestination(event.target.value)}>
          <option value="">{ar ? 'اختر مجموعة' : 'Choose a group'}</option>
          {groups
            .filter(({ id }) => id !== source)
            .map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
        </select>
      </label>
      <button
        className="primary inline-flex w-full items-center justify-center gap-2 px-2 text-sm disabled:cursor-not-allowed"
        type="button"
        disabled={!validDestination || !moving.length}
        onClick={() => onMove(new Set(moving), destination)}
      >
        <ArrowRightLeft className="shrink-0" size={16} aria-hidden="true" />
        <span>{ar ? 'نقل الطلاب المحددين' : 'Move selected students'}</span>
      </button>
    </div>
  )
}
