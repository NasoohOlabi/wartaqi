import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

const userId = '10000000-0000-4000-8000-000000000001'

async function openProfile(page: Page, initialImage: string | null = null) {
  const state = { name: 'Synthetic User', image: initialImage, updates: 0 }
  await page.route('**/api/auth/**', (route) => {
    if (new URL(route.request().url()).pathname.endsWith('/update-user')) {
      const body = route.request().postDataJSON()
      state.name = body.name
      if ('image' in body) state.image = body.image
      state.updates++
      return route.fulfill({ json: { status: true } })
    }
    const now = new Date().toISOString()
    return route.fulfill({
      json: {
        user: {
          id: userId,
          name: state.name,
          image: state.image,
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
          id: userId,
          name: state.name,
          role: 'student',
          canRead: true,
          canWrite: false,
          expiresAt: null,
        },
      },
    }),
  )
  await page.goto('/?page=app&view=profile')
  return state
}

function stripedPhoto(page: Page) {
  return page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 300
    canvas.height = 450
    const context = canvas.getContext('2d')!
    for (const [index, color] of ['#e02020', '#20c020', '#2020e0'].entries()) {
      context.fillStyle = color
      context.fillRect(index * 100, 0, 100, canvas.height)
    }
    return canvas.toDataURL('image/png')
  })
}

function photoFile(dataUrl: string) {
  return {
    name: 'synthetic.png',
    mimeType: 'image/png',
    buffer: Buffer.from(dataUrl.split(',')[1], 'base64'),
  }
}

function sample(photo: Locator) {
  return photo.evaluate(async (source: HTMLImageElement | HTMLCanvasElement) => {
    if (source instanceof HTMLImageElement) await source.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 100
    const context = canvas.getContext('2d')!
    context.drawImage(source, 0, 0, 100, 100)
    return [10, 50, 90].map((x) => {
      const [red, green, blue] = context.getImageData(x, 50, 1, 1).data
      if (red > 100 && red > green + 50 && red > blue + 50) return 'red'
      if (green > 100 && green > red + 50 && green > blue + 50) return 'green'
      if (blue > 100 && blue > red + 50 && blue > green + 50) return 'blue'
      return 'other'
    })
  })
}

test('stages an uploaded or captured crop and persists it only on profile save', async ({
  page,
}) => {
  const state = await openProfile(page)
  const photo = photoFile(await stripedPhoto(page))
  const choose = page.getByLabel('Choose photo')
  const camera = page.getByLabel('Take photo')
  const avatar = page.locator('.profile-photo img')
  const editor = page.getByRole('dialog', { name: 'Edit photo' })
  const zoom = editor.getByRole('slider', { name: 'Zoom' })
  const preview = editor.getByRole('img', { name: 'Photo preview' })
  const save = page
    .locator('.profile-settings button[type="submit"]')
    .filter({ hasText: 'Save changes' })
  await page.getByLabel('Name', { exact: true }).fill('Updated User')
  await choose.setInputFiles(photo)
  await expect(preview).toBeFocused()
  await expect.poll(() => sample(preview)).toEqual(['red', 'green', 'blue'])
  await expect(save).toBeDisabled()
  await editor.getByRole('button', { name: 'Cancel' }).click()
  await expect(editor).toHaveCount(0)
  await expect(choose).toBeFocused()
  await expect(avatar).toHaveCount(0)
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Updated User')

  await choose.setInputFiles(photo)
  await zoom.press('End')
  await expect.poll(() => sample(preview)).toEqual(['green', 'green', 'green'])
  await editor.getByRole('button', { name: 'Apply' }).click()
  await expect(avatar).toHaveAttribute('src', /^data:image\/jpeg;base64,/)
  await expect.poll(() => sample(avatar)).toEqual(['green', 'green', 'green'])
  const upload = await avatar.getAttribute('src')
  expect(state.updates).toBe(0)

  await expect(camera).toHaveAttribute('capture', 'user')
  await camera.setInputFiles(photo)
  await expect(preview).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
  await expect(camera).toBeFocused()
  await expect(avatar).toHaveAttribute('src', upload!)
  await camera.setInputFiles(photo)
  await editor.getByRole('button', { name: 'Apply' }).click()
  await expect.poll(() => sample(avatar)).toEqual(['red', 'green', 'blue'])
  const capture = await avatar.getAttribute('src')
  expect(capture?.length).toBeLessThanOrEqual(120_000)
  expect(await avatar.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(256)
  expect(state.updates).toBe(0)

  await save.click()
  await expect(page.getByRole('status')).toHaveText('Profile saved.')
  expect(state).toEqual({ name: 'Updated User', image: capture, updates: 1 })
  await page.reload()
  await expect(avatar).toHaveAttribute('src', capture!)
})

test('reframes the current photo with physical movement in Arabic', async ({
  page,
  context,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 800 })
  const initial = await stripedPhoto(page)
  const state = await openProfile(page, initial)
  await page.locator('.profile-trigger').click()
  await page.getByRole('button', { name: 'العربية', exact: true }).click()
  await page.keyboard.press('Escape')
  const edit = page.getByRole('button', { name: 'تعديل الصورة', exact: true })
  const editor = page.getByRole('dialog', { name: 'تعديل الصورة' })
  const preview = editor.getByRole('img', { name: 'معاينة الصورة' })
  const apply = editor.getByRole('button', { name: 'تطبيق' })
  await edit.click()
  await expect(editor).toHaveAttribute('dir', 'rtl')
  await expect(apply).toBeInViewport()
  await editor.getByRole('slider', { name: 'التكبير' }).press('End')
  await expect.poll(() => sample(preview)).toEqual(['green', 'green', 'green'])
  if (isMobile) {
    const box = (await preview.boundingBox())!
    const x = box.x + box.width * 0.125
    const y = box.y + box.height * 0.5
    const session = await context.newCDPSession(page)
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x, y }],
    })
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x + box.width * 0.75, y }],
    })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } else {
    await preview.focus()
    for (let step = 0; step < 24; step++) await page.keyboard.press('ArrowRight')
  }
  await expect.poll(() => sample(preview)).toEqual(['red', 'red', 'green'])
  await apply.click()
  await expect(editor).toHaveCount(0)
  await expect(edit).toBeFocused()
  await expect
    .poll(() => sample(page.locator('.profile-photo img')))
    .toEqual(['red', 'red', 'green'])
  expect(state.image).toBe(initial)
  expect(state.updates).toBe(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  )
})
