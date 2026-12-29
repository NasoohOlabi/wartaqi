import {
  createAppShell,
  createShellNavigation,
  type ShellCaches,
} from '@nasooholabi/sanad-core/worker'
import { createWartaqPublicBackup } from './sanadPwaBackup'

const publicMatch = { ignoreVary: true }

export function createWartaqAppShell({
  scope,
  cacheName,
  urls,
  keys,
  caches = globalThis.caches,
  online = () => navigator.onLine,
  fetch = (input, init) => globalThis.fetch(input, init),
  retryMs,
  navigationTimeoutMs,
}: {
  scope: URL
  cacheName: string
  urls: readonly string[]
  keys: Iterable<string>
  caches?: ShellCaches
  online?: () => boolean
  fetch?: typeof globalThis.fetch
  retryMs?: number
  navigationTimeoutMs?: number
}) {
  const prefix = 'wartaq-' + encodeURIComponent(scope.pathname) + '-'
  if (!cacheName.startsWith(prefix)) throw new TypeError('Invalid Wartaq public cache name')
  const version = cacheName.slice(prefix.length)
  const manifest = new Set(urls)
  const maskableIcon = new URL('pwa-maskable-512.png', scope).href
  const sharedIcon = new URL('pwa-512.png', scope).href
  const backup = createWartaqPublicBackup(prefix, cacheName)

  // Keep the names and backup records used by workers already controlling tabs.
  const storage: ShellCaches = {
    async keys() {
      return (await caches.keys())
        .filter((name) => name.startsWith(prefix))
        .map((name) => shellPrefix + name.slice(prefix.length))
    },
    async open(name) {
      const actualName = prefix + name.slice(shellPrefix.length)
      if (actualName !== cacheName) return caches.open(actualName)
      return {
        async addAll(requests) {
          await (await caches.open(cacheName)).addAll(requests)
        },
        async match(request, options) {
          try {
            const response = await (await caches.open(cacheName)).match(request, options)
            if (response) return response
          } catch {
            // Cache Storage and the public backup can fail independently.
          }
          const url =
            typeof request === 'string'
              ? request
              : request instanceof URL
                ? request.href
                : request.url
          if (manifest.has(url)) return backup.read(url)
        },
      }
    },
    delete: (name) => caches.delete(prefix + name.slice(shellPrefix.length)),
  }

  const shell = createAppShell({
    scope,
    namespace: 'wartaq',
    version,
    files: urls,
    aliases: { [maskableIcon]: sharedIcon },
    allowNavigation: createShellNavigation({ scope, keys, publicHome: true }),
    indexedDB: null,
    offlineFirst: false,
    caches: storage,
    online,
    retryMs,
    navigationTimeoutMs,
    async fetch(input, init) {
      // This hook only receives requests the shell already classified as public.
      const file = input.url === maskableIcon ? sharedIcon : input.url
      if (input.mode !== 'navigate' && !/\.html?$/i.test(file)) {
        const previous = await backup.read(file, true)
        if (previous) return previous
      }
      return fetch(input, init)
    },
  })
  const shellPrefix = shell.cacheName.slice(0, -version.length)

  return {
    async install() {
      await shell.install()
      try {
        await backup.save(await caches.open(cacheName), urls, publicMatch)
      } catch {
        // A complete atomic Cache Storage install can activate without the optional copy.
      }
    },
    activate: shell.activate,
    handleFetch: shell.handleFetch,
  }
}
