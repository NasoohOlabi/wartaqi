import { expect, test, type Page } from '@playwright/test'
import { neonSnapshotSchema } from '../shared/neon'
import { offlineAttendanceSyncSchema } from '../shared/offlineAttendance'
import { confirmAttendanceDate } from './confirmAttendanceDate'
import { clickRecordAction, expectIconOnlyAction } from './recordActions'
import { courseId, mockSyntheticNotebook, openNotebookHistory } from './syntheticNotebook'

const olderDate = '2024-02-29'
const damascusDay = '2026-12-15'
const afterDamascusMidnight = new Date('2026-12-14T21:15:00Z')
const sessionUrl = `/?page=app&tab=attendance&course=${courseId}&date=${olderDate}`
const secondCourse = {
  id: '40000000-0000-4000-8000-000000000002',
  name: 'Other course',
  open: true,
}

test.use({ timezoneId: 'America/Los_Angeles' })

test('student profile can save a note for Damascus today or for the selected session', async ({
  page,
}, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  if (ar) {
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    await page.setViewportSize({ width: 320, height: 800 })
  }
  await page.clock.setFixedTime(afterDamascusMidnight)
  await mockSyntheticNotebook(page, { role: 'teacher', sessionDate: olderDate })
  await page.goto(sessionUrl)
  await page.getByRole('button', { name: 'Omar', exact: true }).click()

  const information = page.getByRole('region', {
    name: ar ? 'معلومات الطالب' : 'Student information',
  })
  const notes = page.getByRole('region', { name: ar ? 'ملاحظات الطالب' : 'Student notes' })
  const todayAction = information.getByRole('button', {
    name: ar ? 'إضافة ملاحظة لليوم' : 'Add a note for today',
    exact: true,
  })
  const sessionAction = notes.getByRole('button', {
    name: ar ? 'إضافة ملاحظة' : 'Add note',
    exact: true,
  })
  for (const [region, action, date, text] of [
    [information, todayAction, damascusDay, 'Today’s profile note'],
    [notes, sessionAction, olderDate, 'Historical profile note'],
  ] as const) {
    await action.click()
    const form = region.locator('form')
    const note = form.getByRole('textbox', { name: ar ? 'الملاحظة' : 'Note', exact: true })
    await expect(note).toBeFocused()
    await expect(form.locator('time')).toHaveAttribute('datetime', date)
    await note.fill(text)
    const saved = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/student/sync' && response.ok(),
    )
    await form.getByRole('button', { name: ar ? 'حفظ الملاحظة' : 'Save note' }).click()
    await saved
    await expect(form).toHaveCount(0)
    await expect(
      notes.getByRole('listitem').filter({ hasText: text }).locator('time'),
    ).toHaveAttribute('datetime', date)
    await expect(page).toHaveURL((url) => url.searchParams.get('date') === olderDate)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

function attendanceWrites(page: Page) {
  const writes: ReturnType<
    typeof offlineAttendanceSyncSchema.parse
  >['records'][number]['event']['payload'][] = []
  page.on('request', (request) => {
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/attendance/sync')
      return
    const { records } = offlineAttendanceSyncSchema.parse(request.postDataJSON())
    writes.push(...records.map(({ event }) => event.payload))
  })
  return writes
}

function presentButton(page: Page, name: string) {
  return page.getByLabel(`Attendance for ${name}`).getByRole('button', { name: 'present' })
}

test('main Attendance opens on the Damascus day while dated routes keep their dates', async ({
  page,
}) => {
  await page.clock.setFixedTime(afterDamascusMidnight)
  await mockSyntheticNotebook(page, { sessionDate: olderDate })
  const writes = attendanceWrites(page)
  await page.goto(`/?page=app&tab=dashboard&course=${courseId}&date=${olderDate}`)

  const date = page.getByLabel('Session date', { exact: true })
  await expect(date).toHaveValue(olderDate)
  await page.getByRole('button', { name: /Continue attendance/ }).click()
  await expect(date).toHaveValue(olderDate)
  const pages = page.getByRole('navigation', { name: 'Attendance pages' })
  await pages.getByRole('button', { name: 'Summary', exact: true }).click()
  await pages.getByRole('button', { name: 'Session', exact: true }).click()
  await expect(date).toHaveValue(olderDate)

  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  await navigation.getByRole('button', { name: 'Attendance', exact: true }).click()
  await expect(date).toHaveValue(damascusDay)
  await presentButton(page, 'Omar').click()
  await expect.poll(() => writes).toMatchObject([{ date: damascusDay, status: 'present' }])

  await page.goBack()
  await expect(date).toHaveValue(olderDate)
  await page.goto(sessionUrl)
  await page.reload()
  await expect(date).toHaveValue(olderDate)
})

test('a different date is announced in full and cancellation leaves marks untouched', async ({
  page,
}, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  await mockSyntheticNotebook(page, { names: ['Mariam', 'Omar'], sessionDate: olderDate })
  const writes = attendanceWrites(page)
  await page.goto(sessionUrl)

  const dialog = page.getByRole('alertdialog', {
    name: ar ? 'تأكيد تاريخ الحضور' : 'Confirm attendance date',
  })
  const cancel = dialog.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel', exact: true })
  const confirm = dialog.getByRole('button', {
    name: ar ? 'المتابعة لهذا التاريخ' : 'Continue for this date',
  })
  const mark = (student: string) =>
    page.getByLabel(`${ar ? 'الحضور للطالب' : 'Attendance for'} ${student}`).locator('button')
  const mariam = mark('Mariam')

  await mariam.focus()
  await mariam.press('Space')
  await expect(dialog).toBeVisible()
  await expect(cancel).toBeFocused()
  await expect(dialog.locator('time')).toHaveAttribute('datetime', olderDate)
  await expect(dialog.locator('time')).toHaveText(
    ar ? 'الخميس، ٢٩ شباط ٢٠٢٤' : 'Thursday, 29 February 2024',
  )
  await expect(mariam).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(mariam).toBeFocused()
  expect(writes).toEqual([])

  await mariam.click()
  await confirm.click()
  await expect(mariam).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(() => writes).toMatchObject([{ date: olderDate, status: null }])
  await mark('Omar').click()
  await expect(mark('Omar')).toHaveAttribute('aria-pressed', 'true')
  await expect
    .poll(() => writes)
    .toMatchObject([
      { date: olderDate, status: null },
      { date: olderDate, status: 'present' },
    ])
})

for (const language of ['en', 'ar']) {
  test(`course profile edits the selected calendar date in ${language}`, async ({
    page,
  }, testInfo) => {
    const ar = language === 'ar'
    const pastDate = '2026-12-10'
    const unrecordedDate = '2026-12-11'
    const profileUrl = `/?page=app&tab=attendance&course=${courseId}&date=${damascusDay}`
    await page.addInitScript(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 800 })
    await page.clock.setFixedTime(afterDamascusMidnight)
    const [student] = await mockSyntheticNotebook(page, {
      names: ['Mariam', 'Omar'],
      role: 'teacher',
      sessionDate: pastDate,
    })
    const writes = attendanceWrites(page)
    const loadedNotebook = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/notebook' && response.ok(),
    )
    await page.goto(profileUrl)
    const snapshot = neonSnapshotSchema.parse(await (await loadedNotebook).json())
    const enrollment = snapshot.enrollments.find(
      (entry) => entry.courseId === courseId && entry.studentId === student.studentId,
    )
    if (!enrollment) throw new Error('Synthetic course enrollment is missing')
    await page.getByRole('button', { name: 'Mariam', exact: true }).click()

    const profile = page.locator('.student-details')
    const history = profile.getByRole('region', { name: ar ? 'سجل الحضور' : 'Attendance history' })
    const monthBar = history.locator('.student-calendar-month')
    const calendar = history.getByRole('table')
    const day = (date: string) =>
      calendar.getByRole('button').filter({ has: page.locator(`time[datetime="${date}"]`) })
    const choices = history.getByRole('radiogroup')
    const selectedDate = history.locator('.student-calendar-selection-heading time')
    const present = choices.getByRole('radio', { name: ar ? 'حاضر' : /^present$/i })
    const absent = choices.getByRole('radio', { name: ar ? 'غائب' : /^absent$/i })
    const excused = choices.getByRole('radio', { name: ar ? 'معذور' : /^excused$/i })
    const clearLabel = ar ? 'مسح علامة الحضور' : 'Clear attendance mark'
    const clearMark = history.getByRole('button', { name: clearLabel })
    const previousMonth = ar ? 'الشهر السابق' : 'Previous month'
    const nextMonth = ar ? 'الشهر التالي' : 'Next month'
    const prompt = page.getByRole('alertdialog', {
      name: ar ? 'تأكيد تاريخ الحضور' : 'Confirm attendance date',
    })
    const confirm = prompt.getByRole('button', {
      name: ar ? 'المتابعة لهذا التاريخ' : 'Continue for this date',
    })
    const keepSessionDate = () =>
      expect(page).toHaveURL(
        (url) =>
          url.searchParams.get('date') === damascusDay &&
          url.searchParams.get('course') === courseId &&
          url.searchParams.get('student') === student.studentId,
      )

    for (const [region, name, icon] of [
      [profile, ar ? 'إضافة ملاحظة لليوم' : 'Add a note for today', 'sticky-note'],
      [profile, ar ? 'إضافة ملاحظة' : 'Add note', 'sticky-note'],
      [profile, ar ? 'تسجيل الحضور' : 'Take attendance', 'clipboard-check'],
      [monthBar, previousMonth, 'chevron-left'],
      [monthBar, nextMonth, 'chevron-right'],
      [monthBar, ar ? 'عرض الجدول' : 'Show table', 'table-2'],
    ] as const) {
      await expectIconOnlyAction(region.getByRole('button', { name, exact: true }), name, icon)
    }

    await expect(day(damascusDay)).toHaveAttribute('aria-pressed', 'true')
    await expect(clearMark).toBeDisabled()
    await history.getByRole('button', { name: previousMonth, exact: true }).click()
    await day('2026-11-30').click()
    await expect(day('2026-11-30')).toHaveAttribute('aria-pressed', 'true')
    await expect(selectedDate).toHaveAttribute('datetime', '2026-11-30')
    await expect(clearMark).toBeDisabled()
    await history.getByRole('button', { name: nextMonth, exact: true }).click()
    await day(pastDate).click()
    await expect(day(pastDate)).toHaveAttribute('aria-pressed', 'true')
    await expect(selectedDate).toHaveAttribute('datetime', pastDate)
    await expect(present).toBeChecked()
    await expectIconOnlyAction(clearMark, clearLabel, 'eraser')
    await expect(clearMark).toBeEnabled()
    const calendarBox = await calendar.boundingBox()
    const choicesBox = await choices.boundingBox()
    if (!calendarBox || !choicesBox)
      throw new Error('The calendar and attendance choices must be visible')
    expect(choicesBox.y).toBeGreaterThanOrEqual(calendarBox.y + calendarBox.height)
    for (const control of [present, absent, excused, clearMark]) {
      const bounds = await control.boundingBox()
      if (!bounds) throw new Error('An attendance choice is hidden')
      expect(bounds.y + bounds.height / 2).toBeCloseTo(choicesBox.y + choicesBox.height / 2, 0)
    }
    await keepSessionDate()
    expect(writes).toEqual([])

    await absent.click()
    await expect(prompt.locator('time')).toHaveAttribute('datetime', pastDate)
    await expect(present).toBeChecked()
    await prompt.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel', exact: true }).click()
    await expect(prompt).not.toBeVisible()
    await expect(present).toBeChecked()
    await expect(day(pastDate)).toHaveAccessibleName(ar ? /حاضر/ : /Present/)
    expect(writes).toEqual([])

    await absent.click()
    await expect(prompt.locator('time')).toHaveAttribute('datetime', pastDate)
    await confirm.click()
    await expect(absent).toBeChecked()
    await expect(day(pastDate)).toHaveAccessibleName(ar ? /غائب/ : /Absent/)
    await excused.click()
    await expect(excused).toBeChecked()
    await expect(day(pastDate)).toHaveAccessibleName(ar ? /معذور/ : /Excused/)

    await day(unrecordedDate).click()
    await expect(choices.getByRole('radio', { checked: true })).toHaveCount(0)
    await expect(clearMark).toBeDisabled()
    await day(pastDate).click()
    await clearMark.click()
    await expect(prompt.locator('time')).toHaveAttribute('datetime', pastDate)
    await confirm.click()
    await expect(choices.getByRole('radio', { checked: true })).toHaveCount(0)
    await expect(clearMark).toBeDisabled()

    await day(unrecordedDate).click()
    await present.click()
    await expect(prompt.locator('time')).toHaveAttribute('datetime', unrecordedDate)
    await confirm.click()
    await expect(present).toBeChecked()
    await expect(day(unrecordedDate)).toHaveAccessibleName(ar ? /حاضر/ : /Present/)
    await keepSessionDate()
    await expect
      .poll(() => writes)
      .toEqual(
        [
          { date: pastDate, status: 'absent' },
          { date: pastDate, status: 'excused' },
          { date: pastDate, status: null },
          { date: unrecordedDate, status: 'present' },
        ].map((mark) => ({
          ...mark,
          kind: 'attendance',
          studentId: student.studentId,
          enrollmentId: enrollment.id,
        })),
      )
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  })
}

test('profile Excused and the correction form confirm the inherited session date', async ({
  page,
}) => {
  await mockSyntheticNotebook(page, { names: ['Mariam', 'Omar'], sessionDate: olderDate })
  const writes = attendanceWrites(page)
  let correctionWrites = 0
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      ['/api/events', '/api/events/correct'].includes(new URL(request.url()).pathname)
    )
      correctionWrites++
  })

  await page.goto(sessionUrl)
  await page.getByRole('button', { name: 'Omar', exact: true }).click()
  const excused = page
    .getByRole('region', { name: 'Attendance history', exact: true })
    .getByRole('radio', { name: /^excused$/i })
  const prompt = page.getByRole('alertdialog', { name: 'Confirm attendance date' })
  const cancel = prompt.getByRole('button', { name: 'Cancel', exact: true })
  await excused.click()
  await expect(prompt.locator('time')).toHaveAttribute('datetime', olderDate)
  await cancel.click()
  await expect(excused).not.toBeChecked()
  expect(writes).toEqual([])
  await excused.click()
  await confirmAttendanceDate(page, olderDate)
  await expect.poll(() => writes).toMatchObject([{ date: olderDate, status: 'excused' }])
  await page.goBack()

  const attendanceUrl = page.url()
  await openNotebookHistory(page)
  await clickRecordAction(
    page
      .locator('li')
      .filter({ hasText: /Mariam.*present/i })
      .first(),
    'Undo',
  )
  const correction = page.getByRole('form', { name: 'Undo record' })
  const reason = correction.getByLabel('Reason')
  const submit = correction.getByRole('button', { name: 'Append correction' })
  await reason.fill('Correct the practice record')
  await submit.click()
  await expect(prompt.locator('time')).toHaveAttribute('datetime', olderDate)
  await cancel.click()
  await expect(reason).toHaveValue('Correct the practice record')
  await expect(submit).toBeFocused()
  expect(correctionWrites).toBe(0)
  await submit.click()
  await confirmAttendanceDate(page, olderDate)
  await expect(correction).toHaveCount(0)
  await page.goto(attendanceUrl)
  await expect(presentButton(page, 'Mariam')).toHaveAttribute('aria-pressed', 'false')
  expect(correctionWrites).toBe(1)
})

test('date approval expires after switching course or day and after backgrounding', async ({
  page,
}) => {
  await page.clock.install({ time: afterDamascusMidnight })
  await mockSyntheticNotebook(page, {
    names: ['Mariam', 'Omar'],
    courses: [{ id: courseId, name: 'Synthetic course', open: true }, secondCourse],
    sessionDate: olderDate,
  })
  await page.goto(sessionUrl)
  const mark = presentButton(page, 'Omar')
  const prompt = page.getByRole('alertdialog', { name: 'Confirm attendance date' })
  const cancel = prompt.getByRole('button', { name: 'Cancel', exact: true })
  await mark.click()
  await confirmAttendanceDate(page, olderDate)
  await expect(mark).toHaveAttribute('aria-pressed', 'true')

  await page.getByLabel(/Change course/).click()
  await page.getByRole('button', { name: secondCourse.name, exact: true }).click()
  await expect(mark).toHaveCount(0)
  await page.getByLabel(/Change course/).click()
  await page.getByRole('button', { name: 'Synthetic course', exact: true }).click()
  await mark.click()
  await confirmAttendanceDate(page, olderDate)
  await expect(mark).toHaveAttribute('aria-pressed', 'false')

  await page.clock.setSystemTime(new Date('2026-12-15T21:00:00Z'))
  await mark.click()
  await expect(prompt).toBeVisible()
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(prompt).toHaveCount(0)
  await expect(mark).toHaveAttribute('aria-pressed', 'false')

  await mark.click()
  await confirmAttendanceDate(page, olderDate)
  await expect(mark).toHaveAttribute('aria-pressed', 'true')
  await page.getByLabel('Session date').fill('2024-03-01')
  await page.getByLabel('Session date').fill(olderDate)
  await mark.click()
  await expect(prompt).toBeVisible()
  await cancel.click()
  await expect(mark).toHaveAttribute('aria-pressed', 'true')
})

test('cancelled historical attendance stays out of the offline queue', async ({
  context,
  page,
}) => {
  await mockSyntheticNotebook(page, { role: 'teacher', sessionDate: olderDate })
  await page.goto(sessionUrl)
  await expect
    .poll(() => page.evaluate(() => Boolean(localStorage.getItem('halaqa-offline-access'))))
    .toBe(true)
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true)
  // The synthetic API would otherwise still answer intercepted requests offline.
  await page.route('**/api/**', (route) => route.abort('internetdisconnected'))
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByText('Offline', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Omar', exact: true }).click()
  const history = page.getByRole('region', { name: 'Attendance history', exact: true })
  const mark = history.getByRole('radio', { name: 'Present' })
  const prompt = page.getByRole('alertdialog', { name: 'Confirm attendance date' })
  await expect(history.getByText('Absent · Not marked', { exact: true })).toBeVisible()
  await expect(history.getByRole('button', { name: 'Clear attendance mark' })).toBeDisabled()
  await mark.click()
  await prompt.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(mark).not.toBeChecked()
  await expect(page.getByText(/pending changes/)).toHaveCount(0)
  await page.reload()
  await expect(mark).toBeVisible()
  await expect(mark).not.toBeChecked()
  await expect(page.getByText(/pending changes/)).toHaveCount(0)

  await mark.click()
  await confirmAttendanceDate(page, olderDate)
  await expect(page.getByText(/1 pending changes/)).toBeVisible()
  await page.reload()
  await expect(mark).toBeChecked()
})
