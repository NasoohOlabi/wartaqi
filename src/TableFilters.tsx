import { Check, Filter, List, ListChecks, ListTodo, Plus, RotateCcw, X } from 'lucide-react'
import { useId, useState } from 'react'
import type { Registration } from './queryState'
import type { useDataTable } from './useDataTable'

export type RegistrationFilter = {
  value: Registration
  onChange: (value: Registration) => void
}

function registrationChoices(ar: boolean) {
  return {
    all: { value: 'all', label: ar ? 'الكل' : 'All', Icon: List },
    recorded: { value: 'recorded', label: ar ? 'تم التسجيل' : 'Recorded', Icon: ListChecks },
    unmarked: { value: 'unmarked', label: ar ? 'لم يُسجّل' : 'Unrecorded', Icon: ListTodo },
  } as const
}

function registrationLabel(ar: boolean) {
  return ar ? 'حالة التسجيل' : 'Registration status'
}

function removeFilterLabel(ar: boolean, label: string) {
  return `${ar ? 'إزالة التصفية' : 'Remove filter'} ${label}`
}

function clearFiltersLabel(ar: boolean) {
  return ar ? 'مسح التصفية' : 'Clear filters'
}

function activeColumnFilters<T>({ table, columns }: ReturnType<typeof useDataTable<T>>) {
  return columns.flatMap(({ id, label, choices }) => {
    const column = table.getColumn(id)
    const value = column?.getFilterValue()
    if (!column || typeof value !== 'string' || !value.trim()) return []
    const display = choices ? choices[Number(value) - 1] : value.trim()
    return [{ id, label, display, remove: () => column.setFilterValue(undefined) }]
  })
}

type TableFilterProps<T> = {
  model: ReturnType<typeof useDataTable<T>>
  ar: boolean
  registration?: RegistrationFilter
}

function clearFilters<T>({
  model,
  registration,
}: Pick<TableFilterProps<T>, 'model' | 'registration'>) {
  registration?.onChange('all')
  model.table.resetColumnFilters()
}

export function ActiveFilterChips<T>({ model, ar, registration }: TableFilterProps<T>) {
  const filters = activeColumnFilters(model)
  if (registration && registration.value !== 'all') {
    filters.push({
      id: 'registration',
      label: registrationLabel(ar),
      display: registrationChoices(ar)[registration.value].label,
      remove: () => registration.onChange('all'),
    })
  }
  if (!filters.length) return null

  return (
    <div
      className="active-filter-chips"
      role="region"
      aria-label={ar ? 'عوامل التصفية النشطة' : 'Active filters'}
    >
      {filters.map(({ id, label, display, remove }) => (
        <div className="active-filter-chip" key={id}>
          <span>
            {label}: <bdi>{display}</bdi>
          </span>
          <button
            type="button"
            aria-label={removeFilterLabel(ar, label)}
            title={removeFilterLabel(ar, label)}
            onClick={remove}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      ))}
      {filters.length > 1 && (
        <button type="button" onClick={() => clearFilters({ model, registration })}>
          {clearFiltersLabel(ar)}
        </button>
      )}
    </div>
  )
}

export function TableFilters<T>(props: TableFilterProps<T>) {
  const { model, ar, registration } = props
  const popupId = useId()
  const [added, setAdded] = useState<string[]>([])
  const active = new Set(activeColumnFilters(model).map(({ id }) => id))
  const drafts = added.filter((id) => !active.has(id))
  if (drafts.length !== added.length) setAdded(drafts)
  const count = active.size + (registration && registration.value !== 'all' ? 1 : 0)
  const selected = new Set([...active, ...drafts])
  const available = model.columns.filter(
    (column) => column.filterable !== false && !selected.has(column.id),
  )
  return (
    <div className="sort-toolbar">
      <button
        type="button"
        className={`table-control-trigger${registration ? ' attendance-filter-trigger' : ''}`}
        popoverTarget={popupId}
        aria-label={ar ? 'خيارات التصفية' : 'Filter options'}
        title={ar ? 'خيارات التصفية' : 'Filter options'}
      >
        <Filter size={18} aria-hidden="true" />
        {count > 0 && <span className="table-control-count">{count}</span>}
      </button>
      <div
        id={popupId}
        popover="auto"
        role="dialog"
        className={`table-control-popup${registration ? ' attendance-filter-popup' : ''}`}
        aria-label={ar ? 'خيارات التصفية' : 'Filter options'}
      >
        <div className="table-popup-header">
          <strong>{ar ? 'التصفية' : 'Filters'}</strong>
          <button
            type="button"
            popoverTarget={popupId}
            popoverTargetAction="hide"
            aria-label={ar ? 'إغلاق' : 'Close'}
            title={ar ? 'إغلاق' : 'Close'}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="filter-popup-content">
          {registration && (
            <fieldset className="registration-filter">
              <legend>{registrationLabel(ar)}</legend>
              {Object.values(registrationChoices(ar)).map(({ value, label, Icon }) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={registration.value === value}
                  onClick={() => registration.onChange(value)}
                >
                  <Icon size={18} aria-hidden="true" /> <span>{label}</span>
                  {registration.value === value && <Check size={18} aria-hidden="true" />}
                </button>
              ))}
            </fieldset>
          )}
          {model.columns
            .filter((column) => selected.has(column.id))
            .map(({ id, label, choices }) => {
              const column = model.table.getColumn(id)
              if (!column) return null
              const changeFilter = (value: string) => {
                if (!value.trim())
                  setAdded((items) => (items.includes(id) ? items : [...items, id]))
                column.setFilterValue(value)
              }
              return (
                <div className="filter-criterion" key={id}>
                  <label>
                    {label}
                    {choices ? (
                      <select
                        className="table-filter"
                        aria-label={`${ar ? 'تصفية' : 'Filter'} ${label}`}
                        value={String(column.getFilterValue() ?? '')}
                        onChange={(event) => changeFilter(event.target.value)}
                      >
                        <option value="">{ar ? 'الكل' : 'All'}</option>
                        {choices.map((choice, index) => (
                          <option key={index} value={String(index + 1)}>
                            {choice}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        className="table-filter"
                        type="search"
                        maxLength={200}
                        dir="auto"
                        aria-label={`${ar ? 'تصفية' : 'Filter'} ${label}`}
                        value={String(column.getFilterValue() ?? '')}
                        onChange={(event) => changeFilter(event.target.value)}
                      />
                    )}
                  </label>
                  <button
                    type="button"
                    aria-label={removeFilterLabel(ar, label)}
                    onClick={() => {
                      column.setFilterValue(undefined)
                      setAdded((items) => items.filter((item) => item !== id))
                    }}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
              )
            })}
          <div className={registration ? 'attendance-filter-actions' : 'contents'}>
            {available.length > 0 && (
              <label className="sort-add">
                <Plus size={16} aria-hidden="true" />
                <span>{ar ? 'إضافة تصفية' : 'Add filter'}</span>
                <select
                  aria-label={ar ? 'إضافة تصفية' : 'Add filter'}
                  value=""
                  onChange={(event) => {
                    if (event.target.value) setAdded((items) => [...items, event.target.value])
                  }}
                >
                  <option value="" disabled>
                    {ar ? 'إضافة تصفية' : 'Add filter'}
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
              type="button"
              className="filter-reset"
              onClick={() => {
                clearFilters(props)
                setAdded([])
              }}
            >
              <RotateCcw size={16} aria-hidden="true" />
              {clearFiltersLabel(ar)}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
