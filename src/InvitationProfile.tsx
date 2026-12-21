import { useState } from 'react'
import { useLanguage } from './useLanguage'
import type { Profile } from './ProfileMenu'
import type { InvitationProfile } from './neon'
import { phoneNumber } from './phoneFormat'

export function InitialPasswordForm({
  phone,
  changePassword,
  mode,
}: NonNullable<Profile['temporaryPasswordLogin']> & { mode: 'create' | 'replace' }) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  return (
    <form
      method="post"
      aria-labelledby="temporary-password-title"
      aria-busy={busy}
      className="panel"
      onSubmit={async (event) => {
        event.preventDefault()
        if (busy) return
        const form = event.currentTarget
        const newPassword = new FormData(form).get('new-password')
        if (typeof newPassword !== 'string') return
        setBusy(true)
        setFailed(false)
        try {
          await changePassword(newPassword)
          form.reset()
        } catch {
          setFailed(true)
        } finally {
          setBusy(false)
        }
      }}
    >
      <h2 id="temporary-password-title">
        {mode === 'create'
          ? ar
            ? 'إنشاء كلمة مرور'
            : 'Create a password'
          : ar
            ? 'اختر كلمة مرور جديدة'
            : 'Choose a new password'}
      </h2>
      {mode === 'create' && (
        <p>
          {ar
            ? 'أنشئ كلمة مرور لتسجيل الدخول على جهاز آخر.'
            : 'Create a password to sign in on another device.'}
        </p>
      )}
      {phone && (
        <label htmlFor="invitation-sign-in-phone">
          {ar ? 'رقم الهاتف' : 'Phone'}
          <input
            id="invitation-sign-in-phone"
            name="username"
            type="tel"
            readOnly
            dir="ltr"
            autoComplete="username"
            value={phone}
          />
        </label>
      )}
      <label htmlFor="invitation-new-password">
        {ar ? 'كلمة المرور الجديدة' : 'New password'}
        <input
          id="invitation-new-password"
          name="new-password"
          required
          minLength={8}
          maxLength={128}
          type="password"
          autoComplete="new-password"
          enterKeyHint="done"
          dir="ltr"
        />
      </label>
      {failed && (
        <p role="alert">
          {mode === 'create'
            ? ar
              ? 'تعذر حفظ كلمة المرور. حاول مجدداً.'
              : 'Could not save your password. Try again.'
            : ar
              ? 'تعذر حفظ كلمة المرور. اختر كلمة مرور مختلفة عن كلمة المرور المؤقتة وحاول مجدداً.'
              : 'Could not save your password. Choose a password different from your temporary password and try again.'}
        </p>
      )}
      <button type="submit" className="primary" disabled={busy}>
        {busy ? (ar ? 'يرجى الانتظار…' : 'Please wait…') : ar ? 'حفظ كلمة المرور' : 'Save password'}
      </button>
    </form>
  )
}

export function InvitationProfileForm({
  invitation,
  update,
  canChangePassword,
}: {
  invitation: InvitationProfile
  update: NonNullable<Profile['updateInvitation']>
  canChangePassword: boolean
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const [phone, setPhone] = useState(invitation.phone ?? invitation.verifiedPhone ?? '')
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="panel"
      method="post"
      aria-labelledby="invitation-personal-details"
      onSubmit={async (event) => {
        event.preventDefault()
        if (busy) return
        const digits = phone.replace(/\D/g, '')
        if (!phoneNumber(phone).href || digits.length < 7 || digits.length > 15) {
          setError(ar ? 'أدخل رقم هاتف صحيحاً.' : 'Enter a valid phone number.')
          return
        }
        setBusy(true)
        setError('')
        setSaved(false)
        try {
          await update({
            phone,
            currentPassword,
            ...(canChangePassword && newPassword ? { newPassword } : {}),
          })
          setCurrentPassword('')
          setNewPassword('')
          setSaved(true)
        } catch {
          setError(
            ar
              ? 'تعذر حفظ البيانات.'
              : 'Could not save your details. Check your password and details and try again.',
          )
        } finally {
          setBusy(false)
        }
      }}
    >
      <h2 id="invitation-personal-details">{ar ? 'البيانات الشخصية' : 'Personal details'}</h2>
      <label>
        {ar ? 'رقم الهاتف' : 'Phone'}
        <input
          required
          minLength={3}
          maxLength={40}
          type="tel"
          autoComplete="tel"
          dir="ltr"
          value={phone}
          onChange={(event) => setPhone(event.target.value)}
        />
      </label>
      <label>
        {ar ? 'كلمة المرور الحالية' : 'Current password'}
        <input
          required
          type="password"
          autoComplete="current-password"
          dir="ltr"
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
        />
      </label>
      {canChangePassword && (
        <>
          <label>
            {ar ? 'كلمة المرور الجديدة' : 'New password'}
            <input
              minLength={8}
              maxLength={128}
              type="password"
              autoComplete="new-password"
              dir="ltr"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          </label>
          <p>
            {ar
              ? 'اترك كلمة المرور الجديدة فارغة للاحتفاظ بكلمة المرور الحالية.'
              : 'Leave the new password blank to keep your current password.'}
          </p>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">{ar ? 'تم حفظ البيانات.' : 'Details saved.'}</p>}
      <button className="primary" disabled={busy}>
        {busy ? (ar ? 'يرجى الانتظار…' : 'Please wait…') : ar ? 'حفظ البيانات' : 'Save details'}
      </button>
    </form>
  )
}
