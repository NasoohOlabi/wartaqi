import {
  createMessagePushHandlers,
  type MessageClickEvent,
  type MessagePushEvent,
  type MessageWorkerOptions,
} from '@nasooholabi/sanad-core/messaging'

type WorkerScope = {
  registration: MessageWorkerOptions['registration'] & { scope: string }
  clients: MessageWorkerOptions['clients']
  addEventListener(type: 'push', listener: (event: MessagePushEvent) => void): void
  addEventListener(type: 'notificationclick', listener: (event: MessageClickEvent) => void): void
}

// Bundled once into the classic service worker. Wartaqi's provider only sends
// course-room alerts, and enabling them explicitly permits the existing preview.
const worker = self as unknown as WorkerScope
const handlers = createMessagePushHandlers({
  mode: 'room',
  scope: worker.registration.scope,
  tag: 'wartaq-messages',
  icon: 'pwa-512.png',
  registration: worker.registration,
  clients: worker.clients,
})
worker.addEventListener('push', handlers.push)
worker.addEventListener('notificationclick', handlers.notificationclick)
