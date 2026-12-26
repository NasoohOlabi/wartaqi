import type { z } from 'zod'
import { studentContactPhoneFields, type studentContactPhoneSchema } from '../shared/neon'

export const phoneFields = studentContactPhoneFields.filter((field) => field !== 'otherPhoneLabel')
export const fixedPhoneFields = phoneFields.filter((field) => field !== 'otherPhone')

export type StudentContactPhoneValues = z.infer<typeof studentContactPhoneSchema>

export function studentContactPhoneValues(student: StudentContactPhoneValues | null) {
  const otherPhone = student?.otherPhone?.trim() || null
  return {
    personalPhone: student?.personalPhone?.trim() || null,
    fatherPhone: student?.fatherPhone?.trim() || null,
    motherPhone: student?.motherPhone?.trim() || null,
    otherPhone,
    otherPhoneLabel: (otherPhone && student?.otherPhoneLabel?.trim()) || null,
  }
}

export type ContactPhoneDraft = ReturnType<typeof studentContactPhoneValues>

export function studentContactPhoneChanges(draft: ContactPhoneDraft, saved: ContactPhoneDraft) {
  const values = studentContactPhoneValues(draft)
  const changes: StudentContactPhoneValues = {}
  for (const field of studentContactPhoneFields) {
    if (values[field] !== saved[field]) changes[field] = values[field]
  }
  return changes
}
