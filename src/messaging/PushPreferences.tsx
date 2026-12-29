import type { PushSettings } from '@nasooholabi/sanad-core/messaging'
import { Bell, BellOff } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useLanguage } from '../useLanguage'
import { createRoomPushPreferences } from './roomPush'

export function PushPreferences({ userId }: { userId: string }) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const key = JSON.stringify([userId, language])
  const [result, setResult] = useState<{ key: string; settings: PushSettings; error: boolean }>()
  const state: PushSettings =
    result?.key === key ? result.settings : { kind: 'checking', busy: false }
  const error = result?.key === key && result.error
  const current = useRef<{
    signal: AbortSignal
    preferences: ReturnType<typeof createRoomPushPreferences>
    refresh: () => Promise<void>
  }>(null)
  const change = useRef<Promise<PushSettings> | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const preferences = createRoomPushPreferences({ userId, signal, language })
    async function refresh() {
      if (signal.aborted || change.current || preferences.state().busy) return
      const next = await preferences.refresh()
      if (!signal.aborted) {
        setResult((previous) => ({
          key,
          settings: next,
          error: next.kind === 'failed' && previous?.key === key && previous.error,
        }))
      }
    }
    current.current = { signal, preferences, refresh }
    if (change.current) void change.current.then(refresh)
    else void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      controller.abort()
      current.current = null
      window.removeEventListener('focus', refresh)
    }
  }, [key, language, userId])

  async function toggle() {
    const active = current.current
    if (!active || active.signal.aborted || change.current || active.preferences.state().busy)
      return
    const before = active.preferences.state()
    if (before.kind !== 'on' && before.kind !== 'off') return
    const task = active.preferences.toggle()
    change.current = task
    setResult({ key, settings: active.preferences.state(), error: false })
    const next = await task
    change.current = null
    if (!active.signal.aborted) {
      setResult({ key, settings: next, error: next.kind === 'failed' })
    }
  }

  if (state.kind === 'checking') return null
  if (state.kind === 'on' || state.kind === 'off') {
    const enabled = state.kind === 'on'
    const Icon = enabled ? BellOff : Bell
    const label = enabled
      ? ar
        ? 'إيقاف الإشعارات'
        : 'Disable notifications'
      : ar
        ? 'تفعيل الإشعارات'
        : 'Enable notifications'
    return (
      <div className="chat-notifications">
        <button
          type="button"
          className="secondary chat-notification-toggle"
          aria-label={label}
          title={label}
          disabled={state.busy}
          onClick={() => void toggle()}
        >
          <Icon size={18} aria-hidden="true" />
          <span>{label}</span>
        </button>
      </div>
    )
  }
  if (state.kind === 'failed') {
    return (
      <div className="chat-notification-feedback">
        <p role={error ? 'alert' : 'status'}>
          {error
            ? ar
              ? 'تعذّر تغيير إعداد الإشعارات. حاول مجدداً.'
              : 'Could not change notifications. Try again.'
            : ar
              ? 'تعذّر التحقق من إعداد الإشعارات.'
              : 'Could not check notifications.'}
        </p>
        <button
          className="secondary"
          type="button"
          onClick={() => {
            setResult({ key, settings: { kind: 'checking', busy: false }, error: false })
            void current.current?.refresh()
          }}
        >
          {t('Try again')}
        </button>
      </div>
    )
  }
  const message =
    state.kind === 'blocked'
      ? ar
        ? 'الإشعارات محظورة في إعدادات المتصفح.'
        : 'Notifications are blocked in browser settings.'
      : state.kind === 'unsupported'
        ? ar
          ? 'الإشعارات غير متاحة في هذا المتصفح.'
          : 'Notifications are unavailable in this browser.'
        : ar
          ? 'الإشعارات غير متاحة.'
          : 'Notifications are unavailable.'
  return <p className="muted chat-notification-note">{message}</p>
}
