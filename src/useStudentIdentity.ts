import { useState } from 'react'
import { studentBirthYearSchema, type StudentNameError } from '../shared/studentIdentity'

type StudentIdentity = { fatherName?: string | null; birthYear?: number | null }
type IdentityError = StudentNameError | 'invalid_birth_year'

export function useStudentIdentity(initial?: StudentIdentity | null) {
  const [fatherName, setFatherName] = useState(initial?.fatherName ?? '')
  const [birthYear, setBirthYear] = useState(initial?.birthYear?.toString() ?? '')
  const [required, setRequired] = useState<'father' | 'year'>()
  const [error, setError] = useState<IdentityError>()
  return {
    fatherName,
    birthYear,
    required,
    error,
    require(error: StudentNameError) {
      setRequired(error === 'student_father_name_required' ? 'father' : 'year')
      setError(error)
    },
    changeName() {
      setRequired(undefined)
      setError(undefined)
    },
    changeFather(value: string) {
      setFatherName(value)
      if (required === 'year') setRequired('father')
      setError(undefined)
    },
    changeYear(value: string) {
      setBirthYear(value)
      setError(undefined)
    },
    read({ showYear }: { showYear?: boolean } = {}): StudentIdentity | undefined {
      const father = fatherName.trim()
      const year = birthYear.trim().replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => {
        const code = digit.charCodeAt(0)
        return String(code - (code < 0x06f0 ? 0x0660 : 0x06f0))
      })
      if (required && !father) {
        setError('student_father_name_required')
        return
      }
      if (required === 'year' && !year) {
        setError('student_birth_year_required')
        return
      }
      const parsed = studentBirthYearSchema.safeParse(year ? Number(year) : null)
      if (!parsed.success || (year && !/^\d{4}$/.test(year))) {
        setError('invalid_birth_year')
        return
      }
      setError(undefined)
      return {
        fatherName: father || (initial?.fatherName ? null : undefined),
        birthYear: parsed.data ?? (showYear ? null : undefined),
      }
    },
  }
}
