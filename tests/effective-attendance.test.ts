import { expect, test } from 'vitest-runner'
import { courseAttendance, courseAttendanceRatios } from '../shared/courseGrading'
import { effectiveAttendance } from '../shared/effectiveAttendance'
import { makeEvent, projectEvents, type LedgerEvent } from '../shared/ledger'
import { enrollmentSchema } from '../shared/neon'

const date = '2026-12-12'
const earlier = '2020-01-03'
const courseId = crypto.randomUUID()

function member(course = courseId) {
  return enrollmentSchema.parse({
    id: crypto.randomUUID(),
    studentId: crypto.randomUUID(),
    courseId: course,
    level: '',
    practical: null,
    theory: null,
  })
}

const first = member()
const second = member()
const students = [first, second].map(({ studentId }) => ({ studentId, active: true }))

function mark(
  entry: typeof first,
  status: 'early' | 'present' | 'absent' | 'excused' | null,
  day = date,
) {
  return makeEvent('Teacher', {
    kind: 'attendance',
    studentId: entry.studentId,
    enrollmentId: entry.id,
    date: day,
    status,
  })
}

const reverse = (event: LedgerEvent) =>
  makeEvent('Teacher', { kind: 'reversal', targetId: event.id, reason: 'Correction' })

test('grade ratios follow effective attendance by enrollment, including zero and missing results', () => {
  const other = { ...member(crypto.randomUUID()), studentId: first.studentId }
  const events = [mark(first, 'early'), mark(first, 'excused', earlier), mark(other, 'present')]
  const entries = [first, second, other]
  const records = effectiveAttendance(projectEvents(events).attendance, entries, students)
  const ratio = courseAttendanceRatios(records)
  expect(entries.map(ratio)).toEqual([50, 0, 100])
  expect(entries.map(ratio)).toEqual(entries.map((entry) => courseAttendance(records, entry).ratio))
  expect(ratio(member())).toBeNull()
  const corrected = projectEvents([...events, reverse(events[0])])
  expect(courseAttendanceRatios(corrected.attendance)(first)).toBe(0)
  expect(ratio(first)).toBe(50)
})

test('historical and current course dates affect ratios without creating events', () => {
  const events = [mark(first, 'early'), mark(second, 'present', earlier)]
  const ledger = projectEvents(events)
  const records = effectiveAttendance(ledger.attendance, [first, second], students)
  expect(courseAttendance(records, second)).toEqual({
    present: 1,
    absent: 1,
    excused: 0,
    total: 2,
    ratio: 50,
  })
  expect(records.filter((record) => record.inferred)).toEqual([
    {
      inferred: true,
      value: {
        kind: 'attendance',
        studentId: first.studentId,
        enrollmentId: first.id,
        date: earlier,
        status: 'absent',
      },
    },
    {
      inferred: true,
      value: {
        kind: 'attendance',
        studentId: second.studentId,
        enrollmentId: second.id,
        date,
        status: 'absent',
      },
    },
  ])
  expect(ledger.attendanceVersions.size).toBe(2)
  expect(ledger.events).toEqual(events)
})

test('explicit absences and excuses establish sessions until their last mark is cleared or reversed', () => {
  const absent = mark(first, 'absent')
  const excused = mark(second, 'excused')
  const clear = mark(second, null)
  const records = (...events: LedgerEvent[]) =>
    effectiveAttendance(projectEvents(events).attendance, [first, second], students).map(
      ({ value, inferred }) => [value.status, !!inferred],
    )
  expect(records()).toEqual([])
  expect(records(absent, excused)).toEqual([
    ['absent', false],
    ['excused', false],
  ])
  expect(records(absent, excused, clear)).toEqual([
    ['absent', false],
    ['absent', true],
  ])
  expect(records(absent, excused, clear, reverse(clear))).toEqual([
    ['absent', false],
    ['excused', false],
  ])
  expect(records(absent, excused, clear, reverse(absent))).toEqual([])
})

test('a session can come from outside the roster selection, while absence requires current eligibility', () => {
  const records = projectEvents([mark(first, 'present')]).attendance
  for (const extra of [
    { ...second, active: false },
    { ...second, courseId: crypto.randomUUID() },
  ])
    expect(effectiveAttendance(records, [first, extra], students)).toEqual(records)
  const legacyRoster = [students[0], { ...students[1], active: false }]
  expect(effectiveAttendance(records, [first, second], legacyRoster).at(-1)).toMatchObject({
    inferred: true,
    value: { enrollmentId: second.id, status: 'absent' },
  })

  const historical = [{ value: { ...records[0].value, enrollmentId: undefined } }]
  expect(effectiveAttendance(historical, [first, second], students)).toEqual(historical)
  expect(effectiveAttendance(records, [first, second], [students[1]])).toHaveLength(2)
  expect(
    effectiveAttendance(records, [{ ...first, active: false }, second], legacyRoster),
  ).toHaveLength(2)
})

test('peer and scoped session dates are combined once, with explicit marks taking precedence', () => {
  const anotherDay = '2026-12-10'
  const later = '2026-12-15'
  const records = projectEvents([
    mark(first, 'present'),
    mark(second, 'excused', anotherDay),
  ]).attendance
  const peerDates = { [second.id]: [anotherDay, earlier, date, earlier, later] }
  const effective = effectiveAttendance(records, [first, second], [students[1]], peerDates)
  expect(
    effective
      .filter(({ value }) => value.enrollmentId === second.id)
      .map(({ value, inferred }) => [value.date, value.status, !!inferred]),
  ).toEqual([
    [anotherDay, 'excused', false],
    [date, 'absent', true],
    [earlier, 'absent', true],
    [later, 'absent', true],
  ])
  expect(
    effectiveAttendance(records, [first, second], [students[1]], { [second.id]: [] }),
  ).toHaveLength(3)
  expect(effectiveAttendance(effective, [first, second], [students[1]])).toHaveLength(3)
  expect(effectiveAttendance([], [second], [students[1]], { [second.id]: [date] })).toHaveLength(1)
})
