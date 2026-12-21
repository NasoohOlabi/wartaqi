import type { labelChartRows } from '../shared/attendanceChart'
export { attendanceChartRows, labelChartRows, studentsPerChart } from '../shared/attendanceChart'

export function drawAttendanceChart({
  rows,
  scope,
  groupTitle,
  page,
  pages,
  language,
}: {
  rows: ReturnType<typeof labelChartRows>
  scope: string
  groupTitle?: string
  page: number
  pages: number
  language: 'en' | 'ar'
}) {
  const ar = language === 'ar'
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')

  const width = 1000
  const margin = 36
  const nameColumn = 56
  const sessionsColumn = 686
  const rateColumn = 874
  const nameFont = '700 32px Arial, sans-serif'
  const scopeFont = '400 27px Arial, sans-serif'
  const groupFont = '700 36px Arial, sans-serif'
  const graphemes = new Intl.Segmenter(language, { granularity: 'grapheme' })
  const number = new Intl.NumberFormat(language)
  const x = (offset: number) => (ar ? width - offset : offset)
  const start = ar ? 'right' : 'left'
  const direction = ar ? 'rtl' : 'ltr'

  const wrap = (value: string, maxWidth: number) => {
    const lines: string[] = []
    let line = ''
    for (const word of value.trim().split(/\s+/)) {
      const next = line ? `${line} ${word}` : word
      if (ctx.measureText(next).width <= maxWidth) {
        line = next
        continue
      }
      if (line) lines.push(line)
      line = ''
      for (const { segment } of graphemes.segment(word)) {
        if (ctx.measureText(line + segment).width > maxWidth) {
          lines.push(line)
          line = ''
        }
        line += segment
      }
    }
    if (line) lines.push(line)
    return lines
  }

  ctx.font = groupFont
  const groupLines = groupTitle ? wrap(groupTitle, width - nameColumn * 2) : []
  ctx.font = scopeFont
  const scopeLines = wrap(scope, width - nameColumn * 2)
  ctx.font = nameFont
  const entries = rows.map((row) => {
    const nameLines = wrap(row.label, 512)
    return { row, nameLines, height: Math.max(64, nameLines.length * 38 + 22) }
  })

  const titleY = 54
  const groupY = 104
  const scopeY = groupLines.length ? groupY + groupLines.length * 44 : groupY
  const headerHeight = scopeY + Math.max(0, scopeLines.length - 1) * 34 + 38
  const tableY = headerHeight + 24
  const headingHeight = 58
  const bodyHeight = entries.reduce((height, entry) => height + entry.height, 0) || 64
  const footerY = tableY + headingHeight + bodyHeight + 33
  canvas.width = width
  canvas.height = footerY + 36

  ctx.direction = direction
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#f5f9f8'
  ctx.fillRect(0, 0, width, canvas.height)
  ctx.fillStyle = '#083f42'
  ctx.fillRect(0, 0, width, headerHeight)
  ctx.fillStyle = '#42b6a4'
  ctx.fillRect(0, 0, width, 6)

  ctx.textAlign = start
  ctx.fillStyle = '#ffffff'
  ctx.font = '700 48px Arial, sans-serif'
  ctx.fillText(ar ? 'سجل الحضور' : 'Attendance register', x(nameColumn), titleY)
  ctx.font = groupFont
  groupLines.forEach((line, index) => ctx.fillText(line, x(nameColumn), groupY + index * 44))
  ctx.fillStyle = '#d1eeea'
  ctx.font = scopeFont
  scopeLines.forEach((line, index) => ctx.fillText(line, x(nameColumn), scopeY + index * 34))

  ctx.fillStyle = '#daeeeb'
  ctx.fillRect(margin, tableY, width - margin * 2, headingHeight)
  ctx.fillStyle = '#164b49'
  ctx.font = '700 23px Arial, sans-serif'
  const headingY = tableY + headingHeight / 2
  ctx.fillText(ar ? 'الطالب' : 'Student', x(nameColumn), headingY)
  ctx.textAlign = 'center'
  ctx.fillText(ar ? 'الحضور / الإجمالي' : 'Present / total', x(sessionsColumn), headingY)
  ctx.fillText(ar ? 'نسبة الحضور' : 'Rate', x(rateColumn), headingY)

  let rowY = tableY + headingHeight
  entries.forEach(({ row, nameLines, height }, index) => {
    const centerY = rowY + height / 2
    ctx.fillStyle = row.highlighted ? '#fff1d9' : index % 2 ? '#f2f8f6' : '#ffffff'
    ctx.fillRect(margin, rowY, width - margin * 2, height)
    ctx.fillStyle = '#d7e7e4'
    ctx.fillRect(margin, rowY + height - 1, width - margin * 2, 1)

    ctx.textAlign = start
    ctx.font = nameFont
    ctx.fillStyle = row.highlighted ? '#764000' : '#143d3d'
    const nameY = centerY - ((nameLines.length - 1) * 38) / 2
    nameLines.forEach((line, lineIndex) =>
      ctx.fillText(line, x(nameColumn), nameY + lineIndex * 38),
    )

    // Keep the shared localized evidence intact, including its rounding and number formatting.
    const evidence = /^(.*) \((.*)\)$/.exec(row.evidence)
    ctx.textAlign = 'center'
    ctx.fillStyle = '#476561'
    ctx.font = '400 25px Arial, sans-serif'
    if (evidence) {
      ctx.direction = 'ltr'
      ctx.fillText(evidence[2], x(sessionsColumn), centerY, 170)
      ctx.direction = direction
      ctx.fillStyle = '#095c53'
      ctx.font = '700 29px Arial, sans-serif'
      ctx.fillText(evidence[1], x(rateColumn), centerY, 160)
    } else {
      ctx.fillText(row.evidence, x((sessionsColumn + rateColumn) / 2), centerY, 350)
    }
    rowY += height
  })

  if (!rows.length) {
    ctx.fillStyle = '#476561'
    ctx.font = scopeFont
    ctx.fillText(ar ? 'لا يوجد طلاب' : 'No students', width / 2, rowY + bodyHeight / 2)
  }

  ctx.textAlign = start
  ctx.fillStyle = '#476561'
  ctx.font = '400 23px Arial, sans-serif'
  ctx.fillText(ar ? 'جميع التواريخ المسجّلة' : 'All recorded dates', x(nameColumn), footerY)
  ctx.textAlign = ar ? 'left' : 'right'
  const position = groupTitle
    ? ar
      ? `المجموعة ${number.format(page)} من ${number.format(pages)}`
      : `Group ${number.format(page)} of ${number.format(pages)}`
    : ar
      ? `صفحة ${number.format(page)} من ${number.format(pages)}`
      : `Page ${number.format(page)} of ${number.format(pages)}`
  ctx.fillText(position, x(width - nameColumn), footerY)
  return canvas
}
