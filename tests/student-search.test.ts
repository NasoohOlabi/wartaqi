import Fuse from 'fuse.js'
import { expect, test } from 'vitest-runner'
import {
  createRosterFilter,
  createStudentNameFilter,
  createStudentSearch,
  createTextFilter,
  matchesRosterStudent,
  matchesText,
  rankStudents,
} from '../src/studentSearch'
import type { Student } from '../shared/ledger'

const students: Student[] = [
  { kind: 'student', studentId: '1', name: 'Omar', group: '', active: true },
  { kind: 'student', studentId: '2', name: 'سَلْمى إبراهيم', group: '', active: true },
  { kind: 'student', studentId: '3', name: 'Martin', group: '', active: true },
]

test('search normalizes and ranks fuzzy names', () => {
  expect(rankStudents(students, 'OMR').map((student) => student.name)).toEqual(['Omar'])
  expect(rankStudents(students, 'سلمى').map((student) => student.name)).toEqual(['سَلْمى إبراهيم'])
  expect(rankStudents(students, ' ابرا ').map((student) => student.name)).toEqual(['سَلْمى إبراهيم'])
  expect(rankStudents(students, '')).toBe(students)
  expect(rankStudents(students, '   ')).toBe(students)
  expect(rankStudents(students, 'not found')).toEqual([])
  expect(matchesText('سَلْمى إبراهيم', 'ابرا')).toBe(true)
  expect(matchesText('سَلْمى إبراهيم', 'ابرا')).toBe(true)
  expect(matchesText('Martin', 'xz')).toBe(false)
})

function previousNormalize(value: string) {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[أإآٱ]/g, 'ا')
    .toLocaleLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
}

function previousOptions(term: string) {
  return { ignoreLocation: true, threshold: term.length < 3 ? 0 : 0.34 }
}

function previousMatchesText(value: string, query: string) {
  const term = previousNormalize(query)
  if (!term) return true
  return Fuse.match(term, previousNormalize(value), previousOptions(term)).isMatch
}

function previousRank<T extends { name: string }>(people: T[], query: string) {
  const term = previousNormalize(query)
  if (!term) return people
  const entries = people.map((student) => ({ student, name: previousNormalize(student.name) }))
  return new Fuse(entries, { ...previousOptions(term), keys: ['name'] })
    .search(term)
    .map(({ item }) => item.student)
}

function previousDigits(value: string) {
  return value
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => {
      const code = digit.charCodeAt(0)
      return String(code - (code >= 0x6f0 ? 0x6f0 : 0x660))
    })
    .replace(/[^0-9]/g, '')
}

function previousRoster(
  student: { name: string; location?: string | null; whatsapp?: string | null },
  query: string,
) {
  const formatted = query
    .normalize('NFKC')
    .replace(/\p{Bidi_Control}/gu, '')
    .trim()
  if (!formatted) return true
  if (!/^[\s+().\-0-9\u0660-\u0669\u06f0-\u06f9]+$/.test(formatted))
    return (
      previousMatchesText(student.name, query) || previousMatchesText(student.location ?? '', query)
    )
  const term = previousDigits(formatted)
  const phone = previousDigits((student.whatsapp ?? '').normalize('NFKC'))
  const normalizedPhone = phone.startsWith('00') ? phone.slice(2) : phone
  const normalizedTerm = term.startsWith('00') ? term.slice(2) : term
  return !!normalizedTerm && normalizedPhone.includes(normalizedTerm)
}

const people = [
  { id: 'omar', name: 'Omar' },
  { id: 'haddad', name: 'Mira Haddad' },
  { id: 'hadad', name: 'Mira Hadad' },
  { id: 'hadar', name: 'Mira Hadar' },
  { id: 'hadat', name: 'Mira Hadat' },
  { id: 'martin', name: 'Martin' },
  { id: 'john', name: 'John Smith' },
  { id: 'salma', name: 'سَلْمى إبراهيم' },
  { id: 'ahmad-hamza', name: 'أحمد' },
  { id: 'ahmad', name: 'احمد' },
  { id: 'ibrahim', name: 'إبراهيم' },
  { id: 'osama', name: 'ٱسامة' },
  { id: 'amina', name: 'Ámina' },
  { id: 'nour', name: 'Nour  Haddad' },
  { id: 'bo', name: 'Bo' },
  { id: 'a', name: 'A' },
  { id: 'blank', name: '' },
  { id: 'room', name: 'Room 12' },
  { id: 'omar-again', name: 'Omar' },
]

const queries = [
  '',
  '   ',
  'َ',
  'a',
  'om',
  'OMR',
  'omar',
  'xz',
  'Ma',
  'mira hada',
  'mira hadd',
  'jhon',
  'smith',
  'سلمى',
  ' ابرا ',
  'احمد',
  'أحمد',
  'اسامة',
  'amina',
  'Ámina',
  'nour had',
  '12',
  'not found',
]

test('a reused index matches fresh Fuse rank for Arabic and English names', () => {
  const search = createStudentSearch(people)
  for (const query of [...queries, ...queries]) {
    expect(search(query)).toEqual(previousRank(people, query))
    expect(rankStudents(people, query)).toEqual(previousRank(people, query))
  }
  expect(search('')).toBe(people)
  expect(search('mira hada')).toEqual(previousRank(people, 'mira hada'))
  expect(search('om')).toEqual(previousRank(people, 'om'))
  expect(search('mira hada')).toEqual(previousRank(people, 'mira hada'))
})

test('text filters keep the caller order for the same inclusion', () => {
  const filter = createTextFilter(people, (person) => person.name)
  const reversed = [...people].reverse()
  const outsider = { id: 'out', name: 'Outside Zephyr' }
  for (const query of [...queries, ...queries]) {
    expect(filter(query)).toEqual(
      people.filter((person) => previousMatchesText(person.name, query)),
    )
    expect(filter(query, reversed)).toEqual(
      reversed.filter((person) => previousMatchesText(person.name, query)),
    )
    expect(matchesText('سَلْمى إبراهيم', query)).toBe(previousMatchesText('سَلْمى إبراهيم', query))
  }
  const subset = [people[4], people[0], outsider]
  expect(filter('omar', subset)).toEqual(
    subset.filter((person) => previousMatchesText(person.name, 'omar')),
  )
  expect(filter('zeph', [outsider])).toEqual(
    [outsider].filter((person) => previousMatchesText(person.name, 'zeph')),
  )
})

test('attendance name search retries English keyboard positions in Arabic', () => {
  const first = { name: 'طالب جمعة' }
  const second = { name: 'جُمْعَة' }
  const bilal = { name: 'بلال' }
  const roster = [first, second, bilal, { name: 'ظافر' }]
  const search = createStudentNameFilter(roster)

  expect(search('[lum')).toEqual([first, second])
  expect(search(' [LU ', [second, first])).toEqual([second, first])
  expect(search('جمعة')).toEqual([first, second])
  expect(search('fbg')).toEqual([bilal])
  expect(search('  ', [second, first])).toEqual([second, first])
  expect(search('123')).toEqual([])
  expect(search('/')).toEqual([])
  expect(createRosterFilter(roster)('[lum')).toEqual([])
})

test('attendance name search gives typed matches priority in the visible rows', () => {
  const arabic = { name: 'جمعة' }
  const latin = { name: 'Slim' }
  const search = createStudentNameFilter([arabic, latin])

  expect(search('[lim')).toEqual([latin])
  expect(search('[lim', [arabic])).toEqual([arabic])
  expect(search('[lim')).toEqual([latin])
})

type RosterPerson = { name: string; location?: string | null; whatsapp?: string | null }

function expectRoster(roster: RosterPerson[], query: string) {
  const expected = roster.filter((student) => previousRoster(student, query))
  expect(roster.filter((student) => matchesRosterStudent(student, query))).toEqual(expected)
  expect(createRosterFilter(roster)(query)).toEqual(expected)
  return expected
}

test('roster search keeps raw phone text on the digit path', () => {
  const roster: RosterPerson[] = [
    { name: 'Omar', location: 'Cairo', whatsapp: '+1 (202) 555-0147' },
    { name: '123', location: '555 lane', whatsapp: null },
    { name: 'سلمى', location: 'حلب', whatsapp: '0012025550199' },
    { name: 'Martin', location: null, whatsapp: '۰۰۱۲۰۲۵۵۵۰۱۸۸' },
  ]
  const phoneQueries = [
    '',
    '   ',
    '+ - ()',
    '5550147',
    '+1 (202) 555-0147',
    '٠٠١٢٠٢٥٥٥٠١٤٧',
    '0012025550147',
    '5550199',
    '5550188',
    '555',
    '123',
    'Omar',
    'Omar 555',
    'cairo',
    'حلب',
    'lane',
    `\u202a+1 202 555 0147\u202c`,
    'xz',
  ]
  for (const query of phoneQueries) expectRoster(roster, query)
  expect(expectRoster(roster, '5550147').map((student) => student.name)).toEqual(['Omar'])
  expect(expectRoster(roster, '555')).toEqual([roster[0], roster[2], roster[3]])
  expect(expectRoster(roster, '123')).toEqual([])
  expect(expectRoster(roster, '+ - ()')).toEqual([])
  expect(expectRoster(roster, '')).toEqual(roster)
  expect(expectRoster(roster, 'Omar 555')).toEqual([])
  const named = [{ name: 'Omar', whatsapp: '+1 202 555 0147' }]
  expect(rankStudents(named, '555')).toEqual(previousRank(named, '555'))
  expect(rankStudents(named, '555')).toEqual([])
  expect(expectRoster(named, '555')).toEqual(named)
})

test('a changed dataset does not keep the previous index', () => {
  const list = [{ name: 'Omar' }, { name: 'Martin' }]
  const search = createStudentSearch(list)
  const filter = createTextFilter(list, (person) => person.name)
  expect(search('omar')).toEqual(previousRank(list, 'omar'))
  expect(search('')).toBe(list)
  list.push({ name: 'سَلْمى إبراهيم' })
  expect(search('سلمى')).toEqual(previousRank(list, 'سلمى'))
  expect(filter('سلمى')).toEqual(list.filter((person) => previousMatchesText(person.name, 'سلمى')))
  list[0] = { name: 'Karim' }
  expect(search('omar')).toEqual(previousRank(list, 'omar'))
  expect(search('karim')).toEqual(previousRank(list, 'karim'))
  expect(filter('karim')).toEqual(
    list.filter((person) => previousMatchesText(person.name, 'karim')),
  )
  const martin = list[1]
  if (!martin) throw new Error('missing student')
  martin.name = 'Nour'
  expect(search('mart')).toEqual(previousRank(list, 'mart'))
  expect(search('nour')).toEqual(previousRank(list, 'nour'))
  expect(filter('nour')).toEqual(list.filter((person) => previousMatchesText(person.name, 'nour')))

  const roster: RosterPerson[] = [{ name: 'Omar', location: 'Cairo', whatsapp: '+1 202 555 0147' }]
  const rosterFilter = createRosterFilter(roster)
  expect(rosterFilter('0147')).toEqual(roster.filter((student) => previousRoster(student, '0147')))
  const current = roster[0]
  if (!current) throw new Error('missing roster student')
  current.whatsapp = '+1 202 555 0199'
  expect(rosterFilter('0147')).toEqual([])
  expect(rosterFilter('0199')).toEqual(roster)
  current.location = 'حلب'
  expect(rosterFilter('cairo')).toEqual([])
  expect(rosterFilter('حلب')).toEqual(roster.filter((student) => previousRoster(student, 'حلب')))
  current.name = 'سلمى'
  expect(rosterFilter('omar')).toEqual([])
  expect(rosterFilter('سلمى')).toEqual(roster.filter((student) => previousRoster(student, 'سلمى')))
  const added = { name: 'Martin', location: null, whatsapp: '009639445550111' }
  roster.push(added)
  expect(rosterFilter('mart')).toEqual([added])
  expect(rosterFilter('944555')).toEqual([added])

  const other = [{ name: 'Nour Haddad' }]
  expect(rankStudents(other, 'nour')).toEqual(previousRank(other, 'nour'))
  expect(rankStudents(list, 'karim')).toEqual(previousRank(list, 'karim'))
})
