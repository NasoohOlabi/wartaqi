import { mockSyntheticNotebook } from './syntheticNotebook'
import { clickAccountAction } from './profileActions'
import { expect, test } from '@playwright/test'
import { expectMobileBack } from './headerLayout'
import { expectIconOnlyAction } from './recordActions'

test('profile menu preserves the attendance mark and dismisses', async ({ page }) => {
  await mockSyntheticNotebook(page)
  await page.goto('/?page=app')
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  const attendance = page.getByRole('group', { name: / Omar$/ })
  await attendance.getByRole('button', { name: 'present', exact: true }).click()
  const trigger = page.locator('.profile-trigger')
  await expect(trigger.locator('svg')).toBeVisible()
  await trigger.click()
  await page
    .getByRole('button', { name: '\u0627\u0644\u0639\u0631\u0628\u064a\u0629', exact: true })
    .click()
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  const menu = await page.locator('.profile-panel').boundingBox()
  expect(menu?.x).toBeGreaterThanOrEqual(0)
  expect(menu ? menu.x + menu.width : Infinity).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0)
  await expect(attendance.getByRole('button', { pressed: true })).toHaveAccessibleName('حاضر')
  await page.keyboard.press('Escape')
  await expect(page.locator('.profile-panel')).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await trigger.click()
  await page.locator('main').click({ position: { x: 5, y: 5 } })
  await expect(page.locator('.profile-panel')).toHaveCount(0)
  await trigger.click()
  await clickAccountAction(page, 'English')
  await clickAccountAction(page, 'Sign out')
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
})

for (const role of ['administrator', 'teacher', 'student']) {
  test(`${role} can update their own profile and preferences`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 800 })
    let name = 'Synthetic User'
    let image: string | null = null
    let failNext = false
    const userId = '10000000-0000-4000-8000-000000000001'
    await page.route('**/api/auth/**', async (route) => {
      if (new URL(route.request().url()).pathname.endsWith('/update-user')) {
        if (failNext) {
          failNext = false
          return route.fulfill({ status: 500, json: { message: 'Synthetic failure' } })
        }
        const body = route.request().postDataJSON()
        name = body.name
        if ('image' in body) image = body.image
        return route.fulfill({ json: { status: true } })
      }
      const now = new Date().toISOString()
      return route.fulfill({
        json: {
          user: {
            id: userId,
            name,
            image,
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
    await page.route('**/api/me', (route) =>
      route.fulfill({
        json: {
          account: {
            role,
            id: userId,
            name: 'Synthetic User',
            canRead: true,
            canWrite: role !== 'student',
            expiresAt: null,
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
            name,
            canRead: true,
            canWrite: role !== 'student',
            expiresAt: null,
          },
          students: [],
          events: [],
          courses: [],
          enrollments: [],
        },
      }),
    )
    await page.route('**/api/admin**', (route) =>
      route.fulfill({ json: { accounts: [], teachers: [], students: [] } }),
    )
    await page.route('**/api/device-accounts', (route) => route.fulfill({ json: { accounts: [] } }))
    await page.goto('/?page=app&view=profile')
    await expect(page.getByRole('heading', { name: 'Profile settings' })).toBeVisible()
    await expectMobileBack(page, role === 'student' ? 'Back to my attendance' : 'Back to workspace')
    await page.getByLabel('Name', { exact: true }).fill('Updated User')
    const choosePhoto = page.getByLabel('Choose photo')
    await choosePhoto.setInputFiles({
      name: 'invalid.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not an image'),
    })
    await expect(page.getByRole('alert')).toContainText('Choose a PNG')
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 2
      canvas.height = 2
      return canvas.toDataURL('image/png').split(',')[1]
    })
    await choosePhoto.setInputFiles({
      name: 'portrait.png',
      mimeType: 'image/png',
      buffer: Buffer.from(png, 'base64'),
    })
    await page
      .getByRole('dialog', { name: 'Edit photo' })
      .getByRole('button', { name: 'Apply' })
      .click()
    await expect(page.locator('.profile-photo img')).toBeVisible()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('status')).toContainText('Profile saved')
    expect(name).toBe('Updated User')
    expect(image).toMatch(/^data:image\/jpeg;base64,/)
    await page.reload()
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Updated User')
    await expect(page.locator('.profile-photo img')).toBeVisible()
    await expectIconOnlyAction(
      page.getByRole('button', { name: 'Edit photo' }),
      'Edit photo',
      'pencil',
    )
    await expectIconOnlyAction(
      page.getByRole('button', { name: 'Remove photo' }),
      'Remove photo',
      'trash-2',
    )
    await page.getByRole('button', { name: 'Remove photo' }).click()
    failNext = true
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('alert')).toContainText('Could not save')
    expect(image).not.toBeNull()
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByRole('status')).toContainText('Profile saved')
    expect(image).toBeNull()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (role === 'administrator') {
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.screenshot({ path: testInfo.outputPath('profile-settings-desktop.png') })
      await page.getByRole('button', { name: 'Profile', exact: true }).click()
      await page.screenshot({ path: testInfo.outputPath('profile-menu-desktop.png') })
      await page.getByRole('button', { name: 'العربية', exact: true }).click()
      await expect(page.getByRole('button', { name: 'English', exact: true })).toBeVisible()
      const dark = page.getByRole('button', { name: 'داكن', exact: true })
      await expectIconOnlyAction(dark, 'داكن', 'moon')
      await dark.click()
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await page.setViewportSize({ width: 320, height: 800 })
      await page.screenshot({ path: testInfo.outputPath('profile-menu-arabic-dark-phone.png') })
      await page.keyboard.press('Escape')
      await page.screenshot({
        path: testInfo.outputPath('profile-settings-arabic-dark-phone.png'),
      })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
  })
}
