import { describe, expect, test, vi } from 'vitest-runner'
import { createWartaqPwaUpdates } from '../src/sanadPwaUpdates'

const current = '0123456789abcdef'
const nextVersion = '123456789abcdef0'
const marker = 'wartaq-app-updated'

class Worker extends EventTarget {
  constructor(public state: ServiceWorkerState = 'activated') {
    super()
  }

  postMessage = vi.fn()

  changeState(state: ServiceWorkerState) {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
}

function page(controller: Worker | null = new Worker()) {
  const flags = { online: true, visible: true }
  const registration = Object.assign(new EventTarget(), {
    active: controller,
    waiting: null,
    installing: null,
    update: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  })
  const workers = Object.assign(new EventTarget(), {
    controller,
    register: vi.fn().mockResolvedValue(registration),
  })
  const storage = new Map<string, string>()
  const browser = {
    workers,
    window: new EventTarget(),
    document: new EventTarget(),
    online: () => flags.online,
    visible: () => flags.visible,
    reload: vi.fn(),
    sessionStorage: () => ({
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    }),
  }
  const options = { browser, scriptURL: './sw.js', build: current }
  const pwa = createWartaqPwaUpdates(options)
  const claim = (worker: Worker | null) => {
    workers.controller = worker
    workers.dispatchEvent(new Event('controllerchange'))
  }
  return { pwa, options, registration, claim, browser, flags, storage }
}

describe('Wartaq update lifecycle', () => {
  test('an activated replacement reloads an unguarded background tab once', () => {
    const { pwa, browser, claim, flags, storage, options } = page(null)
    pwa.registerPwa()
    pwa.registerPwa()
    expect(browser.workers.register.mock.calls.map(([url]) => url)).toEqual(['./sw.js'])
    const original = new Worker()
    claim(original)
    expect(browser.reload).not.toHaveBeenCalled()
    expect(storage.has(marker)).toBe(false)

    flags.visible = false
    const replacement = new Worker('activating')
    claim(replacement)
    expect(browser.reload).not.toHaveBeenCalled()
    replacement.changeState('activated')
    claim(replacement)
    expect(browser.reload).toHaveBeenCalledTimes(1)
    expect(storage.get(marker)).toBe('true')

    const reloaded = createWartaqPwaUpdates(options)
    expect(reloaded.takeUpdateConfirmation()).toBe(true)
    expect(reloaded.takeUpdateConfirmation()).toBe(false)
  })

  test('a superseded activation cannot reload and nested guard releases are idempotent', () => {
    const { pwa, browser, claim, flags, storage } = page()
    pwa.registerPwa()
    const releaseEditor = pwa.deferPwaReload()
    const releaseLedger = pwa.deferPwaReload()
    releaseEditor()
    releaseEditor()
    const superseded = new Worker('activating')
    const replacement = new Worker('activating')
    claim(superseded)
    claim(replacement)
    superseded.changeState('activated')
    expect(storage.has(marker)).toBe(false)
    expect(pwa.hasReadyPwaUpdate()).toBe(false)

    replacement.changeState('activated')
    expect(browser.reload).not.toHaveBeenCalled()
    expect(pwa.hasReadyPwaUpdate()).toBe(true)
    expect(storage.get(marker)).toBe('true')
    flags.visible = false
    expect(pwa.hasReadyPwaUpdate()).toBe(false)
    releaseLedger()
    expect(browser.reload).not.toHaveBeenCalled()
  })

  test('checks exact socket versions, coalesces a hint during a failed check and retries on reconnect', async () => {
    const { pwa, registration, browser, flags } = page()
    browser.workers.register.mockRejectedValueOnce(new Error('registration failed'))
    pwa.registerPwa()
    await Promise.resolve()

    flags.online = false
    for (const invalid of [current, 123, nextVersion.toUpperCase(), `${nextVersion}\n`, '']) {
      expect(pwa.checkDeploymentVersion(invalid)).toBeUndefined()
    }
    expect(pwa.canReceiveDeploymentHints()).toBe(true)
    expect(pwa.checkDeploymentVersion(nextVersion)).toBe(nextVersion)
    expect(browser.workers.register).toHaveBeenCalledTimes(1)

    let failCheck: (error: Error) => void = () => {}
    registration.update.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failCheck = reject
        }),
    )
    flags.online = true
    browser.window.dispatchEvent(new Event('online'))
    await Promise.resolve()
    expect(browser.workers.register).toHaveBeenCalledTimes(2)
    expect(registration.update).toHaveBeenCalledTimes(1)

    flags.visible = false
    expect(pwa.checkDeploymentVersion('2222222222222222')).toBe('2222222222222222')
    browser.document.dispatchEvent(new Event('visibilitychange'))
    expect(registration.update).toHaveBeenCalledTimes(1)
    failCheck(new Error('precache failed'))
    await Promise.resolve()
    expect(registration.update).toHaveBeenCalledTimes(2)
    expect(browser.reload).not.toHaveBeenCalled()
  })

  test('a worker that finishes activating during disconnection reloads after reconnect', () => {
    const { pwa, browser, claim, flags } = page()
    pwa.registerPwa()
    flags.online = false
    claim(new Worker())
    expect(browser.reload).not.toHaveBeenCalled()
    flags.online = true
    browser.window.dispatchEvent(new Event('online'))
    expect(browser.reload).toHaveBeenCalledTimes(1)
  })
})
