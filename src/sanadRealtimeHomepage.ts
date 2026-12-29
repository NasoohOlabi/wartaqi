import { onNetworkRecovery } from '@nasooholabi/sanad-core/network'
import { z } from 'zod'
import { subscribeSessionChanges } from './sessionChange'
import { subscribeDeploymentHints } from './syncStream'

const homepageSessionSchema = z.object({ user: z.object({ id: z.string().min(1) }) })

export function watchHomepageSession(holdForDeploymentHints = subscribeDeploymentHints) {
  let release: (() => void) | undefined
  let userId: string | undefined
  let request: AbortController | undefined
  let timer: number | undefined
  const setUser = (next?: string) => {
    if (next === userId) return
    release?.()
    userId = next
    release = next ? holdForDeploymentHints(next) : undefined
  }
  const checkSession = () => {
    request?.abort()
    if (!navigator.onLine || timer !== undefined) return
    timer = window.setTimeout(async () => {
      timer = undefined
      if (!navigator.onLine) return
      const current = new AbortController()
      request = current
      try {
        const response = await fetch('/api/auth/get-session?disableRefresh=true', {
          cache: 'no-store',
          signal: current.signal,
        })
        if (!response.ok && response.status !== 401 && response.status !== 403) return
        const data = homepageSessionSchema.safeParse(response.ok ? await response.json() : null)
        if (!current.signal.aborted) setUser(data.data?.user.id)
      } catch {
        // The next network recovery or session-change event can retry.
      } finally {
        if (request === current) request = undefined
      }
    }, 0)
  }
  const sessionChanged = () => {
    setUser()
    checkSession()
  }
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) sessionChanged()
  }
  const stopSessionChanges = subscribeSessionChanges(sessionChanged)
  const stopRecovery = onNetworkRecovery(checkSession)
  window.addEventListener('pageshow', onPageShow)
  checkSession()
  return () => {
    window.clearTimeout(timer)
    request?.abort()
    setUser()
    stopSessionChanges()
    stopRecovery()
    window.removeEventListener('pageshow', onPageShow)
  }
}
