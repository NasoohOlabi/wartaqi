import { createSessionChannel } from '@nasooholabi/sanad-core/session'

export const sessionChangeEvent = 'halaqa-session-change'

const target = new EventTarget()
const channel = createSessionChannel({
  namespace: 'halaqa',
  target,
  openChannel: () => new BroadcastChannel(sessionChangeEvent),
  storage: {
    getItem: () => null,
    setItem: (_key, value) => localStorage.setItem(sessionChangeEvent, value),
    removeItem: () => {},
    key: () => null,
    length: 0,
  },
})

let subscriptions = 0
let announcing = false

function forwardStorageChange(event: StorageEvent) {
  if (event.key === sessionChangeEvent) {
    target.dispatchEvent(
      Object.assign(new Event('storage'), { key: channel.key, newValue: event.newValue }),
    )
  }
}

export function subscribeSessionChanges(refresh: () => void, externalOnly = false) {
  const unsubscribe = channel.subscribe(() => {
    if (!externalOnly || !announcing) refresh()
  })
  if (++subscriptions === 1) window.addEventListener('storage', forwardStorageChange)
  let active = true
  return () => {
    if (!active) return
    active = false
    unsubscribe()
    if (--subscriptions === 0) window.removeEventListener('storage', forwardStorageChange)
  }
}

export function announceSessionChange() {
  const wasAnnouncing = announcing
  announcing = true
  try {
    channel.announce()
  } finally {
    announcing = wasAnnouncing
  }
}
