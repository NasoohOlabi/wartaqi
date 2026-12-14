import { z } from 'zod'

export const studentFatherNameSchema = z.string().trim().max(200).nullable().optional()
export const studentBirthYearSchema = z
  .number()
  .int()
  .min(1900)
  .max(new Date().getFullYear())
  .nullable()
  .optional()

export const studentNameErrorSchema = z.enum([
  'student_father_name_required',
  'student_birth_year_required',
  'student_duplicate',
])
export type StudentNameError = z.infer<typeof studentNameErrorSchema>
