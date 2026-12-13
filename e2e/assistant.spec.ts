import { expect, test, type Locator, type Page, type Route } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import writeExcelFile from 'write-excel-file/universal'
import { makeEvent } from '../shared/ledger'
import { neonSnapshotSchema, type NeonSnapshot } from '../shared/neon'
import type { AssistantChatMessage, AssistantRating } from '../src/siteAssistantApi'
import { clickAccountAction } from './profileActions'
import { chatFixture } from './assistantHistory'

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
  notebook?: Pick<NeonSnapshot, 'students' | 'courses' | 'enrollments' | 'events'>,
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
          json: { teacher: account, students: [], events: [], courses: [course], ...notebook },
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
        return [document.documentElement, dialog, log, history, quality].every(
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

  test(`attendance links open the selected session from new and reloaded answers in ${language}`, async ({
    page,
  }, testInfo) => {
    const fixture = chatFixture(ar)
    const date = '2026-12-12'
    const anotherDate = '2026-12-10'
    const target = { id: '40000000-0000-4000-8000-000000000002', name: 'دورة التجويد', open: true }
    const learner = {
      kind: 'student' as const,
      studentId: crypto.randomUUID(),
      name: ar ? 'طالب تجريبي' : 'Synthetic learner',
      group: '',
      active: true,
    }
    const enrollment = {
      id: crypto.randomUUID(),
      courseId: target.id,
      studentId: learner.studentId,
      level: '',
      practical: null,
      theory: null,
    }
    const summary = [
      `${target.name} — ${date}`,
      ...Array.from({ length: 10 }, (_, index) =>
        ar ? `طالب ${index + 1}: حاضر` : `Learner ${index + 1}: Present`,
      ),
      ar ? 'افتح الحضور لعرض البقية.' : 'Open Attendance to see the rest.',
    ].join('\n')
    const followUp = ar ? 'تفضل رابط جدول الحضور الكامل.' : 'Here is the full attendance table.'
    const label = ar ? 'فتح جدول الحضور الكامل' : 'Open full attendance table'
    const pageLabel = ar ? 'فتح صفحة الحضور' : 'Open attendance'
    const scopedReply = ar ? 'هذه صفحة حضور الدورة.' : 'Here is the course attendance page.'
    const pageReply = ar ? 'هذه صفحة الحضور.' : 'Here is the attendance page.'
    const pageHref = '/?page=app&view=notebook&tab=attendance'
    const courseHref = `${pageHref}&course=${target.id}`
    const sessionHref = (sessionDate: string) => `${courseHref}&date=${sessionDate}`
    const replies = [
      { text: summary, attendanceLink: { courseId: target.id, date } },
      { text: followUp, attendanceLink: { courseId: target.id, date: anotherDate } },
      { text: scopedReply, attendanceLink: { page: 'attendance', courseId: target.id } },
      { text: pageReply, attendanceLink: { page: 'attendance' } },
    ] as const

    const calls = await mockSite(
      page,
      'teacher',
      (call, route) => {
        const record = fixture.records.get(call.conversationId)!
        expect(call.revision).toBe(record.chat.revision)
        const at = new Date().toISOString()
        const answer = { kind: 'answer' as const, ...replies[call.revision - 1] }
        record.messages.push({ kind: 'question', text: call.question!, at }, { ...answer, at })
        record.chat = {
          ...record.chat,
          preview: answer.text,
          revision: record.chat.revision + 1,
          updatedAt: at,
        }
        return route.fulfill({ json: { ...answer, chat: record.chat } })
      },
      {},
      fixture.history,
      undefined,
      neonSnapshotSchema.omit({ teacher: true }).parse({
        students: [learner],
        courses: [course, target],
        enrollments: [enrollment],
        events: [
          makeEvent('Synthetic account', {
            kind: 'attendance',
            studentId: learner.studentId,
            enrollmentId: enrollment.id,
            date,
            status: 'present',
          }),
          makeEvent('Synthetic account', {
            kind: 'attendance',
            studentId: learner.studentId,
            enrollmentId: enrollment.id,
            date: anotherDate,
            status: 'absent',
          }),
        ],
      }),
    )
    const copies: string[] = []
    await page.exposeFunction('recordCopy', (value: string) => copies.push(value))
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: Reflect.get(window, 'recordCopy') },
      })
    })
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 680 })
    await page.goto('/?page=app')
    await signIn(page)
    if (ar) await clickAccountAction(page, 'العربية')
    const dialog = await openAssistant(page, ar)
    const links = dialog.getByRole('link', { name: label })
    const pageLinks = dialog.getByRole('link', { name: pageLabel })
    await ask(page, ar ? 'اعرض الحضور' : 'Show attendance', ar)
    await expect(dialog.getByRole('table').locator('tbody tr')).toHaveCount(8)
    await expect(links).toHaveAttribute('href', sessionHref(date))
    await expect(links).toBeInViewport()
    const box = await links.boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(44)
    expect(box?.height).toBeGreaterThanOrEqual(44)
    await expectNoOverflow(page)
    await page.screenshot({
      path: testInfo.outputPath(`attendance-link-${language}.png`),
      scale: 'css',
    })

    const openLink = async (
      link: Locator,
      href: string,
      check: (opened: Page) => Promise<void>,
    ) => {
      const [opened] = await Promise.all([page.waitForEvent('popup'), link.click()])
      try {
        await expect(opened).toHaveURL(new URL(href, page.url()).href)
        await check(opened)
        await expectNoOverflow(opened)
      } finally {
        await opened.close()
      }
      await expect(dialog).toBeVisible()
    }
    const learnerAttendance = (opened: Page) =>
      opened.getByRole('group', {
        name: `${ar ? 'الحضور للطالب' : 'Attendance for'} ${learner.name}`,
      })
    const openSession = async (link: Locator, sessionDate: string, present: boolean) => {
      await openLink(link, sessionHref(sessionDate), async (opened) => {
        await expect(opened.getByLabel(ar ? 'تاريخ الجلسة' : 'Session date')).toHaveValue(
          sessionDate,
        )
        const mark = learnerAttendance(opened).getByRole('button', {
          name: ar ? 'حاضر' : 'present',
          exact: true,
        })
        await expect(mark).toBeVisible()
        await expect(mark).toHaveAttribute('aria-pressed', String(present))
      })
    }
    const copyReply = async (reply: string, href: string) => {
      await dialog
        .locator('.site-assistant-message')
        .filter({ has: page.getByText(reply, { exact: true }) })
        .getByRole('button', { name: ar ? 'نسخ الإجابة' : 'Copy answer' })
        .click()
      await expect.poll(() => copies.at(-1)).toBe(`${reply}\n\n${new URL(href, page.url()).href}`)
    }

    await openSession(links.first(), date, true)

    await ask(page, ar ? 'أرسل رابط الجلسة السابقة' : 'Send the previous session link', ar)
    await expect(dialog.getByRole('log').getByText(followUp, { exact: true })).toBeVisible()
    await expect(links).toHaveCount(2)
    await expect(links.last()).toHaveAttribute('href', sessionHref(anotherDate))
    await copyReply(followUp, sessionHref(anotherDate))

    await ask(page, ar ? 'افتح صفحة حضور الدورة' : 'Open the course attendance page', ar)
    await expect(pageLinks).toHaveAttribute('href', courseHref)
    await openLink(pageLinks, courseHref, async (opened) => {
      await expect(learnerAttendance(opened)).toBeVisible()
    })
    await copyReply(scopedReply, courseHref)

    await ask(page, ar ? 'افتح صفحة الحضور' : 'Open the attendance page', ar)
    await expect(pageLinks).toHaveCount(2)
    await expect(pageLinks.last()).toHaveAttribute('href', pageHref)
    await copyReply(pageReply, pageHref)

    await page.reload()
    await openAssistant(page, ar)
    await expect(links).toHaveCount(2)
    await expect(links.first()).toHaveAttribute('href', sessionHref(date))
    await expect(links.last()).toHaveAttribute('href', sessionHref(anotherDate))
    await openSession(links.last(), anotherDate, false)
    await expect(pageLinks).toHaveCount(2)
    await expect(pageLinks.first()).toHaveAttribute('href', courseHref)
    await expect(pageLinks.last()).toHaveAttribute('href', pageHref)
    await openLink(pageLinks.last(), pageHref, async (opened) => {
      await expect(
        opened.getByText(
          ar ? 'اختر دورة مفتوحة لتسجيل الحضور.' : 'Choose an open course to take attendance.',
        ),
      ).toBeVisible()
    })
    await copyReply(scopedReply, courseHref)
    await copyReply(pageReply, pageHref)
    expect(copies).toHaveLength(5)
    expect(calls.map(({ action }) => action)).toEqual(['ask', 'ask', 'ask', 'ask'])
  })

  test(`assistant quality ratings toggle, roll back and reload in ${language}`, async ({
    page,
  }, testInfo) => {
    const fixture = chatFixture(ar)
    const feedbackId = '46000000-0000-4000-8000-000000000001'
    const reply = ar ? 'هناك سجل حضور واحد.' : 'There is one attendance record.'
    const ratings: AssistantRating[] = []
    let deferredSave: Promise<number> | undefined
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
        const response = deferredSave
        deferredSave = undefined
        const status = (await response) ?? 200
        if (status !== 200) return route.fulfill({ status })
        savedAnswer.rating = rating
        return route.fulfill({ json: { ok: true } })
      },
    )
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 680 })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.addInitScript(() => localStorage.setItem('halaqa-theme', 'system'))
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

    const expectSelected = async (control: Locator, color: string, tint: string) => {
      await expect(control).toHaveAttribute('aria-pressed', 'true')
      await expect(control).toHaveCSS('background-color', tint)
      await expect(control.locator('svg')).toHaveCSS('color', color)
      await expect(control).toHaveCSS('box-shadow', `${color} 0px 0px 0px 1px inset`)
    }

    const clickWhileSaving = async (
      control: Locator,
      status: number,
      check: () => Promise<void>,
    ) => {
      const save = Promise.withResolvers<number>()
      deferredSave = save.promise
      try {
        await control.click()
        await expect(control).toBeDisabled()
        await check()
      } finally {
        save.resolve(status)
      }
      await expect(control).toBeEnabled()
    }

    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme })
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      const dark = theme === 'dark'
      const selectedUp = () =>
        expectSelected(
          up,
          dark ? 'rgb(131, 185, 225)' : 'rgb(0, 103, 115)',
          dark ? 'rgb(35, 52, 62)' : 'rgb(227, 242, 243)',
        )
      const selectedDown = () =>
        expectSelected(
          down,
          dark ? 'rgb(239, 119, 119)' : 'rgb(150, 48, 32)',
          dark ? 'rgb(56, 40, 43)' : 'rgb(250, 238, 238)',
        )
      if (dark) {
        await selectedDown()
        await down.click()
        await expect(down).toBeEnabled()
        await expect(down).toHaveAttribute('aria-pressed', 'false')
        await expect(down).toHaveCSS('box-shadow', 'none')
      }

      await clickWhileSaving(up, 200, selectedUp)
      await clickWhileSaving(down, 503, selectedDown)
      await expect(dialog.getByRole('alert')).toHaveText(
        ar ? 'تعذّر حفظ تقييمك. حاول مجددًا.' : 'Could not save your rating. Try again.',
      )
      await selectedUp()
      await expect(down).toHaveAttribute('aria-pressed', 'false')
      await expect(down).toHaveCSS('box-shadow', 'none')

      await up.click()
      await expect(down).toBeEnabled()
      await expect(up).toHaveAttribute('aria-pressed', 'false')
      await down.click()
      await expect(up).toBeEnabled()
      await selectedDown()
      await expectNoOverflow(page)
      await page.screenshot({
        path: testInfo.outputPath(`quality-ratings-${language}-${theme}.png`),
        scale: 'css',
      })

      await page.reload()
      await openAssistant(page, ar)
      await selectedDown()
      await expect(up).toHaveAttribute('aria-pressed', 'false')
    }
    expect(ratings).toEqual(['up', 'down', null, 'down', null, 'up', 'down', null, 'down'])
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
  const calls = await mockSite(page, 'teacher', async (call, route) => {
    if (call.action === 'ask')
      return route.fulfill({
        json: { kind: 'approval', text: 'Change one synthetic record?', approvalId },
      })
    if (call.action === 'confirm') await decision.promise
    return route.fulfill({
      json: {
        kind: 'answer',
        text: call.action === 'cancel' ? 'Change cancelled.' : 'Change saved.',
      },
    })
  })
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
  await expect(send).toBeDisabled()
  if (!phoneLayout) await expect(field).toBeFocused()
  await page.screenshot({ path: testInfo.outputPath('welcome.png'), scale: 'css' })
  await field.fill('List courses')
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
