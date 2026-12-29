import { createPwaUpdates, type PwaBrowser, type PwaWorker } from '@nasooholabi/sanad-core/pwa'

const confirmationKey = 'wartaq-app-updated'

function isAssetVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length === 16 && /^[0-9a-f]{16}$/.test(value)
}

export function createWartaqPwaUpdates({
  browser,
  scriptURL,
  build,
}: {
  browser: PwaBrowser | null
  scriptURL: string
  build?: string | null
}) {
  const manualChecks = new EventTarget()
  const updates = createPwaUpdates({
    // Socket hints and unguarded takeovers also apply in background tabs. Only
    // the foreground's visibility and online events initiate routine checks.
    browser: browser && {
      ...browser,
      visible: () => true,
      document: manualChecks,
      window: manualChecks,
    },
    scriptURL,
    build: isAssetVersion(build) ? build : undefined,
    mode: 'controller',
    confirmationKey,
  })
  let started = false

  function registerPwa() {
    if (!browser || started) return
    started = true
    const { workers, window, document } = browser
    let controller = workers.controller
    let stopWaiting: (() => void) | undefined
    let activatedOffline = false
    updates.schedulePwaRegistration()

    function checkFromForeground() {
      if (!browser?.visible()) return
      if (activatedOffline && browser.online()) {
        activatedOffline = false
        if (updates.applyReadyUpdate()) return
      }
      updates.checkForPwaUpdate()
    }

    // Workspace navigation can reload with a guard held after it validates its
    // destination and pending edits. Preserve the same confirmation for that reload.
    function rememberReplacement(worker: PwaWorker) {
      if (worker.state !== 'activated' || worker !== workers.controller) return
      activatedOffline = browser?.online() === false
      try {
        browser?.sessionStorage?.().setItem(confirmationKey, 'true')
      } catch {
        // A storage failure only suppresses the confirmation toast.
      }
    }

    workers.addEventListener('controllerchange', () => {
      const next = workers.controller
      if (!next || next === controller) return
      stopWaiting?.()
      const replacing = controller !== null
      controller = next
      if (!replacing) return
      if (next.state === 'activated') {
        rememberReplacement(next)
        return
      }
      const onState = () => {
        if (next.state !== 'activated' && next.state !== 'redundant') return
        stopWaiting?.()
        rememberReplacement(next)
      }
      stopWaiting = () => next.removeEventListener('statechange', onState)
      next.addEventListener('statechange', onState)
    })
    document.addEventListener('visibilitychange', checkFromForeground)
    window.addEventListener('online', checkFromForeground)
  }

  return {
    registerPwa,
    canReceiveDeploymentHints: updates.canReceiveDeploymentHints,
    checkDeploymentVersion: (version: unknown) =>
      isAssetVersion(version) ? updates.checkDeploymentVersion(version) : undefined,
    deferPwaReload: updates.deferPwaReload,
    hasReadyPwaUpdate: () => !!browser?.visible() && updates.hasReadyPwaUpdate(),
    takeUpdateConfirmation: updates.takeUpdateConfirmation,
  }
}
