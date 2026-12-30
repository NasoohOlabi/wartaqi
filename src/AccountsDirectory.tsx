import { ChevronDown, Pencil } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import type { z } from 'zod'
import type { neonAdminBoardSchema } from '../shared/neon'
import { accountStatus, accountStatusLabels } from './accountStatus'
import { TableHeader, TableToolbar } from './DataTable'
import { accountsTableId, openChildView, queryHref, useAccountGrouping } from './queryState'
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

function AccountEditLink({ row, ar }: { row: AccountRow; ar: boolean }) {
  const label = ar ? `تعديل حساب: ${row.name}` : `Edit account: ${row.name}`
  const destination = { account: row.account.authUserId }
  return (
    <a
      className="icon-button"
      href={queryHref(destination)}
      aria-label={label}
      title={label}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return
        event.preventDefault()
        openChildView(destination)
      }}
    >
      <Pencil size={18} aria-hidden="true" />
    </a>
  )
}

function AccountSummary({
  row,
  expiryFormatter,
}: {
  row: AccountRow
  expiryFormatter: Intl.DateTimeFormat
}) {
  return (
    <span className="account-disclosure-summary">
      <strong className="account-summary-name">
        <bdi>{row.name}</bdi>
      </strong>
      <span className="account-summary-metadata">
        <span className="account-summary-role-status">
          {row.role} <span aria-hidden="true">·</span> {row.status}
        </span>
        {row.phone && <bdi dir="ltr">{row.phone}</bdi>}
        {row.expiry !== null && row.account.expiresAt && (
          <time dateTime={row.account.expiresAt}>{expiryFormatter.format(row.expiry)}</time>
        )}
      </span>
    </span>
  )
}

function AccountDisclosure({
  row,
  expiryFormatter,
  renderEditor,
}: {
  row: AccountRow
  expiryFormatter: Intl.DateTimeFormat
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
        <AccountSummary row={row} expiryFormatter={expiryFormatter} />
        <ChevronDown className="account-chevron" size={18} aria-hidden="true" />
      </summary>
      {editorOpened && renderEditor(row.account)}
    </details>
  )
}

export function AccountsDirectory({
  accounts,
  userId,
  now,
  search,
  setSearch,
  parent,
  actions,
  hasPerson,
  renderEditor,
}: {
  accounts: Account[]
  userId: string
  now: number
  search: string
  setSearch: (value: string) => void
  parent: ReactNode
  actions: ReactNode
  hasPerson: (account: Account) => boolean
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
  const statuses = accountStatusLabels(ar)
  const headingId = useId()
  const { groupBy, setGroupBy } = useAccountGrouping()
  const expiryFormatter = new Intl.DateTimeFormat(language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
  const exceptions = accounts.filter(
    (account) =>
      account.authUserId !== userId &&
      (!hasPerson(account) || accountStatus(account, now) !== 'active'),
  )
  const rows = exceptions.flatMap((account): AccountRow[] => {
    const name =
      account.name.trim() || account.profileName?.trim() || (ar ? 'بدون اسم' : 'Unnamed account')
    const phone = account.verifiedPhone ?? ''
    if (!matchesRosterStudent({ name, whatsapp: phone }, search)) return []
    const expiry = account.expiresAt ? Date.parse(account.expiresAt) : null
    return [
      {
        account,
        name,
        role: roles[account.role ?? 'pending'],
        status: statuses[accountStatus(account, now)],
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
      <TableToolbar model={model} className="accounts-toolbar" actions={actions}>
        <div className="flex min-w-0 items-center gap-2">
          {parent}
          <h1 className="title" id={headingId}>
            {title}
          </h1>
        </div>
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
                {groupRows.map((row) => (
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
                      <AccountEditLink row={row} ar={ar} />
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
          <div className="accounts-disclosures">
            {groups.map(({ key, label, rows: groupRows }) => (
              <div key={key}>
                {label && <h3 className="accounts-group-heading">{label}</h3>}
                {groupRows.map((row) =>
                  hasPerson(row.account) ? (
                    <div className="role-account account-linked-row" key={row.account.authUserId}>
                      <AccountSummary row={row} expiryFormatter={expiryFormatter} />
                      <AccountEditLink row={row} ar={ar} />
                    </div>
                  ) : (
                    <AccountDisclosure
                      key={row.account.authUserId}
                      row={row}
                      expiryFormatter={expiryFormatter}
                      renderEditor={renderEditor}
                    />
                  ),
                )}
              </div>
            ))}
          </div>
        </>
      ) : exceptions.length > 0 ? (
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
