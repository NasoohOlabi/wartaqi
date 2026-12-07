import { ChevronDown, Pencil } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode } from 'react'
import type { z } from 'zod'
import type { neonAdminBoardSchema } from '../shared/neon'
import { TableHeader, TableToolbar } from './DataTable'
import { accountsTableId, queryHref, setQuery, useAccountGrouping } from './queryState'
import { matchesRosterStudent } from './studentSearch'
import { useDataTable, type TableColumn } from './useDataTable'
import { useLanguage } from './useLanguage'

type Account = z.infer<typeof neonAdminBoardSchema>['accounts'][number]
type AccountRow = {
  account: Account
  name: string
  role: string
  status: string
  phone: string
  expiry: number | null
}

function Expiry({ row, formatter }: { row: AccountRow; formatter: Intl.DateTimeFormat }) {
  return row.expiry === null || !row.account.expiresAt ? (
    '—'
  ) : (
    <time dateTime={row.account.expiresAt}>{formatter.format(row.expiry)}</time>
  )
}

function AccountDisclosure({
  row,
  fields,
  renderEditor,
}: {
  row: AccountRow
  fields: { label: string; value: ReactNode }[]
  renderEditor: (account: Account) => ReactNode
}) {
  const [editorOpened, setEditorOpened] = useState(false)
  return (
    <details
      className="role-account account-disclosure"
      onToggle={(event) => {
        if (event.currentTarget.open) setEditorOpened(true)
      }}
    >
      <summary>
        <span className="account-disclosure-summary">
          <strong className="account-summary-name" dir="auto">
            {row.name}
          </strong>
          <span className="account-summary-fields">
            {fields.map(({ label, value }) => (
              <span className="account-summary-field" key={label}>
                <span className="muted">{label}</span>
                <span>{value}</span>
              </span>
            ))}
          </span>
        </span>
        <ChevronDown className="account-chevron" size={18} aria-hidden="true" />
      </summary>
      {editorOpened && renderEditor(row.account)}
    </details>
  )
}

export function AccountsDirectory({
  accounts,
  userId,
  search,
  setSearch,
  createAction,
  renderEditor,
}: {
  accounts: Account[]
  userId: string
  search: string
  setSearch: (value: string) => void
  createAction: ReactNode
  renderEditor: (account: Account) => ReactNode
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const title = ar ? 'الحسابات' : 'Accounts'
  const searchLabel = ar ? 'البحث في الحسابات' : 'Search accounts'
  const roleLabel = ar ? 'الدور' : 'Role'
  const statusLabel = ar ? 'الحالة' : 'Status'
  const phoneLabel = ar ? 'هاتف تسجيل الدخول' : 'Sign-in phone'
  const expiryLabel = ar ? 'انتهاء الصلاحية' : 'Expires'
  const roles = {
    administrator: ar ? 'مسؤول' : 'Administrator',
    teacher: ar ? 'معلم' : 'Teacher',
    student: ar ? 'طالب' : 'Student',
    pending: ar ? 'بانتظار الموافقة' : 'Pending approval',
  }
  const statuses = {
    active: ar ? 'نشط' : 'Active',
    inactive: ar ? 'غير نشط' : 'Inactive',
    expired: ar ? 'منتهي الصلاحية' : 'Expired',
  }
  const headingId = useId()
  const { groupBy, setGroupBy } = useAccountGrouping()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const expiryFormatter = new Intl.DateTimeFormat(language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  const rows = accounts.flatMap((account): AccountRow[] => {
    if (account.authUserId === userId) return []
    const name =
      account.name.trim() || account.profileName?.trim() || (ar ? 'بدون اسم' : 'Unnamed account')
    const phone = account.verifiedPhone ?? ''
    if (!matchesRosterStudent({ name, whatsapp: phone }, search)) return []
    const expiry = account.expiresAt ? Date.parse(account.expiresAt) : null
    const status = !account.active
      ? 'inactive'
      : expiry !== null && expiry <= now
        ? 'expired'
        : 'active'
    return [
      {
        account,
        name,
        role: roles[account.role ?? 'pending'],
        status: statuses[status],
        phone,
        expiry,
      },
    ]
  })
  const columns: TableColumn<AccountRow>[] = [
    { id: 'name', label: ar ? 'الاسم' : 'Name', value: (row) => row.name, filterable: false },
    { id: 'role', label: roleLabel, value: (row) => row.role, choices: Object.values(roles) },
    {
      id: 'status',
      label: statusLabel,
      value: (row) => row.status,
      choices: Object.values(statuses),
    },
    { id: 'phone', label: phoneLabel, value: (row) => row.phone, filterable: false },
    { id: 'expiry', label: expiryLabel, value: (row) => row.expiry, filterable: false },
  ]
  const model = useDataTable(accountsTableId, rows, columns)
  const groupEntries = Object.entries(groupBy === 'role' ? roles : statuses)
  const groupSort = groupBy && model.table.getColumn(groupBy)?.getIsSorted()
  if (groupSort) {
    const direction = groupSort === 'asc' ? 1 : -1
    groupEntries.sort(([, a], [, b]) => direction * a.localeCompare(b, language))
  }
  const groups = groupBy
    ? groupEntries
        .map(([key, label]) => ({
          key,
          label,
          rows: model.rows.filter((row) => row[groupBy] === label),
        }))
        .filter((group) => group.rows.length > 0)
    : [{ key: '', label: '', rows: model.rows }]

  return (
    <div className="accounts-directory">
      <TableToolbar model={model} className="accounts-toolbar" actions={createAction}>
        <h2 className="title" id={headingId}>
          {title}
        </h2>
        <div className="accounts-directory-controls">
          <input
            type="search"
            dir="auto"
            maxLength={200}
            aria-label={searchLabel}
            placeholder={searchLabel}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <label className="accounts-group-control">
            {ar ? 'التجميع حسب' : 'Group by'}
            <select value={groupBy ?? ''} onChange={(event) => setGroupBy(event.target.value)}>
              <option value="">{ar ? 'بلا تجميع' : 'None'}</option>
              <option value="role">{roleLabel}</option>
              <option value="status">{statusLabel}</option>
            </select>
          </label>
        </div>
      </TableToolbar>
      {model.rows.length ? (
        <>
          <table className="role-table accounts-table" aria-labelledby={headingId}>
            <TableHeader model={model} actions />
            {groups.map(({ key, label, rows: groupRows }) => (
              <tbody key={key}>
                {label && (
                  <tr>
                    <th
                      className="accounts-group-heading"
                      colSpan={columns.length + 1}
                      scope="rowgroup"
                    >
                      {label}
                    </th>
                  </tr>
                )}
                {groupRows.map((row) => {
                  const editLabel = ar ? `تعديل حساب: ${row.name}` : `Edit account: ${row.name}`
                  const query = { account: row.account.authUserId }
                  return (
                    <tr key={row.account.authUserId}>
                      <th scope="row">
                        <bdi>{row.name}</bdi>
                      </th>
                      <td>{row.role}</td>
                      <td>{row.status}</td>
                      <td>
                        <bdi dir="ltr">{row.phone || '—'}</bdi>
                      </td>
                      <td>
                        <Expiry row={row} formatter={expiryFormatter} />
                      </td>
                      <td className="account-row-action">
                        <a
                          className="icon-button"
                          href={queryHref(query)}
                          aria-label={editLabel}
                          title={editLabel}
                          onClick={(event) => {
                            if (
                              event.button !== 0 ||
                              event.metaKey ||
                              event.ctrlKey ||
                              event.shiftKey ||
                              event.altKey
                            )
                              return
                            event.preventDefault()
                            setQuery(query, true)
                          }}
                        >
                          <Pencil size={18} aria-hidden="true" />
                        </a>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            ))}
          </table>
          <div className="accounts-disclosures">
            {groups.map(({ key, label, rows: groupRows }) => (
              <div key={key}>
                {label && <h3 className="accounts-group-heading">{label}</h3>}
                {groupRows.map((row) => (
                  <AccountDisclosure
                    key={row.account.authUserId}
                    row={row}
                    fields={[
                      { label: roleLabel, value: row.role },
                      { label: statusLabel, value: row.status },
                      { label: phoneLabel, value: <bdi dir="ltr">{row.phone || '—'}</bdi> },
                      {
                        label: expiryLabel,
                        value: <Expiry row={row} formatter={expiryFormatter} />,
                      },
                    ]}
                    renderEditor={renderEditor}
                  />
                ))}
              </div>
            ))}
          </div>
        </>
      ) : accounts.some((account) => account.authUserId !== userId) ? (
        <div className="flex flex-wrap items-center gap-x-3">
          <p>{ar ? 'لا توجد حسابات مطابقة.' : 'No matching accounts.'}</p>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setSearch('')
              model.table.resetColumnFilters()
            }}
          >
            {ar ? 'مسح التصفية' : 'Clear filters'}
          </button>
        </div>
      ) : (
        <p>{ar ? 'لا توجد حسابات أخرى.' : 'No other accounts.'}</p>
      )}
    </div>
  )
}
