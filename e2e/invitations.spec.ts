import { clickAccountAction } from './profileActions'
import { expectMobileBack } from './headerLayout'
import { expectIconOnlyAction } from './recordActions'
import { expect, test, type Page } from '@playwright/test'
test.use({ trace: 'off' })
const adminId = '10000000-0000-4000-8000-000000000001'
async function mockAuth(page: Page, id: string) {
  await page.route('**/api/auth/**', async (route) => {
    const now = new Date().toISOString()
    return route.fulfill({
      json: {
        user: {
          id,
          name: 'Synthetic User',
          image: null,
          email: 'synthetic@example.test',
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
        session: {
          id: 'synthetic-session',
          userId: id,
          token: 'opaque-session',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          createdAt: now,
          updatedAt: now,
        },
      },
    })
  })
}
test('administrator creates one invitation and can safely retry it', async ({
  page,
  baseURL,
}, testInfo) => {
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 360, height: 800 })
  await mockAuth(page, adminId)
  let posts = 0
  let requestId = ''
  const person = {
    firstName: 'Ava',
    lastName: 'Example',
    role: 'administrator',
    phone: '+12025550101',
  }
  await page.route('**/api/**', async (route) => {
    if (new URL(route.request().url()).pathname.startsWith('/api/auth/')) return route.fallback()
    const req = route.request()
    const path = new URL(req.url()).pathname
    const account = {
      role: 'administrator',
      id: adminId,
      name: 'Synthetic Admin',
      canRead: true,
      canWrite: true,
      expiresAt: null,
    }
    if (path === '/api/me') return route.fulfill({ json: { account } })
    if (path === '/api/notebook')
      return route.fulfill({
        json: { teacher: account, students: [], events: [], courses: [], enrollments: [] },
      })
    if (path === '/api/admin/accounts/invite') {
      posts++
      const body = req.postDataJSON()
      expect(body.people).toEqual([{ ...person, phoneConfirmed: true }])
      if (posts === 1) {
        requestId = body.requestId
        return route.abort()
      }
      expect(body.requestId).toBe(requestId)
      return route.fulfill({
        json: {
          invitations: [
            {
              ...person,
              temporaryPassword: 'Synthetic-password-1',
            },
          ],
        },
      })
    }
    return route.fulfill({ json: { accounts: [], teachers: [], students: [] } })
  })
  await page.goto('/?page=app')
  await expect(page.getByRole('button', { name: 'Take attendance' })).toBeVisible()
  await clickAccountAction(page, 'Settings')
  await page
    .getByRole('navigation', { name: 'Settings directory' })
    .getByRole('link', { name: 'Accounts', exact: true })
    .click()
  for (const language of ['en', 'ar']) {
    const ar = language === 'ar'
    if (ar) await clickAccountAction(page, 'العربية')
    const label = ar ? 'إنشاء حسابات' : 'Create accounts'
    const trigger = page.getByRole('button', { name: label, exact: true })
    const heading = page.getByRole('heading', { name: ar ? 'الحسابات' : 'Accounts', exact: true })
    await expectIconOnlyAction(trigger, label, 'plus')
    const button = await trigger.boundingBox()
    const title = await heading.boundingBox()
    if (!button || !title) throw new Error('Accounts heading or create button is hidden')
    expect(button.width).toBeGreaterThanOrEqual(44)
    expect(button.height).toBeGreaterThanOrEqual(44)
    expect(Math.abs(button.y + button.height / 2 - title.y - title.height / 2)).toBeLessThanOrEqual(
      1,
    )
    expect(ar ? button.x + button.width <= title.x : title.x + title.width <= button.x).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await clickAccountAction(page, 'English')
  await page.getByRole('button', { name: 'Create accounts' }).click()
  if (testInfo.project.name === 'mobile') {
    await expectMobileBack(page, 'Back to accounts')
    await clickAccountAction(page, 'العربية')
    await expectMobileBack(page, 'العودة إلى الحسابات')
    await clickAccountAction(page, 'English')
  }
  const main = page.getByRole('main')
  const firstName = page.getByLabel('First name')
  const lastName = page.getByLabel('Last name')
  const role = page.getByRole('combobox', { name: 'Role', exact: true })
  await expect(role).toHaveValue('teacher')
  await role.selectOption(person.role)
  const phone = page.getByLabel('Phone number')
  const verify = page.getByRole('button', { name: 'Confirm phone number after asking directly' })
  const create = page.getByRole('button', { name: 'Create account', exact: true })
  await page.locator('.skip-link').press('Enter')
  await expect(main).toBeFocused()
  await expect(main).toHaveCSS('outline-style', 'none')
  await firstName.click()
  await page.getByRole('heading', { name: 'Create accounts' }).click()
  await expect(main).toHaveCSS('outline-style', 'none')
  await expect(main.locator('textarea')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Preview rows' })).toHaveCount(0)
  await clickAccountAction(page, 'العربية')
  await page.getByRole('heading', { name: 'إنشاء حسابات' }).click()
  await expect(main).toHaveCSS('outline-style', 'none')
  await expect(main.locator('textarea')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'معاينة الصفوف' })).toHaveCount(0)
  await clickAccountAction(page, 'English')
  await expect(create).toBeDisabled()
  await firstName.fill(person.firstName)
  await page.keyboard.press('Tab')
  await expect(lastName).toBeFocused()
  await expect(lastName).toHaveCSS('outline-style', 'solid')
  await lastName.fill(person.lastName)
  await phone.fill(person.phone)
  await expect(create).toBeDisabled()
  await verify.click()
  await expect(create).toBeEnabled()
  await phone.fill('+12025550102')
  await phone.fill(person.phone)
  await expect(create).toBeDisabled()
  await verify.click()
  await create.click()
  await expect(page.getByRole('alert')).toContainText('could not be confirmed')
  await page.getByRole('button', { name: 'Retry safely' }).click()
  const invitation = page.getByRole('textbox', { name: 'Ava Example' })
  const copy = page.getByRole('button', { name: 'Copy message' })
  const feedback = page.getByRole('status').filter({ hasText: 'Message copied' })
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      configurable: true,
      value: () => Promise.reject(new DOMException('Clipboard denied', 'NotAllowedError')),
    })
  })
  await clickAccountAction(page, 'العربية')
  const arabicCopy = page.getByRole('button', { name: 'نسخ الرسالة' })
  expect(await invitation.inputValue()).toContain('افتح الرابط وأدخل رقم هاتفك وكلمة المرور')
  await arabicCopy.click()
  await expect(page.getByRole('status').filter({ hasText: 'انسخها يدوياً' })).toBeVisible()
  await expect(invitation).toBeFocused()
  await expect(invitation).toHaveCSS('direction', 'rtl')
  expect(
    await invitation.evaluate(
      (element) =>
        element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight,
    ),
  ).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const selection = await invitation.evaluate((element) =>
    element instanceof HTMLTextAreaElement
      ? element.value.slice(element.selectionStart, element.selectionEnd)
      : '',
  )
  expect(selection).toBe(await invitation.inputValue())
  await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, 'writeText'))
  await clickAccountAction(page, 'English')
  const message = await invitation.inputValue()
  expect(message).toContain('Synthetic-password-1')
  expect(message).toContain('Open this link and enter your phone number and password')
  expect(message).toContain(person.phone)
  expect(message.split('\n')).toContain(`${baseURL}/?page=app&login=phone`)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const readClipboard = () =>
    page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'))
  for (const context of ['first copy', 'repeat copy']) {
    await test.step(context, async () => {
      await page.evaluate(() => navigator.clipboard.writeText('Previous clipboard contents'))
      await copy.click()
      await expect(feedback).toBeInViewport()
      await expect.poll(readClipboard).toBe(message)
      await expect(copy).toBeEnabled()
    })
  }
  await clickAccountAction(page, 'العربية')
  await arabicCopy.click()
  await expect(page.getByRole('status').filter({ hasText: 'تم نسخ الرسالة' })).toBeInViewport()
  await expect.poll(readClipboard).toBe(await invitation.inputValue())
  expect(posts).toBe(2)
  await page.getByRole('button', { name: 'العودة إلى الحسابات' }).click()
  await expect(invitation).toHaveCount(0)
})

test('administrator registers a teacher without a phone and adds the phone later', async ({
  page,
}) => {
  await mockAuth(page, adminId)
  const teacherName = 'Synthetic Teacher'
  const userId = '20000000-0000-4000-8000-000000000004'
  const phone = '+963911223344'
  let teacherId = ''
  let hasPhone = false
  const account = {
    role: 'administrator',
    id: adminId,
    name: 'Synthetic Admin',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const board = () => ({
    accounts: hasPhone
      ? [
          {
            authUserId: userId,
            name: teacherName,
            role: 'teacher',
            active: true,
            expiresAt: null,
            verifiedPhone: phone,
            teacherId,
            studentId: null,
          },
        ]
      : [],
    students: [],
    teachers: teacherId ? [{ teacherId, name: teacherName, active: true }] : [],
    pendingTeachers:
      teacherId && !hasPhone ? [{ id: teacherId, name: teacherName, phone: null }] : [],
    teacherDirectory: teacherId
      ? [
          {
            teacherId,
            name: teacherName,
            phone: hasPhone ? phone : null,
            authUserId: hasPhone ? userId : null,
            active: true,
          },
        ]
      : [],
  })
  await page.route('**/api/me', (route) => route.fulfill({ json: { account } }))
  await page.route('**/api/notebook**', (route) =>
    route.fulfill({
      json: { teacher: account, students: [], events: [], courses: [], enrollments: [] },
    }),
  )
  await page.route('**/api/admin', (route) => route.fulfill({ json: board() }))
  await page.route('**/api/admin/teachers/create', (route) => {
    const body = route.request().postDataJSON()
    expect(body).toEqual({ name: teacherName, teacherId: expect.any(String) })
    teacherId = body.teacherId
    return route.fulfill({ json: board() })
  })
  await page.route('**/api/admin/accounts/create-linked', (route) => {
    expect(route.request().postDataJSON()).toEqual({
      role: 'teacher',
      teacherId,
      phone,
      phoneConfirmed: true,
    })
    hasPhone = true
    return route.fulfill({ json: board() })
  })
  await page.goto('/?page=app&view=settings')
  await page.getByRole('button', { name: 'Create accounts' }).click()
  await page.getByLabel('First name').fill('Synthetic')
  await page.getByLabel('Last name').fill('Teacher')
  await page.getByRole('button', { name: 'Add teacher', exact: true }).click()
  await expect(page.getByText('Teacher added.', { exact: true })).toBeVisible()
  await page.goto('/?page=app&view=settings&settingsSection=teachers')
  const editLabel = `Edit teacher: ${teacherName}`
  const edit = page.getByRole('button', { name: editLabel, exact: true })
  await expectIconOnlyAction(edit, editLabel, 'pencil')
  await edit.click()
  const access = page
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: 'Account access' }) })
  await access.locator('summary').click()
  await access.getByLabel('Sign-in phone number').fill('0911223344')
  const create = access.getByRole('button', { name: 'Create linked account', exact: true })
  await expect(create).toBeDisabled()
  await access
    .getByRole('checkbox', { name: 'I confirmed this phone number with the account holder.' })
    .check()
  await create.click()
  await expect(access.getByRole('button', { name: 'Create sign-in link' })).toBeEnabled()
})

test('administrator copies a one-time sign-in link and the recipient can set a password later', async ({
  page,
  baseURL,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 800 })
  let studentId = ''
  const userId = '20000000-0000-4000-8000-000000000004'
  const code = 'A'.repeat(43)
  const studentName = 'Synthetic Student'
  let redemptions = 0
  let canSetPassword = true
  const admin = {
    role: 'administrator',
    id: adminId,
    name: 'Synthetic Admin',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  await page.route('**/api/auth/**', (route) => {
    const request = route.request()
    const { pathname, search, hash } = new URL(request.url())
    if (pathname === '/api/auth/sign-in/invitation') {
      expect(request.method()).toBe('POST')
      expect(search + hash).toBe('')
      expect(request.postDataJSON()).toEqual({ code })
      redemptions++
      return route.fulfill({ status: redemptions === 1 ? 200 : 401, json: {} })
    }
    if (pathname === '/api/auth/set-password') {
      expect(request.headers()['x-user-id']).toBe(userId)
      expect(request.postDataJSON()).toEqual({ newPassword: 'Synthetic-password-2' })
      canSetPassword = false
      return route.fulfill({ json: { status: true } })
    }
    const id = redemptions ? userId : adminId
    const now = new Date().toISOString()
    return route.fulfill({
      json: {
        user: {
          id,
          name: redemptions ? studentName : admin.name,
          email: 'synthetic@example.test',
          createdAt: now,
          updatedAt: now,
        },
        session: {
          id,
          userId: id,
          token: 'opaque',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          createdAt: now,
          updatedAt: now,
        },
      },
    })
  })
  await page.route('**/api/me', (route) =>
    route.fulfill({
      json: {
        account: redemptions
          ? {
              ...admin,
              role: 'student',
              id: studentId,
              name: studentName,
              canWrite: false,
              canSetPassword,
            }
          : admin,
      },
    }),
  )
  await page.route('**/api/notebook**', (route) =>
    route.fulfill({
      json: { teacher: admin, students: [], events: [], courses: [], enrollments: [] },
    }),
  )
  const board = () => ({
    accounts: studentId
      ? [
          {
            authUserId: userId,
            name: studentName,
            role: 'student',
            active: true,
            expiresAt: null,
            verifiedPhone: '+12025550123',
            teacherId: null,
            studentId,
          },
        ]
      : [],
    students: studentId
      ? [
          {
            studentId,
            name: studentName,
            firstName: 'Synthetic',
            lastName: 'Student',
            group: '',
            active: true,
            teacherId: null,
          },
        ]
      : [],
    teachers: [],
  })
  await page.route('**/api/admin', (route) => route.fulfill({ json: board() }))
  await page.route('**/api/admin/students', (route) => {
    const request = route.request()
    const body = request.postDataJSON()
    expect(request.headers()['x-user-id']).toBe(adminId)
    expect(body).toEqual({
      studentId: studentId || expect.any(String),
      firstName: 'Synthetic',
      lastName: 'Student',
      whatsapp: '+12025550123',
      group: '',
      teacherId: null,
    })
    expect(body).not.toHaveProperty('active')
    if (!studentId) {
      studentId = body.studentId
      return route.abort()
    }
    return route.fulfill({ json: board() })
  })
  await page.route('**/api/admin/accounts/create-sign-in-link', (route) => {
    const request = route.request()
    expect(request.headers()['x-user-id']).toBe(adminId)
    expect(request.postDataJSON()).toEqual({ authUserId: userId })
    return route.fulfill({ json: { code } })
  })
  await page.route('**/api/student/attendance**', (route) =>
    route.fulfill({
      json: { student: { studentId, name: studentName, group: '' }, attendance: [] },
    }),
  )

  await page.goto('/?page=app&view=settings')
  await page.getByRole('button', { name: 'Create accounts' }).click()
  await page.getByRole('combobox', { name: 'Role', exact: true }).selectOption('student')
  await page.getByLabel('First name').fill('Synthetic')
  await page.getByLabel('Last name').fill('Student')
  await page.getByLabel('Phone number (optional)').fill('+12025550123')
  const addStudent = page.getByRole('button', { name: 'Add student', exact: true })
  await expect(addStudent).toBeDisabled()
  await page.getByRole('button', { name: 'Confirm phone number after asking directly' }).click()
  await addStudent.click()
  await expect(page.getByRole('alert')).toHaveText('The save could not be confirmed. Retry safely.')
  await page.getByRole('button', { name: 'Retry safely' }).click()
  await expect(page.getByText('Student added.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Open account', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Create sign-in link' })).toBeVisible()
  await clickAccountAction(page, 'العربية')
  await page.getByRole('button', { name: 'إنشاء رابط تسجيل الدخول' }).click()
  const dialog = page.getByRole('dialog', { name: 'رابط تسجيل الدخول' })
  const message = dialog.getByRole('textbox', { name: 'رسالة تسجيل الدخول' })
  const link = `${baseURL}/?page=app#invite=${code}`
  await expect(message).toHaveValue(new RegExp(`#invite=${code}$`))
  await expect(message).toHaveCSS('direction', 'rtl')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await dialog.getByRole('button', { name: 'نسخ الرسالة' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(link)
  await dialog.getByRole('button', { name: 'إغلاق', exact: true }).click()
  await expect(message).toHaveCount(0)
  await clickAccountAction(page, 'English')

  await page.goto(link)
  await expect(page.getByText('No attendance records yet.')).toBeVisible()
  await expect(page).toHaveURL(`${baseURL}/?page=app`)
  expect(redemptions).toBe(1)
  await page.reload()
  await expect(page.getByText('No attendance records yet.')).toBeVisible()
  expect(redemptions).toBe(1)

  await page.goto('/?page=app&view=profile')
  const form = page.getByRole('form', { name: 'Create a password' })
  await expect(form).toBeVisible()
  await form.getByLabel('New password').fill('Synthetic-password-2')
  await form.getByRole('button', { name: 'Save password' }).click()
  await expect(page.getByText('Password changed.')).toBeVisible()
  await expect(form).toHaveCount(0)

  await page.goto(link)
  await expect(page.getByRole('alert')).toHaveText('This sign-in link is invalid or has expired.')
  await expect(page).toHaveURL(`${baseURL}/?page=app`)
  expect(redemptions).toBe(2)
})

for (const language of ['en', 'ar']) {
  test(`MCP invitation opens and reveals privately in ${language}`, async ({
    page,
    baseURL,
  }, testInfo) => {
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 800 })
    await page.addInitScript(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    await mockAuth(page, adminId)
    const requestId = crypto.randomUUID()
    const temporaryPassword = crypto.randomUUID()
    const otherPassword = crypto.randomUUID()
    let reveals = 0
    const unrelatedReads: string[] = []
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (path === '/api/admin' || path === '/api/notebook') unrelatedReads.push(path)
    })
    const account = {
      role: 'administrator',
      id: adminId,
      name: 'Synthetic Admin',
      canRead: true,
      canWrite: true,
      expiresAt: null,
    }
    await page.route('**/api/me', (route) => route.fulfill({ json: { account } }))
    await page.route('**/api/admin', (route) =>
      route.fulfill({ json: { accounts: [], teachers: [], students: [] } }),
    )
    await page.route('**/api/admin/accounts/invite-message', async (route) => {
      const request = route.request()
      expect(request.method()).toBe('POST')
      expect(request.headers()['x-user-id']).toBe(adminId)
      expect(request.postDataJSON()).toEqual({ requestId })
      reveals++
      if (reveals > 1) return route.fulfill({ status: 404, json: { error: 'Not found' } })
      return route.fulfill({
        json: {
          invitations: [
            {
              firstName: 'Ava',
              lastName: 'Example',
              role: 'teacher',
              phone: '+12025550103',
              temporaryPassword,
            },
            {
              firstName: 'Sam',
              lastName: 'Example',
              role: 'student',
              phone: '+12025550104',
              temporaryPassword: otherPassword,
            },
          ],
        },
      })
    })

    await page.goto(
      `/?page=app&view=invitation-message&inviteMessage=${requestId}&settingsSection=students&account=${adminId}`,
    )
    const reveal = page.getByRole('button', {
      name: language === 'ar' ? 'إظهار الدعوة' : 'Reveal invitation',
    })
    await expect(reveal).toBeVisible()
    expect(reveals).toBe(0)
    expect(await page.locator('textarea').count()).toBe(0)
    await reveal.click()
    const message = page.getByRole('textbox', { name: 'Ava Example' })
    await expect(message).toBeVisible()
    const value = await message.inputValue()
    expect(value).toContain(temporaryPassword)
    expect(value).not.toContain(otherPassword)
    expect(value).toContain('+12025550103')
    expect(value.split('\n')).toContain(`${baseURL}/?page=app&login=phone`)
    const otherMessage = await page.getByRole('textbox', { name: 'Sam Example' }).inputValue()
    expect(otherMessage).toContain('+12025550104')
    expect(otherMessage.split('\n')).toContain(`${baseURL}/?page=app&login=phone`)
    await expect(message).toHaveCSS('direction', language === 'ar' ? 'rtl' : 'ltr')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page
      .locator('.invite-result')
      .filter({ has: message })
      .getByRole('button', { name: language === 'ar' ? 'نسخ الرسالة' : 'Copy message' })
      .click()
    await expect
      .poll(() =>
        page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n')),
      )
      .toBe(value)
    expect(
      await page.evaluate(
        (secret) =>
          [JSON.stringify(localStorage), JSON.stringify(sessionStorage), location.href].some(
            (text) => text.includes(secret),
          ),
        temporaryPassword,
      ),
    ).toBe(false)
    expect(reveals).toBe(1)
    await page.evaluate(() =>
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })),
    )
    await expect(message).toHaveCount(0)

    await page.reload()
    await expect(reveal).toBeVisible()
    await expect(message).toHaveCount(0)
    await reveal.click()
    await expect(page.getByRole('alert')).toBeVisible()
    expect(unrelatedReads).toEqual([])
    expect(reveals).toBe(2)
    await expect(message).toHaveCount(0)
    await page
      .getByRole('button', { name: language === 'ar' ? 'العودة إلى الحسابات' : 'Back to accounts' })
      .click()
    await expect(page).toHaveURL(`${baseURL}/?page=app&view=settings`)
    await expect(
      page.getByRole('heading', {
        name: language === 'ar' ? 'الحسابات' : 'Accounts',
        exact: true,
        level: 1,
      }),
    ).toBeVisible()
  })
}
