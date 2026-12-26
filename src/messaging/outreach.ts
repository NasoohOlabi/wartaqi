import { z } from 'zod'
import { matchesText } from '../../shared/studentSearch'
import { internationalPhone } from '../phoneFormat'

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
  link: z
    .string()
    .regex(/^https:\/\/chat\.whatsapp\.com\/[\w-]{10,64}$/)
    .nullish(),
  replayed: z.boolean().optional(),
})
export type Board = z.infer<typeof outreach>
export type Contact = z.infer<typeof contact>
export type Person = z.infer<typeof person>
export type Action = Board['activity'][number]
export type Purpose = (typeof purposes)[number]
export function taskList(history: Action[]) {
  const tasks = new Map<string, Action>()
  for (const a of history) {
    const key = a.student + ':' + a.topic
    if (a.topic !== 'permission' && !tasks.has(key)) tasks.set(key, a)
  }
  return [...tasks.values()].sort((a, b) =>
    (a.due ?? a.at.slice(0, 10)).localeCompare(b.due ?? b.at.slice(0, 10)),
  )
}
export function findPeople(people: Person[], q: string) {
  const digits =
    internationalPhone(q) ??
    q
      .trim()
      .replace(/[ ()-]/g, '')
      .replace(/[٠-٩۰-۹]/g, (c) => String(c.charCodeAt(0) % 16))
  return people.filter(
    (p) =>
      !q.trim() ||
      (/^[+0-9]+$/.test(digits)
        ? p.contacts.some((c) => c.phone.includes(digits.replace(/^09/, '+9639')))
        : matchesText(p.name, q)),
  )
}
export function audience(people: Person[], group: string) {
  const used = new Set<string>()
  const ready: Person[] = [],
    review: Person[] = [],
    duplicates: Person[] = []
  for (const p of people) {
    if (group !== 'all' && p.groupId !== group) continue
    const choices = p.contacts.filter((c) => !c.blocked && c.purposes.includes('announcement'))
    const c = choices[0]
    if (!c || choices.length !== 1) review.push(p)
    else if (used.has(c.phone)) duplicates.push(p)
    else {
      used.add(c.phone)
      ready.push(p)
    }
  }
  return { ready, review, duplicates }
}
