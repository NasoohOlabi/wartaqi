import { useMemo, useState } from 'react'
import { Download, FileArchive, Share2 } from 'lucide-react'
import type { Attendance, Student } from '../shared/ledger'
import {
  attendanceChartRows,
  drawAttendanceChart,
  labelChartRows,
  studentsPerChart,
} from './attendanceChart'
import { useLanguage } from './useLanguage'

type ChartSource = {
  students: Student[]
  attendance: { value: Attendance }[]
  scope: string
}

type ChartPage = Parameters<typeof drawAttendanceChart>[0]

export function AttendanceCharts({ students, attendance, scope }: ChartSource) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const [packing, setPacking] = useState(false)
  const [zipError, setZipError] = useState(false)
  const charts = useMemo(() => {
    if (!attendance.length) return []
    const rows = labelChartRows(attendanceChartRows(students, attendance), language, false, '')
    const pages = Math.ceil(rows.length / studentsPerChart)
    return Array.from({ length: pages }, (_, index) => ({
      rows: rows.slice(index * studentsPerChart, (index + 1) * studentsPerChart),
      scope,
      page: index + 1,
      pages,
      language,
    }))
  }, [students, attendance, scope, language])
  const downloadAll = async () => {
    setPacking(true)
    setZipError(false)
    try {
      const { downloadAttendancePages } = await import('./downloadAttendancePages')
      await downloadAttendancePages(charts.length, (page) => drawAttendanceChart(charts[page - 1]))
    } catch {
      setZipError(true)
    } finally {
      setPacking(false)
    }
  }
  const zipLabel = ar ? 'تنزيل جميع الصور (ZIP)' : 'Download all images (ZIP)'
  return (
    <section className="panel @container/charts space-y-4" aria-labelledby="attendance-charts">
      <header className="flex items-center justify-between gap-2">
        <h1 className="title" id="attendance-charts">
          {t('Charts')}
        </h1>
        {charts.length > 1 && (
          <button
            className="secondary inline-flex size-11 shrink-0 items-center justify-center p-0"
            type="button"
            aria-label={zipLabel}
            title={zipLabel}
            disabled={packing}
            onClick={() => void downloadAll()}
          >
            <FileArchive size={20} aria-hidden="true" />
          </button>
        )}
      </header>
      {packing && <p role="status">{ar ? 'جارٍ تجهيز الصور…' : 'Preparing images…'}</p>}
      {zipError && (
        <p role="alert">
          {ar
            ? 'تعذر تجهيز الملف المضغوط. يمكنك تنزيل كل مخطط على حدة.'
            : 'Could not prepare the ZIP. You can download each chart separately.'}
        </p>
      )}
      {charts.length ? (
        <div className="grid items-start gap-4 @min-[46rem]/charts:grid-cols-2">
          {charts.map((chart) => (
            <Chart key={chart.page} chart={chart} />
          ))}
        </div>
      ) : (
        <p className="muted">
          {ar ? 'لا توجد سجلات حضور لعرضها.' : 'No attendance records to chart.'}
        </p>
      )}
    </section>
  )
}

function Chart({ chart }: { chart: ChartPage }) {
  const { page, pages, rows, language } = chart
  const ar = language === 'ar'
  const [shareError, setShareError] = useState(false)
  const filename = `attendance-${page}-of-${pages}.png`
  const png = useMemo(() => {
    try {
      return drawAttendanceChart(chart).toDataURL('image/png')
    } catch {
      return null
    }
  }, [chart])
  const file = useMemo(() => {
    if (!png || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function')
      return null
    try {
      const bytes = Uint8Array.from(atob(png.slice(png.indexOf(',') + 1)), (char) =>
        char.charCodeAt(0),
      )
      const file = new File([bytes], filename, { type: 'image/png' })
      return navigator.canShare({ files: [file] }) ? file : null
    } catch {
      return null
    }
  }, [png, filename])
  const share = async () => {
    if (!file) return
    setShareError(false)
    try {
      await navigator.share({ files: [file] })
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === 'AbortError')) setShareError(true)
    }
  }
  const number = new Intl.NumberFormat(language).format(page)
  const downloadLabel = ar ? `تنزيل المخطط ${number} بصيغة PNG` : `Download chart ${number} as PNG`
  const shareLabel = ar ? `مشاركة المخطط ${number}` : `Share chart ${number}`
  return (
    <section className="min-w-0 space-y-2" aria-labelledby={`attendance-chart-${page}`}>
      <header className="flex items-center justify-between gap-2">
        <h2 className="font-semibold" id={`attendance-chart-${page}`}>
          {ar ? `المخطط ${number}` : `Chart ${number}`}
        </h2>
        {png && (
          <div className="flex gap-1">
            {file && (
              <button
                className="icon-button"
                type="button"
                aria-label={shareLabel}
                title={shareLabel}
                onClick={() => void share()}
              >
                <Share2 size={20} aria-hidden="true" />
              </button>
            )}
            <a
              className="primary inline-flex size-11 items-center justify-center p-0"
              aria-label={downloadLabel}
              title={downloadLabel}
              href={png}
              download={filename}
            >
              <Download size={20} aria-hidden="true" />
            </a>
          </div>
        )}
      </header>
      {png ? (
        <img
          className="block h-auto w-full rounded border border-slate-200"
          src={png}
          width={1000}
          height={290 + rows.length * 125}
          loading="lazy"
          alt={
            ar
              ? `مخطط الحضور، صفحة ${page} من ${pages}`
              : `Attendance chart, page ${page} of ${pages}`
          }
        />
      ) : (
        <p role="alert">{ar ? 'تعذر إنشاء الصورة.' : 'Could not create the image.'}</p>
      )}
      <ol className="sr-only" aria-label={ar ? 'بيانات المخطط' : 'Chart data'}>
        {rows.map((row) => (
          <li key={row.id}>
            {row.label} · {row.evidence}
          </li>
        ))}
      </ol>
      {shareError && (
        <p role="alert">
          {ar
            ? 'تعذرت المشاركة. يمكنك تنزيل الصورة.'
            : 'Sharing failed. You can download the image.'}
        </p>
      )}
    </section>
  )
}
