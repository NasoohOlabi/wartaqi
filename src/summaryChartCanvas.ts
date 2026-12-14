export const chartColors = {
  total: '#007b84',
  first: '#238467',
  repeat: '#326fbd',
  returned: '#a65b24',
  streak: '#8655ac',
}

export type ChartSeries = keyof typeof chartColors
export type ChartBar = {
  label: string
  count: number
  segments: { kind: ChartSeries; count: number }[]
}

export type SummaryChart = {
  title: string
  valueLabel: string
  axisLabel: string
  bars: ChartBar[]
  legend?: { kind: ChartSeries; label: string }[]
}

export function chartTicks(bars: readonly ChartBar[]) {
  const maximum = bars.reduce((largest, { count }) => Math.max(largest, count), 1)
  const interval = Math.ceil(maximum / 4)
  return Array.from({ length: Math.ceil(maximum / interval) + 1 }, (_, index) => index * interval)
}

export function drawChart(chart: SummaryChart, scope: string, ar: boolean) {
  const margin = 36
  const axisInset = 64
  const plotTop = 142
  const plotHeight = 210
  const baseline = plotTop + plotHeight
  const plotWidth = Math.max(840 - axisInset - margin, chart.bars.length * 96)
  const width = axisInset + plotWidth + margin
  const height = baseline + (chart.legend ? 136 : 90)
  // Keep the entire domain on a single baseline and fit it in a mobile canvas.
  const scale = Math.min(1, 4096 / width)
  const canvas = document.createElement('canvas')
  canvas.width = Math.floor(width * scale)
  canvas.height = Math.floor(height * scale)
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) throw new Error('Canvas unavailable')
  const x = (leading: number) => (ar ? width - leading : leading)
  const font = 'Tahoma, Arial, sans-serif'
  const ink = '#163438'
  const muted = '#4c6267'
  const locale = ar ? 'ar-SY-u-nu-arab' : 'en'
  const numbers = new Intl.NumberFormat(locale)
  const ticks = chartTicks(chart.bars)
  const maximum = ticks[ticks.length - 1]
  const slot = plotWidth / chart.bars.length
  const barWidth = Math.min(46, slot * 0.62)

  context.scale(scale, scale)
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  context.direction = ar ? 'rtl' : 'ltr'
  context.textBaseline = 'middle'
  context.textAlign = 'start'
  context.fillStyle = ink
  context.font = `700 30px ${font}`
  context.fillText(chart.title, x(margin), 38)
  context.fillStyle = muted
  context.font = `400 18px ${font}`
  context.fillText(scope, x(margin), 70, width - margin * 2)
  context.fillText(chart.valueLabel, x(margin), 112)

  context.textAlign = 'end'
  context.font = `400 15px ${font}`
  for (const tick of ticks) {
    const y = baseline - (tick / maximum) * plotHeight
    context.strokeStyle = tick ? '#dae5e5' : '#688285'
    context.beginPath()
    context.moveTo(x(axisInset), y)
    context.lineTo(x(width - margin), y)
    context.stroke()
    context.fillText(numbers.format(tick), x(axisInset - 9), y)
  }

  chart.bars.forEach(({ count, segments }, index) => {
    const center = x(axisInset + (index + 0.5) * slot)
    let bottom = baseline
    for (const segment of segments) {
      const segmentHeight = (segment.count / maximum) * plotHeight
      bottom -= segmentHeight
      context.fillStyle = chartColors[segment.kind]
      context.fillRect(center - barWidth / 2, bottom, barWidth, segmentHeight)
    }
    context.fillStyle = ink
    context.textAlign = 'center'
    context.font = `700 17px ${font}`
    context.fillText(numbers.format(count), center, bottom - 13, slot - 10)
  })
  context.fillStyle = muted
  context.textAlign = 'center'
  context.font = `400 15px ${font}`
  context.direction = 'ltr'
  chart.bars.forEach(({ label }, index) => {
    context.fillText(label, x(axisInset + (index + 0.5) * slot), baseline + 21, slot - 10)
  })
  context.direction = ar ? 'rtl' : 'ltr'
  context.fillText(chart.axisLabel, x(axisInset + plotWidth / 2), baseline + 57)

  if (chart.legend) {
    context.textAlign = 'start'
    context.font = `400 18px ${font}`
    const legendSlot = plotWidth / chart.legend.length
    chart.legend.forEach(({ kind, label }, index) => {
      const start = x(axisInset + index * legendSlot)
      context.fillStyle = chartColors[kind]
      context.fillRect(ar ? start - 14 : start, baseline + 96, 14, 14)
      context.fillStyle = ink
      context.fillText(
        label,
        x(axisInset + index * legendSlot + 23),
        baseline + 103,
        legendSlot - 28,
      )
    })
  }
  return canvas
}
