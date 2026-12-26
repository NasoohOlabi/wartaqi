import { Accordion } from '@base-ui/react/accordion'
import { ChevronDown } from 'lucide-react'
import './student-contact-phones.css'
import { PhoneNumber } from './PhoneNumber'
import {
  fixedPhoneFields,
  phoneFields,
  studentContactPhoneValues,
  type ContactPhoneDraft,
  type StudentContactPhoneValues,
} from './studentContactPhoneValues'

const phoneLabels = {
  personalPhone: { en: 'Personal phone', ar: 'رقم الهاتف الشخصي' },
  fatherPhone: { en: 'Father’s phone', ar: 'رقم هاتف الأب' },
  motherPhone: { en: 'Mother’s phone', ar: 'رقم هاتف الأم' },
  otherPhone: { en: 'Other phone', ar: 'رقم هاتف آخر' },
} as const

type PhoneField = (typeof phoneFields)[number]

const sectionLabel = { en: 'Additional phone numbers', ar: 'أرقام هاتف إضافية' }

export function StudentContactPhones({
  phones,
  onChange,
  ar,
  readOnly,
}: {
  phones: ContactPhoneDraft
  onChange: (phones: ContactPhoneDraft) => void
  ar: boolean
  readOnly: boolean
}) {
  const language = ar ? 'ar' : 'en'

  function phoneInput(field: PhoneField) {
    return (
      <label key={field}>
        {phoneLabels[field][language]}
        <input
          type="tel"
          dir="ltr"
          maxLength={40}
          readOnly={readOnly}
          autoComplete="off"
          value={phones[field] ?? ''}
          onChange={(event) => onChange({ ...phones, [field]: event.target.value })}
        />
      </label>
    )
  }

  return (
    <Accordion.Root className="student-contact-phones">
      <Accordion.Item>
        <Accordion.Header render={<h2 />}>
          <Accordion.Trigger className="student-contact-phones-trigger" type="button">
            {sectionLabel[language]}
            <ChevronDown size={18} aria-hidden="true" />
          </Accordion.Trigger>
        </Accordion.Header>
        <Accordion.Panel>
          <div className="student-contact-phones-body">
            <div className="student-contact-phone-fields">{fixedPhoneFields.map(phoneInput)}</div>
            <div className="student-contact-phone-fields">
              {phoneInput('otherPhone')}
              <label>
                {ar ? 'تسمية الرقم' : 'Phone label'}
                <input
                  dir="auto"
                  maxLength={60}
                  readOnly={readOnly}
                  placeholder={ar ? 'مثلاً: المنزل، الأخت' : 'e.g. Home, Sister'}
                  value={phones.otherPhoneLabel ?? ''}
                  onChange={(event) => onChange({ ...phones, otherPhoneLabel: event.target.value })}
                />
              </label>
            </div>
          </div>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion.Root>
  )
}

export function StudentContactPhoneList({
  student,
  ar,
}: {
  student: StudentContactPhoneValues
  ar: boolean
}) {
  const phones = studentContactPhoneValues(student)
  const language = ar ? 'ar' : 'en'
  const contacts = phoneFields.flatMap((field) => {
    const value = phones[field]
    if (!value) return []
    const label =
      field === 'otherPhone'
        ? (phones.otherPhoneLabel ?? (ar ? 'آخر' : 'Other'))
        : phoneLabels[field][language]
    return [{ field, label, value }]
  })
  if (!contacts.length) return null

  return (
    <dl className="student-detail-contact-phones" aria-label={sectionLabel[language]}>
      {contacts.map(({ field, label, value }) => (
        <div key={field}>
          <dt>
            <bdi>{label}</bdi>
          </dt>
          <dd>
            <PhoneNumber value={value} part="dial" />
          </dd>
        </div>
      ))}
    </dl>
  )
}
