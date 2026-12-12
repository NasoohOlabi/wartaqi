export {
  createStudentSearch,
  createTextFilter,
  matchesText,
  rankStudents,
} from '../shared/studentSearch'

import { createTextFilter, matchesText } from '../shared/studentSearch'

// Arabic (101) letters at the corresponding US QWERTY key positions.
const arabicKeys: Partial<Record<string, string>> = {
  '`': 'ذ',
  q: 'ض',
  w: 'ص',
  e: 'ث',
  r: 'ق',
  t: 'ف',
  y: 'غ',
  u: 'ع',
  i: 'ه',
  o: 'خ',
  p: 'ح',
  '[': 'ج',
  ']': 'د',
  a: 'ش',
  s: 'س',
  d: 'ي',
  f: 'ب',
  g: 'ل',
  h: 'ا',
  j: 'ت',
  k: 'ن',
  l: 'م',
  ';': 'ك',
  "'": 'ط',
  z: 'ئ',
  x: 'ء',
  c: 'ؤ',
  v: 'ر',
  b: 'لا',
  n: 'ى',
  m: 'ة',
  ',': 'و',
  '.': 'ز',
  '/': 'ظ',
}

export function createStudentNameFilter<T extends { name: string }>(students: T[]) {
  const matchNames = createTextFilter(students, (student) => student.name)
  return (query: string, rows: readonly T[] = students) => {
    const matches = matchNames(query, rows)
    if (matches.length || !/[a-z]/i.test(query)) return matches
    const arabicQuery = query.toLowerCase().replace(/./gu, (key) => arabicKeys[key] ?? key)
    return matchNames(arabicQuery, rows)
  }
}

const phones = new Map<string, string>()
const phoneQuery = /^[\s+().\-0-9\u0660-\u0669\u06f0-\u06f9]+$/

type RosterStudent = {
  name: string
  location?: string | null
  whatsapp?: string | null
}

type RosterQuery =
  { kind: 'all' } | { kind: 'phone'; term: string } | { kind: 'text'; query: string }

function digits(value: string) {
  return value
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => {
      const code = digit.charCodeAt(0)
      return String(code - (code >= 0x6f0 ? 0x6f0 : 0x660))
    })
    .replace(/[^0-9]/g, '')
}

function rememberPhone(value: string, phone: string) {
  if (!phones.has(value) && phones.size >= 4000) {
    const oldest = phones.keys().next().value
    if (oldest !== undefined) phones.delete(oldest)
  }
  phones.set(value, phone)
}

function studentPhone(whatsapp: string | null | undefined) {
  const value = whatsapp ?? ''
  const found = phones.get(value)
  if (found !== undefined) return found
  const phone = digits(value.normalize('NFKC'))
  const next = phone.startsWith('00') ? phone.slice(2) : phone
  rememberPhone(value, next)
  return next
}

function rosterQuery(query: string): RosterQuery {
  const formatted = query
    .normalize('NFKC')
    .replace(/\p{Bidi_Control}/gu, '')
    .trim()
  if (!formatted) return { kind: 'all' }
  if (!phoneQuery.test(formatted)) return { kind: 'text', query }
  const term = digits(formatted)
  return { kind: 'phone', term: term.startsWith('00') ? term.slice(2) : term }
}

function phoneIncludes(whatsapp: string | null | undefined, term: string) {
  return !!term && studentPhone(whatsapp).includes(term)
}

export function matchesRosterStudent(student: RosterStudent, query: string) {
  const parsed = rosterQuery(query)
  switch (parsed.kind) {
    case 'all':
      return true
    case 'phone':
      return phoneIncludes(student.whatsapp, parsed.term)
    case 'text':
      return (
        matchesText(student.name, parsed.query) || matchesText(student.location ?? '', parsed.query)
      )
    default: {
      const exhaustive: never = parsed
      return exhaustive
    }
  }
}

export function createRosterFilter<T extends RosterStudent>(students: T[]) {
  const names = createTextFilter(students, (student) => student.name)
  const locations = createTextFilter(students, (student) => student.location ?? '')
  return (query: string) => {
    const parsed = rosterQuery(query)
    switch (parsed.kind) {
      case 'all':
        return [...students]
      case 'phone':
        return students.filter((student) => phoneIncludes(student.whatsapp, parsed.term))
      case 'text': {
        const nameHits = new Set(names(parsed.query))
        const locationHits = new Set(locations(parsed.query))
        return students.filter((student) => nameHits.has(student) || locationHits.has(student))
      }
      default: {
        const exhaustive: never = parsed
        return exhaustive
      }
    }
  }
}
