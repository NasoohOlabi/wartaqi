/// <reference types="vite/client" />

import { z } from 'zod'

const updateKey = 'wartaq-app-updated'
const assetVersionSchema = z
  .string()
  .length(16)
  .regex(/^[0-9a-f]{16}$/)
let receiveDeploymentHint: ((version: unknown) => string | undefined) | undefined
let readyWorker: ServiceWorker | null = null
let reloadHolds = 0

export function deferPwaReload() {
  reloadHolds++
  return () => {
    reloadHolds--
  }
}

export function hasReadyPwaUpdate() {
  return (
    navigator.onLine &&
    document.visibilityState === 'visible' &&
    readyWorker?.state === 'activated' &&
    navigator.serviceWorker.controller === readyWorker
  )
}

function takeUpdateConfirmation() {
  try {
    const updated = sessionStorage.getItem(updateKey) === 'true'
    sessionStorage.removeItem(updateKey)
    return updated
  } catch {
    return false
  }
}

export const appWasUpdated = takeUpdateConfirmation()

export function canReceiveDeploymentHints() {
  return receiveDeploymentHint !== undefined
}

export function checkDeploymentVersion(version: unknown) {
  return receiveDeploymentHint?.(version)
}

export function registerPwa() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return

  const workers = navigator.serviceWorker
  const assetVersion = assetVersionSchema.safeParse(
    document.querySelector('meta[name="wartaq-asset-version"]')?.getAttribute('content'),
  )
  let registration: ServiceWorkerRegistration | undefined
  let registering = false
  let pendingHint = false
  let checking = false
  let reloading = false
  const checkForUpdate = () => {
    if (checking || reloading || !navigator.onLine) return
    if (!registration) {
      register()
      return
    }
    checking = true
    pendingHint = false
    void registration
      .update()
      .catch(() => {})
      .finally(() => {
        checking = false
        if (pendingHint) checkForUpdate()
      })
  }
  if (assetVersion.success) {
    receiveDeploymentHint = (version) => {
      const hint = assetVersionSchema.safeParse(version)
      if (!hint.success || hint.data === assetVersion.data) return
      pendingHint = true
      checkForUpdate()
      return hint.data
    }
  }
  let controller = workers.controller
  workers.addEventListener('controllerchange', function refreshOnUpdate() {
    const next = workers.controller
    if (!next || next === controller) return

    const replacing = controller !== null
    controller = next
    if (!replacing) return

    readyWorker = next
    try {
      sessionStorage.setItem(updateKey, 'true')
    } catch {
      // The update can still reload this page if storage is blocked.
    }
    if (reloadHolds) return
    reloading = true
    workers.removeEventListener('controllerchange', refreshOnUpdate)
    window.location.reload()
  })

  function register() {
    if (registering || registration) return
    registering = true
    void workers
      .register(`${import.meta.env.BASE_URL}sw.js`)
      .then((registered) => {
        registration = registered
        if (pendingHint) checkForUpdate()
      })
      .catch(() => {})
      .finally(() => {
        registering = false
      })
  }
  const checkWhenVisible = () => {
    if (document.visibilityState === 'visible') checkForUpdate()
  }
  document.addEventListener('visibilitychange', checkWhenVisible)
  window.addEventListener('online', checkWhenVisible)
  register()
}
