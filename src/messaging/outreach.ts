import {
  audience as reviewAudience,
  findPeople as findOutreachPeople,
  prepareHandoff,
  taskList as latestTasks,
  whatsappInvite,
} from '@nasooholabi/sanad-core/messaging'
import { z } from 'zod'
import { matchesText } from '../../shared/studentSearch'

export const purposes = ['general', 'absence', 'announcement', 'invite'] as const
const contact = z.object({
  field: z.enum(['father', 'mother', 'primary', 'personal', 'other']),
  phone: z.string().regex(/^\+[1-9]\d{6,14}$/),
  revision: z.string(),
  language: z.enum(['en', 'ar', '']),
  blocked: z.boolean(),
  shared: z.boolean(),
  purposes: z.array(z.enum(purposes)),
})
const person = z.object({
  studentId: z.uuid(),
  name: z.string(),
  roster: z.string(),
  groupId: z.uuid().nullable(),
  groupName: z.string(),
  contacts: z.array(contact),
})
export const outreach = z.object({
  course: z.string(),
  managed: z.boolean().default(false),
  courses: z.array(z.object({ id: z.uuid(), name: z.string() })),
  people: z.array(person),
  absent: z.array(z.uuid()),
  activity: z.array(
    z.object({
      id: z.uuid(),
      student: z.uuid(),
      action: z.enum([
        'verify',
        'stop',
        'wrong',
        'claim',
        'later',
        'handoff',
        'cancel',
        'sent',
        'reply',
        'waiting',
        'close',
        'review',
      ]),
      owner: z.string(),
      mine: z.boolean(),
      topic: z.string(),
      field: z.string(),
      at: z.string(),
      due: z.iso.date().nullable(),
    }),
  ),
})
export const receipt = z.object({
  link: z.string().refine(whatsappInvite).nullish(),
  replayed: z.boolean().optional(),
})
export type Board = z.infer<typeof outreach>
export type Contact = z.infer<typeof contact>
export type Person = z.infer<typeof person>
export type Action = Board['activity'][number]
export type Purpose = (typeof purposes)[number]
export type OutreachReceipt = z.infer<typeof receipt>

type HandoffOptions = Omit<Parameters<typeof prepareHandoff>[0], 'confirm' | 'purpose'> & {
  purpose: Purpose
  invitation?: { group: string; generation: number }
}

export async function prepareRecipientHandoff(
  { invitation, ...options }: HandoffOptions,
  confirm: (fields: Record<string, unknown>) => Promise<OutreachReceipt | undefined>,
) {
  if (options.purpose === 'invite' && !invitation) return
  return prepareHandoff({
    ...options,
    confirm: (contact) =>
      confirm(options.purpose === 'invite' ? { ...contact, ...invitation } : contact),
  })
}

export function taskList(history: Action[]) {
  return latestTasks(
    history.map((action) => ({
      recipientId: action.student,
      topic: action.topic,
      at: action.at,
      due: action.due,
      action,
    })),
  ).map(({ action }) => action)
}
export function findPeople(people: Person[], q: string) {
  return findOutreachPeople(people, q, '+9639', matchesText)
}
export function audience(people: Person[], group: string) {
  return reviewAudience(people, group, 'announcement')
}
