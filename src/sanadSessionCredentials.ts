import { z } from 'zod'
import { clearOfflineAccess } from './offlineAccess'
import { normalizeSignInPhone } from './phoneFormat'
import { sanadBrowserFetch } from './sanadBrowserFetch'
import { announceSessionChange } from './sessionChange'

async function postSignIn(kind: 'phone' | 'invitation', body: object) {
  return sanadBrowserFetch(`/api/auth/sign-in/${kind}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  })
}

export async function signInWithPhone(phone: string, password: string) {
  if (!normalizeSignInPhone(phone) || !password) return 'invalid'
  const response = await postSignIn('phone', { phone, password })
  if (!response.ok) return response.status === 409 ? 'device-limit' : 'invalid'
  clearOfflineAccess()
  announceSessionChange()
  return 'signed-in'
}

const signedInSchema = z.object({ user: z.object({ id: z.string().min(1) }) })

export async function redeemInvitation(code: string, courseId?: string) {
  try {
    const response = await postSignIn('invitation', { code })
    if (response.ok) {
      clearOfflineAccess()
      announceSessionChange()
      if (!courseId) return {}
      const body: unknown = await response.json().catch(() => undefined)
      return { userId: signedInSchema.safeParse(body).data?.user.id }
    }
    if (response.status === 409) return 'device-limit'
    if (response.status === 400 || response.status === 401) return 'invalid'
    return 'unavailable'
  } catch {
    return 'unavailable'
  }
}
