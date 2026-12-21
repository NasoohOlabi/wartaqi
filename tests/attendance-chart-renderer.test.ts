import { afterEach, describe, expect, it, vi } from 'vitest-runner'
import { drawAttendanceChart, labelChartRows } from '../src/attendanceChart'

afterEach(() => vi.unstubAllGlobals())

function canvasFixture() {
  const text: { value: string; x: number; y: number; direction: string }[] = []
  const ctx = {
    direction: 'ltr',
    fillRect: vi.fn(),
    measureText: (value: string) => ({ width: [...value].length * 18 }),
    fillText(value: string, x: number, y: number) {
      text.push({ value, x, y, direction: this.direction })
    },
  }
  const canvas = { width: 0, height: 0, getContext: () => ctx }
  vi.stubGlobal('document', { createElement: () => canvas })
  return { canvas, text }
}

function rowInput(index: number, name: string, present = 1, total = 3) {
  return {
    student: { kind: 'student' as const, studentId: String(index), name, group: '', active: true },
    present,
    total,
    rate: total ? present / total : null,
  }
}

describe('attendance register renderer', () => {
  it('wraps long names and renders all 180 students into a single group image', () => {
    const { canvas, text } = canvasFixture()
    const longName = 'Alexandria'.repeat(12)
    const rows = labelChartRows(
      Array.from({ length: 180 }, (_, index) =>
        rowInput(index, index === 0 ? longName : `Synthetic Student ${index}`),
      ),
      'en',
      true,
      '',
    )
    expect(
      drawAttendanceChart({
        rows,
        scope: 'Synthetic Course',
        groupTitle: 'Intermediate',
        page: 2,
        pages: 4,
        language: 'en',
      }),
    ).toBe(canvas)
    const heading = text.find(({ value }) => value === 'Student')!
    const firstStudentLines = text
      .filter(({ x, y }) => x === heading.x && y > heading.y)
      .slice(0, 5)
    expect(firstStudentLines.map(({ value }) => value).join('')).toBe(longName)
    expect(text.filter(({ value }) => value === '33.3%')).toHaveLength(180)
    expect(text.filter(({ value }) => value === '1/3')).toHaveLength(180)
    expect(text.at(-1)?.value).toBe('Group 2 of 4')
    expect(text.some(({ value }) => value === 'Synthetic Student 179')).toBe(true)
    expect(canvas.height).toBeGreaterThan(180 * 64)
  })

  it('mirrors the columns in Arabic and keeps the present fraction left-to-right', () => {
    const { text } = canvasFixture()
    const rows = labelChartRows(
      [rowInput(0, 'طالب تجريبي'), rowInput(1, 'طالب بلا سجلات', 0, 0)],
      'ar',
      true,
      '',
    )
    drawAttendanceChart({ rows, scope: 'دورة تجريبية', page: 1, pages: 1, language: 'ar' })
    const name = text.find(({ value }) => value === 'طالب تجريبي')
    const sessions = text.find(({ value }) => value.includes('/') && !value.includes(' '))
    const rate = text.find(({ value }) => value === rows[0].evidence.split(' (')[0])
    expect(name).toMatchObject({ direction: 'rtl' })
    expect(sessions).toMatchObject({ direction: 'ltr', y: name?.y })
    expect(rate).toMatchObject({ direction: 'rtl', y: name?.y })
    expect(name!.x).toBeGreaterThan(sessions!.x)
    expect(sessions!.x).toBeGreaterThan(rate!.x)
    expect(text.some(({ value }) => value === 'لا سجلات')).toBe(true)
  })
})
