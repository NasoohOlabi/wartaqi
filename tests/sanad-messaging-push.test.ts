import type { MessageClickEvent, MessagePushEvent } from '@nasooholabi/sanad-core/messaging'
import { afterEach, expect, it, vi } from 'vitest-runner'

const courseId = '51000000-0000-4000-8000-000000000001'
const groupId = '51000000-0000-4000-8000-000000000002'
const scope = 'https://app.test/notebook/'
const tag = `wartaq-messages:${courseId}:${groupId}`
const url = `${scope}?page=app&view=messages&messageCourse=${courseId}&messageGroup=${groupId}`
const payload = { courseId, groupId, title: 'Synthetic Student', body: 'Synthetic preview' }

afterEach(() => vi.unstubAllGlobals())

async function worker(
  clients = {
    matchAll: vi.fn(),
    openWindow: vi.fn().mockResolvedValue(undefined),
  },
) {
  vi.resetModules()
  const showNotification = vi.fn().mockResolvedValue(undefined)
  const addEventListener = vi.fn()
  vi.stubGlobal('self', { registration: { scope, showNotification }, clients, addEventListener })
  await import('../src/messaging/pushWorker')
  const push = addEventListener.mock.calls.find(([type]) => type === 'push')?.[1] as (
    event: MessagePushEvent,
  ) => void
  const click = addEventListener.mock.calls.find(([type]) => type === 'notificationclick')?.[1] as (
    event: MessageClickEvent,
  ) => void
  return { push, click, addEventListener, showNotification }
}

it('registers one course channel and shows only a valid room preview with trusted icon and data', async () => {
  const { push, addEventListener, showNotification } = await worker()
  await import('../src/messaging/pushWorker')
  expect(addEventListener.mock.calls.map(([type]) => type)).toEqual(['push', 'notificationclick'])
  const waitUntil = vi.fn()
  const show = (data: unknown) => push({ data: { json: () => data }, waitUntil })
  show({ ...payload, groupId: 'https://external.test/', mode: 'direct' })
  show({ ...payload, title: '😀'.repeat(41) })
  show({ ...payload, body: ' ' })
  show({ title: payload.title, body: payload.body, peerId: groupId })
  push({
    data: {
      json: () => {
        throw new Error('Malformed JSON')
      },
    },
    waitUntil,
  })
  expect(showNotification).not.toHaveBeenCalled()
  show({ ...payload, url: 'https://external.test/', icon: 'https://external.test/icon.png' })
  expect(showNotification).toHaveBeenCalledExactlyOnceWith(payload.title, {
    body: payload.body,
    icon: scope + 'pwa-512.png',
    tag,
    data: { courseId, groupId },
  })
  expect(waitUntil).toHaveBeenCalledTimes(1)
  await waitUntil.mock.calls[0][0]
})

it('ignores mismatched room tags and focuses the scoped notebook with the reconstructed link', async () => {
  const focus = vi.fn().mockResolvedValue(undefined)
  const navigate = vi.fn().mockResolvedValue({ focus })
  const externalNavigate = vi.fn()
  const clients = {
    matchAll: vi.fn().mockResolvedValue([
      { url: 'https://external.test/notebook/?page=app', navigate: externalNavigate },
      { url: scope + 'index.html?page=app&view=students', navigate },
    ]),
    openWindow: vi.fn().mockResolvedValue(undefined),
  }
  const { click } = await worker(clients)
  const close = vi.fn()
  const waitUntil = vi.fn()
  click({ notification: { tag: 'another-feature', close }, waitUntil })
  expect(close).not.toHaveBeenCalled()
  click({ notification: { tag, close, data: { courseId, groupId: 'announcements' } }, waitUntil })
  expect(waitUntil).not.toHaveBeenCalled()
  click({
    notification: { tag, close, data: { courseId, groupId, url: 'https://external.test' } },
    waitUntil,
  })
  await waitUntil.mock.calls[0][0]
  expect(navigate).toHaveBeenCalledExactlyOnceWith(url)
  expect(focus).toHaveBeenCalledTimes(1)
  expect(externalNavigate).not.toHaveBeenCalled()
  expect(clients.openWindow).not.toHaveBeenCalled()
})

it('opens one trusted window if the existing notebook goes away', async () => {
  const clients = {
    matchAll: vi
      .fn()
      .mockResolvedValue([
        { url: scope + '?page=app', navigate: vi.fn().mockRejectedValue(new Error('Closed')) },
      ]),
    openWindow: vi.fn().mockResolvedValue(undefined),
  }
  const { click } = await worker(clients)
  const waitUntil = vi.fn()
  click({ notification: { tag, close: vi.fn(), data: { courseId, groupId } }, waitUntil })
  await waitUntil.mock.calls[0][0]
  expect(clients.openWindow).toHaveBeenCalledExactlyOnceWith(url)
})

it('uses the room opt-in contract once, and an aborted permission grant never enrolls a device', async () => {
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: new URL(scope) }))
  const key = Buffer.alloc(65, 4)
  const endpoint = 'https://push.test/device'
  const device = {
    endpoint,
    options: { applicationServerKey: Uint8Array.from(key).buffer },
    toJSON: () => ({ endpoint, keys: { p256dh: 'public-fixture', auth: 'synthetic-fixture' } }),
    unsubscribe: vi.fn().mockResolvedValue(true),
  }
  const fetch = vi.fn<(path: string, init: RequestInit) => Promise<Response>>(
    async (_path, init) => {
      if (!init.body) return Response.json({ publicKey: key.toString('base64url') })
      if (JSON.parse(String(init.body)).action === 'status')
        return Response.json({ subscribed: false })
      return Response.json({ ok: true })
    },
  )
  vi.stubGlobal('fetch', fetch)
  const granted = Promise.withResolvers<typeof device>()
  const subscribe = vi.fn().mockReturnValueOnce(granted.promise)
  const pushManager = {
    getSubscription: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(device),
    subscribe,
  }
  const { createRoomPushPreferences } = await import('../src/messaging/roomPush')
  const open = (signal: AbortSignal) =>
    createRoomPushPreferences({
      userId: 'synthetic-user',
      signal,
      language: 'ar',
      pushManager,
      permission: () => 'granted',
    })
  const first = new AbortController()
  const previous = open(first.signal)
  await expect(previous.refresh()).resolves.toMatchObject({ kind: 'off' })
  expect(subscribe).not.toHaveBeenCalled()
  const pending = previous.toggle()
  expect(subscribe).toHaveBeenCalledTimes(1)
  first.abort()
  granted.resolve(device)
  await pending
  expect(fetch.mock.calls.filter(([, request]) => request.method === 'POST')).toEqual([])

  const next = new AbortController()
  const current = open(next.signal)
  await expect(current.refresh()).resolves.toMatchObject({ kind: 'off' })
  const enabling = current.toggle()
  await current.toggle()
  await expect(enabling).resolves.toMatchObject({ kind: 'on', busy: false })
  await expect(current.toggle()).resolves.toMatchObject({ kind: 'off', busy: false })
  const writes = fetch.mock.calls.filter(([, request]) => request.method === 'POST')
  expect(writes.map(([path]) => path)).toEqual([
    '/api/messages/push',
    '/api/messages/push',
    '/api/messages/push',
  ])
  expect(writes.map(([, request]) => JSON.parse(String(request.body)))).toEqual([
    { action: 'status', endpoint },
    { action: 'subscribe', subscription: device.toJSON(), locale: 'ar' },
    { action: 'unsubscribe', endpoint },
  ])
  expect(subscribe).toHaveBeenCalledTimes(1)
  expect(device.unsubscribe).toHaveBeenCalledTimes(1)
  next.abort()
})
