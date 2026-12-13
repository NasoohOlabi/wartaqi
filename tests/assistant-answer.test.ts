import { afterEach, describe, expect, it, vi } from 'vitest-runner'
import { hasSessionHeading, parseSessionAnswer } from '../src/assistantSessionAnswer'
import { attendanceLinkHref } from '../src/queryState'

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

  it('keeps complete rows when long names reach the reply size budget before row 30', () => {
    const notice = 'Open Attendance to see the rest.'
    const answer = parseSessionAnswer(`Synthetic class — 2026-12-13\nLearner: Present\n${notice}`)
    expect(answer?.notice).toBe(notice)
    expect(answer?.rows).toHaveLength(1)
  })

  it('keeps the filtered count separate from the returned rows in both languages', () => {
    const answer = parseSessionAnswer(
      'دورة 6 — 2026-12-13\nحاضر: 35\nطالب: حاضر\nافتح الحضور لعرض البقية.',
    )
    expect(answer?.filter).toEqual({ status: 'present', total: 35 })
    expect(answer?.rows).toEqual([{ name: 'طالب', status: 'present' }])
    expect(parseSessionAnswer('2026-12-13\nAbsent: 1\nLearner: Absent')?.filter).toEqual({
      status: 'absent',
      total: 1,
    })
  })

  it.each([
    'Synthetic class — 2026-02-31\nLearner: Present',
    'Synthetic class — 2026-12-13\nLearner: Present\n- **Incomplete**',
    'Synthetic class — 2026-12-13\nLearner: Present\nLearner two: لم يُسجل',
    'Synthetic class — 2026-12-13\nLearner: Unmar',
    'Synthetic class — 2026-12-13\nOpen Attendance to see the rest.',
    'Synthetic class — 2026-12-13\nAbsent: 1\nLearner: Present',
    'Synthetic class — 2026-12-13\nPresent: 2\nLearner: Present',
    'Synthetic class — 2026-12-13\nAbsent: 1\nLearner: Absent\nOpen Attendance to see the rest.',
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

describe('assistant attendance links', () => {
  const courseId = '46000000-0000-4000-8000-000000000001'
  const chat = {
    id: '46000000-0000-4000-8000-000000000002',
    title: 'Synthetic attendance',
    preview: 'The full attendance table.',
    updatedAt: '2026-12-13T10:00:00Z',
    pinned: false,
    archived: false,
    revision: 1,
  }

  afterEach(() => vi.unstubAllGlobals())

  async function readAnswers(attendanceLink: unknown) {
    vi.stubGlobal(
      'window',
      Object.assign(new EventTarget(), { location: new URL('https://example.test') }),
    )
    const { openAssistantChat, requestAssistant } = await import('../src/siteAssistantApi')
    const answer = { kind: 'answer', text: chat.preview, attendanceLink }
    vi.stubGlobal(
      'fetch',
      vi.fn((path) =>
        Promise.resolve(
          Response.json(
            path === '/api/assistant'
              ? answer
              : { chat, messages: [{ ...answer, at: chat.updatedAt }] },
          ),
        ),
      ),
    )
    const { signal } = new AbortController()
    const response = await requestAssistant(
      chat.id,
      chat.id,
      0,
      'en',
      {
        action: 'ask',
        question: 'Open the full attendance table',
      },
      signal,
    )
    const saved = await openAssistantChat(chat.id, chat.id, signal)
    return [response, ...saved.messages]
  }

  it('retains validated attendance links and builds clean same-origin routes', async () => {
    const link = { courseId, date: '2024-02-29' }
    const answers = await readAnswers({ ...link, href: 'https://example.test/ignored' })
    for (const answer of answers) expect(answer).toHaveProperty('attendanceLink', link)
    expect(attendanceLinkHref(link)).toBe(
      `/?page=app&view=notebook&tab=attendance&course=${courseId}&date=2024-02-29`,
    )
    for (const pageLink of [{ page: 'attendance', courseId }, { page: 'attendance' }] as const) {
      for (const answer of await readAnswers(pageLink)) {
        expect(answer).toHaveProperty('attendanceLink', pageLink)
      }
    }
    expect(attendanceLinkHref({ page: 'attendance', courseId })).toBe(
      `/?page=app&view=notebook&tab=attendance&course=${courseId}`,
    )
    expect(attendanceLinkHref({ page: 'attendance' })).toBe(
      '/?page=app&view=notebook&tab=attendance',
    )
  })

  it.each([
    undefined,
    null,
    'https://example.test/attendance',
    { courseId: `//example.test/${courseId}`, date: '2026-12-13' },
    { courseId, date: '2026-02-29' },
    { courseId, date: '2026-12-13&q=external' },
    { page: 'attendance', courseId, date: '2026-12-13' },
    { page: 'attendance', date: null },
    { page: 'attendance', courseId: null },
    { page: 'attendance', courseId: '//example.test/course' },
    { page: 'attendance', href: '//example.test/attendance' },
    { page: 'messages', courseId, date: '2026-12-13' },
  ])(
    'keeps immediate and saved text when link metadata is absent or invalid (%j)',
    async (metadata) => {
      const answers = await readAnswers(metadata)
      for (const answer of answers) {
        expect(answer).toMatchObject({ kind: 'answer', text: chat.preview })
        expect(answer).not.toHaveProperty('attendanceLink', expect.anything())
      }
    },
  )
})
