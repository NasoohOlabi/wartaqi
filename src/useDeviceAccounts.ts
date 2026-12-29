import type { DeviceAccount } from '@nasooholabi/sanad-core/session'
import { useEffect, useMemo, useState } from 'react'
import { resetWorkspace } from './neon'
import { createWartaqDeviceAccounts } from './sanadSessionDeviceAccounts'

export function useDeviceAccounts(currentUserId?: string, enabled = true) {
  const client = useMemo(
    () => createWartaqDeviceAccounts(currentUserId, enabled, resetWorkspace),
    [currentUserId, enabled],
  )
  const [accounts, setAccounts] = useState<{ client: typeof client; values: DeviceAccount[] }>()
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    void client
      .list(controller.signal)
      .then((values) => {
        if (!controller.signal.aborted && !client.busy) setAccounts({ client, values })
      })
      .catch(() => {
        if (!controller.signal.aborted && currentUserId && !client.busy) setError(true)
      })
    return () => controller.abort()
  }, [client, currentUserId, enabled])

  async function switchAccount(userId: string) {
    if (!enabled || client.busy || !navigator.onLine || userId === currentUserId) return
    setBusy(true)
    setError(false)
    try {
      if (!(await client.switchAccount(userId))) setBusy(false)
    } catch {
      setError(true)
      setBusy(false)
    }
  }

  return {
    accounts: accounts?.client === client ? accounts.values : [],
    busy: busy || client.busy,
    error,
    switchAccount,
  }
}
