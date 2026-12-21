import { expect, test } from 'vitest-runner'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { registerDirectoryTools } from '../server/mcp-directory'
import { makeEvent, type Payload } from '../shared/ledger'

function resultJson(result: Awaited<ReturnType<Client['callTool']>>) {
  expect(result.isError).toBeFalsy()
  const content = result.content
  if (!Array.isArray(content) || content[0]?.type !== 'text' || typeof content[0].text !== 'string')
    throw new Error('Missing tool result')
  return JSON.parse(content[0].text)
}

test('directory matches Arabic names and limits details to scoped records', async () => {
  const [studentId, hiddenId, courseId, enrollmentId, teacherId, otherCourse, otherEnrollment] =
    Array.from({ length: 7 }, () => crypto.randomUUID())
  const snapshot = {
    teacher: { id: teacherId, name: 'Teacher', canRead: true, canWrite: true, expiresAt: null },
    students: [
      {
        kind: 'student',
        studentId,
        name: 'إبراهيم',
        group: 'Roster',
        active: false,
        whatsapp: '1234567',
      },
    ],
    courses: [
      { id: courseId, name: 'Course' },
      { id: otherCourse, name: 'Other', open: false },
    ],
    enrollments: [
      {
        id: enrollmentId,
        courseId,
        studentId,
        level: '',
        practical: 90,
        theory: 80,
        notes: 'private grade',
        gradeDecisions: [],
      },
      {
        id: otherEnrollment,
        courseId: otherCourse,
        studentId,
        level: 'Other course level',
        practical: null,
        theory: null,
        active: true,
      },
    ],
    events: [],
  }
  const server = new McpServer({ name: 'test', version: '1' })
  registerDirectoryTools(server, async () => Response.json(snapshot))
  const client = new Client({ name: 'test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  const find = await client.callTool({
    name: 'find_students',
    arguments: { query: 'ابرا', courseId },
  })
  const selectedCourse = {
    courseId,
    enrollmentId,
    name: 'Course',
    open: true,
    active: true,
    level: '',
  }
  expect(resultJson(find)).toEqual({
    total: 1,
    offset: 0,
    students: [{ studentId, name: 'إبراهيم', active: true, level: '', courses: [selectedCourse] }],
  })
  const legacyFind = await client.callTool({
    name: 'find_students',
    arguments: { query: 'ابرا', courseId, status: 'inactive' },
  })
  expect(resultJson(legacyFind)).toEqual(resultJson(find))
  expect(resultJson(await client.callTool({ name: 'find_students', arguments: {} }))).toEqual({
    total: 1,
    offset: 0,
    students: [
      {
        studentId,
        name: 'إبراهيم',
        active: true,
        level: 'Roster',
        courses: [
          selectedCourse,
          {
            courseId: otherCourse,
            enrollmentId: otherEnrollment,
            name: 'Other',
            open: false,
            active: true,
            level: 'Other course level',
          },
        ],
      },
    ],
  })
  expect(
    resultJson(
      await client.callTool({ name: 'find_students', arguments: { courseId: otherCourse } }),
    ).students,
  ).toMatchObject([
    { studentId, level: 'Other course level', courses: [{ courseId: otherCourse }] },
  ])
  const none = await client.callTool({
    name: 'find_students',
    arguments: { query: 'unrelated name' },
  })
  expect(JSON.stringify(none)).not.toContain(studentId)
  const denied = await client.callTool({
    name: 'get_student_details',
    arguments: { studentId: hiddenId },
  })
  expect(denied.isError).toBe(true)
  const details = await client.callTool({
    name: 'get_student_details',
    arguments: { studentId, courseId },
  })
  expect(JSON.stringify(details)).not.toContain('private grade')
  expect(JSON.stringify(details)).not.toContain('Roster')
  expect(resultJson(details).attendanceSummary).toEqual({
    present: 0,
    absent: 0,
    excused: 0,
    total: 0,
    rate: null,
  })
  expect(resultJson(details).courses[1]).toEqual({
    courseId: otherCourse,
    enrollmentId: otherEnrollment,
    name: 'Other',
    active: true,
  })
  await client.close()
  await server.close()
})

test('student details summarize inclusive effective rows, preserving course and legacy scope', async () => {
  const [
    studentId,
    inactiveId,
    peerId,
    courseId,
    otherId,
    entryId,
    withdrawnId,
    inactiveEntryId,
    peerEntryId,
  ] = Array.from({ length: 9 }, () => crypto.randomUUID())
  const enrollment = (id: string, courseId: string, studentId: string, active: boolean) => ({
    id,
    courseId,
    studentId,
    active,
    level: '',
    practical: null,
    theory: null,
  })
  const day = '2024-02-29'
  const peerDay = '2024-03-01'
  const visibleDay = '2024-03-02'
  const mark = (
    date: string,
    status: Extract<Payload, { kind: 'attendance' }>['status'],
    enrollmentId?: string,
    id = studentId,
  ) => makeEvent('Teacher', { kind: 'attendance', studentId: id, date, status, enrollmentId })
  const legacy = mark(day, 'early', entryId)
  const note = makeEvent('Teacher', {
    kind: 'note',
    studentId,
    date: '2024-01-01',
    tags: ['normal'],
    text: 'Outside attendance range',
  })
  const snapshot = {
    teacher: {
      id: crypto.randomUUID(),
      name: 'Admin',
      canRead: true,
      canWrite: true,
      expiresAt: null,
    },
    students: [
      { kind: 'student', studentId, name: 'A', group: 'Roster', active: true },
      { kind: 'student', studentId: inactiveId, name: 'Inactive', group: '', active: false },
      { kind: 'student', studentId: peerId, name: 'Visible peer', group: '', active: true },
    ],
    courses: [
      { id: courseId, name: 'Course' },
      { id: otherId, name: 'Withdrawn course', open: false },
    ],
    enrollments: [
      enrollment(entryId, courseId, studentId, true),
      enrollment(withdrawnId, otherId, studentId, false),
      enrollment(inactiveEntryId, courseId, inactiveId, true),
      enrollment(peerEntryId, courseId, peerId, true),
    ],
    peerSessionDates: { [entryId]: [peerDay, peerDay], [withdrawnId]: [peerDay] },
    events: [
      legacy,
      mark(day, 'excused'),
      mark(visibleDay, 'present', peerEntryId, peerId),
      mark(peerDay, 'present', entryId),
      mark(peerDay, null, entryId),
      mark('2024-01-01', 'present', withdrawnId),
      note,
    ],
  }
  const server = new McpServer({ name: 'test', version: '1' })
  registerDirectoryTools(server, async () => Response.json(snapshot))
  const client = new Client({ name: 'test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  try {
    const details = (args?: Record<string, unknown>) =>
      client.callTool({ name: 'get_student_details', arguments: { studentId, ...args } })
    const all = resultJson(await details())
    expect(all.attendanceSummary).toEqual({ present: 2, absent: 2, excused: 1, total: 5, rate: 40 })
    expect(
      all.courses.map((course: { attendanceSummary: object }) => course.attendanceSummary),
    ).toEqual([
      { present: 1, absent: 2, excused: 0, total: 3, rate: 33 },
      { present: 1, absent: 0, excused: 0, total: 1, rate: 100 },
    ])
    const within = resultJson(await details({ from: day, through: peerDay }))
    expect(within.attendanceSummary).toEqual({
      present: 1,
      absent: 1,
      excused: 1,
      total: 3,
      rate: 33,
    })
    expect(within.attendance).toHaveLength(3)
    expect(within.attendance).toMatchObject([
      {
        date: peerDay,
        status: 'absent',
        courseId,
        courseName: 'Course',
        inferred: true,
        eventId: null,
      },
      { date: day, status: 'excused', courseId: null, courseName: null, inferred: false },
      {
        date: day,
        status: 'present',
        courseId,
        courseName: 'Course',
        inferred: false,
        eventId: legacy.id,
      },
    ])
    expect(within.notes).toMatchObject([{ eventId: note.id }])
    const scoped = resultJson(await details({ courseId, from: day, through: day }))
    expect(scoped.attendance).toMatchObject([{ date: day, courseId, status: 'present' }])
    expect(scoped.attendanceSummary).toEqual({
      present: 1,
      absent: 0,
      excused: 0,
      total: 1,
      rate: 100,
    })
    expect(scoped.courses[0].attendanceSummary).toEqual(scoped.attendanceSummary)
    expect(scoped.courses[1]).not.toHaveProperty('attendanceSummary')
    expect(resultJson(await details({ from: visibleDay })).attendance).toMatchObject([
      { date: visibleDay, inferred: true },
    ])
    expect(resultJson(await details({ through: '2024-01-01' })).attendance).toMatchObject([
      { date: '2024-01-01', courseId: otherId, status: 'present', inferred: false },
    ])
    expect(resultJson(await details({ studentId: inactiveId, courseId })).attendance).toMatchObject(
      [
        { date: visibleDay, enrollmentId: inactiveEntryId, status: 'absent', inferred: true },
        { date: day, enrollmentId: inactiveEntryId, status: 'absent', inferred: true },
      ],
    )
    expect((await details({ courseId: crypto.randomUUID() })).isError).toBe(true)
    for (const range of [
      { from: peerDay, through: day },
      { from: '2026-02-29' },
      { through: null },
    ]) {
      expect((await details(range)).isError).toBe(true)
    }
  } finally {
    await client.close()
    await server.close()
  }
})

test('list_courses optionally reports projected attendance within its notebook scope', async () => {
  const date = '2024-02-29'
  const otherDate = '2024-03-01'
  const activeId = crypto.randomUUID()
  const inactiveId = crypto.randomUUID()
  const courses = [
    { id: crypto.randomUUID(), name: 'Historical', open: false },
    { id: crypto.randomUUID(), name: 'Peer', open: true },
    { id: crypto.randomUUID(), name: 'Cleared', open: true },
    { id: crypto.randomUUID(), name: 'Reversed', open: true },
    { id: crypto.randomUUID(), name: 'Legacy peer', open: true },
  ]
  const enrollment = (courseId: string, studentId: string, active: boolean) => ({
    id: crypto.randomUUID(),
    courseId,
    studentId,
    active,
    level: '',
    practical: null,
    theory: null,
  })
  const historical = enrollment(courses[0].id, inactiveId, false)
  const peer = enrollment(courses[1].id, activeId, true)
  const cleared = enrollment(courses[2].id, activeId, false)
  const reversed = enrollment(courses[3].id, activeId, true)
  const legacyPeer = enrollment(courses[4].id, inactiveId, true)
  const mark = (
    studentId: string,
    enrollmentId: string | undefined,
    status: Extract<Payload, { kind: 'attendance' }>['status'],
  ) => makeEvent('Teacher', { kind: 'attendance', studentId, enrollmentId, date, status })
  const original = mark(activeId, reversed.id, 'absent')
  const snapshot = {
    teacher: {
      id: crypto.randomUUID(),
      name: 'Teacher',
      canRead: true,
      canWrite: false,
      expiresAt: null,
    },
    students: [
      { kind: 'student', studentId: activeId, name: 'Active', group: '', active: true },
      { kind: 'student', studentId: inactiveId, name: 'Inactive', group: '', active: false },
    ],
    courses,
    enrollments: [historical, peer, cleared, reversed, legacyPeer],
    events: [
      mark(inactiveId, historical.id, 'late'),
      mark(activeId, cleared.id, 'present'),
      mark(activeId, cleared.id, null),
      original,
      makeEvent('Teacher', { kind: 'reversal', targetId: original.id, reason: 'Corrected' }),
      mark(activeId, undefined, 'present'),
      mark(inactiveId, reversed.id, 'present'),
    ],
    peerSessionDates: {
      [peer.id]: [date],
      [cleared.id]: [date, otherDate],
      [legacyPeer.id]: [date, otherDate],
      [crypto.randomUUID()]: [date, otherDate],
    },
  }
  const server = new McpServer({ name: 'test', version: '1' })
  registerDirectoryTools(server, async () => Response.json(snapshot))
  const client = new Client({ name: 'test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  try {
    const list = (args?: Record<string, unknown>) =>
      client.callTool({ name: 'list_courses', arguments: args })
    expect((await list()).content).toEqual([{ type: 'text', text: JSON.stringify(courses) }])
    for (const attendanceDate of [date, otherDate]) {
      const expected = courses.map((course, index) => ({
        ...course,
        recordedOnDate: index === 4 || (attendanceDate === date && index < 2),
      }))
      expect((await list({ attendanceDate })).content).toEqual([
        { type: 'text', text: JSON.stringify(expected) },
      ])
    }
    for (const attendanceDate of [null, 20240229, '2026-02-29', '2024-02-29T00:00:00Z']) {
      expect((await list({ attendanceDate })).isError).toBe(true)
    }
  } finally {
    await client.close()
    await server.close()
  }
})
