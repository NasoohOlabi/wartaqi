import { normalizeSearchText } from '../shared/studentSearch'

type Student = {
  studentId: string
  name: string
  fatherName?: string | null
  birthYear?: number | null
}

export function studentDisplayNames(students: readonly Student[]) {
  const counts = new Map<string, number>()
  const key = ({ name, fatherName }: Student) =>
    JSON.stringify([normalizeSearchText(name), normalizeSearchText(fatherName ?? '')])
  for (const student of students) {
    const identity = key(student)
    counts.set(identity, (counts.get(identity) ?? 0) + 1)
  }
  return (student: Student, { includeBirthYear = true } = {}) => {
    const qualifiers: (string | number)[] = []
    if (student.fatherName) qualifiers.push(student.fatherName)
    if (includeBirthYear && student.birthYear != null && (counts.get(key(student)) ?? 0) > 1)
      qualifiers.push(student.birthYear)
    return qualifiers.length ? `${student.name} (${qualifiers.join(' · ')})` : student.name
  }
}
