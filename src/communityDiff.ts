import { internationalPhone } from './phoneFormat'
import { phoneFields, type StudentContactPhoneValues } from './studentContactPhoneValues'
export type Contact = StudentContactPhoneValues & {
  studentId: string
  name: string
  fatherName?: string | null
  birthYear?: number | null
  groupName?: string
  whatsapp?: string | null
}
export function communityDiff(students: Contact[], expected: Set<string>, phones: string[]) {
  const members = new Set(phones)
  const index = new Map<string, Contact[]>()
  const contacts = students.map((student) => {
    const numbers = new Set(
      [student.whatsapp, ...phoneFields.map((field) => student[field])].flatMap((raw) => {
        const number = internationalPhone(raw ?? '')
        return number ? [number] : []
      }),
    )
    for (const number of numbers) index.set(number, [...(index.get(number) ?? []), student])
    return { student, numbers: [...numbers] }
  })
  const missing: Contact[] = [],
    review: Contact[] = [],
    matched: Contact[] = []
  for (const { student, numbers } of contacts) {
    if (!expected.has(student.studentId)) continue
    const found = numbers.filter((n) => members.has(n))
    if (found.some((n) => index.get(n)?.length === 1)) matched.push(student)
    else if (!numbers.length || found.length) review.push(student)
    else missing.push(student)
  }
  const extra = [...members].flatMap((number) => {
    const candidates = index.get(number) ?? []
    return candidates.some((s) => expected.has(s.studentId))
      ? []
      : [{ number, names: candidates.map((s) => s.name) }]
  })
  return { missing, review, matched, extra }
}
