import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ChevronRight,
  Globe,
  ListChecks,
  LogOut,
  Settings,
  UserRound,
} from 'lucide-react'
import type { z } from 'zod'
import type { invitationProfileInputSchema } from '../shared/invitations'
import { ThemeChoices } from './i18n'
import { useLanguage } from './useLanguage'
import { openChildView, setQuery, settingsDestination } from './queryState'
import type { InvitationProfile } from './neon'
import { AccountInitials, AccountList } from './AccountChoices'
import { useDeviceAccounts } from './useDeviceAccounts'
import './profileMenu.css'

export type Profile = {
  name: string
  accounts?: { currentUserId: string; add: () => void }
  assistant?: { userId: string; accountId: string; available: boolean; canWrite: boolean }
  image: string | null
  update: (name: string, image?: string | null) => Promise<void>
  invitation?: InvitationProfile
  temporaryPasswordLogin?: {
    phone: string | null
    changePassword: (newPassword: string) => Promise<void>
  }
  setPassword?: (newPassword: string) => Promise<void>
  openChanges?: () => void
  updateInvitation?: (details: z.input<typeof invitationProfileInputSchema>) => Promise<void>
}

export function ProfileMenu({
  profile,
  administrator = false,
  offline = false,
  leave,
  disabled = false,
}: {
  profile?: Profile
  administrator?: boolean
  offline?: boolean
  leave: () => void
  disabled?: boolean
}) {
  const { language, setLanguage, t } = useLanguage()
  const ar = language === 'ar'
  const profileLabel = ar ? 'الملف الشخصي' : 'Profile'
  const [open, setOpen] = useState(false)
  const [failedImage, setFailedImage] = useState<string | null>(null)
  const panelId = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  const photo =
    profile?.image && profile.image !== failedImage ? (
      <img src={profile.image} alt="" onError={() => setFailedImage(profile.image)} />
    ) : null
  return (
    <div
      className="profile-menu"
      ref={root}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="profile-trigger"
        aria-label={profileLabel}
        title={profileLabel}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
      >
        {photo ?? <UserRound size={21} aria-hidden="true" />}
      </button>
      {open && (
        <div className="profile-panel" id={panelId}>
          <ProfileAccounts
            key={offline ? 'offline' : profile?.accounts?.currentUserId}
            name={profile?.name}
            photo={photo}
            accounts={offline ? undefined : profile?.accounts}
            disabled={disabled}
          >
            {profile && (
              <button
                type="button"
                disabled={offline}
                onClick={() => {
                  setOpen(false)
                  openChildView({ view: 'profile' })
                }}
              >
                <UserRound size={18} aria-hidden="true" />{' '}
                {language === 'ar' ? 'إعدادات الملف الشخصي' : 'Profile settings'}
              </button>
            )}
            {profile?.openChanges && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  setOpen(false)
                  profile.openChanges?.()
                }}
              >
                <ListChecks size={18} aria-hidden="true" />{' '}
                {language === 'ar' ? 'تغييراتي' : 'My changes'}
              </button>
            )}
            <div className="profile-preferences">
              <ThemeChoices />
              <button
                type="button"
                lang={ar ? 'en' : 'ar'}
                onClick={() => setLanguage(ar ? 'en' : 'ar')}
              >
                <Globe size={16} aria-hidden="true" />
                {ar ? 'English' : 'العربية'}
              </button>
            </div>
            {administrator && (
              <button
                type="button"
                disabled={offline}
                onClick={() => {
                  setOpen(false)
                  setQuery(settingsDestination('hub'), true)
                }}
              >
                <Settings size={18} aria-hidden="true" />{' '}
                {language === 'ar' ? 'الإعدادات' : 'Settings'}
              </button>
            )}
            <button type="button" disabled={disabled} onClick={leave}>
              <LogOut size={18} aria-hidden="true" /> {t('Sign out')}
            </button>
          </ProfileAccounts>
        </div>
      )}
    </div>
  )
}

function ProfileAccounts({
  name,
  photo,
  accounts,
  disabled,
  children,
}: {
  name?: string
  photo: ReactNode
  accounts?: Profile['accounts']
  disabled: boolean
  children: ReactNode
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const [switching, setSwitching] = useState(false)
  const device = useDeviceAccounts(accounts?.currentUserId, Boolean(accounts))
  const current = device.accounts.find(({ userId }) => userId === accounts?.currentUserId)
  const identity = name || current?.name || ''
  const back = ar ? 'رجوع' : 'Back'
  const switchTitle = ar ? 'تبديل الحساب' : 'Switch account'

  return (
    <>
      {(identity || accounts) && (
        <div className="profile-heading" data-switching={switching || undefined}>
          {accounts && (
            <button
              type="button"
              className="profile-switch"
              aria-label={switching ? back : undefined}
              title={switching ? back : switchTitle}
              aria-disabled={disabled || device.busy || undefined}
              onClick={() => {
                if (!disabled && !device.busy) setSwitching(!switching)
              }}
            >
              {switching ? (
                <ArrowLeft className="icon-directional" size={19} aria-hidden="true" />
              ) : (
                <>
                  {ar ? 'تبديل' : 'Switch'}
                  <ChevronRight className="icon-directional" size={15} aria-hidden="true" />
                </>
              )}
            </button>
          )}
          {switching ? (
            <strong>{switchTitle}</strong>
          ) : (
            <>
              {photo ? (
                <span className="account-avatar">{photo}</span>
              ) : (
                <AccountInitials name={identity} />
              )}
              <span className="account-identity">
                <strong>
                  <bdi>{identity}</bdi>
                </strong>
                {current?.identifier && (
                  <small>
                    <bdi>{current.identifier}</bdi>
                  </small>
                )}
              </span>
            </>
          )}
        </div>
      )}
      {switching && accounts ? (
        <AccountList {...accounts} disabled={disabled} device={device} inPanel />
      ) : (
        children
      )}
    </>
  )
}
