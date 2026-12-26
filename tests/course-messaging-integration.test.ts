import { createECDH, randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { io, type Socket } from 'socket.io-client'
import { expect, test, vi } from 'vitest-runner'
import { z } from 'zod'
import { signInLinkResponseSchema } from '../shared/invitations'
import { membersSchema, sentMessageSchema, type DirectRoom } from '../src/messaging/contracts'
import { outreach } from '../src/messaging/outreach'
import { messagePage, messagingFixture, messagingRequest, sendResponse } from './messaging-fixture'

const databaseUrl = process.env.TEST_RAILWAY_DATABASE_URL
const integration = databaseUrl && process.env.TEST_RUST_WEB_BINARY ? test : test.skip

integration(
  'checks WhatsApp permissions and roster assignment on the shipped routes',
  async () => {
    if (!databaseUrl) throw new Error('Disposable database required')
    const fixture = await messagingFixture(databaseUrl)
    try {
      const { origin, pool } = fixture
      const admin = await fixture.staff('Administrator', 'administrator')
      const teacher = await fixture.staff('Teacher', 'teacher')
      const student = await fixture.student('Learner')
      const course = await fixture.course('WhatsApp test')
      await fixture.enroll(course, student.id, teacher.id)
      const phone = '+12025550180'
      const list = { action: 'list', course, day: '2026-01-02' }
      const post = (actor: typeof admin, data: unknown) =>
        messagingRequest(origin, actor, 'whatsapp', data)
      const board = async (actor: typeof admin) => {
        const response = await post(actor, list)
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toContain('no-store')
        return outreach.parse(await response.json())
      }
      const assign = (actor: typeof admin) =>
        fetch(origin + '/api/admin/whatsapp/contact', {
          method: 'POST',
          headers: {
            cookie: actor.cookie,
            origin,
            'x-user-id': actor.subject,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            courseId: course,
            studentId: student.id,
            field: 'fatherPhone',
            phone,
          }),
        })
      expect((await post(student, list)).status).toBe(403)
      expect(
        (
          await messagingRequest(origin, admin, 'whatsapp', list, {
            origin: 'https://other.invalid',
          })
        ).status,
      ).toBe(403)
      expect((await assign(teacher)).status).toBe(403)
      expect((await assign(admin)).status).toBe(200)
      // Teaching a course group alone never grants access to the student's contacts.
      expect((await board(teacher)).people).toEqual([])
      await pool.query('UPDATE students SET teacher_id=$1 WHERE id=$2', [teacher.id, student.id])
      const contact = { course, student: student.id, field: 'father', phone }
      const verify = {
        ...contact,
        action: 'verify',
        topic: 'permission',
        source: 'inPerson',
        language: 'ar',
        purposes: ['general'],
        id: randomUUID(),
      }
      expect((await post(teacher, verify)).status).toBe(403)
      expect((await post(admin, verify)).status).toBe(200)
      const result = await board(teacher)
      expect(result.managed).toBe(false)
      expect(result.people).toMatchObject([
        {
          studentId: student.id,
          groupId: teacher.id,
          contacts: [{ phone, purposes: ['general'] }],
        },
      ])
      const revision = result.people[0].contacts[0].revision
      const handoff = {
        ...contact,
        topic: 'general',
        action: 'handoff',
        revision,
        id: randomUUID(),
      }
      expect((await post(teacher, handoff)).status).toBe(200)
      expect(await (await post(teacher, handoff)).json()).toEqual({ replayed: true })
      await pool.query('UPDATE students SET father_phone=NULL WHERE id=$1', [student.id])
      expect((await assign(admin)).status).toBe(200)
      expect((await board(teacher)).people[0].contacts[0].purposes).toEqual([])
      await pool.query('UPDATE students SET teacher_id=NULL WHERE id=$1', [student.id])
      expect(await board(teacher)).toMatchObject({ people: [], activity: [] })
      expect((await post(teacher, handoff)).status).toBe(403)
    } finally {
      await fixture.close()
    }
  },
  30_000,
)
const roomList = z.object({
  rooms: z.array(
    z.object({
      courseId: z.uuid(),
      groupId: z.string(),
      courseOpen: z.boolean(),
      canPost: z.boolean(),
      activeStudentCount: z.int().nonnegative().nullable(),
    }),
  ),
})
const directRoom = z.strictObject({
  peerId: z.uuid(),
  peerName: z.string(),
  canPost: z.literal(true),
})
const directList = z.strictObject({ rooms: z.array(directRoom) })
const directContactList = z.strictObject({
  rooms: z.array(directRoom.extend({ peerRole: z.enum(['teacher', 'student']) })),
})

async function contacts(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return directContactList.parse(await response.json()).rooms
}

function teacherContacts(...rooms: DirectRoom[]) {
  return rooms.map((room) => ({ ...room, peerRole: 'teacher' }))
}

async function updateProfileName(
  origin: string,
  actor: { subject: string; cookie: string },
  name: string,
) {
  const response = await fetch(`${origin}/api/auth/update-user`, {
    method: 'POST',
    headers: {
      origin,
      cookie: actor.cookie,
      'x-user-id': actor.subject,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ name }),
    signal: AbortSignal.timeout(10_000),
  })
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ status: true })
}

integration(
  'uses the saved profile name for existing course messages, new messages and retries',
  async () => {
    if (!databaseUrl) throw new Error('Disposable database required')
    const fixture = await messagingFixture(databaseUrl)
    try {
      const { origin, pool } = fixture
      const [admin, student] = await Promise.all([
        fixture.staff('Administrator', 'administrator'),
        fixture.student('Messaging learner'),
      ])
      const courseId = await fixture.course('Profile name fixture')
      await fixture.enroll(courseId, student.id, null)
      const room = { courseId, groupId: 'unassigned' }
      const history = `history?${new URLSearchParams(room)}`
      const first = { ...room, id: randomUUID(), body: 'Sent before the profile update' }
      const send = async (input: typeof first) => {
        const response = await messagingRequest(origin, admin, 'send', input)
        expect(response.status).toBe(200)
        return sendResponse.parse(await response.json()).message
      }
      const read = async () => {
        const response = await messagingRequest(origin, student, history)
        expect(response.status).toBe(200)
        return messagePage.parse(await response.json()).messages
      }

      const original = await send(first)
      expect(original.senderName).toBe('Administrator')
      const name = 'Updated profile name'
      await updateProfileName(origin, admin, name)

      const renamed = { ...original, senderName: name }
      expect(await read()).toEqual([{ ...renamed, mine: false }])
      expect(await send(first)).toEqual(renamed)
      const second = await send({ ...first, id: randomUUID(), body: 'Sent after the update' })
      expect(second.senderName).toBe(name)
      expect(await read()).toEqual([
        { ...renamed, mine: false },
        { ...second, mine: false },
      ])

      await pool.query('DELETE FROM neon_auth."user" WHERE id = $1', [admin.subject])
      expect(await read()).toEqual([
        { ...original, mine: false },
        { ...second, mine: false },
      ])
    } finally {
      await fixture.close()
    }
  },
  30_000,
)

integration(
  'uses the current profile name for direct message history, sends and retries',
  async () => {
    if (!databaseUrl) throw new Error('Disposable database required')
    const fixture = await messagingFixture(databaseUrl)
    try {
      const { origin, pool } = fixture
      const [admin, student] = await Promise.all([
        fixture.staff('Administrator', 'administrator'),
        fixture.student('Messaging learner'),
      ])
      const first = { peerId: student.subject, id: randomUUID(), body: 'Sent before the rename' }
      const send = async (input: typeof first) => {
        const response = await messagingRequest(origin, admin, 'direct/send', input)
        expect(response.status).toBe(200)
        return sendResponse.parse(await response.json()).message
      }
      const read = async () => {
        const history = `direct/history?peerId=${admin.subject}`
        const response = await messagingRequest(origin, student, history)
        expect(response.status).toBe(200)
        return messagePage.parse(await response.json()).messages
      }

      const original = await send(first)
      expect(original.senderName).toBe('Administrator')
      const name = 'أحمد'
      await updateProfileName(origin, admin, name)

      const renamed = { ...original, senderName: name }
      expect(await read()).toEqual([{ ...renamed, mine: false }])
      expect(await send(first)).toEqual(renamed)
      const second = await send({ ...first, id: randomUUID(), body: 'Sent after the rename' })
      expect(second.senderName).toBe(name)
      expect(await read()).toEqual([
        { ...renamed, mine: false },
        { ...second, mine: false },
      ])

      await pool.query(`UPDATE neon_auth."user" SET name = '' WHERE id = $1`, [admin.subject])
      expect(await read()).toEqual([
        { ...original, mine: false },
        { ...second, mine: false },
      ])
    } finally {
      await fixture.close()
    }
  },
  30_000,
)

integration(
  'isolates course messaging, preserves retry identity and wakes between web instances',
  async () => {
    if (!databaseUrl) throw new Error('Disposable database required')
    const fixture = await messagingFixture(databaseUrl)
    try {
      const { origin, pool } = fixture
      const otherOrigin = await fixture.start()
      const [admin, teacher, otherTeacher, student, otherStudent, outsider] = await Promise.all([
        fixture.staff('Synthetic administrator', 'administrator'),
        fixture.staff('Group A teacher', 'teacher'),
        fixture.staff('Group B teacher', 'teacher'),
        fixture.student('Group A learner'),
        fixture.student('Group B learner'),
        fixture.withdrawnAccount('Withdrawn visitor'),
      ])
      const course = await fixture.course('Messaging fixture')
      const unrelated = await fixture.course('Unrelated course')
      const membership = await fixture.enroll(course, student.id, teacher.id)
      await fixture.enroll(course, otherStudent.id, otherTeacher.id)
      await fixture.enroll(unrelated, otherStudent.id, teacher.id)
      const [groupMate, anotherGroupMate, legacyLearner, withdrawnLearner] = await Promise.all([
        fixture.student('Group A classmate'),
        fixture.student('Group A classmate'),
        fixture.student('Legacy learner'),
        fixture.student('Withdrawn enrollment'),
      ])
      await fixture.enroll(course, groupMate.id, teacher.id)
      await fixture.enroll(course, anotherGroupMate.id, teacher.id)
      await fixture.enroll(course, legacyLearner.id, teacher.id)
      await pool.query('UPDATE students SET active = false WHERE id = $1', [legacyLearner.id])
      const withdrawn = await fixture.enroll(course, withdrawnLearner.id, teacher.id)
      await pool.query('UPDATE course_enrollments SET active = false WHERE id = $1', [withdrawn])
      const endpoint = (groupId: string, courseId = course) =>
        `history?${new URLSearchParams({ courseId, groupId })}`
      const room = endpoint(teacher.id)
      const announcement = endpoint('announcements')
      const groupMembers = (groupId: string, courseId = course) =>
        `members?${new URLSearchParams({ courseId, groupId })}`
      const write = (groupId: string, body: string) => ({
        id: randomUUID(),
        courseId: course,
        groupId,
        body,
      })
      const call = (actor: typeof student | typeof outsider, path: string, body?: unknown) =>
        messagingRequest(origin, actor, path, body)

      const rooms = await call(student, 'rooms')
      expect(rooms.status).toBe(200)
      expect(rooms.headers.get('cache-control')).toContain('no-store')
      expect(roomList.parse(await rooms.json()).rooms).toEqual([
        {
          courseId: course,
          groupId: 'announcements',
          courseOpen: true,
          canPost: false,
          activeStudentCount: null,
        },
        {
          courseId: course,
          groupId: teacher.id,
          courseOpen: true,
          canPost: true,
          activeStudentCount: 4,
        },
      ])
      expect((await call(outsider, 'rooms')).status).toBe(403)
      expect((await call(legacyLearner, room)).status).toBe(200)
      expect((await call(withdrawnLearner, room)).status).toBe(403)
      expect((await call(otherStudent, room)).status).toBe(403)
      expect((await call(otherTeacher, room)).status).toBe(403)
      expect((await call(student, endpoint('announcements', unrelated))).status).toBe(403)
      const members = await call(student, groupMembers(teacher.id))
      expect(members.status).toBe(200)
      expect(members.headers.get('cache-control')).toContain('no-store')
      expect(membersSchema.parse(await members.json()).members).toEqual([
        'Group A classmate',
        'Group A classmate',
        'Group A learner',
        'Legacy learner',
      ])
      expect((await call(otherStudent, groupMembers(teacher.id))).status).toBe(403)
      expect((await call(otherTeacher, groupMembers(teacher.id))).status).toBe(403)
      expect((await call(outsider, groupMembers(teacher.id))).status).toBe(403)
      expect((await call(student, groupMembers(teacher.id, unrelated))).status).toBe(403)
      expect((await call(admin, groupMembers('announcements'))).status).toBe(403)
      expect((await call(student, 'send', write('announcements', 'Denied'))).status).toBe(403)
      expect((await call(student, 'send', write(otherTeacher.id, 'Denied'))).status).toBe(403)
      const initial = messagePage.parse(await (await call(student, room)).json())
      expect(initial.messages).toEqual([])

      const first = write(teacher.id, 'First course message')
      expect(
        (
          await messagingRequest(origin, student, 'send', first, {
            origin: 'https://other.invalid',
          })
        ).status,
      ).toBe(403)
      expect(
        (
          await messagingRequest(origin, student, room, undefined, {
            'x-user-id': otherStudent.subject,
          })
        ).status,
      ).toBe(401)
      const created = await call(student, 'send', first)
      expect(created.ok).toBe(true)
      const { message } = sendResponse.parse(await created.json())
      expect(message).toMatchObject({
        id: first.id,
        body: first.body,
        senderName: 'Group A learner',
        mine: true,
      })
      expect(sendResponse.parse(await (await call(student, 'send', first)).json()).message).toEqual(
        message,
      )
      expect((await call(student, 'send', { ...first, body: 'Changed retry' })).status).toBe(409)
      const post = write('announcements', 'Course-wide announcement')
      expect((await call(teacher, 'send', post)).ok).toBe(true)
      expect(
        messagePage.parse(await (await call(otherStudent, announcement)).json()).messages,
      ).toMatchObject([{ id: post.id, body: post.body, mine: false }])

      const started = performance.now()
      const receiving = messagingRequest(
        otherOrigin,
        teacher,
        `${room}&after=${message.sequence}&wait=1`,
      )
      await delay(150)
      const second = write(teacher.id, 'Cross-instance reply')
      expect((await call(student, 'send', second)).ok).toBe(true)
      expect(messagePage.parse(await (await receiving).json()).messages).toMatchObject([
        { id: second.id, body: second.body, mine: false },
      ])
      expect(performance.now() - started).toBeLessThan(4000)

      for (let batch = 0; batch < 6; batch++) {
        const responses = await Promise.all(
          Array.from({ length: 10 }, (_, index) =>
            call(
              index % 2 ? student : teacher,
              'send',
              write(teacher.id, `Message ${batch}.${index}`),
            ),
          ),
        )
        expect(responses.every((response) => response.ok)).toBe(true)
        await Promise.all(responses.map((response) => response.arrayBuffer()))
      }
      const latest = messagePage.parse(await (await call(admin, room)).json())
      expect(latest).toMatchObject({ hasMore: true })
      expect(latest.messages).toHaveLength(50)
      const earliest = latest.messages[0].sequence
      const older = messagePage.parse(
        await (await call(admin, `${room}&before=${earliest}`)).json(),
      )
      const all = [...older.messages, ...latest.messages]
      expect(older.hasMore).toBe(false)
      expect(all).toHaveLength(62)
      expect(new Set(all.map(({ sequence }) => sequence)).size).toBe(62)
      expect(all.map(({ sequence }) => sequence)).toEqual(
        all.map(({ sequence }) => sequence).sort((a, b) => a - b),
      )
      expect(all[0].id).toBe(first.id)
      expect(all[1].id).toBe(second.id)

      const revoked = messagingRequest(
        otherOrigin,
        student,
        `${room}&after=${all[all.length - 1].sequence}&wait=1`,
      )
      await delay(100)
      await pool.query('UPDATE course_enrollments SET teacher_id = $1 WHERE id = $2', [
        null,
        membership,
      ])
      expect((await call(admin, 'send', write(teacher.id, 'After reassignment'))).ok).toBe(true)
      expect((await revoked).status).toBe(403)
      expect((await call(student, endpoint('unassigned'))).status).toBe(200)
      expect((await call(student, groupMembers(teacher.id))).status).toBe(403)
      const unassignedMembers = await call(student, groupMembers('unassigned'))
      expect(unassignedMembers.status).toBe(200)
      expect(membersSchema.parse(await unassignedMembers.json()).members).toEqual([
        'Group A learner',
      ])
      expect(roomList.parse(await (await call(student, 'rooms')).json()).rooms).toContainEqual({
        courseId: course,
        groupId: 'unassigned',
        courseOpen: true,
        canPost: true,
        activeStudentCount: 1,
      })
      await pool.query('UPDATE course_enrollments SET active = false WHERE id = $1', [membership])
      expect((await call(student, announcement)).status).toBe(403)
      await pool.query('UPDATE courses SET open = false WHERE id = $1', [course])
      expect(roomList.parse(await (await call(otherStudent, 'rooms')).json()).rooms).toContainEqual(
        {
          courseId: course,
          groupId: 'announcements',
          courseOpen: false,
          canPost: false,
          activeStudentCount: null,
        },
      )
      expect((await call(otherStudent, announcement)).status).toBe(200)
      const archivedMembers = await call(otherStudent, groupMembers(otherTeacher.id))
      expect(archivedMembers.status).toBe(200)
      expect(membersSchema.parse(await archivedMembers.json()).members).toEqual(['Group B learner'])
      expect((await call(admin, 'send', write('announcements', 'Closed course'))).status).toBe(403)
    } finally {
      await fixture.close()
    }
  },
  60_000,
)

integration(
  'keeps direct messages private, delivers replies across instances and rechecks assignment',
  async () => {
    if (!databaseUrl) throw new Error('Disposable database required')
    const fixture = await messagingFixture(databaseUrl)
    const sockets: Socket[] = []
    try {
      const { origin, pool } = fixture
      const otherOrigin = await fixture.start()
      const [
        teacher,
        otherTeacher,
        admin,
        student,
        otherStudent,
        unassigned,
        inactive,
        pending,
        temporary,
        expired,
      ] = await Promise.all([
        fixture.staff('Assigned teacher', 'teacher'),
        fixture.staff('Other teacher', 'teacher'),
        fixture.staff('Private chat administrator', 'administrator'),
        fixture.student('Linked student'),
        fixture.student('Other student'),
        fixture.student('Unassigned student'),
        fixture.student('Inactive student'),
        fixture.student('Pending student'),
        fixture.student('Temporary-password student'),
        fixture.student('Expired student'),
      ])
      const unlinked = randomUUID()
      await pool.query('UPDATE students SET teacher_id = $1 WHERE id = ANY($2::uuid[])', [
        teacher.id,
        [student.id, inactive.id, pending.id, temporary.id, expired.id],
      ])
      await pool.query('UPDATE students SET teacher_id = $1 WHERE id = $2', [
        otherTeacher.id,
        otherStudent.id,
      ])
      await pool.query('INSERT INTO students (id, name, teacher_id) VALUES ($1, $2, $3)', [
        unlinked,
        'Unlinked student',
        teacher.id,
      ])
      await pool.query('UPDATE students SET active = false WHERE id = $1', [student.id])
      await pool.query('UPDATE app_accounts SET active = false WHERE auth_user_id = $1', [
        inactive.subject,
      ])
      await pool.query(
        `UPDATE app_accounts SET invitation_requires_setup = true, invitation_request_id = gen_random_uuid()
         WHERE auth_user_id = $1`,
        [pending.subject],
      )
      await pool.query(
        'UPDATE app_accounts SET password_is_temporary = true WHERE auth_user_id = $1',
        [temporary.subject],
      )
      await pool.query(
        "UPDATE app_accounts SET expires_at = now() - interval '1 day' WHERE auth_user_id = $1",
        [expired.subject],
      )
      const target = z.object({ room: directRoom.nullable() })
      const call = (actor: typeof student, path: string, body?: unknown) =>
        messagingRequest(origin, actor, `direct/${path}`, body)
      const tutorRoom = { peerId: teacher.subject, peerName: 'Assigned teacher', canPost: true }
      const otherTutorRoom = {
        peerId: otherTeacher.subject,
        peerName: 'Other teacher',
        canPost: true,
      }
      const learnerRoom = { peerId: student.subject, peerName: 'Linked student', canPost: true }
      const learnerContact = { ...learnerRoom, peerRole: 'student' }
      const otherLearner = {
        peerId: otherStudent.subject,
        peerName: 'Other student',
        canPost: true,
        peerRole: 'student',
      }
      const unassignedLearner = {
        peerId: unassigned.subject,
        peerName: 'Unassigned student',
        canPost: true,
        peerRole: 'student',
      }
      const profile = `target?studentId=${student.id}`
      const history = (peer: typeof student) => `history?peerId=${peer.subject}`
      const thread = (peer: typeof student) => `room?peerId=${peer.subject}`
      const post = (peer: typeof student, body: string) => ({
        id: randomUUID(),
        peerId: peer.subject,
        body,
      })

      const profileResponse = await call(teacher, profile)
      expect(profileResponse.headers.get('cache-control')).toContain('no-store')
      expect(target.parse(await profileResponse.json()).room).toEqual(learnerRoom)
      expect(target.parse(await (await call(admin, profile)).json()).room).toEqual(learnerRoom)
      expect(target.parse(await (await call(otherTeacher, profile)).json()).room).toBeNull()
      expect(await contacts(await call(teacher, 'contacts'))).toEqual([
        learnerContact,
        ...teacherContacts(otherTutorRoom),
      ])
      expect(await contacts(await call(otherTeacher, 'contacts'))).toEqual([
        ...teacherContacts(tutorRoom),
        otherLearner,
      ])
      expect(await contacts(await call(admin, 'contacts'))).toEqual([
        ...teacherContacts(tutorRoom),
        learnerContact,
        otherLearner,
        ...teacherContacts(otherTutorRoom),
        unassignedLearner,
      ])
      expect((await call(student, 'contacts')).status).toBe(403)
      for (const id of [unlinked, inactive.id, pending.id, temporary.id, expired.id]) {
        expect(
          target.parse(await (await call(teacher, `target?studentId=${id}`)).json()).room,
        ).toBeNull()
      }
      expect(await (await call(teacher, thread(student))).json()).toEqual({ room: learnerRoom })
      expect((await call(student, thread(teacher))).status).toBe(403)
      expect((await call(student, 'send', post(teacher, 'Unsolicited'))).status).toBe(403)
      expect((await call(otherTeacher, history(student))).status).toBe(403)
      expect((await call(teacher, 'send', post(otherStudent, 'Outside the roster'))).status).toBe(
        403,
      )
      expect(directList.parse(await (await call(teacher, 'rooms')).json()).rooms).toEqual([])
      expect(
        messagePage.parse(await (await call(teacher, history(student))).json()).messages,
      ).toEqual([])

      await pool.query('UPDATE students SET active = true WHERE id = $1', [student.id])
      const hints = [0, 0, 0]
      await Promise.all(
        [teacher, student, otherTeacher].map((actor, index) => {
          const socket = io(otherOrigin, {
            auth: { userId: actor.subject },
            extraHeaders: { Cookie: actor.cookie, Origin: otherOrigin },
            transports: ['websocket'],
            timeout: 4_000,
            reconnection: false,
            autoConnect: false,
          })
          sockets.push(socket)
          socket.on('workspace:changed', () => hints[index]++)
          return new Promise<void>((resolve, reject) => {
            socket.once('connect', resolve)
            socket.once('connect_error', reject)
            socket.connect()
          })
        }),
      )

      await pool.query(await readFile('neon/032-direct-messaging.sql', 'utf8'))
      const first = post(student, 'First private message')
      const sent = sendResponse.parse(await (await call(teacher, 'send', first)).json()).message
      expect(sent).toMatchObject({ id: first.id, body: first.body, mine: true })
      const teacherChatMigration = await readFile('neon/033-teacher-direct-messaging.sql', 'utf8')
      await pool.query(teacherChatMigration)
      await pool.query(teacherChatMigration)
      expect(sendResponse.parse(await (await call(teacher, 'send', first)).json()).message).toEqual(
        sent,
      )
      expect((await call(teacher, 'send', { ...first, body: 'Changed retry' })).status).toBe(409)
      expect(directList.parse(await (await call(teacher, 'rooms')).json()).rooms).toEqual([
        learnerRoom,
      ])
      expect(directList.parse(await (await call(student, 'rooms')).json()).rooms).toEqual([
        tutorRoom,
      ])
      expect(directList.parse(await (await call(admin, 'rooms')).json()).rooms).toEqual([])
      expect(
        messagePage.parse(await (await call(admin, history(student))).json()).messages,
      ).toEqual([])
      expect((await call(otherStudent, history(teacher))).status).toBe(403)
      expect(
        messagePage.parse(await (await call(student, history(teacher))).json()).messages,
      ).toMatchObject([
        { id: first.id, body: first.body, senderName: 'Assigned teacher', mine: false },
      ])

      const started = performance.now()
      const receiving = messagingRequest(
        otherOrigin,
        teacher,
        `direct/${history(student)}&after=${sent.sequence}&wait=1`,
      )
      await delay(150)
      const reply = post(teacher, 'Private reply')
      expect((await call(student, 'send', reply)).ok).toBe(true)
      expect(messagePage.parse(await (await receiving).json()).messages).toMatchObject([
        { id: reply.id, body: reply.body, senderName: 'Linked student', mine: false },
      ])
      expect(performance.now() - started).toBeLessThan(4000)
      await expect.poll(() => hints).toEqual([2, 2, 0])

      await pool.query(await readFile('neon/034-pending-teacher-direct-messaging.sql', 'utf8'))
      await pool.query(await readFile('neon/039-retire-student-active.sql', 'utf8'))
      await pool.query('UPDATE students SET teacher_id = $1, active = false WHERE id = $2', [
        otherTeacher.id,
        student.id,
      ])
      expect(await contacts(await call(teacher, 'contacts'))).toEqual(
        teacherContacts(otherTutorRoom),
      )
      expect(await contacts(await call(otherTeacher, 'contacts'))).toEqual([
        ...teacherContacts(tutorRoom),
        learnerContact,
        otherLearner,
      ])
      expect((await call(teacher, history(student))).status).toBe(403)
      expect((await call(student, 'send', post(teacher, 'After reassignment'))).status).toBe(403)
      expect(directList.parse(await (await call(student, 'rooms')).json()).rooms).toEqual([])
      expect(
        messagePage.parse(await (await call(otherTeacher, history(student))).json()).messages,
      ).toEqual([])
      await pool.query('UPDATE app_accounts SET active = false WHERE auth_user_id = $1', [
        student.subject,
      ])
      expect(await contacts(await call(admin, 'contacts'))).toEqual([
        ...teacherContacts(tutorRoom),
        otherLearner,
        ...teacherContacts(otherTutorRoom),
        unassignedLearner,
      ])
      expect(target.parse(await (await call(admin, profile)).json()).room).toBeNull()
      expect((await call(admin, 'send', post(student, 'After withdrawal'))).status).toBe(403)
    } finally {
      sockets.forEach((socket) => socket.disconnect())
      await fixture.close()
    }
  },
  60_000,
)

integration(
  'lists teachers before setup, opens their staff chats by sign-in link and isolates each pair',
  async () => {
    if (!databaseUrl) throw new Error('Disposable database required')
    const fixture = await messagingFixture(databaseUrl)
    try {
      const { origin, pool } = fixture
      const otherOrigin = await fixture.start()
      const [
        alice,
        bob,
        cara,
        inactive,
        expired,
        pending,
        temporary,
        unapproved,
        admin,
        otherAdmin,
        student,
      ] = await Promise.all([
        fixture.staff('Alice', 'teacher'),
        fixture.staff('Bob', 'teacher'),
        fixture.staff('Cara', 'teacher'),
        fixture.staff('Inactive teacher', 'teacher'),
        fixture.staff('Expired teacher', 'teacher'),
        fixture.staff('Pending teacher', 'teacher'),
        fixture.staff('Temporary-password teacher', 'teacher'),
        fixture.staff('Unapproved teacher', 'teacher'),
        fixture.staff('Administrator', 'administrator'),
        fixture.staff('Other administrator', 'administrator'),
        fixture.student('Assigned student'),
      ])
      await pool.query('UPDATE teachers SET active = false WHERE id = $1', [inactive.id])
      await pool.query("UPDATE teachers SET expires_at = now() - interval '1 day' WHERE id = $1", [
        expired.id,
      ])
      await pool.query(
        `UPDATE app_accounts SET invitation_requires_setup = true, invitation_request_id = gen_random_uuid()
         WHERE auth_user_id = $1`,
        [pending.subject],
      )
      await pool.query('DELETE FROM neon_auth.session WHERE "userId" = $1', [pending.subject])
      await pool.query(
        'UPDATE app_accounts SET password_is_temporary = true WHERE auth_user_id = $1',
        [temporary.subject],
      )
      await pool.query('DELETE FROM app_accounts WHERE auth_user_id = $1', [unapproved.subject])
      await pool.query('UPDATE students SET teacher_id = $1 WHERE id = $2', [
        pending.id,
        student.id,
      ])

      const aliceRoom = { peerId: alice.subject, peerName: 'Alice', canPost: true }
      const bobRoom = { peerId: bob.subject, peerName: 'Bob', canPost: true }
      const caraRoom = { peerId: cara.subject, peerName: 'Cara', canPost: true }
      const pendingRoom = { peerId: pending.subject, peerName: 'Pending teacher', canPost: true }
      const temporaryRoom = {
        peerId: temporary.subject,
        peerName: 'Temporary-password teacher',
        canPost: true,
      }
      const adminRoom = { peerId: admin.subject, peerName: 'Administrator', canPost: true }
      const call = (actor: typeof alice, path: string, body?: unknown) =>
        messagingRequest(origin, actor, `direct/${path}`, body)
      const list = async (actor: typeof alice) => {
        const response = await call(actor, 'rooms')
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('private, no-store')
        return directList.parse(await response.json()).rooms
      }
      const history = (peer: typeof alice) => `history?peerId=${peer.subject}`
      const room = (peer: typeof alice) => `room?peerId=${peer.subject}`

      expect(await contacts(await call(alice, 'contacts'))).toEqual(
        teacherContacts(bobRoom, caraRoom, pendingRoom, temporaryRoom),
      )
      expect(await contacts(await call(bob, 'contacts'))).toEqual(
        teacherContacts(aliceRoom, caraRoom, pendingRoom, temporaryRoom),
      )
      expect(await contacts(await call(admin, 'contacts'))).toEqual([
        ...teacherContacts(aliceRoom),
        {
          peerId: student.subject,
          peerName: 'Assigned student',
          peerRole: 'student',
          canPost: true,
        },
        ...teacherContacts(bobRoom, caraRoom, pendingRoom, temporaryRoom),
      ])
      expect(await contacts(await call(temporary, 'contacts'))).toEqual(
        teacherContacts(aliceRoom, bobRoom, caraRoom, pendingRoom),
      )
      for (const actor of [student, inactive, expired, unapproved]) {
        expect((await call(actor, 'contacts')).status).toBe(403)
      }
      expect(await list(alice)).toEqual([])
      expect(await list(bob)).toEqual([])
      expect((await call(alice, room(alice))).status).toBe(403)
      expect(await (await call(alice, room(temporary))).json()).toEqual({ room: temporaryRoom })
      expect((await call(admin, room(otherAdmin))).status).toBe(403)
      expect((await call(admin, history(otherAdmin))).status).toBe(403)
      expect(await (await call(alice, room(bob))).json()).toEqual({ room: bobRoom })
      expect(await (await call(bob, history(alice))).json()).toEqual({
        messages: [],
        hasMore: false,
      })
      expect(
        (
          await messagingRequest(origin, alice, 'direct/contacts', undefined, {
            'x-user-id': bob.subject,
          })
        ).status,
      ).toBe(401)
      expect(
        (
          await messagingRequest(origin, alice, 'direct/contacts', undefined, {
            origin: 'https://other.invalid',
          })
        ).status,
      ).toBe(403)

      const first = { id: randomUUID(), peerId: bob.subject, body: 'First teacher message' }
      const sent = sendResponse.parse(await (await call(alice, 'send', first)).json()).message
      expect(sent).toMatchObject({
        id: first.id,
        body: first.body,
        senderName: 'Alice',
        mine: true,
      })
      expect(sendResponse.parse(await (await call(alice, 'send', first)).json()).message).toEqual(
        sent,
      )
      expect((await call(alice, 'send', { ...first, body: 'Changed retry' })).status).toBe(409)
      expect(await list(alice)).toEqual([bobRoom])
      expect(await list(bob)).toEqual([aliceRoom])
      expect(await list(cara)).toEqual([])
      expect(await (await call(cara, history(alice))).json()).toEqual({
        messages: [],
        hasMore: false,
      })
      expect((await call(cara, 'send', { ...first, peerId: alice.subject })).status).toBe(409)
      expect(messagePage.parse(await (await call(admin, history(alice))).json()).messages).toEqual(
        [],
      )

      const started = performance.now()
      const receiving = messagingRequest(
        otherOrigin,
        alice,
        `direct/${history(bob)}&after=${sent.sequence}&wait=1`,
      )
      await delay(150)
      const reply = { id: randomUUID(), peerId: alice.subject, body: 'Teacher reply' }
      const replied = sendResponse.parse(await (await call(bob, 'send', reply)).json()).message
      expect(replied.sequence).toBeGreaterThan(sent.sequence)
      expect(messagePage.parse(await (await receiving).json())).toEqual({
        messages: [{ ...replied, mine: false }],
        hasMore: false,
      })
      expect(performance.now() - started).toBeLessThan(4000)
      expect(messagePage.parse(await (await call(bob, history(alice))).json()).messages).toEqual([
        { ...sent, mine: false },
        replied,
      ])
      const [firstSubject, secondSubject] = [alice.subject, bob.subject].sort()
      const stored = await pool.query(
        'SELECT staff_subject, student_subject FROM direct_messages WHERE id IN ($1, $2) ORDER BY sequence',
        [first.id, reply.id],
      )
      const storedPair = { staff_subject: firstSubject, student_subject: secondSubject }
      expect(stored.rows).toEqual([storedPair, storedPair])

      expect(await (await call(admin, room(pending))).json()).toEqual({ room: pendingRoom })
      const opening = { id: randomUUID(), peerId: pending.subject, body: 'Administrator message' }
      expect((await call(admin, 'send', { ...opening, peerId: otherAdmin.subject })).status).toBe(
        403,
      )
      const opened = sendResponse.parse(await (await call(admin, 'send', opening)).json()).message
      expect(opened).toMatchObject({ id: opening.id, senderName: 'Administrator', mine: true })
      const invite = await fetch(`${origin}/api/admin/accounts/create-sign-in-link`, {
        method: 'POST',
        headers: {
          origin,
          cookie: admin.cookie,
          'x-user-id': admin.subject,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ authUserId: pending.subject }),
        signal: AbortSignal.timeout(10_000),
      })
      expect(invite.status).toBe(200)
      const { code } = signInLinkResponseSchema.parse(await invite.json())
      const signedIn = await fetch(`${origin}/api/auth/sign-in/invitation`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
        signal: AbortSignal.timeout(10_000),
      })
      expect(signedIn.status).toBe(200)
      expect(await signedIn.json()).toMatchObject({ user: { id: pending.subject } })
      const cookie = signedIn.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .find((value) => value.includes('session_token='))
      if (!cookie) throw new Error('Sign-in link did not set a session cookie')
      const invitedTeacher = { ...pending, cookie }
      expect(await list(invitedTeacher)).toEqual([adminRoom])
      expect(await (await call(invitedTeacher, room(admin))).json()).toEqual({ room: adminRoom })
      expect(
        messagePage.parse(
          await (
            await messagingRequest(otherOrigin, invitedTeacher, `direct/${history(admin)}`)
          ).json(),
        ).messages,
      ).toEqual([{ ...opened, mine: false }])
      expect(await contacts(await call(invitedTeacher, 'contacts'))).toEqual(
        teacherContacts(aliceRoom, bobRoom, caraRoom, temporaryRoom),
      )
      expect((await call(invitedTeacher, `target?studentId=${student.id}`)).status).toBe(403)
      expect((await call(invitedTeacher, history(student))).status).toBe(403)
      expect((await call(student, history(invitedTeacher))).status).toBe(403)
      expect((await messagingRequest(origin, invitedTeacher, 'rooms')).status).toBe(403)
      const response = { id: randomUUID(), peerId: admin.subject, body: 'Reply to administrator' }
      const answered = sendResponse.parse(
        await (await call(invitedTeacher, 'send', response)).json(),
      ).message
      expect(answered).toMatchObject({ id: response.id, senderName: 'Pending teacher', mine: true })
      expect(await list(admin)).toEqual([pendingRoom])
      expect(await list(alice)).toEqual([bobRoom])
      expect(
        messagePage.parse(await (await call(admin, history(pending))).json()).messages,
      ).toEqual([opened, { ...answered, mine: false }])
      expect(
        messagePage.parse(await (await call(invitedTeacher, history(admin))).json()).messages,
      ).toEqual([{ ...opened, mine: false }, answered])
      for (const peer of [admin, pending]) {
        expect(messagePage.parse(await (await call(cara, history(peer))).json()).messages).toEqual(
          [],
        )
      }
      const [adminFirst, adminSecond] = [admin.subject, pending.subject].sort()
      const adminPair = { staff_subject: adminFirst, student_subject: adminSecond }
      const adminMessages = await pool.query(
        'SELECT staff_subject, student_subject FROM direct_messages WHERE id IN ($1, $2) ORDER BY sequence',
        [opening.id, response.id],
      )
      expect(adminMessages.rows).toEqual([adminPair, adminPair])

      await pool.query("UPDATE teachers SET access_mode = 'read_only' WHERE id = $1", [admin.id])
      expect((await call(admin, 'contacts')).status).toBe(403)
      expect((await call(admin, history(pending))).status).toBe(403)
      expect((await call(admin, 'send', { ...opening, id: randomUUID() })).status).toBe(403)
      expect((await call(invitedTeacher, history(admin))).status).toBe(403)

      await pool.query('UPDATE app_accounts SET active = false WHERE auth_user_id = $1', [
        bob.subject,
      ])
      expect(await contacts(await call(alice, 'contacts'))).toEqual(
        teacherContacts(caraRoom, pendingRoom, temporaryRoom),
      )
      expect(await list(alice)).toEqual([])
      expect((await call(alice, room(bob))).status).toBe(403)
      expect((await call(alice, history(bob))).status).toBe(403)
      expect((await call(alice, 'send', first)).status).toBe(403)
      expect((await call(bob, 'contacts')).status).toBe(403)
      expect((await call(bob, history(alice))).status).toBe(403)
    } finally {
      await fixture.close()
    }
  },
  60_000,
)

integration(
  'delivers poll updates across instances and serves original media only to current room members',
  async () => {
    if (!databaseUrl) throw new Error('Disposable database required')
    const fixture = await messagingFixture(databaseUrl)
    try {
      const { origin, pool } = fixture
      const otherOrigin = await fixture.start()
      const [teacher, student, outsider] = await Promise.all([
        fixture.staff('Poll teacher', 'teacher'),
        fixture.student('Poll learner'),
        fixture.student('Unenrolled learner'),
      ])
      const courseId = await fixture.course('Poll and media course')
      const membership = await fixture.enroll(courseId, student.id, teacher.id)
      const group = { courseId, groupId: teacher.id }
      const announcement = { courseId, groupId: 'announcements' }
      const ballot = { id: randomUUID(), ...announcement }
      const question = {
        ...ballot,
        body: 'Which day?',
        poll: { options: ['Monday', 'Tuesday'], multiple: true },
      }
      const call = (actor: typeof student, path: string, body?: unknown) =>
        messagingRequest(origin, actor, path, body)
      const sent = sentMessageSchema
      expect((await call(student, 'send', question)).status).toBe(403)
      const first = sent.parse(await (await call(teacher, 'send', question)).json()).message
      expect(first.poll).toMatchObject({ question: question.body, selected: [], canVote: true })
      expect(sent.parse(await (await call(teacher, 'send', question)).json()).message).toEqual(
        first,
      )
      expect(
        (await call(teacher, 'send', { ...question, poll: { ...question.poll, multiple: false } }))
          .status,
      ).toBe(409)
      expect((await call(outsider, 'vote', { ...ballot, choices: [0] })).status).toBe(403)
      expect((await call(student, 'vote', { ...ballot, choices: [2] })).ok).toBe(false)
      const history = new URLSearchParams({
        ...announcement,
        after: String(first.sequence),
        wait: '1',
        polls: ballot.id,
      })
      const started = performance.now()
      const receiving = messagingRequest(otherOrigin, teacher, `history?${history}`)
      await delay(150)
      expect((await call(student, 'vote', { ...ballot, choices: [0, 1] })).ok).toBe(true)
      const result = await receiving
      expect(result.ok).toBe(true)
      expect(await result.json()).toMatchObject({
        messages: [],
        pollUpdates: [
          { id: ballot.id, poll: { options: [{ votes: 1 }, { votes: 1 }], selected: [] } },
        ],
      })
      expect(performance.now() - started).toBeLessThan(4000)
      const voters = new URLSearchParams(ballot)
      expect(await (await call(teacher, `poll-voters?${voters}`)).json()).toMatchObject({
        options: [
          { label: 'Monday', voters: ['Poll learner'] },
          { label: 'Tuesday', voters: ['Poll learner'] },
        ],
      })
      expect((await call(student, 'vote', { ...ballot, choices: [] })).ok).toBe(true)
      expect(await (await call(teacher, `poll-voters?${voters}`)).json()).toMatchObject({
        options: [{ voters: [] }, { voters: [] }],
      })

      const png = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9lHh0AAAAASUVORK5CYII=',
        'base64',
      )
      const metadata = { ...group, id: randomUUID(), body: '', kind: 'image' }
      const upload = (body: string, payload: Uint8Array<ArrayBuffer> = Uint8Array.from(png)) => {
        const form = new FormData()
        form.set('metadata', JSON.stringify({ ...metadata, body }))
        form.set('file', new Blob([payload], { type: 'image/png' }), 'pixel.png')
        return fetch(`${origin}/api/messages/media`, {
          method: 'POST',
          headers: { origin, cookie: student.cookie, 'x-user-id': student.subject },
          body: form,
          signal: AbortSignal.timeout(10_000),
        })
      }
      expect((await upload('', Uint8Array.of(1, 2, 3))).ok).toBe(false)
      const posted = sent.parse(await (await upload('')).json()).message
      expect(posted).toMatchObject({
        id: metadata.id,
        body: '',
        attachment: {
          kind: 'image',
          mimeType: 'image/png',
          filename: 'pixel.png',
          bytes: png.length,
        },
      })
      expect(sent.parse(await (await upload('')).json()).message).toEqual(posted)
      expect((await upload('Changed caption')).status).toBe(409)
      const media = `${otherOrigin}/api/messages/media/${metadata.id}`
      expect((await fetch(media)).status).toBe(401)
      expect((await fetch(media, { headers: { cookie: outsider.cookie } })).status).toBe(403)
      const partial = await fetch(media, {
        headers: { cookie: teacher.cookie, range: 'bytes=0-7' },
      })
      expect(partial.status).toBe(206)
      expect(partial.headers.get('content-range')).toBe(`bytes 0-7/${png.length}`)
      expect(partial.headers.get('cache-control')).toContain('no-store')
      expect(partial.headers.get('x-content-type-options')).toBe('nosniff')
      expect(Buffer.from(await partial.arrayBuffer())).toEqual(png.subarray(0, 8))
      const head = await fetch(media, { method: 'HEAD', headers: { cookie: teacher.cookie } })
      expect(head.status).toBe(200)
      expect(head.headers.get('content-length')).toBe(String(png.length))
      const transcript = await call(teacher, `history?${new URLSearchParams(group)}`)
      expect(await transcript.json()).toMatchObject({
        messages: [{ id: metadata.id, attachment: posted.attachment }],
      })

      await pool.query('UPDATE courses SET open = false WHERE id = $1', [courseId])
      expect((await call(student, 'vote', { ...ballot, choices: [0] })).status).toBe(403)
      expect((await fetch(media, { headers: { cookie: student.cookie } })).ok).toBe(true)
      await pool.query('UPDATE course_enrollments SET active = false WHERE id = $1', [membership])
      expect((await fetch(media, { headers: { cookie: student.cookie } })).status).toBe(403)
    } finally {
      await fixture.close()
    }
  },
  45_000,
)

integration(
  'registers Web Push by authenticated session and rejects invalid endpoints',
  async () => {
    if (!databaseUrl) throw new Error('Disposable database required')
    const signingKey = createECDH('prime256v1')
    const publicKey = signingKey.generateKeys().toString('base64url')
    const privateKey = Buffer.alloc(32)
    const rawPrivateKey = signingKey.getPrivateKey()
    rawPrivateKey.copy(privateKey, privateKey.length - rawPrivateKey.length)
    vi.stubEnv('WEB_PUSH_VAPID_PRIVATE_KEY', privateKey.toString('base64url'))
    vi.stubEnv('WEB_PUSH_VAPID_SUBJECT', 'mailto:synthetic@example.test')
    try {
      const fixture = await messagingFixture(databaseUrl)
      try {
        const actor = await fixture.student('Push recipient', true)
        const other = await fixture.student('Different recipient')
        const push = (body?: unknown) => messagingRequest(fixture.origin, actor, 'push', body)
        expect(await (await push()).json()).toEqual({ publicKey })
        const subscription = {
          endpoint: `https://fcm.googleapis.com/fcm/send/${randomUUID()}`,
          keys: {
            p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
            auth: randomBytes(16).toString('base64url'),
          },
        }
        const subscribe = { action: 'subscribe', subscription, locale: 'ar' }
        const status = { action: 'status', endpoint: subscription.endpoint }
        for (const endpoint of [
          'http://fcm.googleapis.com/fcm/send/example',
          'https://fcm.googleapis.com.example.invalid/fcm/send/example',
          'https://127.0.0.1/push',
        ]) {
          expect(
            (await push({ ...subscribe, subscription: { ...subscription, endpoint } })).status,
          ).toBe(400)
        }
        expect(await (await push(status)).json()).toEqual({ subscribed: false })
        expect((await push(subscribe)).ok).toBe(true)
        expect(await (await push(status)).json()).toEqual({ subscribed: true })
        expect(
          await (await messagingRequest(fixture.origin, other, 'push', status)).json(),
        ).toEqual({ subscribed: false })
        expect((await push({ ...status, action: 'unsubscribe' })).ok).toBe(true)
        expect(await (await push(status)).json()).toEqual({ subscribed: false })
      } finally {
        await fixture.close()
      }
    } finally {
      vi.unstubAllEnvs()
    }
  },
  25_000,
)
