import { expect, test, type Page } from '@playwright/test'
import {
  attendanceEnrollmentPath,
  attendanceEnrollmentSchema,
  type AttendanceEnrollment,
} from '../shared/attendanceEnrollment'
import { makeEvent } from '../shared/ledger'
import { neonSnapshotSchema } from '../shared/neon'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

const userId = '10000000-0000-4000-8000-000000000001'
const date = '2026-10-10'
const attendanceUrl = `/?page=app&tab=attendance&course=${courseId}&date=${date}`

async function setup(
  page: Page,
  names: string[],
  role = 'administrator' as 'administrator' | 'teacher',
  open = true,
  failure: 'receipt' | 'readback' = 'receipt',
) {
  await mockSyntheticNotebook(page, { names, userId, role })
  const [outside, enrolled, unenrolled] = names.map((name, index) => ({
    kind: 'student' as const,
    studentId: crypto.randomUUID(),
    name,
    group: '',
    active: index === 1,
  }))
  const course = { id: courseId, name: 'Synthetic course', open }
  const member = (studentId: string, active: boolean) => ({
    id: crypto.randomUUID(),
    courseId,
    studentId,
    active,
    level: '',
    practical: 76,
    theory: 88,
    notes: 'Synthetic grade note',
  })
  const snapshot = neonSnapshotSchema.parse({
    teacher: {
      id: userId,
      role,
      name: 'Synthetic User',
      canRead: true,
      canWrite: true,
      expiresAt: null,
    },
    students: [outside, enrolled, unenrolled],
    courses: [course],
    enrollments: [member(outside.studentId, false), member(enrolled.studentId, true)],
    events: [],
  })
  const originalMembership = snapshot.enrollments[0]
  const requests: AttendanceEnrollment[] = []
  await page.route('**/api/notebook**', (route) => route.fulfill({ json: snapshot }))
  await page.route(`**${attendanceEnrollmentPath}`, async (route) => {
    const body = attendanceEnrollmentSchema.parse(route.request().postDataJSON())
    requests.push(body)
    expect(route.request().headers()['x-user-id']).toBe(userId)
    expect(route.request().headers()['x-edit-id']).toBe(body.attendance.id)
    expect(route.request().headers()['x-edit-time']).toBe(body.attendance.clientTime)
    expect(body.studentId).toBe(outside.studentId)
    expect(body.courseId).toBe(courseId)
    expect(body.attendance.date).toBe(date)
    if (requests.length === 1) {
      originalMembership.active = true
      snapshot.events.push({
        ...makeEvent(snapshot.teacher.name, {
          kind: 'attendance',
          studentId: outside.studentId,
          enrollmentId: originalMembership.id,
          date,
          status: 'present',
        }),
        id: body.attendance.id,
        clientTime: body.attendance.clientTime,
      })
      if (failure === 'receipt') await route.abort()
      else await route.fulfill({ json: { saved: true } })
    } else {
      expect(body).toEqual(requests[0])
      await route.fulfill({ json: { saved: true } })
    }
  })
  return { requests, snapshot, originalMembership }
}

test('an administrator can restore an enrollment and mark the reviewed date once', async ({
  page,
}, testInfo) => {
  const ar = testInfo.project.name === 'mobile'
  if (ar) {
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    await page.setViewportSize({ width: 320, height: 800 })
  }
  const [outside, enrolled, unenrolled] = ar
    ? ['سليم الأيوبي', 'سليم المسجل', 'سليم غير المسجل']
    : ['Sami Outside', 'Sami Enrolled', 'Sami Unenrolled']
  const { requests, snapshot, originalMembership } = await setup(page, [
    outside,
    enrolled,
    unenrolled,
  ])
  await page.goto(attendanceUrl)
  const search = page.getByRole('searchbox', { name: ar ? 'ابحث عن طالب' : 'Find a student' })
  const region = page.getByRole('region', { name: ar ? 'غير المسجلين' : 'Not enrolled' })
  const action = region.getByRole('button', {
    name: `${ar ? 'تسجيل الطالب وإثبات حضوره' : 'Enroll and mark Present'}: ${outside}`,
  })
  await expect(region).toHaveCount(0)
  await search.fill(ar ? 'سليم' : 'Sami')
  await expect(action).toBeVisible()
  await expect(region.getByText(unenrolled, { exact: true })).toBeVisible()
  await expect(region.getByText(enrolled, { exact: true })).toHaveCount(0)
  const box = await action.boundingBox()
  expect(box?.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    ar ? 320 : 1280,
  )

  const guard = page.getByRole('alertdialog')
  await action.click()
  await expect(guard.locator('time')).toHaveAttribute('datetime', date)
  await guard.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel' }).click()
  await expect(guard).not.toBeVisible()
  expect(requests).toHaveLength(0)

  await action.click()
  await guard
    .getByRole('button', { name: ar ? 'المتابعة لهذا التاريخ' : 'Continue for this date' })
    .click()
  await expect(
    page.getByText(
      ar
        ? 'تعذّر تأكيد التسجيل والحضور. حاول مرة أخرى.'
        : 'Could not confirm enrollment and attendance. Try again.',
    ),
  ).toBeVisible()
  await action.click()
  const marks = page.getByRole('group', {
    name: `${ar ? 'الحضور للطالب' : 'Attendance for'} ${outside}`,
  })
  await expect(marks.getByRole('button', { name: ar ? 'حاضر' : 'present' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(requests).toHaveLength(2)
  expect(snapshot.events).toHaveLength(1)
  expect(originalMembership).toMatchObject({
    active: true,
    practical: 76,
    theory: 88,
    notes: 'Synthetic grade note',
  })
  await expect(action).toHaveCount(0)
  await page.reload()
  await expect(marks).toBeVisible()
})

test('retry after a confirmed enrollment only refreshes the notebook', async ({ page }) => {
  const { requests, snapshot } = await setup(
    page,
    ['Sami Outside', 'Sami Enrolled', 'Sami Unenrolled'],
    'administrator',
    true,
    'readback',
  )
  const before = structuredClone(snapshot)
  let readback: 'failed' | 'behind' | 'current' = 'failed'
  await page.route('**/api/notebook**', (route) => {
    if (requests.length === 0 || readback === 'current') return route.fallback()
    if (readback === 'failed') return route.fulfill({ status: 503 })
    return route.fulfill({ json: before })
  })
  await page.goto(attendanceUrl)
  await page.getByRole('searchbox', { name: 'Find a student' }).fill('Sami')
  const action = page.getByRole('button', { name: 'Enroll and mark Present: Sami Outside' })
  await expect
    .poll(() => page.evaluate(() => !!localStorage.getItem('halaqa-offline-access')))
    .toBe(true)
  await action.click()
  const failed = page.waitForResponse(
    (response) => response.url().includes('/api/notebook') && response.status() === 503,
  )
  await page.getByRole('button', { name: 'Continue for this date' }).click()
  await failed
  await expect(action).toHaveCount(0)
  expect(requests).toHaveLength(1)

  // The first successful reconnect still returns the snapshot from before the receipt.
  readback = 'behind'
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(action).toBeVisible()
  readback = 'current'
  await action.click()
  await expect(
    page
      .getByRole('group', { name: 'Attendance for Sami Outside' })
      .getByRole('button', { name: 'present', exact: true }),
  ).toHaveAttribute('aria-pressed', 'true')
  expect(requests).toHaveLength(1)
  expect(snapshot.events).toHaveLength(1)
})

test('teachers cannot enroll from attendance search', async ({ page }) => {
  const names = ['Sami Outside', 'Sami Enrolled', 'Sami Unenrolled']
  const teacher = await setup(page, names, 'teacher')
  await page.goto(attendanceUrl)
  await page.getByRole('searchbox', { name: 'Find a student' }).fill('Sami')
  await expect(page.getByRole('button', { name: /Enroll and mark Present/ })).toHaveCount(0)
  expect(teacher.requests).toHaveLength(0)
})

test('losing the connection hides the enrollment action', async ({ page, context }) => {
  const { requests } = await setup(page, ['Sami Outside', 'Sami Enrolled', 'Sami Unenrolled'])
  await page.goto(attendanceUrl)
  await page.getByRole('searchbox', { name: 'Find a student' }).fill('Sami')
  const action = page.getByRole('button', { name: 'Enroll and mark Present: Sami Outside' })
  await expect(action).toBeVisible()
  await context.setOffline(true)
  await expect(action).toHaveCount(0)
  expect(requests).toHaveLength(0)
})

test('a closed course offers no enrollment action', async ({ page }) => {
  const { requests } = await setup(
    page,
    ['Sami Outside', 'Sami Enrolled', 'Sami Unenrolled'],
    'administrator',
    false,
  )
  await page.goto(`${attendanceUrl}&q=Sami`)
  await expect(page.getByText('Choose an open course to take attendance.')).toBeVisible()
  await expect(page.getByRole('button', { name: /Enroll and mark Present/ })).toHaveCount(0)
  expect(requests).toHaveLength(0)
})
