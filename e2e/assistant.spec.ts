import { expect, test, type Page, type Route } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import writeExcelFile from 'write-excel-file/universal'
import { clickAccountAction } from './profileActions'

test.use({ trace: 'off' })

const admin = '10000000-0000-4000-8000-000000000001'
const teacher = '10000000-0000-4000-8000-000000000002'
const student = '10000000-0000-4000-8000-000000000003'
const course = { id: '40000000-0000-4000-8000-000000000001', name: 'وارتق 1', open: true }
const phone = '+12025550121'
const password = 'synthetic-password'
const approvalId = 'a'.repeat(43)
const launcher = 'Site assistant'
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
  question?: string
  approvalId?: string
}

async function mockSite(
  page: Page,
  role: Role,
  answer: (call: Call, route: Route) => Promise<void>,
  credentials = {},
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

async function signIn(page: Page, secret = password) {
  await page.getByLabel('Phone number', { exact: true }).fill(phone)
  await page.getByLabel('Password', { exact: true }).fill(secret)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
}

async function openAssistant(page: Page, ar = false) {
  const name = ar ? 'مساعد الموقع' : launcher
  await page.getByRole('button', { name, exact: true }).click()
  const dialog = page.getByRole('dialog', { name })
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
        return [document.documentElement, dialog, log].every(
          (element) => !element || element.scrollWidth <= element.clientWidth + 1,
        )
      }),
    )
    .toBe(true)
}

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
  expect(calls).toEqual([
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
    const text = [`${title} — 2026-12-12`, ...rows, notice].join('\n')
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
    await expect(dialog.getByRole('textbox')).toHaveCSS('direction', ar ? 'rtl' : 'ltr')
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
    const trigger = page.getByRole('button', { name: ar ? 'مساعد الموقع' : launcher, exact: true })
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
    await signIn(page)
    await expect(page.getByRole('heading', { name: 'My attendance' })).toBeVisible()
    await expect(page.getByRole('button', { name: launcher, exact: true })).toHaveCount(0)
    expect(calls).toEqual([])
  })
}
