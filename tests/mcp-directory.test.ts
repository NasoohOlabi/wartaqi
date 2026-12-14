import { expect, test } from 'vitest-runner'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { registerDirectoryTools } from '../server/mcp-directory'
import { makeEvent, type Payload } from '../shared/ledger'

test('directory matches Arabic names and limits details to scoped records', async () => {
  const [studentId, hiddenId, courseId, enrollmentId, teacherId] = Array.from({ length: 5 }, () =>
    crypto.randomUUID(),
  )
  const snapshot = {
    teacher: { id: teacherId, name: 'Teacher', canRead: true, canWrite: true, expiresAt: null },
    students: [
      {
        kind: 'student',
        studentId,
        name: 'إبراهيم',
        group: 'Roster',
        active: true,
        whatsapp: '1234567',
      },
    ],
    courses: [{ id: courseId, name: 'Course' }],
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
  expect(JSON.stringify(find)).toContain(studentId)
  expect(JSON.stringify(find)).toContain('level\\\":\\\"')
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
  await client.close()
  await server.close()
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
  const inactive = enrollment(courses[3].id, inactiveId, true)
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
    enrollments: [historical, peer, cleared, reversed, inactive],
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
      [inactive.id]: [date, otherDate],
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
        recordedOnDate: attendanceDate === date && index < 2,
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
