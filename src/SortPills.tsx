import { DragDropProvider } from '@dnd-kit/react'
import {
  Accessibility,
  type DragStartEvent,
  type DragOverEvent,
  type DragEndEvent,
} from '@dnd-kit/dom'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { move } from '@dnd-kit/helpers'
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Ellipsis,
  FilterX,
  GripVertical,
  HelpCircle,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import type { SortingState } from '@tanstack/react-table'

type Column = { id: string; label: string }
type SortView = 'list' | 'options' | 'help'
type SortFeedback = 'saved' | 'cleared' | 'error' | 'resetAndClear' | 'clearAll'

function Pill({
  item,
  index,
  label,
  ar,
  change,
  remove,
}: {
  item: SortingState[number]
  index: number
  label: string
  ar: boolean
  change: () => void
  remove: () => void
}) {
  const { ref, handleRef, isDragging } = useSortable({ id: item.id, index })
  const direction = item.desc ? (ar ? 'تنازلي' : 'Descending') : ar ? 'تصاعدي' : 'Ascending'
  return (
    <div ref={ref} className={`sort-pill${isDragging ? ' is-dragging' : ''}`}>
      <button
        ref={handleRef}
        type="button"
        className="sort-grip"
        aria-label={`${ar ? 'ترتيب' : 'Reorder'} ${label}`}
        title={ar ? 'اسحب لتغيير الأولوية' : 'Drag to change priority'}
      >
        <GripVertical size={16} aria-hidden="true" />
      </button>
      <span className="sort-pill-number">{index + 1}</span>
      <span className="sort-pill-label">{label}</span>
      <button
        type="button"
        className="sort-direction"
        aria-label={`${ar ? 'اتجاه الفرز' : 'Sort direction'} ${index + 1}: ${direction}`}
        title={direction}
        onClick={change}
      >
        {item.desc ? (
          <ArrowDown size={16} aria-hidden="true" />
        ) : (
          <ArrowUp size={16} aria-hidden="true" />
        )}
        <span>{direction}</span>
      </button>
      <button
        type="button"
        aria-label={`${ar ? 'إزالة الفرز' : 'Remove sort'} ${index + 1}`}
        title={ar ? 'إزالة' : 'Remove'}
        onClick={remove}
      >
        <X size={15} aria-hidden="true" />
      </button>
    </div>
  )
}

export function SortPills({
  columns,
  sorting,
  setSorting,
  reset,
  resetSort,
  ar,
  filtersEnabled,
  sortPreference,
}: {
  columns: Column[]
  sorting: SortingState
  setSorting: (items: SortingState) => void
  reset: () => void
  resetSort: () => void
  ar: boolean
  filtersEnabled: boolean
  sortPreference?: {
    hasDefault: boolean
    saved: boolean
    save: () => boolean
    clear: () => boolean
  }
}) {
  const popupId = useId()
  const helpId = useId()
  const [view, setView] = useState<SortView>('list')
  const [feedback, setFeedback] = useState<{ kind: SortFeedback }>()
  const moreButton = useRef<HTMLButtonElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const helpButton = useRef<HTMLButtonElement>(null)
  const nextFocus = useRef<RefObject<HTMLButtonElement | null> | null>(null)

  useLayoutEffect(() => {
    nextFocus.current?.current?.focus()
    nextFocus.current = null
  }, [view])

  useEffect(() => {
    if (!feedback) return
    const timeout = window.setTimeout(() => setFeedback(undefined), 3000)
    return () => window.clearTimeout(timeout)
  }, [feedback])

  function showView(nextView: SortView, focus: RefObject<HTMLButtonElement | null>) {
    nextFocus.current = focus
    setView(nextView)
  }

  function goBack() {
    if (view === 'help') showView('options', helpButton)
    else showView('list', moreButton)
  }

  function finishAction(kind: SortFeedback) {
    setFeedback({ kind })
    showView('list', moreButton)
  }

  const available = columns.filter((column) => !sorting.some((item) => item.id === column.id))
  const moreLabel = ar ? 'المزيد من خيارات الفرز' : 'More sort options'
  const helpLabel = ar ? 'مساعدة الفرز' : 'Sort help'
  const sortLabel = ar ? 'الفرز' : 'Sort'
  const backLabel = ar ? 'رجوع' : 'Back'
  const closeLabel = ar ? 'إغلاق' : 'Close'
  const addLabel = ar ? 'إضافة عمود' : 'Add column'
  const resetLabel = ar ? 'إعادة ضبط الفرز' : 'Reset sort'
  const clearSortAndFilters = sortPreference?.hasDefault
    ? ar
      ? 'إعادة ضبط الفرز ومسح التصفية'
      : 'Reset sort and clear filters'
    : ar
      ? 'مسح الفرز والتصفية'
      : 'Clear sort and filters'
  const feedbackText =
    feedback &&
    {
      saved: ar ? 'تم حفظ الفرز الافتراضي' : 'Default sort saved',
      cleared: ar ? 'تم مسح الفرز الافتراضي' : 'Default sort cleared',
      error: ar
        ? 'تعذّر تغيير الفرز الافتراضي في هذا المتصفح'
        : 'Could not change the default sort in this browser',
      resetAndClear: ar ? 'تمت إعادة ضبط الفرز ومسح التصفية' : 'Sort reset and filters cleared',
      clearAll: ar ? 'تم مسح الفرز والتصفية' : 'Sort and filters cleared',
    }[feedback.kind]

  return (
    <div className="sort-toolbar">
      <button
        type="button"
        className="table-control-trigger"
        popoverTarget={popupId}
        aria-label={ar ? 'خيارات الفرز' : 'Sort options'}
        title={ar ? 'خيارات الفرز' : 'Sort options'}
      >
        <SlidersHorizontal size={18} aria-hidden="true" />
        {sorting.length > 0 && <span className="table-control-count">{sorting.length}</span>}
      </button>
      <div
        id={popupId}
        popover="auto"
        role="dialog"
        className="table-control-popup sort-popup"
        aria-label={ar ? 'خيارات الفرز' : 'Sort options'}
        onBeforeToggle={(event) => {
          if (event.target === event.currentTarget && event.newState === 'closed') {
            nextFocus.current = null
            setView('list')
            setFeedback(undefined)
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && view !== 'list' && !event.defaultPrevented) {
            event.preventDefault()
            goBack()
          }
        }}
      >
        <div className="table-popup-header sort-popup-header">
          {view !== 'list' && (
            <button
              ref={backButton}
              type="button"
              aria-label={backLabel}
              aria-describedby={view === 'help' ? helpId : undefined}
              title={backLabel}
              onClick={goBack}
            >
              {ar ? (
                <ArrowRight size={18} aria-hidden="true" />
              ) : (
                <ArrowLeft size={18} aria-hidden="true" />
              )}
            </button>
          )}
          <strong>
            {view === 'help' ? helpLabel : view === 'options' ? moreLabel : sortLabel}
          </strong>
          {view === 'list' && (
            <button
              ref={moreButton}
              type="button"
              aria-label={moreLabel}
              title={moreLabel}
              onClick={() => {
                setFeedback(undefined)
                showView('options', backButton)
              }}
            >
              <Ellipsis size={18} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            popoverTarget={popupId}
            popoverTargetAction="hide"
            aria-label={closeLabel}
            title={closeLabel}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div hidden={view !== 'list'}>
          <DragDropProvider
            key={ar ? 'ar' : 'en'}
            plugins={(defaults) =>
              defaults.map((plugin) =>
                plugin === Accessibility
                  ? Accessibility.configure({
                      screenReaderInstructions: {
                        draggable: ar
                          ? 'اضغط مسافة للإمساك والإفلات، والأسهم للتحريك، وEscape للإلغاء.'
                          : 'Press Space to pick up and drop, arrows to move, and Escape to cancel.',
                      },
                      announcements: {
                        dragstart: ({ operation }: DragStartEvent) =>
                          `${columns.find((column) => column.id === operation.source?.id)?.label ?? ''}: ${ar ? 'تم الإمساك' : 'picked up'}`,
                        dragover: ({ operation }: DragOverEvent) =>
                          isSortable(operation.source)
                            ? `${ar ? 'الأولوية' : 'Priority'} ${operation.source.index + 1}`
                            : undefined,
                        dragend: (event: DragEndEvent) =>
                          event.canceled
                            ? ar
                              ? 'تم إلغاء الترتيب'
                              : 'Reordering canceled'
                            : ar
                              ? 'تم الإفلات'
                              : 'Dropped',
                      },
                    })
                  : plugin,
              )
            }
            onDragEnd={(event) => {
              if (!event.canceled) setSorting(move(sorting, event))
            }}
          >
            {sorting.map((item, index) => (
              <Pill
                key={item.id}
                item={item}
                index={index}
                label={columns.find((column) => column.id === item.id)?.label ?? item.id}
                ar={ar}
                change={() =>
                  setSorting(
                    sorting.map((entry) =>
                      entry.id === item.id ? { ...entry, desc: !entry.desc } : entry,
                    ),
                  )
                }
                remove={() => setSorting(sorting.filter((entry) => entry.id !== item.id))}
              />
            ))}
          </DragDropProvider>
          <div className="sort-footer">
            {available.length > 0 && (
              <label className="sort-add" title={addLabel}>
                <Plus size={16} aria-hidden="true" />
                <span>{addLabel}</span>
                <select
                  aria-label={addLabel}
                  value=""
                  onChange={(event) => {
                    if (event.target.value)
                      setSorting([...sorting, { id: event.target.value, desc: false }])
                  }}
                >
                  <option value="" disabled>
                    {addLabel}
                  </option>
                  {available.map((column) => (
                    <option key={column.id} value={column.id}>
                      {column.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              className="sort-reset"
              type="button"
              aria-label={resetLabel}
              title={resetLabel}
              onClick={resetSort}
            >
              <RotateCcw size={16} aria-hidden="true" />
              <span>{ar ? 'إعادة الضبط' : 'Reset'}</span>
            </button>
          </div>
        </div>
        <div hidden={view === 'list'}>
          {view === 'help' ? (
            <p id={helpId} className="sort-help-text">
              {ar
                ? 'اسحب لتغيير الأولوية. انقر عنوان العمود للفرز واستخدم Shift لإضافة عمود. لوحة المفاتيح: مسافة للإمساك والإفلات، والأسهم للتحريك، وEscape للإلغاء.'
                : 'Drag to change priority. Click a heading to sort; Shift-click to add a column. Keyboard: Space to grab and drop, arrows to move, Escape to cancel.'}
              {filtersEnabled &&
                (ar
                  ? ' تتقاطع فلاتر الأعمدة معاً؛ النص يطابق جزءاً من القيمة والخيارات تطابقها تماماً.'
                  : ' Filters combine (AND). Text matches part of a value; choices match exactly.')}
            </p>
          ) : (
            <div className="sort-secondary-actions">
              {sortPreference && (
                <>
                  <button
                    type="button"
                    disabled={!sorting.length}
                    onClick={() => finishAction(sortPreference.save() ? 'saved' : 'error')}
                  >
                    {ar ? 'حفظ كفرز افتراضي' : 'Save as default'}
                  </button>
                  <button
                    type="button"
                    disabled={!sortPreference.saved}
                    onClick={() => finishAction(sortPreference.clear() ? 'cleared' : 'error')}
                  >
                    {ar ? 'مسح الفرز الافتراضي' : 'Clear default'}
                  </button>
                </>
              )}
              {filtersEnabled && (
                <button
                  type="button"
                  onClick={() => {
                    reset()
                    finishAction(sortPreference?.hasDefault ? 'resetAndClear' : 'clearAll')
                  }}
                >
                  <FilterX size={16} aria-hidden="true" />
                  <span>{clearSortAndFilters}</span>
                </button>
              )}
              <button ref={helpButton} type="button" onClick={() => showView('help', backButton)}>
                <HelpCircle size={16} aria-hidden="true" />
                <span>{helpLabel}</span>
              </button>
            </div>
          )}
        </div>
        <p role="status" className="sort-status">
          {feedbackText}
        </p>
      </div>
    </div>
  )
}
