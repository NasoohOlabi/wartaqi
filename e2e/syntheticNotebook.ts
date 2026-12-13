import type { Page } from '@playwright/test'
import { makeEvent } from '../shared/ledger'
import { neonBatchSchema, neonSnapshotSchema } from '../shared/neon'
import { today } from '../src/queryState'
import { clickAccountAction } from './profileActions'
import { acceptSyntheticSync } from './syntheticSync'

export const courseId = '40000000-0000-4000-8000-000000000001'
const course = { id: courseId, name: 'Synthetic course', open: true }

export async function mockSyntheticNotebook(
  page: Page,
  {
    names = ['أحمد', 'Omar'],
    role = 'administrator',
    details = [],
    courses = [course],
    teacherNames = [],
    sessionDate = today(),
    userId = '10000000-0000-4000-8000-000000000001',
  }: {
    details?: { whatsapp?: string; location?: string }[]
    courses?: (typeof course)[]
    names?: string[]
    role?: 'administrator' | 'teacher'
    teacherNames?: (string | null)[]
    sessionDate?: string
    userId?: string
  } = {},
) {
  const teacher = {
    id: userId,
    role,
    name: 'Synthetic User',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const students = names.map((name, index) => ({
    ...details[index],
    kind: 'student',
    studentId: crypto.randomUUID(),
    name,
    group: index < 2 ? 'الحلقة الأولى' : '',
    active: true,
  }))
  const firstCourseId = courses[0]?.id ?? ''
  const enrollments = students.map((student, index) => ({
    id: crypto.randomUUID(),
    courseId: firstCourseId,
    studentId: student.studentId,
    teacherName: teacherNames[index] ?? null,
    level: student.group,
    practical: null,
    theory: null,
  }))
  const snapshot = neonSnapshotSchema.parse({
    teacher,
    students,
    courses,
    enrollments: courses.length ? enrollments : [],
    events: courses.length
      ? [
          makeEvent(teacher.name, {
            kind: 'attendance',
            studentId: students[0].studentId,
            enrollmentId: enrollments[0].id,
            date: sessionDate,
            status: 'present',
          }),
          makeEvent(teacher.name, {
            kind: 'note',
            studentId: students[0].studentId,
            date: sessionDate,
            tags: ['revision', 'follow-up'],
            text: 'Review the last two pages together next session.',
          }),
        ]
      : [],
  })
  const now = new Date().toISOString()
  const session = {
    user: {
      id: userId,
      name: teacher.name,
      email: 'synthetic@example.test',
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    },
    session: {
      id: 'synthetic-session',
      userId,
      token: 'synthetic',
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
      createdAt: now,
      updatedAt: now,
    },
  }
  let signedIn = true
  await page.addInitScript(
    ({ key, value }) => {
      try {
        localStorage.setItem(key, value)
      } catch {
        // One test deliberately denies storage.
      }
    },
    { key: `halaqa-course:${userId}`, value: JSON.stringify(firstCourseId) },
  )
  await page.route('**/api/**', (route) => {
    switch (new URL(route.request().url()).pathname) {
      case '/api/auth/get-session':
        return route.fulfill({ json: signedIn ? session : null })
      case '/api/auth/sign-out':
        signedIn = false
        return route.fulfill({ json: { success: true } })
      case '/api/device-accounts':
        return route.fulfill({ json: { accounts: [] } })
      case '/api/messages/direct/target':
        return route.fulfill({ json: { room: null } })
      case '/api/me':
        return route.fulfill({ json: { account: teacher } })
      case '/api/admin':
        return route.fulfill({ json: { accounts: [], teachers: [], students: [] } })
      case '/api/attendance/sync':
      case '/api/student/sync':
        return route.fulfill({
          json: acceptSyntheticSync(
            new URL(route.request().url()).pathname,
            route.request().postDataJSON(),
            snapshot.events,
          ),
        })
      case '/api/events': {
        const { events } = neonBatchSchema.parse(route.request().postDataJSON())
        snapshot.events.push(...events)
        return route.fulfill({ json: snapshot })
      }
      case '/api/notebook':
        return route.fulfill({ json: snapshot })
      default:
        return route.fallback()
    }
  })
  return students
}

export async function openNotebookHistory(page: Page, language: 'en' | 'ar' = 'en') {
  await clickAccountAction(page, language === 'en' ? 'Settings' : 'الإعدادات')
  await page
    .getByRole('link', {
      name: language === 'en' ? 'History & corrections' : 'السجل والتصحيحات',
      exact: true,
    })
    .click()
}
