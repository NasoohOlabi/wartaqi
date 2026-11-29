import { expect, test } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

test('session search composes with attendance controls', async ({ page }, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  await page.addInitScript(
    (language) => localStorage.setItem('halaqa-language-preference', language),
    ar ? 'ar' : 'en',
  )
  await mockSyntheticNotebook(page, {
    names: ['Omar', 'Samira', 'إبراهيم'],
    role: 'teacher',
  })
  await page.setViewportSize({ width: ar ? 320 : 1280, height: 800 })
  await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
  const pages = page.getByRole('navigation', { name: ar ? 'صفحات الحضور' : 'Attendance pages' })
  const removedHeading = page.getByRole('heading', {
    name: ar ? 'الحضور والملاحظات' : 'Attendance & notes',
  })
  const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
  const filterLabel = ar ? 'خيارات التصفية' : 'Filter options'
  const filter = page.getByRole('button', { name: filterLabel })
  const menu = page.getByRole('dialog', { name: filterLabel })
  const choice = (name: string) => menu.getByRole('button', { name, exact: true })
  const all = choice(ar ? 'الكل' : 'All')
  const recorded = choice(ar ? 'تم التسجيل' : 'Recorded')
  const unrecorded = choice(ar ? 'لم يُسجّل' : 'Unrecorded')
  const close = menu.getByRole('button', { name: ar ? 'إغلاق' : 'Close' })
  const clear = menu.getByRole('button', { name: ar ? 'مسح التصفية' : 'Clear filters' })
  const add = menu.getByLabel(ar ? 'إضافة تصفية' : 'Add filter')
  const attendance = (name: string) =>
    page.getByLabel(`${ar ? 'الحضور للطالب' : 'Attendance for'} ${name}`)
  const target = ar ? 'إبراهيم' : 'Omar'
  const absent = ar ? 'غائب' : 'absent'
  await search.fill(target)
  await expect(
    page.getByRole('button', { name: ar ? 'عرض غير المسجلين' : 'Show unmarked' }),
  ).toHaveCount(0)
  await expect(removedHeading).toHaveCount(0)
  await expect(
    page.getByRole('heading', { level: 1, name: ar ? /^الحضور ·/ : /^Attendance ·/ }),
  ).toBeVisible()
  await attendance(target).getByRole('button', { name: absent, exact: true }).click()
  await search.fill(ar ? 'ابراهيم' : 'Omer')
  await expect(attendance(target)).toBeVisible()
  await expect(attendance('Samira')).toHaveCount(0)
  await search.fill('zzzzzzzz')
  await expect(
    page.getByText(
      ar
        ? 'لا يوجد طلاب مطابقون. غيّر البحث أو عوامل التصفية.'
        : 'No matching students. Change the search or filters.',
    ),
  ).toBeVisible()
  await expect(filter).toBeVisible()
  await search.clear()
  await expect(attendance('Samira')).toBeVisible()
  await expect(attendance(target).getByRole('button', { pressed: true })).toHaveAccessibleName(
    absent,
  )
  await filter.click()
  await expect(
    menu.getByRole('group', { name: ar ? 'حالة التسجيل' : 'Registration status' }),
  ).toBeVisible()
  await expect(all).toHaveAttribute('aria-pressed', 'true')
  await recorded.click()
  await expect(attendance(target)).toBeVisible()
  await expect(attendance('Samira')).toHaveCount(0)
  await unrecorded.click()
  await expect(attendance(target)).toHaveCount(0)
  await all.click()
  await expect(attendance(target)).toBeVisible()
  await unrecorded.click()
  await add.selectOption({ label: ar ? 'الطالب' : 'Student' })
  const studentFilter = menu.getByRole('searchbox', {
    name: ar ? 'تصفية الطالب' : 'Filter Student',
  })
  await studentFilter.fill('Samira')
  await expect(attendance('Samira')).toBeVisible()
  await clear.click()
  await expect(all).toHaveAttribute('aria-pressed', 'true')
  await expect(studentFilter).toHaveCount(0)
  await expect(attendance(target)).toBeVisible()
  await unrecorded.click()
  await close.click()
  await page.reload()
  await expect(attendance(target)).toHaveCount(0)
  await search.fill('Samira')
  await expect(attendance('Samira')).toBeVisible()
  const date = page.getByLabel(ar ? 'تاريخ الجلسة' : 'Session date')
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(search).toBeVisible()
    await expect(date).toBeVisible()
    await expect(filter).toBeVisible()
    await filter.click()
    const bounds = await menu.boundingBox()
    expect(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width).toBe(true)
    await expect(unrecorded).toHaveAttribute('aria-pressed', 'true')
    expect((await unrecorded.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    expect((await menu.locator('.sort-add').boundingBox())?.y).toBe((await clear.boundingBox())?.y)
    if (width === 390) {
      await all.click()
      await page.screenshot({
        path: `.artifacts/verification/attendance-filters-${ar ? 'ar' : 'en'}.png`,
      })
      await unrecorded.click()
    }
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    await expect(filter).toBeFocused()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    if (width >= 390) expect((await search.boundingBox())?.y).toBe((await date.boundingBox())?.y)
  }
  const summary = pages.getByRole('button', { name: ar ? 'الملخص' : 'Summary' })
  await summary.click()
  await expect(summary).toHaveAttribute('aria-current', 'page')
  await expect(removedHeading).toHaveCount(0)
  await expect(
    page.getByRole('heading', {
      level: 1,
      name: ar ? 'نظرة عامة على الحضور' : 'Attendance overview',
    }),
  ).toBeVisible()
})
