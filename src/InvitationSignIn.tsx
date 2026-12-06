import { useEffect, useRef, useState } from 'react'
import { LanguageSwitch } from './i18n'
import { useLanguage } from './useLanguage'
import { WorkspaceLoading } from './WorkspaceLoading'
import './auth.css'

type SignInFailure = 'invalid' | 'device-limit' | 'unavailable'

async function redeemInvitation(code: string): Promise<SignInFailure | 'signed-in'> {
  try {
    const response = await fetch('/api/auth/sign-in/invitation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    })
    if (response.ok) return 'signed-in'
    if (response.status === 409) return 'device-limit'
    if (response.status === 400 || response.status === 401) return 'invalid'
    return 'unavailable'
  } catch {
    return 'unavailable'
  }
}

export function InvitationSignIn({ code, dismiss }: { code: string | null; dismiss: () => void }) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const [failure, setFailure] = useState<SignInFailure | null>(code ? null : 'invalid')
  const redemption = useRef<ReturnType<typeof redeemInvitation>>(undefined)
  useEffect(() => {
    if (!code) return
    let active = true
    const redeem = async () => {
      if (document.visibilityState !== 'visible') return
      document.removeEventListener('visibilitychange', redeem)
      redemption.current ??= redeemInvitation(code)
      const outcome = await redemption.current
      if (!active) return
      if (outcome !== 'signed-in') {
        setFailure(outcome)
        return
      }
      try {
        const [{ clearOfflineAccess }, { resetWorkspace }] = await Promise.all([
          import('./offlineAccess'),
          import('./neon'),
        ])
        if (!active) return
        clearOfflineAccess()
        resetWorkspace()
      } catch {
        if (active) window.location.replace('/?page=app')
      }
    }
    document.addEventListener('visibilitychange', redeem)
    void redeem()
    return () => {
      active = false
      document.removeEventListener('visibilitychange', redeem)
    }
  }, [code])
  if (!failure) return <WorkspaceLoading message={ar ? 'جارٍ تسجيل الدخول…' : 'Signing you in…'} />
  return (
    <main id="main-content" tabIndex={-1} className="workspace-auth panel space-y-3">
      <LanguageSwitch />
      <p role="alert">
        {failure === 'device-limit'
          ? t('Five accounts are signed in. Sign out of one to add another.')
          : failure === 'invalid'
            ? ar
              ? 'رابط تسجيل الدخول غير صالح أو انتهت صلاحيته.'
              : 'This sign-in link is invalid or has expired.'
            : ar
              ? 'تعذّر فتح الرابط. حاول فتحه مجدداً.'
              : 'Could not open the sign-in link. Try opening it again.'}
      </p>
      <button type="button" className="secondary" onClick={dismiss}>
        {ar ? 'متابعة' : 'Continue'}
      </button>
    </main>
  )
}
