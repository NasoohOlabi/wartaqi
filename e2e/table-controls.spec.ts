import { courseId, mockSyntheticNotebook } from './syntheticNotebook'
import { confirmAttendanceDate } from './confirmAttendanceDate'
import { clickAccountAction } from './profileActions'
import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'

for (const language of ['en', 'ar']) {
  test(`attendance finds Arabic names typed on an English keyboard in ${language}`, async ({
    page,
  }) => {
    await page.addInitScript(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    await mockSyntheticNotebook(page, { role: 'teacher', names: ['جمعة', 'Omar', 'Slim'] })
    const view = `/?page=app&tab=attendance&course=${courseId}`
    await page.goto(view)

    const search = page.getByRole('searchbox', {
      name: language === 'ar' ? 'ابحث عن طالب' : 'Find a student',
    })
    const names = page.locator('.attendance-table .student-name-link')
    await search.fill('[lum')
    await expect(names).toHaveText(['جمعة'])
    await expect(search).toHaveValue('[lum')
    expect(new URL(page.url()).searchParams.get('q')).toBe('[lum')

    await search.fill('[lim')
    await expect(names).toHaveText(['Slim'])
    await search.fill('جمعة')
    await expect(names).toHaveText(['جمعة'])
    await page.goto(`${view}&registration=recorded&q=%5Blim`)
    await expect(search).toHaveValue('[lim')
    await expect(names).toHaveText(['جمعة'])
  })

  test(`attendance saves and clears the default sort in ${language}`, async ({
    browser,
    page,
    context,
  }, testInfo) => {
    const ar = language === 'ar'
    const names = ['Alpha', 'Zulu', 'Middle', 'Bravo', 'Echo', 'Delta']
    const teacherNames = ['Teacher 10', 'Teacher 2', 'Teacher 2', null, 'Teacher 10', null]
    const teacherOrder = ['Middle', 'Zulu', 'Alpha', 'Echo', 'Bravo', 'Delta']
    const nameOrder = ['Alpha', 'Echo', 'Bravo', 'Delta', 'Middle', 'Zulu']
    const savedOrder = ['Echo', 'Alpha', 'Zulu', 'Middle', 'Bravo', 'Delta']
    const width = testInfo.project.name === 'mobile' ? 320 : 1280
    const view = `/?page=app&view=notebook&tab=attendance&course=${courseId}`
    const sortLabel = ar ? 'خيارات الفرز' : 'Sort options'
    const rows = page.locator('.attendance-table .student-name-link')
    const sort = page.getByRole('button', { name: sortLabel, exact: true })
    const copy = page.getByRole('button', { name: ar ? 'نسخ الرابط' : 'Copy link', exact: true })
    const menu = page.getByRole('dialog', { name: sortLabel })
    const more = menu.getByRole('button', {
      name: ar ? 'المزيد من خيارات الفرز' : 'More sort options',
      exact: true,
    })
    const close = menu.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true })
    const reset = menu.getByRole('button', {
      name: ar ? 'إعادة ضبط الفرز' : 'Reset sort',
      exact: true,
    })
    const save = menu.getByRole('button', {
      name: ar ? 'حفظ كفرز افتراضي' : 'Save as default',
      exact: true,
    })
    const clear = menu.getByRole('button', {
      name: ar ? 'مسح الفرز الافتراضي' : 'Clear default',
      exact: true,
    })
    const direction = menu.getByRole('button', {
      name: ar ? /^اتجاه الفرز 2:/ : /^Sort direction 2:/,
    })
    const removeFirst = menu.getByRole('button', {
      name: ar ? 'إزالة الفرز 1' : 'Remove sort 1',
    })

    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.addInitScript(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    await mockSyntheticNotebook(page, { role: 'teacher', names, teacherNames })
    await page.setViewportSize({ width, height: 800 })
    await page.goto(view)
    await expect(rows).toHaveText(teacherOrder)
    expect(new URL(page.url()).searchParams.has('tables')).toBe(false)
    await copy.click()
    await expect(copy).toHaveCount(0)
    const teacherLink = await page.evaluate(() => navigator.clipboard.readText())

    await sort.click()
    await expect(clear).toBeHidden()
    await more.click()
    await expect(clear).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(more).toBeFocused()
    await removeFirst.click()
    await expect(rows).toHaveText(nameOrder)
    await page.reload()
    await expect(rows).toHaveText(nameOrder)
    await sort.click()
    await reset.click()
    await expect(rows).toHaveText(teacherOrder)
    await menu.getByRole('button', { name: ar ? /^اتجاه الفرز 1:/ : /^Sort direction 1:/ }).click()
    const add = menu.getByLabel(ar ? 'إضافة عمود' : 'Add column', { exact: true })
    await add.selectOption('student')
    await direction.click()
    await expect(rows).toHaveText(savedOrder)
    await expect(direction).toHaveText(ar ? 'تنازلي' : 'Descending')
    const checkLayout = async () => {
      expect(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      for (const action of await menu.getByRole('button').all()) {
        const bounds = await action.boundingBox()
        expect(bounds?.width).toBeGreaterThanOrEqual(44)
        expect(bounds?.height).toBeGreaterThanOrEqual(44)
      }
    }
    await checkLayout()
    const rules = menu.locator('.sort-pill')
    const first = await rules.first().boundingBox()
    const second = await rules.nth(1).boundingBox()
    if (!first || !second) throw new Error('Expected two visible sort rows')
    expect(second.y).toBeGreaterThanOrEqual(first.y + first.height)
    expect(second.width).toEqual(first.width)
    await expect(save).toBeHidden()
    await page.screenshot({ path: testInfo.outputPath('ordered-sort.png') })
    await more.click()
    await checkLayout()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )
    await page.screenshot({ path: testInfo.outputPath('attendance-default-sort.png') })
    await save.click()
    await expect(direction).toBeVisible()
    const confirmation = menu.getByText(ar ? 'تم حفظ الفرز الافتراضي' : 'Default sort saved')
    await expect(confirmation).toBeVisible()
    await expect(confirmation).toBeHidden()

    await page.goto(teacherLink)
    await expect(rows).toHaveText(teacherOrder)
    await page.goto(view)
    await expect(rows).toHaveText(savedOrder)
    await page.reload()
    await expect(rows).toHaveText(savedOrder)
    await copy.click()
    await expect(copy).toHaveCount(0)
    const savedLink = await page.evaluate(() => navigator.clipboard.readText())
    expect(new URL(savedLink).searchParams.has('tables')).toBe(true)

    // Start the other account with the same browser preferences and an independent session.
    const otherContext = await browser.newContext({ storageState: await context.storageState() })
    const otherAccount = await otherContext.newPage()
    await mockSyntheticNotebook(otherAccount, {
      role: 'teacher',
      names,
      teacherNames,
      userId: '10000000-0000-4000-8000-000000000002',
    })
    const otherRows = otherAccount.locator('.attendance-table .student-name-link')
    await otherAccount.goto(new URL(view, savedLink).href)
    await expect(otherRows).toHaveText(teacherOrder)
    await otherAccount.goto(savedLink)
    await expect(otherRows).toHaveText(savedOrder)
    await otherContext.close()

    await sort.click()
    await direction.click()
    await expect(rows).toHaveText(['Alpha', 'Echo', 'Middle', 'Zulu', 'Bravo', 'Delta'])
    await close.click()
    const filterLabel = ar ? 'خيارات التصفية' : 'Filter options'
    const filters = page.getByRole('dialog', { name: filterLabel })
    await page.getByRole('button', { name: filterLabel }).click()
    await filters.getByLabel(ar ? 'إضافة تصفية' : 'Add filter').selectOption('student')
    await filters.getByLabel(ar ? 'تصفية الطالب' : 'Filter Student', { exact: true }).fill('Alpha')
    await filters.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true }).click()
    await sort.click()
    await reset.click()
    await expect(rows).toHaveText(['Alpha'])
    await close.click()
    await page
      .getByRole('button', { name: ar ? 'إزالة التصفية الطالب' : 'Remove filter Student' })
      .click()
    await expect(rows).toHaveText(savedOrder)
    await sort.click()
    await menu.getByRole('button', { name: ar ? 'إزالة الفرز 2' : 'Remove sort 2' }).click()
    await removeFirst.click()
    await close.click()
    await page.reload()
    await expect(rows).toHaveText(nameOrder)
    await sort.click()
    await reset.click()
    await expect(rows).toHaveText(savedOrder)
    await more.click()
    await clear.click()
    await expect(
      menu.getByText(ar ? 'تم مسح الفرز الافتراضي' : 'Default sort cleared'),
    ).toBeVisible()
    await page.goto(view)
    await expect(rows).toHaveText(teacherOrder)
  })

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
  await page.getByRole('button', { name: 'Omar', exact: true }).click()
  await page
    .getByRole('region', { name: 'Attendance', exact: true })
    .getByRole('button', { name: 'excused', exact: true })
    .click()
  await confirmAttendanceDate(page, '2026-02-18')
  await page.goBack()
  const omarMarks = page.getByLabel('Attendance for Omar')
  const omarRow = page.getByRole('row').filter({ has: omarMarks })
  await expect(omarRow.getByText('excused', { exact: true })).toBeVisible()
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
  await confirmAttendanceDate(page, '2026-02-18')
  await page.getByRole('button', { name: 'Filter options' }).first().click()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(omarRow.getByText('excused', { exact: true })).toBeVisible()
  await expect(omarMarks.getByRole('button', { name: 'present', exact: true })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  await expect(
    page.getByLabel('Attendance for أحمد').getByRole('button', { pressed: true }),
  ).toHaveAccessibleName('present')
  await page.getByRole('button', { name: 'Filter options' }).first().click()
  await page.getByLabel('Add filter').selectOption({ label: 'Attendance' })
  await page.getByLabel('Filter Attendance').first().selectOption({ label: 'excused' })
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
