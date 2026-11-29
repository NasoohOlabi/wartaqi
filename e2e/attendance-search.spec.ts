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
  const unmarked = page.getByRole('button', {
    name: ar ? 'عرض غير المسجلين' : 'Show unmarked',
  })
  const attendance = (name: string) =>
    page.getByLabel(`${ar ? 'الحضور للطالب' : 'Attendance for'} ${name}`)
  const target = ar ? 'إبراهيم' : 'Omar'
  const absent = ar ? 'غائب' : 'absent'
  await search.fill(target)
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
  const date = page.getByLabel(ar ? 'تاريخ الجلسة' : 'Session date')
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    await expect(search).toBeVisible()
    await expect(date).toBeVisible()
    await expect(unmarked).toBeVisible()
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
