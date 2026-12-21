import { useId, useState, type ReactNode } from 'react'
import {
  attendanceCohorts,
  type AttendanceBucket,
  type AttendanceTrendPoint,
} from '../shared/summaryAnalytics'
import { SummaryChartDownload } from './SummaryChartPng'
import { chartColors, chartTicks, type ChartBar } from './summaryChartCanvas'

export function SummaryTrend({
  points,
  ar,
  scope,
}: {
  points: AttendanceTrendPoint[]
  ar: boolean
  scope: string
}) {
  const heading = useId()
  const [breakdown, setBreakdown] = useState(false)
  const title = ar ? 'الحضور حسب التاريخ' : 'Attendance by date'
  const totalLabel = ar ? 'الإجمالي' : 'Total'
  const breakdownLabel = ar ? 'التفصيل' : 'Breakdown'
  const axisLabel = ar ? 'تاريخ الجلسة' : 'Session date'
  const valueLabel = ar ? 'الحاضرون' : 'Students present'
  const labels = ar
    ? {
        first: 'أول حضور',
        repeat: 'حضور متتالٍ لمرتين',
        returned: 'عودة بعد انقطاع',
        streak: 'ثلاث جلسات متتالية فأكثر',
      }
    : {
        first: 'First time',
        repeat: 'Second in a row',
        returned: 'Returning',
        streak: 'Three or more in a row',
      }
  const numbers = new Intl.NumberFormat(ar ? 'ar-SY-u-nu-arab' : 'en')
  const list = new Intl.ListFormat(ar ? 'ar' : 'en')
  const legend = attendanceCohorts.map((kind) => ({ kind, label: labels[kind] }))
  const bars = points.map((point): ChartBar => ({
    label: point.date,
    count: point.total,
    segments: breakdown
      ? attendanceCohorts.map((kind) => ({ kind, count: point[kind] }))
      : [{ kind: 'total', count: point.total }],
  }))
  const legendItems = breakdown ? legend : undefined

  return (
    <section className="summary-analysis-card" aria-labelledby={heading}>
      <header className="summary-chart-header">
        <h2 id={heading}>{title}</h2>
        <div
          className="summary-chart-mode"
          role="group"
          aria-label={ar ? 'عرض الحضور' : 'Attendance display'}
        >
          <button type="button" aria-pressed={!breakdown} onClick={() => setBreakdown(false)}>
            {totalLabel}
          </button>
          <button type="button" aria-pressed={breakdown} onClick={() => setBreakdown(true)}>
            {breakdownLabel}
          </button>
        </div>
        <SummaryChartDownload
          ar={ar}
          scope={scope}
          label={
            breakdown
              ? ar
                ? 'تنزيل تفصيل الحضور بصيغة PNG'
                : 'Download attendance breakdown as PNG'
              : ar
                ? 'تنزيل إجمالي الحضور بصيغة PNG'
                : 'Download attendance totals as PNG'
          }
          filename={breakdown ? 'attendance-breakdown.png' : 'attendance-totals.png'}
          chart={{
            title: `${title} · ${breakdown ? breakdownLabel : totalLabel}`,
            valueLabel,
            axisLabel,
            bars,
            legend: legendItems,
          }}
        />
      </header>
      {legendItems && (
        <ul className="summary-chart-legend" role="list" aria-label={breakdownLabel}>
          {legendItems.map(({ kind, label }) => (
            <li key={kind}>
              <span aria-hidden="true" style={{ backgroundColor: chartColors[kind] }} />
              {label}
            </li>
          ))}
        </ul>
      )}
      <SummaryPlot bars={bars} label={axisLabel} valueLabel={valueLabel} numbers={numbers}>
        {(bar, maximum, index) => (
          <div
            className="summary-chart-column"
            title={bar.label + ': ' + numbers.format(bar.count)}
          >
            <span className="sr-only">
              {bar.label} · {valueLabel}: {numbers.format(bar.count)}
              {breakdown &&
                ` · ${list.format(legend.map(({ kind, label }) => `${label}: ${numbers.format(points[index][kind])}`))}`}
            </span>
            <ChartColumn bar={bar} maximum={maximum} numbers={numbers} />
          </div>
        )}
      </SummaryPlot>
    </section>
  )
}

export function SummaryDistribution({
  buckets,
  ar,
  scope,
  selection,
  onSelect,
}: {
  buckets: AttendanceBucket[]
  ar: boolean
  scope: string
  selection: number | null
  onSelect: (days: number | null) => void
}) {
  const heading = useId()
  const numbers = new Intl.NumberFormat(ar ? 'ar-SY-u-nu-arab' : 'en')
  const title = ar ? 'توزيع الطلاب حسب أيام الحضور' : 'Attendance by days present'
  const axisLabel = ar ? 'أيام الحضور' : 'Days present'
  const valueLabel = ar ? 'عدد الطلاب' : 'Students'
  const bars = buckets.map(({ days, students }): ChartBar => ({
    label: numbers.format(days),
    count: students,
    segments: [{ kind: 'total', count: students }],
  }))

  return (
    <section className="summary-analysis-card summary-distribution-card" aria-labelledby={heading}>
      <header className="summary-chart-header">
        <h2 id={heading}>{title}</h2>
        <SummaryChartDownload
          ar={ar}
          scope={scope}
          label={ar ? 'تنزيل توزيع الحضور بصيغة PNG' : 'Download attendance distribution as PNG'}
          filename="attendance-distribution.png"
          chart={{ title, bars, valueLabel, axisLabel }}
        />
      </header>
      <p className="muted summary-chart-hint">
        {ar
          ? 'اختر عدد الأيام لتصفية قائمة الطلاب.'
          : 'Select a day count to filter the student list.'}
      </p>
      <SummaryPlot bars={bars} label={axisLabel} valueLabel={valueLabel} numbers={numbers}>
        {(bar, maximum, days) => {
          const label = `${axisLabel}: ${bar.label} · ${valueLabel}: ${numbers.format(bar.count)}`
          return (
            <button
              type="button"
              aria-pressed={selection === days}
              aria-label={label}
              aria-controls="summary-students"
              title={label}
              className="summary-chart-column summary-bucket"
              onClick={() => onSelect(selection === days ? null : days)}
            >
              <ChartColumn bar={bar} maximum={maximum} numbers={numbers} />
            </button>
          )
        }}
      </SummaryPlot>
      {selection !== null && (
        <a className="summary-table-link" href="#summary-students">
          {ar ? 'عرض الطلاب في القائمة' : 'View filtered students'}
        </a>
      )}
    </section>
  )
}

function SummaryPlot({
  bars,
  label,
  valueLabel,
  numbers,
  children,
}: {
  bars: ChartBar[]
  label: string
  valueLabel: string
  numbers: Intl.NumberFormat
  children: (bar: ChartBar, maximum: number, index: number) => ReactNode
}) {
  const ticks = chartTicks(bars)
  const maximum = ticks[ticks.length - 1]
  return (
    <div className="summary-plot">
      <span className="summary-chart-axis-label">{valueLabel}</span>
      <div className="summary-chart-area">
        <div className="summary-chart-scale" aria-hidden="true">
          {ticks.toReversed().map((tick) => (
            <span key={tick}>{numbers.format(tick)}</span>
          ))}
        </div>
        <div role="region" aria-label={label}>
          <ul className="summary-chart-columns" role="list">
            {bars.map((bar, index) => (
              <li key={bar.label}>{children(bar, maximum, index)}</li>
            ))}
          </ul>
        </div>
      </div>
      <div className="summary-chart-axis-label summary-chart-domain">{label}</div>
    </div>
  )
}

function ChartColumn({
  bar,
  maximum,
  numbers,
}: {
  bar: ChartBar
  maximum: number
  numbers: Intl.NumberFormat
}) {
  return (
    <>
      <span className="summary-chart-value" aria-hidden="true">
        {numbers.format(bar.count)}
      </span>
      <span className="summary-chart-track" aria-hidden="true">
        {bar.segments.map(({ kind, count }) => (
          <span
            key={kind}
            style={{ backgroundColor: chartColors[kind], blockSize: `${(count / maximum) * 100}%` }}
          />
        ))}
      </span>
      <bdi className="summary-chart-label" aria-hidden="true">
        {bar.label}
      </bdi>
    </>
  )
}
