import { communityDiff as compareCommunity } from '@nasooholabi/sanad-core/messaging'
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
  const directory = students.map((student) => ({
    id: student.studentId,
    name: student.name,
    phones: [student.whatsapp, ...phoneFields.map((field) => student[field])].map((phone) =>
      internationalPhone(phone ?? ''),
    ),
    student,
  }))
  const { missing, review, matched, extra } = compareCommunity(directory, expected, phones, null)
  return {
    missing: missing.map(({ student }) => student),
    review: review.map(({ student }) => student),
    matched: matched.map(({ student }) => student),
    extra,
  }
}
