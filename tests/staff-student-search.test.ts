import { expect, test } from 'vitest-runner'
import { createStaffStudentSearch } from '../src/studentSearch'
import {
  readStudentSearchChoices,
  recordStudentSearchChoice,
  studentSearchHistoryKey,
} from '../src/studentSearchHistory'

const exact = { studentId: '1', name: 'Omar' }
const prefix = { studentId: '2', name: 'Omar Haddad', whatsapp: '+1 (202) 555-0147' }
const other = { studentId: '3', name: 'Omar Saleh', location: 'Haddad' }
const arabic = { studentId: '4', name: 'جُمعة', whatsapp: '0012025550199' }
const roster = [exact, prefix, other, arabic]

test('ranks repeated choices within close name matches and keeps exact names first', () => {
  const search = createStaffStudentSearch(roster, { locations: true })
  expect(search('Oma', new Map())).toEqual([exact, prefix, other])
  const choices = new Map([[other.studentId, 4]])
  expect(search('Oma', choices)).toEqual([other, exact, prefix])
  expect(search('Omar', choices)).toEqual([exact, other, prefix])
  expect(search('Omar Haddad', choices)[0]).toBe(prefix)
  expect(search('Haddad', choices)).toEqual([prefix, other])
  expect(search('Omr', choices)).toContain(other)

  const eligible = [arabic, prefix]
  expect(search('Omar', choices, eligible)).toEqual([prefix])
  expect(search(' ', choices, eligible)).toBe(eligible)
})

test('matches literal phone digits and retries Arabic keyboard letters', () => {
  const search = createStaffStudentSearch(roster)
  const choices = new Map([[arabic.studentId, 4]])
  expect(search('٢٠٢٥٥٥٠١٤٧', choices)).toEqual([prefix])
  expect(search('+1 (202) 555-0199', choices)).toEqual([arabic])
  expect(search('5550189', choices)).toEqual([])
  expect(search('55501', choices)).toEqual([prefix, arabic])
  expect(search('[lum', choices)).toEqual([arabic])
  expect(search('جُمعة', choices)).toEqual([arabic])
})

test('bounds and expires local choices per account and course', () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  }
  const now = 1760000000000
  for (let count = 0; count < 10; count++) {
    recordStudentSearchChoice(storage, 'account1-course1', 'preferred', now)
  }
  expect(readStudentSearchChoices(storage, 'account1-course1', now).get('preferred')).toBe(4)
  expect(readStudentSearchChoices(storage, 'account2-course1', now).size).toBe(0)
  expect(readStudentSearchChoices(storage, 'account1-course2', now).size).toBe(0)

  for (let index = 0; index < 38; index++) {
    recordStudentSearchChoice(storage, 'account1-course1', String(index), now)
  }
  const scoped = readStudentSearchChoices(storage, 'account1-course1', now)
  expect(scoped.size).toBe(32)
  expect(scoped.has('preferred')).toBe(false)
  expect(readStudentSearchChoices(storage, 'account1-course1', now + 90 * 86400000).size).toBe(0)

  for (let index = 0; index < 260; index++) {
    recordStudentSearchChoice(storage, `scope-${index}`, 'student', now)
  }
  expect(JSON.parse(values.get(studentSearchHistoryKey) ?? '')).toHaveLength(256)
  values.set(studentSearchHistoryKey, '<invalid>')
  expect(readStudentSearchChoices(storage, 'account1-course1', now).size).toBe(0)
  recordStudentSearchChoice(storage, 'account1-course1', 'preferred', now)
  expect(readStudentSearchChoices(storage, 'account1-course1', now).get('preferred')).toBe(1)
})
