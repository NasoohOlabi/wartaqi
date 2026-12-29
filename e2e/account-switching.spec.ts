import { expect, test } from '@playwright/test'
import { expectIconOnlyAction } from './recordActions'

test.use({ trace: 'off' })

test('account chooser preserves the current session on failed login and cancel', async ({
  page,
}) => {
  const admin = {
    userId: '10000000-0000-4000-8000-000000000001',
    name: 'Synthetic Admin',
    identifier: 'admin@example.test',
  }
  const teacher = {
    userId: '10000000-0000-4000-8000-000000000002',
    name: 'Synthetic Teacher',
    identifier: '+12025550121',
  }
  let current = admin
  let held = [admin]
  const switches: string[] = []
  await page.route('**/api/device-accounts**', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { accounts: held } })
    const { userId } = route.request().postDataJSON()
    switches.push(userId)
    const selected = held.find((account) => account.userId === userId)
    if (!selected) return route.fulfill({ status: 404 })
    current = selected
    return route.fulfill({ json: { ok: true } })
  })
  await page.route('**/api/auth/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/sign-in/phone')) {
      const body = route.request().postDataJSON()
      expect(body.phone).toBe(teacher.identifier)
      if (body.password !== 'synthetic-password')
        return route.fulfill({ status: 401, json: { error: 'Invalid credentials' } })
      current = teacher
      held = [admin, teacher]
      return route.fulfill({ json: { user: { id: teacher.userId } } })
    }
    const now = new Date().toISOString()
    return route.fulfill({
      json: {
        user: {
          id: current.userId,
          name: current.name,
          email: 'synthetic@example.test',
          emailVerified: true,
          image: null,
          createdAt: now,
          updatedAt: now,
        },
        session: {
          id: 'session',
          userId: current.userId,
          token: 'secret-session-token',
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
        account: {
          role: 'teacher',
          id: current.userId,
          name: current.name,
          canRead: true,
          canWrite: true,
          expiresAt: null,
        },
      },
    }),
  )
  await page.route('**/api/notebook**', (route) =>
    route.fulfill({
      json: {
        teacher: {
          role: 'teacher',
          id: current.userId,
          name: current.name,
          canRead: true,
          canWrite: true,
          expiresAt: null,
        },
        students: [],
        events: [],
        courses: [],
        enrollments: [],
      },
    }),
  )
  await page.goto('/?page=app&view=profile')
  await page.locator('.profile-trigger').click()
  const menu = page.locator('.profile-panel')
  const switchAction = menu.getByRole('button', { name: 'Switch', exact: true })
  await expect(menu.getByText('Synthetic Admin', { exact: true })).toHaveCount(1)
  await expect(menu.locator('.account-list')).toHaveCount(0)
  await switchAction.focus()
  await switchAction.press('Enter')
  const back = menu.getByRole('button', { name: 'Back', exact: true })
  await expectIconOnlyAction(back, 'Back', 'arrow-left')
  await expect(back).toBeFocused()
  await back.click()
  await expect(switchAction).toBeFocused()
  await switchAction.click()
  await expect(
    menu.getByRole('button', { name: /Synthetic Admin.*Current account/ }),
  ).toHaveAttribute('aria-current', 'true')
  await expect(page.locator('.account-choices')).not.toContainText('secret-session-token')
  await page.getByRole('button', { name: 'Sign in to another account' }).click()
  await page.getByRole('textbox', { name: 'Phone number', exact: true }).fill(teacher.identifier)
  await page.getByLabel('Password', { exact: true }).fill('wrong')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.locator('.profile-trigger')).toBeVisible()
  expect(current.userId).toBe(admin.userId)
  await page.goto('/?page=app&login=phone')
  await expect(page.getByRole('heading', { name: 'Sign in to another account' })).toBeVisible()
  await page.getByRole('textbox', { name: 'Phone number', exact: true }).fill(teacher.identifier)
  await page.getByLabel('Password', { exact: true }).fill('synthetic-password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.locator('.profile-trigger')).toBeVisible()
  await expect(page).toHaveURL(/\?page=app$/)
  await page.locator('.profile-trigger').click()
  await expect(menu.getByText('Synthetic Admin')).toHaveCount(0)
  await switchAction.click()
  await expect(
    page.getByRole('button', { name: /Synthetic Teacher.*Current account/ }),
  ).toBeDisabled()
  // Hold the new document after the cookie switch. Physical clicks can still
  // reach the old control even when it exposes aria-disabled to assistive tech.
  const target = page.getByRole('button', { name: /Synthetic Admin/ })
  await expect(target).toBeEnabled()
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  if (!box) throw new Error('Missing account switch button')
  const click = () => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  const resume = Promise.withResolvers<void>()
  let navigating = false
  await page.context().route(
    (url) => url.pathname === '/' && url.searchParams.get('page') === 'app',
    async (route) => {
      navigating = true
      await resume.promise
      await route.continue()
    },
    { times: 1 },
  )
  const landed = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
  try {
    await click()
    await expect.poll(() => navigating).toBe(true)
    await click()
    await click()
  } finally {
    resume.resolve()
  }
  await landed
  const activeAdmin = page.getByRole('button', { name: /Synthetic Admin.*Current account/ })
  await page.locator('.profile-trigger').click()
  await switchAction.click()
  await expect(activeAdmin).toBeDisabled()
  expect(switches).toEqual([admin.userId])
  await page.reload()
  await page.locator('.profile-trigger').click()
  await switchAction.click()
  await expect(activeAdmin).toBeDisabled()
  await back.click()
  await page.getByRole('button', { name: 'العربية', exact: true }).click()
  await menu.getByRole('button', { name: 'تبديل', exact: true }).click()
  await expectIconOnlyAction(
    menu.getByRole('button', { name: 'رجوع', exact: true }),
    'رجوع',
    'arrow-left',
  )
  await expect(page.getByRole('button', { name: 'تسجيل الدخول إلى حساب آخر' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Synthetic Admin.*الحساب الحالي/ })).toBeDisabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
