import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { resetWorkspace } from './neon'
import { clearOfflineAccess, offlineAccess } from './offlineAccess'

const accountsSchema = z.object({
  accounts: z.array(z.object({ userId: z.string(), name: z.string(), identifier: z.string() })),
})

export function useDeviceAccounts(currentUserId?: string, enabled = true) {
  const [accounts, setAccounts] = useState<z.infer<typeof accountsSchema>['accounts']>([])
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const switching = useRef(false)

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    void fetch('/api/device-accounts', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Unable to load accounts')
        const result = accountsSchema.parse(await response.json())
        if (!controller.signal.aborted) setAccounts(result.accounts)
      })
      .catch(() => {
        if (!controller.signal.aborted && currentUserId) setError(true)
      })
    return () => controller.abort()
  }, [currentUserId, enabled])

  async function switchAccount(userId: string) {
    if (!enabled || switching.current || !navigator.onLine || userId === currentUserId) return
    switching.current = true
    setBusy(true)
    setError(false)
    try {
      const response = await fetch('/api/device-accounts/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      })
      if (!response.ok) throw new Error('Unable to switch accounts')
      if (offlineAccess()?.userId !== userId) clearOfflineAccess()
      resetWorkspace()
    } catch {
      setError(true)
      setBusy(false)
      switching.current = false
    }
  }

  return { accounts, busy, error, switchAccount }
}
