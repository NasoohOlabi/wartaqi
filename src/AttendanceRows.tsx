import { DirectionProvider } from '@base-ui/react/direction-provider'
import { Popover } from '@base-ui/react/popover'
import { Toggle } from '@base-ui/react/toggle'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { Check, X, Pencil } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import type { Status } from '../shared/ledger'
import { useLanguage } from './useLanguage'

export const attendanceExitDuration = 260

function AttendanceRow({
  id,
  exiting,
  children,
}: {
  id: string
  exiting: boolean
  children: ReactNode
}) {
  const element = useRef<HTMLTableRowElement>(null)
  useLayoutEffect(() => {
    const row = element.current
    if (!exiting || !row) return
    const focused = document.activeElement
    if (row.contains(focused)) {
      const neighbor = [row.nextElementSibling, row.previousElementSibling].find(
        (sibling) => sibling && !sibling.hasAttribute('data-attendance-exiting'),
      )
      const nextFocus =
        neighbor?.querySelector<HTMLButtonElement>('.attendance-segment[tabindex="0"]') ??
        row.closest('section')?.querySelector<HTMLButtonElement>('.attendance-filter-trigger')
      nextFocus?.focus({ preventScroll: true })
    }
    row.inert = true
    let slide: Animation | undefined
    if (matchMedia('(max-width: 64rem) and (prefers-reduced-motion: no-preference)').matches) {
      // Compact records use a grid with intrinsic row heights. Measure the card so long names
      // and translated labels keep their normal sizing until the exit starts.
      slide = row.animate(
        [
          { maxHeight: `${row.getBoundingClientRect().height}px`, overflow: 'clip' },
          { maxHeight: '0px', overflow: 'clip', paddingBlock: 0, borderWidth: 0 },
        ],
        { duration: attendanceExitDuration, easing: 'ease', fill: 'forwards' },
      )
    }
    return () => {
      slide?.cancel()
      row.inert = false
    }
  }, [exiting])
  return (
    <tr ref={element} data-student-id={id} data-attendance-exiting={exiting ? 'true' : undefined}>
      {children}
    </tr>
  )
}

export function AttendanceRows({
  rows,
  teacherIds,
  header,
  canCorrect,
  disabled,
  onOpenStudent,
  onMark,
  onCorrect,
  exitingRows,
}: {
  rows: {
    id: string
    name: string
    level: string
    teacherName: string
    teacherId: string | null
    saved: Status | null
    draft: Status | null
  }[]
  teacherIds: string[]
  header?: ReactNode
  canCorrect: boolean
  disabled?: boolean
  onOpenStudent: (id: string, element: HTMLElement) => void
  onMark: (id: string, value: string[]) => void
  onCorrect: (id: string) => void
  exitingRows?: ReadonlySet<string>
}) {
  const { t, language } = useLanguage()
  const ar = language === 'ar'
  const teacherLabel = ar ? 'المعلّم' : 'Teacher'
  const levelLabel = ar ? 'المستوى' : 'Level'
  const unassignedLabel = ar ? 'بلا معلّم' : 'Unassigned'
  const symbols = ['\u25cf', '\u25c6', '\u25a0', '\u25b2', '\u2726', '\u2b1f']
  const badge = (teacherId: string | null, level: string) => {
    const index = teacherIds.findIndex((id) => id === teacherId)
    return (
      <span
        className={`attendance-teacher-badge attendance-teacher-${index < 0 ? 'none' : index % symbols.length}`}
      >
        <span aria-hidden="true">
          {index < 0 ? '\u25cb' : (symbols[index] ?? String(index + 1))}
        </span>
        <bdi>{level || '—'}</bdi>
      </span>
    )
  }
  return (
    <DirectionProvider direction={language === 'ar' ? 'rtl' : 'ltr'}>
      <div
        className="role-table-scroll"
        role="region"
        aria-label={language === 'ar' ? 'قائمة الحضور' : 'Attendance list'}
        tabIndex={0}
      >
        <table className="mobile-record-table role-table roster-table attendance-table">
          <colgroup>
            <col />
            <col className="roster-level-column" />
            <col />
            <col
              className={
                canCorrect ? 'roster-attendance-correction-column' : 'roster-attendance-column'
              }
            />
          </colgroup>
          {header}
          <tbody>
            {rows.map((row) => {
              const teacherName =
                row.teacherName || (row.teacherId ? teacherLabel : unassignedLabel)
              const status = row.draft ?? row.saved
              return (
                <AttendanceRow key={row.id} id={row.id} exiting={exitingRows?.has(row.id) ?? false}>
                  <td className="record-title" data-label={t('Student')}>
                    <div className="attendance-cell">
                      <div>
                        <button
                          type="button"
                          className="student-name-link"
                          onClick={(event) => onOpenStudent(row.id, event.currentTarget)}
                        >
                          <bdi>{row.name}</bdi>
                        </button>
                        {status === 'excused' && (
                          <span className="attendance-excused-cue">{t('excused')}</span>
                        )}
                      </div>
                      <span className="attendance-mobile-badge">
                        <Popover.Root>
                          <Popover.Trigger
                            className="attendance-badge-trigger"
                            openOnHover
                            aria-label={`${levelLabel}: ${row.level || '—'}, ${teacherLabel}: ${teacherName}`}
                          >
                            {badge(row.teacherId, row.level)}
                            {row.teacherName && (
                              <bdi className="attendance-teacher-inline" aria-hidden="true">
                                {row.teacherName}
                              </bdi>
                            )}
                          </Popover.Trigger>
                          <Popover.Portal>
                            <Popover.Positioner
                              className="attendance-teacher-positioner"
                              sideOffset={4}
                              collisionPadding={8}
                            >
                              <Popover.Popup
                                className="attendance-teacher-popup"
                                aria-label={teacherName}
                              >
                                <bdi>{teacherName}</bdi>
                              </Popover.Popup>
                            </Popover.Positioner>
                          </Popover.Portal>
                        </Popover.Root>
                      </span>
                    </div>
                  </td>
                  <td data-label={levelLabel}>
                    <div className="attendance-cell">
                      <div>
                        <bdi>{row.level || '—'}</bdi>
                      </div>
                    </div>
                  </td>
                  <td data-label={teacherLabel}>
                    <div className="attendance-cell">
                      <div>
                        <bdi>{row.teacherName || '—'}</bdi>
                      </div>
                    </div>
                  </td>
                  <td data-label={language === 'ar' ? 'الحضور' : 'Attendance'}>
                    <div className="attendance-cell">
                      <div>
                        <div className="attendance-row-controls">
                          {canCorrect && row.saved && (
                            <button
                              type="button"
                              className="attendance-correct-button"
                              aria-label={`${language === 'ar' ? 'تصحيح العلامة' : 'Correct this mark'}: ${row.name}`}
                              title={language === 'ar' ? 'تصحيح العلامة' : 'Correct this mark'}
                              aria-haspopup="dialog"
                              disabled={disabled}
                              onClick={() => onCorrect(row.id)}
                            >
                              <Pencil size={16} aria-hidden="true" />
                            </button>
                          )}
                          <ToggleGroup
                            className="attendance-segments"
                            aria-label={`${t('Attendance for')} ${row.name}`}
                            value={status === 'present' || status === 'absent' ? [status] : []}
                            disabled={disabled}
                            onValueChange={(value) => onMark(row.id, value)}
                          >
                            {(['present', 'absent'] as const).map((status) => {
                              const Icon = status === 'present' ? Check : X
                              return (
                                <Toggle
                                  key={status}
                                  value={status}
                                  className={`attendance-segment attendance-segment-${status}`}
                                  aria-label={t(status)}
                                  title={t(status)}
                                >
                                  <Icon size={18} aria-hidden="true" />
                                </Toggle>
                              )
                            })}
                          </ToggleGroup>
                        </div>
                      </div>
                    </div>
                  </td>
                </AttendanceRow>
              )
            })}
          </tbody>
        </table>
      </div>
    </DirectionProvider>
  )
}
