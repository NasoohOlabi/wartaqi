import { expect, test } from '@playwright/test'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

test('attendance controls stay inline and the phone date has room for its value', async ({
  page,
}, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  await page.addInitScript(
    (language) => localStorage.setItem('halaqa-language-preference', language),
    ar ? 'ar' : 'en',
  )
  const student = ar ? 'طالب تجريبي باسم طويل' : 'Practice Student With a Long Name'
  await mockSyntheticNotebook(page, { names: [student, 'Omar'] })
  await page.goto(`/?page=app&tab=attendance&course=${courseId}`)
  const correctionLabel = ar ? 'تصحيح العلامة' : 'Correct this mark'
  const correction = page.getByRole('button', { name: `${correctionLabel}: ${student}` })
  const group = page.getByRole('group', {
    name: `${ar ? 'الحضور للطالب' : 'Attendance for'} ${student}`,
  })
  const unmarked = page.getByRole('group', {
    name: `${ar ? 'الحضور للطالب' : 'Attendance for'} Omar`,
  })
  const date = page.getByLabel(ar ? 'تاريخ الجلسة' : 'Session date')
  await expect(correction).toBeVisible()
  const present = group.getByRole('button', { name: ar ? 'حاضر' : 'present', exact: true })
  await expect(group.getByRole('button')).toHaveCount(1)
  await expect(present).toHaveAttribute('aria-pressed', 'true')
  await expect(present).toHaveAttribute('title', ar ? 'حاضر' : 'present')
  await expect(unmarked.getByRole('button')).toHaveCount(1)
  await expect(unmarked.getByRole('button')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByRole('button', { name: `${correctionLabel}: Omar` })).toHaveCount(0)

  for (const width of [320, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    const marks = await group.boundingBox()
    const pencil = await correction.boundingBox()
    const unmarkedBox = await unmarked.boundingBox()
    if (!marks || !pencil || !unmarkedBox) throw new Error('Expected visible attendance controls')
    expect(pencil.y + pencil.height / 2).toBeCloseTo(marks.y + marks.height / 2)
    expect(pencil.width).toBeGreaterThanOrEqual(44)
    expect(pencil.height).toBeGreaterThanOrEqual(44)
    expect(ar ? pencil.x : marks.x).toBeGreaterThanOrEqual(
      ar ? marks.x + marks.width : pencil.x + pencil.width,
    )
    expect(marks.x).toBeCloseTo(unmarkedBox.x)
    expect(marks.x).toBeGreaterThanOrEqual(0)
    expect(marks.x + marks.width).toBeLessThanOrEqual(width)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    )

    if (width === 320) {
      const target = await present.boundingBox()
      expect(target?.width).toBeGreaterThanOrEqual(44)
      expect(target?.height).toBeGreaterThanOrEqual(44)
      await expect(date).toHaveCSS('appearance', 'none')
      await page.screenshot({
        path: `.artifacts/verification/attendance-controls-${ar ? 'ar' : 'en'}.png`,
      })
    }
  }
  await page.setViewportSize({ width: 390, height: 800 })
  if (ar) await date.tap()
  else await date.click()
  await expect(date.and(page.locator(':open'))).toBeVisible()
  await page.keyboard.press('Escape')
  await correction.click()
  await expect(page.getByRole('dialog', { name: `${correctionLabel} · ${student}` })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(correction).toBeFocused()
})

test('session search composes with attendance controls', async ({ page }, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  await page.addInitScript(
    (language) => localStorage.setItem('halaqa-language-preference', language),
    ar ? 'ar' : 'en',
  )
  await mockSyntheticNotebook(page, {
    names: [
      'Previously marked',
      'Omar',
      'Samira',
      'إبراهيم',
      ...Array.from({ length: 20 }, (_, index) => `Practice student ${index + 1}`),
    ],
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
  const firstResult = page.locator('.attendance-table tbody tr').first()
  const target = ar ? 'إبراهيم' : 'Omar'
  const present = ar ? 'حاضر' : 'present'
  await expect(
    page.getByRole('button', { name: ar ? 'عرض غير المسجلين' : 'Show unmarked' }),
  ).toHaveCount(0)
  await expect(removedHeading).toHaveCount(0)
  await expect(title).toBeVisible()
  await expect(sort).toBeVisible()
  await expect(filter).toBeVisible()
  for (const input of [search, date]) {
    expect(await input.evaluate((element) => element.closest('label'))).toBeNull()
  }
  await expect(title).toBeInViewport()
  if (ar) await search.tap()
  else await search.click()
  await expect(search).toBeFocused()
  await expect(search).toBeInViewport({ ratio: 1 })
  await expect(date).toBeInViewport({ ratio: 1 })
  for (const control of [title, sort, filter]) {
    await expect(control).toBeVisible()
    await expect(control).not.toBeInViewport()
  }
  const scrollTop = await page.evaluate(() => scrollY)
  await search.blur()
  expect(await page.evaluate(() => scrollY)).toBe(scrollTop)
  await page.evaluate(() => scrollTo(0, 0))
  await expect(filter).toBeInViewport()
  const originalDate = await date.inputValue()
  await date.fill('2026-11-20')
  await expect(page).toHaveURL(/date=2026-11-20/)
  await date.fill(originalDate)
  await search.fill('Practice studen')
  await expect(firstResult).toBeInViewport({ ratio: 1 })
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect(firstResult).not.toBeInViewport()
  await page.keyboard.type('t')
  await expect(search).toHaveValue('Practice student')
  await expect(search).toBeFocused()
  await expect(firstResult).toBeInViewport({ ratio: 1 })
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Backspace')
  await expect(search).toHaveValue('')
  await expect(search).toBeFocused()
  await expect(firstResult).toBeInViewport({ ratio: 1 })
  await search.fill(target)
  const markPresent = attendance(target).getByRole('button', { name: present, exact: true })
  if (ar) await markPresent.tap()
  else await markPresent.click({ delay: 150 })
  await expect(markPresent).toHaveAttribute('aria-pressed', 'true')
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
  await search.clear()
  await search.blur()
  await expect(attendance('Samira')).toBeVisible()
  await expect(attendance(target).getByRole('button', { pressed: true })).toHaveAccessibleName(
    present,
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
  await add.selectOption({ label: ar ? 'الحضور' : 'Attendance' })
  await menu
    .getByLabel(ar ? 'تصفية الحضور' : 'Filter Attendance', { exact: true })
    .selectOption({ label: ar ? 'غائب' : 'absent' })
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
  await search.press('Tab')
  await expect(date).toBeFocused()
  await expect(title).toBeVisible()
  await expect(sort).toBeVisible()
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 500 })
    await expect(search).toBeVisible()
    await expect(date).toBeVisible()
    await expect(filter).toBeVisible()
    if (width === 320) {
      await page.screenshot({
        path: `.artifacts/verification/attendance-search-date-${ar ? 'ar' : 'en'}.png`,
      })
    }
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
    const searchBox = await search.boundingBox()
    const dateBox = await date.boundingBox()
    if (!searchBox || !dateBox) throw new Error('Expected visible search and date controls')
    expect(searchBox.y).toBe(dateBox.y)
    expect(searchBox.width / dateBox.width).toBeCloseTo(2)
    expect(ar ? dateBox.x + dateBox.width : searchBox.x + searchBox.width).toBeLessThanOrEqual(
      ar ? searchBox.x : dateBox.x,
    )
    expect((await filter.boundingBox())?.y).toBeLessThan(searchBox.y)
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

test('a session outside the visible roster counts on a restricted or focused profile', async ({
  page,
}, testInfo) => {
  const role = testInfo.project.name === 'mobile' ? 'teacher' : 'administrator'
  const [student] = await mockSyntheticNotebook(page, { role, names: ['Salma'] })
  const date = '2021-11-12'
  const enrollment = {
    id: crypto.randomUUID(),
    courseId,
    studentId: student.studentId,
    level: '',
    practical: null,
    theory: null,
  }
  const dates = { [enrollment.id]: [date] }
  await page.route(/\/api\/notebook(?:\?|$)/, (route) => {
    const focused = new URL(route.request().url()).searchParams.get('focusView') === 'student'
    return route.fulfill({
      json: {
        teacher: {
          id: '10000000-0000-4000-8000-000000000001',
          name: 'Synthetic User',
          role,
          canRead: true,
          canWrite: true,
          expiresAt: null,
        },
        students: [student],
        courses: [{ id: courseId, name: 'Synthetic course', open: true }],
        enrollments: [enrollment],
        events: [],
        ...(role === 'teacher'
          ? { peerSessionDates: dates }
          : focused
            ? { focus: { kind: 'student', sessionDates: dates } }
            : {}),
      },
    })
  })
  await page.goto(
    `/?page=app&view=student&student=${student.studentId}&course=${courseId}&date=${date}`,
  )
  const session = page.locator('.student-attendance-session')
  await expect(session.getByText('absent', { exact: true })).toBeVisible()
  await expect(session.locator('time')).toHaveAttribute('datetime', date)
  await page.reload()
  await expect(session.getByText('absent', { exact: true })).toBeVisible()
})

test('session summary follows marks and date across roster filters', async ({ page }, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  await page.addInitScript(
    (language) => localStorage.setItem('halaqa-language-preference', language),
    ar ? 'ar' : 'en',
  )
  await mockSyntheticNotebook(page, { names: ['ليلى', 'Omar', 'Samira'], role: 'teacher' })
  await page.setViewportSize({ width: ar ? 320 : 1280, height: 800 })
  await page.goto(`/?page=app&tab=attendance&course=${courseId}`)

  const summary = page.getByRole('complementary', { name: ar ? 'الملخص' : 'Summary' })
  const metric = (label: string) =>
    summary.getByText(label, { exact: true }).locator('..').locator('strong')
  const labels = {
    marked: ar ? 'تم تسجيل الحضور' : 'Marked on this date',
    present: ar ? 'حاضر' : 'Present',
    absent: ar ? 'غائب' : 'Absent',
    excused: ar ? 'معذور' : 'Excused',
  }
  const expectCounts = async (counts: Record<keyof typeof labels, number>) => {
    await expect(metric(labels.marked)).toHaveText(String(counts.marked))
    await expect(metric(labels.present)).toHaveText(String(counts.present))
    await expect(metric(labels.absent)).toHaveText(String(counts.absent))
    await expect(metric(labels.excused)).toHaveText(String(counts.excused))
  }
  const attendance = (name: string) =>
    page.getByRole('group', { name: `${ar ? 'الحضور للطالب' : 'Attendance for'} ${name}` })
  const present = attendance('Omar').getByRole('button', {
    name: ar ? 'حاضر' : 'present',
    exact: true,
  })
  const samira = page.getByRole('button', { name: 'Samira', exact: true })
  const samiraRow = page.getByRole('row').filter({ has: samira })
  const studentAttendance = page.getByRole('region', {
    name: ar ? 'الحضور' : 'Attendance',
    exact: true,
  })
  const excused = studentAttendance.getByRole('button', {
    name: ar ? 'معذور' : 'excused',
    exact: true,
  })
  const cue = samiraRow.getByText(ar ? 'معذور' : 'excused', { exact: true })
  const date = page.getByLabel(ar ? 'تاريخ الجلسة' : 'Session date')
  const sessionDate = await date.inputValue()

  await expect(metric(ar ? 'الطلاب' : 'Students')).toHaveText('3')
  await expectCounts({ marked: 1, present: 1, absent: 2, excused: 0 })
  await present.click()
  await samira.click()
  await expect(studentAttendance.getByText('Synthetic course', { exact: true })).toBeVisible()
  await expect(studentAttendance.locator(`time[datetime="${sessionDate}"]`).first()).toBeVisible()
  await excused.click()
  await expect(excused).toHaveAttribute('aria-pressed', 'true')
  await page.goBack()
  await expect(attendance('Samira').getByRole('button', { pressed: true })).toHaveCount(0)
  await expect(cue).toBeVisible()
  await expectCounts({ marked: 3, present: 2, absent: 0, excused: 1 })

  const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
  await search.fill('Omar')
  await expect(attendance('ليلى')).toHaveCount(0)
  await expect(attendance('Samira')).toHaveCount(0)
  await expectCounts({ marked: 3, present: 2, absent: 0, excused: 1 })
  await present.click()
  await expectCounts({ marked: 2, present: 1, absent: 1, excused: 1 })

  await search.clear()
  const filter = ar ? 'خيارات التصفية' : 'Filter options'
  await page.getByRole('button', { name: filter }).click()
  await page
    .getByRole('dialog', { name: filter })
    .getByRole('button', { name: ar ? 'لم يُسجّل' : 'Unrecorded', exact: true })
    .click()
  await page.keyboard.press('Escape')
  await expect(attendance('ليلى')).toHaveCount(0)
  await expect(attendance('Samira')).toHaveCount(0)
  await expectCounts({ marked: 2, present: 1, absent: 1, excused: 1 })

  await date.fill('2001-01-01')
  await expectCounts({ marked: 0, present: 0, absent: 0, excused: 0 })
  await date.fill(sessionDate)
  await expectCounts({ marked: 2, present: 1, absent: 1, excused: 1 })
  await page.getByRole('button', { name: filter }).click()
  await page
    .getByRole('dialog', { name: filter })
    .getByRole('button', { name: ar ? 'تم التسجيل' : 'Recorded', exact: true })
    .click()
  await page.keyboard.press('Escape')
  await expect(cue).toBeVisible()
  await samira.click()
  await expect(excused).toHaveAttribute('aria-pressed', 'true')
  await excused.click()
  await expect(excused).toHaveAttribute('aria-pressed', 'false')
  await page.goBack()
  await expect(attendance('Samira')).toHaveCount(0)
  await expectCounts({ marked: 1, present: 1, absent: 2, excused: 0 })
  await attendance('ليلى').locator('.attendance-present').click()
  await expectCounts({ marked: 0, present: 0, absent: 0, excused: 0 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    ar ? 320 : 1280,
  )
})
