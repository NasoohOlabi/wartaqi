import { it, expect } from 'vitest-runner'
import { communityDiff } from '../src/communityDiff'

it('matches normalized family aliases conservatively across the whole register', () => {
  const students = [
    { name: 'A', studentId: 'a', fatherPhone: '٠٩٩٩١٢٣٤٥٦' },
    { name: 'B', studentId: 'b', whatsapp: '0999111111' },
    { name: 'C', studentId: 'c', motherPhone: '+963999111111' },
    { name: 'D', studentId: 'd', whatsapp: '0999222222' },
    { name: 'E', studentId: 'e', whatsapp: '0999333333' },
    { name: 'F', studentId: 'f' },
  ]
  const result = communityDiff(students, new Set(['a', 'b', 'd', 'f']), [
    '+963999123456',
    '+963999111111',
    '+963999333333',
    '+963999444444',
  ])
  expect(result.matched.map((s) => s.name)).toEqual(['A'])
  expect(result.review.map((s) => s.name)).toEqual(['B', 'F'])
  expect(result.missing.map((s) => s.name)).toEqual(['D'])
  expect(result.extra.map((s) => s.names)).toEqual([['E'], []])
})

it('does not count the same person twice or expose invalid member placeholders', () => {
  const student = {
    studentId: 'a',
    name: 'Synthetic student',
    whatsapp: '٠٩٩٩١٢٣٤٥٦',
    fatherPhone: '00963999123456',
    personalPhone: '+963999123456',
  }
  const member = '+963999123456'
  expect(communityDiff([student], new Set(['a']), [member, member, '', 'hidden'])).toEqual({
    matched: [student],
    review: [],
    missing: [],
    extra: [],
  })
})
