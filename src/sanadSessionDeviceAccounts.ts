import { createDeviceAccounts } from '@nasooholabi/sanad-core/session'
import { clearOfflineAccess } from './offlineAccess'
import { sanadBrowserFetch } from './sanadBrowserFetch'

// Closing the profile destroys its chooser, but the cookie belongs to the whole
// document. Share the in-flight switch and keep a success latched until unload.
let switching: Promise<boolean> | undefined

export function createWartaqDeviceAccounts(
  currentUserId: string | undefined,
  enabled: boolean,
  resetWorkspace: () => void,
) {
  const client = createDeviceAccounts({
    origin: window.location.origin,
    fetch: sanadBrowserFetch,
    listPath: '/api/device-accounts',
    switchPath: '/api/device-accounts/switch',
    currentUserId: () => currentUserId,
    enabled: () => enabled,
    onSwitch: () => {
      clearOfflineAccess()
      resetWorkspace()
    },
  })
  return {
    get busy() {
      return switching !== undefined
    },
    async list(signal?: AbortSignal) {
      if (switching && (await switching.catch(() => false))) return []
      return client.list(signal)
    },
    async switchAccount(userId: string) {
      if (switching) return false
      let switched = false
      try {
        switching = client.switchAccount(userId)
        switched = await switching
        return switched
      } finally {
        if (!switched) switching = undefined
      }
    },
  }
}
