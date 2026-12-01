export const sessionChangeEvent = 'halaqa-session-change'

export function subscribeSessionChanges(refresh: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === sessionChangeEvent) refresh()
  }
  let channel: BroadcastChannel | undefined
  try {
    channel = new BroadcastChannel(sessionChangeEvent)
    channel.onmessage = refresh
  } catch {
    /* BroadcastChannel can be unavailable. */
  }
  window.addEventListener('storage', onStorage)
  return () => {
    channel?.close()
    window.removeEventListener('storage', onStorage)
  }
}
