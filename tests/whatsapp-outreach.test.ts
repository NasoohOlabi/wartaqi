import { it, expect, vi } from 'vitest-runner'
import {
  audience,
  findPeople,
  prepareRecipientHandoff,
  taskList,
  type Person,
  type Action,
} from '../src/messaging/outreach'
import { sanitizedSearch, settingsDestination } from '../src/queryState'
const student: Person = {
  studentId: 'a',
  name: 'Sample',
  roster: 'North',
  groupId: 'one',
  groupName: 'Morning',
  contacts: [
    {
      field: 'mother',
      phone: '+963999123456',
      blocked: false,
      shared: true,
      revision: 'a',
      purposes: ['announcement'],
      language: 'ar',
    },
  ],
}
it('deduplicates verified family announcements and excludes unresolved destinations', () => {
  const second = { ...student, studentId: 'b' }
  const noPhone = { ...student, studentId: 'c', contacts: [] }
  const stopped = {
    ...student,
    studentId: 'd',
    contacts: student.contacts.map((c) => ({ ...c, blocked: true })),
  }
  const group = [student, second, noPhone, stopped]
  expect(audience(group, 'one')).toEqual({
    ready: [student],
    duplicates: [second],
    review: [noPhone, stopped],
  })
  expect(audience(group, '').ready).toEqual([])
  expect(findPeople(group, '٠٩٩٩١٢٣٤٥٦')).toEqual([student, second, stopped])
})
it('keeps task state separate by source date and ignores verification events', () => {
  const a: Action = {
    id: 'a',
    action: 'later',
    student: 's',
    topic: '2026-10-15',
    owner: 'T',
    field: 'mother',
    mine: true,
    due: '2026-10-18',
    at: '2026-10-16',
  }
  const later = { ...a, topic: '2026-10-16' }
  const done: Action = { ...a, action: 'close', due: null }
  expect(taskList([done, later, a, { ...a, topic: 'permission' }])).toEqual([done, later])
})
it('never carries contact text, drafts or phone numbers in message navigation', () => {
  const q = sanitizedSearch(
    '?page=app&view=messages&messageView=whatsapp&waPage=new&q=private&waStudent=invalid&waTask=invalid&phone=555&text=test',
  )
  expect(q.toString()).toBe('page=app&view=messages&messageView=whatsapp&waPage=new')
})
it('keeps only the selected contact, course and approved topic in a WhatsApp deep link', () => {
  const student = '10000000-0000-4000-8000-000000000001'
  const course = '10000000-0000-4000-8000-000000000002'
  const state = sanitizedSearch(
    `?page=app&view=messages&messageView=whatsapp&waPage=contact&waStudent=${student}&waCourse=${course}&waTask=2026-10-15&waDate=2026-10-15`,
  )
  expect(Object.fromEntries(state)).toMatchObject({
    waPage: 'contact',
    waStudent: student,
    waCourse: course,
    waTask: '2026-10-15',
    waDate: '2026-10-15',
  })
  state.set('messageView', 'new')
  expect(sanitizedSearch(state.toString()).toString()).toBe(
    'page=app&view=messages&messageView=new',
  )
})
it('keeps the profile follow-up on a general check-in even with a stale task', () => {
  const student = '10000000-0000-4000-8000-000000000001'
  const state = sanitizedSearch(
    `?page=app&view=messages&messageView=whatsapp&waPage=follow-up&waStudent=${student}&waTask=invite&text=private`,
  )
  expect(state.get('waStudent')).toBe(student)
  expect(state.get('waPage')).toBe('follow-up')
  expect(state.has('waTask')).toBe(false)
  expect(state.has('text')).toBe(false)
})
it('opens each Community destination from the course Settings hub', () => {
  for (const destination of [
    'whatsapp',
    'whatsapp-groups',
    'whatsapp-diff',
    'whatsapp-invites',
  ] as const) {
    expect(settingsDestination(destination)).toMatchObject({
      view: 'courses',
      courseView: destination,
      settingsSection: 'hub',
    })
  }
})

it('sends only the reviewed invitation fingerprint and copies the confirmed local draft', async () => {
  const contact = { ...student.contacts[0], purposes: ['invite'] }
  const link = 'https://chat.whatsapp.com/synthetic_invite'
  const confirm = vi.fn().mockResolvedValue({ link, replayed: false })
  const copy = vi.fn().mockResolvedValue(undefined)
  const invitation = { group: 'synthetic-group', generation: 4 }
  await expect(
    prepareRecipientHandoff(
      {
        contact,
        draft: 'Synthetic text',
        purpose: 'invite',
        invitation,
        signal: new AbortController().signal,
        online: () => true,
        copy,
      },
      confirm,
    ),
  ).resolves.toMatchObject({ copied: true, href: 'https://wa.me/963999123456' })
  expect(confirm).toHaveBeenCalledExactlyOnceWith({
    field: contact.field,
    phone: contact.phone,
    revision: contact.revision,
    ...invitation,
  })
  expect(copy).toHaveBeenCalledExactlyOnceWith('Synthetic text\n' + link)
})

it('keeps stale, replayed, and unapproved handoffs out of the clipboard', async () => {
  const controller = new AbortController()
  const pending = Promise.withResolvers<{ replayed: boolean }>()
  const copy = vi.fn()
  const confirm = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue({ replayed: true })
  const options = {
    contact: student.contacts[0],
    purpose: 'announcement' as const,
    draft: 'Synthetic text',
    signal: controller.signal,
    online: () => true,
    copy,
  }
  const handoff = prepareRecipientHandoff(options, confirm)
  controller.abort()
  pending.resolve({ replayed: false })
  await expect(handoff).resolves.toBeUndefined()
  const signal = new AbortController().signal
  await expect(prepareRecipientHandoff({ ...options, signal }, confirm)).resolves.toBeUndefined()
  await expect(
    prepareRecipientHandoff({ ...options, signal, purpose: 'general' }, confirm),
  ).resolves.toBeUndefined()
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(copy).not.toHaveBeenCalled()
})
