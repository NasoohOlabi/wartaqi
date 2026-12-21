import type { Page } from '@playwright/test'
import { makeEvent, type Attendance, type LedgerEvent } from '../shared/ledger'
import { neonSnapshotSchema } from '../shared/neon'
import { courseId, mockSyntheticNotebook } from './syntheticNotebook'

export const missedDates = [
  '2026-12-01',
  '2026-12-04',
  '2026-12-06',
  '2026-12-08',
  '2026-12-10',
  '2026-12-12',
]
export const sharedAbsenceNames = ['Layla', 'Omar', 'مريم']
export const earlierDate = '2026-11-27'
export const secondCourse = {
  id: '40000000-0000-4000-8000-000000000002',
  name: 'Other course',
  open: true,
}

export async function mockDashboardAbsences(page: Page) {
  const userId = '10000000-0000-4000-8000-000000000001'
  const role = 'teacher'
  const courses = [{ id: courseId, name: 'Synthetic course', open: true }, secondCourse]
  const patterns = ['Hala', 'Jana', 'Salma', 'Tariq', 'Yara']
  const students = await mockSyntheticNotebook(page, {
    userId,
    role,
    courses,
    names: [
      'Ahmad',
      ...sharedAbsenceNames,
      'Bilal',
      'Dana',
      ...patterns,
      'Earlier absence',
      'Future absence',
      'Legacy student',
      'Withdrawn member',
      'Other course only',
    ],
    sessionDate: earlierDate,
  })
  const enrollments = students
    .filter(({ name }) => name !== 'Other course only')
    .map(({ studentId, name }) => ({
      id: crypto.randomUUID(),
      courseId,
      studentId,
      active: name !== 'Withdrawn member',
      level: '',
      practical: null,
      theory: null,
    }))
  for (const { studentId } of students.filter(({ name }) =>
    ['Omar', 'Other course only'].includes(name),
  )) {
    enrollments.push({
      id: crypto.randomUUID(),
      courseId: secondCourse.id,
      studentId,
      active: true,
      level: '',
      practical: null,
      theory: null,
    })
  }
  const teacher = {
    id: userId,
    name: 'Synthetic User',
    role,
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const events: LedgerEvent[] = []
  const mark = (name: string, date: string, status: Attendance['status'], course = courseId) => {
    const student = students.find((student) => student.name === name)
    const enrollment = enrollments.find(
      (entry) => entry.courseId === course && entry.studentId === student?.studentId,
    )
    if (!enrollment) throw new Error(`Missing synthetic enrollment for ${name} in ${course}`)
    events.push(
      makeEvent(teacher.name, {
        kind: 'attendance',
        studentId: enrollment.studentId,
        enrollmentId: enrollment.id,
        date,
        status,
      }),
    )
  }
  for (const date of missedDates) {
    for (const name of ['Ahmad', 'Earlier absence', 'Future absence']) mark(name, date, 'present')
    // Saved absences and unchecked students with the same dates share a group.
    mark('Omar', date, 'absent')
  }
  mark('Bilal', missedDates[0], 'present')
  mark('Dana', missedDates[0], 'excused')
  for (const [index, name] of patterns.entries()) mark(name, missedDates[index + 1], 'present')
  for (const name of [
    'Ahmad',
    ...sharedAbsenceNames,
    'Bilal',
    'Dana',
    ...patterns,
    'Future absence',
    'Legacy student',
  ]) {
    mark(name, earlierDate, 'present')
  }
  mark('Earlier absence', earlierDate, 'absent')
  mark('Future absence', '2026-12-13', 'absent')
  mark('Legacy student', missedDates[1], 'present')
  mark('Withdrawn member', missedDates[5], 'absent')
  for (const name of ['Omar', 'Other course only']) {
    mark(name, missedDates[5], 'absent', secondCourse.id)
  }

  const snapshot = neonSnapshotSchema.parse({
    teacher,
    students: students.map((student) => ({
      ...student,
      active: student.name !== 'Legacy student',
    })),
    courses,
    enrollments,
    events,
  })
  await page.route(/\/api\/notebook(?:\?|$)/, (route) => route.fulfill({ json: snapshot }))
}
