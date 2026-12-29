import { createWartaqAppShell } from './sanadPwaWorker'
import './messaging/pushWorker.ts'

export function attachPublicShell(scope, cacheName, urls, keys) {
  const shell = createWartaqAppShell({ scope, cacheName, urls, keys })
  self.addEventListener('install', (event) => {
    event.waitUntil(shell.install().then(() => self.skipWaiting()))
  })
  self.addEventListener('activate', (event) => {
    event.waitUntil(shell.activate().finally(() => self.clients.claim()))
  })
  self.addEventListener('fetch', (event) => {
    const response = shell.handleFetch(event.request)
    if (response) event.respondWith(response)
  })
}
