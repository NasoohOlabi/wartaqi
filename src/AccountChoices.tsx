import { Check, UserRound, UserRoundPlus } from 'lucide-react'
import { useLanguage } from './useLanguage'
import { useDeviceAccounts } from './useDeviceAccounts'

type AccountProps = {
  currentUserId?: string
  add: () => void
  disabled?: boolean
}

export function AccountInitials({ name }: { name: string }) {
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join('')
  return (
    <span aria-hidden="true" className="account-avatar">
      {initials.toUpperCase() || <UserRound size={20} />}
    </span>
  )
}

export function AccountChoices(props: AccountProps) {
  const device = useDeviceAccounts(props.currentUserId)
  return <AccountList {...props} device={device} />
}

export function AccountList({
  currentUserId,
  add,
  disabled,
  device,
  inPanel = false,
}: AccountProps & { device: ReturnType<typeof useDeviceAccounts>; inPanel?: boolean }) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const { accounts, busy, error, switchAccount } = device
  if (!currentUserId && !accounts.length) return null
  return (
    <div className="account-choices">
      <div className="account-list">
        {accounts.map((account) => {
          const current = account.userId === currentUserId
          return (
            <button
              key={account.userId}
              type="button"
              disabled={disabled || current}
              aria-disabled={busy || undefined}
              aria-current={current || undefined}
              onClick={() => void switchAccount(account.userId)}
            >
              {inPanel && <AccountInitials name={account.name} />}
              <span className="account-identity">
                <bdi>{account.name}</bdi>{' '}
                <small>
                  <bdi>
                    {account.identifier || (ar ? 'رقم الهاتف غير متاح' : 'Phone unavailable')}
                  </bdi>
                </small>
              </span>
              {current && (
                <>
                  {inPanel && <Check size={18} aria-hidden="true" />}
                  <small className={inPanel ? 'sr-only' : undefined}>
                    {ar ? 'الحساب الحالي' : 'Current account'}
                  </small>
                </>
              )}
            </button>
          )
        })}
      </div>
      {error && (
        <p role="alert">
          {ar ? 'تعذر تحميل الحسابات أو تبديلها.' : 'Could not load or switch accounts.'}
        </p>
      )}
      <button
        type="button"
        disabled={disabled}
        aria-disabled={busy || undefined}
        onClick={() => {
          if (!busy) add()
        }}
      >
        {inPanel && <UserRoundPlus size={18} aria-hidden="true" />}
        {t('Sign in to another account')}
      </button>
    </div>
  )
}
