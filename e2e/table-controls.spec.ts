import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
import { clickAccountAction } from './profileActions'
import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'

for (const language of ['en', 'ar']) {
  test(`attendance shows and removes active filter chips in ${language}`, async ({ page }) => {
    const ar = language === 'ar'
    await page.addInitScript(
      (preference) => localStorage.setItem('halaqa-language-preference', preference),
      language,
    )
    await mockSyntheticNotebook(page, { role: 'teacher' })
    await page.setViewportSize({ width: 320, height: 800 })
    await page.goto(`/?page=app&tab=attendance&course=${courseId}`)

    const filterLabel = ar ? 'خيارات التصفية' : 'Filter options'
    const trigger = page.getByRole('button', { name: filterLabel })
    const count = trigger.locator('.table-control-count')
    const menu = page.getByRole('dialog', { name: filterLabel })
    const close = menu.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true })
    const add = menu.getByLabel(ar ? 'إضافة تصفية' : 'Add filter')
    const student = ar ? 'الطالب' : 'Student'
    const attendance = ar ? 'الحضور' : 'Attendance'
    const registration = ar ? 'حالة التسجيل' : 'Registration status'
    const present = ar ? 'حاضر' : 'present'
    const recorded = ar ? 'تم التسجيل' : 'Recorded'
    const unrecorded = ar ? 'لم يُسجّل' : 'Unrecorded'
    const studentFilter = menu.getByLabel(`${ar ? 'تصفية' : 'Filter'} ${student}`, { exact: true })
    const marks = (name: string) =>
      page.getByLabel(`${ar ? 'الحضور للطالب' : 'Attendance for'} ${name}`)
    const chips = page.getByRole('region', { name: ar ? 'عوامل التصفية النشطة' : 'Active filters' })
    const remove = (label: string) =>
      chips.getByRole('button', { name: `${ar ? 'إزالة التصفية' : 'Remove filter'} ${label}` })

    await expect(marks('Omar')).toBeVisible()
    await expect(page.locator('.active-filter-chips')).toHaveCount(0)
    await expect(count).toHaveCount(0)

    await trigger.click()
    await add.selectOption({ label: student })
    await studentFilter.fill('  Omar  ')
    await add.selectOption({ label: attendance })
    await menu
      .getByLabel(`${ar ? 'تصفية' : 'Filter'} ${attendance}`, { exact: true })
      .selectOption({ label: present })
    await menu.getByRole('button', { name: recorded, exact: true }).click()
    await close.click()

    await expect(menu).toBeHidden()
    await expect(chips).toBeVisible()
    await expect(page.locator('.table-toolbar + .active-filter-chips')).toBeVisible()
    await expect(chips.locator('.active-filter-chip > span')).toHaveText([
      `${student}: Omar`,
      `${attendance}: ${present}`,
      `${registration}: ${recorded}`,
    ])
    await expect(chips.locator('bdi').first()).toHaveText('Omar')
    await expect(count).toHaveText('3')
    await expect(marks('Omar')).toHaveCount(0)
    await expect(marks('أحمد')).toHaveCount(0)

    for (const width of [320, 360, 390, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
      expect(await chips.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
        await chips.evaluate((element) => element.clientWidth),
      )
      for (const button of await chips.getByRole('button').all()) {
        const bounds = await button.boundingBox()
        if (!bounds) throw new Error('Expected a visible filter chip button')
        expect(bounds.width).toBeGreaterThanOrEqual(44)
        expect(bounds.height).toBeGreaterThanOrEqual(44)
      }
    }

    await remove(student).click()
    await expect(remove(student)).toHaveCount(0)
    await expect(count).toHaveText('2')
    await expect(marks('أحمد')).toBeVisible()
    await expect(marks('Omar')).toHaveCount(0)
    await trigger.click()
    await expect(studentFilter).toHaveCount(0)
    await close.click()

    await chips.getByRole('button', { name: ar ? 'مسح التصفية' : 'Clear filters' }).click()
    await expect(page.locator('.active-filter-chips')).toHaveCount(0)
    await expect(count).toHaveCount(0)
    await expect(marks('Omar')).toBeVisible()
    await expect(marks('أحمد')).toBeVisible()

    await trigger.click()
    await menu.getByRole('button', { name: unrecorded, exact: true }).click()
    await close.click()
    await expect(chips.locator('.active-filter-chip')).toHaveText(`${registration}: ${unrecorded}`)
    await expect(marks('أحمد')).toHaveCount(0)
    await remove(registration).click()
    await expect(page.locator('.active-filter-chips')).toHaveCount(0)
    await expect(marks('أحمد')).toBeVisible()
  })
}

test('table filtering preserves marks on hidden students', async ({ page }, testInfo) => {
  await mockSyntheticNotebook(page, { role: 'teacher' })
  await page.goto('/?page=app')
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await page.getByLabel('Session date').fill('2026-02-18')
  await page
    .getByLabel('Attendance for Omar')
    .getByRole('button', { name: 'absent', exact: true })
    .click()
  await page.getByRole('button', { name: 'Filter options' }).first().click()
  await page.getByLabel('Add filter').selectOption({ label: 'Student' })
  const filter = page.getByLabel('Filter Student').first()
  await filter.pressSequentially('no match')
  await expect(filter).toBeFocused()
  await expect(page.getByLabel('Attendance for Omar')).toHaveCount(0)
  await filter.fill('أحمد')
  await page.getByRole('button', { name: 'Close' }).click()
  await page
    .getByLabel('Attendance for أحمد')
    .getByRole('button', { name: 'present', exact: true })
    .click()
  await page.getByRole('button', { name: 'Filter options' }).first().click()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(
    page.getByLabel('Attendance for Omar').getByRole('button', { pressed: true }),
  ).toHaveAccessibleName('absent')
  await expect(
    page.getByLabel('Attendance for أحمد').getByRole('button', { pressed: true }),
  ).toHaveAccessibleName('present')
  await page.getByRole('button', { name: 'Filter options' }).first().click()
  await page.getByLabel('Add filter').selectOption({ label: 'Attendance' })
  await page.getByLabel('Filter Attendance').first().selectOption({ label: 'absent' })
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByLabel('Attendance for Omar')).toBeVisible()
  await expect(page.getByLabel('Attendance for أحمد')).toHaveCount(0)
  await clickAccountAction(page, 'العربية')
  await expect(page.getByLabel('الحضور للطالب Omar')).toBeVisible()
  await clickAccountAction(page, 'English')
  await page.getByRole('button', { name: 'Filter options' }).first().click()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await page.getByRole('button', { name: 'Close' }).click()
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByRole('button', { name: 'Summary', exact: true }).click()
  const hoverDevice = await page.evaluate(() => matchMedia('(hover: hover)').matches)
  for (const language of ['en', 'ar']) {
    if (language === 'ar') await clickAccountAction(page, 'العربية')
    const header = page.getByRole('columnheader').first()
    const button = header.locator('.table-sort')
    const chevron = button.locator('.table-sort-chevron')
    await page.mouse.move(0, 0)
    await expect(chevron).toHaveCSS('opacity', hoverDevice ? '0' : '1')
    await expect(button).toHaveCSS('cursor', 'pointer')
    const size = await button.evaluate((element) => ({
      width: element.clientWidth,
      height: element.clientHeight,
    }))
    const gap = await button.evaluate((element) => {
      const label = element.querySelector('.table-sort-label')
      const icon = element.querySelector('.table-sort-chevron')
      if (!label || !icon) throw new Error('Sort label and chevron must be present')
      const text = label.getBoundingClientRect()
      const chevron = icon.getBoundingClientRect()
      return getComputedStyle(element).direction === 'rtl'
        ? text.left - chevron.right
        : chevron.left - text.right
    })
    expect(gap).toBeGreaterThanOrEqual(8)
    await button.hover()
    await expect(chevron).toHaveCSS('opacity', '1')
    expect(
      await button.evaluate((element) => ({
        width: element.clientWidth,
        height: element.clientHeight,
      })),
    ).toEqual(size)
    if (language === 'ar') {
      await mkdir('.artifacts/verification', { recursive: true })
      await page.screenshot({
        path: `.artifacts/verification/sort-chevrons-${testInfo.project.name}-ar-hover.png`,
        fullPage: true,
      })
    }
    await page.mouse.move(0, 0)
    await button.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Shift+Tab')
    await expect(chevron).toHaveCSS('opacity', '1')
    await page.keyboard.press('Enter')
    await expect(header).toHaveAttribute('aria-sort', 'ascending')
    await expect(chevron).toHaveClass(/lucide-chevron-up/)
    await page.keyboard.press('Tab')
    await expect(chevron).toHaveCSS('opacity', '1')
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Enter')
    await expect(header).toHaveAttribute('aria-sort', 'descending')
    await expect(chevron).toHaveClass(/lucide-chevron-down/)
    await page.keyboard.press('Enter')
    await expect(header).toHaveAttribute('aria-sort', 'none')
    await expect(chevron).toHaveClass(/lucide-chevrons-up-down/)
  }
})
