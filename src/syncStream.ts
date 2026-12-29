import { checkDeploymentVersion } from './pwa'
import { createWorkspaceSync } from './sanadRealtimeWorkspace'

let stream: ReturnType<typeof createWorkspaceSync> | undefined

function workspaceStream() {
  return (stream ??= createWorkspaceSync({
    createSocket: async (options) => (await import('socket.io-client')).io(options),
    onDeploymentHint: checkDeploymentVersion,
  }))
}

export function subscribeDeploymentHints(userId: string): () => void {
  return workspaceStream().subscribeDeploymentHints(userId)
}

export function subscribeWorkspaceChanges(
  userId: string,
  refresh: () => Promise<void> | void,
  options?: { skipLedger?: boolean },
): () => void {
  return workspaceStream().subscribeWorkspaceChanges(userId, refresh, options)
}
