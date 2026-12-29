import { createPendingBatchGuard } from '@nasooholabi/sanad-core/sync'
import { eventSchema } from '../shared/ledger'
import { offlineLocks } from './sanadOfflineStorage'

const pendingPrefix = 'halaqa-pending-neon:'

export function legacyStaffBatchKey(origin: string, staffId: string) {
  return `${pendingPrefix}${origin}:${staffId}`
}

export function legacyStaffBatch(key: string) {
  const guard = createPendingBatchGuard({
    storage: localStorage,
    key,
    prefixes: [pendingPrefix],
    parse: (value) => eventSchema.parse(value),
    // Staff can switch accounts while a different account's batch remains.
    foreign: 'ignore',
  })
  return {
    ...guard,
    async lock<T>(run: () => Promise<T> | T): Promise<T> {
      // Older tabs still acquire this exact lock name before using the same key.
      const acquired = await offlineLocks.run(key, async () => ({ value: await run() }), {
        ifAvailable: true,
      })
      if (!acquired) throw new Error('Another tab is saving this account. Wait and try again.')
      return acquired.value
    },
  }
}
