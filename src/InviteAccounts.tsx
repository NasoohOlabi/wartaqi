import { Copy } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import type { z } from 'zod'
import { NeonRequestError, request } from './neon'
import { StudentIdentityFields } from './StudentIdentityFields'
import { useStudentIdentity } from './useStudentIdentity'
import {
  invitationMessage,
  invitationRequestSchema,
  invitationResponseSchema,
  phoneSchema,
  teacherCreateInputSchema,
} from '../shared/invitations'
import { neonAdminBoardSchema, neonAdminStudentWriteSchema } from '../shared/neon'

const personSchema = invitationRequestSchema.shape.people.element
type Person = z.infer<typeof personSchema>
type Teacher = z.infer<typeof teacherCreateInputSchema>
type Student = z.infer<typeof neonAdminStudentWriteSchema>
type Invitation = z.infer<typeof invitationResponseSchema>['invitations'][number]
type InviteState =
  | { kind: 'editing' }
  | { kind: 'sending' }
  | { kind: 'uncertain'; input: CreateInput }
  | { kind: 'done'; invitation: Invitation }
  | { kind: 'roster-added'; role: 'student' | 'teacher'; authUserId?: string }
type CreateInput =
  | { kind: 'invite'; person: Person }
  | { kind: 'teacher'; teacher: Teacher }
  | { kind: 'student'; student: Student }

export function InviteAccounts({
  userId,
  ar,
  done,
  openAccount,
  onSendingChange,
  backLabel,
}: {
  userId: string
  ar: boolean
  done: () => void
  openAccount: (userId: string) => void
  onSendingChange: (sending: boolean) => void
  backLabel?: string
}) {
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [phone, setPhone] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [phoneError, setPhoneError] = useState(false)
  const [role, setRole] = useState<Person['role']>('teacher')
  const identity = useStudentIdentity()
  const optionalPhone = role !== 'administrator'
  const [state, setState] = useState<InviteState>({ kind: 'editing' })
  const sending = useRef(false)
  const requestId = useRef(crypto.randomUUID())
  async function submit(input: CreateInput) {
    if (sending.current) return
    sending.current = true
    onSendingChange(true)
    setState({ kind: 'sending' })
    try {
      if (input.kind !== 'invite') {
        const { path, body } =
          input.kind === 'teacher'
            ? { path: '/api/admin/teachers/create', body: input.teacher }
            : { path: '/api/admin/students', body: input.student }
        const board = neonAdminBoardSchema.parse(await request(path, userId, body))
        const account = board.accounts.find((account) =>
          input.kind === 'teacher'
            ? account.teacherId === input.teacher.teacherId
            : account.studentId === input.student.studentId,
        )
        setState({ kind: 'roster-added', role: input.kind, authUserId: account?.authUserId })
        return
      }
      const payload = invitationRequestSchema.parse({
        requestId: requestId.current,
        people: [input.person],
      })
      const result = invitationResponseSchema.parse(
        await request('/api/admin/accounts/invite', userId, payload),
      )
      const [invitation] = result.invitations
      if (!invitation || result.invitations.length !== 1) throw new Error('Unexpected response')
      setState({ kind: 'done', invitation })
    } catch (cause) {
      if (role === 'student' && cause instanceof NeonRequestError && cause.studentNameError) {
        identity.require(cause.studentNameError)
        setState({ kind: 'editing' })
      } else {
        setState({ kind: 'uncertain', input })
      }
    } finally {
      sending.current = false
      onSendingChange(false)
    }
  }
  if (state.kind === 'done') {
    return (
      <div className="invite-result">
        <h3 className="text-lg font-semibold">{ar ? 'تم إنشاء الحساب' : 'Account created'}</h3>
        <p className="muted">
          {ar
            ? 'أرسل الرسالة إلى صاحب الحساب بشكل خاص. ستختفي كلمة المرور عند مغادرة هذه الصفحة.'
            : 'Send this message privately to the account holder. The password disappears when you leave this page.'}
        </p>
        <CopyableInvitation invitation={state.invitation} ar={ar}>
          {backLabel && (
            <button type="button" className="secondary workspace-page-back" onClick={done}>
              {backLabel}
            </button>
          )}
        </CopyableInvitation>
      </div>
    )
  }
  if (state.kind === 'roster-added') {
    const authUserId = state.authUserId
    return (
      <div className="invite-result">
        <p role="status">
          {state.role === 'teacher'
            ? ar
              ? 'تمت إضافة المعلم.'
              : 'Teacher added.'
            : ar
              ? 'تمت إضافة الطالب.'
              : 'Student added.'}
        </p>
        {authUserId ? (
          <button type="button" className="primary" onClick={() => openAccount(authUserId)}>
            {ar ? 'فتح الحساب' : 'Open account'}
          </button>
        ) : (
          <p>
            {ar
              ? 'أضف رقم هاتف فريداً لإنشاء حساب.'
              : 'Add a unique phone number to create an account.'}
          </p>
        )}
        {backLabel && (
          <button type="button" className="secondary workspace-page-back" onClick={done}>
            {backLabel}
          </button>
        )}
      </div>
    )
  }
  return (
    <div className="role-editor">
      {state.kind === 'editing' && (
        <div className="role-fields">
          <label>
            {ar ? 'الاسم الأول' : 'First name'}
            <input
              dir="auto"
              maxLength={49}
              value={firstName}
              onChange={(e) => {
                setFirstName(e.target.value)
                identity.changeName()
              }}
            />
          </label>
          <label>
            {ar ? 'اسم العائلة' : 'Last name'}
            <input
              dir="auto"
              maxLength={49}
              value={lastName}
              onChange={(e) => {
                setLastName(e.target.value)
                identity.changeName()
              }}
            />
          </label>
          {role === 'student' && <StudentIdentityFields identity={identity} ar={ar} />}
          <label>
            {ar ? 'الدور' : 'Role'}
            <select
              value={role}
              onChange={(e) => {
                setRole(personSchema.shape.role.parse(e.target.value))
                identity.changeName()
              }}
            >
              <option value="teacher">{ar ? 'معلم' : 'Teacher'}</option>
              <option value="student">{ar ? 'طالب' : 'Student'}</option>
              <option value="administrator">{ar ? 'مسؤول' : 'Administrator'}</option>
            </select>
          </label>
          <label>
            {optionalPhone
              ? ar
                ? 'رقم الهاتف (اختياري)'
                : 'Phone number (optional)'
              : ar
                ? 'رقم الهاتف'
                : 'Phone number'}
            <input
              type="tel"
              dir="ltr"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value)
                setConfirmed(false)
                setPhoneError(false)
              }}
            />
          </label>
          <button
            type="button"
            className="secondary"
            aria-pressed={confirmed}
            disabled={!phone.trim()}
            onClick={() => setConfirmed(true)}
          >
            {confirmed
              ? ar
                ? 'تم تأكيد رقم الهاتف'
                : 'Phone number confirmed'
              : ar
                ? 'أكد رقم الهاتف بعد السؤال مباشرة'
                : 'Confirm phone number after asking directly'}
          </button>
          <button
            type="button"
            className="primary"
            disabled={
              !firstName.trim() ||
              (role !== 'student' && !lastName.trim()) ||
              (!confirmed && (!optionalPhone || !!phone.trim()))
            }
            onClick={() => {
              if (role === 'teacher') {
                const teacher = teacherCreateInputSchema.safeParse({
                  teacherId: requestId.current,
                  name: `${firstName.trim()} ${lastName.trim()}`,
                  ...(phone.trim() ? { phone, phoneConfirmed: confirmed } : {}),
                })
                if (teacher.success) void submit({ kind: 'teacher', teacher: teacher.data })
                else setPhoneError(true)
                return
              }
              if (role === 'student') {
                const identityFields = identity.read()
                if (!identityFields) return
                const normalized = phoneSchema.nullable().safeParse(phone.trim() || null)
                if (!normalized.success) {
                  setPhoneError(true)
                  return
                }
                const student = neonAdminStudentWriteSchema.parse({
                  studentId: requestId.current,
                  firstName,
                  lastName,
                  ...identityFields,
                  whatsapp: normalized.data,
                  group: '',
                  active: true,
                  teacherId: null,
                })
                void submit({ kind: 'student', student })
                return
              }
              const person = personSchema.safeParse({
                firstName,
                lastName,
                role,
                phone,
                phoneConfirmed: confirmed,
              })
              if (person.success) void submit({ kind: 'invite', person: person.data })
              else setPhoneError(true)
            }}
          >
            {role === 'teacher'
              ? ar
                ? 'إضافة معلم'
                : 'Add teacher'
              : role === 'student'
                ? ar
                  ? 'إضافة طالب'
                  : 'Add student'
                : ar
                  ? 'إنشاء حساب'
                  : 'Create account'}
          </button>
          {phoneError && (
            <p role="alert">
              {ar
                ? 'أدخل رقم هاتف صحيحاً مع رمز البلد.'
                : 'Enter a valid phone number with country code.'}
            </p>
          )}
        </div>
      )}
      {state.kind === 'sending' && <p role="status">{ar ? 'جارٍ الحفظ…' : 'Saving…'}</p>}
      {state.kind === 'uncertain' && (
        <>
          <p role="alert">
            {state.input.kind === 'invite'
              ? ar
                ? 'تعذر تأكيد النتيجة. ربما أُنشئ الحساب. عد إلى الحسابات وتحقق منه قبل المحاولة مجدداً، وأعد تعيين كلمة المرور عند الحاجة.'
                : 'The result could not be confirmed. The account may have been created. Return to Accounts and check before trying again. Reset the password if needed.'
              : ar
                ? 'تعذر تأكيد الحفظ. أعد المحاولة بأمان.'
                : 'The save could not be confirmed. Retry safely.'}
          </p>
          <button type="button" className="secondary" onClick={() => void submit(state.input)}>
            {ar ? 'إعادة المحاولة بأمان' : 'Retry safely'}
          </button>
        </>
      )}
      {backLabel && state.kind !== 'sending' && (
        <div className="role-actions">
          <button type="button" className="secondary workspace-page-back" onClick={done}>
            {backLabel}
          </button>
        </div>
      )}
    </div>
  )
}

export function CopyableInvitation({
  invitation,
  ar,
  children,
}: {
  invitation: Invitation
  ar: boolean
  children?: ReactNode
}) {
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'manual'>('idle')
  const messageField = useRef<HTMLTextAreaElement>(null)
  const text = invitationMessage(invitation, ar, window.location.origin)
  async function copyMessage() {
    try {
      await navigator.clipboard.writeText(text)
      setCopyStatus('copied')
    } catch {
      const field = messageField.current
      if (!field) return
      field.focus({ preventScroll: true })
      field.select()
      setCopyStatus('manual')
    }
  }
  return (
    <div className="invite-result">
      <label>
        <span>
          <bdi>
            {invitation.firstName} {invitation.lastName}
          </bdi>
        </span>
        <textarea
          className="invite-message"
          ref={messageField}
          readOnly
          rows={7}
          dir={ar ? 'rtl' : 'ltr'}
          value={text}
        />
      </label>
      <p role="status" className="muted">
        {copyStatus === 'copied' && (ar ? 'تم نسخ الرسالة' : 'Message copied')}
        {copyStatus === 'manual' &&
          (ar
            ? 'تعذّر النسخ التلقائي. الرسالة محدّدة، انسخها يدوياً.'
            : 'Automatic copy failed. The message is selected. Copy it manually.')}
      </p>
      <div className="role-actions">
        <button
          type="button"
          className="primary inline-flex items-center gap-2"
          onClick={() => void copyMessage()}
        >
          <Copy size={16} aria-hidden="true" />
          {ar ? 'نسخ الرسالة' : 'Copy message'}
        </button>
        {children}
      </div>
    </div>
  )
}
