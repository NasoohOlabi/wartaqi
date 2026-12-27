import { expectIconOnlyAction } from './recordActions'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { makeEvent } from '../shared/ledger'
import { neonAdminBoardSchema, neonSnapshotSchema } from '../shared/neon'
import { clickAccountAction } from './profileActions'

test.use({ trace: 'off' })
const actorId = '10000000-0000-4000-8000-000000000001'
const courseId = '30000000-0000-4000-8000-000000000001'
const studentIds = [1, 2, 3, 4, 5, 6].map((n) => `20000000-0000-4000-8000-00000000000${n}`)
const scores: (number | null)[] = [2, 10, 100, 0, null]

async function syntheticTables(
  page: Page,
  role: 'administrator' | 'student' = 'administrator',
  courseName = 'Alpha course',
  resultScenario = false,
  { arabicAttendance = false, attendanceTeachers = false } = {},
) {
  const teacherNames = arabicAttendance
    ? ['أحمد منصور', 'مها صالح', 'خالد إبراهيم']
    : ['Ahmad Mansour', 'Maha Saleh', 'Khaled Ibrahim']
  const teachers = teacherNames.map((name, index) => ({
    teacherId: `10000000-0000-4000-8000-00000000000${index + 1}`,
    name,
    active: true,
  }))
  const students = (
    arabicAttendance
      ? [
          ['عمر', 'الحموي'],
          ['عمر', 'الخطيب'],
          ['عمر', 'الحلبي'],
          ['يوسف', 'النجار'],
          ['ليث', 'الشامي'],
          ['إبراهيم', 'الرفاعي'],
        ]
      : (resultScenario
          ? ['Zulu', 'Alpha', 'Charlie', 'Delta', 'Echo', 'Foxtrot']
          : ['Zulu', 'Alpha', 'Charlie', 'Delta', 'Echo']
        ).map((firstName) => [firstName, 'Family'])
  ).map(([firstName, family], index) => ({
    kind: 'student',
    studentId: studentIds[index],
    name: `${firstName} ${family}`,
    firstName,
    lastName: !arabicAttendance && index === 4 ? 'Alpha Family' : family,
    group: index === 0 ? '1.0' : String(index + 1),
    active: true,
    teacherId: actorId,
    whatsapp: index === 4 ? null : `00123${index}`,
    location: 'Synthetic location',
    birthYear: index === 4 || (attendanceTeachers && index === 3) ? null : 2000 + index,
  }))
  const enrollments = students.map((student, index) => ({
    id: `40000000-0000-4000-8000-00000000000${index + 1}`,
    courseId,
    studentId: student.studentId,
    level: attendanceTeachers
      ? ['2', '2', '3', '2', '', '3'][index]
      : index === 4
        ? ''
        : index === 0
          ? '2.00'
          : String(index + 1),
    ...(attendanceTeachers && index !== 4
      ? {
          teacherId: teachers[index % teachers.length].teacherId,
          teacherName: teachers[index % teachers.length].name,
        }
      : {}),
    practical: resultScenario
      ? ([90.5, 85, 100, 0, null, 0][index] ?? null)
      : (scores[index] ?? null),
    theory: resultScenario ? [90, 85, 100, 0, 100, 0][index] : 100,
    active: index !== 4,
    handbookReceived: index % 2 === 0,
  }))
  students.push({
    kind: 'student',
    studentId: '20000000-0000-4000-8000-000000000007',
    name: 'Historical Family',
    firstName: 'Historical',
    lastName: 'Family',
    group: '',
    active: false,
    teacherId: actorId,
    whatsapp: null,
    location: '',
    birthYear: null,
  })
  const teacher = {
    role: 'administrator',
    id: actorId,
    name: 'Synthetic Admin',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const board = neonAdminBoardSchema.parse({
    accounts: [],
    teachers: attendanceTeachers
      ? teachers
      : [{ teacherId: actorId, name: 'Synthetic teacher', active: true }],
    students,
  })
  const snapshot = neonSnapshotSchema.parse({
    teacher,
    students,
    enrollments,
    courses: [
      { id: '30000000-0000-4000-8000-000000000002', name: 'Zebra course', open: false },
      { id: courseId, name: courseName, open: true },
    ],
    events: enrollments.flatMap((entry) =>
      resultScenario && entry.studentId === studentIds[5]
        ? []
        : ['2026-11-12', '2026-11-13', '2026-11-14'].map((date, index) =>
            makeEvent('synthetic-table-check', {
              kind: 'attendance',
              studentId: entry.studentId,
              enrollmentId: entry.id,
              date,
              status: resultScenario
                ? entry.studentId === studentIds[2]
                  ? 'absent'
                  : 'present'
                : index === 2
                  ? 'absent'
                  : 'present',
            }),
          ),
    ),
  })
  const writes: string[] = []
  await page.route('**/api/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (req.method() !== 'GET') writes.push(path)
    if (path.startsWith('/api/auth/')) {
      const now = new Date().toISOString()
      return route.fulfill({
        json: {
          user: {
            id: actorId,
            name: 'Synthetic user',
            email: 'tables@example.test',
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
          },
          session: {
            id: 'synthetic-session',
            userId: actorId,
            token: 'synthetic',
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
            createdAt: now,
            updatedAt: now,
          },
        },
      })
    }
    if (path === '/api/me')
      return route.fulfill({
        json: {
          account:
            role === 'administrator'
              ? teacher
              : {
                  role,
                  id: studentIds[0],
                  name: 'Synthetic student',
                  canRead: true,
                  canWrite: false,
                  expiresAt: null,
                },
        },
      })
    if (path === '/api/notebook') return route.fulfill({ json: snapshot })
    if (path === '/api/admin') return route.fulfill({ json: board })
    if (path === '/api/student/attendance')
      return route.fulfill({
        json: {
          student: { studentId: studentIds[0], name: 'Synthetic student', group: '1.0' },
          attendance: [
            { date: '2026-11-14', status: 'absent', course: 'Zebra course' },
            { date: '2026-11-12', status: 'present', course: 'Alpha course' },
            { date: '2026-11-13', status: 'excused', course: 'Alpha course' },
            { date: '2026-11-15', status: 'absent' },
          ],
        },
      })
    return route.fulfill({ status: 501, json: { error: 'Unexpected synthetic request' } })
  })
  return { writes, snapshot }
}

async function everyColumn(
  table: Locator,
  count: number,
  actions = false,
  filters = true,
  compactCourseRoster = false,
) {
  const page = table.page()
  if (compactCourseRoster) await expect(table).toBeHidden()
  else await expect(table).toBeVisible()
  const toolbar = page.locator('.table-toolbar, .workspace-page-actions')
  const sort = toolbar.getByRole('button', { name: 'Sort options' })
  const filter = toolbar.getByRole('button', { name: 'Filter options' })
  const headers = table.locator('thead th[aria-sort]')
  await expect(headers).toHaveCount(compactCourseRoster ? 0 : count)
  await expect(table.locator('caption')).toHaveCount(0)
  await expect(filter).toHaveCount(filters ? 1 : 0)
  for (const trigger of await toolbar.locator('.table-control-trigger').all()) {
    const bounds = await trigger.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(44)
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
  }
  if ((page.viewportSize()?.width ?? 0) <= 1024) {
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      const records = compactCourseRoster ? page.locator('.course-mobile-roster') : table
      await expect(records).toBeVisible()
      const geometry = await records.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        return {
          scroll: element.scrollWidth,
          client: element.clientWidth,
          overflow: [...element.querySelectorAll('*')].flatMap((child) => {
            const rect = child.getBoundingClientRect()
            return rect.width > 0 &&
              rect.height > 0 &&
              (rect.right > bounds.right + 1 || rect.left < bounds.left - 1)
              ? [
                  {
                    tag: child.tagName,
                    className: child.className,
                    left: rect.left,
                    right: rect.right,
                  },
                ]
              : []
          }),
        }
      })
      expect(geometry.scroll, JSON.stringify(geometry)).toBeLessThanOrEqual(geometry.client + 1)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true)
    }
    if (
      compactCourseRoster ||
      (await table.evaluate((element) => element.classList.contains('mobile-record-table')))
    ) {
      await expect(table.locator('thead')).toBeHidden()
      await sort.click()
      const labels = compactCourseRoster
        ? ['First name', 'Last name', 'Course level', 'Teacher', 'Enrolled', 'Handbook received']
        : await headers.evaluateAll((items) => items.map((item) => item.getAttribute('aria-label')))
      await expect(page.getByLabel('Add column').locator('option:not([disabled])')).toHaveText(
        labels.map((label) => label ?? ''),
      )
      await page.keyboard.press('Escape')
      if (filters) {
        await filter.click()
        await expect(page.getByLabel('Add filter').locator('option:not([disabled])')).toHaveCount(
          count,
        )
        await page.keyboard.press('Escape')
      }
      return
    }
  }
  for (const header of await headers.all()) {
    const button = header.locator('.table-sort')
    const bounds = await button.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(44)
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
    await button.click()
    await expect(header).toHaveAttribute('aria-sort', 'ascending')
    await button.click()
    await expect(header).toHaveAttribute('aria-sort', 'descending')
    await button.click()
    await expect(header).toHaveAttribute('aria-sort', 'none')
  }
  if (actions) await expect(table.locator('thead th').last().getByRole('button')).toHaveCount(0)
}

async function sortFromToolbar(
  page: Page,
  {
    column,
    descending = false,
    ar = false,
  }: { column: string; descending?: boolean; ar?: boolean },
) {
  await page.getByRole('button', { name: ar ? 'خيارات الفرز' : 'Sort options' }).click()
  if (descending) {
    await page
      .getByRole('button', { name: ar ? 'اتجاه الفرز 1: تصاعدي' : 'Sort direction 1: Ascending' })
      .click()
  } else {
    await page.getByLabel(ar ? 'إضافة عمود' : 'Add column').selectOption(column)
  }
  await page.keyboard.press('Escape')
}

test('roster badges and filtering use active memberships in course order', async ({ page }) => {
  const { snapshot, writes } = await syntheticTables(page)
  snapshot.enrollments.push({
    ...snapshot.enrollments[0],
    id: '40000000-0000-4000-8000-000000000008',
    courseId: snapshot.courses[0].id,
  })
  await page.goto('/?page=app&tab=roster')
  const rows = page.locator('.roster-students-table tbody tr')
  const first = rows.filter({ hasText: 'Zulu' })
  for (const layout of ['desktop', 'mobile']) {
    await expect(first.locator(`.roster-courses-${layout} .roster-course-badge`)).toHaveText([
      'Zebra course',
      'Alpha course',
    ])
  }
  await expect(rows.filter({ hasText: 'Echo' }).locator('.roster-courses')).toHaveText('None')
  await page.getByRole('button', { name: 'Filter options' }).click()
  await page.getByLabel('Add filter', { exact: true }).selectOption('courses')
  await page.getByRole('searchbox', { name: 'Filter Courses' }).fill('Zebra')
  await expect(rows).toHaveCount(1)
  await expect(first).toHaveCount(1)
  expect(writes).toEqual([])
})

test('roster birth years sort numerically and filter literally', async ({ page }) => {
  const { writes } = await syntheticTables(page)
  await page.goto('/?page=app&tab=roster')
  const rows = page.locator('.roster-students-table tbody tr')
  await sortFromToolbar(page, { column: 'birthYear' })
  await expect(rows.locator('td:nth-child(6)')).toHaveText([
    '2000',
    '2001',
    '2002',
    '2003',
    '—',
    '—',
  ])
  expect(
    await rows
      .first()
      .locator('td:nth-child(6) bdi')
      .evaluate((year) => year.getClientRects().length),
  ).toBe(1)
  await page.getByRole('button', { name: 'Filter options' }).click()
  await page.getByLabel('Add filter', { exact: true }).selectOption('birthYear')
  await page.getByRole('searchbox', { name: 'Filter Birth year' }).fill('2001')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('Alpha')
  await page.getByRole('button', { name: 'Filter options' }).click()
  await page.getByRole('searchbox', { name: 'Filter Birth year' }).fill('2010')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(rows).toHaveCount(0)
  expect(writes).toEqual([])
})

test('whole decimal levels display consistently and retain raw edit values', async ({ page }) => {
  const { writes } = await syntheticTables(page)
  await page.goto('/?page=app&tab=roster')
  await expect(
    page.locator('tbody tr').filter({ hasText: 'Zulu' }).locator('td').nth(4),
  ).toHaveText('1')
  await page.goto(`/?page=app&view=student&student=${studentIds[0]}`)
  const levelBadge = page.locator('.student-detail-profile .student-detail-level')
  await expect(levelBadge).toHaveText('Level 1')
  await page.goto(`/?page=app&view=student&student=${studentIds[0]}&course=${courseId}`)
  await expect(levelBadge).toHaveText('Level 2')
  await page.goto(`/?page=app&view=courses&course=${courseId}&courseView=students`)
  if ((page.viewportSize()?.width ?? Infinity) <= 700) {
    const header = page.locator('.course-swipe-header').filter({ hasText: 'Zulu Family' })
    await expect(header.locator('.course-mobile-meta')).toContainText('Course level 2')
  } else {
    const row = page.locator('tbody tr').filter({ hasText: 'Zulu' })
    await expect(row.locator('td').nth(2)).toHaveText('2')
  }
  await page.goto(`/?page=app&view=courses&course=${courseId}&courseView=grades`)
  await expect(
    page.locator('tbody tr').filter({ hasText: 'Zulu' }).locator('td').nth(2),
  ).toHaveText('2')
  await expect(page.getByRole('button', { name: 'Sort by Enrolled' })).toHaveCount(0)
  await expect(page.locator('tbody tr')).toHaveCount(5)
  expect(writes).toEqual([])
})

test('every staff table column sorts and filters without writes', async ({ page }, testInfo) => {
  const { writes } = await syntheticTables(page)
  for (const [query, columns, actions] of [
    ['view=courses', 2, true],
    [`view=courses&course=${courseId}&courseView=students`, 6, false],
    [`view=courses&course=${courseId}&courseView=grades`, 8, true],
    ['tab=roster', 7, true],
    [`view=student&student=${studentIds[0]}`, 3, false],
    [`tab=summary&course=${courseId}`, 5, false],
  ] satisfies [string, number, boolean][]) {
    await page.goto(`/?page=app&${query}`)
    let table = page.locator('table').first()
    if (query.startsWith('view=student&')) {
      const history = page.locator('.student-details-history')
      await history.locator('summary').click()
      await history.getByRole('button', { name: 'Show table' }).click()
      table = history.locator('table')
    }
    const compactCourseRoster =
      query.includes('courseView=students') && (page.viewportSize()?.width ?? Infinity) <= 700
    await everyColumn(
      table,
      columns,
      actions,
      !query.includes('courseView=grades'),
      compactCourseRoster,
    )
  }
  for (const raw of [
    '{broken',
    JSON.stringify({
      courses: {
        sorting: [{ id: 'removed-column', desc: true }],
        filters: [{ id: 'removed-column', value: 'hidden' }],
      },
    }),
  ]) {
    await page.goto(`/?page=app&view=courses&tables=${encodeURIComponent(raw)}`)
    await expect(page.locator('table tbody tr')).toHaveCount(2)
    await expect(page.locator('thead th[aria-sort="none"]')).toHaveCount(2)
  }
  await page.goto('/?page=app&view=settings&settingsSection=hub')
  await page
    .getByRole('navigation', { name: 'Settings directory' })
    .getByRole('link', { name: 'Students', exact: true })
    .click()
  const table = page.locator('table')
  await everyColumn(table, 7, true)
  const legacyFilters = encodeURIComponent(
    JSON.stringify({
      'admin-students': {
        sorting: [{ id: 'active', desc: true }],
        filters: [{ id: 'active', value: '1' }],
      },
    }),
  )
  await page.goto(`/?page=app&view=settings&settingsSection=students&tables=${legacyFilters}`)
  await expect(table.locator('tbody tr')).toHaveCount(6)
  await page.getByRole('button', { name: 'Filter options' }).click()
  await expect(page.getByRole('dialog', { name: 'Filter options' })).toBeVisible()
  await expect(page.getByRole('option', { name: 'Active', exact: true })).toHaveCount(0)
  await page.getByLabel('Add filter').selectOption({ label: 'Location' })
  await page.getByLabel('Filter Location', { exact: true }).fill('Synthetic')
  await expect(table.locator('tbody tr')).toHaveCount(5)
  await clickAccountAction(page, 'العربية')
  await expect(table.locator('tbody tr')).toHaveCount(5)
  await page.getByRole('button', { name: 'خيارات التصفية' }).click()
  await expect(page.getByLabel('تصفية المنطقة', { exact: true })).toHaveValue('Synthetic')
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({
    path: `.artifacts/verification/filter-popup-ar-${testInfo.project.name}.png`,
  })
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
  }
  expect(writes).toEqual([])
})

test('wide student details align profile fields, attendance and notes', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium')
  const { writes, snapshot } = await syntheticTables(page)
  const [enrollment] = snapshot.enrollments
  snapshot.events.push(
    makeEvent('synthetic-table-check', {
      kind: 'note',
      studentId: studentIds[0],
      date: '2026-11-14',
      tags: ['revision'],
      text: 'Review the next passage.',
    }),
    makeEvent('synthetic-table-check', {
      kind: 'attendance',
      studentId: studentIds[0],
      enrollmentId: enrollment.id,
      date: '2026-09-30',
      status: 'excused',
    }),
    makeEvent('synthetic-table-check', {
      kind: 'attendance',
      studentId: studentIds[0],
      enrollmentId: enrollment.id,
      date: '2026-11-01',
      status: 'present',
    }),
  )
  await page.setViewportSize({ width: 1920, height: 560 })
  await page.goto(`/?page=app&tab=roster&course=${courseId}`)
  const student = page.locator('.roster-students-table tbody tr').filter({ hasText: 'Zulu' })
  await student.getByRole('button', { name: 'Open student', exact: true }).click()
  const details = page.locator('.student-details')
  await mkdir('.artifacts/verification', { recursive: true })
  for (const ar of [false, true]) {
    if (ar) {
      await clickAccountAction(page, 'العربية')
      // The first pass finished in the notes panel, below the profile summary.
      await details.evaluate((profile) => profile.scrollIntoView({ block: 'start' }))
    }
    const overview = details.getByRole('heading', {
      name: ar ? 'معلومات الطالب' : 'Student information',
    })
    const edit = details.getByRole('button', { name: ar ? 'تعديل الطالب' : 'Edit student' })
    const back = details.getByRole('button', {
      name: ar
        ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0637\u0644\u0627\u0628'
        : 'Back to students',
      exact: true,
    })
    const attendance = details.getByRole('button', {
      name: ar ? 'تسجيل الحضور' : 'Take attendance',
    })
    const note = details.getByRole('button', {
      name: ar ? 'إضافة ملاحظة' : 'Add note',
      exact: true,
    })
    const history = details.getByRole('region', {
      name: ar ? 'سجل الحضور' : 'Attendance history',
    })
    const calendar = history.getByRole('table')
    const recordedDates = calendar.locator('button time')
    const day = (date: string) =>
      calendar.getByRole('button').filter({ has: page.locator(`time[datetime="${date}"]`) })
    const selectedDay = history.getByRole('region')
    const previousMonth = history.getByRole('button', {
      name: ar ? 'الشهر السابق' : 'Previous month',
    })
    const nextMonth = history.getByRole('button', { name: ar ? 'الشهر التالي' : 'Next month' })
    const results = details.locator('.student-course-results')
    await expect(
      results.getByRole('heading', {
        name: ar
          ? '\u0646\u062a\u0627\u0626\u062c \u0627\u0644\u062f\u0648\u0631\u0627\u062a'
          : 'Course results',
      }),
    ).toBeVisible()
    await expect(results.locator('th').first()).toHaveText(
      ar ? '\u0627\u0644\u062f\u0648\u0631\u0629' : 'Course',
    )
    const profile = details.locator('.student-detail-profile')
    await expect(profile.locator('.student-detail-name')).toHaveText('Zulu Family')
    await expect(profile.getByRole('link', { name: 'Alpha course' })).toBeVisible()
    const notes = details.getByRole('region', { name: ar ? 'ملاحظات الطالب' : 'Student notes' })
    await expect(notes.getByText('Review the next passage.')).toBeVisible()
    await expect(notes.locator('time')).toHaveAttribute('datetime', '2026-11-14')
    await expect(calendar.getByRole('columnheader')).toHaveCount(7)
    await expect(recordedDates).toHaveCount(4)
    expect(
      await recordedDates.evaluateAll((dates) =>
        dates.map((date) => date.getAttribute('datetime')),
      ),
    ).toEqual(['2026-11-01', '2026-11-12', '2026-11-13', '2026-11-14'])
    const latestDay = day('2026-11-14')
    await expect(latestDay).toHaveAccessibleName(ar ? /غائب/ : /Absent/)
    await expect(latestDay).toHaveAttribute('aria-pressed', 'true')
    await expect(selectedDay.getByText('Alpha course', { exact: true })).toBeVisible()
    await expect(nextMonth).toBeDisabled()
    for (const width of [1624, 1920, 2560]) {
      await page.setViewportSize({ width, height: 560 })
      await expect(results.locator('tbody tr').first()).toBeInViewport({ ratio: 1 })
      const profileBounds = await details.locator('.student-details-overview').boundingBox()
      const historyBounds = await history.boundingBox()
      const notesBounds = await notes.boundingBox()
      const attendanceBounds = await details.locator('.student-details-attendance').boundingBox()
      if (!profileBounds || !historyBounds || !notesBounds || !attendanceBounds)
        throw new Error('Student detail sections are hidden')
      expect(attendanceBounds.y).toBeGreaterThan(profileBounds.y + profileBounds.height)
      expect(notesBounds.y).toBe(attendanceBounds.y)
      expect(historyBounds.width).toBeGreaterThan(notesBounds.width)
      if (ar) expect(notesBounds.x + notesBounds.width).toBeLessThan(attendanceBounds.x)
      else expect(notesBounds.x).toBeGreaterThan(attendanceBounds.x + attendanceBounds.width)
    }
    const firstDay = day('2026-11-12')
    const [firstBox, secondBox] = await Promise.all([
      firstDay.boundingBox(),
      day('2026-11-13').boundingBox(),
    ])
    if (!firstBox || !secondBox) throw new Error('Recorded days are hidden')
    expect(ar ? firstBox.x > secondBox.x : firstBox.x < secondBox.x).toBe(true)
    const sessionDate = details.locator('.student-details-attendance time')
    const originalDate = await sessionDate.evaluate((time: HTMLTimeElement) => time.dateTime)
    await firstDay.press('Enter')
    await expect(firstDay).toHaveAttribute('aria-pressed', 'true')
    await expect(selectedDay.locator('time')).toHaveAttribute('datetime', '2026-11-12')
    await expect(selectedDay.getByText(ar ? 'حاضر' : 'Present', { exact: true })).toBeVisible()
    await previousMonth.click()
    await expect(recordedDates).toHaveCount(0)
    await expect(
      history.getByText(
        ar ? 'لا توجد سجلات حضور في هذا الشهر' : 'No attendance records this month',
        { exact: true },
      ),
    ).toBeVisible()
    await previousMonth.click()
    await expect(day('2026-09-30')).toHaveAttribute('aria-pressed', 'true')
    await expect(sessionDate).toHaveAttribute('datetime', originalDate)
    await expect(selectedDay.getByText(ar ? 'معذور' : 'Excused', { exact: true })).toBeVisible()
    await expect(previousMonth).toBeDisabled()
    await nextMonth.click()
    await nextMonth.click()
    await expect(latestDay).toHaveAttribute('aria-pressed', 'true')
    await history.getByRole('button', { name: ar ? 'عرض الجدول' : 'Show table' }).click()
    const rows = history.locator('tbody tr')
    await expect(rows).toHaveCount(5)
    const sort = history.getByRole('button', { name: ar ? 'ترتيب حسب التاريخ' : 'Sort by Date' })
    await sort.click()
    await expect(rows.first().locator('td').first()).toHaveText('2026-09-30')
    await sort.click()
    await expect(rows.first().locator('td').first()).toHaveText('2026-11-14')
    await sort.click()
    await history.getByRole('button', { name: ar ? 'عرض التقويم' : 'Show calendar' }).click()
    await expect(latestDay).toHaveAttribute('aria-pressed', 'true')
    await page.setViewportSize({ width: 1624, height: 900 })
    await clickAccountAction(page, ar ? 'داكن' : 'Light')
    await page.screenshot({
      path: `.artifacts/verification/student-detail-wide-${ar ? 'ar' : 'en'}.png`,
    })
    await page.setViewportSize({ width: 894, height: 759 })
    for (const button of [edit, back, attendance, note]) {
      await expect(button.locator('svg[aria-hidden="true"]')).toBeVisible()
      expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    }
    const titleBounds = await overview.boundingBox()
    const editBounds = await edit.boundingBox()
    if (!titleBounds || !editBounds) throw new Error('Student heading or edit button is hidden')
    expect(editBounds.y).toBeLessThan(titleBounds.y + titleBounds.height)
    expect(editBounds.y + editBounds.height).toBeGreaterThan(titleBounds.y)
    if (ar) expect(editBounds.x + editBounds.width).toBeLessThan(titleBounds.x)
    else expect(editBounds.x).toBeGreaterThan(titleBounds.x + titleBounds.width)
    await page.setViewportSize({ width: 320, height: 844 })
    for (const [label, action] of [
      [ar ? 'الحضور' : 'Attendance', attendance],
      [ar ? 'ملاحظات الطالب' : 'Student notes', note],
    ] as const) {
      const heading = await details.getByRole('heading', { name: label, exact: true }).boundingBox()
      const button = await action.boundingBox()
      if (!heading || !button) throw new Error('Student activity heading or action is hidden')
      expect(button.y + button.height / 2).toBeCloseTo(heading.y + heading.height / 2, 0)
    }
    await page.setViewportSize({ width: 894, height: 759 })
    await note.click()
    await expect(
      notes.getByRole('textbox', { name: ar ? 'الملاحظة' : 'Note', exact: true }),
    ).toBeVisible()
    await notes.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel', exact: true }).click()
  }
  await details
    .getByRole('button', {
      name: '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0637\u0644\u0627\u0628',
      exact: true,
    })
    .click()
  await expect(student).toBeVisible()
  await page.setViewportSize({ width: 1624, height: 900 })
  await page.goto('/?page=app&view=student&student=20000000-0000-4000-8000-000000000007')
  await details.locator('.student-details-history summary').click()
  await expect(details.getByText('لا توجد سجلات حضور')).toBeVisible()
  await expect(details.getByText('لا توجد ملاحظات')).toBeVisible()
  await page.screenshot({ path: '.artifacts/verification/student-detail-empty-ar.png' })
  expect(writes).toEqual([])
})

test('compact roster opens by student name and sorts from its toolbar', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile')
  const courseName = 'وارتق 5'
  const { writes, snapshot } = await syntheticTables(page, 'administrator', courseName)
  const profileStudent = snapshot.students.find((student) => student.studentId === studentIds[0])
  if (!profileStudent) throw new Error('Synthetic profile student is missing')
  profileStudent.whatsapp = '0912345678'
  profileStudent.location = 'حمص'
  await page.goto('/?page=app&tab=roster')
  const table = page.locator('.roster-students-table')
  const rows = table.locator('tbody tr')
  for (const ar of [false, true]) {
    if (ar) await clickAccountAction(page, 'العربية')
    const title = page.getByRole('heading', { name: ar ? 'طلابك' : 'Your students' })
    const sort = page.getByRole('button', { name: ar ? 'خيارات الفرز' : 'Sort options' })
    const filter = page.getByRole('button', { name: ar ? 'خيارات التصفية' : 'Filter options' })
    await expect(table.locator('thead')).toBeHidden()
    await expect(table.locator('caption')).toHaveCount(0)
    const first = rows.first()
    const open = first.getByRole('button', {
      name: ar ? 'فتح الطالب: Zulu Family' : 'Open student: Zulu Family',
    })
    await expect(open).toHaveText('Zulu Family')
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      const heading = await title.boundingBox()
      const name = await open.boundingBox()
      const attendance = await first.locator('.roster-attendance-rate').boundingBox()
      const dial = await first
        .getByRole('link', { name: '0912 345 678', exact: true })
        .boundingBox()
      const phone = await first.locator('.roster-student-phone').boundingBox()
      const level = await first.locator('.roster-level').boundingBox()
      const year = await first.locator('.roster-birth-year').boundingBox()
      const courses = await first.locator('.roster-courses-mobile summary').boundingBox()
      const row = await first.boundingBox()
      if (!heading || !name || !attendance || !dial || !row)
        throw new Error('Roster title or student fields are hidden')
      if (!phone || !level || !year || !courses) throw new Error('Roster fields are hidden')
      expect(name.y + name.height / 2).toBeCloseTo(dial.y + dial.height / 2, 0)
      if (ar) expect(phone.x + phone.width).toBeLessThan(name.x)
      else expect(name.x + name.width).toBeLessThan(phone.x)
      expect(level.y + level.height / 2).toBeCloseTo(year.y + year.height / 2, 0)
      expect(year.y + year.height / 2).toBeCloseTo(courses.y + courses.height / 2, 0)
      expect(courses.height).toBeGreaterThanOrEqual(44)
      expect(courses.width).toBeGreaterThanOrEqual(44)
      if (width === 390) expect(row.height).toBeLessThan(108)
      await expect(first.locator('td').nth(5)).toHaveText('2000')
      await expect(rows.filter({ hasText: 'Echo' }).locator('td').nth(5)).toBeHidden()
      await expect(first.locator('td').nth(5)).toHaveAttribute(
        'data-label',
        ar ? 'سنة الميلاد' : 'Birth year',
      )
      expect(name.height).toBeGreaterThanOrEqual(44)
      expect(name.y + name.height).toBeLessThanOrEqual(attendance.y)
      for (const control of [sort, filter]) {
        const button = await control.boundingBox()
        if (!button) throw new Error('Roster toolbar control is hidden')
        expect(button.height).toBeGreaterThanOrEqual(44)
        expect(button.width).toBeGreaterThanOrEqual(44)
        expect(button.y).toBeLessThan(heading.y + heading.height)
        if (ar) expect(button.x + button.width).toBeLessThanOrEqual(heading.x)
        else expect(button.x).toBeGreaterThanOrEqual(heading.x + heading.width)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
      if (width === 390) {
        await first.screenshot({
          path: `.artifacts/verification/notebook-student-row-${ar ? 'ar' : 'en'}.png`,
          scale: 'css',
        })
      }
    }
    if (ar) {
      await page.setViewportSize({ width: 390, height: 844 })
      await clickAccountAction(page, 'داكن')
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await title.evaluate((heading) => heading.closest('section')?.scrollIntoView())
      await mkdir('.artifacts/verification', { recursive: true })
      await page.screenshot({ path: '.artifacts/verification/compact-roster-ar.png' })
    }
    await open.click()
    const details = page.locator('.student-details')
    const profileTitle = details.getByRole('heading', {
      name: ar ? 'معلومات الطالب' : 'Student information',
    })
    await expect(profileTitle).toBeVisible()
    const profile = details.locator('.student-detail-profile')
    const name = profile.locator('.student-detail-name')
    const level = profile.locator('.student-detail-level')
    const chat = profile.getByRole('link', { name: ar ? /محادثة واتساب/ : /WhatsApp chat/ })
    const dial = profile.getByRole('link', { name: '0912 345 678', exact: true })
    const location = profile.getByText('حمص', { exact: true })
    const birthYear = profile.getByText('2000', { exact: true })
    const course = profile.getByRole('link', { name: courseName })
    const edit = details.getByRole('button', { name: ar ? 'تعديل الطالب' : 'Edit student' })
    const refresh = details.getByRole('button', { name: ar ? 'تحديث' : 'Refresh' })
    await expectIconOnlyAction(edit, ar ? 'تعديل الطالب' : 'Edit student', 'pencil')
    const backName = ar ? 'العودة إلى الطلاب' : 'Back to students'
    const back = page.getByRole('button', { name: backName, exact: true })
    const appBar = page.locator('.workspace-brand')
    const logo = appBar.locator('.wartaq-logo')
    await expect(appBar.getByRole('button', { name: backName, exact: true })).toBeVisible()
    await expect(back).toHaveCount(1)
    await expect(back).toHaveAttribute('title', backName)
    await expect(back.locator('svg')).toHaveCSS(
      'transform',
      ar ? 'matrix(-1, 0, 0, 1, 0, 0)' : 'none',
    )
    const history = details.getByRole('region', { name: ar ? 'سجل الحضور' : 'Attendance history' })
    const addNote = details
      .getByRole('region', { name: ar ? 'معلومات الطالب' : 'Student information' })
      .getByRole('button', { name: ar ? 'إضافة ملاحظة لليوم' : 'Add a note for today' })
    await expect(name).toHaveText('Zulu Family')
    await expect(level).toHaveText(ar ? 'المستوى 1' : 'Level 1')
    await expect(chat).toHaveAttribute('href', 'https://wa.me/963912345678')
    await expect(dial).toHaveAttribute('href', 'tel:0912345678')
    await expect(dial).toHaveAttribute('dir', 'ltr')
    const historyDisclosure = details.locator('.student-details-history details')
    await expect(historyDisclosure).not.toHaveAttribute('open', '')
    await historyDisclosure.locator('summary').click()
    await back.scrollIntoViewIfNeeded()
    const calendar = history.getByRole('table')
    const days = calendar.getByRole('button')
    await expect(days).toHaveCount(3)
    await expect(calendar.getByRole('columnheader')).toHaveCount(7)
    await expect(
      history.getByRole('button', { name: ar ? 'الشهر السابق' : 'Previous month' }),
    ).toHaveAttribute('title', ar ? 'الشهر السابق' : 'Previous month')
    await expect(days.last()).toHaveAccessibleName(ar ? /غائب/ : /Absent/)
    for (const width of [320, 360, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      const backBounds = await back.boundingBox()
      const logoBounds = await logo.boundingBox()
      if (!backBounds || !logoBounds) throw new Error('Top app bar controls are hidden')
      expect(backBounds.width).toBeGreaterThanOrEqual(48)
      expect(backBounds.height).toBeGreaterThanOrEqual(48)
      if (ar) expect(backBounds.x).toBeGreaterThanOrEqual(logoBounds.x + logoBounds.width)
      else expect(backBounds.x + backBounds.width).toBeLessThanOrEqual(logoBounds.x)
      await expect(back).toBeInViewport({ ratio: 1 })
      await expect(edit.locator('svg[aria-hidden="true"]')).toBeVisible()
      await expect(edit).toBeInViewport()
      const titleBounds = await profileTitle.boundingBox()
      if (!titleBounds) throw new Error('Student information heading is hidden')
      for (const control of [edit, refresh]) {
        const bounds = await control.boundingBox()
        if (!bounds) throw new Error('Student information action is hidden')
        expect(bounds.width).toBeGreaterThanOrEqual(44)
        expect(bounds.height).toBeGreaterThanOrEqual(44)
        expect(bounds.y + bounds.height / 2).toBeCloseTo(titleBounds.y + titleBounds.height / 2, 0)
        if (ar) expect(bounds.x + bounds.width).toBeLessThanOrEqual(titleBounds.x)
        else expect(bounds.x).toBeGreaterThanOrEqual(titleBounds.x + titleBounds.width)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
      const [profileBounds, nameBounds, levelBounds, chatBounds, dialBounds] = await Promise.all(
        [profile, name, level, chat, dial].map((element) => element.boundingBox()),
      )
      const addNoteBounds = await addNote.boundingBox()
      const historyBounds = await history.boundingBox()
      if (
        !profileBounds ||
        !nameBounds ||
        !levelBounds ||
        !chatBounds ||
        !dialBounds ||
        !addNoteBounds ||
        !historyBounds
      )
        throw new Error('Student details are hidden')
      expect(chatBounds.width).toBeGreaterThanOrEqual(44)
      expect(chatBounds.height).toBeGreaterThanOrEqual(44)
      expect(dialBounds.height).toBeGreaterThanOrEqual(44)
      for (const bounds of [nameBounds, levelBounds]) {
        expect(bounds.y).toBeLessThan(chatBounds.y + chatBounds.height)
        expect(bounds.y + bounds.height).toBeGreaterThan(chatBounds.y)
      }
      if (ar) expect(chatBounds.x).toBeCloseTo(profileBounds.x, 0)
      else
        expect(chatBounds.x + chatBounds.width).toBeCloseTo(
          profileBounds.x + profileBounds.width,
          0,
        )
      expect(dialBounds.y).toBeGreaterThanOrEqual(chatBounds.y + chatBounds.height)
      for (const item of [location, birthYear, course]) {
        const bounds = await item.boundingBox()
        if (!bounds) throw new Error('A profile detail is hidden')
        expect(bounds.y).toBeLessThan(dialBounds.y + dialBounds.height)
        expect(bounds.y + bounds.height).toBeGreaterThan(dialBounds.y)
      }
      expect(addNoteBounds.height).toBeGreaterThanOrEqual(44)
      expect(addNoteBounds.y).toBeGreaterThan(dialBounds.y + dialBounds.height)
      await expect(addNote).toBeInViewport({ ratio: 1 })
      expect(historyBounds.y).toBeGreaterThan(addNoteBounds.y + addNoteBounds.height)
      expect(await history.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
        historyBounds.width + 1,
      )
      expect((await days.first().boundingBox())?.height).toBeGreaterThanOrEqual(44)
      if (width === 390)
        await page.screenshot({
          path: `.artifacts/verification/student-profile-actions-phone-${ar ? 'ar' : 'en'}.png`,
          scale: 'css',
        })
    }
    await days.first().tap()
    await expect(days.first()).toHaveAttribute('aria-pressed', 'true')
    await history.screenshot({
      path: `.artifacts/verification/student-calendar-${ar ? 'ar' : 'en'}.png`,
    })
    await expect(history.getByRole('region').locator('time')).toHaveAttribute(
      'datetime',
      '2026-11-12',
    )
    // On a fresh navigation Refresh can share the initial notebook read.
    // Exercise it on the open profile and verify the newly returned value.
    await expect(location).toBeVisible()
    profileStudent.location = ar ? 'حلب' : 'دمشق'
    await refresh.click()
    await expect(profile.getByText(profileStudent.location, { exact: true })).toBeVisible()
    await expect(page).toHaveURL((url) => url.searchParams.get('student') === studentIds[0])
    profileStudent.location = 'حمص'
    await back.click()
    await expect(open).toBeFocused()
    await sort.click()
    const columns = page.getByLabel(ar ? 'إضافة عمود' : 'Add column', { exact: true })
    await expect(columns.locator('option:not([disabled])')).toHaveCount(7)
    await columns.selectOption('first')
    await page.keyboard.press('Escape')
    await expect(rows.first().locator('.roster-mobile-open')).toHaveText('Alpha Family')
    await page.reload()
    await expect(rows.first().locator('.roster-mobile-open')).toHaveText('Alpha Family')
    await filter.click()
    const filters = page.getByLabel(ar ? 'إضافة تصفية' : 'Add filter', { exact: true })
    await expect(filters.locator('option:not([disabled])')).toHaveCount(7)
    await filters.selectOption('first')
    await page
      .getByRole('searchbox', { name: ar ? 'تصفية الاسم الأول' : 'Filter First name' })
      .fill('Zlu')
    await page.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true }).click()
    await expect(rows).toHaveCount(1)
    await expect(rows.first().locator('.roster-mobile-open')).toHaveText('Zulu Family')
    if (ar) {
      await filter.click()
      const search = page.getByRole('dialog').getByRole('searchbox')
      const value = '"طالب"'
      const previousUrl = page.url()
      await search.fill(value)
      await expect(page).not.toHaveURL(previousUrl)
      await page.reload()
      await filter.click()
      await expect(search).toHaveValue(value)
      await page.keyboard.press('Escape')
    }
    await sort.click()
    await page
      .getByRole('button', { name: ar ? 'المزيد من خيارات الفرز' : 'More sort options' })
      .click()
    await page
      .getByRole('button', { name: ar ? 'مسح الفرز والتصفية' : 'Clear sort and filters' })
      .click()
    await page.keyboard.press('Escape')
    await expect(rows).toHaveCount(6)
  }
  await page.setViewportSize({ width: 360, height: 800 })
  await clickAccountAction(page, 'فاتح')
  await page.goto(`/?page=app&view=student&tab=roster&course=${courseId}&student=${studentIds[0]}`)
  const appBar = page.locator('.workspace-brand')
  const back = appBar.getByRole('button', { name: 'العودة إلى الطلاب', exact: true })
  const course = appBar.getByLabel('تغيير الدورة')
  await expect(course).toHaveText('5')
  await expect(course).toBeInViewport({ ratio: 1 })
  await expect(back).toBeInViewport({ ratio: 1 })
  await expect(page.locator('.student-details .student-detail-name')).toHaveText('Zulu Family')
  await expect(page).toHaveURL((url) => url.searchParams.get('student') === studentIds[0])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  await page.screenshot({
    path: '.artifacts/verification/student-profile-numbered-course-ar.png',
    scale: 'css',
  })
  await back.click()
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get('tab') === 'roster' &&
      url.searchParams.get('course') === courseId &&
      !url.searchParams.has('student'),
  )
  await expect(rows.first().locator('.roster-mobile-open')).toHaveText('Zulu Family')
  expect(writes).toEqual([])
})

for (const language of ['en', 'ar']) {
  test(`attendance groups teachers and keeps color and controls in flat search in ${language}`, async ({
    page,
  }, testInfo) => {
    const mobile = testInfo.project.name === 'mobile'
    const ar = language === 'ar'
    await page.addInitScript(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    const { writes } = await syntheticTables(
      page,
      'administrator',
      ar ? 'دورة المراجعة' : 'Alpha course',
      false,
      { attendanceTeachers: true, arabicAttendance: ar },
    )
    await page.goto(`/?page=app&tab=attendance&course=${courseId}&date=2026-11-13`)
    const list = page.getByRole('region', { name: ar ? 'قائمة الحضور' : 'Attendance list' })
    const toolbar = page.locator('.table-toolbar')
    const names = ar
      ? ['عمر الحموي', 'عمر الخطيب', 'عمر الحلبي']
      : ['Zulu Family', 'Alpha Family', 'Charlie Family']
    const teacherNames = ar
      ? ['أحمد منصور', 'مها صالح', 'خالد إبراهيم']
      : ['Ahmad Mansour', 'Maha Saleh', 'Khaled Ibrahim']
    const row = (name: string) =>
      list.getByRole('row').filter({ has: page.getByRole('button', { name, exact: true }) })
    const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
    const groups = list.locator('tbody:has(.attendance-teacher-heading)')
    const meta = (name: string) =>
      row(name).getByRole('button', { name: ar ? /^المعلّم:/ : /^Teacher:/ })
    const color = (element: Locator) =>
      element.evaluate((node) =>
        getComputedStyle(node).getPropertyValue('--attendance-teacher-ink').trim(),
      )
    const assertControls = async (name: string) => {
      const present = row(name).getByRole('button', { name: ar ? 'حاضر' : 'present', exact: true })
      const correction = row(name).getByRole('button', {
        name: `${ar ? 'تصحيح العلامة' : 'Correct this mark'}: ${name}`,
      })
      await expect(correction).toHaveCount(0)
      await expect(present).toBeEnabled()
      const bounds = await present.boundingBox()
      expect(bounds?.width).toBeGreaterThanOrEqual(44)
      expect(bounds?.height).toBeGreaterThanOrEqual(44)
      await expect(present).toHaveAttribute('aria-pressed', 'true')
    }

    await page.setViewportSize({ width: mobile ? 390 : 1280, height: 844 })
    await expect(list).toBeVisible()
    await assertControls(names[0])
    if (mobile) {
      for (const width of [320, 390, 430]) {
        await page.setViewportSize({ width, height: 844 })
        const heading = await toolbar.getByRole('heading').boundingBox()
        for (const trigger of await toolbar.locator('.table-control-trigger').all()) {
          const bounds = await trigger.boundingBox()
          if (!bounds || !heading) throw new Error('Attendance heading or table control is hidden')
          expect(bounds.width).toBeGreaterThanOrEqual(44)
          expect(bounds.height).toBeGreaterThanOrEqual(44)
          expect(
            Math.abs(bounds.y + bounds.height / 2 - heading.y - heading.height / 2),
          ).toBeLessThan(2)
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        )
      }
      await page.setViewportSize({ width: 390, height: 844 })
    }

    const colors = []
    for (const [index, name] of names.entries()) {
      const heading = page.locator('.attendance-teacher-heading')
      const group = groups.filter({ has: heading.getByText(teacherNames[index], { exact: true }) })
      await expect(group.locator('.attendance-teacher-heading bdi').first()).toHaveText(
        teacherNames[index],
      )
      await expect(group.getByRole('button', { name, exact: true })).toBeVisible()
      colors.push(await color(group))
    }
    expect(colors.every(Boolean)).toBe(true)
    expect(new Set(colors).size).toBe(names.length)

    const firstTeacher = groups.filter({ has: page.getByText(teacherNames[0], { exact: true }) })
    const namedStudent = row(names[0]).and(firstTeacher.getByRole('row'))
    const nameText = namedStudent.getByText(names[0], { exact: true })
    const yearText = namedStudent.getByText('2000', { exact: true })
    await expect(yearText).toBeVisible()
    const [nameBox, yearBox] = await Promise.all([nameText.boundingBox(), yearText.boundingBox()])
    if (!nameBox || !yearBox)
      throw new Error('Expected the student name and birth year to be visible')
    expect(yearBox.x + yearBox.width).toBeLessThanOrEqual(nameBox.x)
    expect(Math.abs(yearBox.y + yearBox.height / 2 - nameBox.y - nameBox.height / 2)).toBeLessThan(
      3,
    )
    const fontSize = (text: Locator) =>
      text.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))
    expect(await fontSize(yearText)).toBeLessThan(await fontSize(nameText))
    const missingYearName = ar ? 'يوسف النجار' : 'Delta Family'
    const missingYearRow = row(missingYearName).and(firstTeacher.getByRole('row'))
    await expect(missingYearRow.getByRole('cell').first()).toHaveText(missingYearName)
    await expect(
      namedStudent.getByRole('button', { name: ar ? 'حاضر' : 'present', exact: true }),
    ).toHaveCSS('border-radius', '50%')

    if (mobile && ar) {
      await mkdir('.artifacts/verification', { recursive: true })
      await page.screenshot({
        path: '.artifacts/verification/attendance-color-rail-ar.png',
        fullPage: true,
      })
    }

    const toggle = list.getByRole('button', { name: new RegExp(teacherNames[0]) })
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect((await toggle.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    if (mobile) await toggle.tap()
    else await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(row(names[0])).toBeHidden()
    await assertControls(names[1])
    if (mobile && ar) {
      await list.screenshot({
        path: '.artifacts/verification/attendance-collapsed-ar.png',
        scale: 'css',
      })
    }

    await search.fill(ar ? 'عمر' : 'Zulu')
    await expect(groups).toHaveCount(0)
    const resultNames = ar ? names : [names[0]]
    await expect(list.locator('tr[data-student-id]')).toHaveCount(resultNames.length)
    for (const [index, name] of resultNames.entries()) {
      await expect(meta(name)).toHaveText(
        `${teacherNames[index].split(' ')[0]} · ${index === 2 ? '3' : '2'}`,
      )
      expect(await color(meta(name))).toBe(colors[index])
      await assertControls(name)
      const title = row(name).getByRole('button', { name, exact: true })
      const nameBox = await title.boundingBox()
      const metaBox = await meta(name).boundingBox()
      if (!nameBox || !metaBox)
        throw new Error('Attendance search result is missing its name or level')
      expect(
        Math.abs(nameBox.y + nameBox.height / 2 - metaBox.y - metaBox.height / 2),
      ).toBeLessThan(2)
    }
    if (mobile && ar) {
      await page.screenshot({
        path: '.artifacts/verification/attendance-color-rail-search-ar.png',
        fullPage: true,
      })
    }
    await search.clear()
    await expect(groups.first()).toBeVisible()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(row(names[0])).toBeHidden()
    await toggle.press('Enter')
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await assertControls(names[0])
    await toolbar.getByRole('button', { name: ar ? 'خيارات الفرز' : 'Sort options' }).click()
    const sort = page.getByRole('dialog', { name: ar ? 'خيارات الفرز' : 'Sort options' })
    await expect(sort.locator('.sort-pill-label')).toHaveText(ar ? 'المعلم' : 'Teacher')
    await page.keyboard.press('Escape')
    await toolbar.getByRole('button', { name: ar ? 'خيارات التصفية' : 'Filter options' }).click()
    await expect(
      page.getByLabel(ar ? 'إضافة تصفية' : 'Add filter').locator('option:not([disabled])'),
    ).toHaveCount(4)
    await page.keyboard.press('Escape')
    await expect(
      row(names[0]).getByRole('button', { name: ar ? 'حاضر' : 'present' }),
    ).toHaveAttribute('aria-pressed', 'true')
    expect(writes).toEqual([])
  })
}

test('course list controls share the heading row at the opposite edge', async ({
  page,
}, testInfo) => {
  const { writes } = await syntheticTables(page)
  await page.goto('/?page=app&view=courses')
  const table = page.locator('.course-list-table')
  const widths = testInfo.project.name === 'mobile' ? [320, 390, 430] : [1280]
  for (const ar of [false, true]) {
    if (ar) await clickAccountAction(page, 'العربية')
    const title = page.getByRole('heading', { name: ar ? 'الدورات' : 'Courses', exact: true })
    const filter = page.getByRole('button', { name: ar ? 'خيارات التصفية' : 'Filter options' })
    const sort = page.getByRole('button', { name: ar ? 'خيارات الفرز' : 'Sort options' })
    const create = page.getByRole('button', { name: ar ? 'إنشاء دورة' : 'Create course' })
    await expect(title).toBeVisible()
    for (const width of widths) {
      await page.setViewportSize({ width, height: 844 })
      const heading = await title.boundingBox()
      const createButton = await create.boundingBox()
      if (!heading || !createButton) throw new Error('Courses heading or Create course is hidden')
      for (const trigger of [create, filter, sort]) {
        const button = await trigger.boundingBox()
        if (!button) throw new Error('Course table control is hidden')
        expect(button.width).toBeGreaterThanOrEqual(44)
        expect(button.height).toBeGreaterThanOrEqual(44)
        expect(button.y).toBeLessThan(heading.y + heading.height)
        expect(button.y + button.height).toBeGreaterThan(heading.y)
        expect(button.y).toBeCloseTo(createButton.y, 0)
        if (ar) expect(button.x + button.width).toBeLessThanOrEqual(heading.x)
        else expect(button.x).toBeGreaterThanOrEqual(heading.x + heading.width)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    }
    await expect(table.locator('caption')).toHaveCount(0)
    await sort.click()
    await expect(
      page.getByRole('dialog', { name: ar ? 'خيارات الفرز' : 'Sort options' }),
    ).toBeVisible()
    await page.keyboard.press('Escape')
    await filter.click()
    await page.getByLabel(ar ? 'إضافة تصفية' : 'Add filter').selectOption('status')
    await page.getByLabel(ar ? 'تصفية الحالة' : 'Filter Status', { exact: true }).selectOption('2')
    await expect(table.locator('tbody tr')).toHaveText(/Zebra course/)
    await page.reload()
    await expect(table.locator('tbody tr')).toHaveCount(1)
    await expect(filter.locator('.table-control-count')).toHaveText('1')
    await filter.click()
    await page.getByRole('button', { name: ar ? 'مسح التصفية' : 'Clear filters' }).click()
    await expect(table.locator('tbody tr')).toHaveCount(2)
    await page.keyboard.press('Escape')
  }
  expect(writes).toEqual([])
})

test('grade sorting is numeric, keeps drafts, and ignores stale filters', async ({
  page,
}, testInfo) => {
  const { writes } = await syntheticTables(page)
  const stale = encodeURIComponent(
    JSON.stringify({ grades: { sorting: [], filters: [{ id: 'first', value: 'missing' }] } }),
  )
  await page.goto(`/?page=app&view=courses&course=${courseId}&courseView=grades&tables=${stale}`)
  const table = page.locator('table')
  await expect(table.locator('.table-filter')).toHaveCount(0)
  await expect(table.getByRole('button', { name: 'Clear sort and filters' })).toHaveCount(0)
  const names = table.locator('tbody tr td:first-child')
  await expect(names).toHaveCount(5)
  await expect(table.locator('caption')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Back to courses' })).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
  const header = page.locator('.workspace-page-title')
  const headingBox = await header.getByRole('heading').boundingBox()
  const triggerBox = await header.getByRole('button', { name: 'Sort options' }).boundingBox()
  if (!headingBox || !triggerBox) throw new Error('Missing grade heading or sort control')
  expect(
    Math.abs(headingBox.y + headingBox.height / 2 - triggerBox.y - triggerBox.height / 2),
  ).toBeLessThan(2)
  expect(triggerBox.width).toBeGreaterThanOrEqual(44)
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({
    path: `.artifacts/verification/sort-popup-closed-${testInfo.project.name}.png`,
  })
  const sortTrigger = page.getByRole('button', { name: 'Sort options' })
  await sortTrigger.click()
  await page.screenshot({
    path: `.artifacts/verification/sort-popup-open-${testInfo.project.name}.png`,
  })
  await page.keyboard.press('Escape')
  await expect(sortTrigger).toBeFocused()
  await sortTrigger.click()
  await page
    .getByRole('dialog', { name: 'Sort options' })
    .getByRole('button', { name: 'Close' })
    .click()
  await expect(sortTrigger).toBeFocused()
  await sortTrigger.click()
  await page.mouse.click(2, 2)
  await expect(page.getByRole('dialog', { name: 'Sort options' })).toBeHidden()
  await sortFromToolbar(page, { column: 'practical' })
  await expect(names).toHaveText(['Delta', 'Zulu', 'Alpha', 'Charlie', 'Echo'])
  await expect(page.locator('.sort-pill').first()).toBeHidden()
  await header.scrollIntoViewIfNeeded()
  await page.screenshot({
    path: `.artifacts/verification/sort-popup-active-closed-${testInfo.project.name}.png`,
  })
  await sortTrigger.click()
  await expect(page.locator('.sort-pill').first()).toBeVisible()
  await page.screenshot({
    path: `.artifacts/verification/sort-popup-active-open-${testInfo.project.name}.png`,
  })
  await page.keyboard.press('Escape')
  await expect(page.locator('.sort-pill').first()).toBeHidden()
  await sortFromToolbar(page, { column: 'practical', descending: true })
  await expect(names).toHaveText(['Charlie', 'Alpha', 'Zulu', 'Delta', 'Echo'])
  await page.getByLabel('Practical: Zulu Family', { exact: true }).fill('90')
  await expect(names).toHaveText(['Charlie', 'Zulu', 'Alpha', 'Delta', 'Echo'])
  await expect(page.getByLabel('Practical: Zulu Family', { exact: true })).toHaveValue('90')
  await page.reload()
  await expect(names).toHaveText(['Charlie', 'Alpha', 'Zulu', 'Delta', 'Echo'])
  await page.goto('/?page=app&view=courses')
  await page.goBack()
  await expect(page.locator('.dashboard')).toBeVisible()
  await page.goBack()
  await expect(names).toHaveCount(5)
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({
    path: `.artifacts/verification/table-grades-${testInfo.project.name}.png`,
    fullPage: true,
  })
  expect(writes).toEqual([])
})

test('result sorting ranks status then average without writes', async ({ page }) => {
  const { writes, snapshot } = await syntheticTables(page, 'administrator', 'Alpha course', true)
  const grades = `/?page=app&view=courses&course=${courseId}&courseView=grades`
  await page.goto(grades)
  const names = page.locator('table tbody tr td:first-child')
  for (const language of ['en', 'ar']) {
    await expect(page.locator('.profile-trigger')).toBeVisible()
    if (language === 'ar')
      await clickAccountAction(page, '\u0627\u0644\u0639\u0631\u0628\u064a\u0629')
    await page.goto(grades)
    await sortFromToolbar(page, { column: 'result', ar: language === 'ar' })
    // Foxtrot has no saved marks and now fails on the same recorded dates as the class.
    await expect(names).toHaveText(['Echo', 'Delta', 'Foxtrot', 'Charlie', 'Alpha', 'Zulu'])
    await sortFromToolbar(page, { column: 'result', descending: true, ar: language === 'ar' })
    await expect(names).toHaveText(['Zulu', 'Alpha', 'Charlie', 'Delta', 'Foxtrot', 'Echo'])
    const shared = page.url()
    expect(new URL(shared).searchParams.get('tables')).toMatch(/^[A-Za-z0-9_-]+$/)
    await page.goto(grades)
    await page.goto(shared)
    await expect(names).toHaveText(['Zulu', 'Alpha', 'Charlie', 'Delta', 'Foxtrot', 'Echo'])
    await page
      .getByLabel(
        language === 'ar' ? '\u0639\u0645\u0644\u064a: Zulu Family' : 'Practical: Zulu Family',
        {
          exact: true,
        },
      )
      .fill('91')
    await expect(names).toHaveText(['Alpha', 'Charlie', 'Delta', 'Foxtrot', 'Zulu', 'Echo'])
    await page.reload()
  }
  const legacy = encodeURIComponent(
    JSON.stringify({ grades: { sorting: [{ id: 'result', desc: true }], filters: [] } }),
  ).replaceAll('%22', '"')
  await page.goto(`${grades}&tables=${legacy}`)
  await expect(names).toHaveText(['Zulu', 'Alpha', 'Charlie', 'Delta', 'Foxtrot', 'Echo'])
  expect(new URL(page.url()).searchParams.get('tables')).toMatch(/^[A-Za-z0-9_-]+$/)
  for (const entry of snapshot.enrollments) {
    if (entry.studentId !== studentIds[1] && entry.studentId !== studentIds[4]) continue
    entry.gradeDecisions.push({
      requestId: crypto.randomUUID(),
      result: entry.studentId === studentIds[1] ? 'fail' : 'pass',
      note: 'Synthetic override sorting check',
      actor: 'Synthetic administrator',
      at: '2026-11-17T14:00:00.000Z',
    })
  }
  await page.reload()
  await expect(names).toHaveText(['Zulu', 'Echo', 'Charlie', 'Alpha', 'Delta', 'Foxtrot'])
  expect(writes).toEqual([])
})

test('grade title and sort fit long course names and navigation returns to courses', async ({
  page,
}) => {
  await syntheticTables(
    page,
    'administrator',
    'A very long synthetic course name without unnecessary spaces Supercalifragilisticexpialidocious',
  )
  await page.goto(`/?page=app&view=courses&course=${courseId}&courseView=grades`)
  await expect(page.locator('table tbody tr')).toHaveCount(5)
  for (const language of ['en', 'ar']) {
    if (language === 'ar') await clickAccountAction(page, 'العربية')
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 })
      const bar = page.locator('.workspace-page-title')
      const bounds = await bar.evaluate((element) => ({
        scroll: element.scrollWidth,
        width: element.clientWidth,
      }))
      expect(bounds.scroll).toBeLessThanOrEqual(bounds.width + 1)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true)
      await expect(
        bar.getByRole('button', { name: language === 'ar' ? 'خيارات الفرز' : 'Sort options' }),
      ).toBeVisible()
    }
  }
  await clickAccountAction(page, 'English')
  await page.getByRole('button', { name: 'Courses', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Courses', exact: true })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Course sections' })).toHaveCount(0)
})

test('student portal dates sort chronologically and combine course/status filters', async ({
  page,
}) => {
  const { writes } = await syntheticTables(page, 'student')
  await page.goto('/?page=app')
  await expect(
    page
      .locator('dl div')
      .filter({ has: page.locator('dt', { hasText: /^Roster level$/ }) })
      .locator('dd'),
  ).toHaveText('1')
  const table = page.locator('table')
  const totals = page.locator('.student-detail-totals')
  for (const ar of [false, true]) {
    if (ar) await clickAccountAction(page, 'العربية')
    const title = page.getByRole('heading', { name: ar ? 'حضوري' : 'My attendance' })
    const filterName = ar ? 'خيارات التصفية' : 'Filter options'
    const controls = [
      page.getByRole('button', { name: ar ? 'خيارات الفرز' : 'Sort options' }),
      page.getByRole('button', { name: filterName }),
      page.getByRole('button', { name: ar ? 'تحديث' : 'Refresh', exact: true }),
    ]
    await expect(table.locator('tbody tr')).toHaveCount(4)
    await expect(totals.locator('dt')).toHaveText(
      ar
        ? ['حاضر', 'غائب', 'معذور', 'الجلسات المسجلة', 'نسبة الحضور']
        : ['present', 'absent', 'excused', 'Recorded sessions', 'Attendance rate'],
    )
    await expect(totals.locator('dd')).toHaveText(['1', '2', '1', '4', '25.0%'])
    const disclosure = page.getByText(ar ? 'الحضور حسب الدورة' : 'Attendance by course', {
      exact: true,
    })
    await disclosure.click()
    const breakdown = disclosure.locator('..').getByRole('listitem')
    await expect(breakdown).toHaveText([
      /Zebra course\s*0\/1 \(0\.0%\)/,
      /Alpha course\s*1\/2 \(50\.0%\)/,
      ar ? /سجل سابق\s*0\/1 \(0\.0%\)/ : /Previous record\s*0\/1 \(0\.0%\)/,
    ])
    for (const width of [320, 360, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 })
      const heading = await title.boundingBox()
      if (!heading) throw new Error('Student portal heading is hidden')
      for (const control of controls) {
        const button = await control.boundingBox()
        if (!button) throw new Error('Student portal toolbar control is hidden')
        expect(button.y + button.height / 2).toBeCloseTo(heading.y + heading.height / 2, 0)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    }
    await page.getByRole('button', { name: filterName }).click()
    const dialog = page.getByRole('dialog', { name: filterName })
    await dialog.getByLabel(ar ? 'إضافة تصفية' : 'Add filter').selectOption('date')
    await dialog
      .getByLabel(ar ? 'تصفية التاريخ' : 'Filter Date', { exact: true })
      .fill('2099-01-01')
    await dialog.getByRole('button', { name: ar ? 'إغلاق' : 'Close', exact: true }).click()
    const empty = page.getByText(
      ar
        ? 'لا توجد سجلات حضور تطابق عوامل التصفية الحالية.'
        : 'No attendance records match the current filters.',
      { exact: true },
    )
    await expect(empty).toBeVisible()
    await expect(table.locator('tbody tr')).toHaveCount(0)
    await expect(totals.locator('dd')).toHaveText(['1', '2', '1', '4', '25.0%'])
    const clear = page.getByRole('button', {
      name: ar ? 'مسح التصفية' : 'Clear filters',
      exact: true,
    })
    for (const width of [1280, 390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      await expect(clear).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      )
    }
    await clear.click()
    await expect(empty).toHaveCount(0)
    await expect(table.locator('tbody tr')).toHaveCount(4)
    await page.reload()
    await expect(table.locator('tbody tr')).toHaveCount(4)
  }
  await clickAccountAction(page, 'English')
  await page.setViewportSize({ width: 1280, height: 844 })
  await everyColumn(table, 3)
  await sortFromToolbar(page, { column: 'date' })
  await expect(table.locator('tbody tr td:nth-child(2)')).toHaveText([
    '2026-11-12',
    '2026-11-13',
    '2026-11-14',
    '2026-11-15',
  ])
  const filters = page.getByRole('dialog', { name: 'Filter options' })
  await page.getByRole('button', { name: 'Filter options' }).click()
  await filters.getByLabel('Add filter').selectOption({ label: 'Course' })
  await filters.getByLabel('Filter Course', { exact: true }).fill('Alpha')
  await filters.getByLabel('Add filter').selectOption({ label: 'Status' })
  await filters.getByLabel('Filter Status', { exact: true }).selectOption({ label: 'present' })
  await filters.getByRole('button', { name: 'Remove filter Status' }).click()
  await filters.getByLabel('Add filter').selectOption({ label: 'Status' })
  await filters.getByLabel('Filter Status', { exact: true }).selectOption({ label: 'present' })
  await expect(table.locator('tbody tr')).toHaveCount(1)
  await expect(table.locator('tbody')).toContainText('2026-11-12')
  await page.reload()
  await expect(table.locator('tbody tr')).toHaveCount(1)
  await page.getByRole('button', { name: 'Sort options' }).click()
  await page.getByRole('button', { name: 'Reset sort', exact: true }).click()
  await page.getByRole('button', { name: 'Filter options' }).click()
  await expect(filters.getByLabel('Filter Course', { exact: true })).toHaveValue('Alpha')
  await expect(
    filters.getByLabel('Filter Status', { exact: true }).locator('option:checked'),
  ).toHaveText('present')
  await expect(table.locator('tbody tr')).toHaveCount(1)
  await filters.getByRole('button', { name: 'Clear filters' }).click()
  await expect(table.locator('tbody tr')).toHaveCount(4)
  expect(writes).toEqual([])
})

test('multi-sort priority, URL state, and reset', async ({ page }, testInfo) => {
  const { writes } = await syntheticTables(page)
  await page.goto(`/?page=app&view=courses&course=${courseId}&courseView=grades`)
  const table = page.locator('table')
  const names = table.locator('tbody tr td:first-child')
  const last = table.getByRole('button', { name: 'Sort by Last name', exact: true })
  const first = table.getByRole('button', { name: 'Sort by First name', exact: true })
  const desktop = testInfo.project.name === 'chromium'
  const startMultiSort = async () => {
    if (desktop) {
      await last.click()
      await expect(last).toHaveCSS('outline-style', 'none')
      await page.keyboard.press('Tab')
      await page.keyboard.press('Shift+Tab')
      await expect(last).not.toHaveCSS('outline-style', 'none')
      await first.click({ modifiers: ['Shift'] })
    } else {
      await sortFromToolbar(page, { column: 'last' })
      await sortFromToolbar(page, { column: 'first' })
    }
  }
  await startMultiSort()
  await expect(page.locator('.sort-pill').first()).toBeHidden()
  await page.getByRole('button', { name: 'Sort options' }).click()
  await expect(
    page.getByRole('button', { name: 'Reorder First name' }),
  ).toHaveAccessibleDescription(/Press Space/)
  await page.getByRole('button', { name: 'More sort options' }).click()
  await page.getByRole('button', { name: 'Sort help' }).click()
  await expect(page.getByText('Keyboard: Space to grab and drop', { exact: false })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByText('Keyboard: Space to grab and drop', { exact: false })).toBeHidden()
  await expect(names).toHaveText(['Echo', 'Alpha', 'Charlie', 'Delta', 'Zulu'])
  if (desktop) {
    await expect(last.locator('.table-sort-priority')).toHaveText('1')
    await expect(first.locator('.table-sort-priority')).toHaveText('2')
    await expect(first.locator('..')).not.toHaveAttribute('aria-sort')
  }
  await page.reload()
  await expect(names).toHaveText(['Echo', 'Alpha', 'Charlie', 'Delta', 'Zulu'])
  await page.getByRole('button', { name: 'Sort options' }).click()
  await page
    .locator('.sort-toolbar')
    .evaluate((element) => element.scrollIntoView({ block: 'center' }))
  const source = await page.getByRole('button', { name: 'Reorder First name' }).boundingBox()
  const target = await page.locator('.sort-pill').first().boundingBox()
  if (!source || !target) throw new Error('Missing sort pills')
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
  await page.mouse.down()
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 })
  await expect(page.locator('.sort-pill').first()).toContainText('First name')
  await page.screenshot({
    path: `.artifacts/verification/sort-pills-drag-${testInfo.project.name}.png`,
  })
  const feedback = await page.locator('[data-dnd-dragging]').boundingBox()
  if (!feedback) throw new Error('Missing drag preview')
  expect(Math.abs(feedback.y - target.y)).toBeLessThan(4)
  expect(Math.abs(feedback.x - (target.x + target.width / 2 - source.width / 2))).toBeLessThan(4)
  await page.mouse.up()
  await expect(page.locator('.sort-pill').first()).toContainText('First name')
  await expect(names).toHaveText(['Alpha', 'Charlie', 'Delta', 'Echo', 'Zulu'])
  await page.reload()
  await page.getByRole('button', { name: 'Sort options' }).click()
  await expect(page.locator('.sort-pill').first()).toContainText('First name')
  await page.getByRole('button', { name: 'Reset sort' }).click()
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await startMultiSort()
  await page.getByRole('button', { name: 'Sort options' }).click()
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({
    path: `.artifacts/verification/multi-sort-${testInfo.project.name}.png`,
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Sort direction 2: Ascending' }).click()
  await expect(names).toHaveText(['Echo', 'Zulu', 'Delta', 'Charlie', 'Alpha'])
  const grip = page.getByRole('button', { name: 'Reorder First name' })
  await grip.focus()
  await page.keyboard.press('Space')
  await expect(grip.locator('..')).toHaveClass(/is-dragging/)
  await page.keyboard.press('ArrowUp')
  await expect(page.locator('.sort-pill').first()).toContainText('First name')
  await page.keyboard.press('Space')
  await expect(page.locator('.sort-pill').first()).toContainText('First name')
  await expect(names).toHaveText(['Zulu', 'Echo', 'Delta', 'Charlie', 'Alpha'])
  await page.getByRole('button', { name: 'Remove sort 2' }).click()
  await page.getByLabel('Add column').selectOption('last')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  if (desktop) await first.click()
  await page.getByRole('button', { name: 'Sort options' }).click()
  if (!desktop) await page.getByRole('button', { name: 'Reset sort', exact: true }).click()
  await expect(page.locator('.sort-pill')).toHaveCount(0)
  await page.getByRole('button', { name: 'Reset sort', exact: true }).click()
  await expect(table.locator('.table-filter')).toHaveCount(0)
  await expect(names).toHaveText(['Zulu', 'Alpha', 'Charlie', 'Delta', 'Echo'])
  await page.reload()
  await expect(names).toHaveText(['Zulu', 'Alpha', 'Charlie', 'Delta', 'Echo'])
  const state = {
    grades: {
      filters: [{ id: 'first', value: 'missing' }],
      sorting: [
        { id: 'first', desc: false },
        { id: 'first', desc: true },
        { id: 'enrolled', desc: false },
        { id: 'unknown', desc: false },
      ],
    },
  }
  const url = new URL(page.url())
  url.searchParams.set('tables', JSON.stringify(state))
  await page.goto(url.toString())
  await expect(names).toHaveText(['Alpha', 'Charlie', 'Delta', 'Echo', 'Zulu'])
  await page.getByRole('button', { name: 'Sort options' }).click()
  await expect(page.locator('.sort-pill')).toHaveCount(1)
  await expect(page.locator('.sort-pill').first()).toContainText('First name')
  await page.getByLabel('Add column').selectOption('last')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await clickAccountAction(page, '\u0627\u0644\u0639\u0631\u0628\u064a\u0629')
  await page.getByRole('button', { name: 'خيارات الفرز' }).click()
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )
    await page.screenshot({
      path: `.artifacts/verification/sort-popup-open-ar-${testInfo.project.name}-${width}.png`,
      fullPage: true,
    })
    await page.keyboard.press('Escape')
    await page.screenshot({
      path: `.artifacts/verification/sort-popup-closed-ar-${testInfo.project.name}-${width}.png`,
      fullPage: true,
    })
    await page.getByRole('button', { name: 'خيارات الفرز' }).click()
  }
  const rtlGrip = page.getByRole('button', { name: 'ترتيب اسم العائلة' })
  await expect(rtlGrip).toHaveAccessibleDescription(/اضغط مسافة/)
  await rtlGrip.focus()
  await page.keyboard.press('Space')
  await expect(rtlGrip.locator('..')).toHaveClass(/is-dragging/)
  await page.keyboard.press('ArrowUp')
  await expect(page.locator('.sort-pill').first()).not.toContainText('الاسم الأول')
  await page.keyboard.press('Escape')
  await expect(rtlGrip).toBeFocused()
  await expect(page.locator('.sort-pill').first()).toContainText('الاسم الأول')
  await page.keyboard.press('Space')
  await expect(rtlGrip.locator('..')).toHaveClass(/is-dragging/)
  await page.keyboard.press('ArrowUp')
  await expect(page.locator('.sort-pill').first()).not.toContainText('الاسم الأول')
  await page.keyboard.press('Space')
  await expect(rtlGrip).toBeFocused()
  await page.reload()
  await page.getByRole('button', { name: 'خيارات الفرز' }).click()
  await expect(page.locator('.sort-pill').first()).not.toContainText('الاسم الأول')
  await page
    .locator('.sort-toolbar')
    .evaluate((element) => element.scrollIntoView({ block: 'center' }))
  const firstGrip = page.locator('.sort-pill').first().locator('.sort-grip')
  const touchSource = await firstGrip.boundingBox()
  const touchTarget = await page.locator('.sort-pill').last().boundingBox()
  if (!touchSource || !touchTarget) throw new Error('Missing touch targets')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { x: touchSource.x + touchSource.width / 2, y: touchSource.y + touchSource.height / 2 },
    ],
  })
  await expect(firstGrip.locator('..')).toHaveClass(/is-dragging/)
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [
      { x: touchTarget.x + touchTarget.width / 2, y: touchTarget.y + touchTarget.height / 2 },
    ],
  })
  await expect(page.locator('.sort-pill').first()).toContainText('الاسم الأول')
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(page.locator('.sort-pill').first()).toContainText('الاسم الأول')
  await page.reload()
  await page.getByRole('button', { name: 'خيارات الفرز' }).click()
  await expect(page.locator('.sort-pill').first()).toContainText('الاسم الأول')
  await cdp.detach()
  expect(writes).toEqual([])
})
