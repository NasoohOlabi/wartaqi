import { ChevronDown } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { createLinkedAccountInputSchema } from '../shared/invitations'

export type RosterPerson =
  { role: 'student'; studentId: string } | { role: 'teacher'; teacherId: string }

export function PhoneOwnershipConfirmation({
  ar,
  checked,
  onChange,
}: {
  ar: boolean
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="phone-ownership-confirmation">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      {ar
        ? 'تحققت من رقم الهاتف مع صاحب الحساب.'
        : 'I confirmed this phone number with the account holder.'}
    </label>
  )
}

export function PersonAccountAccess({
  ar,
  initiallyOpen,
  children,
}: {
  ar: boolean
  initiallyOpen: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(initiallyOpen)
  return (
    <details
      className="panel role-section person-account-access"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <strong>{ar ? 'الوصول إلى الحساب' : 'Account access'}</strong>
        <ChevronDown className="account-chevron" size={18} aria-hidden="true" />
      </summary>
      {open && children}
    </details>
  )
}

export function CreateLinkedAccount({
  person,
  rosterPhone,
  eligible,
  disabled,
  save,
  ar,
}: {
  person: RosterPerson
  rosterPhone: string | null
  eligible: boolean
  disabled: boolean
  save: (path: string, input: unknown) => Promise<boolean>
  ar: boolean
}) {
  const [phoneDraft, setPhoneDraft] = useState<string>()
  const [confirmedPhone, setConfirmedPhone] = useState<string>()
  const [invalid, setInvalid] = useState(false)
  const phone = phoneDraft ?? rosterPhone ?? ''
  const confirmed = confirmedPhone === phone

  if (!eligible) {
    return (
      <p>
        {ar
          ? 'إنشاء حساب دخول غير متاح لهذا السجل.'
          : 'Account creation is unavailable for this record.'}
      </p>
    )
  }

  return (
    <form
      className="account-editor"
      onSubmit={(event) => {
        event.preventDefault()
        if (disabled || !confirmed) return
        const parsed = createLinkedAccountInputSchema.safeParse({
          ...person,
          phone,
          phoneConfirmed: true,
        })
        setInvalid(!parsed.success)
        if (parsed.success) void save('/api/admin/accounts/create-linked', parsed.data)
      }}
    >
      <fieldset className="linked-account-fields" disabled={disabled}>
        <p>{ar ? 'لا يوجد حساب مرتبط بهذا السجل.' : 'This record has no linked account.'}</p>
        <label>
          {ar ? 'رقم هاتف الدخول' : 'Sign-in phone number'}
          <input
            type="tel"
            dir="ltr"
            required
            maxLength={40}
            autoComplete="off"
            value={phone}
            onChange={(event) => {
              setPhoneDraft(event.target.value)
              setConfirmedPhone(undefined)
              setInvalid(false)
            }}
          />
        </label>
        <p className="muted">
          {person.role === 'student'
            ? ar
              ? 'سيُحفظ رقم الدخول أيضًا كرقم واتساب للطالب.'
              : 'The sign-in number will also be saved as the student’s WhatsApp number.'
            : ar
              ? 'سيُحفظ رقم الدخول أيضًا في ملف المعلم.'
              : 'The sign-in number will also be saved on the teacher’s profile.'}
        </p>
        {invalid && (
          <p role="alert">
            {ar
              ? 'أدخل رقم هاتف صحيحاً مع رمز البلد.'
              : 'Enter a valid phone number with country code.'}
          </p>
        )}
        <PhoneOwnershipConfirmation
          ar={ar}
          checked={confirmed}
          onChange={(checked) => setConfirmedPhone(checked ? phone : undefined)}
        />
        <button type="submit" className="primary" disabled={!confirmed || !phone.trim()}>
          {ar ? 'إنشاء حساب مرتبط' : 'Create linked account'}
        </button>
      </fieldset>
    </form>
  )
}
