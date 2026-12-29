import {
  createPushPreferences,
  type PushPreferencesOptions,
} from '@nasooholabi/sanad-core/messaging'
import { scopedMessagingTransport } from './api'

export function createRoomPushPreferences(
  options: Omit<PushPreferencesOptions, 'mode' | 'onUnauthorized' | 'fetch'>,
) {
  const retired = new AbortController()
  const transport = scopedMessagingTransport(options.userId)
  const preferences = createPushPreferences({
    ...options,
    ...transport,
    signal: AbortSignal.any([options.signal, retired.signal]),
    mode: 'room',
  })
  return {
    ...preferences,
    toggle() {
      if (!transport.isCurrent()) retired.abort()
      return preferences.toggle()
    },
  }
}
