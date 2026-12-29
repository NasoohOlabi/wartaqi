import { onNetworkRecovery } from '@nasooholabi/sanad-core/network'
import { createRealtimeStream, type RealtimeStreamOptions } from '@nasooholabi/sanad-core/realtime'

export function createWorkspaceSync(
  transport: Pick<RealtimeStreamOptions, 'createSocket' | 'onDeploymentHint'>,
) {
  const stream = createRealtimeStream({ ...transport, onRecovery: onNetworkRecovery })
  return {
    subscribeDeploymentHints: stream.subscribeDeploymentHints,
    subscribeWorkspaceChanges(
      userId: string,
      refresh: () => Promise<void> | void,
      options?: { skipLedger?: boolean },
    ) {
      return stream.subscribeChanges(userId, () => refresh(), {
        acceptsHint: (hint) => !options?.skipLedger || hint !== 'ledger',
      })
    },
  }
}
