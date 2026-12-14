import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { clickAccountAction } from './profileActions'
import type { Status } from '../shared/ledger'

test.use({ trace: 'off' })

const id = (kind: number, number: number) =>
  `${kind}0000000-0000-4000-8000-${String(number).padStart(12, '0')}`
const mainCourse = id(3, 1)
const oneDayCourse = id(3, 2)
const dates = Array.from({ length: 15 }, (_, index) =>
  new Date(Date.UTC(2026, 0, 6 + Math.floor(index / 2) * 7 + (index % 2) * 2))
    .toISOString()
    .slice(0, 10),
)

async function openSummary(page: Page, course = mainCourse) {
  const accountId = id(1, 1)
  const teacher = {
    role: 'teacher',
    id: accountId,
    name: 'Synthetic Teacher',
    canRead: true,
    canWrite: false,
    expiresAt: null,
  }
  const students = [
    'Consistent Student',
    'Excused Regular',
    'Returning Student',
    'Never Present',
    'Recently Missing',
    'Former Student',
  ].map((name, index) => ({
    kind: 'student',
    studentId: id(2, index + 1),
    name,
    group: 'A',
    active: index < 5,
  }))
  const courses = [
    { id: mainCourse, name: 'Tuesday and Thursday', open: true },
    { id: oneDayCourse, name: 'Monday only', open: true },
  ]
  const enrollments = [
    ...students.map(({ studentId, active }, index) => ({
      id: id(4, index + 1),
      courseId: mainCourse,
      studentId,
      active,
    })),
    { id: id(4, 7), courseId: oneDayCourse, studentId: students[0].studentId, active: true },
  ].map((entry) => ({
    ...entry,
    level: '',
    practical: null,
    theory: null,
    handbookReceived: false,
  }))
  const now = new Date().toISOString()
  let eventNumber = 0
  function mark(enrollment: number, date: string, status: Status) {
    return {
      id: id(5, ++eventNumber),
      actor: teacher.name,
      clientTime: now,
      receivedAt: '',
      payload: {
        kind: 'attendance',
        studentId: enrollments[enrollment - 1].studentId,
        enrollmentId: id(4, enrollment),
        date,
        status,
      },
    }
  }
  const events = [
    ...dates.slice(0, 9).map((date) => mark(1, date, 'excused')),
    ...dates.slice(9).map((date) => mark(1, date, 'present')),
    ...dates.slice(9).map((date, index) => mark(2, date, index < 2 ? 'present' : 'excused')),
    ...[9, 11, 14].map((index) => mark(3, dates[index], 'present')),
    ...(['present', 'present', 'absent', 'excused', 'absent', 'excused'] as const).map(
      (status, index) => mark(5, dates[index + 9], status),
    ),
    mark(6, dates[0], 'excused'),
    mark(7, '2026-02-02', 'excused'),
  ]
  await page.route('**/api/auth/**', (route) =>
    route.fulfill({
      json: {
        user: {
          id: accountId,
          name: teacher.name,
          email: 'summary-teacher@example.test',
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
        session: {
          id: 'session',
          userId: accountId,
          token: 'synthetic',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          createdAt: now,
          updatedAt: now,
        },
      },
    }),
  )
  await page.route('**/api/**', (route) => {
    expect(route.request().method()).toBe('GET')
    const { pathname } = new URL(route.request().url())
    if (pathname.startsWith('/api/auth/')) return route.fallback()
    if (pathname === '/api/me') return route.fulfill({ json: { account: teacher } })
    return route.fulfill({ json: { teacher, students, courses, enrollments, events } })
  })
  await page.goto(`/?page=app&view=notebook&tab=summary&course=${course}`)
}

test('recorded dates and exact-day buckets stay independent of the student filters', async ({
  page,
}, testInfo) => {
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 800 })
  await openSummary(page)
  const trend = page.getByRole('region', { name: 'Attendance by date', exact: true })
  const sessions = trend
    .getByRole('region', { name: 'Session date', exact: true })
    .getByRole('listitem')
  await expect(sessions).toHaveCount(15)
  await expect(sessions.first()).toContainText(`${dates[0]} · Students present: 0`)
  await trend.getByRole('button', { name: 'Breakdown', exact: true }).press('Enter')
  await expect(sessions.nth(9)).toContainText('First time: 4')
  await expect(sessions.nth(10)).toContainText('Second in a row: 3')
  await expect(sessions.nth(11)).toContainText('Returning: 1')
  await expect(sessions.nth(11)).toContainText('Three or more in a row: 1')

  const weekdays = page.getByRole('region', { name: 'Attendance by weekday', exact: true })
  await expect(weekdays.getByRole('heading', { level: 3 })).toHaveText(['Tuesday', 'Thursday'])
  await expect(weekdays.getByRole('listitem').first().locator('dd')).toHaveText(['0.8', '8'])
  await expect(weekdays.getByRole('listitem').last().locator('dd')).toHaveText(['1', '7'])

  const followUp = page.getByRole('region', { name: 'Regulars to follow up' })
  await expect(followUp.getByRole('button')).toHaveText(['Recently Missing'])
  await expect(followUp.locator('time')).toHaveCount(2)
  await expect(followUp.locator('time').first()).toHaveAttribute('datetime', dates[11])
  await expect(followUp.locator('time').last()).toHaveAttribute('datetime', dates[13])

  const distribution = page.getByRole('region', { name: 'Attendance by days present', exact: true })
  const zero = distribution.getByRole('button', { name: 'Days present: 0 · Students: 2' })
  await zero.click()
  await expect(zero).toHaveAttribute('aria-pressed', 'true')
  const table = page.getByRole('region', { name: 'Attendance overview', exact: true })
  await expect(table.getByRole('rowheader')).toHaveText(['Never Present', 'Former Student'])
  await expect(sessions).toHaveCount(15)
  await page.reload()
  await expect(zero).toHaveAttribute('aria-pressed', 'true')
  const two = distribution.getByRole('button', { name: 'Days present: 2 · Students: 2' })
  await two.click()
  await expect(table.getByRole('rowheader')).toHaveText(['Excused Regular', 'Recently Missing'])
  await table.getByRole('button', { name: 'Clear days present filter' }).click()
  await expect(table.getByRole('rowheader')).toHaveCount(6)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await page.evaluate(() => innerWidth),
  )

  await clickAccountAction(page, 'العربية')
  const arabicWeekdays = page.getByRole('region', { name: 'الحضور حسب أيام الأسبوع', exact: true })
  await expect(arabicWeekdays.getByRole('heading', { level: 3 })).toHaveText(['الثلاثاء', 'الخميس'])
  await expect(arabicWeekdays.getByRole('listitem').first().locator('dd')).toHaveText(['٠٫٨', '٨'])
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await page.evaluate(() => innerWidth),
  )

  await page.goto(`/?page=app&view=notebook&tab=summary&course=${oneDayCourse}`)
  await expect(arabicWeekdays.getByRole('heading', { level: 3 })).toHaveText(['الاثنين'])
  await expect(arabicWeekdays.getByRole('listitem').first().locator('dd')).toHaveText(['٠', '١'])
})

test('exports totals, breakdown, and the complete distribution as PNGs', async ({ page }) => {
  await openSummary(page)

  async function download(label: string, filename: string) {
    const link = page.getByRole('link', { name: label })
    const box = await link.boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(44)
    expect(box?.height).toBeGreaterThanOrEqual(44)
    const pending = page.waitForEvent('download')
    await link.click()
    const file = await pending
    expect(file.suggestedFilename()).toBe(filename)
    const path = await file.path()
    if (!path) throw new Error('Expected PNG download')
    const bytes = await readFile(path)
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    return bytes
  }

  const totals = await download('Download attendance totals as PNG', 'attendance-totals.png')
  await page.getByRole('button', { name: 'Breakdown', exact: true }).click()
  const breakdown = await download(
    'Download attendance breakdown as PNG',
    'attendance-breakdown.png',
  )
  expect(totals.readUInt32BE(16)).toBeGreaterThan(1400)
  expect(breakdown.readUInt32BE(16)).toBe(totals.readUInt32BE(16))
  expect(breakdown.equals(totals)).toBe(false)

  const full = await download(
    'Download attendance distribution as PNG',
    'attendance-distribution.png',
  )
  await page.getByRole('button', { name: 'Days present: 0 · Students: 2' }).click()
  const filtered = await download(
    'Download attendance distribution as PNG',
    'attendance-distribution.png',
  )
  expect(filtered.equals(full)).toBe(true)
})
