import { Popover } from '@base-ui/react/popover'
import { Toggle } from '@base-ui/react/toggle'
import { Check, Pencil, TriangleAlert } from 'lucide-react'
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import type { Status } from '../shared/ledger'
import { teacherColors } from './teacherColors'
import { useLanguage } from './useLanguage'

export const attendanceExitDuration = 260

type RosterEntry = {
  level: string
  teacherName: string
  teacherId: string | null
}

type StudentRow = RosterEntry & {
  id: string
  name: string
  saved: Status | null
  draft: Status | null
}

function teacherKey({ teacherId, teacherName }: RosterEntry) {
  return teacherId ?? `name:${teacherName}`
}

function AttendanceRow({
  id,
  exiting,
  style,
  children,
}: {
  id: string
  exiting: boolean
  style?: CSSProperties
  children: ReactNode
}) {
  const element = useRef<HTMLTableRowElement>(null)
  useLayoutEffect(() => {
    const row = element.current
    if (!exiting || !row) return
    if (row.contains(document.activeElement)) {
      const students = Array.from(
        row.closest('table')?.querySelectorAll<HTMLTableRowElement>('tr[data-student-id]') ?? [],
      )
      const index = students.indexOf(row)
      const neighbors = [...students.slice(index + 1), ...students.slice(0, index).reverse()]
      const neighbor = neighbors.find((student) => !student.hasAttribute('data-attendance-exiting'))
      const nextFocus =
        neighbor?.querySelector<HTMLButtonElement>('.attendance-present:enabled') ??
        row.closest('section')?.querySelector<HTMLButtonElement>('.attendance-filter-trigger')
      nextFocus?.focus({ preventScroll: true })
    }
    row.inert = true
    return () => {
      row.inert = false
    }
  }, [exiting])
  return (
    <tr
      ref={element}
      style={style}
      data-student-id={id}
      data-attendance-exiting={exiting ? 'true' : undefined}
    >
      {children}
    </tr>
  )
}

export function AttendanceRows({
  rows,
  roster,
  searching,
  canCorrect,
  disabled,
  onOpenStudent,
  onMark,
  onCorrect,
  exitingRows,
}: {
  rows: StudentRow[]
  roster: RosterEntry[]
  searching: boolean
  canCorrect: boolean
  disabled?: boolean
  onOpenStudent: (id: string, element: HTMLElement) => void
  onMark: (id: string, status: 'present' | null) => void
  onCorrect: (id: string) => void
  exitingRows?: ReadonlySet<string>
}) {
  const { t, language } = useLanguage()
  const ar = language === 'ar'
  const teacherLabel = ar ? 'المعلّم' : 'Teacher'
  const levelLabel = ar ? 'المستوى' : 'Level'
  const attendanceLabel = ar ? 'الحضور' : 'Attendance'
  const unassignedLabel = ar ? 'بلا معلّم' : 'Unassigned'
  const correctionLabel = ar ? 'تصحيح العلامة' : 'Correct this mark'
  const teacherName = (entry: RosterEntry) =>
    entry.teacherName || (entry.teacherId ? teacherLabel : unassignedLabel)

  const colors = teacherColors([
    ...new Set(roster.flatMap(({ teacherId }) => (teacherId ? [teacherId] : []))),
  ])
  function colorStyle(teacherId: string | null) {
    const color = teacherId ? colors.get(teacherId) : undefined
    return (
      color &&
      ({
        '--attendance-teacher-ink': color.ink,
        '--attendance-teacher-tint': color.tint,
      } as CSSProperties)
    )
  }

  const levels = new Map<string, Map<string, number>>()
  const groups = new Map<string, StudentRow[]>()
  if (!searching) {
    for (const entry of roster) {
      const key = teacherKey(entry)
      const counts = levels.get(key) ?? new Map<string, number>()
      counts.set(entry.level, (counts.get(entry.level) ?? 0) + 1)
      levels.set(key, counts)
    }
    for (const row of rows) {
      const key = teacherKey(row)
      const students = groups.get(key)
      if (students) students.push(row)
      else groups.set(key, [row])
    }
  }

  function renderRow(row: StudentRow, outlier = false) {
    const status = row.draft ?? row.saved
    const teacher = teacherName(row)
    const shortTeacher = row.teacherName.trim().split(/\s+/, 1)[0] || teacher
    return (
      <AttendanceRow
        key={row.id}
        id={row.id}
        exiting={exitingRows?.has(row.id) ?? false}
        style={searching ? colorStyle(row.teacherId) : undefined}
      >
        <td>
          <div className="attendance-cell">
            <div className="attendance-identity">
              <button
                type="button"
                className="student-name-link"
                title={searching ? row.name : undefined}
                onClick={(event) => onOpenStudent(row.id, event.currentTarget)}
              >
                <span>
                  <bdi>{row.name}</bdi>
                </span>
              </button>
              {(status === 'excused' || status === 'absent') && (
                <span className={`attendance-${status}-cue`}>{t(status)}</span>
              )}
              {outlier && (
                <span
                  className="attendance-level-outlier"
                  title={ar ? 'مستوى مختلف داخل المجموعة' : 'Different level in this group'}
                >
                  <TriangleAlert size={14} aria-hidden="true" />
                  <span className="sr-only">
                    {ar ? 'مستوى مختلف داخل المجموعة' : 'Different level in this group'}
                    {': '}
                  </span>
                  <bdi>{row.level || '—'}</bdi>
                </span>
              )}
              {searching && (
                <Popover.Root>
                  <Popover.Trigger
                    className="attendance-search-teacher"
                    aria-label={`${teacherLabel}: ${teacher}, ${levelLabel}: ${row.level || '—'}`}
                    openOnHover
                  >
                    <bdi aria-hidden="true">{shortTeacher}</bdi>
                    {row.level && (
                      <span className="attendance-search-level" aria-hidden="true">
                        {' · '}
                        <bdi>{row.level}</bdi>
                      </span>
                    )}
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Positioner
                      className="attendance-teacher-positioner"
                      sideOffset={4}
                      collisionPadding={8}
                    >
                      <Popover.Popup className="attendance-teacher-popup">
                        <bdi>{teacher}</bdi>
                        {row.level && (
                          <>
                            {' '}
                            · <bdi>{row.level}</bdi>
                          </>
                        )}
                      </Popover.Popup>
                    </Popover.Positioner>
                  </Popover.Portal>
                </Popover.Root>
              )}
            </div>
          </div>
        </td>
        <td>
          <div className="attendance-cell">
            <div className="attendance-row-controls">
              {canCorrect && row.saved && (
                <button
                  type="button"
                  className="attendance-correct-button"
                  aria-label={`${correctionLabel}: ${row.name}`}
                  title={correctionLabel}
                  aria-haspopup="dialog"
                  disabled={disabled}
                  onClick={() => onCorrect(row.id)}
                >
                  <Pencil size={16} aria-hidden="true" />
                </button>
              )}
              <div role="group" aria-label={`${t('Attendance for')} ${row.name}`}>
                <Toggle
                  className="attendance-present"
                  aria-label={t('present')}
                  title={t('present')}
                  pressed={status === 'present'}
                  disabled={disabled}
                  onPressedChange={(pressed) => onMark(row.id, pressed ? 'present' : null)}
                >
                  {status === 'present' && <Check size={22} strokeWidth={2.5} aria-hidden="true" />}
                </Toggle>
              </div>
            </div>
          </div>
        </td>
      </AttendanceRow>
    )
  }

  return (
    <div
      className="attendance-roster"
      role="region"
      aria-label={ar ? 'قائمة الحضور' : 'Attendance list'}
      tabIndex={0}
    >
      <table className={`attendance-table${searching ? ' attendance-table-search' : ''}`}>
        <colgroup>
          <col />
          <col className={canCorrect ? 'attendance-marks-correctable' : 'attendance-marks'} />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">{t('Student')}</span>
            </th>
            <th scope="col">
              <span className="sr-only">{attendanceLabel}</span>
            </th>
          </tr>
        </thead>
        {searching ? (
          <tbody>{rows.map((row) => renderRow(row))}</tbody>
        ) : (
          [...groups].map(([key, students]) => {
            const teacher = students[0]
            const ranked = [...(levels.get(key) ?? [])].sort((a, b) => b[1] - a[1])
            const [leading, runnerUp] = ranked
            const usualLevel = leading && leading[1] !== runnerUp?.[1] ? leading[0] : undefined
            return (
              <tbody key={key} style={colorStyle(teacher.teacherId)}>
                <tr className="attendance-teacher-heading">
                  <th scope="rowgroup" colSpan={2}>
                    <div className="attendance-teacher-heading-content">
                      <bdi>{teacherName(teacher)}</bdi>
                      {usualLevel && (
                        <span className="attendance-group-level">
                          <span className="sr-only">{levelLabel}: </span>
                          <bdi>{usualLevel}</bdi>
                        </span>
                      )}
                    </div>
                  </th>
                </tr>
                {students.map((row) =>
                  renderRow(row, ranked.length > 1 && row.level !== usualLevel),
                )}
              </tbody>
            )
          })
        )}
      </table>
    </div>
  )
}
