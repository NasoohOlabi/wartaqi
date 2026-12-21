type TeacherColor = { ink: string; tint: string }
type Lab = { lightness: number; a: number; b: number; chroma: number }
type Candidate = Lab & { color: TeacherColor }

const linearSrgb = Array.from({ length: 256 }, (_, byte) => {
  const channel = byte / 255
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
})

function toOklab(red: number, green: number, blue: number): Lab {
  const l = Math.cbrt(0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue)
  const m = Math.cbrt(0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue)
  const s = Math.cbrt(0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue)
  const lightness = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const b = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return { lightness, a, b, chroma: Math.hypot(a, b) }
}

function hex(channels: readonly number[]) {
  return '#' + channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')
}

function tintChannels(channels: readonly number[]) {
  return channels.map((channel) => Math.round(0.9 * 255 + 0.1 * channel))
}

function luminance([red, green, blue]: readonly number[]) {
  return 0.2126 * linearSrgb[red] + 0.7152 * linearSrgb[green] + 0.0722 * linearSrgb[blue]
}

const seeds = [
  [0x69, 0x42, 0x9d],
  [0x00, 0x6e, 0x67],
  [0xa3, 0x45, 0x25],
].map(([red, green, blue]): Candidate => {
  const channels = [red, green, blue]
  return {
    ...toOklab(linearSrgb[red], linearSrgb[green], linearSrgb[blue]),
    color: { ink: hex(channels), tint: hex(tintChannels(channels)) },
  }
})

function* candidates(step: number): Generator<Candidate> {
  for (let red = 0; red < 256; red += step) {
    for (let green = 0; green < 256; green += step) {
      for (let blue = 0; blue < 256; blue += step) {
        const lab = toOklab(linearSrgb[red], linearSrgb[green], linearSrgb[blue])
        if (lab.lightness < 0.4 || lab.lightness > 0.59 || lab.chroma < 0.075 || lab.chroma > 0.18)
          continue

        const channels = [red, green, blue]
        const tint = tintChannels(channels)
        // The tint is darker than white, so passing on tint also passes on white.
        if ((luminance(tint) + 0.05) / (luminance(channels) + 0.05) < 4.5) continue
        yield { ...lab, color: { ink: hex(channels), tint: hex(tint) } }
      }
    }
  }
}

// Only the order matters. Reuse the longest prefix across searches and attendance edits.
let palette = seeds

/** Assign colors in display order, using the first occurrence of each teacher ID. */
export function teacherColors(ids: readonly string[]): Map<string, TeacherColor> {
  const uniqueIds = [...new Set(ids)]
  if (uniqueIds.length <= palette.length) {
    return new Map(uniqueIds.map((id, index) => [id, { ...palette[index].color }]))
  }
  const selected = [...seeds]
  if (uniqueIds.length > seeds.length) {
    const remaining = Array.from(candidates(16), (candidate) => ({ candidate, nearest: Infinity }))

    for (let index = 0; index < selected.length && remaining.length > 0; index += 1) {
      const previous = selected[index]
      let bestIndex = 0
      let bestScore = -Infinity
      for (const [candidateIndex, entry] of remaining.entries()) {
        const { candidate } = entry
        const distance =
          (previous.lightness - candidate.lightness) ** 2 +
          (previous.a - candidate.a) ** 2 +
          (previous.b - candidate.b) ** 2
        entry.nearest = Math.min(entry.nearest, distance)

        // Favor hues that differ from the adjacent teacher while keeping distance
        // from the closest color anywhere in the palette.
        const hueSimilarity =
          (previous.a * candidate.a + previous.b * candidate.b) /
          (previous.chroma * candidate.chroma)
        const score = entry.nearest * (0.8 - 0.2 * hueSimilarity)
        if (score > bestScore) {
          bestIndex = candidateIndex
          bestScore = score
        }
      }
      if (index < seeds.length - 1) continue
      selected.push(remaining.splice(bestIndex, 1)[0].candidate)
      if (selected.length === uniqueIds.length) break
    }
  }

  if (selected.length < uniqueIds.length) {
    // Very large lists can exhaust the coarse grid. Keep the chosen prefix and
    // continue with distinct colors from the same perceptual and contrast range.
    const used = new Set(selected.map(({ color }) => color.ink))
    for (const candidate of candidates(1)) {
      if (used.has(candidate.color.ink)) continue
      selected.push(candidate)
      if (selected.length === uniqueIds.length) break
    }
  }

  if (selected.length < uniqueIds.length) throw new RangeError('Teacher color palette exhausted')
  palette = selected
  return new Map(uniqueIds.map((id, index) => [id, { ...selected[index].color }]))
}
