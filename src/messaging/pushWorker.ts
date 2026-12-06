export const pushWorker = String.raw`
const messageKey = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i
function messageTarget(data) {
  if (!data || typeof data.courseId !== 'string' || typeof data.groupId !== 'string' ||
    !messageKey.test(data.courseId) ||
    !(data.groupId === 'announcements' || data.groupId === 'unassigned' || messageKey.test(data.groupId))) return
  return { courseId: data.courseId, groupId: data.groupId }
}
self.addEventListener('push', (event) => {
  let payload
  try { payload = event.data?.json() } catch { return }
  const data = messageTarget(payload)
  if (!data || typeof payload.title !== 'string' || !payload.title || payload.title.length > 80 ||
    typeof payload.body !== 'string' || !payload.body || payload.body.length > 160) return
  event.waitUntil(self.registration.showNotification(payload.title, {
    body: payload.body,
    icon: sharedIcon.href,
    tag: 'wartaq-messages:' + data.courseId + ':' + data.groupId,
    data,
  }))
})
self.addEventListener('notificationclick', (event) => {
  if (!event.notification.tag.startsWith('wartaq-messages:')) return
  event.notification.close()
  const data = messageTarget(event.notification.data)
  if (!data) return
  const url = new URL(scope)
  url.search = new URLSearchParams({ page: 'app', view: 'messages', messageCourse: data.courseId, messageGroup: data.groupId })
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const app = windows.find((client) => client.url === url.href) || windows.find((client) => {
      const current = new URL(client.url)
      return current.origin === scope.origin && (current.pathname === scope.pathname || current.pathname === new URL(index).pathname) && current.searchParams.get('page') === 'app'
    })
    if (app) {
      try {
        const target = app.url === url.href ? app : await app.navigate(url.href)
        if (target) {
          await target.focus()
          return
        }
      } catch {
        // The window can close before navigation or focus completes.
      }
    }
    await self.clients.openWindow(url.href)
  })())
})
`
