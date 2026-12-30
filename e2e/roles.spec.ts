import { clickAccountAction, openProfile } from './profileActions'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { compactHeader } from './headerLayout'
import { expectIconOnlyAction } from './recordActions'

test.use({ trace: 'off' })
let auth = ''
let api = ''
const adminId = '10000000-0000-4000-8000-000000000001'
const teacherId = '10000000-0000-4000-8000-000000000002'
const studentUserId = '10000000-0000-4000-8000-000000000003'
const courseId = '40000000-0000-4000-8000-000000000001'
const studentId = '20000000-0000-4000-8000-000000000001'
let origin = ''
test.beforeEach(({ baseURL }) => {
  if (!baseURL) throw new Error('Role tests require the suite preview baseURL')
  origin = baseURL
  auth = `${origin}/api/auth`
  api = `${origin}/api`
})

async function expectSettingsLayout(navigation: Locator) {
  // The four WhatsApp links appear after online write access is confirmed.
  const links = navigation.getByRole('link')
  await expect(links).toHaveCount(10)
  const boxes = await links.evaluateAll((links) =>
    links.map((link) => {
      const { left, right, top, bottom, width, height } = link.getBoundingClientRect()
      return { left, right, top, bottom, width, height, viewport: innerWidth }
    }),
  )
  expect(boxes).toHaveLength(10)
  for (const [index, box] of boxes.entries()) {
    expect(box.width).toBeGreaterThanOrEqual(44)
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.right).toBeLessThanOrEqual(box.viewport)
    for (const other of boxes.slice(0, index)) {
      const separated =
        box.left >= other.right ||
        box.right <= other.left ||
        box.top >= other.bottom ||
        box.bottom <= other.top
      expect(separated).toBe(true)
    }
  }
}

function settingsDirectory(page: Page, ar = false) {
  return page.getByRole('navigation', { name: ar ? 'دليل الإعدادات' : 'Settings directory' })
}

async function expectPhoneNavigation(page: Page) {
  const nav = page.locator('.workspace-rail nav')
  const boxes = await nav.locator('button, a').evaluateAll((controls) =>
    controls.map((control) => {
      const { top, width, height } = control.getBoundingClientRect()
      return { top, width, height }
    }),
  )
  expect(boxes).toHaveLength(6)
  for (const box of boxes) {
    expect(box.width).toBeGreaterThanOrEqual(44)
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(box.top).toBe(boxes[0].top)
  }
  const wrapped = await nav
    .locator('span:visible')
    .evaluateAll((labels) =>
      labels
        .filter(
          (label) =>
            label.getBoundingClientRect().height >
            parseFloat(getComputedStyle(label).lineHeight) + 1,
        )
        .map((label) => label.textContent),
    )
  expect(wrapped).toEqual([])
}

function backToSettings(page: Page) {
  return page.getByRole('button', { name: 'Back to settings', exact: true })
}

async function mockAuth(page: Page, id: string, image: string | null = null) {
  await page.route(`${auth}/**`, async (route) => {
    const request = route.request()
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers':
        request.headers()['access-control-request-headers'] ?? 'content-type',
    }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const now = new Date().toISOString()
    return route.fulfill({
      headers,
      json: {
        user: {
          id,
          name: 'Synthetic User',
          image,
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
function cors(requestedHeaders: string | undefined) {
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': requestedHeaders ?? 'content-type',
  }
}

async function utilityIcon(page: Page, name: string) {
  const profileAction = [
    'Sign out',
    'English',
    '\u0627\u0644\u0639\u0631\u0628\u064a\u0629',
    '\u062a\u0633\u062c\u064a\u0644 \u0627\u0644\u062e\u0631\u0648\u062c',
  ].includes(name)
  if (profileAction) {
    await openProfile(page)
    const action = page.getByRole('button', { name, exact: true })
    await expect(action).toBeVisible()
    await page.keyboard.press('Escape')
    return action
  }
  const opensStudent = name === 'Open student' || name === 'فتح الطالب'
  const button = page.getByRole('button', { name, exact: !opensStudent })
  await expect(button).toBeVisible()
  if (opensStudent) {
    await expect(button).toHaveText('Synthetic Student')
  } else await expect(button).toHaveText('')
  await expect(button).toHaveAttribute('title', /\S/)
  await expect(button.locator('svg[aria-hidden="true"]')).toHaveClass(/lucide/)
  const box = await button.boundingBox()
  expect(box?.width).toBeGreaterThanOrEqual(44)
  expect(box?.height).toBeGreaterThanOrEqual(44)
  return button
}

test('student sees only their attendance and loses it after access is denied', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await mockAuth(
    page,
    studentUserId,
    'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2244%22 height=%2244%22%3E%3Crect width=%2244%22 height=%2244%22 fill=%22teal%22/%3E%3C/svg%3E',
  )
  const paths: string[] = []
  let denied = false
  await page.route(`${api}/**`, async (route) => {
    if (new URL(route.request().url()).pathname.startsWith('/api/auth/')) return route.fallback()
    const req = route.request()
    const headers = cors(req.headers()['access-control-request-headers'])
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const path = new URL(req.url()).pathname
    paths.push(path)
    if (path === '/api/device-accounts')
      return route.fulfill({
        headers,
        json: {
          accounts: [
            {
              userId: studentUserId,
              name: 'Synthetic Student',
              identifier: 'student@example.test',
            },
          ],
        },
      })
    if (path === '/api/me')
      return route.fulfill({
        headers,
        json: {
          account: {
            role: 'student',
            id: studentId,
            name: 'Synthetic Student',
            canRead: true,
            canWrite: false,
            expiresAt: null,
          },
        },
      })
    if (path === '/api/student/attendance' && !denied)
      return route.fulfill({
        headers,
        json: {
          student: { studentId, name: 'Synthetic Student', group: 'Synthetic Group' },
          attendance: [
            { date: '2026-11-12', status: 'present' },
            { date: '2026-11-14', status: 'excused' },
          ],
        },
      })
    return route.fulfill({ status: 403, headers, json: { error: 'Forbidden' } })
  })
  await page.goto(`${origin}/?page=app&view=history`)
  await expect(page.getByRole('heading', { name: 'My attendance' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'History & corrections' })).toHaveCount(0)
  await expect(page.getByText('Synthetic Student')).toBeVisible()
  const identity = page.locator('dl:not(.student-detail-totals)')
  await expect(identity.locator('dt')).toHaveText(['Student', 'Roster level'])
  await expect(identity.locator('dd')).toHaveText(['Synthetic Student', 'Synthetic Group'])
  const totals = page.locator('.student-detail-totals')
  await expect(totals.locator('dt')).toHaveText([
    'present',
    'absent',
    'excused',
    'Recorded sessions',
    'Attendance rate',
  ])
  await expect(totals.locator('dd')).toHaveText(['1', '0', '1', '2', '50.0%'])
  await expect(page.getByText('Attendance by course', { exact: true })).toHaveCount(0)
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    const fields = await identity
      .locator(':scope > div')
      .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top))
    expect(new Set(fields).size).toBe(1)
    expect(
      await page.locator('table').evaluate((table) => table.scrollWidth <= table.clientWidth),
    ).toBe(true)
    await expect(page.locator('td[data-label]').first()).toBeVisible()
  }
  await expect(page.getByText('No attendance recorded today.')).toBeVisible()
  await expect(page.locator('tbody tr').first()).toContainText('2026-11-14')
  await expect(page.locator('tbody tr').first()).toContainText('excused')
  await expect(page.getByText('2026-11-12')).toBeVisible()
  await expect(page.locator('tbody').getByText('present', { exact: true })).toBeVisible()
  await expect(page.locator('.profile-trigger img')).toBeVisible()
  await expect
    .poll(() =>
      page
        .locator('.profile-trigger img')
        .evaluate((image) => image instanceof HTMLImageElement && image.naturalWidth),
    )
    .toBe(44)
  await page.setViewportSize({ width: 320, height: 844 })
  await openProfile(page)
  const menuBounds = await page.locator('.profile-panel').boundingBox()
  expect(menuBounds?.x).toBeGreaterThanOrEqual(0)
  expect(menuBounds ? menuBounds.x + menuBounds.width : 999).toBeLessThanOrEqual(320)
  await page.keyboard.press('Escape')
  await compactHeader(page, '.role-header')
  await expect(page.getByRole('button', { name: /Notes|Students|History|^Settings$/ })).toHaveCount(
    0,
  )
  const studentNav = page.getByRole('navigation', { name: 'Main navigation' })
  await studentNav.getByRole('button', { name: 'Profile settings' }).click()
  await expect(page.getByRole('heading', { name: 'Profile settings' })).toBeVisible()
  await expect(studentNav.getByRole('button', { name: 'Profile settings' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await studentNav.getByRole('button', { name: 'My attendance' }).click()
  await expect(page.getByRole('heading', { name: 'My attendance' })).toBeVisible()
  await clickAccountAction(page, 'العربية')
  await expect(page.getByRole('heading', { name: 'حضوري' })).toBeVisible()
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    const fields = await identity
      .locator(':scope > div')
      .evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top))
    expect(new Set(fields).size).toBe(1)
  }
  await expect(page.locator('tbody').getByText('حاضر', { exact: true })).toBeVisible()
  await compactHeader(page, '.role-header')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({ path: '.artifacts/verification/student-attendance.png', fullPage: true })
  denied = true
  await page.getByRole('button', { name: 'تحديث', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByText('2026-11-12')).toHaveCount(0)
  await expect(page.getByText('Synthetic Student')).toHaveCount(0)
  await expect(totals).toHaveCount(0)
  expect(paths.filter((path) => path === '/api/student/attendance').length).toBeGreaterThanOrEqual(
    2,
  )
  expect(new Set(paths)).toEqual(
    new Set(['/api/me', '/api/student/attendance', '/api/device-accounts']),
  )
})

for (const ar of [false, true]) {
  test(`accounts can be searched, filtered, grouped and sorted in ${ar ? 'Arabic' : 'English'}`, async ({
    page,
  }, testInfo) => {
    const wide = testInfo.project.name === 'chromium'
    await page.setViewportSize({ width: wide ? 1440 : 320, height: 900 })
    await mockAuth(page, adminId)
    if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    const otherTeacher = '10000000-0000-4000-8000-000000000004'
    const pending = '10000000-0000-4000-8000-000000000005'
    const anna = 'Anna Synthetic'
    const maya = 'Maya Synthetic'
    const zain = 'Zain Synthetic'
    const phone = '+12025550183'
    const expiresAt = '2099-05-18T16:00:00.000Z'
    const administrator = {
      role: 'administrator',
      id: adminId,
      name: 'Synthetic Admin',
      canRead: true,
      canWrite: true,
      expiresAt: null,
    }
    const accounts = [
      { authUserId: adminId, name: administrator.name, role: 'administrator', active: true },
      { authUserId: otherTeacher, name: zain, role: 'teacher', active: false },
      { authUserId: studentUserId, name: maya, role: 'student', active: true },
      {
        authUserId: teacherId,
        name: anna,
        role: 'teacher',
        active: true,
        verifiedPhone: phone,
        expiresAt,
      },
      { authUserId: pending, name: 'Pending Synthetic', role: null, active: false },
    ].map((account) => ({
      email: '',
      teacherId: null,
      studentId: null,
      expiresAt: null,
      ...account,
    }))
    const writes: string[] = []
    await page.route(`${api}/**`, async (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path.startsWith('/api/auth/')) return route.fallback()
      if (request.method() === 'POST') writes.push(path)
      if (path === '/api/me') return route.fulfill({ json: { account: administrator } })
      if (path === '/api/device-accounts') return route.fulfill({ json: { accounts: [] } })
      if (path === '/api/notebook')
        return route.fulfill({
          json: { teacher: administrator, students: [], events: [], courses: [], enrollments: [] },
        })
      return route.fulfill({ json: { accounts, teachers: [], students: [] } })
    })
    await page.goto(`${origin}/?page=app&view=settings`)
    const title = ar ? 'الحسابات' : 'Accounts'
    const table = page.getByRole('table', { name: title })
    const heading = page.getByRole('heading', { name: title, exact: true })
    const name = (value: string) => page.getByText(value, { exact: true }).filter({ visible: true })
    // Measure the loaded toolbar, since the loading page has the same heading.
    await expect(name(anna)).toBeVisible()
    await expect(heading).toBeVisible()
    expect(
      await heading.evaluate(
        (element) =>
          element.getBoundingClientRect().height <=
          Math.ceil(parseFloat(getComputedStyle(element).lineHeight)),
      ),
    ).toBe(true)
    await mkdir('.artifacts/verification', { recursive: true })
    await page.screenshot({
      path: `.artifacts/verification/accounts-${wide ? 'desktop' : 'phone'}-${ar ? 'ar' : 'en'}.png`,
      fullPage: true,
    })
    await expect(page.getByText(ar ? 'إدارة' : 'Manage', { exact: true })).toHaveCount(0)
    if (wide) {
      const columns = ar
        ? ['الاسم', 'الدور', 'الحالة', 'هاتف تسجيل الدخول', 'انتهاء الصلاحية', 'الإجراءات']
        : ['Name', 'Role', 'Status', 'Sign-in phone', 'Expires', 'Actions']
      await expect(table.getByRole('columnheader')).toHaveText(columns)
      const teacher = table.getByRole('row', { name: new RegExp(anna) })
      await expect(teacher).toContainText(phone)
      await expect(teacher.locator('time')).toHaveAttribute('datetime', expiresAt)
      await table
        .getByRole('button', { name: `${ar ? 'ترتيب حسب' : 'Sort by'} ${columns[0]}`, exact: true })
        .click()
    } else {
      await expect(table).toHaveCount(0)
      const sort = page.getByRole('button', {
        name: ar ? 'خيارات الفرز' : 'Sort options',
        exact: true,
      })
      await sort.click()
      await page.getByLabel(ar ? 'إضافة عمود' : 'Add column', { exact: true }).selectOption('name')
      await sort.click()
    }
    const rowPosition = (value: string) =>
      name(value).evaluate((element) => element.getBoundingClientRect().top)
    expect(await rowPosition(anna)).toBeLessThan(await rowPosition(maya))
    expect(await rowPosition(maya)).toBeLessThan(await rowPosition(zain))

    const group = page.getByRole('combobox', {
      name: ar ? 'التجميع حسب' : 'Group by',
      exact: true,
    })
    await group.selectOption('role')
    expect(await rowPosition(anna)).toBeLessThan(await rowPosition(zain))
    const positions = [await rowPosition(anna), await rowPosition(maya), await rowPosition(zain)]
    expect(positions[1] < positions[0] || positions[1] > positions[2]).toBe(true)
    await group.selectOption('status')

    const filterName = ar ? 'خيارات التصفية' : 'Filter options'
    await page.getByRole('button', { name: filterName }).click()
    const filters = page.getByRole('dialog', { name: filterName })
    const addFilter = filters.getByLabel(ar ? 'إضافة تصفية' : 'Add filter', { exact: true })
    await addFilter.selectOption('role')
    await filters
      .getByLabel(ar ? 'تصفية الدور' : 'Filter Role', { exact: true })
      .selectOption({ label: ar ? 'معلم' : 'Teacher' })
    await expect(name(maya)).toHaveCount(0)
    await expect(name(zain)).toBeVisible()
    await addFilter.selectOption('status')
    await filters
      .getByLabel(ar ? 'تصفية الحالة' : 'Filter Status', { exact: true })
      .selectOption({ label: ar ? 'نشط' : 'Active' })
    await page.getByRole('button', { name: filterName }).click()
    await expect(name(zain)).toHaveCount(0)
    await expect(name(anna)).toBeVisible()
    await page.reload()
    await expect(group).toHaveValue('status')
    await expect(name(zain)).toHaveCount(0)
    await expect(name(anna)).toBeVisible()
    await page.getByRole('button', { name: ar ? 'مسح التصفية' : 'Clear filters' }).click()
    await expect(name(zain)).toBeVisible()

    const urlBeforeSearch = page.url()
    const search = page.getByRole('searchbox', {
      name: ar ? 'البحث في الحسابات' : 'Search accounts',
    })
    await search.fill('Maya')
    await expect(name(maya)).toBeVisible()
    await expect(name(anna)).toHaveCount(0)
    await search.fill('(202) 555-0183')
    await expect(name(anna)).toBeVisible()
    await expect(name(maya)).toHaveCount(0)
    expect(page.url()).toBe(urlBeforeSearch)
    await search.fill('no matching account')
    await expect(name(anna)).toHaveCount(0)
    await expect(search).toBeVisible()
    await page.getByRole('button', { name: ar ? 'مسح التصفية' : 'Clear filters' }).click()
    await expect(search).toHaveValue('')
    await expect(name(maya)).toBeVisible()
    if (!wide) {
      const summaries = page.locator('.accounts-disclosures summary')
      const summary = summaries.filter({ hasText: anna })
      const studentSummary = summaries.filter({ hasText: maya })
      await expect(summary).toBeVisible()
      await expect(summary).toContainText(ar ? 'معلم · نشط' : 'Teacher · Active')
      await expect(summary.locator('time')).toHaveAttribute('datetime', expiresAt)
      for (const label of [
        'Role',
        'الدور',
        'Status',
        'الحالة',
        'Sign-in phone',
        'هاتف تسجيل الدخول',
        'Expires',
        'انتهاء الصلاحية',
      ]) {
        await expect(summaries.getByText(label, { exact: true })).toHaveCount(0)
      }
      await expect(summaries.getByText('—', { exact: true })).toHaveCount(0)
      await expect(
        studentSummary.locator('.account-summary-metadata').locator('bdi, time'),
      ).toHaveCount(0)
      const phoneValue = summary.locator('bdi[dir="ltr"]')
      await expect(phoneValue).toHaveText(phone)
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 900 })
        expect((await summary.boundingBox())?.height).toBeGreaterThanOrEqual(44)
        expect((await studentSummary.boundingBox())?.height).toBeGreaterThanOrEqual(44)
        expect((await studentSummary.locator('..').boundingBox())?.height).toBeLessThan(72)
        expect(
          await phoneValue.evaluate((element) => {
            const range = document.createRange()
            range.selectNodeContents(element)
            return range.getClientRects().length
          }),
        ).toBe(1)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      }
      await summary.click()
      await expect(summary.locator('..')).toHaveAttribute('open', '')
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(writes).toEqual([])
  })
}

test('administrator assigns roles and creates an assigned student', async ({ page }, testInfo) => {
  await mockAuth(page, adminId)
  const unlinkedTeacherAccountId = '10000000-0000-4000-8000-000000000004'
  const posts: { path: string; body: unknown }[] = []
  let notebookReads = 0
  const board = {
    accounts: [
      {
        authUserId: adminId,
        email: 'admin@example.test',
        name: 'Synthetic Admin',
        role: 'administrator',
        active: true,
        expiresAt: null,
        teacherId: adminId,
        studentId: null,
      },
      {
        authUserId: unlinkedTeacherAccountId,
        email: 'teacher@example.test',
        name: 'Synthetic Teacher',
        role: 'teacher',
        active: true,
        expiresAt: null,
        teacherId: null,
        studentId: null,
      },
      {
        authUserId: studentUserId,
        email: 'student@example.test',
        name: 'Synthetic Account',
        role: null,
        active: false,
        expiresAt: null,
        teacherId: null,
        studentId: null,
      },
    ],
    teachers: [{ teacherId, name: 'Synthetic Teacher', active: true }],
    students: [
      {
        studentId,
        name: 'Synthetic Student',
        firstName: 'Synthetic Student',
        lastName: '',
        group: 'Group A ',
        active: true,
        teacherId,
      },
      {
        studentId: '20000000-0000-4000-8000-000000000002',
        name: 'أحمد محمد علي',
        firstName: 'أحمد محمد',
        lastName: 'علي',
        group: 'المستوى الثاني',
        active: false,
        teacherId,
      },
      {
        studentId: '20000000-0000-4000-8000-000000000003',
        name: 'Mononym',
        firstName: 'Mononym',
        lastName: '',
        group: 'Level C',
        active: true,
        teacherId: null,
      },
    ],
  }
  await page.route(`${api}/**`, async (route) => {
    if (new URL(route.request().url()).pathname.startsWith('/api/auth/')) return route.fallback()
    const req = route.request()
    const headers = cors(req.headers()['access-control-request-headers'])
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const path = new URL(req.url()).pathname
    if (path === '/api/notebook') {
      notebookReads++
      return route.fulfill({
        headers,
        json: {
          teacher: {
            role: 'administrator',
            id: adminId,
            name: 'Synthetic Admin',
            canRead: true,
            canWrite: true,
            expiresAt: null,
          },
          students: [
            {
              kind: 'student',
              studentId,
              name: 'Synthetic Student',
              group: board.students[0].group,
              active: true,
            },
          ],
          events: [],
          courses: [{ id: courseId, name: 'Synthetic course', open: true }],
          enrollments: [
            {
              id: studentId,
              courseId,
              studentId,
              level: 'Group A',
              practical: null,
              theory: null,
              active: true,
            },
          ],
        },
      })
    }
    if (path === '/api/me')
      return route.fulfill({
        headers,
        json: {
          account: {
            role: 'administrator',
            id: adminId,
            name: 'Synthetic Admin',
            canRead: true,
            canWrite: true,
            expiresAt: null,
          },
        },
      })
    if (path === '/api/device-accounts')
      return route.fulfill({
        headers,
        json: {
          accounts: [
            { userId: adminId, name: 'Synthetic Admin', identifier: 'admin@example.test' },
          ],
        },
      })
    if (req.method() === 'POST') {
      const body = req.postDataJSON()
      posts.push({ path, body })
      if (path === '/api/admin/students') {
        const student = board.students.find(({ studentId }) => studentId === body.studentId)
        if (student) {
          const { expectedGroup, group, ...profile } = body
          if (expectedGroup !== undefined && expectedGroup !== student.group)
            return route.fulfill({ status: 409, headers, json: { error: 'Conflict' } })
          Object.assign(student, profile, {
            group: expectedGroup === undefined ? student.group : group,
            name: [body.firstName, body.lastName].filter(Boolean).join(' '),
          })
        }
      }
    }
    return route.fulfill({ headers, json: board })
  })
  await page.goto(`${origin}/?page=app`)
  await expect(page.getByRole('button', { name: 'Take attendance' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Accounts' })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Accounts' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Add student', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Add student', level: 1 })).toBeVisible()
  await expect(page.locator('form.role-editor').getByLabel('First name')).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
  await expect(
    page.locator('form.role-editor').getByRole('checkbox', { name: 'Active', exact: true }),
  ).toHaveCount(0)
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  await expect(navigation.getByRole('button', { name: 'Dashboard' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open notebook', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Sort options' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Filter options' })).toHaveCount(0)
  await clickAccountAction(page, 'العربية')
  await expect(page.getByRole('button', { name: 'فتح الدفتر', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'حفظ الطالب' })).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'خيارات الفرز' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'خيارات التصفية' })).toHaveCount(0)
  await expect(
    page
      .getByRole('navigation', { name: 'التنقل الرئيسي' })
      .getByRole('button', { name: 'الرئيسية' }),
  ).toBeVisible()
  await clickAccountAction(page, 'English')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Accounts' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Take attendance' })).toBeVisible()
  await page.getByRole('button', { name: 'Add student', exact: true }).click()
  await page.locator('form.role-editor').getByLabel('First name').fill('Synthetic Direct')
  await page.locator('form.role-editor').getByLabel('Last name').fill('Student')
  await page.locator('form.role-editor').getByLabel('Level', { exact: true }).fill('Group B')
  await expect(page.locator('form.role-editor').getByLabel('Teacher', { exact: true })).toHaveCount(
    0,
  )
  await page.getByRole('button', { name: 'Save student' }).click()
  await expect(page.getByRole('button', { name: 'Take attendance' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Accounts' })).toHaveCount(0)
  expect(posts[0].path).toBe('/api/admin/students')
  expect(posts[0].body).toMatchObject({ teacherId: null })
  expect(posts[0].body).not.toHaveProperty('active')
  posts.length = 0
  await navigation.getByRole('button', { name: 'Dashboard' }).click()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Take attendance' })).toBeVisible()
  await page.goto(`${origin}/?page=app&view=invalid`)
  await page.getByRole('button', { name: 'Take attendance' }).click()
  await page.getByLabel(/Change course/).click()
  await page.getByRole('button', { name: 'Synthetic course', exact: true }).click()
  await page.getByLabel(/Change course/).click()
  await page.getByRole('button', { name: 'Make default', exact: true }).click()
  await expect(page.getByLabel('Attendance for Synthetic Student')).toBeVisible()
  await clickAccountAction(page, 'Settings')
  await expect(page).toHaveURL(/settingsSection=hub/)
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Open notebook', exact: true })).toHaveCount(0)
  await navigation.getByRole('button', { name: 'Dashboard' }).click()
  await expect(page.getByRole('button', { name: 'Take attendance' })).toBeVisible()
  await navigation.getByRole('button', { name: 'Attendance' }).click()
  await expect(page.getByLabel('Attendance for Synthetic Student')).toBeVisible()
  await page.goBack()
  await expect(page.locator('.dashboard')).toBeVisible()
  await navigation.getByRole('button', { name: 'Courses' }).click()
  await expect(page).toHaveURL(/view=courses/)
  await page.goBack()
  await navigation.getByRole('button', { name: 'Students' }).click()
  await expect(page.getByRole('heading', { name: 'Your students', exact: true })).toBeVisible()
  await page.goto(`${origin}/?page=app&view=settings&account=${unlinkedTeacherAccountId}`)
  await expect(page.getByLabel('Sign-in phone number')).toHaveValue('')
  await expect(page.getByLabel('Role')).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Role')).toBeVisible()
  await page.getByRole('button', { name: 'Back to accounts' }).click()
  await expect(page.getByText('admin@example.test')).toHaveCount(0)
  await page.goForward()
  await expect(page.getByLabel('Role')).toBeVisible()
  await page.goto(`${origin}/?page=app&view=settings&account=missing`)
  await expect(page.getByText('Account unavailable')).toBeVisible()
  expect(posts).toHaveLength(0)
  await page.goto(`${origin}/?page=app&view=settings`)
  const accountsHeading = page.getByRole('heading', { name: 'Accounts', exact: true })
  await expect(accountsHeading).toBeVisible()
  await page.goto(`${origin}/?page=app&view=administration`)
  await expect(accountsHeading).toBeVisible()
  await backToSettings(page).click()
  const directory = settingsDirectory(page)
  for (const name of [
    'Accounts',
    'Students',
    'Teachers',
    'Courses',
    'History & corrections',
    'Telegram',
  ]) {
    await expect(directory.getByRole('link', { name, exact: true })).toBeVisible()
  }
  await expectSettingsLayout(directory)
  const studentsSection = directory.getByRole('link', { name: 'Students', exact: true })
  await studentsSection.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(studentsSection).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/settingsSection=students/)
  const studentsHeading = page.getByRole('heading', { name: 'Students', exact: true })
  await expect(studentsHeading).toBeVisible()
  await expect(page.getByRole('region', { name: 'Student list' })).toBeVisible()
  await page.reload()
  await expect(studentsHeading).toBeVisible()
  await page.goBack()
  await expect(directory).toBeVisible()

  await mkdir('.artifacts/verification', { recursive: true })
  const originalViewport = page.viewportSize()
  await page.setViewportSize({ width: 320, height: 844 })
  await expectSettingsLayout(directory)
  await clickAccountAction(page, 'العربية')
  await clickAccountAction(page, 'داكن')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  const arabicDirectory = settingsDirectory(page, true)
  await expect(arabicDirectory).toBeVisible()
  await expectSettingsLayout(arabicDirectory)
  await page.screenshot({
    path: `.artifacts/verification/settings-navigation-ar-320-${testInfo.project.name}.png`,
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await expectSettingsLayout(arabicDirectory)
  const arabicAccounts = arabicDirectory.getByRole('link', { name: 'الحسابات', exact: true })
  await arabicAccounts.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(arabicAccounts).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'الحسابات', exact: true })).toBeVisible()
  await clickAccountAction(page, 'فاتح')
  await clickAccountAction(page, 'English')
  if (originalViewport) await page.setViewportSize(originalViewport)
  await expect(accountsHeading).toBeVisible()
  await expect(page.getByText('admin@example.test')).toHaveCount(0)
  await expect(page.getByRole('combobox', { name: 'Role', exact: true })).toHaveCount(0)
  await page.screenshot({
    path: `.artifacts/verification/settings-overview-${testInfo.project.name}.png`,
    fullPage: true,
  })
  await page.setViewportSize({ width: 320, height: 844 })
  const account = page.locator('details').filter({ hasText: 'Synthetic Account' })
  const accountSummary = account.locator('summary')
  await accountSummary.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(accountSummary).toBeFocused()
  await expect(accountSummary).not.toContainText('Manage')
  await page.keyboard.press('Enter')
  await expect(account.getByLabel('Role')).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(account.getByLabel('Role')).toBeFocused()
  await expect(account.getByLabel('Role')).toHaveCSS('outline-style', 'solid')
  await page.screenshot({
    path: `.artifacts/verification/settings-editor-${testInfo.project.name}.png`,
    fullPage: true,
  })
  await page.setViewportSize({ width: 320, height: 844 })
  const lastControl = page.locator('.workspace-main button:visible').last()
  await lastControl.scrollIntoViewIfNeeded()
  const controlBox = await lastControl.boundingBox()
  const navBox = await page.locator('.workspace-rail nav').boundingBox()
  expect(controlBox && navBox && controlBox.y + controlBox.height <= navBox.y).toBe(true)
  await expectPhoneNavigation(page)
  await clickAccountAction(page, 'العربية')
  await expect(
    account.getByRole('button', { name: 'إعادة تعيين كلمة المرور', exact: true }),
  ).toBeVisible()
  await clickAccountAction(page, 'داكن')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    await accountSummary.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await expect(accountSummary).toBeFocused()
    await expect(accountSummary).not.toContainText('إدارة')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
    if (width === 320) await expectPhoneNavigation(page)
  }
  await page.screenshot({
    path: `.artifacts/verification/settings-editor-ar-${testInfo.project.name}.png`,
    fullPage: true,
  })
  await clickAccountAction(page, 'فاتح')
  await clickAccountAction(page, 'English')
  await account.getByLabel('Role').selectOption('student')
  await expect(account.locator('select').nth(1).locator(`option[value="${studentId}"]`)).toHaveText(
    'Synthetic Student',
  )
  await account.locator('select').nth(1).selectOption(studentId)
  await account.getByRole('button', { name: 'Save account' }).click()
  await expect(page.getByRole('status')).toHaveText('Saved.')
  expect(posts[0]).toEqual({
    path: '/api/admin/accounts/grant',
    body: { role: 'student', authUserId: studentUserId, studentId, expiresAt: null },
  })
  if (testInfo.project.name === 'mobile') {
    await page.locator('summary').filter({ hasText: 'Synthetic Teacher' }).click()
  } else {
    await page.setViewportSize({ width: 1440, height: 900 })
    const label = 'Edit account: Synthetic Teacher'
    const edit = page.getByRole('link', { name: label })
    await expectIconOnlyAction(edit, label, 'pencil')
    await edit.click()
    await expect(page).toHaveURL(new RegExp(`account=${unlinkedTeacherAccountId}`))
  }
  const teacherEditor =
    testInfo.project.name === 'mobile'
      ? page
          .locator('details')
          .filter({ has: page.locator('summary').filter({ hasText: 'Synthetic Teacher' }) })
          .locator('.account-editor')
      : page.locator('.account-editor')
  const verifiedPhone = '+12025550150'
  let verification: unknown
  await page.route('**/api/admin/accounts/verify-phone', async (route) => {
    verification = route.request().postDataJSON()
    const savedTeacher = board.accounts.find(
      (account) => account.authUserId === unlinkedTeacherAccountId,
    )
    Object.assign(savedTeacher ?? {}, { verifiedPhone })
    return route.fulfill({ json: board })
  })
  const verifyPhone = teacherEditor.getByRole('button', { name: 'Confirm phone' })
  await expect(verifyPhone).toBeDisabled()
  const phoneInput = teacherEditor.getByLabel('Sign-in phone number')
  await phoneInput.fill(verifiedPhone)
  await phoneInput.press('Enter')
  expect(posts).toHaveLength(1)
  expect(verification).toBeUndefined()
  await verifyPhone.click()
  await expect(phoneInput).toHaveValue(verifiedPhone)
  expect(verification).toEqual({
    authUserId: unlinkedTeacherAccountId,
    phone: verifiedPhone,
    phoneConfirmed: true,
  })
  const resetRequests: unknown[] = []
  const temporaryPassword = randomBytes(12).toString('base64url')
  await page.route('**/api/admin/accounts/reset-password-generated', async (route) => {
    resetRequests.push(route.request().postDataJSON())
    return route.fulfill({
      json: {
        loginIdentifier: verifiedPhone,
        loginMethod: 'phone',
        temporaryPassword,
      },
    })
  })
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  for (const locale of ['English', 'العربية']) {
    const arabic = locale === 'العربية'
    if ((await page.locator('html').getAttribute('lang')) !== (arabic ? 'ar' : 'en'))
      await clickAccountAction(page, locale)
    await clickAccountAction(page, arabic ? 'داكن' : 'Light')
    const saveTeacher = teacherEditor.getByRole('button', {
      name: arabic ? 'حفظ بيانات المعلم' : 'Save teacher',
    })
    for (const width of testInfo.project.name === 'mobile' ? [320, 390] : [1440]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(saveTeacher).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
    await teacherEditor.screenshot({
      path: `.artifacts/verification/settings-teacher-${testInfo.project.name}-${arabic ? 'ar' : 'en'}.png`,
    })
    const reset = teacherEditor.getByRole('button', {
      name: arabic ? 'إعادة تعيين كلمة المرور' : 'Reset password',
    })
    await expect(teacherEditor.locator('input[type=password]')).toHaveCount(0)
    await reset.click()
    const dialog = page.getByRole('dialog')
    const message = dialog.getByRole('textbox')
    await expect(message).toBeVisible()
    await expect(message).toHaveAttribute('readonly')
    await expect(message).toHaveCSS('direction', arabic ? 'rtl' : 'ltr')
    const value = await message.inputValue()
    expect(value).toContain(verifiedPhone)
    expect(value).toContain(temporaryPassword)
    expect(value.split('\n')).toContain(`${origin}/?page=app&login=phone`)
    for (const width of testInfo.project.name === 'mobile' ? [320, 390] : [1440]) {
      await page.setViewportSize({ width, height: 900 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      const box = await dialog.boundingBox()
      expect(box?.x).toBeGreaterThanOrEqual(0)
      expect(box ? box.x + box.width : Infinity).toBeLessThanOrEqual(width)
      expect(await message.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
    }
    await dialog.screenshot({
      path: `.artifacts/verification/password-reset-${testInfo.project.name}-${arabic ? 'ar' : 'en'}.png`,
    })
    const copy = dialog.getByRole('button', { name: arabic ? 'نسخ الرسالة' : 'Copy message' })
    await copy.click()
    await expect
      .poll(() =>
        page.evaluate(async () => (await navigator.clipboard.readText()).replaceAll('\r\n', '\n')),
      )
      .toBe(value)
    if (arabic) {
      await page.evaluate(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          configurable: true,
          value: () => Promise.reject(new DOMException('Clipboard denied', 'NotAllowedError')),
        })
      })
      await copy.click()
      await expect(dialog.getByRole('status')).toContainText('انسخها يدوياً')
      await expect(message).toBeFocused()
      expect(
        await message.evaluate((field) =>
          field instanceof HTMLTextAreaElement
            ? field.value.slice(field.selectionStart, field.selectionEnd)
            : '',
        ),
      ).toBe(value)
      await dialog.getByRole('button', { name: 'إغلاق' }).click()
    } else {
      await page.keyboard.press('Escape')
    }
    await expect(dialog).toHaveCount(0)
    await expect(reset).toBeFocused()
  }
  expect(resetRequests).toEqual([
    { authUserId: unlinkedTeacherAccountId },
    { authUserId: unlinkedTeacherAccountId },
  ])
  await clickAccountAction(page, 'English')
  await clickAccountAction(page, 'Light')
  await expect(teacherEditor.getByLabel('Access')).toHaveCount(0)
  const expires = '2099-05-18T16:00'
  await teacherEditor.getByLabel('Name', { exact: true }).fill('Updated Synthetic Teacher')
  await teacherEditor.getByLabel('Expires (optional)').fill(expires)
  await teacherEditor.getByRole('button', { name: 'Save teacher' }).click()
  await expect.poll(() => posts.length).toBe(2)
  expect(posts[1]).toEqual({
    path: '/api/admin/accounts/grant',
    body: {
      role: 'teacher',
      authUserId: unlinkedTeacherAccountId,
      name: 'Updated Synthetic Teacher',
      expiresAt: await page.evaluate((value) => new Date(value).toISOString(), expires),
    },
  })
  if (testInfo.project.name !== 'mobile')
    await page.getByRole('button', { name: 'Back to accounts' }).click()
  await backToSettings(page).click()
  await directory.getByRole('link', { name: 'Students', exact: true }).click()
  await expect(page.getByLabel('Role')).toHaveCount(0)
  await backToSettings(page).click()
  await directory.getByRole('link', { name: 'Accounts', exact: true }).click()
  await expect(accountsHeading).toBeVisible()
  await expect(page.getByRole('table', { name: 'Accounts' })).toHaveCount(
    testInfo.project.name === 'mobile' ? 0 : 1,
  )
  await expect(page.getByRole('combobox', { name: 'Role', exact: true })).toHaveCount(0)
  await backToSettings(page).click()
  await directory.getByRole('link', { name: 'Students', exact: true }).click()
  const list = page.getByRole('region', { name: 'Student list' })
  await list.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(list).toBeFocused()
  await expect(list).toHaveCSS('outline-style', 'none')
  await expect(list).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(
    list.locator('thead th > button.table-sort, thead th:not(:has(button.table-sort))'),
  ).toHaveText([
    'First name',
    'Last name',
    'Level',
    'WhatsApp',
    'Location',
    'Birth year',
    'Teacher',
    'Actions',
  ])
  await expect(list.locator('th[scope="col"]')).toHaveCount(8)
  const rows = list.locator('tbody tr')
  await expect(rows.nth(0).locator('td')).toHaveText([
    'Synthetic Student',
    '—',
    'Group A',
    '—',
    '—',
    '—',
    'Synthetic Teacher',
    '',
  ])
  await expect(rows.nth(1).locator('td')).toHaveText(
    [
      testInfo.project.name === 'mobile' ? 'أحمد محمد علي' : 'أحمد محمد',
      'علي',
      'المستوى الثاني',
      '—',
      '—',
      '—',
      'Synthetic Teacher',
      '',
    ],
    { useInnerText: true },
  )
  await expect(rows.nth(2).locator('td')).toHaveText([
    'Mononym',
    '—',
    'Level C',
    '—',
    '—',
    '—',
    'Unassigned',
    '',
  ])
  await rows.nth(2).getByRole('button', { name: 'Edit' }).click()
  await expect(page.locator('form.role-editor').getByLabel('Teacher')).toHaveValue('')
  await page.locator('form.role-editor').getByLabel('Teacher').selectOption(teacherId)
  await page.getByRole('button', { name: 'Save student' }).click()
  await expect.poll(() => posts.length).toBe(3)
  expect(posts.at(-1)?.body).toMatchObject({ teacherId })
  posts.pop()
  await page.screenshot({
    path: `.artifacts/verification/student-table-${testInfo.project.name}.png`,
    fullPage: true,
  })
  await rows.nth(1).getByRole('button', { name: 'Edit' }).click()
  await expect(page.locator('form.role-editor').getByLabel('First name')).toHaveValue('أحمد محمد')
  await expect(page.locator('form.role-editor').getByLabel('Last name')).toHaveValue('علي')
  await page.locator('form.role-editor').getByLabel('Last name').fill('خالد')
  await page.getByLabel('WhatsApp number').fill('+963 123')
  await page.locator('form.role-editor').getByLabel('Location').fill('Area')
  await page.locator('form.role-editor').getByLabel('Birth year').fill('2000')
  await page.getByRole('button', { name: 'Save student' }).click()
  await expect.poll(() => posts.length).toBe(3)
  expect(posts[2]).toEqual({
    path: '/api/admin/students',
    body: {
      studentId: '20000000-0000-4000-8000-000000000002',
      firstName: 'أحمد محمد',
      lastName: 'خالد',
      group: 'المستوى الثاني',
      teacherId,
      whatsapp: '+963 123',
      location: 'Area',
      birthYear: 2000,
    },
  })
  posts.pop()
  await rows.nth(1).getByRole('button', { name: 'Edit' }).click()
  await expect(page.locator('form.role-editor').getByLabel('First name')).toHaveValue('أحمد محمد')
  await expect(page.locator('form.role-editor').getByLabel('Last name')).toHaveValue('خالد')
  await expect(page.getByLabel('WhatsApp number')).toHaveValue('+963 123')
  await expect(page.locator('form.role-editor').getByLabel('Location')).toHaveValue('Area')
  await expect(page.locator('form.role-editor').getByLabel('Birth year')).toHaveValue('2000')
  if (testInfo.project.name === 'mobile') {
    await page.setViewportSize({ width: 320, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
  }
  await page.locator('form.role-editor').screenshot({
    path: `.artifacts/verification/student-profile-${testInfo.project.name}-en.png`,
  })
  await clickAccountAction(page, 'العربية')
  const birthYear = page.locator('form.role-editor').getByLabel('سنة الميلاد')
  await expect(birthYear).toHaveValue('2000')
  // Keep the numeric keypad and allow Arabic-Indic digits in the same field.
  await expect(birthYear).toHaveAttribute('inputmode', 'numeric')
  await birthYear.fill('٢٠٠٠')
  await expect(birthYear).toHaveValue('٢٠٠٠')
  await page.locator('form.role-editor').screenshot({
    path: `.artifacts/verification/student-profile-${testInfo.project.name}-ar.png`,
  })
  await clickAccountAction(page, 'English')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.setViewportSize({ width: 320, height: 844 })
  async function checkStudentWidths(arabic: boolean) {
    const register = page.getByRole('region', { name: arabic ? 'قائمة الطلاب' : 'Student list' })
    const studentRows = register.locator('tbody tr')
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      expect(await register.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
      const compactRow = studentRows.nth(0)
      const edit = compactRow.getByRole('button', { name: arabic ? 'تعديل' : 'Edit' })
      await expect(edit).toBeVisible()
      if (testInfo.project.name !== 'mobile') continue

      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      const cells = register.locator('tbody td')
      expect(
        await cells.evaluateAll((elements) =>
          elements.every((cell) => getComputedStyle(cell, '::before').display === 'none'),
        ),
      ).toBe(true)
      await expect(compactRow.locator('.role-student-empty')).toHaveCount(4)
      expect(
        await compactRow
          .locator('td')
          .evaluateAll((elements) =>
            elements.map((cell) => getComputedStyle(cell).display !== 'none'),
          ),
      ).toEqual([true, false, true, false, false, false, true, true])
      const editedCells = studentRows.nth(1).locator('td')
      expect(
        await editedCells.evaluateAll((elements) =>
          elements.map((cell) => getComputedStyle(cell).display !== 'none'),
        ),
      ).toEqual([true, false, true, true, true, true, true, true])
      await expect(studentRows.nth(1).locator('.role-student-first')).toHaveText('أحمد محمد خالد')

      const rowBox = await compactRow.boundingBox()
      const editBox = await edit.boundingBox()
      const nameBox = await compactRow.locator('.role-student-first').boundingBox()
      if (!rowBox || !editBox || !nameBox) throw new Error('A compact student row is hidden')
      expect(rowBox.height).toBeLessThan(85)
      expect(editBox.width).toBeGreaterThanOrEqual(44)
      expect(editBox.height).toBeGreaterThanOrEqual(44)
      expect(editBox.y).toBeLessThan(nameBox.y + nameBox.height)
    }
  }
  await checkStudentWidths(false)
  await clickAccountAction(page, 'العربية')
  await expect(
    page.locator('thead th > button.table-sort, thead th:not(:has(button.table-sort))'),
  ).toHaveText([
    'الاسم الأول',
    'اسم العائلة',
    'المستوى',
    'واتساب',
    'المنطقة',
    'سنة الميلاد',
    'المعلم',
    'الإجراءات',
  ])
  if (testInfo.project.name === 'mobile') await checkStudentWidths(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await page.screenshot({
    path: `.artifacts/verification/student-table-ar-${testInfo.project.name}.png`,
    fullPage: true,
  })
  await clickAccountAction(page, 'English')
  await page.getByRole('button', { name: 'Add student' }).click()
  await page.locator('form.role-editor').getByLabel('First name').fill('Synthetic New')
  await expect(list).toHaveCount(0)
  await page.locator('form.role-editor').getByLabel('Last name').fill('Student')
  await page.locator('form.role-editor').getByLabel('Level', { exact: true }).fill('Group B')
  await page.getByRole('button', { name: 'Save student' }).click()
  await expect.poll(() => posts.length).toBe(3)
  expect(posts[2].path).toBe('/api/admin/students')
  expect(posts[2].body).toEqual({
    studentId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    firstName: 'Synthetic New',
    lastName: 'Student',
    group: 'Group B',
    teacherId: null,
    whatsapp: null,
    location: null,
    birthYear: null,
  })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({ path: '.artifacts/verification/role-administration.png', fullPage: true })
  await utilityIcon(page, 'Sign out')
  await utilityIcon(page, 'Refresh')
  for (const width of [320, 390, 844]) {
    await page.setViewportSize({ width, height: 844 })
    await compactHeader(page, '.role-header')
  }
  await clickAccountAction(page, 'العربية')
  for (const width of [320, 390, 844]) {
    await page.setViewportSize({ width, height: 844 })
    await compactHeader(page, '.role-header')
  }
  await expect(page.getByRole('button', { name: 'فتح الدفتر', exact: true })).toHaveCount(0)
  await page.screenshot({
    path: '.artifacts/verification/compact-role-header-ar.png',
    fullPage: true,
  })
  await clickAccountAction(page, 'English')
  await navigation.getByRole('button', { name: 'Dashboard' }).click()
  await expect(page.locator('.workspace')).toBeVisible()
  await page.getByRole('button', { name: 'Students', exact: true }).click()
  await openProfile(page)
  await expect(
    page.locator('.profile-panel').getByRole('button', { name: 'Settings', exact: true }),
  ).toBeVisible()
  await page.keyboard.press('Escape')
  await utilityIcon(page, 'Sign out')
  await utilityIcon(page, 'العربية')
  for (const width of [320, 390, 844]) {
    await page.setViewportSize({ width, height: 844 })
    await compactHeader(page, '.workspace-topline')
  }
  const refresh = await utilityIcon(page, 'Refresh')
  await expect(refresh).toBeEnabled()
  const readsBeforeRefresh = notebookReads
  await refresh.click()
  await expect.poll(() => notebookReads).toBeGreaterThan(readsBeforeRefresh)
  await utilityIcon(page, 'Open student')
  await clickAccountAction(page, 'العربية')
  await openProfile(page)
  await expect(page.locator('.profile-panel button').nth(1)).toBeVisible()
  await page.keyboard.press('Escape')
  await utilityIcon(page, 'تسجيل الخروج')
  await utilityIcon(page, 'تحديث')
  await utilityIcon(page, 'فتح الطالب')
  for (const width of [320, 390, 844]) {
    await page.setViewportSize({ width, height: 844 })
    await compactHeader(page, '.workspace-topline')
  }
  await page.screenshot({ path: '.artifacts/verification/utility-icons-ar.png', fullPage: true })
  await clickAccountAction(page, 'English')
  const openStudent = await utilityIcon(page, 'Open student')
  await openStudent.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(new RegExp(`student=${studentId}`))
  await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit student', exact: true }).click()
  await expect(page).toHaveURL(/view=edit-student/)
  await expect(page.locator('form.role-editor').getByLabel('First name')).toHaveValue(
    'Synthetic Student',
  )
  await page.reload()
  await expect(page.locator('form.role-editor').getByLabel('First name')).toHaveValue(
    'Synthetic Student',
  )
  const level = page.locator('form.role-editor').getByLabel('Level', { exact: true })
  await expect(level).toBeEditable()
  await expect(level).toHaveValue('Group A ')
  board.students[0].group = 'Promoted level '
  await page.locator('form.role-editor').getByLabel('Teacher').selectOption('')
  const savedStudent = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/admin/students') && response.request().method() === 'POST',
  )
  await page.getByRole('button', { name: 'Save student' }).click()
  await savedStudent
  const unchangedLevel = posts.pop()
  expect(unchangedLevel).toMatchObject({
    path: '/api/admin/students',
    body: { studentId, teacherId: null, group: 'Group A' },
  })
  expect(unchangedLevel?.body).not.toHaveProperty('expectedGroup')
  await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit student', exact: true }).click()
  await expect(level).toHaveValue('Promoted level ')
  await level.fill('Edited level')
  board.students[0].group = 'Newer level'
  const refreshedBoard = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/admin' && response.ok(),
  )
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await refreshedBoard
  await expect(level).toHaveValue('Edited level')
  await page.getByRole('button', { name: 'Save student' }).click()
  await expect(page.getByRole('alert')).toHaveText(
    'This student changed while you were editing. Reopen this form and try again.',
  )
  expect(posts.pop()?.body).toMatchObject({
    studentId,
    group: 'Edited level',
    expectedGroup: 'Promoted level ',
  })
  await expect(level).toHaveValue('Edited level')
  await page.getByRole('button', { name: 'Back to student' }).click()
  await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
  await page.getByRole('button', { name: 'Edit student', exact: true }).click()
  await expect(level).toHaveValue('Newer level')
  await level.clear()
  await page.getByRole('button', { name: 'Save student' }).click()
  await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
  expect(posts.pop()?.body).toMatchObject({
    studentId,
    group: '',
    expectedGroup: 'Newer level',
  })
  await page.getByRole('button', { name: 'Edit student', exact: true }).click()
  await page.reload()
  await expect(level).toHaveValue('')
  await page.goto(`${origin}/?page=app&view=settings&student=missing`)
  await expect(page.getByText('Student unavailable')).toBeVisible()
  await expect(page.locator('form.role-editor')).toHaveCount(0)
  await page.goto(`${origin}/?page=app&view=student&student=${studentId}&course=${courseId}`)
  await page.getByRole('button', { name: 'Take attendance' }).click()
  await expect(page.getByLabel('Attendance for Synthetic Student')).toBeVisible()
  if (testInfo.project.name === 'mobile') {
    await page.setViewportSize({ width: 390, height: 844 })
    await clickAccountAction(page, 'العربية')
    await page.getByRole('button', { name: 'Synthetic Student', exact: true }).click()
    await page.getByRole('button', { name: 'تعديل الطالب', exact: true }).click()
    const arabicLevel = page.locator('form.role-editor').getByLabel('المستوى', { exact: true })
    await expect(arabicLevel).toHaveValue('')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
    await arabicLevel.fill('المستوى الثالث')
    await page.getByRole('button', { name: 'حفظ الطالب', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'معلومات الطالب' })).toBeVisible()
    expect(posts.pop()?.body).toMatchObject({
      studentId,
      group: 'المستوى الثالث',
      expectedGroup: '',
    })
    await page.getByRole('button', { name: 'تعديل الطالب', exact: true }).click()
    await expect(arabicLevel).toHaveValue('المستوى الثالث')
    await clickAccountAction(page, 'English')
  }
  await clickAccountAction(page, 'Settings')
  await directory.getByRole('link', { name: 'Accounts', exact: true }).click()
  await expect(accountsHeading).toBeVisible()
  board.accounts.splice(1)
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(page.getByText('No other accounts.')).toBeVisible()
  await clickAccountAction(page, 'العربية')
  await expect(page.getByText('لا توجد حسابات أخرى.')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  expect(posts).toHaveLength(3)
})
