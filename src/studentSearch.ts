export {
  createStudentSearch,
  createTextFilter,
  matchesText,
  rankStudents,
} from '../shared/studentSearch'

import {
  createTextFilter,
  createTextRanker,
  matchesText,
  normalizeSearchText,
} from '../shared/studentSearch'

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
    return matchNames(arabicKeyboardQuery(query), rows)
  }
}

function arabicKeyboardQuery(query: string) {
  return query.toLowerCase().replace(/./gu, (key) => arabicKeys[key] ?? key)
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

export function isStudentNameSearch(query: string) {
  return rosterQuery(query).kind === 'text' && !!normalizeSearchText(query)
}

function nameMatchCost(name: string, term: string, score: number) {
  if (name.startsWith(term)) return 0
  if (name.includes(' ' + term)) return 0.04
  if (name.includes(term)) return 0.08
  return 0.2 + score * 0.4
}

export function createStaffStudentSearch<T extends RosterStudent & { studentId: string }>(
  students: T[],
  { locations = false }: { locations?: boolean } = {},
) {
  const nameScores = createTextRanker(students, (student) => student.name)
  const matchLocations = createTextFilter(students, (student) => student.location ?? '')
  return (
    query: string,
    choices: ReadonlyMap<string, number>,
    rows: readonly T[] = students,
  ): readonly T[] => {
    const parsed = rosterQuery(query)
    if (parsed.kind === 'all') return rows
    if (parsed.kind === 'phone')
      return rows.filter((student) => phoneIncludes(student.whatsapp, parsed.term))

    let term = normalizeSearchText(parsed.query)
    if (!term) return rows
    let scores = nameScores(term)
    if (/[a-z]/i.test(query) && !rows.some((student) => scores.has(student))) {
      term = normalizeSearchText(arabicKeyboardQuery(term))
      scores = nameScores(term)
    }
    const names = rows.flatMap((student) => {
      const score = scores.get(student)
      if (score === undefined) return []
      const name = normalizeSearchText(student.name)
      const exact = name === term
      const boost = (choices.get(student.studentId) ?? 0) * 0.025
      return [{ student, exact, cost: exact ? 0 : nameMatchCost(name, term, score) - boost }]
    })
    names.sort((a, b) => Number(b.exact) - Number(a.exact) || a.cost - b.cost)
    const ranked = names.map(({ student }) => student)
    if (locations)
      ranked.push(...matchLocations(query, rows).filter((student) => !scores.has(student)))
    return ranked
  }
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
