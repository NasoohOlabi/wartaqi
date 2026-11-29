export { matchesText, rankStudents } from '../shared/studentSearch'

import { matchesText } from '../shared/studentSearch'

function digits(value: string) {
  return value
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => {
      const code = digit.charCodeAt(0)
      return String(code - (code >= 0x6f0 ? 0x6f0 : 0x660))
    })
    .replace(/[^0-9]/g, '')
}

export function matchesRosterStudent(
  student: { name: string; location?: string | null; whatsapp?: string | null },
  query: string,
) {
  const formatted = query
    .normalize('NFKC')
    .replace(/\p{Bidi_Control}/gu, '')
    .trim()
  if (!formatted) return true
  if (!/^[\s+().\-0-9\u0660-\u0669\u06f0-\u06f9]+$/.test(formatted))
    return matchesText(student.name, query) || matchesText(student.location ?? '', query)
  const term = digits(formatted)
  const phone = digits((student.whatsapp ?? '').normalize('NFKC'))
  const normalizedPhone = phone.startsWith('00') ? phone.slice(2) : phone
  const normalizedTerm = term.startsWith('00') ? term.slice(2) : term
  return !!normalizedTerm && normalizedPhone.includes(normalizedTerm)
}
