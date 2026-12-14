import { useEffect, useId, useRef } from 'react'
import type { StudentNameError } from '../shared/studentIdentity'
import type { useStudentIdentity } from './useStudentIdentity'

const maximumBirthYear = new Date().getFullYear()

const conflictMessages = {
  student_father_name_required: [
    'A student with this first and last name is already registered. Enter the father’s name.',
    'يوجد طالب مسجّل بهذا الاسم الأول واسم العائلة. أدخل اسم الأب.',
  ],
  student_birth_year_required: [
    'A student with these names is already registered. Enter the birth year.',
    'يوجد طالب مسجّل بهذه الأسماء. أدخل سنة الميلاد.',
  ],
  student_duplicate: [
    'A student with these names and birth year is already registered. Review the details before saving.',
    'يوجد طالب مسجّل بهذه الأسماء وسنة الميلاد. راجع البيانات قبل الحفظ.',
  ],
} satisfies Record<StudentNameError, [string, string]>

export function StudentIdentityFields({
  identity,
  ar,
  busy = false,
  showFather = false,
  showYear = false,
}: {
  identity: ReturnType<typeof useStudentIdentity>
  ar: boolean
  busy?: boolean
  showFather?: boolean
  showYear?: boolean
}) {
  const errorId = useId()
  const fatherField = useRef<HTMLInputElement>(null)
  const yearField = useRef<HTMLInputElement>(null)
  const alert = useRef<HTMLParagraphElement>(null)
  const { birthYear, fatherName, required, error } = identity
  const fatherInvalid = error === 'student_father_name_required'
  const yearInvalid = error === 'student_birth_year_required' || error === 'invalid_birth_year'
  useEffect(() => {
    if (busy) return
    if (fatherInvalid) fatherField.current?.focus()
    else if (yearInvalid) yearField.current?.focus()
    else if (error === 'student_duplicate') alert.current?.focus()
  }, [busy, error, fatherInvalid, yearInvalid])
  return (
    <>
      {(showFather || required || fatherName) && (
        <label>
          {ar ? 'اسم الأب' : 'Father’s name'}
          <input
            ref={fatherField}
            dir="auto"
            maxLength={200}
            readOnly={busy}
            aria-required={!!required || undefined}
            aria-invalid={fatherInvalid || undefined}
            aria-describedby={fatherInvalid ? errorId : undefined}
            value={fatherName}
            onChange={(event) => identity.changeFather(event.target.value)}
          />
        </label>
      )}
      {(showYear || required === 'year' || birthYear) && (
        <label>
          {ar ? 'سنة الميلاد' : 'Birth year'}
          <input
            ref={yearField}
            inputMode="numeric"
            dir="ltr"
            readOnly={busy}
            aria-required={required === 'year' || undefined}
            aria-invalid={yearInvalid || undefined}
            aria-describedby={yearInvalid ? errorId : undefined}
            value={birthYear}
            onChange={(event) => identity.changeYear(event.target.value)}
          />
        </label>
      )}
      {error && (
        <p ref={alert} id={errorId} role="alert" tabIndex={-1} className="col-span-full">
          {error === 'invalid_birth_year'
            ? ar
              ? `أدخل سنة ميلاد بين 1900 و${maximumBirthYear}.`
              : `Enter a birth year between 1900 and ${maximumBirthYear}.`
            : conflictMessages[error][ar ? 1 : 0]}
        </p>
      )}
    </>
  )
}
