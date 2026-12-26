import { expect, test, type Page, type Route } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import writeExcelFile from 'write-excel-file/universal'
import type {
  AssistantChatMessage,
  AssistantFixAction,
  AssistantFixRequest,
  AssistantRating,
} from '../src/siteAssistantApi'
import { clickAccountAction } from './profileActions'
import { chatFixture } from './assistantHistory'
import { expectIconOnlyAction } from './recordActions'
import { expectComposerAboveKeyboard, mockChatViewport } from './chatViewport'

test.use({ trace: 'off' })

const admin = '10000000-0000-4000-8000-000000000001'
const teacher = '10000000-0000-4000-8000-000000000002'
const student = '10000000-0000-4000-8000-000000000003'
const course = { id: '40000000-0000-4000-8000-000000000001', name: 'وارتق 1', open: true }
const phone = '+12025550121'
const password = 'synthetic-password'
const approvalId = 'a'.repeat(43)
const launcher = 'Open site assistant'
const identities = {
  administrator: admin,
  teacher,
  student,
}

type Role = keyof typeof identities
type Call = {
  action: 'ask' | 'confirm' | 'cancel'
  language: 'en' | 'ar'
  conversationId: string
  revision: number
  question?: string
  approvalId?: string
}

async function mockSite(
  page: Page,
  role: Role,
  answer: (call: Call, route: Route) => Promise<void>,
  credentials = {},
  history?: (route: Route) => Promise<void>,
  quality?: (route: Route) => Promise<void>,
  fixes?: (action: AssistantFixAction, route: Route) => Promise<void>,
) {
  const id = identities[role]
  const account = {
    role,
    id,
    name: 'Synthetic account',
    canRead: true,
    canWrite: role !== 'student',
    expiresAt: null,
    ...credentials,
  }
  const now = new Date().toISOString()
  const session = {
    user: {
      id,
      name: account.name,
      email: 'synthetic@example.test',
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    },
    session: {
      id: 'synthetic-session',
      userId: id,
      token: 'synthetic',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      createdAt: now,
      updatedAt: now,
    },
  }
  const calls: Call[] = []
  let signedIn = false
  await page.context().route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.pathname === '/api/auth/get-session')
      return route.fulfill({ json: signedIn ? session : null })
    if (url.pathname === '/api/auth/sign-in/phone') {
      const body = request.postDataJSON()
      if (body.phone !== phone || body.password !== password) return route.fulfill({ status: 401 })
      signedIn = true
      return route.fulfill({ json: session })
    }
    if (url.pathname === '/api/auth/sign-out') {
      signedIn = false
      return route.fulfill({ json: { success: true } })
    }
    if (url.pathname === '/api/device-accounts') return route.fulfill({ json: { accounts: [] } })
    if (!signedIn || request.headers()['x-user-id'] !== id) return route.fulfill({ status: 401 })
    switch (url.pathname) {
      case '/api/me':
        return route.fulfill({ json: { account } })
      case '/api/notebook':
        return route.fulfill({
          json: { teacher: account, students: [], events: [], courses: [course] },
        })
      case '/api/admin':
        return route.fulfill({ json: { accounts: [], teachers: [], students: [] } })
      case '/api/student/attendance':
        return route.fulfill({
          json: { student: { studentId: id, name: account.name, group: '' }, attendance: [] },
        })
      case '/api/messages/rooms':
      case '/api/messages/direct/rooms':
        return route.fulfill({ json: { rooms: [] } })
      case '/api/assistant/chats':
        expect(request.method()).toBe('POST')
        expect(url.search).toBe('')
        expect(await request.headerValue('origin')).toBe(url.origin)
        if (history) return history(route)
        expect(request.postDataJSON()).toEqual({ action: 'list' })
        return route.fulfill({ json: { chats: [] } })
      case '/api/assistant/quality':
        expect(request.method()).toBe('POST')
        expect(url.search).toBe('')
        expect(await request.headerValue('origin')).toBe(url.origin)
        if (quality) return quality(route)
        return route.fulfill({ status: 404 })
      case '/api/assistant/fixes':
        expect(request.method()).toBe('POST')
        expect(url.search).toBe('')
        expect(await request.headerValue('origin')).toBe(url.origin)
        if (fixes) return fixes(request.postDataJSON() as AssistantFixAction, route)
        return route.fulfill({ status: 403 })
      case '/api/assistant': {
        expect(request.method()).toBe('POST')
        expect(url.search).toBe('')
        expect(await request.headerValue('origin')).toBe(url.origin)
        const call = request.postDataJSON() as Call
        expect(call.conversationId).toMatch(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
        calls.push(call)
        return answer(call, route)
      }
      default:
        return route.fulfill({ status: 404 })
    }
  })
  return calls
}

async function signIn(page: Page, secret = password, openInbox = true) {
  await page.getByLabel('Phone number', { exact: true }).fill(phone)
  await page.getByLabel('Password', { exact: true }).fill(secret)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  if (secret !== password || !openInbox) return
  const messages = page.getByRole('link', { name: 'Messages', exact: true })
  await expect(messages).toBeVisible()
  await expect(page.getByRole('button', { name: 'Site assistant', exact: true })).toHaveCount(0)
  await messages.click()
  await expect(page.getByRole('button', { name: launcher, exact: true })).toBeVisible()
}

async function openAssistant(page: Page, ar = false) {
  await page.getByRole('button', { name: ar ? 'فتح مساعد الموقع' : launcher, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: ar ? 'مساعد الموقع' : 'Site assistant' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function ask(page: Page, question: string, ar = false) {
  const field = page.getByRole('textbox', { name: ar ? 'سؤالك' : 'Your question' })
  await field.fill(question)
  await page.getByRole('button', { name: ar ? 'إرسال السؤال' : 'Send question' }).click()
}

async function expectNoOverflow(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const dialog = document.querySelector('.site-assistant-dialog')
        const log = document.querySelector('.site-assistant-log')
        const history = document.querySelector('.site-assistant-history')
        const quality = document.querySelector('.site-assistant-quality-scroll')
        const fixes = document.querySelector('.site-assistant-fixes-scroll')
        return [document.documentElement, dialog, log, history, quality, fixes].every(
          (element) => !element || element.scrollWidth <= element.clientWidth + 1,
        )
      }),
    )
    .toBe(true)
}

for (const language of ['en', 'ar'] as const) {
  const ar = language === 'ar'
  const qualityTitle = ar ? 'جودة المساعد' : 'Assistant quality'
  const helpful = ar ? 'إجابة مفيدة' : 'Helpful answer'
  const unhelpful = ar ? 'إجابة غير مفيدة' : 'Unhelpful answer'

  test(`assistant quality ratings toggle, roll back and reload in ${language}`, async ({
    page,
  }, testInfo) => {
    const fixture = chatFixture(ar)
    const feedbackId = '46000000-0000-4000-8000-000000000001'
    const reply = ar ? 'هناك سجل حضور واحد.' : 'There is one attendance record.'
    const ratings: AssistantRating[] = []
    const firstSave = Promise.withResolvers<void>()
    let savedAnswer: AssistantChatMessage

    await mockSite(
      page,
      ar ? 'student' : 'teacher',
      (call, route) => {
        const record = fixture.records.get(call.conversationId)!
        expect(call.revision).toBe(record.chat.revision)
        const at = new Date().toISOString()
        savedAnswer = { kind: 'answer', text: reply, at, feedbackId }
        record.messages.push({ kind: 'question', text: call.question!, at }, savedAnswer)
        record.chat = {
          ...record.chat,
          preview: reply,
          revision: record.chat.revision + 1,
          updatedAt: at,
        }
        return route.fulfill({
          json: { kind: 'answer', text: reply, feedbackId, chat: record.chat },
        })
      },
      {},
      fixture.history,
      async (route) => {
        const { rating } = route.request().postDataJSON() as { rating: AssistantRating }
        expect(route.request().postDataJSON()).toEqual({ action: 'rate', feedbackId, rating })
        ratings.push(rating)
        if (ratings.length === 1) await firstSave.promise
        if (ratings.length === 2) return route.fulfill({ status: 503 })
        savedAnswer.rating = rating
        return route.fulfill({ json: { ok: true } })
      },
    )
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 680 })
    await page.goto('/?page=app')
    await signIn(page)
    if (ar) await clickAccountAction(page, 'العربية')
    const dialog = await openAssistant(page, ar)
    const up = dialog.getByRole('button', { name: helpful, exact: true })
    const down = dialog.getByRole('button', { name: unhelpful, exact: true })
    await expect(dialog.getByRole('button', { name: qualityTitle })).toHaveCount(0)
    await expect(
      dialog.getByText(
        ar
          ? 'تقييمك يساعدنا على تحسين الإجابات. نراجع التقييمات ومؤشرات الجودة لمدة ٧ أيام دون مشاركة نص المحادثة.'
          : 'Your ratings help us improve answers. We review ratings and quality signals for 7 days without sharing chat text.',
      ),
    ).toBeVisible()
    await expect(
      dialog.getByRole('button', { name: ar ? 'نسخ الإجابة' : 'Copy answer' }),
    ).toBeVisible()
    await expect(up).toHaveCount(0)
    await expect(down).toHaveCount(0)

    await ask(page, ar ? 'هل سُجّل حضوري؟' : 'How many attendance records are there?', ar)
    await expect(dialog.getByRole('log').getByText(reply, { exact: true })).toBeVisible()
    await expect(up).toHaveAttribute('aria-pressed', 'false')
    await expect(down).toHaveAttribute('aria-pressed', 'false')
    for (const control of [up, down]) {
      const box = await control.boundingBox()
      expect(box?.width).toBeGreaterThanOrEqual(44)
      expect(box?.height).toBeGreaterThanOrEqual(44)
    }

    await up.click()
    await expect(up).toHaveAttribute('aria-pressed', 'true')
    await expect(down).toBeDisabled()
    firstSave.resolve()
    await expect(down).toBeEnabled()
    await down.click()
    await expect(dialog.getByRole('alert')).toHaveText(
      ar ? 'تعذّر حفظ تقييمك. حاول مجددًا.' : 'Could not save your rating. Try again.',
    )
    await expect(up).toHaveAttribute('aria-pressed', 'true')
    await expect(down).toHaveAttribute('aria-pressed', 'false')

    await up.click()
    await expect(down).toBeEnabled()
    await expect(up).toHaveAttribute('aria-pressed', 'false')
    await down.click()
    await expect(up).toBeEnabled()
    await expect(down).toHaveAttribute('aria-pressed', 'true')
    expect(ratings).toEqual(['up', 'down', null, 'down'])
    await expectNoOverflow(page)
    await page.screenshot({
      path: testInfo.outputPath(`quality-ratings-${language}.png`),
      scale: 'css',
    })

    await page.reload()
    await openAssistant(page, ar)
    await expect(down).toHaveAttribute('aria-pressed', 'true')
    await expect(up).toHaveAttribute('aria-pressed', 'false')
    expect(ratings).toHaveLength(4)
  })

  test(`admin assistant quality shows the website trend and recovers in ${language}`, async ({
    page,
  }, testInfo) => {
    const firstRead = Promise.withResolvers<void>()
    const daily = [2, 0, 4, 0, 1, 2, 1].map((turns, index) => ({
      date: `2026-12-${String(index + 7).padStart(2, '0')}`,
      turns,
      flagged: [0, 2, 5].includes(index) ? 1 : 0,
      up: index === 2 ? 3 : 0,
      down: index === 5 ? 1 : 0,
    }))
    let reads = 0
    await mockSite(
      page,
      'administrator',
      (_call, route) => route.fulfill({ status: 404 }),
      {},
      chatFixture(ar).history,
      async (route) => {
        expect(route.request().postDataJSON()).toEqual({ action: 'summary' })
        reads += 1
        if (reads === 1) {
          await firstRead.promise
          return route.fulfill({ status: 503 })
        }
        if (reads === 2)
          return route.fulfill({
            json: {
              days: 7,
              turns: 10,
              flagged: 3,
              up: 3,
              down: 1,
              groups: [
                { signal: 'provider_failure', count: 1 },
                { signal: 'future_signal', count: 1 },
                { signal: 'downvote', count: 1 },
              ],
              daily,
            },
          })
        return route.fulfill({
          json: {
            days: 7,
            turns: 0,
            flagged: 0,
            up: 0,
            down: 0,
            groups: [],
            daily: daily.map(({ date }) => ({ date, turns: 0, flagged: 0, up: 0, down: 0 })),
          },
        })
      },
    )
    const mobile = testInfo.project.name === 'mobile'
    if (mobile) await page.setViewportSize({ width: 320, height: 680 })
    await page.goto('/?page=app')
    await signIn(page)
    if (ar) await clickAccountAction(page, 'العربية')
    const dialog = await openAssistant(page, ar)
    const trigger = dialog.getByRole('button', { name: qualityTitle })
    await expect(dialog.getByRole('button', { name: helpful })).toHaveCount(0)
    expect(reads).toBe(0)
    await trigger.click()
    const dashboard = dialog.getByRole('region', { name: qualityTitle })
    await expect(dashboard.getByRole('heading', { name: qualityTitle })).toBeFocused()
    await expect(dashboard).toContainText(
      ar
        ? 'مساعد الموقع · آخر ٧ أيام بتوقيت دمشق'
        : 'Website assistant · Last 7 days, Damascus time',
    )
    await expect(dashboard.getByRole('status')).toHaveText(
      ar ? 'جارٍ تحميل مؤشرات جودة المساعد…' : 'Loading assistant quality…',
    )
    firstRead.resolve()
    await expect(dashboard.getByRole('alert')).toHaveText(
      ar ? 'تعذّر تحميل مؤشرات جودة المساعد.' : 'Could not load assistant quality.',
    )
    await dashboard.getByRole('button', { name: ar ? 'حاول مجددًا' : 'Try again' }).click()
    const metrics = dashboard.locator('.site-assistant-quality-metrics')
    await expect(metrics.getByRole('term')).toHaveText(
      ar
        ? ['جولات المحادثة', 'نسبة الجولات المرصودة', 'مفيد', 'غير مفيد']
        : ['Turns', 'Flag rate', 'Helpful', 'Unhelpful'],
    )
    const count = new Intl.NumberFormat(language)
    const percent = new Intl.NumberFormat(language, { style: 'percent' })
    await expect(metrics.locator('dd')).toHaveText([
      count.format(10),
      percent.format(0.3),
      count.format(3),
      count.format(1),
    ])
    const trend = dashboard.getByRole('region', { name: ar ? 'المؤشرات اليومية' : 'Daily trend' })
    await expect(trend.getByRole('listitem')).toHaveCount(7)
    expect(
      await trend
        .locator('time')
        .evaluateAll((days) => days.map((day) => day.getAttribute('datetime'))),
    ).toEqual(daily.map(({ date }) => date))
    await expect(trend.getByRole('listitem').nth(2)).toContainText(
      ar ? `${count.format(1)} جولة مرصودة من أصل ${count.format(4)}` : '1 flagged out of 4 turns',
    )
    const problems = dashboard.getByRole('region', {
      name: ar ? 'المشكلات الشائعة' : 'Common problems',
    })
    await expect(problems.getByRole('term')).toHaveText(
      ar
        ? ['تعطّل مزوّد الخدمة', 'مؤشر آخر', 'تقييم غير مفيد']
        : ['Provider failure', 'Other signal', 'Unhelpful rating'],
    )
    await expectNoOverflow(page)
    await page.screenshot({
      path: testInfo.outputPath(`quality-dashboard-${language}.png`),
      scale: 'css',
    })

    if (mobile)
      await dashboard
        .getByRole('button', { name: ar ? 'العودة إلى المحادثة' : 'Back to chat' })
        .click()
    else await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()
    await expect(dialog.getByText(ar ? 'اقتراح سابق' : 'Past proposal')).toBeVisible()
    await trigger.click()
    await expect(dashboard.getByRole('status')).toHaveText(
      ar ? 'لم تُسجَّل جولات للمساعد في هذه الفترة.' : 'No assistant turns recorded in this period.',
    )
    await expect(trend).toHaveCount(0)
    expect(reads).toBe(3)
  })
}

for (const language of ['en', 'ar'] as const) {
  test(`saved chats can be found, resumed, organized and deleted in ${language}`, async ({
    page,
  }, testInfo) => {
    const ar = language === 'ar'
    const mobile = testInfo.project.name === 'mobile'
    const fixture = chatFixture(ar)
    const renamed = ar ? 'أرشيف الدورات السابقة' : 'Spring teaching plan'
    const reply = ar ? 'توجد دورتان.' : 'There are two courses.'
    const calls = await mockSite(
      page,
      'administrator',
      (call, route) => {
        const saved = fixture.records.get(call.conversationId)!
        expect(saved.chat.title).toBe(fixture.older)
        expect(call.revision).toBe(saved.chat.revision)
        const at = new Date().toISOString()
        saved.messages.push(
          { kind: 'question', text: call.question!, at },
          { kind: 'answer', text: reply, at },
        )
        saved.chat = {
          ...saved.chat,
          preview: reply,
          revision: saved.chat.revision + 1,
          updatedAt: at,
        }
        return route.fulfill({ json: { kind: 'answer', text: reply, chat: saved.chat } })
      },
      {},
      fixture.history,
    )
    await page.setViewportSize(mobile ? { width: 320, height: 680 } : { width: 1400, height: 850 })
    await page.goto('/?page=app')
    await signIn(page)
    await expect(page.getByRole('button', { name: launcher, exact: true })).toBeVisible()
    if (ar) await clickAccountAction(page, 'العربية')
    const dialog = await openAssistant(page, ar)
    const log = dialog.getByRole('log')
    const history = dialog.getByTestId('assistant-chat-history')
    const button = (name: string) => dialog.getByRole('button', { name, exact: true })
    const showHistory = async () => {
      if (!(await history.isVisible())) await button(ar ? 'المحادثات' : 'Chat history').click()
      await expect(history).toBeVisible()
    }
    const row = (title: string) => history.getByRole('button', { name: title, exact: true })
    const manage = async (title: string, operation: string) => {
      await showHistory()
      await button(ar ? `إجراءات المحادثة: ${title}` : `Chat actions: ${title}`).click()
      await dialog.getByText(operation, { exact: true }).click()
    }
    await expect(log).toContainText(ar ? 'تغيير سابق' : 'Previous proposal')
    await expect(button(ar ? 'تأكيد التغيير' : 'Confirm change')).toHaveCount(0)
    await expect(button(ar ? 'تنزيل تقرير إكسل' : 'Download Excel report')).toHaveCount(0)
    await showHistory()
    await expect(row(fixture.older)).toBeVisible()
    await expect(row(fixture.recent)).toBeVisible()
    await expectNoOverflow(page)
    await page.screenshot({ path: testInfo.outputPath(`history-${language}.png`), scale: 'css' })
    const search = history.getByLabel(ar ? 'البحث في المحادثات' : 'Search chats')
    const box = await search.locator('..').boundingBox()
    expect(box?.height).toBeLessThan(56)
    await search.fill(ar ? 'السابق' : 'last term')
    await expect(row(fixture.recent)).toHaveCount(0)
    await search.clear()
    await row(fixture.older).click()
    await expect(log).toContainText(fixture.response)
    await expect(log).not.toContainText(fixture.recent)
    await ask(page, ar ? 'كم دورة؟' : 'How many courses?', ar)
    await expect(log).toContainText(reply)
    await manage(fixture.older, ar ? 'إلغاء التثبيت' : 'Unpin')
    await manage(fixture.older, ar ? 'تثبيت' : 'Pin')
    await manage(fixture.older, ar ? 'إعادة تسمية' : 'Rename')
    await dialog.getByLabel(ar ? 'عنوان المحادثة' : 'Chat title', { exact: true }).fill(renamed)
    await button(ar ? 'حفظ' : 'Save').click()
    await manage(renamed, ar ? 'أرشفة المحادثة' : 'Archive chat')
    await showHistory()
    await expect(row(renamed)).toHaveCount(0)
    await button(ar ? 'الأرشيف' : 'Archive').click()
    await row(renamed).click()
    await expect(log).toContainText(reply)
    await expect(button(ar ? 'إرسال السؤال' : 'Send question')).toHaveCount(0)
    await manage(renamed, ar ? 'استعادة المحادثة' : 'Restore chat')
    await showHistory()
    await history.getByRole('button', { name: ar ? 'المحادثات' : 'Chats', exact: true }).click()
    await manage(renamed, ar ? 'حذف المحادثة' : 'Delete chat')
    await button(ar ? 'إلغاء' : 'Cancel').click()
    expect(fixture.records.size).toBe(2)
    await manage(renamed, ar ? 'حذف المحادثة' : 'Delete chat')
    await button(ar ? 'حذف نهائي' : 'Delete permanently').click()
    await expect.poll(() => fixture.records.size).toBe(1)
    await showHistory()
    await expect(row(renamed)).toHaveCount(0)
    expect(fixture.changes).toEqual(['pin', 'pin', 'rename', 'archive', 'archive', 'delete'])
    expect(calls.map((call) => call.action)).toEqual(['ask'])
    expect(
      await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage })),
    ).not.toContain(renamed)
    await expectNoOverflow(page)
  })
}

test('a late history response cannot overwrite a new conversation', async ({ page }) => {
  const fixture = chatFixture(false)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const returned = Promise.withResolvers<void>()
  const calls = await mockSite(
    page,
    'teacher',
    (_call, route) => route.fulfill({ json: { kind: 'answer', text: 'New conversation answer' } }),
    {},
    async (route) => {
      if (route.request().postDataJSON().action !== 'open') return fixture.history(route)
      started.resolve()
      await release.promise
      await fixture.history(route).catch(() => {}) // The browser may have aborted the read.
      returned.resolve()
    },
  )
  await page.goto('/?page=app')
  await signIn(page)
  const dialog = await openAssistant(page)
  const log = dialog.getByRole('log')
  try {
    await started.promise
    await dialog.getByRole('button', { name: 'New chat', exact: true }).click()
    await ask(page, 'Check current courses')
    await expect(log).toContainText('New conversation answer')
  } finally {
    release.resolve()
  }
  await returned.promise
  await expect(log).not.toContainText('Previous proposal')
  await expect(log).toContainText('New conversation answer')
  expect(calls).toHaveLength(1)
  expect(calls[0].revision).toBe(0)
  expect(fixture.records.has(calls[0].conversationId)).toBe(false)
})

test('a stale saved chat requires a fresh read without replaying the question', async ({
  page,
}) => {
  const fixture = chatFixture(false)
  const [recent] = fixture.records.values()
  const calls = await mockSite(
    page,
    'teacher',
    (_call, route) => {
      recent.chat.revision += 1
      recent.messages.push({
        kind: 'answer',
        text: 'A newer answer on another device',
        at: new Date().toISOString(),
      })
      return route.fulfill({ status: 409 })
    },
    {},
    fixture.history,
  )
  await page.goto('/?page=app')
  await signIn(page)
  const dialog = await openAssistant(page)
  const log = dialog.getByRole('log')
  await expect(log).toContainText('Previous proposal')
  await ask(page, 'Previously open question')
  await expect(dialog.getByRole('button', { name: 'Send question' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Reload chats' }).last().click()
  await expect(log).toContainText('A newer answer on another device')
  await expect(log).not.toContainText('Previously open question')
  expect(calls).toHaveLength(1)
})

test('teacher previews, cancels and confirms once each', async ({ page }) => {
  const decision = Promise.withResolvers<void>()
  const cancelledId = '46000000-0000-4000-8000-000000000003'
  const confirmedId = '46000000-0000-4000-8000-000000000004'
  const ratings: unknown[] = []
  const calls = await mockSite(
    page,
    'teacher',
    async (call, route) => {
      if (call.action === 'ask')
        return route.fulfill({
          json: { kind: 'approval', text: 'Change one synthetic record?', approvalId },
        })
      if (call.action === 'confirm') await decision.promise
      return route.fulfill({
        json: {
          kind: 'answer',
          text: call.action === 'cancel' ? 'Change cancelled.' : 'Change saved.',
          feedbackId: call.action === 'cancel' ? cancelledId : confirmedId,
        },
      })
    },
    {},
    undefined,
    async (route) => {
      ratings.push(route.request().postDataJSON())
      return route.fulfill({ json: { ok: true } })
    },
  )
  await page.goto('/?page=app')
  await signIn(page)
  const dialog = await openAssistant(page)
  await expect(dialog.getByRole('button', { name: 'List courses' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: /Excel/ })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'List courses' }).click()
  await expect(dialog.getByLabel('Your question')).toHaveValue('List courses')
  expect(calls).toHaveLength(0)
  await ask(page, 'Propose a synthetic change')
  await expect(dialog.getByText('Change one synthetic record?')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'New chat' })).toBeDisabled()
  expect(calls.map(({ action }) => action)).toEqual(['ask'])
  const cancel = dialog.getByRole('button', { name: 'Cancel change' })
  await cancel.evaluate((button: HTMLButtonElement) => {
    button.click()
    button.click()
  })
  await expect(dialog.getByText('Change cancelled.')).toBeVisible()
  await expect(cancel).toHaveCount(0)
  await ask(page, 'Propose a second synthetic change')
  const confirm = dialog.getByRole('button', { name: 'Confirm change' })
  await expect(confirm).toBeVisible()
  try {
    await confirm.evaluate((button: HTMLButtonElement) => {
      button.click()
      button.click()
    })
    await expect(dialog.getByRole('status')).toHaveText('Saving the confirmed change…')
    await expect(dialog.getByRole('button', { name: 'New chat' })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
  } finally {
    decision.resolve()
  }
  await expect(dialog.getByText('Change saved.')).toBeVisible()
  await expect(confirm).toHaveCount(0)
  const messages = dialog.getByRole('log').locator('.site-assistant-message')
  const cancelledRating = messages
    .filter({ hasText: 'Change cancelled.' })
    .getByRole('button', { name: 'Unhelpful answer', exact: true })
  const confirmedRating = messages
    .filter({ hasText: 'Change saved.' })
    .getByRole('button', { name: 'Helpful answer', exact: true })
  await cancelledRating.click()
  await expect(cancelledRating).toHaveAttribute('aria-pressed', 'true')
  await confirmedRating.click()
  await expect(confirmedRating).toHaveAttribute('aria-pressed', 'true')
  await expect
    .poll(() => ratings)
    .toEqual([
      { action: 'rate', feedbackId: cancelledId, rating: 'down' },
      { action: 'rate', feedbackId: confirmedId, rating: 'up' },
    ])
  const conversationId = calls[0].conversationId
  expect(
    calls.map(({ revision, ...call }) => {
      expect(revision).toBe(0)
      return call
    }),
  ).toEqual([
    { action: 'ask', language: 'en', conversationId, question: 'Propose a synthetic change' },
    { action: 'cancel', language: 'en', conversationId, approvalId },
    {
      action: 'ask',
      language: 'en',
      conversationId,
      question: 'Propose a second synthetic change',
    },
    { action: 'confirm', language: 'en', conversationId, approvalId },
  ])
})

test('composer handles multiline questions, long answers, copying and a fresh chat', async ({
  page,
}, testInfo) => {
  const phoneLayout = testInfo.project.name === 'mobile'
  if (phoneLayout) await mockChatViewport(page)
  const longAnswer = Array.from({ length: 60 }, (_, i) => `Course ${i + 1} — Open`).join('\n')
  const calls = await mockSite(page, 'teacher', (call, route) =>
    route.fulfill({
      json: { kind: 'answer', text: call.question === 'Check again' ? 'Fresh answer' : longAnswer },
    }),
  )
  const copies: string[] = []
  await page.exposeFunction('recordCopy', (text: string) => copies.push(text))
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: Reflect.get(window, 'recordCopy') },
    })
  })
  await page.goto('/?page=app')
  await signIn(page)
  const dialog = await openAssistant(page)
  const field = dialog.getByRole('textbox', { name: 'Your question' })
  const send = dialog.getByRole('button', { name: 'Send question' })
  const reset = dialog.getByRole('button', { name: 'New chat' })
  await expectIconOnlyAction(send, 'Send question', 'send-horizontal')
  await expect(send).toBeDisabled()
  if (!phoneLayout) await expect(field).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('welcome.png'), scale: 'css' })
  await field.fill('List courses')
  if (phoneLayout) {
    await expectComposerAboveKeyboard(page, field, send)
    await expect(field).toHaveValue('List courses')
  }
  const firstHeight = await field.evaluate((element) => element.clientHeight)
  await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await field.press(phoneLayout ? 'Enter' : 'Shift+Enter')
  await field.pressSequentially('Open courses only')
  await expect(field).toHaveValue('List courses\nOpen courses only')
  await expect
    .poll(() => field.evaluate((element) => element.clientHeight))
    .toBeGreaterThan(firstHeight)
  expect(calls).toHaveLength(0)
  if (phoneLayout) await send.click()
  else await field.press('Enter')
  const jump = dialog.getByRole('button', { name: 'Jump to latest' })
  await expect(jump).toBeInViewport({ ratio: 1 })
  await expect(field).toHaveValue('')
  if (!phoneLayout) await expect(field).toBeFocused()
  const log = dialog.getByRole('log')
  await expect(log).toContainText('Course 1 — Open')
  await expect(log.locator('.chat-bubble[data-outgoing="true"] p')).toHaveText(
    'List courses\nOpen courses only',
  )
  expect(await log.evaluate((element) => element.scrollTop)).toBeLessThan(160)
  await jump.click()
  const copy = dialog.getByRole('button', { name: 'Copy answer' })
  await expect(copy).toBeInViewport({ ratio: 1 })
  await copy.click()
  await expect.poll(() => copies).toEqual([longAnswer])
  await expect(dialog.getByText('Copied', { exact: true })).toBeVisible()
  await expect(reset).toBeEnabled()
  await reset.click()
  await expect(log).not.toContainText('Course 1 — Open')
  await expect(dialog.getByRole('button', { name: 'List courses' })).toBeVisible()
  await ask(page, 'Check again')
  await expect(dialog.getByText('Fresh answer')).toBeVisible()
  expect(calls.map(({ question }) => question)).toEqual([
    'List courses\nOpen courses only',
    'Check again',
  ])
  expect(calls[0].conversationId).not.toBe(calls[1].conversationId)
})

test('session replies keep names, marks and date readable in both directions', async ({
  page,
}, testInfo) => {
  const phoneLayout = testInfo.project.name === 'mobile'
  await page.setViewportSize(
    phoneLayout ? { width: 390, height: 844 } : { width: 1522, height: 920 },
  )
  const names = [
    'ياسمين النور',
    'سليم الندى',
    'بدر الصباح',
    'ندى القمر',
    'فادي النسيم',
    'هبة الورد',
    'ليلى الحقول',
    'زيد الغصن',
  ]
  await mockSite(page, 'teacher', (call, route) => {
    const ar = call.language === 'ar'
    const marks = ar
      ? ['حاضر', 'غائب', 'معذور', 'لم يُسجل']
      : ['Present', 'Absent', 'Excused', 'Unmarked']
    const rows = Array.from({ length: 30 }, (_, index) => {
      const name = ar ? (names[index] ?? `طالب تجريبي ${index + 1}`) : `Sample student ${index + 1}`
      return `${name}: ${marks[index % 4]}`
    })
    const title = ar ? 'دورة التجويد' : 'Recitation practice'
    const notice = ar ? 'افتح الحضور لعرض البقية.' : 'Open Attendance to see the rest.'
    const text =
      call.question === (ar ? 'مين حضر؟' : 'Who attended?')
        ? [
            `${title} — 2026-12-12`,
            `${marks[0]}: 8`,
            ...rows.filter((_, index) => index % 4 === 0),
          ].join('\n')
        : [`${title} — 2026-12-12`, ...rows, notice].join('\n')
    return route.fulfill({ json: { kind: 'answer', text } })
  })
  await page.addInitScript(() => localStorage.setItem('halaqa-theme', 'system'))
  await page.goto('/?page=app')
  await signIn(page)
  for (const ar of [false, true]) {
    if (ar) await clickAccountAction(page, 'العربية')
    await page.emulateMedia({ colorScheme: ar ? 'light' : 'dark' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', ar ? 'light' : 'dark')
    const dialog = await openAssistant(page, ar)
    await expect(dialog.getByRole('textbox', { name: ar ? 'سؤالك' : 'Your question' })).toHaveCSS(
      'direction',
      ar ? 'rtl' : 'ltr',
    )
    if (ar) await page.screenshot({ path: testInfo.outputPath('welcome-ar.png'), scale: 'css' })
    const question = ar
      ? 'كيف كان حضور دورة التجويد البارحة؟'
      : 'Show attendance for recitation practice yesterday'
    await ask(page, question, ar)
    const table = dialog.getByRole('table', { name: ar ? 'حضور الجلسة' : 'Session attendance' })
    const date = dialog.locator('time').filter({ hasText: '2026-12-12' })
    await expect(date).toBeInViewport()
    await expect(dialog.getByText(question, { exact: true })).toBeInViewport({ ratio: 1 })
    await expect(date).toHaveCSS('direction', 'ltr')
    const counts = dialog.getByRole('listitem')
    await expect(counts).toHaveText(
      ar
        ? ['8 حاضر', '8 غائب', '7 معذور', '7 لم يُسجل']
        : ['8 Present', '8 Absent', '7 Excused', '7 Unmarked'],
    )
    await expect(table.locator('tbody tr')).toHaveCount(8)
    await expect(
      table.getByRole('row').filter({ hasText: ar ? 'ندى القمر' : 'Sample student 4' }),
    ).toContainText(ar ? 'لم يُسجل' : 'Unmarked')
    await expect(
      dialog.getByText(ar ? 'افتح الحضور لعرض البقية.' : 'Open Attendance to see the rest.'),
    ).toBeVisible()
    await expectNoOverflow(page)
    await page.screenshot({
      path: testInfo.outputPath(ar ? 'session-ar.png' : 'session-en.png'),
      scale: 'css',
    })
    if (phoneLayout) await page.setViewportSize({ width: 320, height: 568 })
    await dialog.getByRole('button', { name: ar ? 'عرض الكل' : 'Show all' }).click()
    await expect(table.locator('tbody tr')).toHaveCount(30)
    await expect(table.locator('tbody tr').last()).toContainText(ar ? 'غائب' : 'Absent')
    await expectNoOverflow(page)
    await dialog.getByRole('button', { name: ar ? 'عرض أقل' : 'Show fewer' }).click()
    await expect(table.locator('tbody tr')).toHaveCount(8)
    await ask(page, ar ? 'مين حضر؟' : 'Who attended?', ar)
    await expect(table).toHaveCount(2)
    await expect(table.last().locator('tbody tr')).toHaveCount(8)
    await expect(table.last().locator('td [data-status="present"]')).toHaveCount(8)
    await expectNoOverflow(page)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    if (phoneLayout) await page.setViewportSize({ width: 390, height: 844 })
  }
})

for (const language of ['en', 'ar'] as const) {
  test(
    'inline report renders live and from saved chat in ' + language,
    async ({ page }, testInfo) => {
      const ar = language === 'ar'
      const mobile = testInfo.project.name === 'mobile'
      const fixture = chatFixture(ar)
      const title = ar ? 'طالبة تجريبية' : 'Sample learner'
      const question = ar ? 'اعرض تقرير الحضور' : 'Show the attendance report'
      const text = ar ? 'سجّلت الطالبة حضور جلسة واحدة.' : 'The learner attended one session.'
      const date = ar ? 'التاريخ' : 'Date'
      const status = ar ? 'الحالة' : 'Status'
      const present = ar ? 'حاضر' : 'Present'
      const absent = ar ? 'غائب' : 'Absent'
      const inferred = ar ? 'مستنتج' : 'Inferred'
      const caption = ar ? 'الجلسات الأخيرة' : 'Recent sessions'
      const more = ar ? 'مزيد من الجلسات' : 'More sessions'
      const expand = ar ? 'عرض التقرير كاملاً' : 'Open full report'
      const fullTitle = ar ? 'تقرير المساعد' : 'Assistant report'
      const closeReport = ar ? 'إغلاق التقرير' : 'Close report'
      const helpful = ar ? 'إجابة مفيدة' : 'Helpful answer'
      const feedbackId = '46000000-0000-4000-8000-000000000002'
      const table = (label: string, day: string) =>
        [
          '<table>',
          label && '<caption>' + label + '</caption>',
          '<thead><tr><th scope="col">' +
            date +
            '</th><th scope="col">' +
            status +
            '</th></tr></thead>',
          '<tbody><tr><th scope="row"><time dir="ltr">' + day + '</time></th>',
          label
            ? '<td data-status="present">' + present + '</td>'
            : '<td data-status="absent">' + absent + ' <small>(' + inferred + ')</small></td>',
          '</tr></tbody></table>',
        ].join('')
      const html = [
        '<article dir="' + (ar ? 'rtl' : 'ltr') + '"><header><h3><bdi>' + title + '</bdi></h3>',
        '<p><bdi>' +
          (ar ? 'دورة تجريبية' : 'Sample course') +
          ' &amp; ' +
          'Ab'.repeat(50) +
          '</bdi></p>',
        '<strong>50%</strong><progress value="50" max="100"></progress>',
        '</header><dl><dt data-status="present">' + present + '</dt><dd>1</dd>',
        '<dt data-status="absent">' + absent + '</dt><dd>1</dd></dl>',
        table(caption, '2026-12-18'),
        '<details><summary>' +
          more +
          '</summary>' +
          table('', '2026-12-12') +
          '</details></article>',
      ].join('')
      let savedAnswer: AssistantChatMessage
      const calls = await mockSite(
        page,
        'teacher',
        (call, route) => {
          const record = fixture.records.get(call.conversationId)!
          const at = new Date().toISOString()
          savedAnswer = { kind: 'answer', text, html, feedbackId, at }
          record.messages.push({ kind: 'question', text: call.question!, at }, savedAnswer)
          record.chat = { ...record.chat, updatedAt: at, revision: record.chat.revision + 1 }
          return route.fulfill({
            json: { kind: 'answer', text, html, feedbackId, chat: record.chat },
          })
        },
        {},
        fixture.history,
        (route) => {
          expect(route.request().postDataJSON()).toEqual({
            action: 'rate',
            feedbackId,
            rating: 'up',
          })
          savedAnswer.rating = 'up'
          return route.fulfill({ json: { ok: true } })
        },
      )
      const copies: string[] = []
      await page.exposeFunction('recordReportCopy', (value: string) => copies.push(value))
      await page.addInitScript(() => {
        localStorage.setItem('halaqa-theme', 'system')
        Object.defineProperty(navigator, 'clipboard', {
          value: { writeText: Reflect.get(window, 'recordReportCopy') },
        })
      })
      if (mobile) await page.setViewportSize({ width: 320, height: 680 })
      await page.emulateMedia({ colorScheme: ar ? 'dark' : 'light' })
      await page.goto('/?page=app')
      await signIn(page)
      if (ar) await clickAccountAction(page, 'العربية')
      await expect(page.locator('html')).toHaveAttribute('data-theme', ar ? 'dark' : 'light')
      const dialog = await openAssistant(page, ar)
      const report = dialog.locator('.assistant-report-preview')
      const trigger = report.getByRole('button', { name: expand })
      await ask(page, question, ar)
      await expect(report.getByRole('heading', { name: title })).toBeVisible()
      await expect(report.getByRole('article')).toHaveCSS('direction', ar ? 'rtl' : 'ltr')
      await expect(report.getByRole('progressbar')).toHaveAttribute('value', '50')
      await expect(dialog.getByText(text, { exact: true })).toHaveCount(0)
      const recent = report.getByRole('table', { name: caption })
      await expect(recent.getByRole('columnheader')).toHaveText([date, status])
      await expect(recent.getByRole('rowheader').locator('time')).toHaveText('2026-12-18')
      const fieldLabel = recent.locator('.assistant-report-mobile-label').first()
      if (mobile) await expect(fieldLabel).toBeVisible()
      else await expect(fieldLabel).toBeHidden()
      await expect(report.getByText('2026-12-12', { exact: true })).toBeHidden()
      await report.getByText(more, { exact: true }).click()
      await expect(report.getByText('2026-12-12', { exact: true })).toBeVisible()
      await expect(report.locator('td[data-status="absent"]')).toContainText(inferred)
      await expectNoOverflow(page)
      await expect(trigger).toHaveCSS('min-block-size', '44px')

      await trigger.click()
      const full = page.getByRole('dialog', { name: fullTitle, exact: true })
      await expect(full.getByRole('heading', { name: fullTitle })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(full.getByRole('button', { name: closeReport })).toBeFocused()
      await expect(full.getByRole('heading', { name: title })).toBeVisible()
      await expect(full.getByRole('table', { name: caption })).toBeVisible()
      expect(await full.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(
        true,
      )
      await page.screenshot({ path: testInfo.outputPath('full-report.png'), scale: 'css' })
      await page.keyboard.press('Escape')
      await expect(full).toHaveCount(0)
      await expect(trigger).toBeFocused()
      await trigger.click()
      await full.getByRole('button', { name: closeReport }).click()
      await expect(trigger).toBeFocused()
      await expect(report.getByText('2026-12-12', { exact: true })).toBeVisible()

      const message = dialog.locator('.site-assistant-message[data-kind="answer"]').last()
      await message.getByRole('button', { name: ar ? 'نسخ الإجابة' : 'Copy answer' }).click()
      await expect.poll(() => copies).toEqual([text])
      const up = message.getByRole('button', { name: helpful, exact: true })
      await up.click()
      await expect(up).toHaveAttribute('aria-pressed', 'true')
      await expect(up).toBeEnabled()
      await page.reload()
      await openAssistant(page, ar)
      await expect(report.getByRole('heading', { name: title })).toBeVisible()
      await expect(up).toHaveAttribute('aria-pressed', 'true')
      expect(calls.map((call) => call.question)).toEqual([question])
    },
  )
}

test('unsafe, malformed and oversized inline reports fall back to text', async ({ page }) => {
  const fixture = chatFixture(false)
  const record = fixture.records.values().next().value!
  const rejected = [
    '<article><img src="/report-probe/image">Unsafe image</article>',
    '<article><link rel="stylesheet" href="/report-probe/style">Unsafe CSS</article>',
    '<article><iframe src="/report-probe/frame"></iframe>Unsafe frame</article>',
    '<article><report-probe>Unknown element</report-probe></article>',
    '<article><a href="/report-probe/link">Link</a></article>',
    '<article><svg><text>Foreign element</text></svg></article>',
    '<article><script src="/report-probe/script"></script>Unsafe script</article>',
    '<article><p onclick="void(0)" id="probe" class="probe">Arbitrary attributes</p></article>',
    '<p style="background-image:url(/report-probe/background)">Inline style</p>',
    '<p dir="up">Invalid direction</p>',
    '<p data-status="other">Invalid status</p>',
    '<p dir="ltr" dir="rtl">Duplicate attribute</p>',
    '<article><progress value="101" max="100"></progress>Invalid progress</article>',
    '<article><p>Unclosed paragraph</article>',
    '<p>&nbsp;<br></p>',
    'No report elements',
    '<div>'.repeat(21) + 'Too deep' + '</div>'.repeat(21),
    '<article>' + '<p>x</p>'.repeat(1_025) + '</article>',
    '<p>' + 'ش'.repeat(16_384) + '</p>',
    { html: '<p>Invalid field</p>' },
  ]
  const plain = '<em>Literal markup</em>'
  const ignoredHtml = '<article><h2>Ignored HTML</h2></article>'
  const at = record.chat.updatedAt
  for (const [index, html] of rejected.entries()) {
    // Wire fixtures deliberately include HTML outside the accepted contract.
    const message = { kind: 'answer', at, text: 'Fallback ' + index, html } as AssistantChatMessage
    record.messages.push(message)
  }
  for (const kind of ['question', 'proposal', 'report'] as const) {
    const message = { kind, at, text: 'Saved ' + kind + ' ' + plain, html: ignoredHtml }
    record.messages.push(message)
  }
  let probeRequests = 0
  await page.context().route('**/report-probe/**', (route) => {
    probeRequests += 1
    return route.fulfill({ status: 204 })
  })
  await page.addInitScript(() =>
    customElements.define(
      'report-probe',
      class extends HTMLElement {
        constructor() {
          super()
          document.documentElement.dataset.reportProbe = 'upgraded'
        }
      },
    ),
  )
  await mockSite(
    page,
    'teacher',
    (call, route) =>
      route.fulfill({
        json:
          call.question === plain
            ? { kind: 'answer', text: plain, html: rejected[0] }
            : { kind: 'approval', text: plain, approvalId, html: ignoredHtml },
      }),
    {},
    fixture.history,
  )
  await page.goto('/?page=app')
  await signIn(page)
  const dialog = await openAssistant(page)
  const log = dialog.getByRole('log')
  for (const [index] of rejected.entries())
    await expect(log.getByText('Fallback ' + index, { exact: true })).toBeVisible()
  await expect(log.getByText('Saved question ' + plain, { exact: true })).toBeVisible()
  await expect(log.getByText('Saved proposal ' + plain, { exact: true })).toBeVisible()
  await expect(log.getByText('Saved report ' + plain, { exact: true })).toBeVisible()
  await ask(page, plain)
  await expect(log.getByText(plain, { exact: true })).toHaveCount(2)
  await ask(page, 'Show a preview')
  await expect(log.getByText(plain, { exact: true })).toHaveCount(3)
  await expect(dialog.getByRole('button', { name: 'Confirm change' })).toBeVisible()
  await expect(
    log.locator('.assistant-report-preview, em, article, img, iframe, script, report-probe'),
  ).toHaveCount(0)
  await expect(log.getByText('Ignored HTML')).toHaveCount(0)
  await expect(page.locator('html[data-report-probe]')).toHaveCount(0)
  expect(probeRequests).toBe(0)
})

test('administrator gets a manual workbook download and safe bilingual layouts', async ({
  page,
}, testInfo) => {
  const workbook = await writeExcelFile([['Synthetic report']]).toBlob()
  const bytes = Buffer.from(await workbook.arrayBuffer())
  const literal = '<img src=x onerror=alert(1)> <a href="https://example.test/">open</a>'
  const calls = await mockSite(page, 'administrator', (call, route) =>
    route.fulfill({
      json: call.question?.includes('report')
        ? { kind: 'report', base64: bytes.toString('base64') }
        : { kind: 'answer', text: literal + 'س'.repeat(500) },
    }),
  )
  const downloads: string[] = []
  page.on('download', (file) => downloads.push(file.suggestedFilename()))
  await page.setViewportSize({
    width: testInfo.project.name === 'mobile' ? 320 : 1280,
    height: 640,
  })
  await page.goto('/?page=app')
  await signIn(page)

  for (const ar of [false, true]) {
    if (ar) await clickAccountAction(page, 'العربية')
    const trigger = page.getByRole('button', {
      name: ar ? 'فتح مساعد الموقع' : launcher,
      exact: true,
    })
    await expect(trigger).toBeInViewport({ ratio: 1 })
    const box = await trigger.boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(44)
    expect(box?.height).toBeGreaterThanOrEqual(44)
    const nav = page.getByRole('navigation', { name: ar ? 'التنقل الرئيسي' : 'Main navigation' })
    await expect(nav.getByRole('link', { name: ar ? 'الرسائل' : 'Messages' })).toBeVisible()
    await expectNoOverflow(page)
    const dialog = await openAssistant(page, ar)
    await expect(dialog).toHaveCSS('direction', ar ? 'rtl' : 'ltr')
    await ask(page, ar ? 'اعرض الدورات' : 'Create an Excel attendance report', ar)
    if (ar) {
      await expect(dialog.getByText(literal, { exact: false })).toBeVisible()
      await expect(dialog.locator('a, img, script')).toHaveCount(0)
    } else {
      await expect(dialog.getByText('Excel report ready')).toBeVisible()
      expect(downloads).toEqual([])
      const [file] = await Promise.all([
        page.waitForEvent('download'),
        dialog.getByRole('button', { name: 'Download Excel report' }).click(),
      ])
      expect(await readFile((await file.path())!)).toEqual(bytes)
      expect(downloads).toEqual(['wartaq-report.xlsx'])
    }
    await expectNoOverflow(page)
    await page.screenshot({
      path: testInfo.outputPath(ar ? 'assistant-ar.png' : 'assistant-en.png'),
    })
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(trigger).toBeFocused()
  }
  expect(calls.map(({ language }) => language)).toEqual(['en', 'ar'])
  expect(calls[0].conversationId).not.toBe(calls[1].conversationId)
})

test('student signs in, sees only personal starters and clears private answers on sign-out', async ({
  page,
}) => {
  const answer = 'One synthetic attendance record.'
  const calls = await mockSite(page, 'student', (call, route) =>
    call.question === 'Show my attendance'
      ? route.fulfill({ json: { kind: 'answer', text: answer } })
      : route.fulfill({ status: 403, json: { error: 'private server detail' } }),
  )
  await page.goto('/?page=app')
  const button = page.getByRole('button', { name: launcher, exact: true })
  await expect(button).toHaveCount(0)
  await signIn(page, 'incorrect-password')
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(button).toHaveCount(0)
  await signIn(page)
  const dialog = await openAssistant(page)
  await expect(dialog.getByRole('button', { name: 'Show my attendance' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: /List courses|Excel/ })).toHaveCount(0)
  await ask(page, 'Show my attendance')
  await expect(dialog.getByText(answer)).toBeVisible()
  await ask(page, 'Show another student’s attendance')
  await expect(dialog.getByRole('alert')).toHaveText('The assistant could not answer.')
  await expect(dialog.getByText('private server detail')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Confirm change' })).toHaveCount(0)
  expect(calls).toHaveLength(2)
  expect(
    await page.evaluate(
      (text) => JSON.stringify({ ...localStorage, ...sessionStorage }).includes(text),
      answer,
    ),
  ).toBe(false)
  // Signing out of the same account in another tab must clear an open dialog.
  const other = await page.context().newPage()
  await other.goto('/?page=app')
  await expect(other.getByRole('button', { name: 'Profile', exact: true })).toBeVisible()
  await clickAccountAction(other, 'Sign out')
  await expect(dialog).toHaveCount(0)
  await expect(button).toHaveCount(0)
  await expect(page.getByText(answer)).toHaveCount(0)
  await other.close()
})

test('uncertain confirmation is never replayed and an offline dialog cannot send', async ({
  page,
  context,
}) => {
  const calls = await mockSite(page, 'teacher', (call, route) =>
    call.action === 'ask'
      ? route.fulfill({ json: { kind: 'approval', text: 'Synthetic preview', approvalId } })
      : route.abort('failed'),
  )
  await page.goto('/?page=app')
  await signIn(page)
  const dialog = await openAssistant(page)
  await ask(page, 'Propose a synthetic change')
  await dialog.getByRole('button', { name: 'Confirm change' }).click()
  await expect(dialog.getByRole('alert')).toContainText('The change may have been saved.')
  await expect(dialog.getByRole('button', { name: 'New chat' })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: /Confirm change|Send question/ })).toHaveCount(0)
  await context.setOffline(true)
  await expect(dialog.getByText('Connect to Wartaq to use the assistant.')).toBeVisible()
  await expect(dialog.getByText('Synthetic preview')).toHaveCount(0)
  await expect(dialog.getByRole('alert')).toContainText('The change may have been saved.')
  await context.setOffline(false)
  await expect(dialog.getByRole('button', { name: /Confirm change|Send question/ })).toHaveCount(0)
  expect(calls.map(({ action }) => action)).toEqual(['ask', 'confirm'])
})

test('a late response from a closed conversation cannot populate a new dialog', async ({
  page,
}) => {
  const delayed = Promise.withResolvers<void>()
  const returned = Promise.withResolvers<void>()
  const calls = await mockSite(page, 'teacher', async (call, route) => {
    if (call.question === 'First question') {
      await delayed.promise
      await route
        .fulfill({ json: { kind: 'approval', text: 'Old private preview', approvalId } })
        .catch(() => {}) // The browser may already have cancelled the request.
      returned.resolve()
      return
    }
    return route.fulfill({ json: { kind: 'answer', text: 'Fresh answer' } })
  })
  await page.goto('/?page=app')
  await signIn(page)
  const dialog = await openAssistant(page)
  try {
    await ask(page, 'First question')
    await expect.poll(() => calls.length).toBe(1)
    await dialog.getByRole('button', { name: 'Close assistant' }).click()
    await expect(dialog).toHaveCount(0)
    await openAssistant(page)
    await ask(page, 'Second question')
    await expect(dialog.getByText('Fresh answer')).toBeVisible()
  } finally {
    delayed.resolve()
  }
  await returned.promise
  await expect(dialog.getByText('Old private preview')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Confirm change' })).toHaveCount(0)
  expect(calls[0].conversationId).not.toBe(calls[1].conversationId)
})

for (const [label, credentials] of [
  ['temporary password', { temporaryPasswordLogin: { phone } }],
  ['pending setup', { invitationProfile: { verifiedPhone: phone, phone, requiresSetup: true } }],
] as const) {
  test(`assistant is unavailable with ${label}`, async ({ page }) => {
    const calls = await mockSite(page, 'student', (_call, route) => route.abort(), credentials)
    await page.goto('/?page=app')
    await signIn(page, password, false)
    await expect(page.getByRole('heading', { name: 'My attendance' })).toBeVisible()
    await page.goto('/?page=app&view=messages')
    await expect(page.getByRole('heading', { name: 'Messages', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: launcher, exact: true })).toHaveCount(0)
    expect(calls).toEqual([])
  })
}

const fixId = '46000000-0000-4000-8000-000000000010'
const fixDate = '2026-12-26T14:30:00Z'

for (const role of ['teacher', 'student'] as const) {
  test(`T3 fix requests never probe the capability as ${role}`, async ({ page }) => {
    const fixCalls: AssistantFixAction[] = []
    const calls = await mockSite(
      page,
      role,
      (_call, route) => route.fulfill({ json: { kind: 'answer', text: 'Regular chat works.' } }),
      {},
      undefined,
      undefined,
      (action, route) => {
        fixCalls.push(action)
        return route.fulfill({ json: { requests: [] } })
      },
    )
    await page.goto('/?page=app')
    await signIn(page)
    const dialog = await openAssistant(page)
    await ask(page, 'Continue a regular chat')
    await expect(dialog.getByText('Regular chat works.')).toBeVisible()
    await ask(page, '/Fix Leave this as a local draft')
    await expect(dialog.getByText('Send to T3 is unavailable for this session.')).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Send to T3' })).toHaveCount(0)
    expect(fixCalls).toEqual([])
    expect(calls.map(({ action }) => action)).toEqual(['ask'])
  })
}

test('T3 fix requests stay hidden throughout a delayed capability denial', async ({ page }) => {
  const release = Promise.withResolvers<void>()
  const fixCalls: AssistantFixAction[] = []
  const calls = await mockSite(
    page,
    'administrator',
    (_call, route) => route.fulfill({ json: { kind: 'answer', text: 'Regular chat works.' } }),
    {},
    undefined,
    undefined,
    async (action, route) => {
      fixCalls.push(action)
      await release.promise
      return route.fulfill({ status: 403 })
    },
  )
  await page.goto('/?page=app')
  await expect(page.getByRole('button', { name: launcher, exact: true })).toHaveCount(0)
  await signIn(page)
  const dialog = await openAssistant(page)
  const launch = dialog.getByRole('button', { name: 'Send to T3' })
  try {
    await expect.poll(() => fixCalls.slice()).toEqual([{ action: 'list' }])
    await expect(launch).toHaveCount(0)
    await ask(page, '/fix Leave this as a local draft')
    await expect(dialog.getByText('Send to T3 is unavailable for this session.')).toBeVisible()
    expect(calls).toEqual([])
  } finally {
    release.resolve()
  }
  await ask(page, 'Continue a regular chat')
  await expect(dialog.getByText('Regular chat works.')).toBeVisible()
  await expect(launch).toHaveCount(0)
  expect(fixCalls).toEqual([{ action: 'list' }])
})

for (const language of ['en', 'ar'] as const) {
  const ar = language === 'ar'
  test(`T3 fix requests review, queue and cancel in ${language}`, async ({ page }, testInfo) => {
    const label = ar ? 'إرسال إلى T3' : 'Send to T3'
    const initialBrief = ar ? 'أصلح التفاف الأزرار' : 'Fix the action bar wrapping'
    const brief = `${initialBrief}\n${ar ? 'حافظ على زر الرجوع ظاهرًا.' : 'Keep Back visible.'}`
    const safeTextOnly = 'javascript:alert(1)'
    const requests: AssistantFixRequest[] = [
      {
        id: '46000000-0000-4000-8000-000000000011',
        brief: 'A prior synthetic request',
        status: 'started',
        createdAt: fixDate,
        threadId: safeTextOnly,
      },
    ]
    const fixCalls: AssistantFixAction[] = []
    let prepared = ''
    const calls = await mockSite(
      page,
      'administrator',
      (_call, route) =>
        route.fulfill({ json: { kind: 'answer', text: 'Synthetic private chat reply.' } }),
      {},
      undefined,
      undefined,
      (action, route) => {
        fixCalls.push(action)
        if (action.action === 'prepare') {
          prepared = action.brief
          return route.fulfill({ json: { id: fixId, brief: prepared } })
        }
        if (action.action === 'confirm') {
          expect(action.id).toBe(fixId)
          requests.unshift({
            id: fixId,
            brief: prepared,
            createdAt: fixDate,
            status: 'queued',
            threadId: null,
          })
        }
        if (action.action === 'cancel') {
          expect(action.id).toBe(fixId)
          requests[0].status = 'cancelled'
        }
        return route.fulfill({ json: { requests } })
      },
    )
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 680 })
    await page.goto('/?page=app')
    await signIn(page)
    if (ar) await clickAccountAction(page, 'العربية')
    const dialog = await openAssistant(page, ar)
    await ask(page, 'Synthetic private chat question', ar)
    await expect(dialog.getByText('Synthetic private chat reply.')).toBeVisible()
    const launch = dialog.getByRole('button', { name: label, exact: true })
    await expect(launch).toHaveText(label)
    await launch.focus()
    await page.keyboard.press('Enter')
    const panel = dialog.getByRole('region', { name: label, exact: true })
    const field = panel.getByRole('textbox', { name: ar ? 'وصف الإصلاح' : 'Fix brief' })
    const back = ar ? 'العودة إلى المحادثة' : 'Back to chat'
    const refresh = ar ? 'تحديث حالات الطلبات' : 'Refresh request status'
    await expect(panel.getByRole('heading', { name: label, exact: true })).toBeFocused()
    await expectIconOnlyAction(
      panel.getByRole('button', { name: back }),
      back,
      ar ? 'arrow-right' : 'arrow-left',
    )
    await expectIconOnlyAction(panel.getByRole('button', { name: refresh }), refresh, 'refresh-cw')
    await expect(field).toHaveValue('')
    await expect(panel.getByText(safeTextOnly, { exact: true })).toBeVisible()
    await expect(panel.getByRole('link')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(launch).toBeFocused()
    await ask(page, `/fix ${initialBrief}`, ar)
    await expect(field).toHaveValue(initialBrief)
    expect(fixCalls).toEqual([{ action: 'list' }])
    expect(calls.map(({ question }) => question)).toEqual(['Synthetic private chat question'])

    const review = panel.getByRole('button', { name: ar ? 'مراجعة الطلب' : 'Review request' })
    const queue = panel.getByRole('button', {
      name: ar ? 'إضافة الطلب إلى قائمة الانتظار' : 'Queue request',
    })
    await field.fill('🙂'.repeat(4))
    await expect(review).toBeDisabled()
    await field.fill('أ'.repeat(1001))
    await expect(review).toBeDisabled()
    await field.fill('🙂'.repeat(1000))
    await expect(review).toBeEnabled()
    await field.fill(initialBrief)
    await expect(queue).toHaveCount(0)
    await review.click()
    await expect(queue).toBeVisible()
    await expect(field).toHaveCount(0)
    const edit = ar ? 'تعديل الوصف' : 'Edit brief'
    await expectIconOnlyAction(panel.getByRole('button', { name: edit }), edit, 'pencil')
    await panel.getByRole('button', { name: edit }).click()
    await expect(field).toBeFocused()
    await field.fill(brief)
    await review.click()
    await expect(panel.getByText('Wartaqi', { exact: true })).toBeVisible()
    await expect(panel.getByText(ar ? 'فرع منفصل' : 'Isolated branch')).toBeVisible()
    await expect(panel.getByText(ar ? 'طلب دمج فقط' : 'Pull request only')).toBeVisible()
    await expect(
      panel.getByText(ar ? 'أكّد الطلب في تطبيق T3 على جهازك' : 'Confirm on your local T3 desktop'),
    ).toBeVisible()
    await expect
      .poll(() => panel.locator('.site-assistant-fix-card .site-assistant-fix-brief').textContent())
      .toBe(brief)
    await expectNoOverflow(page)
    expect(fixCalls).toEqual([
      { action: 'list' },
      { action: 'prepare', brief: initialBrief },
      { action: 'prepare', brief },
    ])

    await queue.click()
    const queued = panel.getByRole('listitem').filter({ hasText: initialBrief })
    await expect(queued.getByText('Wartaqi fix 46000000', { exact: true })).toBeVisible()
    await expect(queued.getByText(ar ? 'قيد الانتظار' : 'Queued', { exact: true })).toBeVisible()
    const cancel = ar ? 'إلغاء الطلب قيد الانتظار' : 'Cancel queued request'
    const cancelButton = queued.getByRole('button', { name: cancel })
    await expectIconOnlyAction(cancelButton, cancel, 'x')
    await cancelButton.click()
    await expect(queued.getByText(ar ? 'أُلغي' : 'Cancelled', { exact: true })).toBeVisible()
    await expect(cancelButton).toHaveCount(0)
    await panel.getByRole('button', { name: refresh }).click()
    await expect
      .poll(() => fixCalls.slice(3))
      .toEqual([
        { action: 'confirm', id: fixId },
        { action: 'cancel', id: fixId },
        { action: 'list' },
      ])
    await expectNoOverflow(page)
  })
}

test('T3 fix requests require refresh after uncertainty and clear when access changes', async ({
  page,
  context,
}) => {
  const brief = 'Keep the action bar accessible'
  const fixCalls: AssistantFixAction[] = []
  let allowed = true
  let queued = false
  await mockSite(
    page,
    'administrator',
    (_call, route) => route.abort(),
    {},
    undefined,
    undefined,
    (action, route) => {
      fixCalls.push(action)
      if (!allowed) return route.fulfill({ status: 403 })
      if (action.action === 'prepare') return route.fulfill({ json: { id: fixId, brief } })
      if (action.action === 'confirm') {
        queued = true
        return route.abort('failed')
      }
      return route.fulfill({
        json: {
          requests: queued
            ? [{ id: fixId, brief, createdAt: fixDate, status: 'queued', threadId: null }]
            : [],
        },
      })
    },
  )
  await page.goto('/?page=app')
  await signIn(page)
  const dialog = await openAssistant(page)
  const launch = dialog.getByRole('button', { name: 'Send to T3' })
  const panel = dialog.getByRole('region', { name: 'Send to T3' })
  const field = panel.getByRole('textbox', { name: 'Fix brief' })
  const review = panel.getByRole('button', { name: 'Review request' })
  const refresh = panel.getByRole('button', { name: 'Refresh request status' })
  await launch.click()
  await field.fill(brief)
  await review.click()
  const queue = panel.getByRole('button', { name: 'Queue request' })
  await queue.click()
  await expect(panel.getByRole('status')).toContainText('The request status is uncertain.')
  await expect(queue).toHaveCount(0)
  await field.fill(brief)
  await expect(review).toBeDisabled()
  expect(fixCalls.map(({ action }) => action)).toEqual(['list', 'prepare', 'confirm'])
  await refresh.click()
  await expect(panel.getByText('Queued', { exact: true })).toBeVisible()
  await expect(review).toBeEnabled()

  await context.setOffline(true)
  await expect(panel).toHaveCount(0)
  await expect(launch).toHaveCount(0)
  await expect(dialog.getByText(brief)).toHaveCount(0)
  await context.setOffline(false)
  await launch.click()
  await expect(field).toHaveValue('')
  await field.fill('Discard this local draft if the server withdraws access')
  allowed = false
  await refresh.click()
  await expect(panel).toHaveCount(0)
  await expect(launch).toHaveCount(0)
  expect(fixCalls.map(({ action }) => action)).toEqual([
    'list',
    'prepare',
    'confirm',
    'list',
    'list',
    'list',
  ])
})
