import type { PoolClient } from 'pg'
import { z } from 'zod'
import { attendanceEnrollmentSchema } from '../shared/attendanceEnrollment'
import type { NeonTeacher } from '../shared/neon'

const rosterRow = z.object({ active: z.boolean(), group_name: z.string() })
const membershipRow = z.object({ id: z.uuid(), active: z.boolean() })
const enrollmentRow = membershipRow.pick({ id: true })

export async function saveAttendanceEnrollment(
  db: PoolClient,
  teacher: NeonTeacher,
  body: unknown,
) {
  const input = attendanceEnrollmentSchema.parse(body)
  const course = input.courseId.toLowerCase()
  const student = input.studentId.toLowerCase()
  const { date, clientTime: time } = input.attendance
  const id = input.attendance.id.toLowerCase()
  const payload = (enrollmentId: string) => ({
    kind: 'attendance',
    studentId: student,
    enrollmentId,
    date,
    status: 'present',
  })

  await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('attendance-ledger', 0))")
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('event:' || $1, 1))", [id])
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [course])
  const roster = rosterRow
    .optional()
    .parse(
      (await db.query('SELECT active, group_name FROM students WHERE id=$1 FOR UPDATE', [student]))
        .rows[0],
    )
  if (!roster) return false

  const membership = membershipRow
    .optional()
    .parse(
      (
        await db.query(
          'SELECT id, active FROM course_enrollments WHERE course_id=$1 AND student_id=$2 FOR UPDATE',
          [course, student],
        )
      ).rows[0],
    )
  const existing = await db.query('SELECT 1 FROM events WHERE id=$1', [id])
  if (existing.rowCount) {
    if (!membership) return false
    const same = await db.query(
      `SELECT 1 FROM events WHERE id=$1 AND teacher_id=$2 AND student_id=$3
         AND client_time=$4 AND edit_time=$4
         AND wartaq_event_payload(payload, payload_packed, student_id, enrollment_id)=$5`,
      [id, teacher.id, student, time, payload(membership.id)],
    )
    return !!same.rowCount
  }
  if (!roster.active || membership?.active) return false
  const open = await db.query('SELECT id FROM courses WHERE id=$1 AND open FOR SHARE', [course])
  if (!open.rowCount) return false
  await db.query(
    "SELECT set_config('wartaq.edit_time', $1, true), set_config('wartaq.edit_id', $2, true)",
    [time, id],
  )
  const enrollment = enrollmentRow.optional().parse(
    (
      await db.query(
        `INSERT INTO course_enrollments (id, course_id, student_id, level, active)
         VALUES (gen_random_uuid(), $1, $2, $3, true)
         ON CONFLICT (course_id, student_id) DO UPDATE SET active=true WHERE NOT course_enrollments.active
         RETURNING id`,
        [course, student, roster.group_name.trim()],
      )
    ).rows[0],
  )
  if (!enrollment) return false
  const stale = await db.query(
    `SELECT $1::timestamptz > clock_timestamp() + interval '5 minutes' OR EXISTS (
       SELECT 1 FROM events e LEFT JOIN events target
         ON e.payload->>'kind' = 'reversal' AND target.id::text = e.payload->>'targetId'
       WHERE e.student_id=$2 AND e.enrollment_id=$3
         AND COALESCE(target.payload, e.payload)->>'kind'='attendance'
         AND COALESCE(target.payload, e.payload)->>'date'=$4
         AND (COALESCE(e.edit_time, e.received_at), e.id) >= ($1::timestamptz, $5::uuid)
     ) AS stale`,
    [time, student, enrollment.id, date, id],
  )
  if (z.boolean().parse(stale.rows[0]?.stale)) return false
  await db.query(
    `INSERT INTO events (id, teacher_id, student_id, actor, client_time, edit_time, payload, enrollment_id)
     VALUES ($1, $2, $3, $4, $5, $5, $6, $7)`,
    [id, teacher.id, student, teacher.name, time, payload(enrollment.id), enrollment.id],
  )
  return true
}
