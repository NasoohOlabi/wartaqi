import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'

const userId = 'c03e5f91-8ad1-407c-a12d-8a3d8afc2e09'
const studentId = 'f7d8a359-cc44-4c28-9c52-5cc6d0960762'
const courseId = 'af1099d5-0a6e-4be6-8976-cf18875763f2'
const groupId = 'ee01b079-f81b-4c8d-b55d-346591bd450b'
const now = '2026-12-06T14:00:00.000Z'
const groupTitle = 'Group A'
const learner = 'Synthetic learner'
const app = '/?page=app'
const inbox = `${app}&view=messages`
const room = `${inbox}&messageCourse=${courseId}&messageGroup=${groupId}`
const postBody = z.object({
  id: z.uuid(),
  body: z.string(),
  courseId: z.uuid(),
  groupId: z.string(),
})

function message(sequence: number, body: string, mine = false, id: string = randomUUID()) {
  return {
    id,
    sequence,
    senderName: mine ? learner : 'Synthetic teacher',
    body,
    createdAt: now,
    mine,
  }
}

async function mockMessaging(page: Page, publicKey: string | null = null) {
  const posts: z.infer<typeof postBody>[] = []
  const pushActions: string[] = []
  const group = [message(1, 'Earlier message'), message(2, 'Recent message')]
  const news = message(7, 'Course news')
  let canRead = true
  let loseReply = true
  let subscribed = false
  let disconnected = false
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    if (pathname.startsWith('/api/auth/')) {
      return route.fulfill({
        json: {
          user: {
            id: userId,
            name: learner,
            email: 'learner@example.test',
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
          },
          session: {
            id: 'synthetic-session',
            userId,
            token: 'opaque-session',
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            createdAt: now,
            updatedAt: now,
          },
        },
      })
    }
    if (pathname === '/api/me')
      return route.fulfill({
        json: {
          account: {
            role: 'student',
            id: studentId,
            name: learner,
            canRead: true,
            canWrite: false,
            expiresAt: null,
          },
        },
      })
    if (pathname === '/api/device-accounts') return route.fulfill({ json: { accounts: [] } })
    if (pathname === '/api/student/attendance')
      return route.fulfill({
        json: { student: { studentId, name: learner, group: '' }, attendance: [] },
      })
    if (pathname === '/api/messages/rooms') {
      expect(request.headers()['x-user-id']).toBe(userId)
      const base = { courseId, courseName: 'Synthetic course' }
      const rooms = [
        { ...base, groupId: 'announcements', groupName: null, canPost: false },
        ...(canRead ? [{ ...base, groupId, groupName: groupTitle, canPost: true }] : []),
      ]
      return route.fulfill({ json: { rooms } })
    }
    if (pathname === '/api/messages/push') {
      if (request.method() === 'GET') return route.fulfill({ json: { publicKey } })
      const { action } = z
        .object({ action: z.enum(['subscribe', 'unsubscribe', 'status']) })
        .parse(request.postDataJSON())
      pushActions.push(action)
      if (action === 'status') return route.fulfill({ json: { subscribed } })
      subscribed = action === 'subscribe'
      return route.fulfill({ json: { ok: true } })
    }
    if (pathname === '/api/messages/send') {
      const post = postBody.parse(request.postDataJSON())
      posts.push(post)
      const saved = group.find(({ id }) => id === post.id) ?? message(4, post.body, true, post.id)
      if (!group.includes(saved)) group.push(saved)
      if (loseReply) {
        loseReply = false
        return route.abort('failed')
      }
      return route.fulfill({ json: { message: saved } })
    }
    if (pathname === '/api/messages/history') {
      if (searchParams.get('wait') === '1') await delay(350)
      if (disconnected) return route.abort('internetdisconnected')
      if (searchParams.get('groupId') === 'announcements') {
        const messages = searchParams.has('after') ? [] : [news]
        return route.fulfill({ json: { messages, hasMore: false } })
      }
      if (!canRead) return route.fulfill({ status: 403, json: { error: 'Forbidden' } })
      const before = searchParams.get('before')
      const after = searchParams.get('after')
      const messages = before
        ? group.filter(({ sequence }) => sequence < Number(before))
        : after
          ? group.filter(
              ({ sequence }) => sequence > Number(after) && (posts.length !== 1 || sequence < 4),
            )
          : group.slice(1)
      return route.fulfill({ json: { messages, hasMore: before === null && after === null } })
    }
    return route.fulfill({ status: 404 })
  })
  return {
    posts,
    pushActions,
    setDisconnected: (value: boolean) => {
      disconnected = value
    },
    incoming: () => group.push(message(3, 'New live message')),
    withdraw: () => {
      canRead = false
    },
  }
}

test('student can read announcements, chat, retry a send and lose withdrawn access', async ({
  page,
}) => {
  const fixture = await mockMessaging(page)
  await page.goto(app)
  await page.getByRole('link', { name: 'Messages', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Messages', exact: true })).toBeVisible()
  await page.getByRole('button', { name: /Announcements/ }).click()
  await expect(page.getByText('Course news')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0)
  await page.goBack()

  await page.getByRole('button', { name: new RegExp(groupTitle) }).click()
  await expect(page).toHaveURL(new RegExp(`messageGroup=${groupId}`))
  await expect(page.getByText('Recent message')).toBeVisible()
  await page.getByRole('button', { name: 'Load earlier messages' }).click()
  await expect(page.getByText('Earlier message')).toBeVisible()
  fixture.incoming()
  await expect(page.getByText('New live message')).toBeVisible()
  const text = '<strong>Synthetic message</strong>'
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => fixture.posts.length).toBe(1)
  await expect(page.getByRole('alert')).toContainText('Could not confirm delivery')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(() => fixture.posts.length).toBe(2)
  expect(fixture.posts[0]).toEqual(fixture.posts[1])
  await expect(page.getByText(text, { exact: true })).toHaveCount(1)
  await expect(page.locator('strong', { hasText: 'Synthetic message' })).toHaveCount(0)
  fixture.withdraw()
  await expect(page.getByText('Recent message')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveCount(0)
})

test('notification opt-in and opt-out follow the user action', async ({ page }) => {
  const key = Buffer.alloc(65, 4)
  const fixture = await mockMessaging(page, key.toString('base64url'))
  await page.addInitScript(() => {
    let subscription: object | null = null
    Object.defineProperty(Notification, 'permission', { value: 'granted' })
    Object.defineProperty(PushManager.prototype, 'getSubscription', {
      value: async () => subscription,
    })
    Object.defineProperty(PushManager.prototype, 'subscribe', {
      value: async (options: PushSubscriptionOptionsInit) => {
        if (!navigator.userActivation.isActive || !options.userVisibleOnly)
          throw new Error('Expected a user-visible subscription initiated by the user')
        const existing = {
          endpoint: 'https://fcm.googleapis.com/fcm/send/browser-fixture',
          keys: { p256dh: 'synthetic-browser-key', auth: 'synthetic-browser-secret' },
        }
        subscription = {
          endpoint: existing.endpoint,
          options,
          toJSON: () => existing,
          unsubscribe: async () => {
            subscription = null
            return true
          },
        }
        return subscription
      },
    })
  })
  await page.goto(inbox)
  const enable = page.getByRole('button', { name: 'Enable notifications' })
  await expect(enable).toBeVisible()
  expect(fixture.pushActions).toEqual([])
  await enable.click()
  const disable = page.getByRole('button', { name: 'Disable notifications' })
  await expect(disable).toBeVisible()
  await disable.click()
  await expect(enable).toBeVisible()
  expect(fixture.pushActions).toEqual(['subscribe', 'unsubscribe'])
})

test('Arabic chat deep link stays within the page at the project width', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  await mockMessaging(page)
  await page.goto(room)
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await expect(page.getByRole('heading', { name: groupTitle })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'الرسالة' })).toBeVisible()
  const send = page.getByRole('button', { name: 'إرسال', exact: true })
  await expect(send).toBeVisible()
  const box = await send.boundingBox()
  expect(box?.width).toBeGreaterThanOrEqual(44)
  expect(box?.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
})

test('chat catches up after reconnect without queuing a send', async ({ page, context }) => {
  const fixture = await mockMessaging(page)
  await page.goto(room)
  await expect(page.getByText('Recent message')).toBeVisible()
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Unsent offline message')
  fixture.setDisconnected(true)
  await context.setOffline(true)
  try {
    await expect(page.getByText('Connect to Wartaq to open messages.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveCount(0)
    await expect(page.getByText('Recent message')).toHaveCount(0)
    fixture.incoming()
    await expect(page.getByText('New live message')).toHaveCount(0)
    const cachedPaths = await page.evaluate(async () =>
      (
        await Promise.all(
          (await caches.keys()).map(async (key) =>
            (await (await caches.open(key)).keys()).map((request) => new URL(request.url).pathname),
          ),
        )
      ).flat(),
    )
    expect(cachedPaths.some((path) => path.startsWith('/api/messages/'))).toBe(false)
  } finally {
    fixture.setDisconnected(false)
    await context.setOffline(false)
  }
  await expect(page.getByText('New live message')).toBeVisible()
  expect(fixture.posts).toHaveLength(0)
})

test('service worker shows a generic notification and validates its conversation link', async ({
  page,
  context,
}) => {
  await mockMessaging(page)
  await page.goto(inbox)
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  const worker = context.serviceWorkers()[0]
  if (!worker) throw new Error('Expected the application service worker')
  const events = await worker.evaluate(
    async ({ courseId, groupId }) => {
      const scope: object = globalThis
      if (!('registration' in scope) || !('clients' in scope))
        throw new Error('Missing service worker APIs')
      const { registration, clients } = scope
      if (
        !registration ||
        typeof registration !== 'object' ||
        !clients ||
        typeof clients !== 'object'
      )
        throw new Error('Missing notification APIs')
      const notifications: { title: string; options: NotificationOptions }[] = []
      const navigations: string[] = []
      Object.defineProperty(registration, 'showNotification', {
        value: async (title: string, options: NotificationOptions) => {
          notifications.push({ title, options })
        },
      })
      Object.defineProperty(clients, 'matchAll', { value: async () => [] })
      Object.defineProperty(clients, 'openWindow', {
        value: async (url: string) => {
          navigations.push(String(url))
        },
      })
      async function dispatch(type: string, fields: object) {
        let work = Promise.resolve()
        globalThis.dispatchEvent(
          Object.assign(new Event(type), fields, {
            waitUntil: (promise: Promise<void>) => {
              work = promise
            },
          }),
        )
        await work
      }
      const data = { courseId, groupId }
      const title = 'Wartaq'
      const body = 'New course message'
      await dispatch('push', { data: { json: () => ({ ...data, title, body }) } })
      await dispatch('push', {
        data: { json: () => ({ courseId: 'https://other.invalid', groupId, title, body }) },
      })
      const notification = notifications[0]?.options
      await dispatch('notificationclick', { notification: { ...notification, close() {} } })
      await dispatch('notificationclick', {
        notification: {
          tag: 'wartaq-messages:synthetic',
          data: { ...data, groupId: 'https://other.invalid' },
          close() {},
        },
      })
      return { notifications, navigations }
    },
    { courseId, groupId },
  )
  expect(events.notifications).toHaveLength(1)
  expect(events.notifications[0]).toMatchObject({
    title: 'Wartaq',
    options: { body: 'New course message', data: { courseId, groupId } },
  })
  expect(events.navigations).toHaveLength(1)
  const link = new URL(events.navigations[0], page.url())
  expect(link.origin).toBe(new URL(page.url()).origin)
  expect(link.pathname + link.search).toBe(room)
})
