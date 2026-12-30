import { z } from 'zod'
import { studentBirthYearSchema, studentFatherNameSchema } from './studentIdentity'

export const phoneSchema = z
  .string()
  .trim()
  .max(40)
  .transform((value) => {
    const digits = value.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => {
      const code = digit.charCodeAt(0)
      return String(code < 0x06f0 ? code - 0x0660 : code - 0x06f0)
    })
    const compact = digits.replace(/[ ()-]/g, '')
    return compact.startsWith('00')
      ? '+' + compact.slice(2)
      : /^09[0-9]{8}$/.test(compact)
        ? '+963' + compact.slice(1)
        : compact
  })
  .pipe(z.string().regex(/^\+[1-9][0-9]{6,14}$/))

export const verifiedPhoneInputSchema = z.strictObject({
  authUserId: z.string().min(1),
  phone: phoneSchema,
  phoneConfirmed: z.literal(true),
})

const teacherName = z.string().trim().min(1).max(100)
export const teacherCreateInputSchema = z.union([
  z.strictObject({ teacherId: z.uuid(), name: teacherName }),
  z.strictObject({
    teacherId: z.uuid(),
    name: teacherName,
    phone: phoneSchema,
    phoneConfirmed: z.literal(true),
  }),
])
export const teacherPhoneInputSchema = z.strictObject({
  teacherId: z.uuid(),
  phone: phoneSchema,
  phoneConfirmed: z.literal(true),
})
const teacherProfile = z.strictObject({ id: z.uuid(), name: teacherName })
export const teacherSaveInputSchema = z.union([
  teacherProfile,
  teacherProfile.extend({ phone: z.null() }),
  teacherProfile.extend({ phone: phoneSchema, phoneConfirmed: z.literal(true) }),
])

const linkedAccountPhone = { phone: phoneSchema, phoneConfirmed: z.literal(true) }
export const createLinkedAccountInputSchema = z.discriminatedUnion('role', [
  z.strictObject({ role: z.literal('student'), studentId: z.uuid(), ...linkedAccountPhone }),
  z.strictObject({ role: z.literal('teacher'), teacherId: z.uuid(), ...linkedAccountPhone }),
])

const name = z.string().trim().min(1).max(49)
const role = z.enum(['administrator', 'teacher', 'student'])
export const invitationRequestSchema = z.strictObject({
  requestId: z.uuid(),
  people: z
    .array(
      z
        .strictObject({
          firstName: name,
          lastName: name,
          fatherName: studentFatherNameSchema,
          birthYear: studentBirthYearSchema,
          role,
          phone: phoneSchema,
          phoneConfirmed: z.literal(true),
        })
        .refine(
          ({ role, fatherName, birthYear }) =>
            role === 'student' || (!fatherName && birthYear == null),
        ),
    )
    .min(1)
    .max(50),
})
export const invitationProfileSchema = z.object({
  verifiedPhone: z.string().nullable(),
  phone: z.string().nullable(),
  requiresSetup: z.boolean(),
})
const newPassword = z.string().min(8).max(128)
export const invitationSetupInputSchema = z.strictObject({ newPassword })
export const invitationProfileInputSchema = z.strictObject({
  phone: z
    .string()
    .trim()
    .max(40)
    .regex(/^\+?[0-9 ()-]+$/)
    .refine(
      (value) => value.replace(/\D/g, '').length >= 7 && value.replace(/\D/g, '').length <= 15,
    ),
  currentPassword: z.string().min(1).max(128),
  newPassword: newPassword.optional(),
})
export const invitationResponseSchema = z.object({
  invitations: z.array(
    z.object({
      firstName: name,
      lastName: name,
      role,
      phone: phoneSchema,
      temporaryPassword: z.string(),
    }),
  ),
})

export const phoneSignInPath = '/?page=app&login=phone'

export const invitationCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
export const signInLinkResponseSchema = z.object({ code: invitationCodeSchema })

export function signInLinkMessage(
  name: string,
  code: string,
  ar: boolean,
  origin: string,
  courseId?: string,
) {
  const course = courseId ? `&course=${encodeURIComponent(courseId)}` : ''
  const url = `${origin}/?page=app#invite=${code}${course}`
  return ar
    ? `مرحباً ${name}،\nافتح هذا الرابط لتسجيل الدخول إلى وارتق على جهازك. يعمل الرابط مرة واحدة وتنتهي صلاحيته بعد سبعة أيام.\n${url}`
    : `Hello ${name},\nOpen this link to sign in to Wartaq on your device. It works once and expires in seven days.\n${url}`
}

export function invitationMessage(
  item: z.infer<typeof invitationResponseSchema>['invitations'][number],
  ar: boolean,
  origin: string,
) {
  const identifier = item.phone
  const url = origin + phoneSignInPath
  if (ar) {
    return `مرحباً ${item.firstName} ${item.lastName}،\nافتح الرابط وأدخل رقم هاتفك وكلمة المرور للدخول إلى وارتق.\n${url}\nرقم الهاتف: ${identifier}\nكلمة المرور المؤقتة: ${item.temporaryPassword}`
  }
  return `Hello ${item.firstName} ${item.lastName},\nOpen this link and enter your phone number and password to use Wartaq.\n${url}\nPhone: ${identifier}\nTemporary password: ${item.temporaryPassword}`
}
