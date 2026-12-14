import { z } from 'zod'

export const attendanceEnrollmentPath = '/api/admin/attendance/enroll-present'

export const attendanceEnrollmentSchema = z.strictObject({
  courseId: z.uuid(),
  studentId: z.uuid(),
  attendance: z.strictObject({
    id: z.uuid(),
    date: z.iso.date(),
    clientTime: z.iso.datetime().refine((value) => !value.startsWith('0000-')),
  }),
})

export type AttendanceEnrollment = z.infer<typeof attendanceEnrollmentSchema>

export const attendanceEnrollmentResult = z.strictObject({ saved: z.literal(true) })
