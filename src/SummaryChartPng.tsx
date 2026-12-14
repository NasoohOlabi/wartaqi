import { Download } from 'lucide-react'
import { useState, type MouseEvent } from 'react'

import { drawChart, type SummaryChart } from './summaryChartCanvas'

export function SummaryChartDownload({
  ar,
  chart,
  scope,
  filename,
  label,
}: {
  ar: boolean
  chart: SummaryChart
  scope: string
  filename: string
  label: string
}) {
  const [failed, setFailed] = useState(false)

  function prepareDownload(event: MouseEvent<HTMLAnchorElement>) {
    setFailed(false)
    try {
      const canvas = drawChart(chart, scope, ar)
      const url = canvas.toDataURL('image/png')
      if (!url.startsWith('data:image/png;')) throw new Error('Could not encode chart')
      event.currentTarget.href = url
    } catch {
      event.preventDefault()
      setFailed(true)
    }
  }

  return (
    <>
      <a
        key={filename}
        href="#"
        download={filename}
        className="secondary inline-flex size-11 shrink-0 items-center justify-center p-0"
        aria-label={label}
        title={label}
        onClick={prepareDownload}
      >
        <Download size={18} aria-hidden="true" />
      </a>
      {failed && (
        <p role="alert" className="summary-chart-error">
          {ar ? 'تعذر تنزيل المخطط. حاول مرة أخرى.' : 'Could not download the chart. Try again.'}
        </p>
      )}
    </>
  )
}
