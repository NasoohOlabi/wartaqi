/// <reference types="vite/client" />

import { createWartaqPwaUpdates } from './sanadPwaUpdates'

function getWorkers() {
  if (!import.meta.env.PROD || typeof window === 'undefined') return
  try {
    return navigator.serviceWorker
  } catch {
    // Service worker access can be disabled by the browser's storage policy.
  }
}

const workers = getWorkers()
const browser = workers
  ? {
      workers,
      document,
      window,
      online: () => navigator.onLine,
      visible: () => document.visibilityState === 'visible',
      sessionStorage: () => window.sessionStorage,
      reload: () => window.location.reload(),
    }
  : null

export const {
  registerPwa,
  canReceiveDeploymentHints,
  checkDeploymentVersion,
  deferPwaReload,
  hasReadyPwaUpdate,
  takeUpdateConfirmation,
} = createWartaqPwaUpdates({
  browser,
  scriptURL: `${import.meta.env.BASE_URL}sw.js`,
  build: browser?.document
    .querySelector('meta[name="wartaq-asset-version"]')
    ?.getAttribute('content'),
})
