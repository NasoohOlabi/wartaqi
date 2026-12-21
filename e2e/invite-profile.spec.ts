import { expect, test, type Page } from '@playwright/test'

test.use({ trace: 'off' })

async function checkTemporaryPassword(
  page: Page,
  role: 'teacher' | 'student',
  isMobile: boolean,
  invited: boolean,
) {
  if (isMobile) await page.setViewportSize({ width: 320, height: 680 })
  let signedIn = false
  let setup = true
  let submittedSetup: unknown
  let saves = 0
  let loginCount = 0
  const verifiedPhone = '+12025550110'
  let phone = ''
  const userId = '10000000-0000-4000-8000-000000000001'
  await page.route('**/api/auth/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/sign-in/phone')) {
      const body = route.request().postDataJSON()
      expect(body.phone).toBe(verifiedPhone)
      expect(body.password).toBe('temporary-password')
      loginCount += 1
      signedIn = true
      return route.fulfill({ json: { status: true } })
    }
    if (path.endsWith('/sign-out')) {
      signedIn = false
      return route.fulfill({ json: { success: true } })
    }
    if (!signedIn) return route.fulfill({ json: null })
    const now = new Date().toISOString()
    return route.fulfill({
      json: {
        user: {
          id: userId,
          name: 'Synthetic Student',
          image: null,
          email: 'synthetic@example.test',
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
        session: {
          id: 'session',
          userId,
          token: 'synthetic',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          createdAt: now,
          updatedAt: now,
        },
      },
    })
  })
  await page.route('**/api/me/invitation-profile', async (route) => {
    const body = route.request().postDataJSON()
    if (!('currentPassword' in body)) {
      submittedSetup = body
      saves++
      if (saves === 1) return route.fulfill({ status: 400, json: { error: 'Invalid request' } })
      setup = false
    } else if (setup) {
      expect(body).toEqual({ phone: '987654321', currentPassword: 'temporary-password' })
      phone = body.phone
    } else {
      expect(body).toEqual({
        phone: '987654321',
        currentPassword: 'personal-password',
        newPassword: 'updated-personal-password',
      })
      phone = body.phone
    }
    return route.fulfill({ json: { success: true } })
  })
  await page.route('**/api/me', (route) =>
    route.fulfill({
      json: {
        account: {
          role,
          id: userId,
          name: 'Synthetic Student',
          canRead: true,
          canWrite: role === 'teacher',
          expiresAt: null,
          ...(setup ? { temporaryPasswordLogin: { phone: verifiedPhone } } : {}),
          ...(invited
            ? { invitationProfile: { verifiedPhone, phone: phone || null, requiresSetup: setup } }
            : {}),
        },
      },
    }),
  )
  await page.route('**/api/notebook**', (route) =>
    route.fulfill({
      json: {
        teacher: {
          role,
          id: userId,
          name: 'Synthetic Teacher',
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
  await page.route('**/api/student/attendance**', (route) =>
    route.fulfill({
      json: {
        student: { studentId: userId, name: 'Synthetic Student', group: '' },
        attendance: [],
      },
    }),
  )
  await page.goto('/?page=app&login=phone')
  await page.getByRole('textbox', { name: 'Phone number', exact: true }).fill(verifiedPhone)
  await page.getByLabel('Password', { exact: true }).fill('temporary-password')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\?page=app$/)
  const warning = page.getByText('Your temporary password puts your account at risk.')
  const changePassword = page.getByRole('button', { name: 'Change password', exact: true })
  await expect(warning).toBeVisible()
  await expect(page.getByRole('form', { name: 'Choose a new password' })).toHaveCount(0)
  if (role === 'teacher') {
    await page.getByRole('button', { name: 'Attendance', exact: true }).click()
    await expect(page).toHaveURL(/tab=attendance/)
  } else {
    await expect(page.getByText('No attendance records yet.')).toBeVisible()
  }
  await page.reload()
  await expect(warning).toBeVisible()
  await page.locator('.profile-trigger').click()
  await page.getByRole('button', { name: 'العربية', exact: true }).click()
  await expect(page.getByText('كلمة مرورك مؤقتة. غيّرها لحماية حسابك.')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('button', { name: 'English', exact: true }).click()
  await page.keyboard.press('Escape')
  expect(
    await changePassword.evaluate((button) => button.getBoundingClientRect().height),
  ).toBeGreaterThanOrEqual(44)
  await changePassword.click()
  await expect(page.getByRole('heading', { name: 'Profile settings' })).toBeVisible()
  const save = page.getByRole('button', { name: 'Save password', exact: true })

  const setupForm = page.getByRole('form', { name: 'Choose a new password' })
  const newPassword = setupForm.getByLabel('New password')
  const personalDetails = page.getByRole('form', { name: 'Personal details' })
  const appearance = page.getByRole('form', { name: 'Name and photo' })
  await expect(appearance).toHaveClass('panel')
  await expect(setupForm).toHaveClass('panel')
  await expect(appearance.getByLabel('Name', { exact: true })).toBeVisible()
  await appearance.getByLabel('Name', { exact: true }).fill('Unsaved name')
  if (invited) {
    await expect(personalDetails).toHaveClass('panel')
    await personalDetails.getByLabel('Phone', { exact: true }).fill('987654321')
    await personalDetails.getByLabel('Current password').fill('temporary-password')
    await personalDetails.getByRole('button', { name: 'Save details' }).click()
    await expect(personalDetails.getByRole('status')).toHaveText('Details saved.')
    await expect(setupForm).toBeVisible()
  }
  await expect(setupForm).toHaveAttribute('method', 'post')
  await expect(setupForm.getByLabel('Phone', { exact: true })).toHaveValue(verifiedPhone)
  await expect(setupForm.getByLabel('Phone', { exact: true })).not.toBeEditable()
  await expect(setupForm.getByLabel('Phone', { exact: true })).toHaveAttribute('name', 'username')
  await expect(setupForm.getByLabel('Phone', { exact: true })).toHaveAttribute(
    'autocomplete',
    'username',
  )
  await expect(newPassword).toHaveAttribute('type', 'password')
  await expect(newPassword).toHaveAttribute('name', 'new-password')
  await expect(newPassword).toHaveAttribute('autocomplete', 'new-password')
  await newPassword.evaluate((field) => {
    if (field instanceof HTMLInputElement) field.value = 'personal-password'
  })
  await save.click()
  await expect(setupForm.getByRole('alert')).toBeVisible()
  await save.click()
  await expect.poll(() => submittedSetup).toEqual({ newPassword: 'personal-password' })
  await expect(page.getByRole('status').filter({ hasText: 'Password changed.' })).toBeVisible()
  await expect(setupForm).toHaveCount(0)
  await expect(appearance.getByLabel('Name', { exact: true })).toHaveValue('Unsaved name')
  if (invited) {
    await expect(page.getByRole('heading', { name: 'Personal details' })).toBeVisible()
    await expect(personalDetails.getByLabel('Phone', { exact: true })).toHaveValue('987654321')
    await personalDetails.getByLabel('Current password').fill('personal-password')
    await personalDetails.getByLabel('New password').fill('updated-personal-password')
    await personalDetails.getByRole('button', { name: 'Save details' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Details saved' })).toBeVisible()
    expect(phone).toBe('987654321')
  }
  await page.goBack()
  await expect(page.getByRole('main')).toBeVisible()
  await expect(warning).toHaveCount(0)
  await expect(changePassword).toHaveCount(0)
  expect(loginCount).toBe(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

test('an invited teacher opens attendance before changing their temporary password', ({
  page,
  isMobile,
}) => checkTemporaryPassword(page, 'teacher', isMobile, true))

test('an invited student opens their attendance before changing their temporary password', ({
  page,
  isMobile,
}) => checkTemporaryPassword(page, 'student', isMobile, true))

test('a generated reset opens an existing workspace and offers an optional password change', ({
  page,
  isMobile,
}) => checkTemporaryPassword(page, 'teacher', isMobile, false))

test('phone sign-in is available in Arabic', async ({ page }) => {
  let submitted: unknown
  await page.route('**/api/auth/**', (route) => route.fulfill({ json: null }))
  await page.route('**/api/auth/sign-in/phone', (route) => {
    submitted = route.request().postDataJSON()
    return route.fulfill({ status: 401, json: { error: 'Invalid credentials' } })
  })
  await page.goto('/?page=app')
  await page.getByRole('button', { name: 'العربية', exact: true }).click()
  await page.getByRole('textbox', { name: 'رقم الهاتف', exact: true }).fill('0912345678')
  await page.getByLabel('كلمة المرور', { exact: true }).fill('synthetic-password')
  await page.getByRole('button', { name: 'تسجيل الدخول', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  expect(submitted).toEqual({ phone: '0912345678', password: 'synthetic-password' })
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})
