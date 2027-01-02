import { appViewQueryKeys } from '../src/appViewQueryKeys'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
import { expect, test, type Page } from '@playwright/test'
import { createServer, type Server } from 'node:http'
import { readFile, readdir, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

let server: Server
let origin = ''
const prefix = '/notebook/'
const workerActivationTimeout = 40_000
const assets = new Map<string, Buffer>()
let workerRevision = 0
let delayNavigation = false
let navigationFailure = 0
let privateApiStatus = 200
let legacyWorker = false
let htmlVersion = 'one'
const legacyWorkerSource = `
const scope = new URL(self.registration.scope)
const cacheName = 'wartaq-' + encodeURIComponent(scope.pathname) + '-legacy'
const index = new URL('index.html', scope).href
self.addEventListener('install', event => event.waitUntil(caches.open(cacheName).then(cache => cache.add(index))))
self.addEventListener('fetch', event => {
  if (event.request.mode === 'navigate') event.respondWith(caches.open(cacheName).then(cache => cache.match(index)))
})
`

test.beforeAll(async () => {
  async function readAssets(directory: string, path = '') {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isDirectory())
        await readAssets(join(directory, entry.name), path + entry.name + '/')
      else assets.set(path + entry.name, await readFile(join(directory, entry.name)))
    }
  }
  await readAssets('dist')
  server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (!url.pathname.startsWith(prefix)) {
      response.writeHead(404).end()
      return
    }
    if (url.pathname === prefix + 'api/private') {
      if (privateApiStatus !== 200) {
        response.writeHead(privateApiStatus, {
          'content-type': 'text/plain',
          'cache-control': 'no-store',
        })
        response.end('Unavailable')
        return
      }
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      response.end(JSON.stringify({ value: 'synthetic-private-data', method: request.method }))
      return
    }
    if (navigationFailure && (url.pathname === prefix || url.pathname === prefix + 'index.html')) {
      response.writeHead(navigationFailure, { 'cache-control': 'no-store' }).end('Unavailable')
      return
    }
    const file = url.pathname.slice(prefix.length) || 'index.html'
    const body = assets.get(file)
    if (!body) {
      response.writeHead(404).end()
      return
    }
    const types: Record<string, string> = {
      html: 'text/html',
      js: 'text/javascript',
      css: 'text/css',
      svg: 'image/svg+xml',
      webmanifest: 'application/manifest+json',
      png: 'image/png',
      jpg: 'image/jpeg',
      woff2: 'font/woff2',
    }
    response.writeHead(200, {
      'content-type': types[file.split('.').pop() ?? ''] ?? 'application/octet-stream',
      'cache-control': file === 'index.html' ? 'no-cache' : 'no-store',
    })
    const content =
      file === 'sw.js'
        ? legacyWorker
          ? legacyWorkerSource
          : body
              .toString()
              .replace(/(const cacheName = prefix \+ "[a-f0-9]+)"/, `$1-${workerRevision}"`)
        : file === 'index.html'
          ? body
              .toString()
              .replace('</head>', `<meta name="test-version" content="${htmlVersion}"></head>`)
          : body
    if (delayNavigation && file === 'index.html') setTimeout(() => response.end(content), 5000)
    else response.end(content)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing PWA test listener')
  origin = `http://127.0.0.1:${address.port}`
})

test.afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
})

async function openInEnglish(page: Page) {
  await page.goto(origin + prefix)
  await page.getByRole('button', { name: 'English', exact: true }).click()
}

async function checkForWorkerUpdate(page: Page) {
  await page.evaluate(() => {
    void navigator.serviceWorker.ready.then((registration) => registration.update())
  })
}

function viewQueryValue(key: (typeof appViewQueryKeys)[number]) {
  switch (key) {
    case 'page':
      return 'app'
    case 'tab':
      return 'attendance'
    case 'view':
      return 'notebook'
    case 'settingsSection':
      return 'students'
    case 'date':
    case 'waDate':
    case 'from':
    case 'to':
      return '2026-11-18'
    case 'q':
    case 'settingsSearch':
    case 'group':
    case 'student':
    case 'account':
    case 'tables':
      return 'synthetic'
    case 'course':
    case 'rosterTeacher':
    case 'messageCourse':
    case 'waStudent':
    case 'waCourse':
    case 'messagePeer':
      return courseId
    case 'messageGroup':
      return 'announcements'
    case 'messageView':
      return 'new'
    case 'waPage':
      return 'contact'
    case 'waTask':
      return 'general'
    case 'courseView':
      return 'students'
    case 'studentMode':
      return 'groups'
    case 'all':
    case 'missing':
    case 'unmarked':
    case 'before':
      return '1'
    case 'registration':
      return 'recorded'
    default: {
      const _exhaustive: never = key
      return _exhaustive
    }
  }
}

async function cachedRequestUrls(page: Page) {
  return page.evaluate(async () =>
    (
      await Promise.all(
        (await caches.keys()).map(async (name) =>
          (await (await caches.open(name)).keys()).map((request) => request.url),
        ),
      )
    ).flat(),
  )
}

async function cachedShellVersion(page: Page) {
  return page.evaluate(async () => {
    const response = await caches.match(new URL('index.html', location.href).href)
    const html = (await response?.text()) ?? ''
    return /name="test-version" content="([^"]*)"/.exec(html)?.[1] ?? ''
  })
}

async function controlCachedShell(page: Page) {
  await page.goto(origin + prefix)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.reload()
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
}

test('repository-scoped PWA installs its real manifest and opens the public shell offline', async ({
  page,
  context,
}) => {
  await page.goto(origin + prefix)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL))
    .toBe(origin + prefix + 'sw.js')
  await expect(page.locator('main h1')).toBeVisible()
  await expect(page.locator('[data-slot="toast"]')).toHaveCount(0)
  const manifestUrl = await page
    .locator('link[rel=manifest]')
    .evaluate((element) => element.getAttribute('href'))
  const response = await page.request.get(new URL(manifestUrl ?? '', origin + prefix).href)
  const manifest = z
    .object({
      name: z.string(),
      scope: z.string(),
      id: z.string(),
      start_url: z.string(),
      display: z.string(),
      theme_color: z.string(),
      background_color: z.string(),
      related_applications: z.array(
        z.object({ platform: z.string(), url: z.string(), id: z.string() }),
      ),
      icons: z.array(z.object({ src: z.string(), sizes: z.string(), purpose: z.string() })),
    })
    .parse(await response.json())
  expect(manifest.name).toBe('وارتق')
  expect(manifest.id).toBe('./')
  expect(new URL(manifest.start_url, origin + prefix + 'manifest.webmanifest').href).toBe(
    origin + prefix + '?page=app',
  )
  expect(new URL(manifest.scope, origin + prefix).href).toBe(origin + prefix)
  expect(manifest.display).toBe('standalone')
  expect(manifest.theme_color).toBe('#004d57')
  expect(manifest.background_color).toBe('#f5fafc')
  expect(manifest.related_applications).toContainEqual({
    platform: 'webapp',
    url: './manifest.webmanifest',
    id: 'https://wartaqi.masjid-albouti.net/',
  })
  for (const icon of manifest.icons) {
    const size = Number(icon.sizes.split('x')[0])
    const dimensions = await page.evaluate(
      async (src) => {
        const image = new Image()
        image.src = src
        await image.decode()
        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(image, 0, 0, 32, 32)
        const corner = ctx.getImageData(0, 0, 1, 1).data[3]
        return { width: image.naturalWidth, height: image.naturalHeight, corner }
      },
      new URL(icon.src, origin + prefix).href,
    )
    expect(dimensions).toEqual({
      width: size,
      height: size,
      corner: icon.purpose === 'maskable' ? 255 : 0,
    })
  }
  expect(manifest.icons).toEqual(
    expect.arrayContaining([
      { src: './shortcut-512.png', sizes: '512x512', purpose: 'any' },
      { src: './pwa-512.png', sizes: '512x512', purpose: 'maskable' },
    ]),
  )
  const cdp = await context.newCDPSession(page)
  const browserManifest = await cdp.send('Page.getAppManifest')
  expect(browserManifest.errors).toEqual([])
  expect(browserManifest.url).toBe(origin + prefix + 'manifest.webmanifest')
  await cdp.detach()
  await page.evaluate(async () => {
    await fetch('./api/private', { headers: { Authorization: 'Bearer synthetic-private-token' } })
    await fetch('./api/private', { method: 'POST', body: 'synthetic-write' })
  })
  const cachedUrls = await page.evaluate(async () => {
    const entries = await Promise.all(
      (await caches.keys()).map(async (name) =>
        (await (await caches.open(name)).keys()).map((request) => request.url),
      ),
    )
    return entries.flat()
  })
  expect(cachedUrls.every((url) => url.startsWith(origin + prefix))).toBe(true)
  expect(cachedUrls.some((url) => /private|token=|page=|api\//.test(url))).toBe(false)
  expect(cachedUrls).toContain(origin + prefix + 'pwa-512.png')
  for (const icon of [
    'maskable-icon-512x512.png',
    'favicon.ico',
    'pwa-192x192.png',
    'pwa-512x512.png',
    'pwa-64x64.png',
    'pwa-maskable-512.png',
  ]) {
    expect(cachedUrls).not.toContain(origin + prefix + icon)
    expect((await page.request.get(origin + prefix + icon)).ok()).toBe(true)
  }
  await page.getByRole('combobox', { name: 'المظهر' }).selectOption('dark')
  await context.setOffline(true)
  const bypasses = await page.evaluate(async () =>
    Promise.all(
      [
        fetch('./api/private'),
        fetch('./favicon.svg', { headers: { Authorization: 'Bearer synthetic-private-token' } }),
        fetch('./favicon.svg?token=synthetic-private-token'),
        fetch('./api/private', { method: 'POST', body: 'synthetic-write' }),
      ].map((request) =>
        request.then(
          () => false,
          () => true,
        ),
      ),
    ),
  )
  expect(bypasses).toEqual([true, true, true, true])
  const maskableIconMatches = await page.evaluate(async () => {
    const [icon, alias] = await Promise.all([
      fetch('./pwa-512.png'),
      fetch('./pwa-maskable-512.png'),
    ])
    const [iconBytes, aliasBytes] = await Promise.all([icon.arrayBuffer(), alias.arrayBuffer()])
    const aliasView = new Uint8Array(aliasBytes)
    return (
      icon.ok &&
      alias.ok &&
      iconBytes.byteLength === aliasView.length &&
      new Uint8Array(iconBytes).every((byte, index) => byte === aliasView[index])
    )
  })
  expect(maskableIconMatches).toBe(true)
  await page.reload()
  await expect(page.locator('.wartaq-home h1')).toBeVisible()
  await page.locator('.home-photo').evaluate(async (image) => {
    if (!(image instanceof HTMLImageElement)) throw new Error('Missing homepage photo')
    await image.decode()
  })
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar')
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#181a1b')
  await expect(page.getByRole('combobox', { name: 'المظهر' })).toHaveValue('dark')
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click()
  await expect(page.locator('.workspace-loading, .workspace-auth')).toBeVisible()
  await expect(page.locator('.workspace')).toHaveCount(0)
  await page.goto(origin + prefix + '?page=app&tab=attendance&date=2026-11-18')
  await expect(page.locator('.workspace-loading, .workspace-auth, .workspace')).toBeVisible()
  await page.goto(origin + prefix + '?page=app&view=settings&settingsSection=students')
  await expect(page.locator('.workspace-loading, .workspace-auth, .workspace')).toBeVisible()
  await expect(
    page.goto(origin + prefix + '?page=app&token=synthetic-private-token'),
  ).rejects.toThrow()
  await context.setOffline(false)
})

test('cached public shell opens without waiting for a stalled navigation', async ({
  page,
}, testInfo) => {
  await page.goto(origin + prefix)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.reload()
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  delayNavigation = true
  try {
    for (const path of ['', '?page=app', '?page=home', 'index.html']) {
      await page.goto(origin + prefix + path, { timeout: 2000 })
      await expect(
        path === '?page=app'
          ? page.locator('.workspace-loading, .workspace-auth')
          : page.locator('main h1'),
      ).toBeVisible({ timeout: 2000 })
    }
    await mkdir('.artifacts/pwa', { recursive: true })
    await page.screenshot({ path: `.artifacts/pwa/cached-shell-${testInfo.project.name}.png` })
    await expect(
      page.goto(origin + prefix + '?token=synthetic-private-token', { timeout: 1000 }),
    ).rejects.toThrow()
  } finally {
    delayNavigation = false
  }
})

test('recognized view keys open the cached shell offline and private navigation does not', async ({
  page,
  context,
}) => {
  test.setTimeout(60_000)
  expect(appViewQueryKeys).toEqual([
    'page',
    'tab',
    'view',
    'settingsSection',
    'settingsSearch',
    'date',
    'from',
    'to',
    'q',
    'group',
    'student',
    'rosterTeacher',
    'account',
    'course',
    'courseView',
    'messageCourse',
    'messageGroup',
    'messagePeer',
    'messageView',
    'waPage',
    'waTask',
    'waStudent',
    'waCourse',
    'waDate',
    'studentMode',
    'all',
    'missing',
    'unmarked',
    'registration',
    'tables',
    'before',
  ])
  await controlCachedShell(page)
  const workerSource = await (await page.request.get(origin + prefix + 'sw.js')).text()
  expect(workerSource).toContain('self.skipWaiting()')
  expect(workerSource).toContain('self.clients.claim()')
  expect(workerSource).toMatch(/const cacheName = prefix \+ "[0-9a-f]{16}-\d+"/)
  expect(workerSource).not.toContain('inviteMessage')
  expect(workerSource).not.toContain('"login"')
  for (const key of appViewQueryKeys) expect(workerSource).toContain(JSON.stringify(key))
  const joint = `?${appViewQueryKeys
    .filter((key) => !key.startsWith('wa') && !key.startsWith('message'))
    .map((key) => `${key}=${viewQueryValue(key)}`)
    .join('&')}`
  const views = [
    '?page=home',
    '?page=app&registration=recorded',
    '?page=app&view=settings&settingsSection=hub&settingsSearch=groups',
    `?page=app&view=settings&settingsSection=teachers&rosterTeacher=${courseId}`,
    `?page=app&view=courses&course=${courseId}&courseView=students&studentMode=groups`,
    `?page=app&view=messages&messageCourse=${viewQueryValue('messageCourse')}&messageGroup=${viewQueryValue('messageGroup')}`,
    `?page=app&view=messages&messagePeer=${viewQueryValue('messagePeer')}`,
    `?page=app&view=messages&messageView=${viewQueryValue('messageView')}`,
    `?page=app&view=messages&messageView=whatsapp&waPage=contact&waStudent=${courseId}&waCourse=${courseId}&waTask=general&waDate=2026-11-18`,
    joint,
    '?page=app#access=synthetic-private-token',
  ]
  await context.setOffline(true)
  try {
    for (const search of views) {
      const link = origin + prefix + search
      const response = await page.goto(link, { timeout: 5000 })
      expect(response?.status()).toBe(200)
      expect(response?.fromServiceWorker()).toBe(true)
      const visible = search.startsWith('?page=app')
        ? page.locator('.workspace-loading, .workspace-auth, .workspace')
        : page.locator('main h1')
      await expect(visible).toBeVisible()
      const expected = new URL(link)
      expected.hash = ''
      if (search === joint) {
        // The cached shell opens old links and clears parameters for other views.
        expected.searchParams.delete('all')
        expected.searchParams.delete('settingsSection')
        expected.searchParams.delete('settingsSearch')
        expected.searchParams.delete('rosterTeacher')
      }
      await expect(page).toHaveURL(expected.href)
    }
    const cachedUrls = await cachedRequestUrls(page)
    expect(
      cachedUrls.some((url) =>
        /api\/|token=|inviteMessage=|login=|access=|page=|registration=|studentMode=|settingsSearch=|messageCourse=|messageGroup=|messagePeer=|messageView=/.test(
          url,
        ),
      ),
    ).toBe(false)
    for (const search of [
      '?page=app&view=invitation-message&inviteMessage=synthetic',
      '?page=app&login=phone',
      '?page=app&token=synthetic-private-token',
      '?page=app&registration=recorded&token=synthetic-private-token',
      '?page=home&tab=attendance',
      '?page=app&page=home',
    ]) {
      await expect(page.goto(origin + prefix + search, { timeout: 5000 })).rejects.toThrow()
    }
  } finally {
    await context.setOffline(false)
  }
})

test('allowlisted HTTP 5xx returns the canonical shell and private failures stay on the network', async ({
  page,
}) => {
  test.setTimeout(60_000)
  htmlVersion = 'cached-shell'
  try {
    await controlCachedShell(page)
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'cached-shell')
    htmlVersion = 'network-shell'
    const app =
      origin + prefix + '?page=app&tab=attendance&registration=recorded&studentMode=groups'
    const personalized = await page.goto(app)
    expect(personalized?.status()).toBe(200)
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute(
      'content',
      'network-shell',
    )
    expect(await cachedShellVersion(page)).toBe('cached-shell')
    navigationFailure = 503
    const failed = await page.goto(app)
    if (!failed) throw new Error('Missing allowlisted navigation response')
    expect(failed.status()).toBe(200)
    expect(failed.fromServiceWorker()).toBe(true)
    const failedBody = await failed.text()
    expect(failedBody).toContain('name="test-version" content="cached-shell"')
    expect(failedBody).not.toContain('Unavailable')
    await expect(page).toHaveURL(app)
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'cached-shell')
    await expect(page.locator('.workspace-loading, .workspace-auth, .workspace')).toBeVisible()
    await expect(page.getByText('Unavailable', { exact: true })).toHaveCount(0)
    navigationFailure = 500
    const home = await page.goto(origin + prefix)
    expect(home?.status()).toBe(200)
    expect(home?.fromServiceWorker()).toBe(true)
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'cached-shell')
    const homeQuery = await page.goto(origin + prefix + '?page=home')
    expect(homeQuery?.status()).toBe(200)
    expect(homeQuery?.fromServiceWorker()).toBe(true)
    navigationFailure = 503
    const index = await page.goto(origin + prefix + 'index.html')
    expect(index?.status()).toBe(200)
    expect(index?.fromServiceWorker()).toBe(true)
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'cached-shell')
    navigationFailure = 404
    expect((await page.goto(app))?.status()).toBe(404)
    await expect(page.getByText('Unavailable', { exact: true })).toBeVisible()
    navigationFailure = 503
    for (const search of [
      '?page=app&view=invitation-message&inviteMessage=synthetic',
      '?page=app&login=phone',
      '?page=app&token=synthetic-private-token',
      '?page=app&registration=recorded&token=synthetic-private-token',
      '?page=home&tab=attendance',
      '?page=app&page=home',
    ]) {
      const response = await page.goto(origin + prefix + search)
      expect(response?.status()).toBe(503)
      expect(await response?.text()).toBe('Unavailable')
    }
    privateApiStatus = 503
    const api = await page.evaluate(async () => {
      const response = await fetch('./api/private')
      return { status: response.status, body: await response.text() }
    })
    expect(api).toEqual({ status: 503, body: 'Unavailable' })
    const post = await page.evaluate(async () => {
      const response = await fetch('./?page=app&tab=attendance&registration=recorded', {
        method: 'POST',
      })
      return { status: response.status, body: await response.text() }
    })
    expect(post).toEqual({ status: 503, body: 'Unavailable' })
    expect(await cachedShellVersion(page)).toBe('cached-shell')
    const cachedUrls = await cachedRequestUrls(page)
    expect(
      cachedUrls.some((url) =>
        /api\/|token=|inviteMessage=|login=|page=|registration=|studentMode=/.test(url),
      ),
    ).toBe(false)
  } finally {
    navigationFailure = 0
    privateApiStatus = 200
    htmlVersion = 'one'
  }
})

test('worker upgrades refresh open tabs and show a one-time localized toast', async ({
  page,
  context,
}) => {
  test.setTimeout(2 * workerActivationTimeout + 15_000)
  legacyWorker = true
  htmlVersion = 'one'
  try {
    await openInEnglish(page)
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    const toast = page.locator('[data-slot="toast"]')
    await expect(toast.getByText('App updated', { exact: true })).toHaveCount(0)
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'one')
    const secondPage = await context.newPage()
    await mockSyntheticNotebook(secondPage, { role: 'teacher' })
    await secondPage.goto(origin + prefix + '?page=app')
    await secondPage.getByRole('button', { name: 'Attendance', exact: true }).click()
    await secondPage.evaluate(() => {
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => {
          document.documentElement.dataset.updatedWorker = 'true'
        },
        { once: true },
      )
    })
    await page.evaluate(async () => {
      await caches.open('other-project-sentinel')
      const legacy = await caches.open('wartaq-' + encodeURIComponent('/notebook/') + '-legacy')
      await legacy.put('./assets/old-lazy.js', new Response('old lazy asset'))
      localStorage.setItem('synthetic-pending', 'preserved')
    })
    htmlVersion = 'two'
    legacyWorker = false
    await checkForWorkerUpdate(page)
    const englishToast = toast.getByText('App updated', { exact: true })
    await expect(englishToast).toBeVisible({ timeout: workerActivationTimeout })
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'two')
    await expect(page.locator('.update-notice')).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toHaveCount(0)
    await expect(secondPage.locator('html')).toHaveAttribute('data-updated-worker', 'true')
    await expect(secondPage.locator('meta[name=test-version]')).toHaveAttribute('content', 'one')
    await secondPage.getByRole('button', { name: 'Students', exact: true }).click()
    await expect(secondPage.locator('meta[name=test-version]')).toHaveAttribute('content', 'two')
    await expect(secondPage).toHaveURL(/tab=roster/)
    expect(await page.evaluate(() => caches.has('other-project-sentinel'))).toBe(true)
    expect(
      await page.evaluate(() => fetch('./assets/old-lazy.js').then((response) => response.text())),
    ).toBe('old lazy asset')
    expect(await secondPage.evaluate(() => localStorage.getItem('synthetic-pending'))).toBe(
      'preserved',
    )
    await expect(englishToast).toBeHidden({ timeout: 6000 })
    await page.getByRole('button', { name: 'العربية', exact: true }).click()
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
    await expect(toast).toHaveCount(0)
    htmlVersion = 'three'
    workerRevision++
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    const arabicToast = toast.getByText('تم تحديث التطبيق', { exact: true })
    await expect(arabicToast).toBeVisible({ timeout: workerActivationTimeout })
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'three')
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
    await context.setOffline(true)
    await page.reload()
    await expect(page.locator('meta[name=test-version]')).toHaveAttribute('content', 'three')
    await expect(arabicToast).toHaveCount(0)
    await context.setOffline(false)
  } finally {
    workerRevision = 0
    legacyWorker = false
    htmlVersion = 'one'
  }
})

for (const field of ['id', 'url']) {
  test(`installed web app with matching ${field} hides install on a fresh deep link`, async ({
    page,
  }) => {
    await page.addInitScript((field) => {
      Object.defineProperty(navigator, 'getInstalledRelatedApps', {
        value: () =>
          new Promise((resolve) => {
            document.documentElement.dataset.lookupStarted = 'true'
            const app =
              field === 'id'
                ? { platform: 'webapp', id: location.origin + '/' }
                : { platform: 'webapp', url: new URL('./manifest.webmanifest', location.href).href }
            window.addEventListener('resolve-related-apps', () => resolve([app]), { once: true })
          }),
      })
    }, field)
    const link = origin + prefix + '?page=app'
    await page.goto(link)
    await expect(page.locator('html')).toHaveAttribute('data-lookup-started', 'true')
    await expect(page.locator('.install-strip')).toHaveCount(0)
    await page.evaluate(async () => {
      window.dispatchEvent(new Event('resolve-related-apps'))
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    })
    await expect(page.locator('.install-strip')).toHaveCount(0)
    await expect(page).toHaveURL(link)
  })
}

for (const outcome of ['empty', 'rejected', 'unrelated']) {
  test(`install help remains available after an ${outcome} installed-app lookup`, async ({
    page,
  }) => {
    await page.addInitScript((result) => {
      Object.defineProperty(navigator, 'install', { value: undefined })
      Object.defineProperty(navigator, 'getInstalledRelatedApps', {
        value: () =>
          result === 'rejected'
            ? Promise.reject(new Error('unavailable'))
            : Promise.resolve(
                result === 'unrelated'
                  ? [{ platform: 'webapp', id: location.origin + '/other' }]
                  : [],
              ),
      })
    }, outcome)
    await openInEnglish(page)
    await page.getByRole('button', { name: 'Install Wartaq', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Close install help' })).toBeVisible()
  })
}

test('install button uses the Web Install API without a deferred prompt and handles cancellation', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'install', {
      value: () => {
        const root = document.documentElement
        root.dataset.installActivation = String(navigator.userActivation.isActive)
        root.dataset.installCalls = String(Number(root.dataset.installCalls ?? 0) + 1)
        if (root.dataset.installCalls === '1')
          return Promise.reject(new DOMException('', 'AbortError'))
        return Promise.resolve({})
      },
    })
  })
  await openInEnglish(page)
  await page.getByRole('button', { name: 'Install Wartaq', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-install-calls', '1')
  await expect(page.locator('html')).toHaveAttribute('data-install-activation', 'true')
  await expect(page.getByRole('status')).toContainText('canceled or could not complete')
  await expect(page.getByRole('button', { name: 'Close install help' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Install Wartaq', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-install-calls', '2')
  await expect(page.getByRole('status')).toContainText('installed or opened')
})

test('install button calls the deferred native prompt once and localizes dismissal feedback', async ({
  page,
}) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'install', { value: undefined }))
  await openInEnglish(page)
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true })
    Object.defineProperties(event, {
      prompt: {
        value: () => {
          document.documentElement.dataset.promptCalls = String(
            Number(document.documentElement.dataset.promptCalls ?? 0) + 1,
          )
          return Promise.resolve()
        },
      },
      userChoice: { value: Promise.resolve({ outcome: 'dismissed' }) },
    })
    window.dispatchEvent(event)
  })
  await page.getByRole('button', { name: 'Install Wartaq', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-prompt-calls', '1')
  await expect(page.getByRole('status')).toContainText('dismissed')
  await page.getByRole('button', { name: 'العربية', exact: true }).click()
  await expect(page.getByRole('status')).not.toContainText('dismissed')
  await page.getByRole('button', { name: 'تثبيت وارتق', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-prompt-calls', '1')
  await expect(page.getByRole('button', { name: 'إغلاق إرشادات التثبيت' })).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')))
  await expect(page.locator('.install-strip')).toHaveCount(0)
})

test('phone install help preserves language and is hidden when already standalone', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'install', { value: undefined })
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' })
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 })
  })
  await page.setViewportSize({ width: 320, height: 568 })
  await openInEnglish(page)
  await page.getByRole('button', { name: 'Install Wartaq', exact: true }).click()
  await expect(page.locator('.install-guidance')).toContainText(
    'In Safari, tap Share, then Add to Home Screen.',
  )
  await page.getByRole('button', { name: 'العربية', exact: true }).click()
  await expect(page.locator('.install-guidance')).toContainText('في سفاري')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await mkdir('.artifacts/pwa', { recursive: true })
  await page.screenshot({
    path: `.artifacts/pwa/install-phone-${testInfo.project.name}.png`,
    fullPage: false,
  })
  await page.getByRole('button', { name: 'إغلاق إرشادات التثبيت' }).click()
  await expect(page.locator('.install-guidance')).toHaveCount(0)
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true })
  })
  await page.reload()
  await expect(page.locator('.install-strip')).toHaveCount(0)
})
