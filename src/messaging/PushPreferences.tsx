import { Bell, BellOff } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { useLanguage } from '../useLanguage'
import { messagingRequest } from './api'

const configuration = z.object({
  publicKey: z
    .string()
    .regex(/^[A-Za-z0-9_-]{87}$/)
    .nullable(),
})
const status = z.object({ subscribed: z.boolean() })
const saved = z.object({ ok: z.literal(true) })
const subscriptionData = z.object({
  endpoint: z.url(),
  keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
})

type Device = {
  registration: ServiceWorkerRegistration
  key: Uint8Array<ArrayBuffer>
}

type PushState =
  | { kind: 'checking' | 'unavailable' | 'blocked' | 'failed' | 'unsupported' }
  | ({ kind: 'off'; subscription: PushSubscription | null } & Device)
  | ({ kind: 'on'; subscription: PushSubscription } & Device)

function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
}

function sameApplicationKey(subscription: PushSubscription, key: Uint8Array) {
  const buffer = subscription.options.applicationServerKey
  if (!buffer) return false
  const existing = new Uint8Array(buffer)
  return existing.length === key.length && existing.every((byte, index) => byte === key[index])
}

async function activeRegistration(signal: AbortSignal) {
  const registration = await navigator.serviceWorker.getRegistration()
  if (registration?.active) return registration
  const limit = AbortSignal.any([signal, AbortSignal.timeout(7000)])
  return new Promise<ServiceWorkerRegistration>((resolve, reject) => {
    if (limit.aborted) return reject(limit.reason)
    const stop = () => reject(limit.reason)
    limit.addEventListener('abort', stop, { once: true })
    void navigator.serviceWorker.ready.then((ready) => {
      limit.removeEventListener('abort', stop)
      resolve(ready)
    })
  })
}

export function PushPreferences({ userId }: { userId: string }) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const [state, setState] = useState<PushState>(() => ({
    kind: pushSupported() ? 'checking' : 'unsupported',
  }))
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [version, setVersion] = useState(0)
  const changing = useRef(false)
  const lifetime = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!pushSupported()) return
    const controller = new AbortController()
    const { signal } = controller
    lifetime.current = controller
    let refreshing = false
    async function refresh() {
      if (refreshing || changing.current) return
      refreshing = true
      try {
        if (Notification.permission === 'denied') {
          setState({ kind: 'blocked' })
          return
        }
        const session = { userId, signal }
        const { publicKey } = await messagingRequest(session, 'push', configuration)
        if (!publicKey) {
          setState({ kind: 'unavailable' })
          return
        }
        const registration = await activeRegistration(signal)
        const key = Uint8Array.from(
          atob(publicKey.replaceAll('-', '+').replaceAll('_', '/')),
          (byte) => byte.charCodeAt(0),
        )
        if (key.length !== 65 || key[0] !== 4) throw new Error('Invalid application server key')
        const subscription = await registration.pushManager.getSubscription()
        signal.throwIfAborted()
        const isCurrent =
          subscription && sameApplicationKey(subscription, key)
            ? (
                await messagingRequest(session, 'push', status, {
                  action: 'status',
                  endpoint: subscription.endpoint,
                })
              ).subscribed
            : false
        if (!changing.current)
          setState(
            isCurrent && subscription
              ? { kind: 'on', registration, key, subscription }
              : { kind: 'off', registration, key, subscription },
          )
      } catch {
        if (!signal.aborted && !changing.current) setState({ kind: 'failed' })
      } finally {
        refreshing = false
      }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      controller.abort()
      lifetime.current = null
      window.removeEventListener('focus', refresh)
    }
  }, [userId, version])

  async function toggle() {
    const controller = lifetime.current
    if (!controller || changing.current || (state.kind !== 'on' && state.kind !== 'off')) return
    changing.current = true
    setBusy(true)
    setError(false)
    const { signal } = controller
    const session = { userId, signal }
    const { registration, key } = state
    try {
      let subscription = state.subscription
      if (state.kind === 'on') {
        await messagingRequest(session, 'push', saved, {
          action: 'unsubscribe',
          endpoint: state.subscription.endpoint,
        })
        await state.subscription.unsubscribe().catch(() => {})
        if (!signal.aborted) setState({ kind: 'off', registration, key, subscription: null })
      } else {
        if (subscription && !sameApplicationKey(subscription, key)) {
          await subscription.unsubscribe()
          subscription = null
        }
        subscription ??= await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        })
        signal.throwIfAborted()
        await messagingRequest(session, 'push', saved, {
          action: 'subscribe',
          subscription: subscriptionData.parse(subscription.toJSON()),
          locale: language,
        })
        setState({ kind: 'on', registration, key, subscription })
      }
    } catch {
      if (!signal.aborted) {
        if (Notification.permission === 'denied') setState({ kind: 'blocked' })
        else setError(true)
      }
    } finally {
      changing.current = false
      if (!signal.aborted) setBusy(false)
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
          disabled={busy}
          onClick={() => void toggle()}
        >
          <Icon size={18} aria-hidden="true" />
          <span>{label}</span>
        </button>
        {error && (
          <p className="chat-notification-feedback" role="alert">
            {ar
              ? 'تعذّر تغيير إعداد الإشعارات. حاول مجدداً.'
              : 'Could not change notifications. Try again.'}
          </p>
        )}
      </div>
    )
  }
  if (state.kind === 'failed') {
    return (
      <div className="chat-notification-feedback">
        <p role="status">
          {ar ? 'تعذّر التحقق من إعداد الإشعارات.' : 'Could not check notifications.'}
        </p>
        <button
          className="secondary"
          type="button"
          onClick={() => {
            setState({ kind: 'checking' })
            setVersion((value) => value + 1)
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
