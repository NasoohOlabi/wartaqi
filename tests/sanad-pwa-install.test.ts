import { afterEach, expect, test, vi } from 'vitest-runner'

const trusted = { isTrusted: true }
const manifest = 'https://wartaq.test/notebook/manifest.webmanifest'

afterEach(() => vi.unstubAllGlobals())

async function openPage(
  browser: { install?: () => unknown; getInstalledRelatedApps?: () => unknown } = {},
) {
  vi.resetModules()
  const window = new EventTarget()
  const displayMode = Object.assign(new EventTarget(), { matches: false })
  Object.assign(window, { matchMedia: () => displayMode })
  vi.stubGlobal('window', window)
  vi.stubGlobal('navigator', browser)
  vi.stubGlobal('location', new URL('./?page=app&view=messages', manifest))
  vi.stubGlobal('document', { querySelector: () => ({ href: manifest }) })
  const owner = await import('../src/installPrompt')
  owner.initializeInstallPrompt()
  const capture = (prompt: () => unknown, userChoice: Promise<unknown>) => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt,
      userChoice,
    })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }
  return { ...owner, window, displayMode, capture }
}

test('the production install owner retries a canceled Web Install request without consuming a deferred event', async () => {
  const nativeInstall = vi
    .fn()
    .mockRejectedValueOnce(new DOMException('Canceled', 'AbortError'))
    .mockResolvedValueOnce(undefined)
  const page = await openPage({ install: nativeInstall })
  const prompt = vi.fn()
  expect(page.capture(prompt, Promise.resolve({ outcome: 'accepted' }))).toBe(true)
  expect(await page.install({ isTrusted: false })).toBe('ignored')
  const result = page.install(trusted)
  expect(nativeInstall).toHaveBeenCalledTimes(1)
  expect(await page.install(trusted)).toBe('ignored')
  expect(await result).toBe('aborted')
  expect(await page.install(trusted)).toBe('completed')
  expect(prompt).not.toHaveBeenCalled()
  expect(page.installAvailability()).toBe('ready')
  page.window.dispatchEvent(new Event('appinstalled'))
  expect(page.installAvailability()).toBe('installed')
})

test('a late installed-app lookup cannot undo installation, and unrelated apps leave the prompt available', async () => {
  let resolve!: (value: unknown) => void
  const pending = new Promise((complete) => {
    resolve = complete
  })
  const page = await openPage({ getInstalledRelatedApps: () => pending })
  const prompt = vi.fn()
  page.capture(prompt, Promise.resolve({ outcome: 'dismissed' }))
  expect(page.installAvailability()).toBe('checking')
  resolve([{ platform: 'webapp', id: 'https://wartaq.test/other/' }])
  await pending
  await Promise.resolve()
  expect(page.installAvailability()).toBe('ready')
  const dismissal = page.install(trusted)
  expect(prompt).toHaveBeenCalledTimes(1)
  expect(await dismissal).toBe('dismissed')
  expect(await page.install(trusted)).toBe('instructions')

  let finishSecond!: (value: unknown) => void
  const secondLookup = new Promise((complete) => {
    finishSecond = complete
  })
  const secondPage = await openPage({ getInstalledRelatedApps: () => secondLookup })
  secondPage.window.dispatchEvent(new Event('appinstalled'))
  finishSecond([])
  await secondLookup
  await Promise.resolve()
  expect(secondPage.installAvailability()).toBe('installed')
})

test('a matching manifest hides the control below a hosting subdirectory', async () => {
  const page = await openPage({
    getInstalledRelatedApps: async () => [{ platform: 'webapp', url: manifest }],
  })
  await vi.waitFor(() => expect(page.installAvailability()).toBe('installed'))
})
