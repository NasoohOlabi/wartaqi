import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { neonSnapshotSchema } from '../shared/neon'
import { effectiveAttendance } from '../shared/effectiveAttendance'
import { attendanceScopeKey, projectEvents } from '../shared/ledger'
import { rankStudents } from '../shared/studentSearch'
import type { McpOperation } from './mcp-tools'

function emptyCounts() {
  return { present: 0, absent: 0, excused: 0 }
}

function attendanceSummary(counts = emptyCounts()) {
  const total = counts.present + counts.absent + counts.excused
  return { ...counts, total, rate: total ? Math.round((counts.present * 100) / total) : null }
}

export function registerDirectoryTools(
  server: McpServer,
  call: (operation: McpOperation) => Promise<Response>,
) {
  async function snapshot() {
    const response = await call({ path: '/api/notebook', method: 'GET' })
    if (!response.ok) return null
    return neonSnapshotSchema.parse(await response.json())
  }
  const text = (value: unknown, isError = false) => ({
    content: [
      { type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) },
    ],
    ...(isError ? { isError: true } : {}),
  })
  server.registerTool(
    'list_courses',
    {
      description:
        'List accessible courses and whether they are open. Supply attendanceDate to include whether each course has recorded attendance on that date.',
      inputSchema: z.object({ attendanceDate: z.iso.date().optional() }),
      annotations: { readOnlyHint: true },
    },
    async ({ attendanceDate }) => {
      const data = await snapshot()
      if (!data) return text('Unable to load courses', true)
      const courses = data.courses.map(({ id, name, open }) => ({ id, name, open }))
      if (!attendanceDate) return text(courses)

      const { attendanceVersions } = projectEvents(data.events)
      const activeStudents = new Set(
        data.students.filter(({ active }) => active).map(({ studentId }) => studentId),
      )
      const recorded = new Set<string>()
      for (const { id, courseId, studentId, active } of data.enrollments) {
        const key = attendanceScopeKey({ studentId, enrollmentId: id, date: attendanceDate })
        const peerDate =
          active &&
          activeStudents.has(studentId) &&
          data.peerSessionDates?.[id]?.includes(attendanceDate)
        if (attendanceVersions.get(key)?.value || peerDate) recorded.add(courseId)
      }
      return text(courses.map((course) => ({ ...course, recordedOnDate: recorded.has(course.id) })))
    },
  )
  server.registerTool(
    'find_students',
    {
      description:
        'Find accessible students and their courses. Omit query to browse. Filter by courseId for active students with active memberships in that course.',
      inputSchema: z.object({
        query: z.string().trim().max(200).default(''),
        status: z.enum(['all', 'active', 'inactive']).default('all'),
        courseId: z.uuid().optional(),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ query, status, courseId, offset, limit }) => {
      const data = await snapshot()
      if (!data) return text('Unable to load students', true)
      const courses = new Map(data.courses.map((course) => [course.id, course]))
      if (courseId && !courses.has(courseId)) return text('Course not found', true)
      const memberships = new Map<
        string,
        {
          courseId: string
          enrollmentId: string
          name: string
          open: boolean
          active: boolean
          level: string
        }[]
      >()
      for (const { id, courseId: idCourse, studentId, active, level } of data.enrollments) {
        const course = courses.get(idCourse)
        if (!course || (courseId && (idCourse !== courseId || !active))) continue
        const entries = memberships.get(studentId) ?? []
        entries.push({
          courseId: idCourse,
          enrollmentId: id,
          name: course.name,
          open: course.open,
          active,
          level,
        })
        memberships.set(studentId, entries)
      }
      const students = data.students.filter(
        (student) =>
          (status === 'all' || student.active === (status === 'active')) &&
          (!courseId || (student.active && memberships.has(student.studentId))),
      )
      const matches = rankStudents(students, query)
      return text({
        total: matches.length,
        offset,
        students: matches.slice(offset, offset + limit).map((student) => {
          const entries = memberships.get(student.studentId) ?? []
          return {
            studentId: student.studentId,
            name: student.name,
            active: student.active,
            level: courseId ? (entries[0]?.level ?? '') : student.group,
            courses: entries,
          }
        }),
      })
    },
  )
  server.registerTool(
    'get_student_details',
    {
      description:
        'Get a student profile, courses, notes and effective attendance with totals and percentages. Use courseId to scope attendance and level, and from and through for inclusive ISO date bounds.',
      inputSchema: z
        .object({
          studentId: z.uuid(),
          courseId: z.uuid().optional(),
          from: z.iso.date().optional(),
          through: z.iso.date().optional(),
        })
        .refine(({ from, through }) => !from || !through || from <= through, {
          message: 'from must be on or before through',
          path: ['from'],
        }),
      annotations: { readOnlyHint: true },
    },
    async ({ studentId, courseId, from, through }) => {
      const data = await snapshot()
      if (!data) return text('Unable to load student', true)
      const student = data.students.find((item) => item.studentId === studentId)
      const courses = new Map(data.courses.map(({ id, name }) => [id, name]))
      const enrollments = data.enrollments.filter((item) => item.studentId === studentId)
      const selected = enrollments.find((item) => item.courseId === courseId)
      if (!student || (courseId && (!courses.has(courseId) || !selected)))
        return text('Student or course not found', true)
      const projection = projectEvents(data.events)
      const byEnrollment = new Map(enrollments.map(({ id, courseId }) => [id, courseId]))
      const total = emptyCounts()
      const counts = new Map<string, ReturnType<typeof emptyCounts>>()
      const attendance = effectiveAttendance(
        projection.attendance,
        data.enrollments,
        [student],
        data.peerSessionDates,
      )
        .filter(
          ({ value }) =>
            value.studentId === studentId &&
            (!selected || value.enrollmentId === selected.id) &&
            (!from || value.date >= from) &&
            (!through || value.date <= through),
        )
        .map(({ value, inferred }) => {
          const enrollmentId = value.enrollmentId
          const attendedCourse = enrollmentId ? byEnrollment.get(enrollmentId) : undefined
          total[value.status]++
          if (enrollmentId && attendedCourse) {
            const count = counts.get(enrollmentId) ?? emptyCounts()
            count[value.status]++
            counts.set(enrollmentId, count)
          }
          return {
            ...value,
            eventId: inferred
              ? null
              : (projection.attendanceVersions.get(attendanceScopeKey(value))?.event.id ?? null),
            courseId: attendedCourse ?? null,
            courseName: attendedCourse ? (courses.get(attendedCourse) ?? null) : null,
            inferred: inferred === true,
          }
        })
        .sort(
          (a, b) =>
            b.date.localeCompare(a.date) ||
            (a.enrollmentId ?? '').localeCompare(b.enrollmentId ?? ''),
        )
      const { group, ...profile } = student
      return text({
        student: profile,
        level: courseId ? (selected?.level ?? '') : group,
        courses: enrollments.map(({ id, courseId: idCourse, level, active }) => ({
          enrollmentId: id,
          courseId: idCourse,
          name: courses.get(idCourse) ?? '',
          ...(!courseId || idCourse === courseId
            ? { level, attendanceSummary: attendanceSummary(counts.get(id)) }
            : {}),
          active,
        })),
        attendance,
        attendanceSummary: attendanceSummary(total),
        notes: projection.notes
          .filter(({ value }) => value.studentId === studentId)
          .map(({ event, value }) => ({ eventId: event.id, ...value })),
      })
    },
  )
}
