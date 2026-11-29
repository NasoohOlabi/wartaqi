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
  const date = page.getByLabel(ar ? 'تاريخ الجلسة' : 'Session date')
  const title = page.getByRole('heading', {
    level: 1,
    name: ar ? /^الحضور ·/ : /^Attendance ·/,
  })
  const sort = page.getByRole('button', { name: ar ? 'خيارات الفرز' : 'Sort options' })
  const filter = page.getByRole('button', { name: ar ? 'خيارات التصفية' : 'Filter options' })
  const unmarked = page.getByRole('button', {
    name: ar ? 'عرض غير المسجلين' : 'Show unmarked',
  })
  const attendance = (name: string) =>
    page.getByLabel(`${ar ? 'الحضور للطالب' : 'Attendance for'} ${name}`)
  const target = ar ? 'إبراهيم' : 'Omar'
  const absent = ar ? 'غائب' : 'absent'
  await expect(removedHeading).toHaveCount(0)
  await expect(title).toBeVisible()
  await expect(sort).toBeVisible()
  await expect(filter).toBeVisible()
  for (const input of [search, date]) {
    expect(await input.evaluate((element) => element.closest('label'))).toBeNull()
  }
  const rowTop = await attendance(target).evaluate((row) => row.getBoundingClientRect().top)
  await search.focus()
  await expect(title).toBeHidden()
  await expect(sort).toBeHidden()
  await expect(filter).toBeHidden()
  expect(await attendance(target).evaluate((row) => row.getBoundingClientRect().top)).toBeLessThan(
    rowTop,
  )
  await search.fill(target)
  const markAbsent = attendance(target).getByRole('button', { name: absent, exact: true })
  if (ar) await markAbsent.tap()
  else await markAbsent.click({ delay: 150 })
  await expect(markAbsent).toHaveAttribute('aria-pressed', 'true')
  await expect(title).toBeVisible()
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
  await expect(unmarked).toBeVisible()
  await search.clear()
  await expect(attendance('Samira')).toBeVisible()
  await expect(attendance(target).getByRole('button', { pressed: true })).toHaveAccessibleName(
    absent,
  )
  await unmarked.click()
  await expect(attendance(target)).toHaveCount(0)
  await search.fill('Samira')
  await expect(attendance('Samira')).toBeVisible()
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 500 })
    await expect(search).toBeVisible()
    await expect(date).toBeVisible()
    await expect(unmarked).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const searchBox = await search.boundingBox()
    const dateBox = await date.boundingBox()
    if (!searchBox || !dateBox) throw new Error('Expected visible search and date controls')
    expect(searchBox.y + searchBox.height).toBeLessThanOrEqual(dateBox.y)
  }
  await search.press('Tab')
  await expect(search).not.toBeFocused()
  await expect(title).toBeVisible()
  await expect(sort).toBeVisible()
  await expect(filter).toBeVisible()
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
