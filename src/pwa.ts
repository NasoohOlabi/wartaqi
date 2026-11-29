const updateKey = 'wartaq-app-updated'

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

export function registerPwa() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return

  const workers = navigator.serviceWorker
  let controller = workers.controller
  workers.addEventListener('controllerchange', function refreshOnUpdate() {
    const next = workers.controller
    if (!next || next === controller) return

    const replacing = controller !== null
    controller = next
    if (!replacing) return

    workers.removeEventListener('controllerchange', refreshOnUpdate)
    try {
      sessionStorage.setItem(updateKey, 'true')
    } catch {
      // The update can still reload this page if storage is blocked.
    }
    window.location.reload()
  })

  void workers
    .register(`${import.meta.env.BASE_URL}sw.js`)
    .then((registration) => {
      const checkForUpdate = () => {
        if (document.visibilityState === 'visible' && navigator.onLine)
          void registration.update().catch(() => {})
      }
      document.addEventListener('visibilitychange', checkForUpdate)
      window.addEventListener('online', checkForUpdate)
    })
    .catch(() => {})
}
