import { describe, expect, it } from 'vitest-runner'
import { hasSessionHeading, parseSessionAnswer } from '../src/assistantSessionAnswer'

describe('parseSessionAnswer', () => {
  it('preserves all returned Arabic rows, the course name and the truncation notice', () => {
    const notice = 'افتح الحضور لعرض البقية.'
    const text = [
      'الحلقة — المجموعة ب — 2026-12-13',
      ...Array.from({ length: 29 }, (_, index) => `طالب: ${index + 1}: لم يُسجل`),
      'طالبة أخيرة: حاضر',
      notice,
    ].join('\n')
    const answer = parseSessionAnswer(text)

    expect(answer).toMatchObject({ course: 'الحلقة — المجموعة ب', date: '2026-12-13', notice })
    expect(answer?.rows).toHaveLength(30)
    expect(answer?.rows[0]).toEqual({ name: 'طالب: 1', status: 'unmarked' })
    expect(answer?.rows.at(-1)).toEqual({ name: 'طالبة أخيرة', status: 'present' })
  })

  it('handles a date-only session and names with literal markup', () => {
    expect(
      parseSessionAnswer('2026-12-13\n<img src=x>: Absent\n<em>Learner</em>: Excused'),
    ).toEqual({
      course: undefined,
      date: '2026-12-13',
      rows: [
        { name: '<img src=x>', status: 'absent' },
        { name: '<em>Learner</em>', status: 'excused' },
      ],
      notice: undefined,
    })
  })

  it('preserves the empty-session message', () => {
    expect(
      parseSessionAnswer('Synthetic class — 2026-12-13\nNo students in this session.'),
    ).toEqual({
      course: 'Synthetic class',
      date: '2026-12-13',
      rows: [],
      empty: 'No students in this session.',
    })
  })

  it.each([
    'Synthetic class — 2026-02-31\nLearner: Present',
    'Synthetic class — 2026-12-13\nLearner: Present\n- **Incomplete**',
    'Synthetic class — 2026-12-13\nLearner: Present\nLearner two: لم يُسجل',
    'Synthetic class — 2026-12-13\nLearner: Unmar',
    'Synthetic class — 2026-12-13\nLearner: Present\nOpen Attendance to see the rest.',
  ])('recognizes the heading while rejecting an ambiguous session', (text) => {
    expect(hasSessionHeading(text)).toBe(true)
    expect(parseSessionAnswer(text)).toBeUndefined()
  })

  it('leaves other deterministic answers for the prose renderer', () => {
    const text = 'Synthetic class — Open\nSynthetic second class — Closed'
    expect(hasSessionHeading(text)).toBe(false)
    expect(parseSessionAnswer(text)).toBeUndefined()
  })
})
