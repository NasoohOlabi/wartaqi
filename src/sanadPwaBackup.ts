import type { ShellCache } from '@nasooholabi/sanad-core/worker'

type SavedFile = { body: ArrayBuffer; headers: [string, string][] }

// Keep the deployed database, version keys and record format readable across upgrades.
export function createWartaqPublicBackup(prefix: string, cacheName: string) {
  function withFiles<T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore) => IDBRequest<T> | void,
  ) {
    return new Promise<T | undefined>((resolve) => {
      let open: IDBOpenDBRequest
      try {
        open = indexedDB.open(prefix + 'public-files', 1)
      } catch {
        resolve(undefined)
        return
      }
      let finished = false
      let transaction: IDBTransaction | undefined
      const finish = (result?: T) => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        resolve(result)
      }
      const abort = () => {
        try {
          transaction?.abort()
        } catch {
          // A transaction that has already completed cannot be aborted.
        }
        finish()
      }
      const timer = setTimeout(abort, 1000)
      open.onupgradeneeded = () => {
        if (finished) open.transaction?.abort()
        else open.result.createObjectStore('files')
      }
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
          abort()
        } finally {
          database.close()
        }
      }
    })
  }

  async function save(cache: ShellCache, urls: readonly string[], match: CacheQueryOptions) {
    const contents = await Promise.all(
      urls.map(async (url) => {
        const response = await cache.match(url, match)
        if (response?.status !== 200 || response.url !== url || response.redirected)
          throw new Error('Public asset missing from the current cache')
        const headers = new Headers(response.headers)
        for (const header of [
          'content-encoding',
          'content-length',
          'transfer-encoding',
          'set-cookie',
        ])
          headers.delete(header)
        const entries: SavedFile['headers'] = []
        headers.forEach((value, key) => entries.push([key, value]))
        return { url, headers: entries, body: await response.arrayBuffer() }
      }),
    )
    await withFiles('readwrite', (store) => {
      const latest = store.get('latest')
      latest.onsuccess = () => {
        const previous: unknown = latest.result
        if (previous !== cacheName) {
          const obsolete = store.get('previous')
          obsolete.onsuccess = () => {
            if (typeof obsolete.result === 'string' && obsolete.result !== cacheName)
              store.delete(IDBKeyRange.bound([obsolete.result], [obsolete.result, []]))
          }
          if (typeof previous === 'string' && previous.startsWith(prefix))
            store.put(previous, 'previous')
          store.put(cacheName, 'latest')
        }
        for (const { url, headers, body } of contents)
          store.put({ headers, body }, [cacheName, url])
      }
    })
  }

  async function read(url: string, previous = false) {
    try {
      const version: unknown = previous
        ? await withFiles('readonly', (store) => store.get('previous'))
        : cacheName
      if (typeof version !== 'string' || !version.startsWith(prefix)) return
      const saved = await withFiles<SavedFile>('readonly', (store) => store.get([version, url]))
      if (saved?.body instanceof ArrayBuffer)
        return new Response(saved.body, { headers: saved.headers })
    } catch {
      // An unavailable or malformed backup leaves network fallback available.
    }
  }

  return { save, read }
}
