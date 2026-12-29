import { afterEach, describe, expect, test, vi } from 'vitest-runner'
import type { ShellCache, ShellCaches } from '@nasooholabi/sanad-core/worker'
import { appViewQueryKeys } from '../src/appViewQueryKeys'
import { createWartaqAppShell } from '../src/sanadPwaWorker'

const scope = new URL('https://wartaq.test/notebook/')
const prefix = 'wartaq-%2Fnotebook%2F-'
const current = prefix + '0123456789abcdef'
const old = prefix + 'f123456789abcdef'
const index = new URL('index.html', scope).href
const icon = new URL('pwa-512.png', scope).href
const oldAsset = new URL('assets/old-lazy.js', scope).href
const files = [index, icon, new URL('assets/index.js', scope).href]

afterEach(() => vi.unstubAllGlobals())

function navigate(path: string) {
  return Object.defineProperty(new Request(new URL(path, scope)), 'mode', { value: 'navigate' })
}

function cacheStorage() {
  const contents = new Map<string, Map<string, string>>()
  const add = vi.fn<(request: Request) => Promise<string>>()
  add.mockImplementation(async (request) => `public ${request.url}`)
  function seed(name: string, entries: [string, string][] = []) {
    contents.set(name, new Map(entries))
  }
  const caches: ShellCaches = {
    async open(name) {
      if (!contents.has(name)) seed(name)
      const entries = contents.get(name)!
      return {
        async match(request) {
          const url =
            typeof request === 'string'
              ? request
              : request instanceof URL
                ? request.href
                : request.url
          const body = entries.get(url)
          if (body !== undefined)
            return Object.defineProperty(new Response(body), 'url', { value: url })
        },
        async addAll(requests) {
          const staged = await Promise.all(
            Array.from(requests, async (request) => {
              if (typeof request === 'string')
                throw new TypeError('Expected explicit Request settings')
              return [request.url, await add(request)] as const
            }),
          )
          for (const [url, body] of staged) entries.set(url, body)
        },
      } satisfies ShellCache
    },
    keys: async () => [...contents.keys()],
    delete: async (name) => contents.delete(name),
  }
  return { caches, add, seed, contents }
}

function app() {
  const storage = cacheStorage()
  const flags = { online: true }
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () => new Response('network'))
  const shell = createWartaqAppShell({
    scope,
    keys: appViewQueryKeys,
    cacheName: current,
    urls: files,
    caches: storage.caches,
    online: () => flags.online,
    fetch,
    retryMs: 0,
    navigationTimeoutMs: 10,
  })
  return { ...shell, ...storage, flags, fetch }
}

function legacyBackup() {
  const body = (value: string) => ({ body: new TextEncoder().encode(value).buffer, headers: [] })
  const entries = new Map<string, unknown>([
    [JSON.stringify('previous'), old],
    [JSON.stringify([old, oldAsset]), body('old asset backup')],
    [JSON.stringify([old, index]), body('old shell backup')],
    [JSON.stringify([current, index]), body('current shell backup')],
  ])
  const open = vi.fn(() => {
    const request = {
      onsuccess: () => {},
      result: {
        transaction: () => {
          const transaction = {
            oncomplete: () => {},
            objectStore: () => ({
              get: (key: unknown) => ({ result: entries.get(JSON.stringify(key)) }),
            }),
          }
          queueMicrotask(() => transaction.oncomplete())
          return transaction
        },
        close() {},
      },
    }
    queueMicrotask(() => request.onsuccess())
    return request
  })
  vi.stubGlobal('indexedDB', { open })
  return { entries, open }
}

describe('Wartaq public shell', () => {
  test('failed atomic precaches retry once online and leave the deployed cache available', async () => {
    const shell = app()
    shell.seed(old, [
      [index, 'previous shell'],
      [oldAsset, 'old lazy asset'],
    ])
    shell.add.mockImplementation(async (request) => {
      expect(request.credentials).toBe('omit')
      expect(request.redirect).toBe('error')
      if (request.url === icon) throw new Error('incomplete deployment')
      return 'new file'
    })
    await expect(shell.install()).rejects.toThrow('incomplete deployment')
    expect(shell.add).toHaveBeenCalledTimes(files.length * 2)
    expect(shell.contents.get(current)?.size).toBe(0)
    expect(shell.contents.get(old)?.get(index)).toBe('previous shell')

    shell.add.mockClear()
    shell.flags.online = false
    await expect(shell.install()).rejects.toThrow('incomplete deployment')
    expect(shell.add).toHaveBeenCalledTimes(files.length)
  })

  test('activation retains the prior complete Wartaq cache and the live legacy icon alias', async () => {
    const shell = app()
    shell.seed(prefix + 'ancient', [[index, 'ancient shell']])
    shell.seed(old, [
      [index, 'previous shell'],
      [oldAsset, 'old lazy asset'],
    ])
    shell.seed(prefix + 'abandoned')
    shell.seed('unrelated-project', [[index, 'unrelated']])
    await shell.install()
    await shell.activate()
    expect(await shell.caches.keys()).toEqual([old, 'unrelated-project', current])
    const alias = new Request(new URL('pwa-maskable-512.png', scope))
    expect(await (await shell.handleFetch(alias))?.text()).toBe(`public ${icon}`)
    expect(await (await shell.handleFetch(new Request(oldAsset)))?.text()).toBe('old lazy asset')
    expect(shell.fetch).not.toHaveBeenCalled()
  })

  test('allowlisted navigation uses the network first on 4xx, with 5xx and timeout fallback', async () => {
    const shell = app()
    shell.seed(current, [[index, 'canonical shell']])
    shell.flags.online = false
    const input = navigate('./?page=app&view=messages&messageGroup=unassigned')
    shell.fetch.mockResolvedValueOnce(new Response('denied', { status: 403 }))
    expect(await (await shell.handleFetch(input))?.text()).toBe('denied')
    expect(shell.fetch).toHaveBeenCalledWith(input, expect.objectContaining({ cache: 'no-cache' }))
    shell.fetch.mockResolvedValueOnce(new Response('server failed', { status: 503 }))
    expect(await (await shell.handleFetch(input))?.text()).toBe('canonical shell')
    shell.fetch.mockImplementationOnce(async (_input, options) => {
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('deadline')))
      })
    })
    expect(await (await shell.handleFetch(navigate('./index.html?page=home')))?.text()).toBe(
      'canonical shell',
    )
    expect(shell.contents.get(current)?.size).toBe(1)
  })

  test('private routes and parameterized, cross-origin or authenticated assets bypass the shell', () => {
    const shell = app()
    for (const path of [
      '?page=app&login=code',
      '?page=app&inviteMessage=receipt',
      '?page=app&unknown=1',
      '?page=app&page=app',
      '?page=home&q=student',
      'api/private',
      '/?page=app',
      'https://other.test/notebook/?page=app',
      'https://wartaq.test/notebook%2Findex.html?page=app',
    ])
      expect(shell.handleFetch(navigate(path))).toBeUndefined()
    for (const request of [
      new Request(`${icon}?token=private`),
      new Request(icon, { headers: { authorization: 'Bearer fixture' } }),
      new Request(icon, { headers: { range: 'bytes=0-5' } }),
      new Request(icon, { method: 'POST' }),
      new Request(new URL('../assets/index.js', scope)),
      new Request(new URL('./api/private', scope)),
    ])
      expect(shell.handleFetch(request)).toBeUndefined()
    expect(shell.fetch).not.toHaveBeenCalled()
  })

  test('Cache Storage eviction reads the existing IndexedDB build and never mixes old HTML', async () => {
    const { entries, open } = legacyBackup()
    const shell = app()
    shell.fetch.mockImplementation(async () => new Response('network unavailable', { status: 503 }))
    expect(await (await shell.handleFetch(navigate('./')))?.text()).toBe('current shell backup')
    expect(await (await shell.handleFetch(new Request(oldAsset)))?.text()).toBe('old asset backup')
    expect(open).toHaveBeenCalledWith(prefix + 'public-files', 1)

    entries.delete(JSON.stringify([current, index]))
    expect(await (await shell.handleFetch(navigate('./')))?.text()).toBe('network unavailable')
    expect(await (await shell.handleFetch(new Request(index)))?.text()).toBe('network unavailable')
  })
})
