import { courseId, mockSyntheticNotebook, openNotebookHistory } from './syntheticNotebook'
import { clickRecordAction } from './recordActions'
import { clickAccountAction } from './profileActions'
import type { Status } from '../shared/ledger'
import { offlineAttendanceSyncSchema } from '../shared/offlineAttendance'
import { expect, test } from '@playwright/test'
import { mkdir } from 'node:fs/promises'

const browserErrors = new WeakMap<object, string[]>()
test.beforeEach(async ({ context, page }) => {
  const errors: string[] = []
  browserErrors.set(context, errors)
  const watch = (tab: typeof page) => {
    tab.on('pageerror', (error) => errors.push(error.message))
    tab.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
  }
  watch(page)
  context.on('page', watch)
})
test.afterEach(async ({ context }, testInfo) => {
  const errors = browserErrors.get(context) ?? []
  // The synthetic lost-response test deliberately aborts one network request.
  const unexpected = testInfo.title.includes('lost response')
    ? errors.filter((error) => !error.includes('net::ERR_FAILED'))
    : errors
  expect(unexpected).toEqual([])
})

test('authenticated notebook supports attendance, notes and corrections', async ({
  hasTouch,
  page,
}, testInfo) => {
  const external: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).hostname !== '127.0.0.1') external.push(request.url())
  })
  await mockSyntheticNotebook(page, { names: ['أحمد', 'Omar', 'ليلى'] })
  await page.goto('/?page=app')
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Notes', exact: true })).toHaveCount(0)
  const existingNote = 'Review the last two pages together next session.'
  const newNote = 'راجعت السورة اليوم'
  await expect(page.getByText(existingNote)).toHaveCount(0)
  const sessionDate = await page.getByLabel('Session date').inputValue()
  const marks = page.getByLabel('Attendance for ليلى')
  const present = marks.getByRole('button', { name: 'present', exact: true })
  const submittedStatuses: (Status | null)[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/attendance/sync') {
      const { records } = offlineAttendanceSyncSchema.parse(request.postDataJSON())
      submittedStatuses.push(...records.map(({ event }) => event.payload.status))
    }
  })
  await expect(marks.getByRole('button')).toHaveCount(1)
  await expect(present).toHaveAttribute('aria-pressed', 'false')
  const circle = present.locator('span')
  await expect(circle).toHaveCSS('width', '26px')
  const idleBackground = await circle.evaluate((button) => getComputedStyle(button).backgroundColor)
  await present.focus()
  await page.keyboard.press('Space')
  await expect(present).toHaveAttribute('aria-pressed', 'true')
  await expect(circle).not.toHaveCSS('background-color', idleBackground)
  await expect(present.locator('svg')).toHaveCSS('width', '16px')
  await expect.poll(() => submittedStatuses).toEqual(['present'])
  await expect(present).toBeFocused()
  await expect(present).toHaveCSS('outline-style', 'solid')
  for (const [pressed, statuses] of [
    [false, ['present', null]],
    [true, ['present', null, 'present']],
  ] as const) {
    if (hasTouch) await present.tap()
    else await present.click()
    await expect(present).toHaveAttribute('aria-pressed', String(pressed))
    await expect.poll(() => submittedStatuses).toEqual(statuses)
  }
  const student = page.getByRole('button', { name: 'ليلى', exact: true })
  const studentAttendance = page.getByRole('region', { name: 'Attendance', exact: true })
  const noteSection = page.getByRole('region', { name: 'Student notes' })
  const addNote = noteSection.getByRole('button', { name: 'Add note', exact: true })
  const noteField = noteSection.getByRole('textbox', { name: 'Note', exact: true })
  await expect(page.getByRole('button', { name: /Add note/ })).toHaveCount(0)
  await student.click()
  await expect(studentAttendance.getByText(`Session date (${sessionDate}): present`)).toBeVisible()
  await addNote.click()
  await noteField.fill('Cancelled note')
  await noteSection.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(noteField).toHaveCount(0)
  await expect(noteSection.getByText('Cancelled note')).toHaveCount(0)
  await addNote.click()
  await noteSection.getByLabel('Tags, separated by commas').fill('مراجعة, قراءة')
  await noteField.fill(newNote)
  await noteSection.getByRole('button', { name: 'Save note' }).click()
  await expect(noteSection.getByText(newNote)).toBeVisible()
  await page.goBack()
  await expect(student).toBeFocused()
  await expect(present).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText(newNote)).toHaveCount(0)
  expect(submittedStatuses).toEqual(['present', null, 'present'])
  await expect(page.getByRole('button', { name: /Save attendance/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Summary', exact: true }).click()
  const summaryRow = page.getByRole('row', { name: /ليلى/ })
  await expect(summaryRow.locator('td[data-label="present"]')).toHaveText('1')
  await expect(summaryRow.locator('td[data-label="absent"]')).toHaveText('0')
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await page.getByLabel('Session date').fill('2001-01-01')
  await student.click()
  await expect(studentAttendance.getByText('Session date (2001-01-01): Not marked')).toBeVisible()
  await addNote.click()
  await noteField.fill('Earlier session note')
  await noteSection.getByRole('button', { name: 'Save note' }).click()
  await expect(noteSection.getByText('Earlier session note')).toBeVisible()
  await page.goBack()
  await expect(page.getByText('Earlier session note')).toHaveCount(0)
  await page.getByRole('button', { name: 'Students', exact: true }).click()
  await expect(page.getByText(newNote)).toHaveCount(0)
  const openStudent = (name: string) =>
    page
      .getByRole('row')
      .filter({ hasText: name })
      .getByRole('button', { name: /^Open student/ })
  const notes = page.getByRole('list', { name: 'Student notes' })
  await openStudent('أحمد').click()
  await expect(notes.getByText(existingNote)).toBeVisible()
  await expect(page.getByText(newNote)).toHaveCount(0)
  await page.goBack()
  await openStudent('ليلى').click()
  const newRecord = notes.getByRole('listitem').filter({ hasText: newNote })
  await expect(newRecord.getByText('#مراجعة', { exact: true })).toBeVisible()
  await expect(newRecord.getByText('#قراءة', { exact: true })).toBeVisible()
  await expect(newRecord.locator('time')).toHaveAttribute('datetime', sessionDate)
  const earlierRecord = notes.getByRole('listitem').filter({ hasText: 'Earlier session note' })
  await expect(earlierRecord.locator('time')).toHaveAttribute('datetime', '2001-01-01')
  await expect(page.getByText(existingNote)).toHaveCount(0)
  if (testInfo.project.name === 'chromium') {
    await mkdir('.artifacts/verification', { recursive: true })
    await page.screenshot({ path: '.artifacts/verification/notebook.png', fullPage: true })
  }
  await openNotebookHistory(page)
  const note = page.locator('li').filter({ hasText: newNote })
  await clickRecordAction(note, 'Undo')
  const confirmation = page.getByRole('form', { name: 'Undo record' })
  await expect(confirmation.getByText(`ليلى · ${sessionDate} · ${newNote}`)).toBeVisible()
  await confirmation.getByLabel('Reason').fill('تصحيح')
  await confirmation.getByRole('button', { name: 'Append correction' }).click()
  await expect(note).toContainText('Undone')
  await expect(page.getByText('Correction: تصحيح')).toBeVisible()
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await page.getByLabel('Session date').fill(sessionDate)
  await expect(present).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'ليلى', exact: true }).click()
  await page.reload()
  await expect(studentAttendance.getByText(`Session date (${sessionDate}): present`)).toBeVisible()
  await expect(earlierRecord).toBeVisible()
  await expect(page.getByText(newNote)).toHaveCount(0)
  expect(external).toEqual([])
})

test('note tag suggestions toggle normalized existing tags from the notebook', async ({ page }) => {
  await mockSyntheticNotebook(page)
  await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
  await page.getByRole('button', { name: 'Omar', exact: true }).click()

  const notes = page.getByRole('region', { name: 'Student notes' })
  await expect(notes.getByText('No student notes')).toBeVisible()
  await notes.getByRole('button', { name: 'Add note', exact: true }).click()
  const tags = notes.getByLabel('Tags, separated by commas')
  const revision = notes.getByRole('button', { name: 'Toggle tag revision', exact: true })
  const followUp = notes.getByRole('button', { name: 'Toggle tag follow-up', exact: true })
  await expect(revision).toHaveAttribute('aria-pressed', 'false')
  await tags.fill('#REVISION، practice, revision')
  await expect(revision).toHaveAttribute('aria-pressed', 'true')

  await revision.click()
  await expect(tags).toHaveValue('practice')
  await expect(revision).toHaveAttribute('aria-pressed', 'false')
  await revision.click()
  await followUp.click()
  await expect(tags).toHaveValue('practice, revision, follow-up')
  await expect(followUp).toHaveAttribute('aria-pressed', 'true')

  await notes.getByRole('textbox', { name: 'Note', exact: true }).fill('Review again next week.')
  await notes.getByRole('button', { name: 'Save note', exact: true }).click()
  const saved = notes.getByRole('listitem').filter({ hasText: 'Review again next week.' })
  await expect(saved.getByText('#revision', { exact: true })).toHaveCount(1)
  await expect(saved.getByText('#follow-up', { exact: true })).toBeVisible()
})

test('individual marks persist across student navigation and can be corrected', async ({
  page,
}) => {
  await mockSyntheticNotebook(page, { names: ['أحمد', 'Omar', 'Lina'] })
  await page.goto('/?page=app')
  await page.getByRole('button', { name: /Continue attendance.*2/i }).click()
  const roster = page.getByRole('region', { name: 'Attendance list' })
  await page.getByRole('button', { name: 'Filter options' }).click()
  await expect(roster.getByLabel('Attendance for أحمد')).toHaveCount(0)
  await page.getByRole('button', { name: 'All', exact: true }).click()
  await page
    .getByRole('dialog', { name: 'Filter options' })
    .getByRole('button', { name: 'Close' })
    .click()
  const omar = page.getByRole('button', { name: 'Omar', exact: true })
  const omarRow = roster.getByRole('row').filter({ has: omar })
  const omarMarks = omarRow.getByRole('group', { name: 'Attendance for Omar' })
  const excusedCue = omarRow.getByText('excused', { exact: true })
  await omarMarks.getByRole('button', { name: 'present', exact: true }).click()
  await omar.click()
  await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
  const excused = page
    .getByRole('region', { name: 'Attendance history', exact: true })
    .getByRole('radio', { name: /^excused$/i })
  await excused.click()
  await expect(excused).toBeChecked()
  await page.goBack()
  await expect(omar).toBeFocused()
  await expect(omarMarks.getByRole('button', { pressed: true })).toHaveCount(0)
  await expect(excusedCue).toBeVisible()
  await expect(page.getByRole('button', { name: /Mark .* unmarked present/i })).toHaveCount(0)
  const lina = roster.getByRole('row').filter({ has: page.getByLabel('Attendance for Lina') })
  await lina.getByRole('button', { name: 'present', exact: true }).click()
  await expect(
    page.getByLabel('Attendance for Lina').getByRole('button', { pressed: true }),
  ).toHaveAccessibleName('present')
  await expect(excusedCue).toBeVisible()
  await expect(
    page.getByLabel('Attendance for أحمد').getByRole('button', { pressed: true }),
  ).toHaveAccessibleName('present')
  await expect(page.getByRole('button', { name: /Save attendance/ })).toHaveCount(0)
  await expect(page.getByText('Changes saved.')).toBeVisible()
  const attendanceUrl = page.url()
  await openNotebookHistory(page)
  await clickRecordAction(
    page
      .locator('li')
      .filter({ hasText: /Omar.*excused/i })
      .first(),
    'Undo',
  )
  await page.getByLabel('Reason', { exact: true }).fill('Wrong student selected')
  await page.getByRole('button', { name: 'Append correction' }).click()
  await expect(page.getByText('Correction: Wrong student selected')).toBeVisible()
  await page.goto(attendanceUrl)
  await expect(excusedCue).toHaveCount(0)
  await expect(omarMarks.getByRole('button', { pressed: true })).toHaveAccessibleName('present')
})

test('roster search matches private phone digits and location', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await mockSyntheticNotebook(page, {
    names: ['Maya', 'Omar'],
    role: 'teacher',
    details: [{ whatsapp: '+1 202 555 0111', location: 'District 7' }, { whatsapp: '05550122' }],
  })
  await page.goto('/?page=app')
  await page.getByRole('button', { name: 'Students', exact: true }).click()
  const search = page.getByRole('searchbox', { name: 'Find a student' })
  const rows = page.locator('.roster-students-table tbody tr')
  for (const term of [
    '+1 (202) 555-0111',
    '\u0660\u0660\u0661 \u0662\u0660\u0662 \u0665\u0665\u0665 \u0660\u0661\u0661\u0661',
    '\u06f0\u06f0\u06f1\u06f2\u06f0\u06f2\u06f5\u06f5\u06f5\u06f0\u06f1\u06f1\u06f1',
  ]) {
    await search.fill(term)
    await expect(rows).toHaveCount(1)
    await expect(rows.first()).toContainText('Maya')
    expect(new URL(page.url()).searchParams.has('q')).toBe(false)
  }
  await page.locator('.copy-view-link > button').click()
  expect(
    new URL(await page.evaluate(() => navigator.clipboard.readText())).searchParams.has('q'),
  ).toBe(false)
  await rows
    .first()
    .getByRole('button', { name: /^Open student/ })
    .click()
  await page.goBack()
  await expect(search).toHaveValue(
    '\u06f0\u06f0\u06f1\u06f2\u06f0\u06f2\u06f5\u06f5\u06f5\u06f0\u06f1\u06f1\u06f1',
  )
  await search.fill('055501')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('Omar')
  await search.fill('00')
  await expect(rows).toHaveCount(0)
  await search.fill('+1 (202) 555-0110')
  await expect(rows).toHaveCount(0)
  await search.fill('District 7')
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('Maya')
  expect(new URL(page.url()).searchParams.has('q')).toBe(false)
  await search.fill('Maya')
  expect(new URL(page.url()).searchParams.get('q')).toBe('Maya')
})

test('student search finds a normalized Arabic family name', async ({ page }) => {
  await mockSyntheticNotebook(page, { names: ['أحمد', 'Omar', 'سلمى إبراهيم'] })
  await page.goto('/?page=app')
  await page.getByRole('button', { name: 'Students', exact: true }).click()
  await clickAccountAction(page, 'العربية')
  const search = page.getByRole('searchbox', { name: 'ابحث عن طالب' })
  const rows = page.locator('.roster-students-table tbody tr')
  const matchingStudent = rows.filter({ hasText: 'سلمى إبراهيم' })
  const group = page.getByRole('combobox', { name: 'المجموعة', exact: true })
  for (const term of ['ابرا', 'ابراهم']) {
    await search.fill(term)
    await expect(matchingStudent).toBeVisible()
  }
  await group.selectOption('الحلقة الأولى')
  await expect(rows).toHaveCount(0)
  await group.selectOption('')
  await expect(matchingStudent).toBeVisible()
  await search.fill('unrelated')
  await expect(rows).toHaveCount(0)
  await search.clear()
  await expect(rows).toHaveCount(3)
})

test('several student search matches fit above the mobile keyboard', async ({
  page,
  hasTouch,
}, testInfo) => {
  const ar = hasTouch
  const matches = ar
    ? ['أحمد إبراهيم', 'سلمى إبراهيم', 'عمر إبراهيم']
    : ['Alex Ibrahim', 'Lina Ibrahim', 'Omar Ibrahim']
  await mockSyntheticNotebook(page, { names: [...matches, 'Unrelated Student'] })
  if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/?page=app&tab=roster')
  const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
  const list = page.getByRole('region', { name: ar ? 'قائمة الطلاب' : 'Student list' })
  const rows = list.locator('tbody tr')
  const openStudent = (name: string) =>
    list.getByRole('button', {
      name: `${ar ? 'فتح الطالب' : 'Open student'}: ${name}`,
      exact: true,
    })
  const attendance = rows.first().locator('td[data-label="Attendance"], td[data-label="الحضور"]')
  await expect(rows).toHaveCount(4)
  await expect(attendance).toBeVisible()
  const refreshLabel = ar ? 'تحديث' : 'Refresh'
  const refresh = page.getByRole('button', { name: refreshLabel, exact: true })
  const header = page.locator('.workspace-page-header')
  for (const width of [320, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 844 })
    const heading = await header.getByRole('heading').boundingBox()
    const button = await header.getByRole('button', { name: refreshLabel }).boundingBox()
    const count = await header.locator('.workspace-count').boundingBox()
    if (!heading || !button || !count) throw new Error('Students header is missing a control')
    expect(button.width).toBeGreaterThanOrEqual(44)
    expect(button.height).toBeGreaterThanOrEqual(44)
    expect(button.y + button.height / 2).toBeCloseTo(heading.y + heading.height / 2, 0)
    const [first, last] = ar ? [count, heading] : [heading, count]
    expect(first.x + first.width).toBeLessThanOrEqual(button.x)
    expect(button.x + button.width).toBeLessThanOrEqual(last.x)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
  }
  await expect(refresh).toHaveAttribute('title', refreshLabel)
  await page.setViewportSize({ width: 390, height: 844 })
  const term = ar ? 'ابرا' : 'Ibrahim'
  await search.fill(term)
  await expect(rows).toHaveCount(3)
  await expect(header).toBeHidden()
  await expect(refresh).toBeVisible()

  // Clip the visible area without moving the fixed navigation up over the results.
  const aboveKeyboard = { x: 0, y: 0, width: 390, height: 490 }
  for (const name of matches) {
    const button = openStudent(name)
    await expect(button).toBeInViewport({ ratio: 1 })
    const bounds = await button.boundingBox()
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
    expect(bounds && bounds.y + bounds.height).toBeLessThanOrEqual(aboveKeyboard.height)
  }
  await testInfo.attach('mobile student search', {
    body: await page.screenshot({ clip: aboveKeyboard }),
    contentType: 'image/png',
  })
  await page.setViewportSize({ width: 320, height: 460 })
  const matchButtons = list.getByRole('button', { name: /^(فتح الطالب|Open student):/ })
  for (let index = 0; index < 2; index++) {
    const button = matchButtons.nth(index)
    await expect(button).toBeInViewport({ ratio: 1 })
    expect(
      await button.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect()
        return element.contains(document.elementFromPoint(x + width / 2, y + height / 2))
      }),
    ).toBe(true)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.setViewportSize({ width: 390, height: 844 })

  const student = openStudent(matches[2])
  if (hasTouch) await student.tap()
  else await student.click()
  await expect(
    page.getByRole('heading', { name: ar ? 'معلومات الطالب' : 'Student information' }),
  ).toBeVisible()
  await page.getByRole('button', { name: ar ? 'العودة إلى الطلاب' : 'Back to students' }).click()
  await expect(search).toHaveValue(term)
  await expect(student).toBeFocused()
  await page.setViewportSize({ width: 1280, height: 800 })
  await expect(header.getByRole('button', { name: refreshLabel })).toBeVisible()
  await expect(attendance).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  await search.clear()
  await search.blur()
  await expect(rows).toHaveCount(4)
  await expect(attendance).toBeVisible()
})

test('a signed-in view copies its own address without stray parameters', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/?page=app&token=secret')
  await expect(page.getByRole('button', { name: 'Copy link', exact: true })).toHaveCount(0)
  await mockSyntheticNotebook(page)
  const view = `/?page=app&view=notebook&tab=attendance&course=${courseId}`
  await page.goto(`${view}&token=secret`)
  const expected = new URL(view, page.url())
  expected.searchParams.set(
    'tables',
    Buffer.from(
      JSON.stringify({ attendance: { sorting: [{ id: 'teacher', desc: false }], filters: [] } }),
    ).toString('base64url'),
  )
  const copy = page.locator('.copy-view-link > button')
  const manual = page.locator('.copy-view-fallback input')
  await expect(copy).toHaveAccessibleName('Copy link')
  await copy.click()
  await expect(copy).toHaveAccessibleName('Link copied')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expected.href)

  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: () => Promise.reject(new DOMException('Clipboard denied', 'NotAllowedError')),
    })
  })
  await copy.click()
  await expect(manual).toHaveValue(expected.href)
  await expect(manual).toBeFocused()
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Copy link', exact: true })).toHaveCount(0)
})
