// The build supplies the scope, public manifest, and cache name.
const files = new Set(urls)
const backupName = prefix + 'public-files'
const publicMatch = { ignoreVary: true }

function withPublicFiles(mode, action) {
  return new Promise((resolve) => {
    let open
    try {
      open = indexedDB.open(backupName, 1)
    } catch {
      resolve()
      return
    }
    let finished = false
    let transaction
    const finish = (result) => {
      finished = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      try {
        transaction?.abort()
      } catch {
        // A transaction that has already completed cannot be aborted.
      }
      finish()
    }, 1000)
    open.onupgradeneeded = () => open.result.createObjectStore('files')
    open.onblocked = open.onerror = () => finish()
    open.onsuccess = () => {
      const database = open.result
      try {
        if (finished) return
        transaction = database.transaction('files', mode)
        const request = action(transaction.objectStore('files'))
        transaction.oncomplete = () => finish(request?.result)
        transaction.onabort = () => finish()
      } catch {
        transaction?.abort()
        finish()
      } finally {
        database.close()
      }
    }
  })
}

async function savePublicFiles(cache) {
  const contents = await Promise.all(
    urls.map(async (url) => {
      const response = await cache.match(url, publicMatch)
      if (response?.status !== 200 || response.url !== url || response.redirected)
        throw new Error('Public asset missing from the current cache')
      const headers = new Headers(response.headers)
      headers.delete('content-encoding')
      headers.delete('content-length')
      return { url, headers: Array.from(headers), body: await response.arrayBuffer() }
    }),
  )
  await withPublicFiles('readwrite', (store) => {
    const latest = store.get('latest')
    latest.onsuccess = () => {
      const previous = latest.result
      if (previous !== cacheName) {
        const obsolete = store.get('previous')
        obsolete.onsuccess = () => {
          if (typeof obsolete.result === 'string' && obsolete.result !== cacheName)
            store.delete(IDBKeyRange.bound([obsolete.result], [obsolete.result, []]))
        }
        if (previous) store.put(previous, 'previous')
        store.put(cacheName, 'latest')
      }
      for (const { url, headers, body } of contents) store.put({ headers, body }, [cacheName, url])
    }
  })
}

async function backedUpFile(version, url) {
  const saved = await withPublicFiles('readonly', (store) => store.get([version, url]))
  if (saved?.body instanceof ArrayBuffer)
    return new Response(saved.body, { headers: saved.headers })
}

async function publicFile(url) {
  try {
    const response = await (await caches.open(cacheName)).match(url, publicMatch)
    if (response) return response
  } catch {
    // The independently stored public build is still eligible.
  }
  if (files.has(url)) return backedUpFile(cacheName, url)
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName)
      const populate = () =>
        cache.addAll(
          urls.map((url) => new Request(url, { credentials: 'omit', redirect: 'error' })),
        )
      try {
        await populate()
      } catch (error) {
        if (!self.navigator.onLine) throw error
        await new Promise((resolve) => setTimeout(resolve, 1000))
        await populate()
      }
      await savePublicFiles(cache).catch(() => {})
      await self.skipWaiting()
    })(),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const previous = (await caches.keys()).filter(
          (key) => key.startsWith(prefix) && key !== cacheName,
        )
        let keptPrevious = false
        for (const key of previous.reverse()) {
          if (!keptPrevious && (await (await caches.open(key)).match(index, publicMatch))) {
            keptPrevious = true
          } else {
            await caches.delete(key)
          }
        }
      } finally {
        await self.clients.claim()
      }
    })(),
  )
})

async function navigate(request) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 1000)
  try {
    const response = await fetch(request, { signal: controller.signal, cache: 'no-cache' })
    return response.status >= 500 ? ((await publicFile(index)) ?? response) : response
  } catch (error) {
    return (await publicFile(index)) || Promise.reject(error)
  } finally {
    clearTimeout(timeout)
  }
}

async function staticFile(request, url) {
  const current = await publicFile(url)
  if (current) return current
  try {
    const previous = (await caches.keys()).filter(
      (key) => key.startsWith(prefix) && key !== cacheName,
    )
    for (const key of previous.reverse()) {
      const cached = await (await caches.open(key)).match(url, publicMatch)
      if (cached) return cached
    }
  } catch {
    // Cache Storage can be unavailable independently of IndexedDB.
  }
  const previous = await withPublicFiles('readonly', (store) => store.get('previous'))
  const saved = previous && (await backedUpFile(previous, url))
  return saved || fetch(request)
}

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (
    request.method !== 'GET' ||
    url.origin !== scope.origin ||
    request.headers.has('Authorization')
  )
    return
  if (request.mode === 'navigate') {
    const safeQuery =
      !url.search ||
      (url.searchParams.size === 1 && url.searchParams.get('page') === 'home') ||
      (url.searchParams.getAll('page').length === 1 &&
        url.searchParams.get('page') === 'app' &&
        [...url.searchParams.keys()].every((key) => appNavigationKeys.has(key)))
    if (safeQuery && (url.pathname === scope.pathname || url.pathname === new URL(index).pathname))
      event.respondWith(navigate(request))
    return
  }
  if (
    !url.search &&
    (url.href === maskableIconAlias ||
      files.has(url.href) ||
      url.pathname.startsWith(new URL('assets/', scope).pathname))
  ) {
    event.respondWith(staticFile(request, url.href === maskableIconAlias ? sharedIcon : url.href))
  }
})
