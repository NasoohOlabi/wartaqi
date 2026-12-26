import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { expect, test } from 'vitest-runner'
import { registerMcpTools } from '../server/mcp-tools'
import {
  neonAdminStudentEnrollSchema,
  neonAdminStudentSchema,
  neonStudentAttendanceSchema,
  neonStudentSchema,
  studentContactPhoneFields,
  teacherStudentUpdateSchema,
} from '../shared/neon'
import {
  studentContactPhoneChanges,
  studentContactPhoneValues,
} from '../src/studentContactPhoneValues'

const student = {
  studentId: '123e4567-e89b-42d3-a456-426614174001',
  firstName: 'Synthetic',
  lastName: 'Learner',
  group: '',
  teacherId: null,
  whatsapp: '0900000000',
}
const contacts = {
  personalPhone: '0900000001',
  fatherPhone: '0900000002',
  motherPhone: '0900000003',
  otherPhone: '0900000004',
  otherPhoneLabel: 'Home',
}
const rosterStudent = {
  ...student,
  ...contacts,
  kind: 'student',
  active: true,
  name: 'Synthetic Learner',
}

test('staff profile contracts preserve omission, trim input and accept explicit clears', () => {
  expect(neonAdminStudentSchema.parse(student)).toEqual(student)
  expect(
    neonAdminStudentEnrollSchema.parse({
      student: { ...student, ...contacts, personalPhone: ' 0900000001 ', otherPhoneLabel: ' ' },
      enrollment: { id: crypto.randomUUID(), courseId: crypto.randomUUID() },
    }).student,
  ).toEqual({ ...student, ...contacts, otherPhoneLabel: null })
  expect(neonStudentSchema.parse(rosterStudent)).toMatchObject(contacts)
  for (const field of studentContactPhoneFields) {
    const max = field === 'otherPhoneLabel' ? 60 : 40
    expect(neonAdminStudentSchema.safeParse({ ...student, [field]: 'x'.repeat(max) }).success).toBe(
      true,
    )
    expect(
      neonAdminStudentSchema.safeParse({ ...student, [field]: 'x'.repeat(max + 1) }).success,
    ).toBe(false)
  }
})

test('form submits changed contacts and clears the custom label when its number is removed', () => {
  const saved = studentContactPhoneValues(contacts)
  expect(
    studentContactPhoneChanges({ ...saved, fatherPhone: ' 0900000005 ', otherPhone: ' ' }, saved),
  ).toEqual({ fatherPhone: '0900000005', otherPhone: null, otherPhoneLabel: null })
  expect(studentContactPhoneChanges(saved, saved)).toEqual({})
})

test('student attendance and teacher writes retain their existing field scope', () => {
  expect(
    neonStudentAttendanceSchema.parse({ student: rosterStudent, attendance: [] }).student,
  ).toEqual({ studentId: student.studentId, name: rosterStudent.name, group: '' })
  const profile = {
    firstName: student.firstName,
    lastName: student.lastName,
    group: student.group,
    whatsapp: student.whatsapp,
    location: null,
    birthYear: null,
  }
  const update = { ...profile, studentId: student.studentId, expected: profile }
  expect(teacherStudentUpdateSchema.safeParse(update).success).toBe(true)
  expect(teacherStudentUpdateSchema.safeParse({ ...update, ...contacts }).success).toBe(false)
})

test('MCP keeps family contacts out of roster reads and student writes', async () => {
  const account = {
    id: crypto.randomUUID(),
    role: 'administrator' as const,
    name: 'Synthetic Administrator',
    canRead: true,
    canWrite: true,
    expiresAt: null,
  }
  const server = new McpServer({ name: 'test', version: '1' })
  const client = new Client({ name: 'test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  const paths: string[] = []
  registerMcpTools(
    server,
    async ({ path }) => {
      paths.push(path)
      return Response.json({
        teacher: account,
        accounts: [],
        teachers: [],
        students: [rosterStudent],
        events: [],
      })
    },
    ['mcp:read', 'mcp:write'],
    account,
    { userId: 'staff' },
    'https://example.test',
  )
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  try {
    for (const [name, args] of [
      ['get_notebook', {}],
      ['get_admin_board', {}],
      ['get_student_details', { studentId: student.studentId }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args })
      expect(result.isError).toBeFalsy()
      const body = JSON.stringify(result.content)
      expect(body).toContain(student.whatsapp)
      for (const field of studentContactPhoneFields) {
        expect(body).not.toContain(field)
        expect(body).not.toContain(contacts[field])
      }
    }

    for (const [name, input] of [
      ['save_student', { ...student, ...contacts }],
      [
        'create_student_in_course',
        {
          student: { ...student, ...contacts },
          enrollment: { id: crypto.randomUUID(), courseId: crypto.randomUUID() },
        },
      ],
    ] as const) {
      const result = await client.callTool({ name, arguments: { input } })
      expect(result.isError).toBe(true)
    }
    expect(paths.filter((path) => path.startsWith('/api/admin/students'))).toEqual([])
  } finally {
    await client.close()
    await server.close()
  }
})
