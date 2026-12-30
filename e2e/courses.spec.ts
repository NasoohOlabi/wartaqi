import { clickRecordAction, expectIconOnlyAction, recordActions } from './recordActions'
import { clickAccountAction } from './profileActions'
import { expectMobileBack } from './headerLayout'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import type { input } from 'zod'
import {
  applyGradeChanges,
  gradeChangesConflict,
  gradeOperationSchema,
  gradeRecoverySchema,
} from '../shared/gradeSync'
import type { LedgerEvent } from '../shared/ledger'
import { acceptSyntheticSync } from './syntheticSync'
import {
  enrollmentSchema,
  enrollmentAssignmentSchema,
  courseSchema,
  neonAdminBoardSchema,
  neonAdminStudentEnrollmentsSchema,
  neonStudentSchema,
  type Enrollment,
  type EnrollmentAssignment,
} from '../shared/neon'

test.use({ trace: 'off' })
const teacherId = '10000000-0000-4000-8000-000000000001'
const otherAdminId = '10000000-0000-4000-8000-000000000003'
const studentId = '20000000-0000-4000-8000-000000000001'
const secondStudentId = '20000000-0000-4000-8000-000000000002'
const courseA = '30000000-0000-4000-8000-000000000001'
const courseB = '30000000-0000-4000-8000-000000000002'
const enrollA = '40000000-0000-4000-8000-000000000001'
const enrollB = '40000000-0000-4000-8000-000000000002'

function courseStudentHeader(page: Page, name: string) {
  return page
    .getByRole('button')
    .and(page.locator('.course-swipe-header'))
    .filter({ hasText: name })
}

async function openCourseStudent(page: Page, name = 'Synthetic Student') {
  if ((page.viewportSize()?.width ?? Infinity) > 700) return
  const header = courseStudentHeader(page, name)
  await expect(header).toBeVisible()
  if ((await header.getAttribute('aria-expanded')) === 'false') await header.click()
  await expect(header).toHaveAttribute('aria-expanded', 'true')
}

function courseStudentLevel(page: Page, name = 'Synthetic Student', ar = false) {
  const editor = page.getByRole('button', {
    name: `${ar ? 'تعديل مستوى الدورة' : 'Edit course level'}: ${name}`,
  })
  return (page.viewportSize()?.width ?? Infinity) <= 700
    ? editor.locator('..').locator(':scope > bdi')
    : editor
}

async function selectCourse(page: Page, name: string) {
  await page.locator('.workspace-course-switcher summary').click()
  await page.locator('.workspace-course-menu').getByRole('button', { name, exact: true }).click()
}

async function expectCompactLevel(list: Locator) {
  if (((await list.page().viewportSize())?.width ?? 0) <= 1024) {
    await expect(list.locator('td[data-label]').first()).toBeVisible()
    return
  }
  const geometry = await list.locator('table').evaluate((table) => {
    const headers = [...table.querySelectorAll('thead th')]
    const levelIndex = table.classList.contains('roster-students-table') ? 4 : 1
    const level = table.querySelector(`tbody tr td:nth-child(${levelIndex + 1})`)
    if (!headers[levelIndex] || !level) throw new Error('Student and level columns must be present')
    const textCenter = (element: Element) => {
      const range = document.createRange()
      range.selectNodeContents(element.querySelector('.table-sort-label') ?? element)
      const bounds = range.getBoundingClientRect()
      return (bounds.left + bounds.right) / 2
    }
    return {
      widths: headers.map((header) => header.getBoundingClientRect().width),
      levelIndex,
      levelAlignment: Math.abs(textCenter(headers[levelIndex]) - textCenter(level)),
    }
  })
  expect(geometry.widths[geometry.levelIndex]).toBeLessThanOrEqual(112)
  expect(geometry.widths[0]).toBeGreaterThan(geometry.widths[geometry.levelIndex] * 1.5)
  expect(geometry.levelAlignment).toBeLessThanOrEqual(2)
}

async function makeCurrent(page: Page, name: string) {
  await page.getByLabel('Change course').click()
  await page.locator('.workspace-course-menu').getByRole('button', { name, exact: true }).click()
  await page.getByLabel('Change course').click()
  const makeDefault = page.getByRole('button', { name: 'Make default' })
  if (await makeDefault.isVisible()) await makeDefault.click()
  else await page.getByLabel('Change course').click()
}

async function setupCourses(page: Page) {
  const teacher = {
    role: 'administrator',
    id: teacherId,
    name: 'Admin',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const students: input<typeof neonStudentSchema>[] = [
    {
      kind: 'student',
      studentId,
      name: 'Synthetic Student',
      firstName: 'Synthetic',
      lastName: 'Student',
      whatsapp: '012 345',
      group: 'Roster level',
      active: true,
    },
    { kind: 'student', studentId: secondStudentId, name: 'New Student', group: 'A', active: true },
  ]
  const courses = [
    { id: courseA, name: 'Course A', open: true },
    { id: courseB, name: 'Course B', open: true },
  ]
  const enrollments: Enrollment[] = [
    {
      id: enrollA,
      teacherId: null as string | null,
      teacherName: null as string | null,
      courseId: courseA,
      studentId,
      level: '',
      practical: null,
      theory: null,
      active: true,
      handbookReceived: false,
      notes: '',
      gradeDecisions: [],
    },
    {
      id: enrollB,
      teacherId: null as string | null,
      teacherName: null as string | null,
      courseId: courseB,
      studentId,
      level: 'Advanced',
      practical: null,
      theory: null,
      active: true,
      handbookReceived: false,
      notes: '',
      gradeDecisions: [],
    },
  ]
  const board: input<typeof neonAdminBoardSchema> = {
    accounts: [
      {
        authUserId: otherAdminId,
        verifiedPhone: '+12025550173',
        name: 'Other Admin',
        profileName: 'Other Admin',
        role: 'administrator',
        active: true,
        expiresAt: null,
        teacherId,
        studentId: null,
      },
      {
        authUserId: teacherId,
        verifiedPhone: '+12025550174',
        name: 'Administrator',
        profileName: 'Updated Admin',
        role: 'administrator',
        active: true,
        expiresAt: null,
        teacherId,
        studentId: null,
      },
    ],
    teachers: [{ teacherId, name: 'Admin', active: true }],
    students: students.map((student) => ({
      ...student,
      firstName: student.name.split(' ')[0],
      lastName: student.name.split(' ')[1],
      teacherId,
    })),
  }
  const events: LedgerEvent[] = []
  const attemptedCourseIds: string[] = []
  const assignments: Exclude<EnrollmentAssignment, { kind: 'level' }>[] = []
  let assignmentGate: Promise<void> | undefined
  let holdNotebook: (() => Promise<void>) | undefined
  let failAssignment = false
  let dropCourseResponse = true
  let dropStudentResponse = false
  const attemptedStudentEnrollments: unknown[] = []
  let identity: string | null = teacherId
  let administratorId = teacherId
  await page.route('**/api/auth/**', async (route) => {
    if (new URL(route.request().url()).pathname.endsWith('/sign-out')) {
      identity = null
      return route.fulfill({ json: { success: true } })
    }
    if (!identity) return route.fulfill({ json: null })
    const now = new Date().toISOString()
    await route.fulfill({
      json: {
        user: {
          id: identity,
          name: 'Updated Admin',
          email: 'admin@example.test',
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
        },
        session: {
          id: 'session',
          userId: identity,
          token: 'synthetic',
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
          createdAt: now,
          updatedAt: now,
        },
      },
    })
  })
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path.startsWith('/api/auth/')) return route.fallback()
    if (path === '/api/me')
      return route.fulfill({ json: { account: { ...teacher, id: administratorId } } })
    if (path === '/api/admin/courses/settings') {
      const body = route.request().postDataJSON()
      const index = courses.findIndex((item) => item.id === body.id)
      if (index >= 0) courses[index] = { ...courses[index], ...body }
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/admin/courses/status') {
      const body = route.request().postDataJSON()
      const course = courses.find((item) => item.id === body.id)
      if (course) course.open = body.open
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/admin/courses') {
      const course = courseSchema.parse(route.request().postDataJSON())
      attemptedCourseIds.push(course.id)
      const index = courses.findIndex((entry) => entry.id === course.id)
      if (index >= 0) courses[index] = { ...courses[index], name: course.name }
      else courses.push(course)
      if (dropCourseResponse) {
        dropCourseResponse = false
        return route.abort('failed')
      }
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/admin') return route.fulfill({ json: board })
    if (path === '/api/admin/enrollments/assignment') {
      const body = enrollmentAssignmentSchema.parse(route.request().postDataJSON())
      if (body.kind !== 'level') {
        expect(body).not.toHaveProperty('level')
        assignments.push(body)
      }
      const gate = assignmentGate
      assignmentGate = undefined
      if (gate) await gate
      if (failAssignment) {
        failAssignment = false
        return route.fulfill({ status: 503, json: { error: 'Unavailable' } })
      }
      if (body.kind === 'level') {
        const entry = enrollments.find(
          (entry) => entry.courseId === body.courseId && entry.id === body.id,
        )
        if (!entry || (entry.level !== body.originalLevel && entry.level !== body.level))
          return route.fulfill({ status: 409, json: { error: 'Conflict' } })
        entry.level = body.level
        return route.fulfill({ json: { saved: true } })
      }
      const ids = body.kind === 'group' ? body.ids : [body.id]
      const entries = enrollments.filter(
        (entry) =>
          entry.courseId === body.courseId &&
          ids.includes(entry.id) &&
          (body.kind === 'edit' || entry.active),
      )
      if (entries.length !== ids.length)
        return route.fulfill({ status: 409, json: { error: 'Conflict' } })
      for (const entry of entries) {
        if (body.teacherId !== undefined) {
          entry.teacherId = body.teacherId
          entry.teacherName =
            board.teachers.find((teacher) => teacher.teacherId === body.teacherId)?.name ?? null
        }
        if (body.kind === 'edit' && body.active !== undefined) entry.active = body.active
      }
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/admin/enrollments/membership') {
      const body = route.request().postDataJSON()
      expect(body).not.toHaveProperty('level')
      if (
        enrollments.some(
          (entry) =>
            entry.courseId === body.courseId &&
            entry.studentId === body.studentId &&
            entry.id !== body.id,
        )
      )
        return route.fulfill({ status: 409, json: { error: 'Conflict' } })
      const index = enrollments.findIndex((entry) => entry.id === body.id)
      if (index >= 0)
        enrollments[index] = {
          ...enrollments[index],
          ...body,
          teacherName: body.teacherId ? 'Admin' : null,
        }
      else
        enrollments.push({
          ...body,
          level:
            board.students.find((student) => student.studentId === body.studentId)?.group ?? '',
          practical: null,
          theory: null,
          handbookReceived: false,
        })
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/admin/enrollments/handbook') {
      const body = route.request().postDataJSON()
      const entry = enrollments.find((item) => item.id === body.id)
      if (entry) entry.handbookReceived = body.handbookReceived
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/admin/enrollments/decision') {
      const body = route.request().postDataJSON()
      const entry = enrollments.find((item) => item.id === body.id)
      if (entry) {
        const parsed = enrollmentSchema.parse(entry)
        Object.assign(entry, {
          gradeDecisions: [
            ...parsed.gradeDecisions,
            {
              requestId: body.requestId,
              result: body.result,
              note: body.note.trim(),
              actor:
                parsed.gradeDecisions.length === 0
                  ? 'deleted-actor'
                  : parsed.gradeDecisions.length === 1
                    ? otherAdminId
                    : teacherId,
              at: new Date().toISOString(),
            },
          ],
        })
      }
      return route.fulfill({ json: { saved: true } })
    }
    if (path === '/api/admin/enrollments/grades') {
      const input: unknown = route.request().postDataJSON()
      const recovered = gradeRecoverySchema.safeParse(input)
      const body = recovered.success ? recovered.data.operation : gradeOperationSchema.parse(input)
      const index = enrollments.findIndex((entry) => entry.id === body.id)
      if (index < 0) return route.fulfill({ json: { status: 'blocked' } })
      const entry = enrollmentSchema.parse(enrollments[index])
      if (gradeChangesConflict(entry, body.fields))
        return route.fulfill({
          json: {
            status: 'conflict',
            current: { practical: entry.practical, theory: entry.theory, notes: entry.notes },
          },
        })
      enrollments[index] = { ...entry, ...applyGradeChanges(entry, body.fields) }
      return route.fulfill({ json: { status: 'accepted' } })
    }
    if (path === '/api/admin/students/enroll') {
      const body = neonAdminStudentEnrollmentsSchema.parse(route.request().postDataJSON())
      expect(body.student).not.toHaveProperty('active')
      attemptedStudentEnrollments.push(body)
      const student = body.student
      const fields = 'name' in student ? { firstName: student.name, lastName: '' } : student
      const record = {
        ...student,
        active: student.active ?? true,
        firstName: fields.firstName,
        lastName: fields.lastName,
        name: [fields.firstName, fields.lastName].filter(Boolean).join(' '),
      }
      if (!students.some((entry) => entry.studentId === student.studentId)) {
        students.push({ ...record, kind: 'student' })
        board.students.push(record)
        for (const enrollment of body.enrollments) {
          expect(enrollment).not.toHaveProperty('level')
          enrollments.push(
            enrollmentSchema.parse({
              ...enrollment,
              teacherName:
                board.teachers.find((teacher) => teacher.teacherId === enrollment.teacherId)
                  ?.name ?? null,
              level: student.group,
              studentId: student.studentId,
              active: true,
              practical: null,
              theory: null,
              handbookReceived: false,
            }),
          )
        }
      }
      if (dropStudentResponse) {
        dropStudentResponse = false
        return route.abort('failed')
      }
      return route.fulfill({ json: board })
    }
    if (path === '/api/events') events.push(...route.request().postDataJSON().events)
    if (path === '/api/attendance/sync' || path === '/api/student/sync')
      return route.fulfill({
        json: acceptSyntheticSync(path, route.request().postDataJSON(), events),
      })
    const snapshot = {
      teacher: { ...teacher, id: administratorId },
      students,
      courses,
      enrollments,
      events,
    }
    if (path === '/api/notebook' && holdNotebook) {
      const captured = structuredClone(snapshot)
      const wait = holdNotebook
      holdNotebook = undefined
      await wait()
      return route.fulfill({ json: captured })
    }
    return route.fulfill({ json: snapshot })
  })
  const savedToast = page.locator('[data-slot="toast"]').getByText(/^(Saved|تم الحفظ)$/)
  return {
    board,
    students,
    courses,
    enrollments,
    attemptedStudentEnrollments,
    dropNextStudentResponse: () => {
      dropStudentResponse = true
    },
    events,
    attemptedCourseIds,
    savedToast,
    assignments,
    failNextAssignment: () => {
      failAssignment = true
    },
    signInAs: (userId: string, adminId: string) => {
      identity = userId
      administratorId = adminId
    },
    holdNextNotebook: () => {
      const captured = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      holdNotebook = () => {
        captured.resolve()
        return release.promise
      }
      return { captured: captured.promise, release: release.resolve }
    },
    holdNextAssignment: () => {
      let release = () => {}
      assignmentGate = new Promise((resolve) => {
        release = resolve
      })
      return release
    },
  }
}

test('Add student saves courses with independent teachers and reuses IDs on retry', async ({
  page,
}, testInfo) => {
  const { board, courses, enrollments, attemptedStudentEnrollments, dropNextStudentResponse } =
    await setupCourses(page)
  const otherTeacherId = crypto.randomUUID()
  board.teachers.push({ teacherId: otherTeacherId, name: 'Second teacher', active: true })
  courses.push({ id: crypto.randomUUID(), name: 'Closed course', open: false })
  await page.setViewportSize({
    width: testInfo.project.name === 'mobile' ? 320 : 1440,
    height: 844,
  })
  await page.goto('/?page=app')
  await page.getByRole('button', { name: 'Add student', exact: true }).click()
  const form = page.locator('form.role-editor')
  const course = (name: string) => form.getByRole('checkbox', { name, exact: true })
  const teacher = (name: string) =>
    form.getByRole('combobox', { name: `Teacher for ${name}`, exact: true })
  await expect(form.getByRole('combobox')).toHaveCount(0)
  await expect(course('Closed course')).toHaveCount(0)
  await form.getByLabel('First name').fill('Synthetic Enrollment')
  await form.getByLabel('Level', { exact: true }).fill('2')
  await course('Course A').check()
  await expect(teacher('Course B')).toHaveCount(0)
  await teacher('Course A').selectOption(teacherId)
  await course('Course B').check()
  await teacher('Course B').selectOption(otherTeacherId)
  await course('Course B').uncheck()
  await expect(teacher('Course B')).toHaveCount(0)
  await expect(teacher('Course A')).toHaveValue(teacherId)
  await course('Course B').check()
  await teacher('Course B').selectOption(otherTeacherId)

  for (const [language, label] of [
    ['English', 'Teacher for'],
    ['العربية', 'المعلم للدورة'],
  ]) {
    if (language === 'العربية') await clickAccountAction(page, language)
    await expect(course('Course A')).toBeChecked()
    await expect(course('Course B')).toBeChecked()
    await expect(
      form.getByRole('combobox', { name: `${label} Course A`, exact: true }),
    ).toHaveValue(teacherId)
    await expect(
      form.getByRole('combobox', { name: `${label} Course B`, exact: true }),
    ).toHaveValue(otherTeacherId)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await form.screenshot({
      path: `.artifacts/verification/add-student-courses-${testInfo.project.name}-${language === 'English' ? 'en' : 'ar'}.png`,
    })
  }
  await clickAccountAction(page, 'English')
  dropNextStudentResponse()
  const save = form.getByRole('button', { name: 'Save student' })
  await save.click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(teacher('Course A')).toHaveValue(teacherId)
  await expect(teacher('Course B')).toHaveValue(otherTeacherId)
  await save.click()
  await expect(page.getByRole('button', { name: 'Take attendance' })).toBeVisible()
  expect(attemptedStudentEnrollments).toHaveLength(2)
  expect(attemptedStudentEnrollments[1]).toEqual(attemptedStudentEnrollments[0])
  const student = board.students.filter((entry) => entry.firstName === 'Synthetic Enrollment')
  expect(student).toHaveLength(1)
  expect(student[0].teacherId).toBeNull()
  expect(enrollments.filter((entry) => entry.studentId === student[0].studentId)).toMatchObject([
    { courseId: courseA, teacherId, level: '2', active: true },
    { courseId: courseB, teacherId: otherTeacherId, level: '2', active: true },
  ])
  for (const [courseId, teacherName] of [
    [courseA, 'Admin'],
    [courseB, 'Second teacher'],
  ]) {
    await page.goto(`/?page=app&view=courses&course=${courseId}&courseView=groups`)
    const group = page
      .locator('details')
      .filter({ has: page.locator('summary', { hasText: teacherName }) })
    await group.locator('summary').click()
    await expect(group.getByText('Synthetic Enrollment', { exact: true })).toBeVisible()
  }
})

test('offline grades survive reload and replay from the dashboard with review', async ({
  page,
  context,
}) => {
  const { enrollments } = await setupCourses(page)
  let networkAvailable = true
  await page.route('**/api/**', async (route) => {
    if (networkAvailable) await route.fallback()
    else await route.abort('internetdisconnected')
  })
  const gradeUrl = `/?page=app&view=courses&course=${courseA}&courseView=grades`
  await page.goto(gradeUrl)
  const practical = page.getByLabel('Practical: Synthetic Student')
  const note = page.getByLabel('Course performance note: Synthetic Student')
  await expect(practical).toHaveValue('')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await page.reload()
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true)
  networkAvailable = false
  await context.setOffline(true)
  await practical.fill('75')
  await note.fill('Offline performance review')
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (value, key) {
      if (this.name === 'grades') {
        IDBObjectStore.prototype.add = add
        throw new DOMException('Synthetic grade storage failure', 'QuotaExceededError')
      }
      return add.call(this, value, key)
    }
  })
  await page.getByRole('button', { name: 'Save grades', exact: true }).click()
  await expect(
    page.getByRole('alert').filter({ hasText: 'Unable to save grade changes on this device.' }),
  ).toBeVisible()
  await expect(practical).toHaveValue('75')
  await expect(note).toHaveValue('Offline performance review')
  await page.getByRole('button', { name: 'Save grades', exact: true }).click()
  await expect(
    page.getByText('Grade changes saved on this device and waiting to sync.'),
  ).toBeVisible()
  await page.reload()
  await expect(practical).toHaveValue('75')
  await expect(note).toHaveValue('Offline performance review')
  expect(enrollments[0].practical).toBeNull()
  enrollments[0].practical = 85
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
  networkAvailable = true
  await context.setOffline(false)
  const sync = page.getByRole('complementary', { name: 'Grade sync' })
  await expect(sync.getByText('Grade changes need review.', { exact: false })).toBeVisible()
  await expect(sync.getByText('Saved value 85')).toBeVisible()
  await expect(sync.getByText('Your value 75')).toBeVisible()
  await sync.getByRole('button', { name: 'Keep my grade changes' }).click()
  await expect.poll(() => enrollments[0].notes).toBe('Offline performance review')
  expect(enrollments[0].practical).toBe(75)
  await expect(sync).toHaveCount(0)
  await page.goto(gradeUrl)
  await expect(practical).toHaveValue('75')
  await expect(note).toHaveValue('Offline performance review')
})

test('earlier grade edits require the same authorized administrator and an explicit retry', async ({
  page,
}) => {
  const { enrollments, signInAs } = await setupCourses(page)
  const gradeUrl = `/?page=app&view=courses&course=${courseA}&courseView=grades`
  const sent: unknown[] = []
  let reachable = false
  await page.route('**/api/admin/enrollments/grades', async (route) => {
    sent.push(route.request().postDataJSON())
    if (!reachable) return route.abort('connectionreset')
    return route.fallback()
  })
  await page.goto(gradeUrl)
  await page
    .getByLabel('Course performance note: Synthetic Student')
    .fill('Private earlier grade edit')
  await page.getByRole('button', { name: 'Save grades', exact: true }).click()
  await expect.poll(() => sent.length).toBeGreaterThan(0)
  const original = gradeOperationSchema.parse(sent[0])
  await clickAccountAction(page, 'Sign out')
  await expect(page.getByRole('button', { name: 'Save grades', exact: true })).toHaveCount(0)

  reachable = true
  const notice = page.getByRole('complementary', { name: 'Grade sync' })
  const grant = () =>
    page.evaluate(() => {
      const current = JSON.parse(localStorage.getItem('wartaq-local-grant') ?? 'null')
      return [current?.userId, current?.account.id]
    })
  signInAs(otherAdminId, teacherId)
  await page.goto(gradeUrl)
  await expect(page.getByRole('region', { name: 'Course grades' })).toBeVisible()
  await expect.poll(grant).toEqual([otherAdminId, teacherId])
  await expect(notice).toHaveCount(0)
  signInAs(teacherId, otherAdminId)
  await page.reload()
  await expect(page.getByRole('region', { name: 'Course grades' })).toBeVisible()
  await expect.poll(grant).toEqual([teacherId, otherAdminId])
  await expect(notice).toHaveCount(0)
  signInAs(teacherId, teacherId)
  const authorizationRequested = Promise.withResolvers<void>()
  const authorize = Promise.withResolvers<void>()
  await page.route('**/api/me', async (route) => {
    authorizationRequested.resolve()
    await authorize.promise
    await route.fallback()
  })
  // The warm notebook can learn about a reassignment before the account check returns.
  await page.route('**/api/notebook**', async (route) => {
    await authorizationRequested.promise
    await route.fallback()
  })
  await page.reload()
  await authorizationRequested.promise
  await expect.poll(grant).toEqual([teacherId, teacherId])
  await expect(notice).toHaveCount(0)
  authorize.resolve()
  await expect(notice.getByText('Private earlier grade edit', { exact: false })).toBeVisible()
  expect(enrollments[0].notes).toBe('')
  await notice.getByRole('button', { name: 'Send earlier grade changes' }).click()
  await expect.poll(() => enrollments[0].notes).toBe('Private earlier grade edit')
  const recovered = gradeRecoverySchema.parse(sent.at(-1))
  expect(recovered.operation.requestId).toBe(original.requestId)
  await expect(notice).toHaveCount(0)
})

test('a browser without Web Locks reports grade delivery unavailable and keeps the draft', async ({
  page,
}) => {
  const { enrollments } = await setupCourses(page)
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }))
  await page.goto(`/?page=app&view=courses&course=${courseA}&courseView=grades`)
  const note = page.getByLabel('Course performance note: Synthetic Student')
  await expect(
    page.getByText('This browser cannot safely save and sync grade changes.'),
  ).toBeVisible()
  await note.fill('Draft without locks')
  await page.getByRole('button', { name: 'Save grades', exact: true }).click()
  await expect(page.getByText('Unable to save grade changes on this device.')).toBeVisible()
  await expect(note).toHaveValue('Draft without locks')
  await expect(page.getByRole('complementary', { name: 'Grade sync' })).toHaveCount(0)
  expect(enrollments[0].notes).toBe('')
})

test('course sections and Settings keep their place in the workspace', async ({
  page,
}, testInfo) => {
  await setupCourses(page)
  const nav = page.getByRole('navigation', { name: 'Main navigation' })
  const sections = page.getByRole('navigation', { name: 'Course sections' })
  const main = page.getByRole('main')
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
  await page.goto(`/?page=app&view=courses&course=${courseA}&courseView=students`)
  const search = page.getByRole('searchbox', { name: 'Find a student' })
  const students = sections.getByRole('link', { name: 'Manage course students' })
  const grades = sections.getByRole('link', { name: 'Course grades' })
  const history = sections.getByRole('link', { name: 'Course history' })
  await expect(students).toHaveAttribute('aria-current', 'page')
  const frame = await main.boundingBox()
  await search.fill('Synthetic')
  await openCourseStudent(page)
  const studentLink = page.getByRole('link').and(page.locator(`a[href*="student=${studentId}"]`))
  if (testInfo.project.name !== 'mobile')
    await expect(studentLink).toHaveCSS('text-decoration-line', 'underline')
  await studentLink.click()
  await expect(nav.getByRole('button', { name: 'Courses' })).toHaveAttribute('aria-current', 'page')
  await page.getByRole('button', { name: 'General info', exact: true }).click()
  await expect(page).toHaveURL(/course=none/)
  await page.getByRole('button', { name: 'Back to students' }).click()
  await expect(page).toHaveURL(new RegExp(`course=${courseA}`))
  await expect(search).toHaveValue('Synthetic')
  await grades.click()
  await expect(grades).toHaveAttribute('aria-current', 'page')
  await history.click()
  await expect(page).toHaveURL(/courseView=history/)
  await expect(history).toHaveAttribute('aria-current', 'page')
  await expect(main.getByRole('heading', { name: /Course A.*History/, level: 1 })).toBeVisible()
  await expect(nav.getByRole('button', { name: 'Courses' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('navigation', { name: 'Settings directory' })).toHaveCount(0)
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({
    path: `.artifacts/verification/course-history-navigation-${testInfo.project.name}-en.png`,
    scale: 'css',
  })
  await clickAccountAction(page, 'العربية')
  await expect(page.getByRole('link', { name: 'سجل الدورة' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({
    path: `.artifacts/verification/course-history-navigation-${testInfo.project.name}-ar.png`,
    scale: 'css',
  })
  await clickAccountAction(page, 'English')
  await page.reload()
  await expect(history).toHaveAttribute('aria-current', 'page')
  await page.goBack()
  await expect(grades).toHaveAttribute('aria-current', 'page')
  await nav.getByRole('button', { name: 'Settings' }).click()
  const settings = page.getByRole('navigation', { name: 'Settings directory' })
  await settings.getByRole('link', { name: 'History & corrections', exact: true }).click()
  await expect(
    main.getByRole('heading', { name: 'History & corrections', exact: true }),
  ).toBeVisible()
  await expect(settings).toHaveCount(0)
  await expect(nav.getByRole('button', { name: 'Settings' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await expect(sections).toHaveCount(0)
  const settingsFrame = await main.boundingBox()
  expect(settingsFrame?.x).toBe(frame?.x)
  expect(settingsFrame?.width).toBe(frame?.width)
})

test('student profiles explain missing enrollment and open general information', async ({
  page,
}, testInfo) => {
  const { courses, enrollments, events } = await setupCourses(page)
  const missingCourseId = '30000000-0000-4000-8000-000000000003'
  const missingCourseName = 'A long course name for a student without an enrollment'
  const numberedCourseId = '30000000-0000-4000-8000-000000000004'
  const numberedCourseName = 'وارتق 6'
  courses.push(
    { id: missingCourseId, name: missingCourseName, open: true },
    { id: numberedCourseId, name: numberedCourseName, open: true },
  )
  enrollments[1].active = false
  events.push({
    id: '50000000-0000-4000-8000-000000000001',
    actor: 'Admin',
    clientTime: '2026-01-01T12:00:00Z',
    receivedAt: '',
    payload: {
      kind: 'attendance',
      studentId,
      enrollmentId: enrollB,
      date: '2026-01-01',
      status: 'present',
    },
  })
  const mobile = testInfo.project.name === 'mobile'
  await page.setViewportSize({ width: mobile ? 320 : 1440, height: 850 })
  await page.goto('/?page=app')
  await makeCurrent(page, 'Course A')
  const profileUrl = `/?page=app&view=student&tab=roster&student=${studentId}`
  const profile = page.locator('.student-details')
  const name = profile.locator('.student-detail-name')
  const level = profile.locator('.student-detail-level')
  const history = profile.locator('.student-details-history')
  const header = page.locator('.workspace-brand')
  for (const ar of [false, true]) {
    await page.evaluate(
      (language) => localStorage.setItem('halaqa-language-preference', language),
      ar ? 'ar' : 'en',
    )
    await page.goto(`${profileUrl}&course=${courseA}`)
    const clear = header.getByRole('button', {
      name: ar ? 'المعلومات العامة' : 'General info',
      exact: true,
    })
    const missingEnrollment = ar ? /الطالب غير مسجل في الدورة/ : /Student is not enrolled in/
    await expect(name).toHaveText('Synthetic Student')
    await expect(profile.getByText(missingEnrollment)).toHaveCount(0)
    await expect(clear).toBeVisible()

    await page.goto(`${profileUrl}&course=${courseB}`)
    await expect(profile.getByText(missingEnrollment)).toContainText('Course B')
    await expect(level).toContainText('Advanced')
    await expect(history.getByText('Course B', { exact: true })).toBeVisible()

    await page.goto(`${profileUrl}&course=${missingCourseId}`)
    await expect(profile.getByText(missingEnrollment)).toContainText(missingCourseName)
    await expect(history.getByText('Course B', { exact: true })).toHaveCount(0)
    await expect(clear).toBeInViewport({ ratio: 1 })
    const target = await clear.boundingBox()
    expect(target?.width).toBeGreaterThanOrEqual(44)
    expect(target?.height).toBeGreaterThanOrEqual(44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    )

    await page.goto(`${profileUrl}&course=${numberedCourseId}`)
    await expect(profile.getByText(missingEnrollment)).toContainText(numberedCourseName)
    await expect(clear).toBeInViewport({ ratio: 1 })
    const logo = await header.locator('.wartaq-logo').boundingBox()
    const badge = await header.locator('.workspace-course-name span').boundingBox()
    if (!logo || !badge) throw new Error('Missing wordmark or course badge')
    expect(Math.abs(logo.y + logo.height / 2 - badge.y - badge.height / 2)).toBeLessThanOrEqual(1)
    if (mobile) {
      const back = await expectMobileBack(page, ar ? 'العودة إلى الطلاب' : 'Back to students')
      await expect(back).toBeVisible()
    }
    await mkdir('.artifacts/verification', { recursive: true })
    await page.screenshot({
      path: `.artifacts/verification/student-enrollment-${testInfo.project.name}-${ar ? 'ar' : 'en'}.png`,
      scale: 'css',
    })
    await clear.click()
    await expect(page).toHaveURL(new RegExp(`view=student.*student=${studentId}.*course=none`))
    await expect(header.getByLabel(ar ? 'تغيير الدورة' : 'Change course')).toBeFocused()
    await expect(name).toHaveText('Synthetic Student')
    await expect(level).toContainText('Roster level')
    await history.locator('summary').click()
    await expect(history.getByText('Course B', { exact: true })).toBeVisible()
    await expect(profile.getByText(missingEnrollment)).toHaveCount(0)
    await expect(clear).toHaveCount(0)
    await page.reload()
    await expect(level).toContainText('Roster level')
  }
  await page.goto('/?page=app')
  await expect(page).toHaveURL(new RegExp(`course=${courseA}`))
  expect(events).toHaveLength(1)
})

test('course assignment sends a second edit while readback is slow', async ({ page }) => {
  const { assignments, holdNextNotebook, savedToast } = await setupCourses(page)
  await page.goto(`/?page=app&view=courses&courseView=students&course=${courseA}`)
  await openCourseStudent(page)
  const teacher = page.getByRole('combobox', { name: 'Teacher: Synthetic Student' })
  await expect(teacher).toHaveValue('')

  const readback = holdNextNotebook()
  try {
    await teacher.selectOption(teacherId)
    await readback.captured
    const response = page.waitForResponse('**/api/admin/enrollments/assignment', { timeout: 3_000 })
    await teacher.selectOption('')
    expect((await response).ok()).toBe(true)
    expect(assignments.map((assignment) => assignment.teacherId)).toEqual([teacherId, null])
  } finally {
    readback.release()
  }

  await expect(savedToast).toBeVisible()
  await page.reload()
  await openCourseStudent(page)
  await expect(teacher).toHaveValue('')
})

test('threshold saves refresh after an older grade read', async ({ page }) => {
  const { events, holdNextNotebook } = await setupCourses(page)
  for (const [day, status] of [
    ['01', 'present'],
    ['02', 'absent'],
  ] as const) {
    events.push({
      id: `50000000-0000-4000-8000-0000000000${day}`,
      actor: 'Admin',
      clientTime: '2026-01-01T12:00:00Z',
      receivedAt: '',
      payload: {
        kind: 'attendance',
        studentId,
        enrollmentId: enrollA,
        date: `2026-01-${day}`,
        status,
      },
    })
  }
  await page.goto(`/?page=app&view=courses&courseView=grades&course=${courseA}`)
  const row = page.getByRole('row').filter({ hasText: 'Synthetic' })
  await page.getByLabel('Theory: Synthetic Student').fill('80')
  await page.getByLabel('Practical: Synthetic Student').fill('80')
  const oldRead = holdNextNotebook()
  try {
    await row.getByRole('button', { name: 'Save grades' }).click()
    await oldRead.captured
    await page.getByLabel('Minimum attendance %').fill('50')
    const saved = page.waitForResponse('**/api/admin/courses/settings')
    await page.getByRole('button', { name: 'Save thresholds' }).click()
    expect(await (await saved).json()).toEqual({ saved: true })
    // Let the client handle the write acknowledgement while the older snapshot is held.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    )
  } finally {
    oldRead.release()
  }
  await expect(row.locator('td[data-label="Result"] div > span').first()).toHaveText('Pass')
})

test('course subpages use a directional Back arrow', async ({ page }, testInfo) => {
  const mobile = testInfo.project.name === 'mobile'
  if (mobile) await page.setViewportSize({ width: 360, height: 800 })
  await setupCourses(page)
  const list = '/?page=app&view=courses'
  await page.goto(list)
  for (const ar of [false, true]) {
    if (ar) await clickAccountAction(page, 'العربية')
    for (const section of ['create', 'edit', 'students', 'grades', 'history', 'unavailable']) {
      await page.goto(
        section === 'unavailable'
          ? `${list}&courseView=edit`
          : `${list}&course=${courseA}&courseView=${section}`,
      )
      const label = ar ? 'كل الدورات' : 'All courses'
      const back = mobile
        ? await expectMobileBack(page, label)
        : page.getByRole('button', { name: label, exact: true })
      if (!mobile) {
        await expect(back).toHaveAttribute('title', label)
        await expect(back).toHaveText('')
        await expect(back.locator('svg.lucide-arrow-left')).toHaveCSS(
          'transform',
          ar ? 'matrix(-1, 0, 0, 1, 0, 0)' : 'none',
        )
        const box = await back.boundingBox()
        expect(box?.width).toBeGreaterThanOrEqual(44)
        expect(box?.height).toBeGreaterThanOrEqual(44)
      }
      await back.click()
      await expect(page).toHaveURL(
        (url) =>
          url.searchParams.get('view') === 'courses' &&
          !url.searchParams.has('courseView') &&
          !url.searchParams.has('course'),
      )
      await expect(back).toHaveCount(0)
    }
  }
})

test('course list plus opens the localized creation page', async ({ page }) => {
  await setupCourses(page)
  for (const [language, name] of [
    ['en', 'Create course'],
    ['ar', 'إنشاء دورة'],
  ]) {
    await page.goto('/?page=app&view=courses')
    await page.evaluate(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    await page.reload()
    const button = page.getByRole('button', { name, exact: true })
    await expectIconOnlyAction(button, name, 'plus')
    const viewport = page.viewportSize()!
    for (const width of [320, 400, viewport.width]) {
      await page.setViewportSize({ ...viewport, width })
      const toolbar = page.locator('.table-toolbar').filter({ has: button })
      const heading = await toolbar.getByRole('heading', { level: 1 }).boundingBox()
      const plus = await button.boundingBox()
      expect(
        heading && plus && Math.abs(heading.y + heading.height / 2 - plus.y - plus.height / 2),
      ).toBeLessThan(2)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
    }
    await button.click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(name)
  }
})

test('course creation keeps retry and navigation identities separate', async ({ page }) => {
  const { courses, attemptedCourseIds, savedToast } = await setupCourses(page)
  await page.goto('/?page=app&view=courses')
  await page.getByRole('button', { name: 'Create course' }).click()
  await expect(page.getByRole('region', { name: 'Course list' })).toHaveCount(0)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Create course')
  await expect(
    page.getByLabel('Course name').locator('xpath=ancestor::section[1]').getByRole('heading'),
  ).toHaveCount(1)
  await page.getByLabel('Course name').fill('Created course')
  await page.getByRole('button', { name: 'Save course' }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(savedToast).toBeHidden()
  await page.getByRole('button', { name: 'Save course' }).click()
  await expect.poll(() => courses.length).toBe(3)
  await expect.poll(() => attemptedCourseIds.length).toBe(2)
  expect(attemptedCourseIds[0]).toBe(attemptedCourseIds[1])
  await expect(savedToast).toHaveText('Saved')
  await expect(page.getByRole('row').filter({ hasText: 'Created course' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('row').filter({ hasText: 'Created course' })).toBeVisible()
  await page.getByRole('button', { name: 'Create course' }).click()
  await page.getByLabel('Course name').fill('Another course')
  await page.getByRole('button', { name: 'Save course' }).click()
  await expect.poll(() => courses.length).toBe(4)
  expect(courses[2].id).not.toBe(courses[3].id)
  await expect(page.getByRole('row').filter({ hasText: 'Created course' })).toBeVisible()
  await page.goto(`/?page=app&view=courses&courseView=create&course=${courseA}`)
  await expect(page.getByLabel('Course name')).toHaveValue('')
  await page.getByLabel('Course name').fill('Direct link course')
  await page.getByRole('button', { name: 'Save course' }).click()
  await expect.poll(() => courses.length).toBe(5)
  expect(courses.find((course) => course.id === courseA)?.name).toBe('Course A')
  expect(attemptedCourseIds.at(-1)).not.toBe(courseA)
  const directCourseId = attemptedCourseIds.at(-1)
  await expect(page.getByRole('row').filter({ hasText: 'Direct link course' })).toBeVisible()
  await page.goBack()
  await expect(page.getByLabel('Course name')).toHaveValue('')
  await page.getByLabel('Course name').fill('Back navigation course')
  await page.getByRole('button', { name: 'Save course' }).click()
  await expect.poll(() => courses.length).toBe(6)
  expect(attemptedCourseIds.at(-1)).not.toBe(directCourseId)
})

for (const ar of [false, true]) {
  test(`course row Edit opens the course sections and saves a rename in ${ar ? 'Arabic' : 'English'}`, async ({
    page,
  }, testInfo) => {
    const mobile = testInfo.project.name === 'mobile'
    const t = (en: string, arabic: string) => (ar ? arabic : en)
    if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
    const { attemptedCourseIds, courses, enrollments, savedToast } = await setupCourses(page)
    const before = structuredClone(enrollments)
    const renamed = t('Evening recitation', 'دورة التلاوة المسائية')
    const main = page.getByRole('main')
    const list = page.getByRole('region', { name: t('Course list', 'قائمة الدورات') })
    const rows = list.locator('tbody').getByRole('row')
    const row = rows.filter({ has: page.getByRole('link', { name: 'Course B', exact: true }) })
    const editLabel = t('Edit', 'تعديل')
    const edit = row.getByRole('button', { name: editLabel, exact: true })
    const sections = main.getByRole('navigation', { name: t('Course sections', 'أقسام الدورة') })
    const courseName = t('Course name', 'اسم الدورة')
    const nameTab = sections.getByRole('link', { name: courseName, exact: true })
    const field = main.getByRole('textbox', { name: courseName, exact: true })
    const allCourses = page.getByRole('button', {
      name: t('All courses', 'كل الدورات'),
      exact: true,
    })
    const close = main.getByRole('button', { name: t('Close course', 'إغلاق الدورة'), exact: true })
    const reopen = main.getByRole('button', {
      name: t('Reopen course', 'إعادة فتح الدورة'),
      exact: true,
    })
    const makeDefault = main.getByRole('button', {
      name: t('Make default', 'تعيين كافتراضية'),
      exact: true,
    })
    const expectNoOverflow = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }

    await page.goto('/?page=app&view=courses')
    await expect(rows).toHaveCount(2)
    for (const width of mobile ? [430, 390, 320] : [1440]) {
      await page.setViewportSize({ width, height: 844 })
      const panel = await main.locator('section.panel').filter({ has: list }).boundingBox()
      const header = await (mobile ? page.locator('.workspace-rail') : main).boundingBox()
      if (!panel || !header) throw new Error('Missing course list or workspace header')
      expect(panel.y - header.y - (mobile ? header.height : 0)).toBeGreaterThanOrEqual(
        mobile ? 16 : 32,
      )
      const actionsHeading = list.getByRole('columnheader', {
        name: t('Actions', 'الإجراءات'),
        exact: true,
      })
      const headingBox = await actionsHeading.boundingBox()
      const actionCell = await row.getByRole('cell').last().boundingBox()
      if (!headingBox || !actionCell) throw new Error('Missing course action column')
      expect(headingBox.x).toBeCloseTo(actionCell.x)
      expect(headingBox.width).toBeCloseTo(actionCell.width)
      for (const record of await rows.all()) {
        await expect(record.getByRole('button')).toHaveCount(1)
        const action = record.getByRole('button', { name: editLabel, exact: true })
        await expectIconOnlyAction(action, editLabel, 'pencil')
        await expect(action).toBeInViewport({ ratio: 1 })
      }
      await expectNoOverflow()
      await page.screenshot({
        path: `.artifacts/verification/course-list-${width}-${ar ? 'ar' : 'en'}.png`,
        fullPage: true,
      })
    }
    if (mobile) await edit.tap()
    else await edit.press('Enter')
    await expect(page).toHaveURL(
      (url) =>
        url.searchParams.get('course') === courseB &&
        url.searchParams.get('courseView') === 'students',
    )
    await expect(
      sections.getByRole('link', { name: t('Manage course students', 'إدارة طلاب الدورة') }),
    ).toHaveAttribute('aria-current', 'page')
    for (const label of [
      t('Manage groups', 'إدارة المجموعات'),
      t('Course grades', 'درجات الدورة'),
      t('Course history', 'سجل الدورة'),
      courseName,
    ]) {
      const tab = sections.getByRole('link', { name: label, exact: true })
      await expect(tab).toBeInViewport({ ratio: 1 })
      expect((await tab.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    }
    await expect(sections.getByRole('link')).toHaveCount(5)
    await expectNoOverflow()
    await nameTab.click()
    await expect(page).toHaveURL(/courseView=edit/)
    await expect(nameTab).toHaveAttribute('aria-current', 'page')
    await expect(field).toHaveValue('Course B')
    await makeDefault.click()
    await expect(makeDefault).toHaveCount(0)
    await field.fill(renamed)
    const save = main.getByRole('button', { name: t('Save course', 'حفظ الدورة'), exact: true })
    await save.click()
    await expect(main.getByRole('alert')).toBeVisible()
    await expect(field).toHaveValue(renamed)
    await save.click()
    await expect(savedToast).toBeVisible()
    await expect(main.getByRole('heading', { name: `${renamed} — ${courseName}` })).toBeVisible()
    expect(attemptedCourseIds).toEqual([courseB, courseB])
    await page.reload()
    await expect(nameTab).toHaveAttribute('aria-current', 'page')
    await expect(field).toHaveValue(renamed)
    await expect(makeDefault).toHaveCount(0)
    await expectNoOverflow()
    await page.screenshot({
      path: `.artifacts/verification/course-name-${testInfo.project.name}-${ar ? 'ar' : 'en'}.png`,
      fullPage: true,
    })

    await close.click()
    await expect(reopen).toBeVisible()
    await allCourses.click()
    const renamedRow = rows.filter({ hasText: renamed })
    await expect(renamedRow.getByRole('cell').nth(1)).toHaveText(t('Closed', 'مغلقة'))
    await expect(row).toHaveCount(0)
    await renamedRow.getByRole('button', { name: t('Edit', 'تعديل'), exact: true }).click()
    await expect(page).toHaveURL(/courseView=students/)
    await nameTab.click()
    await reopen.click()
    await expect(close).toBeVisible()
    await allCourses.click()
    await expect(renamedRow.getByRole('cell').nth(1)).toHaveText(t('Open', 'مفتوحة'))
    expect(courses.map((course) => [course.id, course.name, course.open])).toEqual([
      [courseA, 'Course A', true],
      [courseB, renamed, true],
    ])
    expect(enrollments).toEqual(before)
  })
}

test('course enrollment and same-day attendance stay separate', async ({ page }, testInfo) => {
  await page.clock.install()
  const { board, courses, enrollments, savedToast } = await setupCourses(page)
  await page.goto('/?page=app&tab=attendance')
  await makeCurrent(page, 'Course B')
  await page.getByRole('button', { name: 'Students', exact: true }).click()
  await selectCourse(page, 'All students')
  const list = page.getByRole('region', { name: 'Student list' })
  const row = list.locator(`[data-student-id="${studentId}"]`)
  await expect(
    list.locator('thead th > button.table-sort, thead th:not(:has(button.table-sort))'),
  ).toHaveText([
    'First name',
    'Last name',
    'Phone',
    'Attendance',
    'Level',
    'Birth year',
    'Courses',
    'Actions',
  ])
  const level = row.locator('td[data-label="Level"]')
  await expect(level).toHaveText('Roster level')
  await expectCompactLevel(list)
  await selectCourse(page, 'Course A')
  await expect(level).toHaveText('—')
  await selectCourse(page, 'Course B')
  await expect(level).toHaveText('Advanced')
  await page.reload()
  await expect(level).toHaveText('Advanced')
  await mkdir('.artifacts/verification', { recursive: true })
  if (testInfo.project.name === 'chromium') await page.setViewportSize({ width: 1715, height: 993 })
  await expectCompactLevel(list)
  if (testInfo.project.name === 'mobile') {
    for (const width of [320, 390, 430, 844]) {
      await page.setViewportSize({ width, height: width === 844 ? 390 : 844 })
      await expect(list).toHaveAttribute('tabindex', '0')
      const open = row.getByRole('button', { name: 'Open student' })
      await expect(open).toHaveText('Synthetic Student')
      const openBounds = await open.boundingBox()
      expect(openBounds && openBounds.x >= 0 && openBounds.x + openBounds.width <= width).toBe(true)
      expect(await list.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
      await page.screenshot({
        path: `.artifacts/verification/student-levels-${width}-en.png`,
        fullPage: true,
      })
    }
  }
  await page.screenshot({
    path: `.artifacts/verification/student-levels-${testInfo.project.name}-en.png`,
    fullPage: true,
  })
  if (testInfo.project.name === 'chromium') {
    await expect(row.locator('.roster-first-name')).toBeVisible()
    await expect(row.locator('.roster-last-name')).toBeVisible()
  }
  const phone = row.getByRole('link', { name: '012 345' })
  await expect(phone).toHaveAttribute('dir', 'ltr')
  await expect(phone).toHaveAttribute('href', 'tel:012345')
  await row.getByRole('button', { name: 'Open student' }).click()
  await expect(page.getByRole('heading', { name: 'Student information' })).toBeVisible()
  const profile = page.locator('.student-detail-profile')
  await expect(profile.locator('.student-detail-level')).toContainText('Advanced')
  await expect(profile.locator('.student-detail-name')).toHaveText('Synthetic Student')
  await expect(
    page.locator('.student-details').getByText('012 345', { exact: true }),
  ).toHaveAttribute('dir', 'ltr')
  await page.reload()
  await expect(
    page.locator('.student-details').getByText('012 345', { exact: true }),
  ).toHaveAttribute('dir', 'ltr')
  await page.getByRole('button', { name: 'Take attendance' }).click()
  await expect(page.getByLabel('Attendance for Synthetic Student')).toBeVisible()
  await page.getByRole('searchbox', { name: 'Find a student' }).fill('Synthetic Student')
  const attendanceRow = page
    .getByRole('region', { name: 'Attendance list' })
    .getByRole('row')
    .filter({ hasText: 'Synthetic Student' })
  const attendanceTeacher = attendanceRow.getByRole('button', { name: /^Teacher:/ })
  await expect(attendanceTeacher).toHaveText('Unassigned · Advanced')
  await expect(
    attendanceRow.getByRole('button', { name: 'Synthetic Student', exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await makeCurrent(page, 'Course A')
  await page.getByRole('searchbox', { name: 'Find a student' }).fill('Synthetic Student')
  await expect(attendanceTeacher).toHaveText('Unassigned')
  await page.getByRole('button', { name: 'Students', exact: true }).click()
  await clickAccountAction(page, 'العربية')
  const arabicList = page.getByRole('region', { name: 'قائمة الطلاب' })
  await expectCompactLevel(arabicList)
  await page.screenshot({
    path: `.artifacts/verification/roster-layout-${testInfo.project.name}-ar.png`,
    fullPage: true,
  })
  await expect(
    arabicList.locator('thead th > button.table-sort, thead th:not(:has(button.table-sort))'),
  ).toHaveText([
    'الاسم الأول',
    'اسم العائلة',
    'رقم الهاتف',
    'الحضور',
    'المستوى',
    'سنة الميلاد',
    'الدورات',
    'الإجراءات',
  ])
  if (testInfo.project.name === 'mobile') {
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      await expect(arabicList).toHaveAttribute('tabindex', '0')
      expect(
        await arabicList.evaluate((element) => element.scrollWidth <= element.clientWidth),
      ).toBe(true)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
      await page.screenshot({
        path: `.artifacts/verification/student-levels-${width}-ar.png`,
        fullPage: true,
      })
    }
  }
  await clickAccountAction(page, 'English')
  await page.getByRole('button', { name: 'Courses', exact: true }).click()
  courses.push({ id: '30000000-0000-4000-8000-000000000003', name: 'Created course', open: true })
  await page.reload()
  await page
    .getByRole('row')
    .filter({ hasText: 'Created course' })
    .getByRole('button', { name: 'Edit', exact: true })
    .click()
  await expect(page.getByRole('button', { name: 'All courses' })).toBeVisible()
  await page.getByRole('searchbox', { name: 'Find a student' }).fill('Nw Student')
  const newHeader = courseStudentHeader(page, 'New Student')
  const newLevel = page.getByRole('row').filter({ hasText: 'New' }).locator('td').nth(2)
  const mobile = testInfo.project.name === 'mobile'
  if (mobile) await expect(newHeader.locator('.course-mobile-meta')).toContainText('Course level A')
  else await expect(newLevel).toHaveText('A')
  await page.getByRole('searchbox', { name: 'Find a student' }).fill('Synthetic')
  await page.getByRole('searchbox', { name: 'Find a student' }).fill('New')
  await openCourseStudent(page, 'New Student')
  if (!mobile) await expect(newLevel).toHaveText('A')
  await page.getByRole('combobox', { name: 'Teacher: New Student' }).selectOption(teacherId)
  const newMembership = page.getByRole('switch', { name: /: New Student$/ })
  const membershipHeading = page.getByRole('heading', { name: /Manage students/ })
  const headingTop = () =>
    membershipHeading.evaluate((heading) => heading.getBoundingClientRect().top + window.scrollY)
  const beforeSave = await headingTop()
  await newMembership.click()
  await expect.poll(() => enrollments.length).toBe(3)
  expect(enrollments[2].teacherId).toBe(teacherId)
  expect(enrollments[2].level).toBe('A')
  await expect(savedToast).toHaveText('Saved')
  await expect(page.locator('[data-slot="toast-viewport"]')).toHaveCSS('position', 'fixed')
  expect(await headingTop()).toBeCloseTo(beforeSave)
  await page.mouse.move(1, 1)
  await page.clock.fastForward(4_000)
  await expect(savedToast).toBeHidden()
  await page.reload()
  await openCourseStudent(page, 'New Student')
  await expect(courseStudentLevel(page, 'New Student')).toHaveText('A')
  await newMembership.click()
  await expect.poll(() => enrollments[2].active).toBe(false)
  await clickAccountAction(page, 'العربية')
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 844 })
  await openCourseStudent(page, 'New Student')
  await newMembership.click()
  await expect.poll(() => enrollments[2].active).toBe(true)
  await expect(savedToast).toHaveText('تم الحفظ')
  await expect(savedToast).toBeInViewport({ ratio: 1 })
  if (testInfo.project.name === 'mobile') {
    const toast = await savedToast.boundingBox()
    const nav = await page.locator('.workspace-rail nav').boundingBox()
    if (!toast || !nav) throw new Error('Missing save toast or phone navigation')
    expect(toast.y + toast.height).toBeLessThan(nav.y)
  }
  await page.screenshot({
    path: `.artifacts/verification/course-save-${testInfo.project.name}-ar.png`,
  })
  await clickAccountAction(page, 'English')
  if (testInfo.project.name === 'mobile') {
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      await openCourseStudent(page, 'New Student')
      const table = page.getByRole('region', { name: 'Course students' })
      expect(await table.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
      const box = await newMembership.locator('..').boundingBox()
      expect(box?.width).toBeGreaterThanOrEqual(44)
      expect(box?.height).toBeGreaterThanOrEqual(44)
      await page.screenshot({
        path: `.artifacts/verification/course-students-${width}-en.png`,
        fullPage: true,
      })
    }
    await clickAccountAction(page, '\u0627\u0644\u0639\u0631\u0628\u064a\u0629')
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      const table = page.getByRole('region', {
        name: '\u0637\u0644\u0627\u0628 \u0627\u0644\u062f\u0648\u0631\u0629',
      })
      await expect(table.locator('thead')).toBeHidden()
      await expect(page.getByRole('button', { name: 'العودة للدورات' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'خيارات الفرز' })).toBeVisible()
      expect(await table.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
      await page.screenshot({
        path: `.artifacts/verification/course-students-${width}-ar.png`,
        fullPage: true,
      })
    }
    await clickAccountAction(page, 'English')
  }
  await page.getByRole('button', { name: 'Add new student to this course' }).click()
  await page.reload()
  await expect(page.getByRole('checkbox', { name: 'Created course', exact: true })).toBeChecked()
  await expect(page.getByRole('checkbox', { name: 'Created course', exact: true })).toBeDisabled()
  await expect(page.getByLabel('Role', { exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('heading', { name: /Manage students/ })).toBeVisible()
  await page.getByRole('button', { name: 'Add new student to this course' }).click()
  await page.getByLabel('First name').fill('Quick')
  await page.getByLabel('Last name').fill('Student')
  await page.getByLabel('Level', { exact: true }).fill('Roster')
  await expect(page.getByLabel('Course level')).toHaveCount(0)
  await page.getByLabel('WhatsApp number').fill('+963 123')
  await page.getByLabel('Location').fill('Area')
  await page.getByLabel('Birth year').fill('2000')
  await page
    .getByRole('combobox', { name: 'Teacher for Created course', exact: true })
    .selectOption(teacherId)
  await page.getByRole('button', { name: 'Save student' }).click()
  await expect(page.getByRole('heading', { name: /Manage students/ })).toBeVisible()
  await expect.poll(() => enrollments.length).toBe(4)
  expect(board.students.find((student) => student.firstName === 'Quick')).toMatchObject({
    whatsapp: '+963 123',
    location: 'Area',
    birthYear: 2000,
    teacherId: null,
  })
  const coursesNavigation = page.getByRole('button', { name: 'Courses', exact: true })
  await coursesNavigation.click()
  await expect(page.getByRole('heading', { name: 'Courses', exact: true })).toBeVisible()
  await page
    .getByRole('row')
    .filter({ hasText: 'Course A' })
    .getByRole('button', { name: 'Edit', exact: true })
    .click()
  await openCourseStudent(page)
  const handbook = page.getByRole('checkbox', { name: 'Handbook received: Synthetic Student' })
  const handbookTarget = handbook.locator('..')
  await expect(handbook).toHaveCSS('width', '20px')
  await expect(handbook).toHaveCSS('height', '20px')
  await expect(handbook).toHaveCSS('cursor', 'pointer')
  if (mobile) {
    expect((await handbookTarget.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  } else {
    await expect(handbookTarget).toHaveCSS('width', '44px')
    await expect(handbookTarget).toHaveCSS('height', '44px')
    await expect(handbookTarget).toHaveCSS('cursor', 'pointer')
  }
  await openCourseStudent(page, 'Quick Student')
  await expect(
    page.getByRole('checkbox', { name: 'Handbook received: Quick Student' }),
  ).toBeDisabled()
  await openCourseStudent(page)
  await expect(handbook).not.toBeChecked()
  if (mobile) await handbook.tap()
  else await handbookTarget.click({ position: { x: 4, y: 4 } })
  await expect(handbook).toBeChecked()
  await page.reload()
  await openCourseStudent(page)
  await expect(handbook).toBeChecked()
  await handbook.scrollIntoViewIfNeeded()
  await page.screenshot({
    path: `.artifacts/verification/handbook-${testInfo.project.name}.png`,
    fullPage: true,
  })
  await expect(courseStudentLevel(page)).toHaveText('\u2014')
  const teacher = page.getByRole('combobox', { name: 'Teacher: Synthetic Student' })
  await teacher.selectOption(teacherId)
  await expect.poll(() => enrollments[0].teacherId).toBe(teacherId)
  await coursesNavigation.click()
  await page
    .getByRole('row')
    .filter({ hasText: 'Course B' })
    .getByRole('button', { name: 'Edit', exact: true })
    .click()
  await openCourseStudent(page)
  await expect(handbook).not.toBeChecked()
  await expect(courseStudentLevel(page)).toHaveText('Advanced')
  await coursesNavigation.click()
  await page
    .getByRole('row')
    .filter({ hasText: 'Course A' })
    .getByRole('button', { name: 'Edit', exact: true })
    .click()
  await openCourseStudent(page)
  await expect(courseStudentLevel(page)).toHaveText('\u2014')
  await expect(teacher).toHaveValue(teacherId)
})

test('course management updates an enrollment despite a legacy student status', async ({
  page,
}, testInfo) => {
  const { assignments, board, enrollments, savedToast, students } = await setupCourses(page)
  students[0].active = false
  board.students[0].active = false
  Object.assign(enrollments[0], { level: '4', theory: 90, handbookReceived: true })
  const ar = testInfo.project.name === 'mobile'
  if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  await page.goto(`/?page=app&view=courses&courseView=students&course=${courseA}`)

  const membership = page.getByRole('switch', {
    name: `${ar ? 'مسجل' : 'Enrolled'}: Synthetic Student`,
  })
  const handbook = page.getByRole('checkbox', {
    name: `${ar ? 'استلم الكتاب' : 'Handbook received'}: Synthetic Student`,
  })
  await openCourseStudent(page)
  await expect(membership).toBeChecked()
  await expect(handbook).toBeChecked()

  await membership.click()
  await expect(savedToast).toBeVisible()
  await page.reload()
  await openCourseStudent(page)
  await expect(membership).not.toBeChecked()
  await membership.click()
  await expect(savedToast).toBeVisible()
  await page.reload()
  await openCourseStudent(page)
  await expect(membership).toBeChecked()
  await expect(handbook).toBeChecked()
  expect(assignments).toEqual([
    { kind: 'edit', courseId: courseA, id: enrollA, active: false },
    { kind: 'edit', courseId: courseA, id: enrollA, active: true },
  ])
  expect(enrollments.filter((entry) => entry.courseId === courseA)).toMatchObject([
    { id: enrollA, level: '4', theory: 90, handbookReceived: true },
  ])
  expect(students[0].active).toBe(false)
})

test('course actions close on outside tap without saving in reduced motion', async ({ page }) => {
  const { enrollments } = await setupCourses(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(`/?page=app&view=courses&courseView=students&course=${courseA}`)
  const header = courseStudentHeader(page, 'New Student')
  await expect(header).toHaveCSS('animation-name', 'none')
  await expect(header.locator('.course-mobile-status')).toHaveCSS('grid-row-start', '1')
  const box = await header.boundingBox()
  if (!box) throw new Error('Expected the mobile student row')
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width - 12, y)
  await page.mouse.down()
  await page.mouse.move(box.x + 8, y, { steps: 12 })
  await page.mouse.up()
  const actions = page.locator('.course-swipe-actions').getByRole('button')
  await expect(actions).toHaveText(['Enroll', 'Give book', 'Teacher'])
  for (const action of await actions.all()) {
    const bounds = await action.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(44)
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
  }
  await page.getByRole('heading', { name: /Manage students/ }).click()
  await expect(actions).toHaveCount(0)
  expect(enrollments).toHaveLength(2)
})

test('mobile course roster demonstrates and handles physical swipes', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'Requires a touch viewport')
  const { board, enrollments, savedToast } = await setupCourses(page)
  await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  await page.setViewportSize({ width: 320, height: 844 })
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  for (let index = 0; index < 24; index += 1) {
    board.students.push({
      ...board.students[1],
      studentId: `20000000-0000-4000-8000-${String(index + 10).padStart(12, '0')}`,
      name: `Zed ${index}`,
      firstName: 'Zed',
      lastName: String(index),
    })
  }
  const writes: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (path.startsWith('/api/admin/enrollments/') && request.method() !== 'GET')
      writes.push(path.slice(path.lastIndexOf('/') + 1))
  })
  await page.goto(`/?page=app&view=courses&courseView=students&course=${courseA}`)
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  const roster = page.getByRole('region', { name: 'طلاب الدورة' })
  const newStudent = courseStudentHeader(page, 'New Student')
  const currentStudent = courseStudentHeader(page, 'Synthetic Student')
  const tutorial = roster.locator('.course-swipe-track[data-demo]')
  await expect(tutorial).toHaveCount(1)
  await expect(tutorial.locator('.course-swipe-header')).toHaveCSS(
    'animation-name',
    'course-swipe-demo',
  )
  await expect(tutorial.locator('.course-swipe-actions button')).toHaveCount(3)
  await expect(tutorial).toHaveCount(0, { timeout: 5_000 })
  const rows = roster.locator('.course-swipe-row')
  for (const header of [currentStudent, newStudent]) {
    const name = await header.locator('.course-mobile-name').boundingBox()
    const badge = await header.locator('.course-mobile-status').boundingBox()
    if (!name || !badge) throw new Error('Expected a student name and enrollment status')
    expect(badge.x + badge.width).toBeLessThan(name.x)
    expect(badge.y).toBeLessThan(name.y + name.height)
    expect(badge.y + badge.height).toBeGreaterThan(name.y)
  }
  const edges = await rows.evaluateAll((items) => items.map((item) => item.getBoundingClientRect()))
  expect(edges.length).toBeGreaterThan(1)
  for (let i = 1; i < edges.length; i++) expect(edges[i].top).toBe(edges[i - 1].bottom)
  expect(writes).toEqual([])
  expect(enrollments).toHaveLength(2)
  expect(enrollments[0].handbookReceived).toBe(false)

  await expect(newStudent).toHaveAttribute('aria-expanded', 'false')
  await expect(newStudent.locator('svg.lucide-chevron-down')).toBeVisible()
  await newStudent.tap()
  await expect(newStudent).toHaveAttribute('aria-expanded', 'true')
  const detailsId = await newStudent.getAttribute('aria-controls')
  const teacherField = roster
    .locator('.course-mobile-field')
    .filter({ has: page.locator('select') })
  const labelBox = await teacherField.locator('span').boundingBox()
  const selectBox = await teacherField.locator('select').boundingBox()
  if (!labelBox || !selectBox) throw new Error('Expected the teacher field to be visible')
  expect(selectBox.height).toBeGreaterThanOrEqual(44)
  expect(selectBox.x + selectBox.width).toBeLessThan(labelBox.x)
  expect(
    Math.abs(selectBox.y + selectBox.height / 2 - labelBox.y - labelBox.height / 2),
  ).toBeLessThan(1)
  await expect(roster.locator(`[id="${detailsId}"]`).getByRole('switch')).not.toBeChecked()
  await currentStudent.tap()
  await expect(newStudent).toHaveAttribute('aria-expanded', 'false')
  await expect(currentStudent).toHaveAttribute('aria-expanded', 'true')
  await currentStudent.tap()
  await expect(currentStudent).toHaveAttribute('aria-expanded', 'false')

  const touch = await page.context().newCDPSession(page)
  const swipe = async (target: Locator, dx: number, dy = 0) => {
    await target.evaluate((row) => row.scrollIntoView({ block: 'center', behavior: 'instant' }))
    const box = await rows.filter({ has: target }).boundingBox()
    if (!box) throw new Error('Expected the swipe header in the viewport')
    const x = Math.round(box.x + (dx > 0 ? 16 : box.width / 2))
    const y = Math.round(box.y + box.height / 2)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (const fraction of [0.25, 0.5, 0.75, 1]) {
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: Math.round(x + fraction * dx), y: Math.round(y + fraction * dy) }],
      })
    }
    // Let a horizontal drag settle before release so Chromium does not treat it as a fling.
    if (!dy) await page.waitForTimeout(150)
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await target.evaluate(async (header) => {
      await new Promise(requestAnimationFrame)
      await Promise.all(header.getAnimations().map((animation) => animation.finished))
    })
  }

  const actions = roster.locator('.course-swipe-actions').getByRole('button')
  await expect(page.getByRole('combobox', { name: 'إجراء السحب لليسار' })).toHaveCount(0)
  await swipe(newStudent, -105)
  await expect(actions).toHaveText(['تسجيل', 'تسليم الكتاب', 'المعلم'])
  await expect(actions.nth(1)).toBeDisabled()
  await swipe(newStudent, 105)
  await expect(actions).toHaveCount(0)
  await swipe(newStudent, -105)
  await expect(actions).toHaveCount(3)
  await swipe(currentStudent, -105)
  await expect(actions).toHaveCount(3)
  await expect(actions.first()).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(actions).toHaveCount(0)
  expect(writes).toEqual([])
  await swipe(newStudent, -105)
  await actions.first().tap()
  await expect(savedToast).toBeVisible()
  await expect(newStudent).toHaveAttribute('aria-expanded', 'false')
  expect(enrollments.find((entry) => entry.studentId === secondStudentId)).toMatchObject({
    courseId: courseA,
    active: true,
    handbookReceived: false,
  })
  await newStudent.press('Enter')
  const membership = roster.locator(`[id="${detailsId}"]`).getByRole('switch')
  await expect(membership).toBeChecked()
  await expect(membership).toBeEnabled()
  await newStudent.tap()
  await swipe(currentStudent, -105)
  const bookSaved = page.waitForResponse('**/api/admin/enrollments/handbook')
  await actions.nth(1).tap()
  expect((await bookSaved).ok()).toBe(true)
  expect(enrollments[0]).toMatchObject({ active: true, handbookReceived: true, level: '' })
  await swipe(currentStudent, -105)
  await expect(actions.nth(1)).toBeDisabled()
  await actions.last().tap()
  const teacher = page.getByRole('combobox', { name: 'المعلم: Synthetic Student' })
  await expect(teacher).toBeFocused()
  expect(writes).toEqual(['membership', 'handbook'])
  await page.keyboard.press('Escape')
  await teacher.selectOption(teacherId)
  await expect.poll(() => enrollments[0].teacherId).toBe(teacherId)
  expect(writes).toEqual(['membership', 'handbook', 'assignment'])

  await currentStudent.tap()
  await expect(currentStudent).toHaveAttribute('aria-expanded', 'false')
  await currentStudent.evaluate((header) => header.scrollIntoView({ block: 'center' }))
  const scrollY = await page.evaluate(() => window.scrollY)
  await swipe(currentStudent, 12, -145)
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(scrollY)
  await expect(currentStudent).toHaveAttribute('aria-expanded', 'false')
  expect(writes).toEqual(['membership', 'handbook', 'assignment'])
  await touch.detach()
})

test('course group badges show only the selected enrollment level', async ({ page }, testInfo) => {
  const { enrollments } = await setupCourses(page)
  enrollments[0].level = '4.0'
  enrollments[1].level = 'Advanced'.repeat(12)
  enrollments.push({
    ...enrollments[0],
    id: '40000000-0000-4000-8000-000000000003',
    studentId: secondStudentId,
    level: '',
  })
  const width = testInfo.project.name === 'mobile' ? 320 : 1280
  await page.setViewportSize({ width, height: 844 })
  await mkdir('.artifacts/verification', { recursive: true })
  await page.goto('/?page=app&view=courses')

  for (const language of ['en', 'ar']) {
    await page.evaluate(
      (value) => localStorage.setItem('halaqa-language-preference', value),
      language,
    )
    for (const [courseId, level] of [
      [courseA, '4'],
      [courseB, enrollments[1].level],
    ]) {
      await page.goto(`/?page=app&view=courses&course=${courseId}&courseView=groups`)
      await expect(page.locator('html')).toHaveAttribute('lang', language)
      await page.locator('summary[data-course-group="unassigned"]').click()
      const row = page.locator('.course-group-member').filter({ hasText: 'Synthetic Student' })
      const badge = row.locator('.roster-course-badge')
      await expect(badge.locator('bdi')).toHaveText(level)
      await expect(badge).toContainText(language === 'ar' ? 'المستوى' : 'Level')
      if (courseId === courseA) {
        const blank = page.locator('.course-group-member').filter({ hasText: 'New Student' })
        await expect(blank).toBeVisible()
        await expect(blank.locator('.roster-course-badge')).toHaveCount(0)
        await row.screenshot({
          path: `.artifacts/verification/course-level-${language}-${width}.png`,
        })
      }
      expect(await row.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    }
  }
})

test('course group move modal cancels and retries one enrollment assignment', async ({
  page,
}, testInfo) => {
  const { assignments, board, enrollments, failNextAssignment, students } = await setupCourses(page)
  const destinationId = '10000000-0000-4000-8000-000000000004'
  board.teachers.push({ teacherId: destinationId, name: 'Destination Teacher', active: false })
  students[0].active = false
  board.students[0].active = false
  Object.assign(enrollments[0], {
    teacherId,
    teacherName: 'Admin',
    level: '4',
    practical: 0,
    theory: 91,
    notes: 'Saved feedback',
    handbookReceived: true,
  })
  enrollments.push({
    ...enrollments[0],
    id: '40000000-0000-4000-8000-000000000003',
    studentId: secondStudentId,
    teacherId: null,
    teacherName: null,
  })
  const [original, otherCourse] = structuredClone(enrollments)
  const ar = testInfo.project.name === 'mobile'
  if (ar) {
    await page.setViewportSize({ width: 320, height: 844 })
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  }
  await page.goto('/?page=app&view=courses')
  const course = page.getByRole('row').filter({ hasText: 'Course A' })
  await course.getByRole('button', { name: ar ? 'تعديل' : 'Edit', exact: true }).click()
  const sections = page.getByRole('navigation', { name: ar ? 'أقسام الدورة' : 'Course sections' })
  const groupsTab = sections.getByRole('link', { name: ar ? 'إدارة المجموعات' : 'Manage groups' })
  await groupsTab.click()
  await expect(page).toHaveURL(/courseView=groups/)
  await expect(groupsTab).toHaveAttribute('aria-current', 'page')

  const group = (name: string) =>
    page.locator('details').filter({
      has: page.locator('summary').filter({ hasText: name }),
    })
  const source = group('Admin')
  const destination = group('Destination Teacher')
  const unassigned = group(ar ? 'غير معيّن' : 'Unassigned')
  const moveName = ar ? 'نقل Synthetic Student إلى مجموعة' : 'Move Synthetic Student to group'
  const move = source.getByRole('button', { name: moveName })
  const dialog = page.getByRole('dialog', { name: moveName })
  const chooseTeacher = dialog.getByRole('button', { name: 'Destination Teacher' })
  await expect(move).toBeHidden()
  await source.locator('summary').click()
  await expect(move).toBeVisible()
  await expect(move).toHaveText('')
  await expect(move).toHaveAttribute('title', moveName)
  await expect(move).toHaveAttribute('aria-haspopup', 'dialog')
  await unassigned.locator('summary').click()
  await expect(unassigned.getByText('New Student', { exact: true })).toBeVisible()
  await expect(destination).toHaveCount(0)
  const moveBounds = await move.boundingBox()
  const contentBounds = await source
    .getByText('Synthetic Student', { exact: true })
    .locator('..')
    .boundingBox()
  if (!moveBounds || !contentBounds) throw new Error('Missing student row')
  expect(moveBounds.height).toBeGreaterThanOrEqual(44)
  expect(moveBounds.width).toBeGreaterThanOrEqual(44)
  expect(
    Math.abs(moveBounds.y + moveBounds.height / 2 - contentBounds.y - contentBounds.height / 2),
  ).toBeLessThan(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await page.evaluate(() => window.innerWidth),
  )
  if (ar) await page.screenshot({ path: '.artifacts/verification/course-groups-ar-320.png' })

  await move.press('Enter')
  await expect(dialog).toBeVisible()
  await expect(chooseTeacher).toBeVisible()
  await expect(
    dialog.getByRole('button', { name: ar ? 'غير معيّن' : 'Unassigned', exact: true }),
  ).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Admin', exact: true })).toHaveCount(0)
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(move).toBeFocused()
  await move.press('Enter')
  await dialog.getByRole('button', { name: ar ? 'إلغاء' : 'Cancel', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(move).toBeFocused()
  expect(assignments).toEqual([])

  failNextAssignment()
  await move.click()
  if (ar) await page.screenshot({ path: '.artifacts/verification/course-group-move-ar-320.png' })
  await chooseTeacher.click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('alert').first()).toBeVisible()
  await expect(move).toBeVisible()
  expect(enrollments[0]).toEqual(original)
  await expect(destination).toHaveCount(0)
  await page.getByRole('button', { name: ar ? 'إعادة المحاولة' : 'Retry', exact: true }).click()
  await destination.locator('summary').click()
  await expect(destination.getByRole('button', { name: moveName })).toBeVisible()
  await expect(move).toHaveCount(0)
  await expect(source).toHaveCount(0)
  const assignment = { kind: 'group', courseId: courseA, ids: [enrollA], teacherId: destinationId }
  expect(assignments).toEqual([assignment, assignment])
  expect(enrollments[0]).toEqual({
    ...original,
    teacherId: destinationId,
    teacherName: 'Destination Teacher',
  })
  expect(enrollments[1]).toEqual(otherCourse)
  expect(students[0].active).toBe(false)

  await page.reload()
  await destination.locator('summary').click()
  await expect(destination.getByRole('button', { name: moveName })).toBeVisible()
})

test('course groups accept a student drag onto a collapsed group', async ({ page }, testInfo) => {
  const { assignments, board, enrollments, failNextAssignment } = await setupCourses(page)
  const destinationId = '10000000-0000-4000-8000-000000000004'
  board.teachers.push({ teacherId: destinationId, name: 'Destination Teacher', active: true })
  Object.assign(enrollments[0], { teacherId, teacherName: 'Admin', level: '4', theory: 91 })
  enrollments.push({
    ...enrollments[0],
    id: '40000000-0000-4000-8000-000000000003',
    studentId: secondStudentId,
    teacherId: destinationId,
    teacherName: 'Destination Teacher',
  })
  const [original, otherCourse] = structuredClone(enrollments)
  const mobile = testInfo.project.name === 'mobile'
  if (mobile) {
    await page.setViewportSize({ width: 320, height: 844 })
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  }
  await page.goto(`/?page=app&view=courses&course=${courseA}&courseView=groups`)
  const source = page.locator(`[data-course-group="${teacherId}"]`)
  const destination = page.locator(`[data-course-group="${destinationId}"]`)
  const destinationGroup = destination.locator('..')
  await source.click()
  const grip = source.locator('..').getByRole('button', {
    name: `${mobile ? 'اسحب الطالب' : 'Drag student'}: Synthetic Student`,
  })
  const preview = page.locator('.course-group-overlay')
  await expect(grip).toBeVisible()
  await destination.scrollIntoViewIfNeeded()
  await expect(destinationGroup).not.toHaveAttribute('open')
  const handle = await grip.boundingBox()
  const header = await destination.boundingBox()
  if (!handle || !header) throw new Error('Missing course group drag controls')
  expect(handle.width).toBeGreaterThanOrEqual(44)
  expect(handle.height).toBeGreaterThanOrEqual(44)
  const start = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }
  const end = { x: header.x + header.width / 2, y: header.y + header.height / 2 }
  const outside = { ...end, y: header.y + header.height + 4 }
  const touch = mobile ? await page.context().newCDPSession(page) : null

  async function drag(action: 'cancel' | 'outside' | 'drop') {
    if (touch) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
    } else {
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(start.x, start.y + 12)
    }
    await expect(preview).toHaveText('Synthetic Student')
    const initial = await preview.boundingBox()
    const point = action === 'outside' ? outside : end
    if (touch) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] })
    } else {
      await page.mouse.move(point.x, point.y, { steps: 8 })
    }
    if (action === 'outside') await expect(destination).not.toHaveAttribute('data-drop-target')
    else await expect(destination).toHaveAttribute('data-drop-target', 'true')
    const moved = await preview.boundingBox()
    if (!initial || !moved) throw new Error('Missing course group drag preview')
    expect(Math.abs(moved.y - initial.y)).toBeGreaterThan(12)
    if (touch) {
      await touch.send('Input.dispatchTouchEvent', {
        type: action === 'cancel' ? 'touchCancel' : 'touchEnd',
        touchPoints: [],
      })
    } else {
      if (action === 'cancel') await page.keyboard.press('Escape')
      await page.mouse.up()
    }
    await expect(preview).toBeHidden()
  }

  await drag('cancel')
  await drag('outside')
  expect(assignments).toEqual([])
  failNextAssignment()
  await drag('drop')
  await touch?.detach()
  await expect(page.getByRole('alert').first()).toBeVisible()
  await expect(grip).toBeVisible()
  expect(enrollments[0]).toEqual(original)

  await page.getByRole('button', { name: mobile ? 'إعادة المحاولة' : 'Retry', exact: true }).click()
  await expect(destination).toContainText('(2)')
  await expect(source).toHaveCount(0)
  await expect(grip).toBeHidden()
  const assignment = { kind: 'group', courseId: courseA, ids: [enrollA], teacherId: destinationId }
  expect(assignments).toEqual([assignment, assignment])
  expect(enrollments[0]).toEqual({
    ...original,
    teacherId: destinationId,
    teacherName: 'Destination Teacher',
  })
  expect(enrollments[1]).toEqual(otherCourse)
  await page.reload()
  await destination.click()
  await expect(destinationGroup.getByText('Synthetic Student', { exact: true })).toBeVisible()
})

test('course drag scrolls to a populated teacher below the phone viewport', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile', 'Uses Chromium touch input on a phone')
  const { assignments, board, enrollments } = await setupCourses(page)
  Object.assign(enrollments[0], { teacherId, teacherName: 'Admin' })
  const destinationId = '10000000-0000-4000-8000-000000000022'
  for (let index = 10; index <= 22; index++) {
    const groupTeacherId = `10000000-0000-4000-8000-0000000000${index}`
    const groupStudentId = `20000000-0000-4000-8000-0000000000${index}`
    const teacherName = `Teacher ${index}`
    board.teachers.push({ teacherId: groupTeacherId, name: teacherName, active: true })
    board.students.push({
      ...board.students[0],
      studentId: groupStudentId,
      name: `Member ${index}`,
    })
    enrollments.push({
      ...enrollments[0],
      id: `40000000-0000-4000-8000-0000000000${index}`,
      studentId: groupStudentId,
      teacherId: groupTeacherId,
      teacherName,
    })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`/?page=app&view=courses&course=${courseA}&courseView=groups`)
  await page.locator(`[data-course-group="${teacherId}"]`).click()
  const grip = page.getByRole('button', { name: 'Drag student: Synthetic Student' })
  await grip.scrollIntoViewIfNeeded()
  const handle = await grip.boundingBox()
  const target = page.locator(`[data-course-group="${destinationId}"]`)
  const offscreen = await target.boundingBox()
  if (!handle || !offscreen) throw new Error('Missing drag controls')
  expect(offscreen.y).toBeGreaterThan(844)
  const touch = await page.context().newCDPSession(page)
  const x = handle.x + handle.width / 2
  const y = handle.y + handle.height / 2
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  const overlay = page.locator('.course-group-overlay')
  await expect(overlay).toHaveText('Synthetic Student')
  for (const py of [y + 25, 520, 630, 725, 748]) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: py }] })
    await expect(overlay).toBeVisible()
  }
  await expect
    .poll(async () => (await target.boundingBox())?.y, { timeout: 6000 })
    .toBeLessThan(735)
  const box = await target.boundingBox()
  if (!box) throw new Error('Missing scrolled drop target')
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
  })
  await expect(target).toHaveAttribute('data-drop-target', 'true')
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await expect(target).toContainText('(2)')
  expect(assignments).toEqual([
    { kind: 'group', courseId: courseA, ids: [enrollA], teacherId: destinationId },
  ])
  await touch.detach()
})

test('a blank course level can be corrected and cleared from the course roster', async ({
  page,
}, testInfo) => {
  const { board, enrollments, failNextAssignment } = await setupCourses(page)
  const ar = testInfo.project.name === 'mobile'
  if (ar) await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  await page.setViewportSize({ width: ar ? 320 : 1280, height: 850 })
  Object.assign(enrollments[0], { practical: 0, theory: 92, handbookReceived: true })
  const original = { ...enrollments[0] }
  const membershipUrl = `/?page=app&view=courses&courseView=students&course=${courseA}`
  await page.goto(membershipUrl)
  await openCourseStudent(page)
  const edit = page.getByRole('button', {
    name: `${ar ? 'تعديل مستوى الدورة' : 'Edit course level'}: Synthetic Student`,
  })
  const level = courseStudentLevel(page, 'Synthetic Student', ar)
  await expect(level).toHaveText('—', { timeout: 3500 })
  if (ar) {
    await expect(edit).toHaveText('')
    await expect(edit).toHaveAttribute('title', 'تعديل مستوى الدورة')
    await expect(edit.locator('svg.lucide-pencil')).toBeVisible()
  }
  expect((await edit.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(ar ? 320 : 1280)
  const dialog = page.getByRole('dialog')
  const field = dialog.getByRole('textbox', { name: ar ? 'مستوى الدورة' : 'Course level' })
  const save = dialog.getByRole('button', { name: ar ? 'حفظ' : 'Save', exact: true })

  await edit.click()
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('')
  await field.fill('2')
  await page.keyboard.press('Escape')
  await expect(edit).toBeFocused()
  expect(enrollments[0]).toEqual(original)

  await edit.click()
  await field.fill('2')
  await save.click()
  await expect(level).toHaveText('2')
  await page.reload()
  await openCourseStudent(page)
  await expect(level).toHaveText('2')
  expect(enrollments[0]).toEqual({ ...original, level: '2' })
  expect(enrollments[1].level).toBe('Advanced')
  expect(board.students[0].group).toBe('Roster level')

  await page.goto(`/?page=app&view=student&student=${studentId}&course=${courseA}`)
  await expect(page.locator('.student-detail-level bdi')).toHaveText('2')
  await page.goto(membershipUrl)
  await openCourseStudent(page)
  await edit.click()
  await field.clear()
  failNextAssignment()
  await save.click()
  const retry = page.getByRole('button', { name: ar ? 'إعادة المحاولة' : 'Retry', exact: true })
  await expect(retry).toBeVisible()
  await expect(level).toHaveText('2')
  await retry.click()
  await expect(level).toHaveText('—')
  await page.reload()
  await openCourseStudent(page)
  await expect(level).toHaveText('—')
  expect(enrollments[0]).toEqual(original)
})

test('a course level undo belongs to the grant that saved it', async ({ page }) => {
  const { enrollments } = await setupCourses(page)
  const writes: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname !== '/api/admin/enrollments/assignment') return
    const body = enrollmentAssignmentSchema.parse(request.postDataJSON())
    if (body.kind === 'level') writes.push(body.level)
  })
  await page.setViewportSize({ width: 380, height: 850 })
  await page.goto(`/?page=app&view=courses&courseView=students&course=${courseA}`)
  await openCourseStudent(page)
  const summary = courseStudentLevel(page)
  const undo = page.getByRole('button', { name: 'Undo', exact: true })
  async function saveLevel(value: string) {
    await page.getByRole('button', { name: 'Edit course level: Synthetic Student' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox', { name: 'Course level' }).fill(value)
    await dialog.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(summary).toHaveText(value)
    await expect(undo).toBeVisible()
  }
  await saveLevel('2')
  await undo.click()
  await expect(summary).toHaveText('—')
  expect(writes).toEqual(['2', ''])

  await saveLevel('3')
  // Another tab can replace the grant before this tab receives its storage event.
  await page.evaluate(() => {
    const grant = JSON.parse(localStorage.getItem('wartaq-local-grant') ?? 'null')
    if (!grant?.generation) throw new Error('Missing local grant')
    localStorage.setItem(
      'wartaq-local-grant',
      JSON.stringify({ ...grant, generation: crypto.randomUUID() }),
    )
  })
  await undo.click()
  await expect(undo).toBeHidden()
  await page.reload()
  await openCourseStudent(page)
  await expect(summary).toHaveText('3')
  expect(enrollments[0].level).toBe('3')
  expect(writes).toEqual(['2', '', '3'])
})

test('course roster modes focus the table and save a group across searches', async ({
  page,
}, testInfo) => {
  const { board, enrollments, assignments, failNextAssignment, holdNextAssignment, savedToast } =
    await setupCourses(page)
  const secondId = '40000000-0000-4000-8000-000000000003'
  enrollments.push({
    ...enrollments[0],
    id: secondId,
    studentId: secondStudentId,
    level: 'Individual B',
  })
  Object.assign(enrollments[0], { practical: 0, theory: 92, notes: 'Private feedback' })
  await page.goto(`/?page=app&view=courses&courseView=students&course=${courseA}`)
  const view = page.getByRole('combobox', { name: 'Student view' })
  const level = courseStudentLevel(page)
  const receipt = page.getByRole('checkbox', { name: 'Handbook received: Synthetic Student' })
  const teachers = page.getByRole('combobox', { name: 'Teacher for selected' })
  const apply = page.getByRole('button', { name: 'Apply to selected' })
  const search = page.getByRole('searchbox', { name: 'Find a student' })

  await expect(view).toHaveValue('all')
  await openCourseStudent(page)
  await expect(level).toHaveText('\u2014')
  if (testInfo.project.name !== 'mobile') {
    await expect(page.getByRole('columnheader', { name: 'Course level' })).toHaveCount(1)
    await expect(page.getByRole('columnheader', { name: 'Roster level' })).toHaveCount(0)
  }
  await expect(
    page.getByRole('button', { name: 'Edit course level: Synthetic Student' }),
  ).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Actions' })).toHaveCount(0)
  await view.selectOption('books')
  await openCourseStudent(page)
  if (testInfo.project.name !== 'mobile') await expect(level).toHaveCount(0)
  await receipt.click()
  await expect(savedToast).toHaveText('Saved')
  await page.reload()
  await expect(view).toHaveValue('books')
  await openCourseStudent(page)
  await expect(receipt).toBeChecked()

  await view.selectOption('groups')
  await openCourseStudent(page)
  if (testInfo.project.name !== 'mobile') await expect(receipt).toHaveCount(0)
  const selectStudent = page.getByRole('checkbox', { name: 'Select: Synthetic Student' })
  if (testInfo.project.name !== 'mobile')
    await expect(selectStudent.locator('..')).toHaveCSS('flex-direction', 'row')
  expect((await selectStudent.locator('..').boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await selectStudent.check()
  await search.fill('New')
  await expect(page.getByRole('checkbox', { name: 'Select: Synthetic Student' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Select visible' }).click()
  await expect(page.getByText('Selected: 2', { exact: true })).toBeVisible()
  await expect(apply).toBeDisabled()
  await teachers.selectOption({ label: 'Admin' })
  failNextAssignment()
  await apply.click()
  await expect(page.getByRole('alert')).toBeVisible()
  expect(enrollments.map((entry) => entry.teacherId)).toEqual([null, null, null])
  await apply.click()
  await expect(savedToast).toHaveText('Saved')
  expect(assignments.at(-1)).toMatchObject({
    kind: 'group',
    courseId: courseA,
    ids: expect.arrayContaining([enrollA, secondId]),
    teacherId,
  })
  expect(enrollments.map((entry) => entry.level)).toEqual(['', 'Advanced', 'Individual B'])

  await search.fill('')
  await page.reload()
  await expect(view).toHaveValue('groups')
  await openCourseStudent(page)
  await expect(level).toHaveText('\u2014')
  expect(enrollments[0]).toMatchObject({
    teacherId,
    practical: 0,
    theory: 92,
    notes: 'Private feedback',
    handbookReceived: true,
    level: '',
  })
  expect(enrollments[1]).toMatchObject({ level: 'Advanced', teacherId: null })

  const teacher = page.getByRole('combobox', { name: 'Teacher: Synthetic Student' })
  failNextAssignment()
  await teacher.selectOption('')
  await expect(page.getByRole('alert')).toBeVisible()
  expect(enrollments[0].teacherId).toBe(teacherId)
  await page.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect.poll(() => enrollments[0].teacherId).toBeNull()

  const release = holdNextAssignment()
  try {
    await teacher.selectOption(teacherId)
    await expect.poll(() => assignments.at(-1)?.teacherId).toBe(teacherId)
    await teacher.selectOption('')
  } finally {
    release()
  }
  await expect.poll(() => assignments.at(-1)?.teacherId).toBeNull()
  await expect(savedToast).toHaveText('Saved')
  await page.reload()
  await openCourseStudent(page)
  await expect(teacher).toHaveValue('')
  await expect(level).toHaveText('\u2014')

  Object.assign(board.students[1], {
    firstName: 'LongSyntheticGivenName',
    lastName: 'اسم عائلة طويل للاختبار',
    name: 'LongSyntheticGivenName اسم عائلة طويل للاختبار',
  })
  await page.reload()

  for (const language of ['en', 'ar']) {
    const ar = language === 'ar'
    if (ar) await clickAccountAction(page, 'العربية')
    const addStudent = page.getByRole('button', {
      name: ar ? 'إضافة طالب جديد إلى هذه الدورة' : 'Add new student to this course',
      exact: true,
    })
    const studentSearch = page.getByRole('searchbox', {
      name: ar ? 'البحث عن طالب' : 'Find a student',
    })
    await expect(addStudent).toHaveText('')
    await expect(addStudent.locator('svg')).toBeVisible()
    await expect(addStudent).toBeEnabled()
    for (const width of testInfo.project.name === 'mobile' ? [320, 390, 430] : [1440]) {
      await page.setViewportSize({ width, height: 844 })
      await expect
        .poll(async () => {
          const [addBox, searchBox] = await Promise.all([
            addStudent.boundingBox(),
            studentSearch.boundingBox(),
          ])
          if (!addBox || !searchBox) return null
          const gap = ar
            ? searchBox.x - addBox.x - addBox.width
            : addBox.x - searchBox.x - searchBox.width
          return [
            addBox.width,
            addBox.height,
            Math.round(gap * 100) / 100,
            Math.round((addBox.y + addBox.height - searchBox.y - searchBox.height) * 100) / 100,
          ]
        })
        .toEqual([44, 44, 8, 0])
      for (const mode of ['all', 'groups', 'books']) {
        await page
          .locator('select')
          .filter({ has: page.locator('option[value="groups"]') })
          .selectOption(mode)
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        )
        const table = page.locator('.course-students-table')
        if (width === 1440) {
          await expect(table).toBeVisible()
          for (const row of await table.locator('tbody tr').all()) {
            const tops = await row
              .locator('td')
              .evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().top))
            expect(new Set(tops).size).toBe(1)
          }
        } else {
          await expect(table).toBeHidden()
          await openCourseStudent(page)
          const roster = page.locator('.course-mobile-roster')
          await expect(roster).toBeVisible()
          await expect(roster.locator('.course-swipe-details:visible')).toHaveCount(1)
          expect(
            await roster.evaluate((element) => element.scrollWidth <= element.clientWidth),
          ).toBe(true)
          expect(
            (await courseStudentHeader(page, 'Synthetic Student').boundingBox())?.height,
          ).toBeGreaterThanOrEqual(44)
        }
        if (width === 320 || width === 1440)
          await page.screenshot({
            path: `.artifacts/verification/course-student-${mode}-${width}-${language}.png`,
          })
      }
    }
  }
})

test('missing scores uses the left side of the Grades controls', async ({ page }, testInfo) => {
  await setupCourses(page)
  const phone = testInfo.project.name === 'mobile'
  await page.setViewportSize({ width: phone ? 320 : 1750, height: 844 })
  await page.goto(`/?page=app&view=courses&courseView=grades&course=${courseA}`)

  for (const ar of [false, true]) {
    if (ar) await clickAccountAction(page, 'العربية')
    const filter = page.getByRole('button', {
      name: ar ? /إظهار الدرجات الناقصة/ : /Show missing scores/,
    })
    const save = page.getByRole('button', { name: ar ? 'حفظ الحدود' : 'Save thresholds' })
    const grades = page.getByRole('region', { name: ar ? 'درجات الدورة' : 'Course grades' })
    await expect(filter).toBeVisible()
    const filterBox = await filter.boundingBox()
    const saveBox = await save.boundingBox()
    const gradesBox = await grades.boundingBox()
    if (!filterBox || !saveBox || !gradesBox) throw new Error('Grades controls must be visible')
    expect(filterBox.x).toBeCloseTo(gradesBox.x, 0)
    expect(filterBox.height).toBeGreaterThanOrEqual(44)
    if (phone) {
      expect(filterBox.y).toBeGreaterThanOrEqual(saveBox.y + saveBox.height)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    } else {
      expect(filterBox.y + filterBox.height).toBeCloseTo(saveBox.y + saveBox.height, 0)
    }
    if (ar) {
      await page.screenshot({
        path: `.artifacts/verification/missing-scores-${testInfo.project.name}-ar.png`,
      })
    }
  }
})

test('grade drafts can be saved together or discarded', async ({ page }) => {
  const { enrollments } = await setupCourses(page)
  const secondEnrollmentId = '40000000-0000-4000-8000-000000000099'
  enrollments.push({
    ...enrollments[0],
    id: secondEnrollmentId,
    studentId: secondStudentId,
  })
  const savedPractical = () =>
    enrollments.find((entry) => entry.id === secondEnrollmentId)?.practical
  await page.goto(`/?page=app&view=courses&courseView=grades&course=${courseA}`)

  const firstScore = page.getByLabel('Theory: Synthetic Student')
  const secondScore = page.getByLabel('Practical: New Student')
  const grades = page.getByRole('region', { name: 'Course grades' })
  const firstRow = grades.getByRole('row').filter({ has: firstScore })
  const secondRow = grades.getByRole('row').filter({ has: secondScore })
  const firstSave = firstRow.getByRole('button', { name: 'Save grades' })
  const secondSave = secondRow.getByRole('button', { name: 'Save grades' })
  const saveAll = page.getByRole('button', { name: 'Save all changes (2)', exact: true })
  const discard = page.getByRole('button', { name: 'Discard edits' })
  const dirtyRows = grades.locator('tr[data-dirty="true"]')
  const warnsBeforeUnload = () =>
    page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    })

  await expect(firstSave).toBeDisabled()
  await expect(secondSave).toBeDisabled()
  await expect(discard).toHaveCount(0)
  await firstScore.fill('82')
  await expect(firstRow).toHaveAttribute('data-dirty', 'true')
  await expect(firstRow).toHaveCSS('outline-style', 'solid')
  await expect(firstSave).toBeEnabled()
  await expect(secondSave).toBeDisabled()
  await secondScore.fill('76')
  await expect(dirtyRows).toHaveCount(2)
  await expect(page.getByText('2 unsaved grade edits', { exact: true })).toBeVisible()
  await expect.poll(warnsBeforeUnload).toBe(true)
  await saveAll.click()
  await expect(dirtyRows).toHaveCount(0)
  await expect(discard).toHaveCount(0)
  await expect.poll(warnsBeforeUnload).toBe(false)
  await expect.poll(() => enrollments[0].theory).toBe(82)
  await expect.poll(savedPractical).toBe(76)

  await page.reload()
  await expect(firstScore).toHaveValue('82')
  await expect(secondScore).toHaveValue('76')
  await firstScore.fill('91')
  await secondScore.fill('')
  await expect(saveAll).toBeVisible()
  await discard.click()
  await expect(saveAll).toHaveCount(0)
  await expect(dirtyRows).toHaveCount(0)
  await expect(firstScore).toHaveValue('82')
  await expect(secondScore).toHaveValue('76')
  await expect(firstSave).toBeDisabled()
  await expect(secondSave).toBeDisabled()
  await expect.poll(warnsBeforeUnload).toBe(false)
  expect(enrollments[0].theory).toBe(82)
  expect(savedPractical()).toBe(76)

  const threshold = page.getByLabel('Minimum attendance %')
  const savedThreshold = await threshold.inputValue()
  await threshold.fill('50')
  await expect.poll(warnsBeforeUnload).toBe(true)
  await threshold.fill(savedThreshold)
  await expect.poll(warnsBeforeUnload).toBe(false)
})

test('grades, attendance, and withdrawal preserve course history', async ({ page }, testInfo) => {
  const { board, enrollments, events } = await setupCourses(page)
  enrollments[0].level = 'Intermediate'
  enrollments[1].level = 'Updated B'
  enrollments[1].teacherId = teacherId
  enrollments[1].teacherName = 'Admin'
  await page.goto(`/?page=app&view=courses&courseView=grades&course=${courseA}`)
  enrollments.push({
    ...enrollments[0],
    id: '40000000-0000-4000-8000-000000000099',
    studentId: secondStudentId,
    active: false,
  })
  await page.reload()
  const missingScores = page.getByRole('button', { name: /Show missing scores/ })
  await expect(missingScores).toBeVisible()
  await missingScores.click()
  await expect(missingScores).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('Theory: Synthetic Student')).toBeVisible()
  await expect(page.getByLabel('Theory: New Student')).toHaveCount(0)
  await missingScores.click()
  await expect(missingScores).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByLabel('Theory: New Student')).toBeVisible()
  enrollments.pop()
  await page.reload()
  const originalViewport = page.viewportSize()
  await page.setViewportSize({ width: 1440, height: 900 })
  const compactGradeRow = page.getByRole('row').filter({ hasText: 'Synthetic' })
  const overrideButton = recordActions(compactGradeRow)
  await expect(overrideButton).toBeVisible()
  await expect(page.getByText('Offline', { exact: true })).toHaveCount(0)
  await expect
    .poll(async () => {
      const [saveBounds, overrideBounds] = await Promise.all([
        compactGradeRow.getByRole('button', { name: 'Save grades' }).boundingBox(),
        overrideButton.boundingBox(),
      ])
      return saveBounds && overrideBounds ? overrideBounds.y - saveBounds.y : null
    })
    .toBe(0)
  await clickRecordAction(compactGradeRow, 'Override result')
  const dialog = page.getByRole('dialog', { name: /^(Override result|تعديل النتيجة)/ })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Save decision' })).toBeDisabled()
  await dialog.getByLabel('Decision note (required)').fill('   ')
  await expect(dialog.getByRole('button', { name: 'Save decision' })).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(overrideButton).toBeFocused()
  await clickRecordAction(compactGradeRow, 'Override result')
  const decisionRequests: string[] = []
  await page.route('**/api/admin/enrollments/decision', async (route) => {
    decisionRequests.push(route.request().postDataJSON().requestId)
    if (decisionRequests.length === 1) return route.fulfill({ status: 500 })
    return route.fallback()
  })
  await dialog.getByLabel('Decision note (required)').fill('Reviewed')
  await dialog.getByRole('button', { name: 'Save decision' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Could not save decision')
  await expect(dialog.getByLabel('Decision note (required)')).toHaveValue('Reviewed')
  await dialog.getByRole('button', { name: 'Save decision' }).click()
  await expect(dialog).toBeHidden()
  expect(decisionRequests[0]).toBe(decisionRequests[1])
  await expect(compactGradeRow).toContainText('Effective: Pass')
  await expect(compactGradeRow).toHaveCSS('background-color', 'rgb(234, 247, 237)')
  await expect(compactGradeRow.locator('span.grade-pass').filter({ hasText: /^Pass$/ })).toHaveCSS(
    'color',
    'rgb(23, 101, 44)',
  )
  await page.reload()
  await expect(compactGradeRow).toContainText('Effective: Pass')
  await clickRecordAction(compactGradeRow, 'Override result')
  await dialog.getByRole('combobox').selectOption('fail')
  await dialog.getByLabel('Decision note (required)').fill('Reviewed failure\nSecond line')
  await dialog.getByRole('button', { name: 'Save decision' }).click()
  await expect(compactGradeRow).toContainText('Effective: Fail')
  await expect(compactGradeRow).toHaveCSS('background-color', 'rgb(252, 238, 238)')
  await expect(compactGradeRow.locator('span.grade-fail')).toHaveCSS('color', 'rgb(161, 27, 27)')
  await clickRecordAction(compactGradeRow, 'Override result')
  await dialog.getByRole('combobox').selectOption('calculated')
  await dialog.getByLabel('Decision note (required)').fill('Restore')
  await dialog.getByRole('button', { name: 'Save decision' }).click()
  await clickRecordAction(compactGradeRow, 'Override result')
  const storedDecisions = enrollmentSchema.parse(enrollments[0]).gradeDecisions
  const requestCount = decisionRequests.length
  await dialog.getByText('Decision history').click()
  await expect(dialog).toContainText('Reviewed')
  await expect(dialog).toContainText('Restore')
  const history = dialog.locator('.decision-history')
  const decisions = history.locator('li')
  await expect(decisions).toHaveCount(3)
  await expect(decisions.nth(0)).toContainText('Calculated')
  await expect(decisions.nth(1)).toContainText('Fail')
  await expect(decisions.nth(1).locator('p')).toHaveText('Reviewed failure\nSecond line')
  await expect(decisions.nth(2)).toContainText('Pass')
  await expect(decisions.nth(2)).toContainText('Administrator name unavailable')
  await expect(decisions.nth(2)).not.toContainText('deleted-actor')
  await expect(decisions.nth(1).getByRole('link', { name: 'Other Admin' })).toHaveAttribute(
    'href',
    `?page=app&view=settings&account=${otherAdminId}`,
  )
  const time = decisions.first().locator('time')
  const timestamp = await time.getAttribute('datetime')
  expect(timestamp).toBeTruthy()
  const formatted = await time.evaluate((element) =>
    new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(element.getAttribute('datetime') ?? ''),
    ),
  )
  await expect(time).toHaveText(formatted)
  const actorLink = decisions.first().getByRole('link', { name: 'Updated Admin' })
  await expect(actorLink).toHaveAttribute('href', `?page=app&view=settings&account=${teacherId}`)
  await expect(decisions.first()).not.toContainText(teacherId)
  expect((await actorLink.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  await page.screenshot({
    path: `.artifacts/verification/admin-name-link-${testInfo.project.name}.png`,
  })
  board.accounts[0].profileName = '   '
  await actorLink.click()
  const viewedAdministrator = page.getByRole('main').getByText('Updated Admin', { exact: true })
  await expect(viewedAdministrator).toBeVisible()
  await expect(page.getByText('+12025550174')).toBeVisible()
  await expect(page.getByLabel('Role', { exact: true })).toHaveCount(0)
  await page.reload()
  await expect(viewedAdministrator).toBeVisible()
  await expect(page.getByText('+12025550174')).toBeVisible()
  await page.goBack()
  await clickRecordAction(compactGradeRow, 'Override result')
  await dialog.getByText('Decision history').click()
  const phoneFallback = dialog.getByRole('link', {
    name: '+12025550173',
  })
  await expect(phoneFallback).toHaveAttribute(
    'href',
    `?page=app&view=settings&account=${otherAdminId}`,
  )
  await phoneFallback.click()
  await expect(page.getByRole('textbox', { name: 'Sign-in phone number' })).toHaveValue(
    '+12025550173',
  )
  await expect(page.getByLabel('Role')).toBeVisible()
  await expectIconOnlyAction(
    page.getByRole('button', { name: 'Back to grades', exact: true }),
    'Back to grades',
    'arrow-left',
  )
  board.accounts[0].profileName = 'Other Admin'
  await page.goBack()
  await clickRecordAction(compactGradeRow, 'Override result')
  await dialog.getByText('Decision history').click()
  expect(enrollmentSchema.parse(enrollments[0]).gradeDecisions).toEqual(storedDecisions)
  expect(decisionRequests).toHaveLength(requestCount)
  await page.screenshot({
    path: `.artifacts/verification/decision-history-desktop-en-${testInfo.project.name}.png`,
  })
  const resultCell = compactGradeRow.locator('td[data-label="Result"]')
  await expect(compactGradeRow.locator('td').first()).toHaveCSS('vertical-align', 'top')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  const checkGradeOrder = async (theory: string, practical: string) => {
    const headers = page.locator('thead th')
    await expect(headers.nth(4)).toContainText(theory)
    await expect(headers.nth(5)).toContainText(practical)
    await expect(compactGradeRow.locator('td').nth(4)).toHaveAttribute('data-label', theory)
    await expect(compactGradeRow.locator('td').nth(5)).toHaveAttribute('data-label', practical)
  }
  const checkGradeSave = async (label: string) => {
    const button = compactGradeRow.getByRole('button', { name: label })
    await expect(button).toHaveAttribute('title', label)
    await expect(button.locator('svg')).toBeVisible()
    const bounds = await button.boundingBox()
    expect(bounds?.width).toBeGreaterThanOrEqual(44)
    expect(bounds?.height).toBeGreaterThanOrEqual(44)
  }
  await checkGradeSave('Save grades')
  await checkGradeOrder('Theory', 'Practical')
  expect(
    (await page.getByLabel('Practical: Synthetic Student').boundingBox())?.height,
  ).toBeGreaterThanOrEqual(44)
  await expect(page.getByLabel('Course performance note: Synthetic Student')).toBeVisible()
  expect(
    (await page.getByLabel('Course performance note: Synthetic Student').boundingBox())?.width,
  ).toBeGreaterThanOrEqual(192)
  await clickAccountAction(page, '\u0627\u0644\u0639\u0631\u0628\u064a\u0629')
  await checkGradeSave('حفظ الدرجات')
  await checkGradeOrder('نظري', 'عملي')
  await expect(
    page.getByLabel(
      '\u0645\u0644\u0627\u062d\u0638\u0629 \u0623\u062f\u0627\u0621 \u0627\u0644\u062f\u0648\u0631\u0629: Synthetic Student',
    ),
  ).toBeVisible()
  await page.setViewportSize({ width: 320, height: 844 })
  await checkGradeSave('حفظ الدرجات')
  await checkGradeOrder('نظري', 'عملي')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const arabicOverride = recordActions(compactGradeRow)
  const mobileSaveBounds = await compactGradeRow
    .getByRole('button', { name: 'حفظ الدرجات' })
    .boundingBox()
  const mobileOverrideBounds = await arabicOverride.boundingBox()
  expect(mobileOverrideBounds?.y).toBe(mobileSaveBounds?.y)
  await clickRecordAction(compactGradeRow, 'تعديل النتيجة')
  await expect(dialog).toBeVisible()
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await dialog.locator('.decision-history > summary').click()
  await expect(dialog.locator('.decision-history li')).toHaveCount(3)
  await expect(dialog.getByRole('link', { name: 'Updated Admin' })).toBeVisible()
  const arabicTime = dialog.locator('.decision-history time').first()
  const arabicFormatted = await arabicTime.evaluate((element) =>
    new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(element.getAttribute('datetime') ?? ''),
    ),
  )
  await expect(arabicTime).toHaveText(arabicFormatted)
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await page.screenshot({
    path: `.artifacts/verification/admin-name-link-320-ar-dark-${testInfo.project.name}.png`,
  })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await dialog.getByRole('button', { name: 'إلغاء' }).click()
  await expect(arabicOverride).toBeFocused()
  await clickAccountAction(page, 'English')
  await checkGradeSave('Save grades')
  await checkGradeOrder('Theory', 'Practical')
  await clickRecordAction(compactGradeRow, 'Override result')
  await dialog.getByLabel('Decision note (required)').fill('x'.repeat(300))
  await dialog.getByRole('button', { name: 'Save decision' }).click()
  await clickRecordAction(compactGradeRow, 'Override result')
  await dialog.getByText('Decision history').click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect(dialog.locator('.decision-history li').first().locator('p')).toHaveText(
    'x'.repeat(300),
  )
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 })
    for (const theme of ['light', 'dark']) {
      await page.evaluate(
        (value) => document.documentElement.setAttribute('data-theme', value),
        theme,
      )
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      )
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      )
    }
  }
  expect(await resultCell.evaluate((cell) => cell.scrollWidth <= cell.clientWidth)).toBe(true)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await clickAccountAction(page, '\u0627\u0644\u0639\u0631\u0628\u064a\u0629')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await clickAccountAction(page, 'English')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  for (const width of [390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await clickAccountAction(page, '\u0627\u0644\u0639\u0631\u0628\u064a\u0629')
    await expect(
      page.getByLabel(
        '\u0645\u0644\u0627\u062d\u0638\u0629 \u0623\u062f\u0627\u0621 \u0627\u0644\u062f\u0648\u0631\u0629: Synthetic Student',
      ),
    ).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await clickAccountAction(page, 'English')
  }
  if (originalViewport) await page.setViewportSize(originalViewport)
  await clickRecordAction(compactGradeRow, 'Override result')
  await dialog.getByRole('combobox').selectOption('calculated')
  await dialog.getByLabel('Decision note (required)').fill('Resume calculated grading')
  await dialog.getByRole('button', { name: 'Save decision' }).click()
  await expect(page.getByRole('button', { name: 'Close course' })).toBeDisabled()
  await expect(page.getByText('Unavailable', { exact: true })).toBeVisible()
  await page.getByLabel('Minimum attendance %').fill('60')
  await page.getByRole('button', { name: 'Save thresholds' }).click()
  await expect(page.getByLabel('Minimum attendance %')).toHaveValue('60')
  await page.getByLabel('Practical: Synthetic Student').fill('0')
  await page.getByLabel('Theory: Synthetic Student').fill('100')
  await page
    .getByLabel('Course performance note: Synthetic Student')
    .fill('First line\nSecond line')
  await page
    .getByRole('row')
    .filter({ hasText: 'Synthetic' })
    .getByRole('button', { name: 'Save grades' })
    .click()
  await expect.poll(() => enrollments[0].theory).toBe(100)
  expect(enrollments[0]).toMatchObject({
    level: 'Intermediate',
    active: true,
    practical: 0,
    theory: 100,
  })
  await page.reload()
  await expect(page.getByLabel('Course performance note: Synthetic Student')).toHaveValue(
    'First line\nSecond line',
  )
  await page.getByLabel('Course performance note: Synthetic Student').fill('')
  await compactGradeRow.getByRole('button', { name: 'Save grades' }).click()
  await expect.poll(() => enrollments[0].notes).toBe('')
  await page.reload()
  await expect(page.getByLabel('Course performance note: Synthetic Student')).toHaveValue('')
  await expect(page.getByLabel('Practical: Synthetic Student')).toHaveValue('0')
  await page.goBack()
  await page.goForward()
  await expect(page.getByLabel('Theory: Synthetic Student')).toHaveValue('100')
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({
    path: `.artifacts/verification/courses-${testInfo.project.name}-en.png`,
    fullPage: true,
  })
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await makeCurrent(page, 'Course A')
  const date = await page.getByLabel('Session date').inputValue()
  events.push({
    id: '50000000-0000-4000-8000-000000000001',
    actor: 'Admin',
    clientTime: new Date().toISOString(),
    receivedAt: '',
    payload: { kind: 'attendance', studentId, enrollmentId: enrollA, date, status: 'late' },
  })
  await page.reload()
  await expect(
    page.getByLabel('Attendance for Synthetic Student').getByRole('button', { pressed: true }),
  ).toHaveAccessibleName('present')
  const historyHeading = page.getByRole('heading', { name: 'History & corrections' })
  await expect(page.locator('.workspace-rail nav').getByText(/History/)).toHaveCount(0)
  await clickAccountAction(page, 'Settings')
  const historySection = page
    .getByRole('navigation', { name: 'Settings directory' })
    .getByRole('link', { name: 'History & corrections', exact: true })
  await historySection.click()
  await expect(historyHeading).toBeVisible()
  await expect(historySection).toHaveCount(0)
  await expect(page).toHaveURL(/view=history/)
  await expect(page).toHaveURL(new RegExp(`course=${courseA}`))
  await page.reload()
  await expect(historyHeading).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`course=${courseA}`))
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await expect(historySection).toBeVisible()
  await page.goForward()
  await expect(historyHeading).toBeVisible()
  const legacyRecord = page.locator('li').filter({ hasText: 'Synthetic Student' })
  await expect(legacyRecord).toContainText('present')
  await clickRecordAction(legacyRecord, 'Record details')
  await expect(legacyRecord.locator('pre')).toContainText('"status": "late"')
  await clickRecordAction(legacyRecord, 'Record details')
  await expect(legacyRecord.locator('pre')).toBeHidden()
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await makeCurrent(page, 'Course B')
  const attendanceGroup = page
    .getByRole('region', { name: 'Attendance list' })
    .locator('tbody')
    .filter({ has: page.getByRole('button', { name: 'Synthetic Student', exact: true }) })
  await expect(attendanceGroup.locator('.attendance-teacher-heading bdi').first()).toHaveText(
    'Admin',
  )
  const courseBPresent = page
    .getByLabel('Attendance for Synthetic Student')
    .getByRole('button', { name: 'present', exact: true })
  await expect(courseBPresent).toHaveAttribute('aria-pressed', 'false')
  await courseBPresent.click()
  await expect(courseBPresent).toHaveAttribute('aria-pressed', 'true')
  await expect
    .poll(() => events[1]?.payload)
    .toMatchObject({
      kind: 'attendance',
      studentId,
      enrollmentId: enrollB,
      date,
      status: 'present',
    })
  await courseBPresent.click()
  await expect(courseBPresent).toHaveAttribute('aria-pressed', 'false')
  await expect
    .poll(() => events[2]?.payload)
    .toMatchObject({ kind: 'attendance', studentId, enrollmentId: enrollB, date, status: null })
  await makeCurrent(page, 'Course A')
  await expect(
    page.getByLabel('Attendance for Synthetic Student').getByRole('button', { pressed: true }),
  ).toHaveAccessibleName('present')
  await page.getByRole('button', { name: 'Courses', exact: true }).click()
  const courseRow = page.getByRole('row').filter({ hasText: 'Course A' })
  const edit = courseRow.getByRole('button', { name: 'Edit', exact: true })
  const sections = page.getByRole('navigation', { name: 'Course sections' })
  const nameTab = sections.getByRole('link', { name: 'Course name', exact: true })
  const allCourses = page.getByRole('button', { name: 'All courses', exact: true })
  await edit.click()
  await nameTab.click()
  await page.getByRole('button', { name: 'Close course', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Reopen course', exact: true })).toBeVisible()
  await allCourses.click()
  await expect(courseRow).toContainText('Closed')
  await page.reload()
  await expect(courseRow).toContainText('Closed')
  await edit.click()
  await sections.getByRole('link', { name: 'Course history' }).click()
  await expect(page).toHaveURL(/courseView=history/)
  await expect(page.getByRole('status').filter({ hasText: 'This course is closed' })).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`course=${courseA}`))
  await expect(
    page.locator('li').filter({ hasText: 'Synthetic Student' }).filter({ hasText: 'present' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await expect(page.getByLabel('Attendance for Synthetic Student')).toHaveCount(0)
  await page.getByRole('button', { name: 'Courses', exact: true }).click()
  await edit.click()
  await nameTab.click()
  await page.getByRole('button', { name: 'Reopen course', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Close course', exact: true })).toBeVisible()
  await sections.getByRole('link', { name: 'Course grades' }).click()
  await expect(page.getByLabel('Practical: Synthetic Student')).toHaveValue('0')
  await expect(page.getByLabel('Theory: Synthetic Student')).toHaveValue('100')
  const gradeRow = page.getByRole('row').filter({ hasText: 'Synthetic' })
  const calculatedResult = gradeRow
    .locator('td[data-label="Result"], td[data-label="النتيجة"]')
    .locator('div > span')
    .first()
  await expect(gradeRow).toContainText('100.0%')
  await expect(calculatedResult).toHaveText('Fail')
  await expect(gradeRow).not.toContainText('Practical grade below passing')
  await expect(gradeRow).not.toContainText('Insufficient attendance')
  await expect(gradeRow).toHaveCSS('background-color', 'rgb(252, 238, 238)')
  await expect(page.getByLabel('Practical: Synthetic Student')).toHaveCSS(
    'color',
    'rgb(161, 27, 27)',
  )
  await expect(page.getByLabel('Theory: Synthetic Student')).toHaveCSS('color', 'rgb(23, 101, 44)')
  await page.getByLabel('Practical: Synthetic Student').fill('80')
  await expect(calculatedResult).toHaveText('Pending')
  await expect(gradeRow).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(page.getByLabel('Practical: Synthetic Student')).not.toHaveCSS(
    'color',
    'rgb(23, 101, 44)',
  )
  await expect(gradeRow).not.toContainText('Practical grade below passing')
  await expect(page.getByRole('button', { name: 'Close course' })).toBeDisabled()
  await page.getByLabel('Practical: Synthetic Student').fill('101')
  await expect(page.getByLabel('Practical: Synthetic Student')).not.toHaveCSS(
    'color',
    'rgb(23, 101, 44)',
  )
  await page.getByLabel('Practical: Synthetic Student').fill('80')
  let releaseGradeSave = () => {}
  const heldGradeSave = new Promise<void>((resolve) => {
    releaseGradeSave = resolve
  })
  await page.route(
    '**/api/admin/enrollments/grades',
    async (route) => {
      await heldGradeSave
      await route.fallback()
    },
    { times: 1 },
  )
  await gradeRow.getByRole('button', { name: 'Save grades' }).click()
  await expect(calculatedResult).toHaveText('Pending')
  releaseGradeSave()
  await expect(calculatedResult).toHaveText('Pass')
  await expect.poll(() => enrollments[0].practical).toBe(80)
  events.push({
    id: '50000000-0000-4000-8000-000000000002',
    actor: 'Admin',
    clientTime: new Date().toISOString(),
    receivedAt: '',
    payload: {
      kind: 'attendance',
      studentId,
      enrollmentId: enrollA,
      date: '2026-01-01',
      status: 'absent',
    },
  })
  await page.reload()
  await expect(gradeRow).toContainText('50.0%')
  await expect(calculatedResult).toHaveText('Fail')
  await expect(gradeRow).not.toContainText('Insufficient attendance')
  await expect(gradeRow).not.toContainText('Practical grade below passing')
  await expect(gradeRow.getByText('50.0%')).toHaveCSS('color', 'rgb(161, 27, 27)')
  await clickRecordAction(gradeRow, 'Override result')
  await dialog.getByRole('combobox').selectOption('pass')
  await dialog.getByLabel('Decision note (required)').fill('Attendance reviewed')
  await dialog.getByRole('button', { name: 'Save decision' }).click()
  await expect(gradeRow).toContainText('Calculated: Fail')
  await expect(gradeRow).toContainText('Effective: Pass')
  await expect(gradeRow).toHaveCSS('background-color', 'rgb(234, 247, 237)')
  await expect(gradeRow.getByText('50.0%')).toHaveCSS('color', 'rgb(161, 27, 27)')
  await expect(gradeRow).not.toContainText('Insufficient attendance')
  await clickAccountAction(page, 'Dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await clickRecordAction(gradeRow, 'Override result')
  await expect(dialog).toHaveCSS('background-color', 'rgb(45, 48, 50)')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(gradeRow).toHaveCSS('background-color', 'rgb(38, 56, 45)')
  await expect(gradeRow.getByText('50.0%')).toHaveCSS('color', 'rgb(255, 193, 197)')
  await expect(page.getByLabel('Practical: Synthetic Student')).toHaveCSS(
    'color',
    'rgb(181, 239, 210)',
  )
  await page.screenshot({
    path: `.artifacts/verification/grade-pass-dark-${testInfo.project.name}.png`,
    fullPage: true,
  })
  await clickRecordAction(gradeRow, 'Override result')
  await dialog.getByRole('combobox').selectOption('calculated')
  await dialog.getByLabel('Decision note (required)').fill('Restore calculated attendance')
  await dialog.getByRole('button', { name: 'Save decision' }).click()
  await expect(gradeRow).toHaveCSS('background-color', 'rgb(62, 41, 45)')
  await clickAccountAction(page, 'العربية')
  await page.setViewportSize({ width: 320, height: 844 })
  await expect(gradeRow).not.toContainText('الحضور أقل من الحد الأدنى')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({
    path: `.artifacts/verification/grade-fail-dark-${testInfo.project.name}-ar.png`,
    fullPage: true,
  })
  await clickAccountAction(page, 'English')
  if (originalViewport) await page.setViewportSize(originalViewport)
  await clickAccountAction(page, 'Light')
  await expect(gradeRow).toHaveCSS('background-color', 'rgb(252, 238, 238)')
  await page.getByLabel('Practical: Synthetic Student').fill('0')
  await page.getByLabel('Theory: Synthetic Student').fill('0')
  await gradeRow.getByRole('button', { name: 'Save grades' }).click()
  await expect(gradeRow).not.toContainText('Insufficient attendance')
  await expect(gradeRow).not.toContainText('Practical grade below passing')
  await expect(gradeRow).not.toContainText('Theory grade below passing')
  await page.screenshot({
    path: `.artifacts/verification/grade-failure-${testInfo.project.name}-en.png`,
    fullPage: true,
  })
  await clickAccountAction(page, 'العربية')
  await expect(gradeRow).not.toContainText('الحضور أقل من الحد الأدنى')
  await expect(gradeRow).not.toContainText('الدرجة العملية أقل من حد النجاح')
  await expect(gradeRow).not.toContainText('الدرجة النظرية أقل من حد النجاح')
  await page.setViewportSize({ width: 320, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({
    path: `.artifacts/verification/grade-failure-${testInfo.project.name}-ar.png`,
    fullPage: true,
  })
  await clickAccountAction(page, 'English')
  await page.getByLabel('Practical: Synthetic Student').fill('80')
  await page.getByLabel('Theory: Synthetic Student').fill('80')
  await gradeRow.getByRole('button', { name: 'Save grades' }).click()
  await page.getByLabel('Minimum attendance %').fill('50')
  await expect(calculatedResult).toHaveText('Pending')
  await expect(gradeRow).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(gradeRow.getByText('50.0%')).not.toHaveCSS('color', 'rgb(161, 27, 27)')
  await expect(page.getByLabel('Practical: Synthetic Student')).not.toHaveCSS(
    'color',
    'rgb(23, 101, 44)',
  )
  await page.getByRole('button', { name: 'Save thresholds' }).click()
  await expect(calculatedResult).toHaveText('Pass')
  await expect(gradeRow).toHaveCSS('background-color', 'rgb(234, 247, 237)')
  await expect(gradeRow.locator('span.grade-pass').filter({ hasText: /^Pass$/ })).toHaveCSS(
    'color',
    'rgb(23, 101, 44)',
  )
  await expect(gradeRow.getByText('50.0%')).toHaveCSS('color', 'rgb(23, 101, 44)')
  await expect(page.getByLabel('Practical: Synthetic Student')).toHaveCSS(
    'color',
    'rgb(23, 101, 44)',
  )
  await page.getByLabel('Course performance note: Synthetic Student').fill('Draft note')
  await expect(calculatedResult).toHaveText('Pending')
  await expect(gradeRow).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await page.getByLabel('Course performance note: Synthetic Student').fill('')
  await expect(calculatedResult).toHaveText('Pass')
  await clickAccountAction(page, 'العربية')
  await expect(page.getByLabel('الحد الأدنى للحضور %')).toHaveValue('50')
  await expect(calculatedResult).toHaveText('ناجح')
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    const grades = page.getByRole('region', { name: 'درجات الدورة' })
    const bounds = await grades.evaluate((element) => ({
      scroll: element.scrollWidth,
      visible: element.clientWidth,
      table: element.querySelector('table')?.getBoundingClientRect().width ?? 0,
    }))
    expect(bounds.table).toBeLessThanOrEqual(bounds.visible + 1)
    expect(bounds.scroll).toBeLessThanOrEqual(bounds.visible + 1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.screenshot({
    path: `.artifacts/verification/grades-${testInfo.project.name}-ar.png`,
    fullPage: true,
  })
  await clickAccountAction(page, 'English')
  await page.getByRole('button', { name: 'Close course', exact: true }).click()
  await expect(
    page.getByRole('status', { exact: false }).filter({ hasText: 'Course closed' }),
  ).toBeVisible()
  await page.reload()
  await expect(page.getByText('Course closed', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Courses', exact: true }).click()
  await expect(courseRow).toContainText('Closed')
  await edit.click()
  await nameTab.click()
  await page.getByRole('button', { name: 'Reopen course', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Close course', exact: true })).toBeVisible()
  await allCourses.click()
  await expect(courseRow).toContainText('Open')
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await makeCurrent(page, 'Course A')
  await expect(page.getByLabel('Attendance for Synthetic Student')).toBeVisible()
  await page.getByRole('button', { name: 'Courses', exact: true }).click()
  await edit.click()
  await openCourseStudent(page)
  await page.getByRole('switch', { name: 'Enrolled: Synthetic Student' }).click()
  await expect.poll(() => enrollments[0].active).toBe(false)
  await clickAccountAction(page, 'Settings')
  await page
    .getByRole('navigation', { name: 'Settings directory' })
    .getByRole('link', { name: 'History & corrections', exact: true })
    .click()
  const presentRecord = page
    .locator('li')
    .filter({ hasText: 'Synthetic Student' })
    .filter({ hasText: 'present' })
  await expect(presentRecord).toBeVisible()
  await clickRecordAction(presentRecord, 'Undo')
  await page.getByLabel('Reason').fill('Correct historical attendance')
  await page.getByRole('button', { name: 'Append correction' }).click()
  await expect(presentRecord).toContainText('Undone')
  expect(events.at(-1)).toMatchObject({
    payload: { kind: 'reversal', targetId: '50000000-0000-4000-8000-000000000001' },
  })
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await expect(page.getByLabel('Attendance for Synthetic Student')).toHaveCount(0)
  if (testInfo.project.name === 'mobile') {
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 844 })
      const navigation = page.locator('.workspace-rail nav')
      const buttons = await navigation.locator('button').evaluateAll((elements) =>
        elements.map((element) => {
          const bounds = element.getBoundingClientRect()
          return { top: bounds.top, width: bounds.width }
        }),
      )
      expect(new Set(buttons.map((button) => button.top)).size).toBe(1)
      expect(buttons.every((button) => button.width >= 44)).toBe(true)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true)
    }
  }
  await page.screenshot({
    path: `.artifacts/verification/courses-${testInfo.project.name}-ar.png`,
    fullPage: true,
  })
})

test('student lists use the complete register and course attendance uses enrollment', async ({
  page,
}, testInfo) => {
  const teacher = {
    role: 'administrator',
    id: teacherId,
    name: 'Synthetic Admin',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const students = [
    { kind: 'student', studentId, name: 'Current Student', group: 'Current', active: true },
    {
      kind: 'student',
      studentId: secondStudentId,
      name: 'Historical Student',
      group: 'History',
      active: false,
    },
    {
      kind: 'student',
      studentId: '20000000-0000-4000-8000-000000000003',
      name: 'Unassigned Historical',
      group: '',
      active: false,
    },
  ]
  const courses = [
    { id: courseA, name: 'Synthetic Course', open: true },
    { id: courseB, name: 'Closed Course', open: false },
    { id: '30000000-0000-4000-8000-000000000003', name: 'Third Course', open: true },
    { id: '30000000-0000-4000-8000-000000000004', name: 'Fourth Course', open: true },
    { id: '30000000-0000-4000-8000-000000000005', name: 'Withdrawn Course', open: true },
  ]
  const enrollments: input<typeof enrollmentSchema>[] = [
    {
      id: enrollA,
      courseId: courseA,
      studentId,
      level: 'Course level',
      active: true,
      practical: null,
      theory: null,
      gradeDecisions: [],
    },
  ]
  for (const [index, course] of courses.entries()) {
    enrollments.push({
      id: `40000000-0000-4000-8000-00000000001${index}`,
      courseId: course.id,
      studentId: secondStudentId,
      level: 'Historical level',
      active: index < 4,
      practical: index === 0 ? 0 : null,
      theory: index === 0 ? 90 : null,
      gradeDecisions:
        index === 1
          ? [
              {
                requestId: '60000000-0000-4000-8000-000000000001',
                result: 'pass',
                note: 'Synthetic decision',
                actor: 'admin',
                at: '2026-01-01T00:00:00.000Z',
              },
            ]
          : [],
    })
  }
  const historyEvents = [
    {
      id: '50000000-0000-4000-8000-000000000011',
      actor: 'Admin',
      clientTime: '2026-01-01T00:00:00.000Z',
      receivedAt: '',
      payload: {
        kind: 'attendance',
        studentId: secondStudentId,
        enrollmentId: '40000000-0000-4000-8000-000000000010',
        date: '2026-01-01',
        status: 'late',
      },
    },
    {
      id: '50000000-0000-4000-8000-000000000012',
      actor: 'Admin',
      clientTime: '2026-01-02T00:00:00.000Z',
      receivedAt: '',
      payload: {
        kind: 'attendance',
        studentId: secondStudentId,
        enrollmentId: '40000000-0000-4000-8000-000000000011',
        date: '2026-01-02',
        status: 'absent',
      },
    },
    {
      id: '50000000-0000-4000-8000-000000000013',
      actor: 'Admin',
      clientTime: '2026-01-03T00:00:00.000Z',
      receivedAt: '',
      payload: {
        kind: 'attendance',
        studentId: secondStudentId,
        date: '2026-01-01',
        status: 'excused',
      },
    },
    {
      id: '50000000-0000-4000-8000-000000000014',
      actor: 'Admin',
      clientTime: '2026-01-04T00:00:00.000Z',
      receivedAt: '',
      payload: {
        kind: 'reversal',
        targetId: '50000000-0000-4000-8000-000000000012',
        reason: 'Correction',
      },
    },
  ]
  await page.route('**/api/auth/**', (route) =>
    route.fulfill({
      json: {
        user: { id: teacherId, name: teacher.name, email: 'synthetic@example.test' },
        session: {
          id: 'synthetic',
          userId: teacherId,
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        },
      },
    }),
  )
  await page.route('**/api/**', (route) =>
    new URL(route.request().url()).pathname.startsWith('/api/auth/')
      ? route.fallback()
      : route.fulfill({
          json:
            new URL(route.request().url()).pathname === '/api/me'
              ? { account: teacher }
              : new URL(route.request().url()).pathname === '/api/admin'
                ? { accounts: [], teachers: [], students: [] }
                : { teacher, students, courses, enrollments, events: historyEvents },
        }),
  )
  await page.goto('/?page=app&tab=roster')
  const rows = page.locator('.roster-table tbody tr'),
    count = page.locator('.workspace-count strong')
  await expect(rows).toHaveCount(3)
  await expect(page.locator('.workspace-course-name')).toHaveText('All students')
  await page.locator('.workspace-course-switcher summary').click()
  await expect(
    page
      .locator('.workspace-course-menu')
      .getByRole('button', { name: 'All students', exact: true }),
  ).toBeVisible()
  await page.locator('.workspace-course-switcher summary').click()
  const historical = rows.filter({ hasText: 'Historical Student' })
  const unassigned = rows.filter({ hasText: 'Unassigned Historical' })
  await expect(unassigned.locator('td[data-label="Courses"]')).toHaveText('None')
  await expect(unassigned.locator('td[data-label="Attendance"]')).toHaveText('Not recorded')
  await expect(historical.locator('td[data-label="Attendance"]')).toContainText('50.0%')
  await expect(historical.locator('td[data-label="Attendance"]')).toContainText(
    'Recorded sessions: 2',
  )
  await historical.getByRole('button', { name: 'Open student' }).click()
  const detail = page.locator('.student-details')
  await expect(detail.getByText('Not provided')).toBeVisible()
  await expect(
    detail.getByText('Recorded sessions', { exact: true }).locator('..').locator('dd'),
  ).toHaveText('2')
  await expect(
    detail.locator('.student-detail-totals').getByText('50.0%', { exact: true }),
  ).toBeVisible()
  await expect(detail.getByRole('button', { name: 'Take attendance' })).toHaveCount(0)
  const results = detail.locator('.student-course-results')
  const firstResult = results.locator('tbody tr').filter({ hasText: 'Synthetic Course' })
  await expect(firstResult.locator('td[data-label="Theory"]')).toHaveText('90')
  await expect(firstResult.locator('td[data-label="Practical"]')).toHaveText('0')
  await expect(firstResult.locator('td[data-label="Attendance rate"]')).toHaveText('100.0%')
  await expect(firstResult.locator('td[data-label="Result"]')).toHaveText('Fail')
  const closedResult = results.locator('tbody tr').filter({ hasText: 'Closed Course' })
  await expect(closedResult).toContainText('Closed')
  await expect(closedResult.locator('td[data-label="Practical"]')).toHaveText('—')
  await expect(closedResult.locator('td[data-label="Attendance rate"]')).toHaveText('—')
  await expect(closedResult.locator('td[data-label="Result"]')).toHaveText('Pass')
  await expect(results.locator('tbody tr').filter({ hasText: 'Withdrawn Course' })).toContainText(
    'Withdrawn',
  )
  await expect(results.locator('tbody tr').filter({ hasText: 'Withdrawn Course' })).toContainText(
    'Pending',
  )
  const history = detail.locator('.student-details-history details')
  await expect(history).not.toHaveAttribute('open', '')
  await history.locator('summary').click()
  const calendar = detail.getByRole('region', { name: 'Attendance history' })
  const grid = calendar.getByRole('table')
  const recordedDay = grid.getByRole('button').filter({
    has: page.locator('time[datetime="2026-01-01"]'),
  })
  const selectedDay = calendar.getByRole('region')
  await expect(grid.getByRole('button')).toHaveCount(1)
  await expect(calendar.getByRole('radiogroup')).toHaveCount(0)
  await expect(recordedDay.locator('time')).toHaveAttribute('datetime', '2026-01-01')
  await expect(recordedDay).toHaveAccessibleName(/Present.*Excused/)
  const marks = selectedDay.getByRole('listitem')
  await expect(marks).toHaveCount(2)
  await expect(marks.filter({ hasText: 'Synthetic Course' }).getByText('Present')).toBeVisible()
  await expect(marks.filter({ hasText: 'No course' }).getByText('Excused')).toBeVisible()
  const correctedDate = grid
    .locator('td')
    .filter({ has: page.locator('time[datetime="2026-01-02"]') })
  await expect(correctedDate).toBeVisible()
  await expect(correctedDate.getByRole('button')).toHaveCount(0)
  await page.reload()
  await expect(
    detail.locator('.student-detail-totals').getByText('50.0%', { exact: true }),
  ).toBeVisible()
  await selectCourse(page, 'Synthetic Course')
  await expect(
    detail.getByText('Recorded sessions', { exact: true }).locator('..').locator('dd'),
  ).toHaveText('1')
  await expect(
    detail.locator('.student-detail-totals').getByText('100.0%', { exact: true }),
  ).toBeVisible()
  await expect(history).toHaveAttribute('open', '')
  await expect(calendar.getByRole('radio', { name: 'Present' })).toBeChecked()
  await expect(recordedDay).toHaveAccessibleName(/Present/)
  await page.goBack()
  await expect(
    detail.locator('.student-detail-totals').getByText('50.0%', { exact: true }),
  ).toBeVisible()
  await page.goBack()
  await expect(historical).toBeVisible()
  await page.goto(`/?page=app&view=student&tab=roster&student=${secondStudentId}&course=${courseB}`)
  await expect(history.locator('summary')).toBeVisible()
  await expect(history).not.toHaveAttribute('open', '')
  await history.locator('summary').click()
  await expect(calendar.getByText('No attendance records', { exact: true })).toBeVisible()
  await page.goBack()
  await page.goto('/?page=app&view=student&tab=roster&student=20000000-0000-4000-8000-000000000099')
  await expect(page.getByText('Student unavailable')).toBeVisible()
  await expect(page.locator('.student-details')).toHaveCount(0)
  await page.goBack()
  await unassigned.getByRole('button', { name: 'Open student' }).click()
  await page.locator('.student-details details summary').click()
  await expect(page.locator('.student-details').getByText('No attendance records')).toBeVisible()
  await page.goBack()

  if (testInfo.project.name === 'chromium') {
    await page.setViewportSize({ width: 1200, height: 800 })
    for (const name of ['Synthetic Course', 'Closed Course', 'Third Course', 'Fourth Course'])
      await expect(
        historical.locator('.roster-courses-desktop').getByText(name, { exact: true }),
      ).toBeVisible()
    await expect(historical).not.toContainText('Withdrawn Course')
  }
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    const disclosure = historical.locator('.roster-courses-mobile')
    if (!(await disclosure.evaluate((element) => element.hasAttribute('open'))))
      await disclosure.locator('summary').click()
    for (const name of ['Synthetic Course', 'Closed Course', 'Third Course', 'Fourth Course'])
      await expect(disclosure.getByText(name, { exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await expect(count).toHaveText('3')
  await expect(page.getByRole('img', { name: 'Inactive', exact: true })).toHaveCount(0)
  await page.getByLabel('Find a student').fill('Historical')
  await expect(rows).toHaveCount(2)
  await page.getByLabel('Find a student').fill('')
  await page.getByRole('combobox', { name: 'Group', exact: true }).selectOption('History')
  await expect(rows).toHaveCount(1)
  await page.getByRole('combobox', { name: 'Group', exact: true }).selectOption('')
  await page.reload()
  await expect(rows).toHaveCount(3)
  await selectCourse(page, 'Synthetic Course')
  await expect(rows).toHaveCount(2)
  await expect(count).toHaveText('2')
  await page.getByRole('button', { name: 'Attendance', exact: true }).click()
  await expect(page.getByLabel('Attendance for Historical Student')).toBeVisible()
  await expect(page.getByLabel('Attendance for Unassigned Historical')).toHaveCount(0)
  await page.getByRole('button', { name: 'Students', exact: true }).click()
  await selectCourse(page, 'All students')
  await expect(rows).toHaveCount(3)
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click()
  await expect(count).toHaveText('3')
  await page.getByRole('button', { name: 'Students', exact: true }).click()
  await selectCourse(page, 'All students')
  await expect(rows).toHaveCount(3)
  await clickAccountAction(page, 'العربية')
  await expect(
    page.locator('thead th > button.table-sort, thead th:not(:has(button.table-sort))'),
  ).toHaveText([
    'الاسم الأول',
    'اسم العائلة',
    'رقم الهاتف',
    'الحضور',
    'المستوى',
    'سنة الميلاد',
    'الدورات',
    'الإجراءات',
  ])
  await historical.getByRole('button', { name: 'فتح الطالب' }).click()
  await expect(page.getByRole('heading', { name: 'معلومات الطالب' })).toBeVisible()
  await expect(page.locator('.student-details').getByText('غير متوفر')).toBeVisible()
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.goBack()
  await expect(page.getByRole('img', { name: 'غير نشط', exact: true })).toHaveCount(0)
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    const disclosure = historical.locator('.roster-courses-mobile')
    if (!(await disclosure.evaluate((element) => element.hasAttribute('open'))))
      await disclosure.locator('summary').click()
    for (const name of ['Synthetic Course', 'Closed Course', 'Third Course', 'Fourth Course'])
      await expect(disclosure.getByText(name, { exact: true })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await mkdir('.artifacts/verification', { recursive: true })
  await page.screenshot({
    path: `.artifacts/verification/full-register-${testInfo.project.name}-ar.png`,
    fullPage: false,
  })
  await expect(page.locator('.workspace-rail nav').getByText('السجل')).toHaveCount(0)
  await clickAccountAction(page, 'الإعدادات')
  const settings = page.getByRole('navigation', { name: 'دليل الإعدادات' })
  await settings.getByRole('link', { name: 'السجل والتصحيحات', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'السجل والتصحيحات' })).toBeVisible()
  await page.getByRole('searchbox', { name: 'ابحث عن طالب' }).fill('Historical Student')
  await expect(page.locator('li').filter({ hasText: 'Historical Student' })).toContainText(
    '2026-01-03',
  )
  await clickRecordAction(page.locator('li').filter({ hasText: 'Historical Student' }), 'تراجع')
  await expect(page.getByLabel('السبب', { exact: true })).toBeVisible()
  await selectCourse(page, 'Closed Course')
  await expect(page.getByLabel('السبب', { exact: true })).toHaveCount(0)
  await expect(page.locator('li').filter({ hasText: 'Historical Student' })).toContainText(
    '2026-01-02',
  )
  await expect(page.getByText('2026-01-03', { exact: false })).toHaveCount(0)
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await page.screenshot({
    path: `.artifacts/verification/history-settings-${testInfo.project.name}-ar.png`,
  })
  await clickAccountAction(page, 'الإعدادات')
  await settings.getByRole('link', { name: 'الحسابات', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'الحسابات', exact: true })).toBeVisible()
  await page.goto(`/?page=app&tab=history&course=${courseB}`)
  await expect(page.getByRole('heading', { name: 'السجل والتصحيحات' })).toBeVisible()
  await expect(page).toHaveURL(/view=history/)
  await expect(page).toHaveURL(new RegExp(`course=${courseB}`))
})

test('membership switch shows pending changes and retries safely', async ({ page }, testInfo) => {
  const { assignments, enrollments, holdNextAssignment, failNextAssignment, holdNextNotebook } =
    await setupCourses(page)
  const mobile = testInfo.project.name === 'mobile'
  if (mobile)
    await page.addInitScript(() => localStorage.setItem('halaqa-language-preference', 'ar'))
  const captured = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let writes = 0
  const assignmentEdits: { time: string | undefined; id: string | undefined }[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/admin/enrollments/assignment') {
      const headers = request.headers()
      assignmentEdits.push({ time: headers['x-edit-time'], id: headers['x-edit-id'] })
    }
  })
  await page.route('**/api/admin/enrollments/membership', async (route) => {
    writes += 1
    captured.resolve()
    await release.promise
    await route.fallback()
  })
  await page.goto(`/?page=app&view=courses&courseView=students&course=${courseA}`)
  const membership = page.getByRole('switch', {
    name: `${mobile ? 'مسجل' : 'Enrolled'}: New Student`,
  })
  await openCourseStudent(page, 'New Student')
  const activate = () => (mobile ? membership.tap() : membership.click())
  try {
    await activate()
    await captured.promise
    await expect(membership).toBeChecked()
    await expect(membership).toBeDisabled()
    const box = await membership.boundingBox()
    if (!box) throw new Error('Membership switch is not visible')
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    if (mobile) await page.touchscreen.tap(x, y)
    else await page.mouse.click(x, y)
    expect(writes).toBe(1)
    const refresh = holdNextNotebook()
    try {
      release.resolve()
      await refresh.captured
      await expect(membership).toBeChecked()
      await expect(membership).toBeDisabled()
    } finally {
      refresh.release()
    }
  } finally {
    release.resolve()
  }
  await expect(membership).toBeEnabled()
  const id = enrollments.find(
    (entry) => entry.studentId === secondStudentId && entry.courseId === courseA,
  )?.id
  expect(id).toBeTruthy()
  await activate()
  await expect(membership).not.toBeChecked()
  await expect(membership).toBeEnabled()
  failNextAssignment()
  await activate()
  await expect(
    page.getByText(
      mobile ? 'تعذر تأكيد حفظ تغييرات الطلاب.' : 'Could not confirm the student changes.',
    ),
  ).toBeVisible()
  await expect(membership).not.toBeChecked()
  const releaseRetry = holdNextAssignment()
  try {
    await page.getByRole('button', { name: mobile ? 'إعادة المحاولة' : 'Retry' }).click()
    await expect(membership).toBeChecked()
    await expect(membership).toBeDisabled()
  } finally {
    releaseRetry()
  }
  await expect(membership).toBeEnabled()
  expect(writes).toBe(1)
  expect(assignments.map((item) => item.kind === 'edit' && [item.id, item.active])).toEqual([
    [id, false],
    [id, true],
    [id, true],
  ])
  expect(assignmentEdits).toHaveLength(3)
  expect(assignmentEdits[1].time).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/)
  expect(assignmentEdits[1].id).toBeTruthy()
  expect(assignmentEdits[1].id).not.toBe(assignmentEdits[0].id)
  expect(assignmentEdits[2]).toEqual(assignmentEdits[1])
})
