import { describe, expect, test } from 'vitest-runner'
import { teacherColors } from '../src/teacherColors'

function channels(hex: string) {
  return [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16))
}

function luminance(hex: string) {
  const [red, green, blue] = channels(hex).map((byte) => {
    const channel = byte / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

function hue(hex: string) {
  const [red, green, blue] = channels(hex)
  return Math.atan2(Math.sqrt(3) * (green - blue), 2 * red - green - blue)
}

describe('teacher colors', () => {
  test('assigns the first three colors to distinct IDs in display order', () => {
    expect([...teacherColors([])]).toEqual([])
    expect([...teacherColors(['third', 'first', 'third', 'second'])]).toEqual([
      ['third', { ink: '#69429d', tint: '#f0ecf5' }],
      ['first', { ink: '#006e67', tint: '#e6f1f0' }],
      ['second', { ink: '#a34525', tint: '#f6ece9' }],
    ])
  })

  test('extends the palette deterministically with distinct, readable inks', () => {
    const ids = Array.from({ length: 64 }, (_, index) => String(index))
    const palette = teacherColors(ids)
    const colors = [...palette.values()]
    expect([...palette.keys()]).toEqual(ids)
    expect([...teacherColors(ids.slice(0, 12))]).toEqual([...palette].slice(0, 12))
    expect(new Set(colors.map(({ ink }) => ink)).size).toBe(ids.length)

    for (const { ink, tint } of colors) {
      expect(ink).toMatch(/^#[0-9a-f]{6}$/)
      expect(tint).toMatch(/^#[0-9a-f]{6}$/)
      expect(luminance(tint)).toBeGreaterThan(0.8)
      for (const background of [tint, '#ffffff']) {
        expect((luminance(background) + 0.05) / (luminance(ink) + 0.05)).toBeGreaterThanOrEqual(4.5)
      }
    }

    const earlyHues = colors.slice(0, 12).map(({ ink }) => hue(ink))
    for (const [index, angle] of earlyHues.slice(1).entries()) {
      const difference = Math.abs(angle - earlyHues[index])
      expect(Math.min(difference, 2 * Math.PI - difference)).toBeGreaterThan(Math.PI / 4)
    }
  })
})
