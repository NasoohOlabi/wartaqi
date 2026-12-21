import { courseId, mockSyntheticNotebook, openNotebookHistory } from './syntheticNotebook'
import {
  earlierDate,
  missedDates,
  mockDashboardAbsences,
  secondCourse,
  sharedAbsenceNames,
} from './dashboardAbsencesFixture'
import { clickRecordAction } from './recordActions'
import { clickAccountAction } from './profileActions'
import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'

test('dashboard fits the session controls and add-student icon in both directions', async ({
  page,
}, testInfo) => {
  await mockSyntheticNotebook(page)
  await page.goto('/?page=app')
  await mkdir('.artifacts/verification', { recursive: true })
  for (const language of ['en', 'ar']) {
    const ar = language === 'ar'
    if (ar) await clickAccountAction(page, 'العربية')
    const controls = page.locator('.dashboard-actions')
    const dateInput = controls.locator('input[type="date"]')
    const status = controls.locator('.dashboard-status')
    const navigator = controls.getByRole('group', {
      name: ar ? 'التنقل بين الأيام' : 'Date navigation',
    })
    const previous = navigator.getByRole('button', { name: ar ? 'اليوم السابق' : 'Previous day' })
    const next = navigator.getByRole('button', { name: ar ? 'اليوم التالي' : 'Next day' })
    const today = controls.getByRole('button', { name: ar ? 'اليوم' : 'Today', exact: true })
    const attendance = controls.getByRole('button', {
      name: ar ? /متابعة الحضور/ : /Continue attendance/,
    })
    const add = controls.getByRole('button', {
      name: ar ? 'إضافة طالب' : 'Add student',
      exact: true,
    })
    await expect(add).toHaveText('')
    await expect(add.locator('svg')).toBeVisible()
    for (const width of testInfo.project.name === 'mobile' ? [320, 360, 390] : [1280]) {
      await page.setViewportSize({ width, height: 844 })
      const [dateBox, previousBox, nextBox, statusBox, todayBox, attendanceBox, addBox] =
        await Promise.all(
          [dateInput, previous, next, status, today, attendance, add].map((control) =>
            control.boundingBox(),
          ),
        )
      if (
        !dateBox ||
        !previousBox ||
        !nextBox ||
        !statusBox ||
        !todayBox ||
        !attendanceBox ||
        !addBox
      ) {
        throw new Error('Dashboard controls must be visible')
      }
      const [left, right] = ar ? [nextBox, previousBox] : [previousBox, nextBox]
      expect(left.x + left.width).toBeCloseTo(dateBox.x)
      expect(dateBox.x + dateBox.width).toBeCloseTo(right.x)
      expect(left.y).toBeCloseTo(dateBox.y)
      expect(right.y).toBeCloseTo(dateBox.y)
      expect(statusBox.y < dateBox.y + dateBox.height).toBe(width === 1280)
      expect(statusBox.y).toBeLessThan(todayBox.y + todayBox.height)
      expect(statusBox.y + statusBox.height).toBeGreaterThan(todayBox.y)
      expect(ar ? statusBox.x > todayBox.x : statusBox.x < todayBox.x).toBe(true)
      expect(await previous.locator('svg').evaluate((svg) => getComputedStyle(svg).transform)).toBe(
        ar ? 'matrix(-1, 0, 0, 1, 0, 0)' : 'none',
      )
      expect(addBox.width).toBe(44)
      expect(addBox.height).toBe(44)
      expect(addBox.y).toBeLessThan(attendanceBox.y + attendanceBox.height)
      expect(addBox.y + addBox.height).toBeGreaterThan(attendanceBox.y)
      expect(attendanceBox.y < dateBox.y + dateBox.height).toBe(width === 1280)
      for (const box of [previousBox, nextBox, todayBox]) {
        expect(box.width).toBeGreaterThanOrEqual(44)
        expect(box.height).toBeGreaterThanOrEqual(44)
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(width)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
      await controls.screenshot({
        path: `.artifacts/verification/dashboard-${width}-${language}.png`,
      })
    }
    if (testInfo.project.name === 'mobile') await dateInput.tap()
    else await dateInput.click()
    await expect(dateInput.and(page.locator(':open'))).toBeVisible()
    await page.keyboard.press('Escape')
    await add.click()
    await expect(page).toHaveURL(/view=add-student/)
    await page.goBack()
  }
})

test('session date steppers update the dashboard and attendance across a leap day', async ({
  page,
}, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  await page.addInitScript(
    (language) => localStorage.setItem('halaqa-language-preference', language),
    ar ? 'ar' : 'en',
  )
  await mockSyntheticNotebook(page, { role: 'teacher' })
  await page.setViewportSize({ width: ar ? 320 : 1280, height: 800 })
  await page.goto('/?page=app')

  const date = page.getByLabel(ar ? 'تاريخ الجلسة' : 'Session date', { exact: true })
  const previous = page.getByRole('button', { name: ar ? 'اليوم السابق' : 'Previous day' })
  const next = page.getByRole('button', { name: ar ? 'اليوم التالي' : 'Next day' })
  const today = page.getByRole('button', { name: ar ? 'اليوم' : 'Today', exact: true })
  await expect(previous).toBeVisible()
  await expect(today).toBeDisabled()
  const currentDate = await date.inputValue()

  await date.fill('2024-03-01')
  await previous.click()
  await expect(date).toHaveValue('2024-02-29')
  await next.click()
  await expect(date).toHaveValue('2024-03-01')
  await today.click()
  await expect(date).toHaveValue(currentDate)
  await expect(today).toBeDisabled()
  await expect(today).toBeFocused()

  await date.fill('2024-03-01')
  await page.getByRole('button', { name: ar ? 'تسجيل الحضور' : 'Take attendance' }).click()
  await expect(page).toHaveURL(/tab=attendance/)
  await previous.press('Enter')
  await expect(previous).toBeFocused()
  await expect(date).toHaveValue('2024-02-29')
  await expect(page).toHaveURL(/date=2024-02-29/)
  await page.getByRole('button', { name: ar ? 'العودة لليوم' : 'Today', exact: true }).click()
  await expect(date).toHaveValue(currentDate)
})

test('dashboard and attendance reflect immediate marks', async ({ page }, testInfo) => {
  await mockSyntheticNotebook(page)
  await page.goto('/?page=app')
  await expect(page.getByRole('button', { name: /Continue attendance/i })).toBeVisible()
  await expect(page.locator('.dashboard-followups')).toContainText('Omar')
  await expect(page.locator('.dashboard-followups')).toContainText('1 absence')
  await expect(page.getByText('1 marked, 1 unmarked')).toBeVisible()
  await clickAccountAction(page, 'العربية')
  await expect(page.getByRole('button', { name: /متابعة/ })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  )
  await clickAccountAction(page, 'English')
  await page.getByRole('button', { name: /Continue attendance/i }).click()
  await expect(page.locator('details.attendance-group')).toHaveCount(0)
  const table = page.getByRole('region', { name: 'Attendance list' })
  await expect(table.locator('.student-name-link')).toHaveText(['Omar'])
  await expect(table.locator('.attendance-teacher-heading')).toBeVisible()
  await page.getByRole('button', { name: 'Sort options' }).click()
  const sort = page.getByRole('dialog', { name: 'Sort options' })
  await expect(sort.locator('.sort-pill-label')).toHaveText('Teacher')
  await expect(sort.getByRole('button', { name: 'Sort direction 1: Ascending' })).toBeVisible()
  await page.keyboard.press('Escape')
  const mark = page.getByRole('group', { name: 'Attendance for Omar' })
  const present = mark.getByRole('button', { name: 'present', exact: true })
  await expect(mark.getByRole('button')).toHaveCount(1)
  await expect(present).toBeVisible()
  await expect(mark.getByRole('button', { pressed: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /Save attendance/ })).toHaveCount(0)
  if (testInfo.project.name === 'mobile') {
    await mkdir('.artifacts/verification', { recursive: true })
    for (const language of ['en', 'ar']) {
      if (language === 'ar') await clickAccountAction(page, 'العربية')
      for (const width of [320, 390, 430, 844]) {
        await page.setViewportSize({ width, height: width === 844 ? 390 : 844 })
        const table = page.getByRole('region', {
          name: language === 'en' ? 'Attendance list' : 'قائمة الحضور',
        })
        expect(await table.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
          true,
        )
        await expect(table.getByRole('button', { name: 'Omar', exact: true })).toBeVisible()
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        )
        await page.screenshot({
          path: `.artifacts/verification/attendance-${width}-${language}.png`,
          fullPage: true,
        })
      }
    }
    await clickAccountAction(page, 'English')
  }
  await present.press('Space')
  await expect(mark).toHaveCount(0)
  await expect(page.getByText('Changes saved.')).toBeVisible()
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
  await expect(page.getByText('No absences to follow up in this window.')).toBeVisible()
  await expect(page.getByText('2 marked, 0 unmarked')).toBeVisible()
  await openNotebookHistory(page)
  const record = page.locator('li').filter({ hasText: 'Omar' }).filter({ hasText: 'present' })
  await clickRecordAction(record, 'Record details')
  await expect(record.locator('pre')).toContainText('"enrollmentId"')
  for (const language of ['en', 'ar']) {
    if (language === 'ar') await clickAccountAction(page, 'العربية')
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
  }
  await clickAccountAction(page, 'English')
  await clickRecordAction(record, 'Undo')
  await page.getByLabel('Reason').fill('Correction')
  await page.getByRole('button', { name: 'Append correction' }).click()
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
  await expect(page.locator('.dashboard-followups')).toContainText('Omar')
  await expect(page.locator('.dashboard-followups')).toContainText('1 absence')
  await expect(page.getByText('1 marked, 1 unmarked')).toBeVisible()
})

test('follow-up uses recorded absences through the selected date', async ({ page }, testInfo) => {
  const endDate = missedDates[5]
  await mockDashboardAbsences(page)
  await page.goto(`/?page=app&tab=dashboard&course=${courseId}&date=${endDate}`)

  const followup = page.locator('.dashboard-followups')
  const groups = followup.locator(':scope > li')
  const shared = groups.first()
  const dates = shared.getByRole('list', { name: 'Missed dates' }).locator('time')
  const values = (times: typeof dates) =>
    times.evaluateAll((elements) => elements.map((time) => time.getAttribute('datetime')))
  await expect(groups).toHaveCount(5)
  await expect(shared.getByText('6 absences', { exact: true })).toBeVisible()
  await expect(shared.getByRole('list', { name: 'Missed dates' })).toHaveCount(1)
  await expect(shared.getByRole('button')).toHaveCount(sharedAbsenceNames.length)
  for (const name of sharedAbsenceNames) {
    await expect(shared.getByRole('button', { name, exact: true })).toBeVisible()
  }
  expect(await values(dates)).toEqual(missedDates)

  const bilal = groups.filter({ has: page.getByRole('button', { name: 'Bilal', exact: true }) })
  const hala = groups.filter({ has: page.getByRole('button', { name: 'Hala', exact: true }) })
  await expect(bilal.getByRole('button')).toHaveText(['Bilal', 'Dana'])
  await expect(bilal).toContainText('5 absences')
  await expect(hala).toContainText('5 absences')
  await expect(hala.getByRole('button', { name: 'Legacy student' })).toBeVisible()
  expect(await values(bilal.locator('time'))).toEqual(missedDates.slice(1))
  expect(await values(hala.locator('time'))).toEqual(missedDates.filter((_, index) => index !== 1))

  const expand = page.getByRole('button', { name: 'Show all groups (7)' })
  await expect(followup.getByRole('button', { name: 'Tariq' })).toHaveCount(0)
  await expect(expand).toHaveAttribute('aria-expanded', 'false')
  await expand.press('Enter')
  const collapse = page.getByRole('button', { name: 'Show less' })
  await expect(collapse).toHaveAttribute('aria-expanded', 'true')
  await expect(collapse).toBeFocused()
  await expect(groups).toHaveCount(7)
  for (const name of ['Tariq', 'Yara']) {
    await expect(followup.getByRole('button', { name })).toBeVisible()
  }
  for (const name of [
    'Ahmad',
    'Earlier absence',
    'Future absence',
    'Withdrawn member',
    'Other course only',
  ]) {
    await expect(followup.getByRole('button', { name })).toHaveCount(0)
  }
  await collapse.press('Enter')
  await expect(expand).toBeFocused()
  await expect(groups).toHaveCount(5)

  const dateLabel = shared.locator(`.dashboard-strip time[datetime="${endDate}"]`)
  await expect(dateLabel).toHaveText(/^Saturday,? 12\/12$/)
  for (const language of ['en', 'ar']) {
    if (language === 'ar') {
      await clickAccountAction(page, 'العربية')
      await expect(shared.getByRole('list', { name: 'تواريخ الغياب' })).toBeVisible()
      await expect(dateLabel).toHaveText(
        /^السبت، \p{Decimal_Number}{2}\u200f?\/\p{Decimal_Number}{2}$/u,
      )
    }
    await page.evaluate(() => document.fonts.ready)
    for (const width of testInfo.project.name === 'mobile' ? [320, 662, 800] : [1280]) {
      await page.setViewportSize({ width, height: width === 800 ? 360 : 844 })
      const label = `${language} at ${width}px`
      const layout = await shared.locator('time').evaluateAll((dates) => {
        const range = document.createRange()
        return {
          rows: new Set(dates.map((date) => date.parentElement?.getBoundingClientRect().top)).size,
          lines: dates.map((date) => {
            const cardBounds = date.parentElement?.getBoundingClientRect()
            range.selectNodeContents(date)
            const rects = Array.from(range.getClientRects())
            return {
              rows: new Set(rects.map((rect) => rect.top)).size,
              fits:
                !!cardBounds &&
                rects.every(
                  (rect) => rect.left >= cardBounds.left && rect.right <= cardBounds.right,
                ),
            }
          }),
          viewportFits: document.documentElement.scrollWidth <= innerWidth,
        }
      })
      expect(layout.lines, label).toEqual(
        Array.from({ length: 6 }, () => ({ rows: 1, fits: true })),
      )
      expect(layout.viewportFits, label).toBe(true)
      if (width === 1280 || (width === 662 && language === 'ar')) {
        expect(layout.rows, label).toBe(1)
      }
      if (width === 320) expect(layout.rows, label).toBeGreaterThan(1)
      const targets = await shared.getByRole('button').evaluateAll((buttons) =>
        buttons.every((button) => {
          const box = button.getBoundingClientRect()
          return box.width >= 44 && box.height >= 44 && box.left >= 0 && box.right <= innerWidth
        }),
      )
      expect(targets, label).toBe(true)
      if (width !== 662) {
        const screenshot = testInfo.outputPath(`dashboard-groups-${width}-${language}.png`)
        await shared.screenshot({ path: screenshot })
        await testInfo.attach(`Dashboard groups ${label}`, {
          path: screenshot,
          contentType: 'image/png',
        })
      }
    }
  }
  await clickAccountAction(page, 'English')
  const date = page.getByLabel('Session date')
  await date.fill('2026-12-11')
  const omar = followup.getByRole('button', { name: 'Omar', exact: true })
  const omarGroup = groups.filter({ has: page.getByRole('button', { name: 'Omar', exact: true }) })
  await expect(omarGroup).toContainText('5 absences')
  expect(await values(omarGroup.locator('time'))).toEqual(missedDates.slice(0, -1))
  await expand.press('Enter')
  const earlier = groups.filter({ hasText: 'Earlier absence' })
  await expect(earlier.locator('time')).toHaveAttribute('datetime', earlierDate)
  await date.fill(endDate)
  await expect(earlier).toHaveCount(0)

  if (testInfo.project.name === 'mobile') await omar.tap()
  else await omar.press('Enter')
  const actions = page.getByRole('dialog', { name: 'Omar' })
  await actions.getByRole('button', { name: 'View full profile' }).click()
  await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get('course') === courseId && url.searchParams.get('date') === endDate,
  )
  const profileSession = page.locator('.student-attendance-session')
  await expect(profileSession.getByText('absent', { exact: true })).toBeVisible()
  await expect(profileSession.locator('time')).toHaveAttribute('datetime', endDate)
  await page.getByRole('button', { name: 'Back to dashboard' }).first().click()
  await expect(omar).toBeVisible()

  await page.getByLabel(/Change course/).click()
  await page.getByRole('button', { name: secondCourse.name, exact: true }).click()
  await expect(date).toHaveValue(endDate)
  await expect(groups).toHaveCount(1)
  await expect(shared.getByRole('button')).toHaveText(['Omar', 'Other course only'])
  await expect(shared.locator('time')).toHaveAttribute('datetime', endDate)
  await page.getByRole('button', { name: 'Take attendance' }).click()
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get('tab') === 'attendance' &&
      url.searchParams.get('course') === secondCourse.id &&
      url.searchParams.get('date') === endDate,
  )
})
