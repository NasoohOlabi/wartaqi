import { expect, test, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { type ChatMessage, pollDraftSchema } from '../src/messaging/contracts'
import { expectMobileBack } from './headerLayout'
import { chatFixture } from './assistantHistory'
import { mockSyntheticNotebook } from './syntheticNotebook'
import { expectIconOnlyAction } from './recordActions'
import { expectComposerAboveKeyboard, mockChatViewport } from './chatViewport'

const userId = 'c03e5f91-8ad1-407c-a12d-8a3d8afc2e09'
const studentId = 'f7d8a359-cc44-4c28-9c52-5cc6d0960762'
const courseId = 'af1099d5-0a6e-4be6-8976-cf18875763f2'
const groupId = 'ee01b079-f81b-4c8d-b55d-346591bd450b'
const archivedCourseId = '2ff9012b-6e8f-422b-9cf5-d3131b64d541'
const peerId = '334f0dbc-6edf-48bd-88e8-bf1ce629a82c'
const studentPeerId = 'c0e0e9ca-6a45-4aba-8e61-505b7b755874'
const newPeerId = 'ed3dbaf6-80dc-4da7-a0fe-20de2140f80c'
const newContact = 'New contact'
const anotherTeacherId = '9b738c61-7ff8-447f-9fee-1a601b91aa17'
const now = '2026-12-06T14:00:00.000Z'
const groupTitle = 'Group A'
const groupMembers = [
  'Adnan Saleh',
  'Adnan Saleh',
  'Alaa Ali',
  'Basil Ahmad',
  'Fadi Tawfiq',
  'Hasan Ali',
  'Khaled Hamid',
  'Maher Samir',
  'Mazen Hassan',
  'Omar Tariq',
  'محمود السالم',
  'يوسف الحسن',
]
const learner = 'Synthetic learner'
const app = '/?page=app'
const inbox = `${app}&view=messages`
const newChat = `${inbox}&messageView=new`
const room = `${inbox}&messageCourse=${courseId}&messageGroup=${groupId}`
const postBody = z.object({
  id: z.uuid(),
  body: z.string(),
  courseId: z.uuid(),
  groupId: z.string(),
  poll: pollDraftSchema.optional(),
})
const directPost = z.object({ id: z.uuid(), body: z.string(), peerId: z.uuid() })
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9lHh0AAAAASUVORK5CYII=',
  'base64',
)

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

async function mockMessaging(
  page: Page,
  {
    publicKey = null,
    role = 'student',
  }: { publicKey?: string | null; role?: 'student' | 'teacher' | 'administrator' } = {},
) {
  const posts: z.infer<typeof postBody>[] = []
  const directPosts: z.infer<typeof directPost>[] = []
  const pushActions: string[] = []
  const memberRequests: URLSearchParams[] = []
  const group: ChatMessage[] = [message(1, 'Earlier message'), message(2, 'Recent message')]
  const uploaded = new Map<string, { bytes: Buffer; mimeType: string }>()
  const news = message(7, 'Course news')
  const accountName = role === 'student' ? learner : 'Synthetic sender'
  const directRoom = {
    peerId,
    peerName: role === 'teacher' ? 'أحمد السالم' : 'Synthetic teacher',
    canPost: true,
  }
  const newDirectRoom = { peerId: newPeerId, peerName: newContact, canPost: true }
  const studentDirectRoom = { peerId: studentPeerId, peerName: directRoom.peerName, canPost: true }
  const directRooms = [directRoom, newDirectRoom, studentDirectRoom]
  const directHistory = new Map<string, ChatMessage[]>([
    [peerId, role === 'teacher' ? [] : [message(8, 'Private check-in')]],
    [newPeerId, []],
    [studentPeerId, []],
  ])
  let listedDirect = role === 'teacher' ? [] : [directRoom]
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
            name: accountName,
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
            role,
            id: role === 'student' ? studentId : userId,
            name: accountName,
            canRead: true,
            canWrite: role !== 'student',
            expiresAt: null,
          },
        },
      })
    if (pathname === '/api/device-accounts') return route.fulfill({ json: { accounts: [] } })
    if (pathname === '/api/assistant/fixes') return route.fulfill({ status: 403 })
    if (pathname === '/api/assistant/chats') {
      expect(request.headers()['x-user-id']).toBe(userId)
      expect(request.postDataJSON()).toEqual({ action: 'list' })
      return route.fulfill({ json: { chats: [] } })
    }
    if (pathname === '/api/student/attendance')
      return route.fulfill({
        json: { student: { studentId, name: learner, group: '' }, attendance: [] },
      })
    if (pathname === '/api/messages/rooms') {
      expect(request.headers()['x-user-id']).toBe(userId)
      const base = { courseId, courseName: 'Synthetic course', courseOpen: true }
      const rooms = [
        { ...base, groupId: 'announcements', groupName: null, canPost: false },
        ...(canRead
          ? [
              {
                ...base,
                groupId,
                groupName: groupTitle,
                canPost: true,
                activeStudentCount: groupMembers.length,
              },
            ]
          : []),
        {
          courseId: archivedCourseId,
          courseName: 'Archived course',
          courseOpen: false,
          groupId: 'announcements',
          groupName: null,
          canPost: false,
        },
        {
          courseId: archivedCourseId,
          courseName: 'Archived course',
          courseOpen: false,
          groupId: 'unassigned',
          groupName: null,
          canPost: false,
          activeStudentCount: 0,
        },
      ]
      return route.fulfill({ json: { rooms } })
    }
    if (pathname === '/api/messages/members') {
      expect(request.method()).toBe('GET')
      expect(request.headers()['x-user-id']).toBe(userId)
      memberRequests.push(searchParams)
      const course = searchParams.get('courseId')
      const group = searchParams.get('groupId')
      if (course === archivedCourseId && group === 'unassigned')
        return route.fulfill({ json: { members: [] } })
      if (course === courseId && group === groupId && canRead)
        return route.fulfill({ json: { members: groupMembers } })
      return route.fulfill({ status: 403, json: { error: 'Forbidden' } })
    }
    if (pathname === '/api/messages/direct/contacts') {
      expect(['teacher', 'administrator']).toContain(role)
      expect(request.method()).toBe('GET')
      expect(request.headers()['x-user-id']).toBe(userId)
      return route.fulfill({
        json: {
          rooms: [
            { ...directRoom, peerRole: 'teacher' },
            { ...studentDirectRoom, peerRole: 'student' },
            {
              peerId: anotherTeacherId,
              peerName: 'Lina Faris',
              peerRole: 'teacher',
              canPost: true,
            },
          ],
        },
      })
    }
    if (pathname === '/api/messages/direct/rooms')
      return route.fulfill({ json: { rooms: listedDirect } })
    const contact = directRooms.find(({ peerId }) => peerId === searchParams.get('peerId'))
    if (pathname === '/api/messages/direct/room' && contact)
      return route.fulfill({ json: { room: contact } })
    if (pathname === '/api/messages/direct/history' && contact) {
      const history = directHistory.get(contact.peerId) ?? []
      const after = searchParams.get('after')
      if (searchParams.get('wait') === '1') await delay(350)
      const messages = after ? history.filter(({ sequence }) => sequence > Number(after)) : history
      return route.fulfill({ json: { messages, hasMore: false } })
    }
    if (pathname === '/api/messages/direct/send') {
      const post = directPost.parse(request.postDataJSON())
      const contact = directRooms.find(({ peerId }) => peerId === post.peerId)
      const history = directHistory.get(post.peerId)
      if (!contact || !history) return route.fulfill({ status: 404 })
      directPosts.push(post)
      const saved = {
        ...message(history.length + 8, post.body, true, post.id),
        senderName: accountName,
      }
      history.push(saved)
      listedDirect = [contact, ...listedDirect.filter(({ peerId }) => peerId !== post.peerId)]
      return route.fulfill({ json: { message: saved } })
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
      if (post.poll && !('poll' in saved)) {
        group.push({
          ...saved,
          poll: {
            question: post.body,
            options: post.poll.options.map((label) => ({ label, votes: 0 })),
            canVote: true,
            multiple: post.poll.multiple,
            selected: [],
          },
        })
        return route.fulfill({ json: { message: group.at(-1) } })
      }
      if (!group.includes(saved)) group.push(saved)
      if (loseReply) {
        loseReply = false
        return route.abort('failed')
      }
      return route.fulfill({ json: { message: saved } })
    }
    if (pathname === '/api/messages/vote') {
      const { id, choices } = z
        .object({ id: z.uuid(), choices: z.array(z.int()) })
        .parse(request.postDataJSON())
      const current = group.find((item) => item.id === id)
      if (!current?.poll) return route.fulfill({ status: 404 })
      current.poll.selected = choices
      current.poll.options.forEach((option, index) => {
        option.votes = Number(choices.includes(index))
      })
      return route.fulfill({ json: { poll: current.poll } })
    }
    if (pathname === '/api/messages/poll-voters') {
      const poll = group.find(({ id }) => id === searchParams.get('id'))?.poll
      if (!poll) return route.fulfill({ status: 404 })
      return route.fulfill({
        json: {
          options: poll.options.map(({ label }, index) => ({
            label,
            voters: poll.selected.includes(index) ? [learner] : [],
          })),
        },
      })
    }
    if (pathname === '/api/messages/media' && request.method() === 'POST') {
      const payload = request.postDataBuffer()
      if (!payload) throw new Error('Expected multipart bytes')
      const form = await new Response(new Uint8Array(payload), {
        headers: { 'content-type': request.headers()['content-type'] },
      }).formData()
      const meta = postBody
        .extend({ kind: z.enum(['image', 'video', 'voice']) })
        .parse(JSON.parse(z.string().parse(form.get('metadata'))))
      const file = form.get('file')
      if (!(file instanceof File)) throw new Error('Expected an uploaded attachment')
      const bytes = Buffer.from(await file.arrayBuffer())
      uploaded.set(meta.id, { bytes, mimeType: file.type })
      const saved = {
        ...message(group.length + 3, meta.body, true, meta.id),
        attachment: {
          kind: meta.kind,
          filename: file.name,
          mimeType: file.type,
          bytes: bytes.length,
        },
      }
      group.push(saved)
      return route.fulfill({ json: { message: saved } })
    }
    if (pathname.startsWith('/api/messages/media/')) {
      const file = uploaded.get(pathname.split('/').at(-1) ?? '')
      if (!file) return route.fulfill({ status: 404 })
      return route.fulfill({ body: file.bytes, contentType: file.mimeType })
    }
    if (pathname === '/api/messages/history') {
      if (searchParams.get('wait') === '1') await delay(350)
      if (disconnected) return route.abort('internetdisconnected')
      if (searchParams.get('courseId') === archivedCourseId)
        return route.fulfill({
          json: {
            messages: searchParams.has('after') ? [] : [message(6, 'Saved archive news')],
            hasMore: false,
          },
        })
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
      const polls = searchParams.get('polls')?.split(',') ?? []
      const pollUpdates = group.flatMap(({ id, poll }) =>
        poll && polls.includes(id) ? [{ id, poll }] : [],
      )
      return route.fulfill({
        json: { messages, hasMore: before === null && after === null, pollUpdates },
      })
    }
    return route.fulfill({ status: 404 })
  })
  return {
    posts,
    directPosts,
    pushActions,
    memberRequests,
    uploaded,
    setDisconnected: (value: boolean) => {
      disconnected = value
    },
    incoming: () => group.push(message(3, 'New live message')),
    withdraw: () => {
      canRead = false
    },
  }
}

for (const language of ['en', 'ar']) {
  test(`Messages opens private assistant chats and searches human conversations in ${language}`, async ({
    page,
    hasTouch,
  }, testInfo) => {
    const ar = language === 'ar'
    const width = hasTouch ? 320 : 1280
    const fixture = await mockMessaging(page, {
      role: 'administrator',
      publicKey: Buffer.alloc(65, 4).toString('base64url'),
    })
    const saved = chatFixture(ar)
    const activeCourse = ar ? 'دورة التجويد ٦' : 'Recitation 6'
    const groups = ar
      ? ['مجموعة الفجر', 'مجموعة الضحى', 'مجموعة العصر', 'مجموعة المساء']
      : ['Dawn group', 'Morning group', 'Afternoon group', 'Evening group']
    const course = { courseId, courseName: activeCourse, courseOpen: true, canPost: true }
    await page.route('**/api/messages/rooms', (route) =>
      route.fulfill({
        json: {
          rooms: [
            { ...course, groupId: 'announcements', groupName: null },
            ...groups.map((groupName) => ({
              ...course,
              groupId: randomUUID(),
              groupName,
              activeStudentCount: 6,
            })),
            {
              ...course,
              courseId: archivedCourseId,
              courseName: 'Archived course',
              courseOpen: false,
              canPost: false,
              groupId: 'announcements',
              groupName: null,
            },
          ],
        },
      }),
    )
    const operations: string[] = []
    await page.route(/\/api\/assistant(?:\/chats)?$/, async (route) => {
      const request = route.request()
      expect(request.headers()['x-user-id']).toBe(userId)
      expect(request.method()).toBe('POST')
      const input = request.postDataJSON()
      operations.push(input.action)
      if (input.action === 'ask') {
        expect(input.revision).toBe(0)
        expect(saved.records.has(input.conversationId)).toBe(false)
        expect(input.question).toBe('Private question')
        return route.fulfill({ json: { kind: 'answer', text: 'Private response' } })
      }
      return saved.history(route)
    })
    await page.addInitScript((value) => {
      localStorage.setItem('halaqa-language-preference', value)
      localStorage.setItem('halaqa-theme', 'system')
      Object.defineProperty(Notification, 'permission', { value: 'granted' })
      Object.defineProperty(PushManager.prototype, 'getSubscription', { value: async () => null })
    }, language)
    await page.emulateMedia({ colorScheme: ar ? 'light' : 'dark' })
    await page.setViewportSize({ width, height: 820 })
    await page.goto(inbox)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const resume = button(ar ? 'فتح مساعد الموقع' : 'Open site assistant')
    const fresh = button(ar ? 'محادثة جديدة مع المساعد' : 'New assistant chat')
    const history = button(ar ? 'سجل محادثات المساعد' : 'Assistant chat history')
    const search = page.getByRole('searchbox', {
      name: ar ? 'البحث في المحادثات' : 'Search conversations',
    })
    const view = page.getByRole('dialog', { name: ar ? 'مساعد الموقع' : 'Site assistant' })
    const log = view.getByRole('log')
    const checkWidth = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    }
    await expect(button('Synthetic teacher')).toBeVisible()
    await expect(button(ar ? 'مساعد الموقع' : 'Site assistant')).toHaveCount(0)
    await expect(search).toHaveCSS('direction', ar ? 'rtl' : 'ltr')
    await expect(page.getByText(saved.recent, { exact: true })).toBeVisible()
    await expect(page.getByText(saved.older, { exact: true })).toHaveCount(0)
    for (const action of [resume, fresh, history]) {
      await expect(action).toBeInViewport()
      const box = await action.boundingBox()
      expect(box?.width).toBeGreaterThanOrEqual(44)
      expect(box?.height).toBeGreaterThanOrEqual(44)
    }
    expect(operations.every((action) => action === 'list')).toBe(true)
    await checkWidth()
    await page.screenshot({ path: testInfo.outputPath(`inbox-${language}.png`), scale: 'css' })
    if (hasTouch) {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.screenshot({
        path: testInfo.outputPath(`inbox-390-${language}.png`),
        scale: 'css',
      })
      await page.setViewportSize({ width, height: 820 })
    }
    await resume.click()
    await expect(log).toContainText(saved.recent)
    await expect(
      view.getByRole('button', { name: ar ? 'تأكيد التغيير' : 'Confirm change' }),
    ).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(view).toHaveCount(0)
    await history.click()
    await expect(view.getByRole('button', { name: saved.older, exact: true })).toBeVisible()
    expect(operations.filter((action) => action === 'open')).toHaveLength(1)
    await view.getByRole('button', { name: saved.older, exact: true }).click()
    await expect(log).toContainText(saved.response)
    await page.keyboard.press('Escape')
    await expect(view).toHaveCount(0)
    await fresh.click()
    const input = view.getByLabel(ar ? 'سؤالك' : 'Your question', { exact: true })
    await expect(input).toBeEditable()
    await expect(log).not.toContainText(saved.recent)
    expect(operations.filter((action) => action === 'open')).toHaveLength(2)
    await input.fill('Private question')
    await view.getByRole('button', { name: ar ? 'إرسال السؤال' : 'Send question' }).click()
    await expect(log).toContainText('Private response')
    await page.keyboard.press('Escape')
    await expect(view).toHaveCount(0)
    await expect(page).toHaveURL(inbox)
    await search.fill('zzzzzzzzzz')
    await expect(
      page.getByText(ar ? 'لا توجد محادثات مطابقة للبحث.' : 'No conversations match your search.'),
    ).toBeVisible()
    await search.fill('Archived')
    await expect(page.getByRole('heading', { name: 'Archived course' })).toBeVisible()
    await search.fill(groups[1])
    await expect(button(groups[1])).toBeVisible()
    await search.fill('teacher')
    await expect(page.getByRole('heading', { name: activeCourse })).toHaveCount(0)
    await button('Synthetic teacher').click()
    await expect(page.getByText('Private check-in')).toBeVisible()
    await expect(resume).toHaveCount(0)
    expect(new URL(page.url()).searchParams.has('q')).toBe(false)
    await button(ar ? 'رجوع' : 'Back').click()
    await expect(search).toHaveValue('teacher')
    await button(ar ? 'مسح البحث' : 'Clear search').click()
    await expect(search).toHaveValue('')
    await expect(page.getByRole('heading', { name: activeCourse })).toBeVisible()
    expect(fixture.posts).toHaveLength(0)
    expect(fixture.directPosts).toHaveLength(0)
    expect(operations.filter((action) => action === 'ask')).toHaveLength(1)
    await checkWidth()
  })

  test(`course group header opens group info in ${language}`, async ({ page, hasTouch }) => {
    const ar = language === 'ar'
    const width = hasTouch ? 320 : 1280
    const info = ar ? 'معلومات المجموعة' : 'Group info'
    const fixture = await mockMessaging(page)
    await page.addInitScript((value) => {
      localStorage.setItem('halaqa-language-preference', value)
      localStorage.setItem('halaqa-theme', value === 'ar' ? 'dark' : 'light')
    }, language)
    await page.setViewportSize({ width, height: 800 })
    await page.goto(room)

    const trigger = page.getByRole('button', { name: info, exact: true })
    const dialog = page.getByRole('dialog', { name: info })
    const members = dialog.getByRole('list', {
      name: ar ? 'الطلاب المسجّلون' : 'Enrolled students',
    })
    const draft = page.getByRole('textbox', { name: ar ? 'الرسالة' : 'Message', exact: true })
    await draft.fill('Draft before opening group info')
    await expect(trigger).toHaveAttribute('title', info)
    expect(fixture.memberRequests).toHaveLength(0)
    const target = await page.locator('.chat-heading .chat-heading-icon').boundingBox()
    if (!target) throw new Error('Expected the group icon in the header')
    const x = target.x + target.width / 2
    const y = target.y + target.height / 2
    if (hasTouch) await page.touchscreen.tap(x, y)
    else await page.mouse.click(x, y)
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText(groupTitle, { exact: true })).toBeVisible()
    await expect(dialog.getByText('Synthetic course', { exact: true })).toBeVisible()
    await expect(dialog.getByText(ar ? 'مفتوحة' : 'Open', { exact: true })).toBeVisible()
    await expect(
      dialog.getByText(new Intl.NumberFormat(language).format(groupMembers.length)),
    ).toBeVisible()
    await expect(members.getByRole('listitem')).toHaveText(groupMembers)
    expect(fixture.memberRequests[0]?.toString()).toBe(
      new URLSearchParams({ courseId, groupId }).toString(),
    )
    await members.getByRole('listitem').last().scrollIntoViewIfNeeded()
    expect(await dialog.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
      await dialog.evaluate((element) => element.clientWidth),
    )
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    await dialog.getByRole('button', { name: ar ? 'إغلاق' : 'Close' }).click()
    await expect(dialog).toBeHidden()
    await expect(page).toHaveURL(room)
    await expect(draft).toHaveValue('Draft before opening group info')
    await expect(page.getByText('Recent message')).toBeVisible()

    await trigger.focus()
    await page.keyboard.press('Enter')
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()

    await trigger.click()
    await expect(dialog).toBeVisible()
    await expect(members.getByRole('listitem')).toHaveText(groupMembers)
    fixture.withdraw()
    await expect(dialog).toHaveCount(0)
    await expect(trigger).toHaveCount(0)
    await page.getByRole('button', { name: ar ? 'كل المحادثات' : 'All conversations' }).click()
    await expect(page).toHaveURL(inbox)
    await page.getByText(ar ? 'أرشيف الدورات المغلقة' : 'Closed course archive').click()
    const unassigned = ar ? 'بلا معلّم' : 'Unassigned'
    await page.getByRole('button', { name: unassigned, exact: true }).click()
    await trigger.click()
    await expect(dialog.getByText(unassigned, { exact: true })).toBeVisible()
    await expect(dialog.getByText('Archived course', { exact: true })).toBeVisible()
    await expect(dialog.getByText(ar ? 'مغلقة' : 'Closed', { exact: true })).toBeVisible()
    await expect(dialog.getByText(new Intl.NumberFormat(language).format(0))).toBeVisible()
    await expect(
      dialog.getByText(ar ? 'لا يوجد طلاب مسجّلون.' : 'No enrolled students.'),
    ).toBeVisible()
    await expect(members).toHaveCount(0)
    expect(fixture.memberRequests.at(-1)?.toString()).toBe(
      new URLSearchParams({ courseId: archivedCourseId, groupId: 'unassigned' }).toString(),
    )
  })

  test(`inbox orders active courses, direct messages and the closed archive in ${language}`, async ({
    page,
    hasTouch,
  }) => {
    const ar = language === 'ar'
    const fixture = await mockMessaging(page)
    await page.addInitScript(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    await page.setViewportSize({ width: hasTouch ? 320 : 1280, height: 800 })
    await page.goto(inbox)
    const active = page.getByRole('heading', { name: 'Synthetic course' })
    const direct = page.getByRole('heading', { name: ar ? 'الرسائل المباشرة' : 'Direct messages' })
    const archive = page.getByText(ar ? 'أرشيف الدورات المغلقة' : 'Closed course archive', {
      exact: true,
    })
    const closed = page.getByRole('heading', { name: 'Archived course' })
    await expect(active).toBeVisible()
    await expect(direct).toBeVisible()
    await expect(
      page.getByRole('button', { name: ar ? 'محادثة جديدة' : 'New chat', exact: true }),
    ).toHaveCount(0)
    await expect(archive).toBeVisible()
    await expect(closed).toBeHidden()
    const [activeBox, directBox, archiveBox] = await Promise.all([
      active.boundingBox(),
      direct.boundingBox(),
      archive.boundingBox(),
    ])
    expect(activeBox?.y ?? Infinity).toBeLessThan(directBox?.y ?? 0)
    expect(directBox?.y ?? Infinity).toBeLessThan(archiveBox?.y ?? 0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      hasTouch ? 320 : 1280,
    )

    await page.getByRole('button', { name: 'Synthetic teacher' }).click()
    await expect(page).toHaveURL(new RegExp(`messagePeer=${peerId}`))
    await expect(page.getByText('Private check-in')).toBeVisible()
    const groupInfo = page.getByRole('button', { name: ar ? 'معلومات المجموعة' : 'Group info' })
    await expect(groupInfo).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: ar ? 'إضافة مرفق' : 'Add attachment' }),
    ).toHaveCount(0)
    await page
      .getByRole('textbox', { name: ar ? 'الرسالة' : 'Message', exact: true })
      .fill('Private reply')
    await page.getByRole('button', { name: ar ? 'إرسال' : 'Send', exact: true }).click()
    await expect(page.getByText('Private reply', { exact: true })).toBeVisible()
    expect(fixture.directPosts).toMatchObject([{ peerId, body: 'Private reply' }])
    await page.reload()
    await expect(page.getByText('Private reply', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: ar ? 'رجوع' : 'Back', exact: true }).click()
    await expect(closed).toBeHidden()

    await archive.click()
    await expect(closed).toBeVisible()
    await closed
      .locator('..')
      .getByRole('button', { name: ar ? 'الإعلانات' : 'Announcements' })
      .click()
    await expect(page.getByText('Saved archive news')).toBeVisible()
    await expect(groupInfo).toHaveCount(0)
    await expect(
      page.getByRole('textbox', { name: ar ? 'الرسالة' : 'Message', exact: true }),
    ).toHaveCount(0)
  })

  test(`wide chat shows and switches conversations in ${language}`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'Wide desktop layout')
    const ar = language === 'ar'
    const fixture = await mockMessaging(page)
    await page.addInitScript((value) => {
      localStorage.setItem('halaqa-language-preference', value)
      localStorage.setItem('halaqa-theme', value === 'ar' ? 'dark' : 'light')
    }, language)
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`${inbox}&messagePeer=${newPeerId}`)

    const sidebarLabel = ar ? 'المحادثات' : 'Conversations'
    const sidebar = page.getByRole('complementary', { name: sidebarLabel })
    const pane = page.locator('.chat-pane')
    const direct = sidebar.getByRole('region', {
      name: ar ? 'الرسائل المباشرة' : 'Direct messages',
    })
    const newRoom = direct.getByRole('button', { name: newContact })
    const previousRoom = direct.getByRole('button', { name: 'Synthetic teacher' })
    const courseRoom = sidebar.getByRole('button', { name: groupTitle })
    const archive = sidebar.getByText(ar ? 'أرشيف الدورات المغلقة' : 'Closed course archive', {
      exact: true,
    })
    const archivedCourse = sidebar.getByRole('heading', { name: 'Archived course' })
    await expect(sidebar.getByRole('heading', { name: sidebarLabel, level: 2 })).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(newContact)
    await expect(sidebar.getByRole('heading', { name: 'Synthetic course', level: 3 })).toBeVisible()
    await expect(
      sidebar.getByRole('button', { name: ar ? 'الإعلانات' : 'Announcements' }),
    ).toBeVisible()
    await expect(direct.getByRole('button')).toHaveText([newContact, 'Synthetic teacher'])
    await expect(newRoom).toHaveAttribute('aria-current', 'page')
    await expect(newRoom).toHaveCSS(
      'background-color',
      ar ? 'rgb(54, 57, 60)' : 'rgb(217, 238, 238)',
    )
    await expect(archive).toBeVisible()
    await expect(archivedCourse).toBeHidden()
    expect(fixture.directPosts).toHaveLength(0)
    const initialUrl = page.url()
    const historyLength = await page.evaluate(() => history.length)
    await newRoom.click()
    await expect(page).toHaveURL(initialUrl)
    expect(await page.evaluate(() => history.length)).toBe(historyLength)

    for (const width of [1280, 1440]) {
      await page.setViewportSize({ width, height: 800 })
      const [listBox, paneBox] = await Promise.all([sidebar.boundingBox(), pane.boundingBox()])
      if (!listBox || !paneBox) throw new Error('Expected both chat panes to be visible')
      expect(listBox.y).toBe(paneBox.y)
      expect(listBox.height).toBe(paneBox.height)
      if (width === 1440) expect(listBox.width + paneBox.width).toBeGreaterThan(992)
      expect(
        ar ? listBox.x - (paneBox.x + paneBox.width) : paneBox.x - (listBox.x + listBox.width),
      ).toBeGreaterThanOrEqual(0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    }

    await page.setViewportSize({ width: 1440, height: 390 })
    await archive.click()
    await expect(archivedCourse).toBeVisible()
    expect(
      await sidebar.locator('.chat-sidebar-body').evaluate((body) => {
        body.scrollTop = body.scrollHeight
        return body.scrollTop
      }),
    ).toBeGreaterThan(0)
    await page.setViewportSize({ width: 1440, height: 800 })
    await archive.click()

    await pane
      .getByRole('textbox', { name: ar ? 'الرسالة' : 'Message', exact: true })
      .fill('First message to this contact')
    const listEndpoint = '**/api/messages/direct/rooms'
    const reload = Promise.withResolvers<void>()
    await page.route(listEndpoint, async (route) => {
      if (fixture.directPosts.length) await reload.promise
      await route.fallback()
    })
    const requested = page.waitForRequest(listEndpoint)
    const reloaded = page.waitForResponse(listEndpoint)
    try {
      await pane.getByRole('button', { name: ar ? 'إرسال' : 'Send', exact: true }).click()
      await expect(pane.getByRole('log')).toContainText('First message to this contact')
      await requested
      await expect(previousRoom).toBeVisible()
    } finally {
      reload.resolve()
    }
    expect((await reloaded).ok()).toBe(true)
    expect(fixture.directPosts).toMatchObject([{ peerId: newPeerId }])

    await courseRoom.click()
    await expect(pane.getByRole('heading', { level: 1 })).toHaveText(groupTitle)
    await expect(courseRoom).toHaveAttribute('aria-current', 'page')
    await expect(direct.getByRole('button')).toHaveText([newContact, 'Synthetic teacher'])
    await expect(newRoom).not.toHaveAttribute('aria-current', 'page')
    await previousRoom.click()
    await expect(pane.getByRole('heading', { level: 1 })).toHaveText('Synthetic teacher')
    await expect(previousRoom).toHaveAttribute('aria-current', 'page')
    await expect(pane.getByRole('log')).toContainText('Private check-in')
    await pane.getByRole('button', { name: ar ? 'رجوع' : 'Back', exact: true }).click()
    await expect(page).toHaveURL(inbox)
    await expect(sidebar).toHaveCount(0)
    await expect(page.getByRole('button', { name: newContact })).toBeVisible()
  })

  test(`narrow direct chat opens without a conversation list in ${language}`, async ({
    page,
    isMobile,
  }) => {
    test.skip(!isMobile, 'Narrow mobile layout')
    const ar = language === 'ar'
    await mockMessaging(page)
    await page.addInitScript(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    const listRequests: string[] = []
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (path === '/api/messages/rooms' || path === '/api/messages/direct/rooms')
        listRequests.push(path)
    })
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 720 })
      listRequests.length = 0
      await page.goto(`${inbox}&messagePeer=${peerId}`)
      await expect(page.getByRole('log')).toContainText('Private check-in')
      await expect(page.locator('.chat-sidebar')).toHaveCount(0)
      expect(listRequests).toEqual([])
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
      await page.getByRole('button', { name: ar ? 'رجوع' : 'Back', exact: true }).click()
      await expect(page).toHaveURL(inbox)
      await expect(page.getByRole('button', { name: 'Synthetic teacher' })).toBeVisible()
    }
  })

  test(`teacher searches for and messages teachers and students in ${language}`, async ({
    page,
    hasTouch,
  }) => {
    const ar = language === 'ar'
    const width = hasTouch ? 320 : 1280
    const label = ar ? 'محادثة جديدة' : 'New chat'
    const fixture = await mockMessaging(page, {
      role: 'teacher',
      publicKey: Buffer.alloc(65, 4).toString('base64url'),
    })
    await page.addInitScript((value) => {
      localStorage.setItem('halaqa-language-preference', value)
      Object.defineProperty(Notification, 'permission', { value: 'granted' })
      Object.defineProperty(PushManager.prototype, 'getSubscription', { value: async () => null })
    }, language)
    await page.setViewportSize({ width, height: 800 })
    await page.goto(inbox)
    const heading = page.getByRole('heading', { name: ar ? 'الرسائل' : 'Messages', exact: true })
    const start = page.getByRole('button', { name: label, exact: true })
    await expect(
      page.getByRole('button', { name: ar ? 'تفعيل الإشعارات' : 'Enable notifications' }),
    ).toBeVisible()
    await expect(
      page.getByText(ar ? 'لا توجد رسائل مباشرة بعد.' : 'No direct messages yet.'),
    ).toBeVisible()
    await expect(start).toBeVisible()
    await expect(start).toHaveAttribute('title', label)
    const [headingBox, startBox] = await Promise.all([heading.boundingBox(), start.boundingBox()])
    expect(startBox?.width).toBeGreaterThanOrEqual(44)
    expect(startBox?.height).toBeGreaterThanOrEqual(44)
    expect(startBox?.y ?? Infinity).toBeLessThanOrEqual(headingBox?.y ?? 0)
    expect((startBox?.y ?? 0) + (startBox?.height ?? 0)).toBeGreaterThan(headingBox?.y ?? Infinity)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )

    await start.click()
    await expect(page).toHaveURL(newChat)
    const pickerHeading = page.getByRole('heading', { name: label, exact: true })
    await expect(pickerHeading).toBeVisible()
    await expect(start).toHaveCount(0)
    const search = page.getByRole('searchbox', { name: ar ? 'البحث بالاسم' : 'Search by name' })
    const teacherContact = page.getByRole('button', {
      name: ar ? 'أحمد السالم معلّم' : 'أحمد السالم Teacher',
      exact: true,
    })
    const studentContact = page.getByRole('button', {
      name: ar ? 'أحمد السالم طالب' : 'أحمد السالم Student',
      exact: true,
    })
    const anotherTeacher = page.getByRole('button', {
      name: ar ? 'Lina Faris معلّم' : 'Lina Faris Teacher',
      exact: true,
    })
    await expect(anotherTeacher).toBeVisible()
    await search.fill('zzzz')
    await expect(
      page.getByText(ar ? 'لا توجد جهات اتصال مطابقة للبحث.' : 'No contacts match your search.'),
    ).toBeVisible()
    await search.fill('احمد السالم')
    await expect(anotherTeacher).toHaveCount(0)
    await expect(teacherContact).toBeVisible()
    await expect(studentContact).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )

    const backLabel = ar ? 'رجوع' : 'Back'
    const back = page.getByRole('button', { name: backLabel, exact: true })
    if (hasTouch) {
      await expectMobileBack(page, backLabel)
      await expect(back).toHaveText('')
      await page.setViewportSize({ width: 800, height: 360 })
    }
    await expect(back).toHaveCount(1)
    await expect(back).toHaveText('')
    await expect(back).toHaveAttribute('title', backLabel)
    await expect(back).toBeInViewport({ ratio: 1 })
    await expect(back.locator('svg')).toHaveCSS(
      'transform',
      ar ? 'matrix(-1, 0, 0, 1, 0, 0)' : 'none',
    )
    const [target, title] = await Promise.all([back.boundingBox(), pickerHeading.boundingBox()])
    if (!target || !title) throw new Error('Missing New Chat header geometry')
    expect(target.height).toBeGreaterThanOrEqual(44)
    expect(target.width).toBeGreaterThanOrEqual(44)
    expect(
      Math.abs(target.y + target.height / 2 - (title.y + title.height / 2)),
    ).toBeLessThanOrEqual(1)
    const gap = ar ? target.x - (title.x + title.width) : title.x - (target.x + target.width)
    expect(gap).toBeGreaterThanOrEqual(0)
    expect(gap).toBeLessThanOrEqual(16)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (hasTouch) await page.setViewportSize({ width, height: 800 })

    const body = page.getByRole('textbox', { name: ar ? 'الرسالة' : 'Message', exact: true })
    const text = 'Private message to a teacher'
    await teacherContact.click()
    await expect(page).toHaveURL(new RegExp(`messagePeer=${peerId}$`))
    await expect(page.getByRole('heading', { name: 'أحمد السالم', exact: true })).toBeVisible()
    await body.fill(text)
    await back.click()
    await expect(search).toHaveValue('احمد السالم')
    await page.goForward()
    await expect(body).toHaveValue(text)
    await page.getByRole('button', { name: ar ? 'إرسال' : 'Send', exact: true }).click()
    await expect(page.getByText(text, { exact: true })).toBeVisible()
    expect(fixture.directPosts).toMatchObject([{ peerId, body: text }])

    await page.goBack()
    await expect(search).toBeVisible()
    await back.click()
    await expect(page).toHaveURL(inbox)
    await expect(heading).toBeVisible()
    await page.getByRole('button', { name: 'أحمد السالم', exact: true }).click()
    await expect(page.getByText(text, { exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByText(text, { exact: true })).toBeVisible()

    await page.goto(inbox)
    await start.click()
    await search.fill('احمد السالم')
    await studentContact.click()
    await expect(page).toHaveURL(new RegExp(`messagePeer=${studentPeerId}$`))
    await body.fill('Private message to a student')
    await page.getByRole('button', { name: ar ? 'إرسال' : 'Send', exact: true }).click()
    await expect(page.getByText('Private message to a student', { exact: true })).toBeVisible()
    expect(fixture.directPosts).toMatchObject([
      { peerId, body: text },
      { peerId: studentPeerId, body: 'Private message to a student' },
    ])
  })
}

test('administrator can find teachers and students in the contact picker', async ({ page }) => {
  await mockMessaging(page, { role: 'administrator' })
  await page.goto(inbox)
  await page.getByRole('button', { name: 'New chat', exact: true }).click()
  await expect(page).toHaveURL(newChat)
  await expect(page.getByRole('heading', { name: 'New chat', exact: true })).toBeVisible()
  const contacts = page.getByRole('region', { name: 'Contacts', exact: true })
  await expect(contacts.getByRole('button', { name: 'Synthetic teacher Teacher' })).toBeVisible()
  await expect(contacts.getByRole('button', { name: 'Synthetic teacher Student' })).toBeVisible()
  await page.getByRole('searchbox', { name: 'Search by name' }).fill('Lina Frais')
  await expect(contacts.getByRole('button')).toHaveCount(1)
  await expect(contacts.getByRole('button', { name: 'Lina Faris Teacher' })).toBeVisible()
})

test('contact picker reports loading, allows retry, and shows an empty directory', async ({
  page,
}) => {
  await mockMessaging(page, { role: 'teacher' })
  let releaseFailure = () => {}
  const firstResponse = new Promise<void>((resolve) => {
    releaseFailure = resolve
  })
  let retry = false
  await page.route('**/api/messages/direct/contacts', async (route) => {
    if (retry) return route.fulfill({ json: { rooms: [] } })
    await firstResponse
    return route.fulfill({ status: 503 })
  })
  await page.goto(newChat)
  await expect(page.getByText('Loading contacts…')).toBeVisible()
  releaseFailure()
  await expect(page.getByRole('alert')).toHaveText('Could not load contacts.')
  retry = true
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page.getByText('No contacts are available.')).toBeVisible()
})

test('only an eligible student profile offers the direct message icon', async ({
  page,
  isMobile,
}) => {
  const [linkedStudent, unlinkedStudent] = await mockSyntheticNotebook(page, {
    names: ['Linked learner', 'Unlinked learner'],
  })
  const directRoom = { peerId, peerName: 'Linked learner', canPost: true }
  const sent: ChatMessage[] = []
  let coursesAvailable = false
  await page.route('**/api/messages/rooms', (route) =>
    coursesAvailable ? route.fulfill({ json: { rooms: [] } }) : route.fulfill({ status: 503 }),
  )
  await page.route('**/api/messages/direct/**', (route) => {
    const { pathname, searchParams } = new URL(route.request().url())
    if (pathname.endsWith('/target'))
      return route.fulfill({
        json: {
          room: searchParams.get('studentId') === linkedStudent.studentId ? directRoom : null,
        },
      })
    if (pathname.endsWith('/room') && searchParams.get('peerId') === peerId)
      return route.fulfill({ json: { room: directRoom } })
    if (pathname.endsWith('/history') && searchParams.get('peerId') === peerId) {
      const after = searchParams.get('after')
      const messages = after ? sent.filter(({ sequence }) => sequence > Number(after)) : sent
      return delay(150).then(() => route.fulfill({ json: { messages, hasMore: false } }))
    }
    if (pathname.endsWith('/send')) {
      const post = directPost.parse(route.request().postDataJSON())
      expect(post.peerId).toBe(peerId)
      const saved = { ...message(1, post.body, true, post.id), senderName: 'Synthetic User' }
      sent.push(saved)
      return route.fulfill({ json: { message: saved } })
    }
    return route.fulfill({ status: 404 })
  })
  await page.goto(`${app}&tab=roster`)
  const icon = page.getByRole('button', { name: 'Send direct message', exact: true })
  const copy = page.getByRole('button', { name: 'Copy link', exact: true })
  const openStudent = (name: string) =>
    page.getByRole('button', { name: new RegExp(`^(Open student: )?${name}$`) }).click()
  await expect(icon).toHaveCount(0)
  const unlinked = page.waitForResponse(
    `**/api/messages/direct/target?studentId=${unlinkedStudent.studentId}`,
  )
  await openStudent(unlinkedStudent.name)
  expect((await unlinked).ok()).toBe(true)
  await expect(icon).toHaveCount(0)
  await expect(copy).toHaveCount(1)
  await page.goBack()
  await openStudent(linkedStudent.name)
  await expect(icon).toBeVisible()
  await expect(copy).toHaveCount(1)
  await expect(icon).toHaveAttribute('title', 'Send direct message')
  const target = await icon.boundingBox()
  expect(target?.width).toBeGreaterThanOrEqual(44)
  expect(target?.height).toBeGreaterThanOrEqual(44)
  const profile = page.url()
  await icon.click()
  await expect(page.getByRole('heading', { name: 'Linked learner' })).toBeVisible()
  await expect(copy).toHaveCount(0)
  const sidebar = page.getByRole('complementary', { name: 'Conversations' })
  if (!isMobile) {
    const failed = sidebar.getByRole('status').filter({ hasText: 'Could not load conversations.' })
    await expect(failed).toBeVisible()
    await expect(sidebar.getByRole('status')).toContainText([
      'Could not load conversations.',
      'Could not load direct messages.',
    ])
    await expect(sidebar.getByRole('alert')).toHaveCount(0)
    await expect(sidebar.getByRole('button', { name: 'Linked learner' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    coursesAvailable = true
    await failed.locator('..').getByRole('button', { name: 'Try again' }).click()
    await expect(sidebar.getByRole('status')).toHaveText(['Could not load direct messages.'])
  }
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('First private message')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.getByText('First private message', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page).toHaveURL(profile)
  await expect(icon).toBeVisible()
  await expect(copy).toHaveCount(1)
})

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
  const fixture = await mockMessaging(page, { publicKey: key.toString('base64url') })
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

test('Arabic chat deep link stays within the page at the project width', async ({
  page,
  isMobile,
}) => {
  if (isMobile) await mockChatViewport(page)
  await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  await mockMessaging(page)
  await page.goto(room)
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await expect(page.getByRole('heading', { name: groupTitle })).toBeVisible()
  const field = page.getByRole('textbox', { name: 'الرسالة' })
  await expect(field).toBeVisible()
  const send = page.getByRole('button', { name: 'إرسال', exact: true })
  await expectIconOnlyAction(send, 'إرسال', 'send-horizontal')
  if (isMobile) {
    await field.fill('مسودة رسالة')
    await expectComposerAboveKeyboard(page, field, send)
    await expect(field).toHaveValue('مسودة رسالة')
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
})

test('chat creates a poll, updates the vote and sends a photo', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 })
  const fixture = await mockMessaging(page)
  await page.goto(room)
  const attachments = page.getByLabel('Add attachment', { exact: true })
  const log = page.getByRole('log')
  await expect(log.getByText('Recent message')).toBeVisible()
  const composer = await attachments.boundingBox()
  const viewport = page.viewportSize()
  if (!composer || !viewport) throw new Error('Expected the composer inside the viewport')
  expect(composer.y).toBeGreaterThan(viewport.height / 2)
  expect(composer.y + composer.height).toBeLessThanOrEqual(viewport.height)
  await attachments.click()
  await page.getByRole('button', { name: 'Create poll' }).click()
  await page.getByRole('textbox', { name: 'Poll question' }).fill('When should we meet?')
  await page.getByRole('textbox', { name: 'Option 1' }).fill('Monday')
  await page.getByRole('textbox', { name: 'Option 2' }).fill('Tuesday')
  await page.getByRole('checkbox', { name: 'Allow multiple answers' }).check()
  await page.getByRole('button', { name: 'Post poll' }).click()
  await expect(log.getByText('When should we meet?')).toBeVisible()
  await log.getByRole('checkbox', { name: /Monday/ }).check()
  await log.getByRole('checkbox', { name: /Tuesday/ }).check()
  await log.getByRole('button', { name: 'Vote', exact: true }).click()
  await expect(log.getByRole('button', { name: 'Remove vote' })).toBeVisible()
  await log.getByRole('button', { name: 'View votes' }).click()
  const votes = page.getByRole('dialog', { name: 'Poll votes' })
  await expect(votes.getByText(learner, { exact: true })).toHaveCount(2)
  await votes.getByRole('button', { name: 'Close' }).click()

  await attachments.click()
  const picker = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Photo', exact: true }).click()
  await (await picker).setFiles({ name: 'pixel.png', mimeType: 'image/png', buffer: png })
  await page.getByRole('textbox', { name: 'Caption' }).fill('Course photo')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(log.getByText('Course photo')).toBeVisible()
  const photo = log.locator('[data-attachment-kind="image"] img')
  await expect(photo).toBeVisible()
  await expect
    .poll(() => photo.evaluate((node) => node instanceof HTMLImageElement && node.naturalWidth))
    .toBe(1)
  expect([...fixture.uploaded.values()].map(({ bytes }) => bytes)).toEqual([png])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
})

test('chat can attach and play a video', async ({ page }) => {
  const fixture = await mockMessaging(page)
  await page.goto(room)
  const clip = Buffer.from(
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 32
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Expected canvas context')
      const stream = canvas.captureStream(12)
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' })
      const recorded = new Promise<Blob>((resolve) => {
        recorder.addEventListener('dataavailable', (event) => resolve(event.data), { once: true })
      })
      recorder.start()
      context.fillStyle = '#095863'
      context.fillRect(0, 0, 32, 32)
      await new Promise((resolve) => window.setTimeout(resolve, 180))
      context.fillStyle = '#71a2a3'
      context.fillRect(0, 0, 32, 32)
      await new Promise((resolve) => window.setTimeout(resolve, 180))
      recorder.stop()
      stream.getTracks().forEach((track) => track.stop())
      return [...new Uint8Array(await (await recorded).arrayBuffer())]
    }),
  )
  await page.getByLabel('Add attachment', { exact: true }).click()
  const picker = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Video', exact: true }).click()
  await (await picker).setFiles({ name: 'clip.webm', mimeType: 'video/webm', buffer: clip })
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  const video = page.getByRole('log').locator('[data-attachment-kind="video"] video')
  const width = await video.evaluate(async (node) => {
    if (!(node instanceof HTMLVideoElement)) throw new Error('Expected video element')
    node.muted = true
    await node.play()
    return node.videoWidth
  })
  expect(width).toBe(32)
  expect([...fixture.uploaded.values()].map(({ bytes }) => bytes)).toEqual([clip])
})

test('chat records, previews and sends a voice note', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 })
  const fixture = await mockMessaging(page)
  await page.addInitScript((arabic) => {
    if (arabic) localStorage.setItem('halaqa-language-preference', 'ar')
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: async () => {
        const context = new AudioContext()
        const source = context.createOscillator()
        const destination = context.createMediaStreamDestination()
        source.connect(destination)
        source.start()
        await context.resume()
        const track = destination.stream.getAudioTracks()[0]
        const stop = track.stop.bind(track)
        track.stop = () => {
          stop()
          source.stop()
          void context.close()
        }
        return destination.stream
      },
    })
  }, isMobile)
  await page.goto(room)
  const record = page.getByRole('button', {
    name: isMobile ? 'تسجيل رسالة صوتية' : 'Record voice message',
  })
  const stop = page.getByRole('button', { name: isMobile ? 'إيقاف التسجيل' : 'Stop recording' })
  const timer = page.getByRole('timer')
  await expect(timer).toHaveCount(0)
  await record.click()
  await expect(timer).toHaveText('00:00')
  await expect(timer).toHaveAttribute('dir', 'ltr')
  await expect(timer).toHaveText('00:01')
  await page.getByRole('button', { name: isMobile ? 'إلغاء التسجيل' : 'Cancel recording' }).click()
  await expect(timer).toHaveCount(0)
  await record.click()
  await expect(timer).toHaveText('00:00')
  await expect(timer).toHaveText('00:02')
  await stop.click()
  await expect(timer).toHaveCount(0)
  const preview = page.locator('audio[src^="blob:"]')
  await preview.evaluate((node) => {
    if (!(node instanceof HTMLAudioElement)) throw new Error('Expected audio element')
    node.muted = true
  })
  await expect(preview).not.toHaveAttribute('controls', '')
  const seek = page.getByRole('slider', {
    name: isMobile ? 'موضع معاينة التسجيل' : 'Voice preview position',
  })
  await expect(seek).toBeEnabled()
  expect(Number(await seek.getAttribute('max'))).toBeGreaterThan(1.8)
  const remove = page.getByRole('button', {
    name: isMobile ? 'إزالة المرفق' : 'Remove attachment',
  })
  const [seekBox, removeBox] = await Promise.all([seek.boundingBox(), remove.boundingBox()])
  if (!seekBox || !removeBox) throw new Error('Expected both preview controls to be visible')
  expect(
    Math.abs(seekBox.y + seekBox.height / 2 - (removeBox.y + removeBox.height / 2)),
  ).toBeLessThan(2)
  await page
    .getByRole('button', { name: isMobile ? 'تشغيل معاينة التسجيل' : 'Play voice preview' })
    .click()
  const pause = page.getByRole('button', {
    name: isMobile ? 'إيقاف معاينة التسجيل مؤقتًا' : 'Pause voice preview',
  })
  await pause.click()
  await seek.press('Home')
  await seek.press('ArrowRight')
  await expect
    .poll(() =>
      preview.evaluate((node) => (node instanceof HTMLAudioElement ? node.currentTime : 0)),
    )
    .toBeGreaterThan(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await page.getByRole('button', { name: isMobile ? 'إرسال' : 'Send', exact: true }).click()
  const voice = page.getByRole('log').locator('[data-attachment-kind="voice"] audio')
  await expect(voice).toBeVisible()
  expect([...fixture.uploaded.values()].map(({ mimeType }) => mimeType)).toEqual([
    expect.stringMatching(/^audio\//),
  ])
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

test('service worker shows the sender and message preview and validates its conversation link', async ({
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
      const title = 'سارة'
      const body = 'موعد الحلقة غدًا الساعة الخامسة.'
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
    title: 'سارة',
    options: { body: 'موعد الحلقة غدًا الساعة الخامسة.', data: { courseId, groupId } },
  })
  expect(events.navigations).toHaveLength(1)
  const link = new URL(events.navigations[0], page.url())
  expect(link.origin).toBe(new URL(page.url()).origin)
  expect(link.pathname + link.search).toBe(room)
})
