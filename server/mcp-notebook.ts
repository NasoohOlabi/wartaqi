import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { attendanceScopeKey, projectEvents } from '../shared/ledger'
import { effectiveAttendance } from '../shared/effectiveAttendance'
import { attendanceChartRows, labelChartRows } from '../shared/attendanceChart'
import { rankAbsenceSessions } from '../shared/attendanceInsights'
import { neonSnapshotSchema } from '../shared/neon'
import type { McpOperation } from './mcp-tools'

const damascusDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Damascus' })

export function registerNotebookWorkflows(
  server: McpServer,
  call: (operation: McpOperation) => Promise<Response>,
  origin: string,
) {
  server.registerTool(
    'get_course_attendance_view',
    {
      description:
        'Read a course session and its event IDs for sync_attendance. Date defaults to today in Damascus. Overview shows six sessions through that date, all-date totals and presentThroughDate. Chart shows anonymous all-date rows. Use none for historical unscoped records.',
      inputSchema: z.object({
        courseId: z.union([z.uuid(), z.literal('none')]),
        date: z.iso.date().optional(),
        view: z.enum(['session', 'overview', 'chart']).default('session'),
        language: z.enum(['en', 'ar']).default('en'),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ courseId, date = damascusDate.format(new Date()), view, language }) => {
      const response = await call({ path: '/api/notebook', method: 'GET' })
      if (!response.ok)
        return { content: [{ type: 'text', text: await response.text() }], isError: true }
      const snapshot = neonSnapshotSchema.parse(await response.json())
      const course = snapshot.courses.find((item) => item.id === courseId)
      if (courseId !== 'none' && !course)
        return { content: [{ type: 'text', text: 'Course not found' }], isError: true }
      const enrollments = snapshot.enrollments.filter((item) => item.courseId === courseId)
      const enrollmentByStudent = new Map(enrollments.map((item) => [item.studentId, item]))
      const projection = projectEvents(snapshot.events)
      const attendance = effectiveAttendance(
        projection.attendance.filter(({ value }) =>
          courseId === 'none'
            ? !value.enrollmentId
            : value.enrollmentId === enrollmentByStudent.get(value.studentId)?.id &&
              !!value.enrollmentId,
        ),
        enrollments,
        snapshot.students,
        snapshot.peerSessionDates,
      )
      const students = snapshot.students
        .filter((student) =>
          courseId === 'none' ? student.active : enrollmentByStudent.has(student.studentId),
        )
        .sort(
          (a, b) =>
            a.name.localeCompare(b.name, language) || a.studentId.localeCompare(b.studentId),
        )
      const url = new URL('/', origin)
      url.search = new URLSearchParams({
        page: 'app',
        tab: view === 'chart' ? 'charts' : 'summary',
        course: courseId,
      }).toString()
      if (view === 'chart') {
        const chart = labelChartRows(
          attendanceChartRows(students, attendance),
          language,
          false,
          '',
        ).map(({ label, rate, evidence }) => ({ label, rate, evidence }))
        return {
          content: [{ type: 'text', text: JSON.stringify({ summaryUrl: url.href, chart }) }],
        }
      }
      const active = students.filter(
        (student) =>
          student.active &&
          (courseId === 'none' || enrollmentByStudent.get(student.studentId)?.active),
      )
      const records = new Map<string, (typeof attendance)[number]>()
      const counts = new Map<
        string,
        {
          present: number
          presentThroughDate: number
          absent: number
          excused: number
          notes: number
        }
      >()
      const days = new Map<
        string,
        { date: string; present: number; absent: number; excused: number }
      >()
      for (const student of students)
        counts.set(student.studentId, {
          present: 0,
          presentThroughDate: 0,
          absent: 0,
          excused: 0,
          notes: 0,
        })
      for (const record of attendance) {
        const { studentId, date: day, status } = record.value
        records.set(`${studentId}:${day}`, record)
        const total = counts.get(studentId)
        if (!total) continue
        total[status]++
        if (status === 'present' && day <= date) total.presentThroughDate++
        const row = days.get(day) ?? { date: day, present: 0, absent: 0, excused: 0 }
        row[status]++
        days.set(day, row)
      }
      for (const { value } of projection.notes) {
        const total = counts.get(value.studentId)
        if (total) total.notes++
      }
      const session = active.map((student) => {
        const enrollment = enrollmentByStudent.get(student.studentId)
        const record = projection.attendanceVersions.get(
          attendanceScopeKey({ studentId: student.studentId, enrollmentId: enrollment?.id, date }),
        )
        return {
          studentId: student.studentId,
          name: student.name,
          enrollmentId: enrollment?.id ?? null,
          level: enrollment?.level ?? student.group,
          teacherId: enrollment?.teacherId ?? null,
          teacherName: enrollment?.teacherName ?? null,
          status: records.get(`${student.studentId}:${date}`)?.value.status ?? 'unmarked',
          savedStatus: record?.value?.status ?? 'unmarked',
          eventId: record?.event.id ?? null,
        }
      })
      const marked = session.filter((row) => row.savedStatus !== 'unmarked').length
      const sessionView = {
        course: course ? { id: course.id, name: course.name, open: course.open } : null,
        date,
        sessionCounts: { marked, unmarked: session.length - marked },
        session,
      }
      if (view === 'session')
        return { content: [{ type: 'text', text: JSON.stringify(sessionView) }] }
      const dates = [
        ...new Set(
          attendance.filter(({ value }) => value.date <= date).map(({ value }) => value.date),
        ),
      ]
        .sort()
        .slice(-6)
      const followUp = active
        .map((student) => {
          const marks = dates.map(
            (day) => records.get(`${student.studentId}:${day}`)?.value.status ?? 'unmarked',
          )
          return {
            studentId: student.studentId,
            name: student.name,
            marks,
            absences: marks.filter((mark) => mark === 'absent').length,
          }
        })
        .filter((row) => row.absences > 0)
        .sort((a, b) => b.absences - a.absences || a.name.localeCompare(b.name, language))
      const breakdown = rankAbsenceSessions([...days.values()])
      const totals = students.map((student) => {
        const enrollment = enrollmentByStudent.get(student.studentId)
        const total = counts.get(student.studentId) ?? {
          present: 0,
          presentThroughDate: 0,
          absent: 0,
          excused: 0,
          notes: 0,
        }
        const recorded = total.present + total.absent + total.excused
        return {
          studentId: student.studentId,
          name: student.name,
          enrollmentId: enrollment?.id ?? null,
          active: student.active,
          membershipActive: enrollment?.active ?? null,
          ...total,
          rate: recorded ? total.present / recorded : null,
        }
      })
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              ...sessionView,
              summaryUrl: url.href,
              recentDates: dates,
              followUp,
              breakdown,
              totals,
            }),
          },
        ],
      }
    },
  )
}
