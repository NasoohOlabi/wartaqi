export const reportVersion = 2

const groups = [
  [
    'CPU time',
    's',
    1,
    [
      ['Web', 'webCpuSeconds'],
      ['Postgres', 'dbCpuSeconds'],
    ],
  ],
  [
    'Peak CPU under load',
    '% of one vCPU',
    1,
    [
      ['Web', 'stressPeakWebCpuPercent'],
      ['Postgres', 'stressPeakDbCpuPercent'],
    ],
  ],
  ['Memory', 'MiB', 1024 ** 2, [['Peak working set', 'sampledPeakWorkingSetBytes']]],
  [
    'Disk footprint and I/O',
    'MiB',
    1024 ** 2,
    [
      ['Postgres database', 'dbBytes'],
      ['Write-ahead log', 'walBytes'],
      ['App image', 'imageBytes'],
      ['Postgres reads', 'dbReadBytes'],
      ['Postgres writes', 'dbWriteBytes'],
    ],
  ],
  [
    'Emulated mobile transfer',
    'KiB',
    1024,
    [
      ['Cold upload', 'coldUploadBytes'],
      ['Cold download', 'coldDownloadBytes'],
      ['Warm upload', 'warmUploadBytes'],
      ['Warm download', 'warmDownloadBytes'],
      ['WebSocket traffic across both contexts', 'scenarioWebSocketBytes'],
    ],
  ],
  [
    'UI render and readiness',
    'ms',
    1,
    [
      ['Cold first paint', 'coldFirstPaintMs'],
      ['Cold first contentful paint', 'coldFirstContentfulPaintMs'],
      ['Cold signed-in UI ready', 'coldUiReadyMs'],
      ['Warm first paint', 'warmFirstPaintMs'],
      ['Warm first contentful paint', 'warmFirstContentfulPaintMs'],
      ['Warm UI ready', 'warmUiReadyMs'],
    ],
  ],
  [
    'Sync and load latency',
    'ms',
    1,
    [
      ['Online sync', 'onlinePropagationMs'],
      ['Reconnect sync', 'reconnectPropagationMs'],
      ['Load p95', 'loadP95Ms'],
    ],
  ],
]

const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character],
  )
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

function chart(rows, unit, divisor, showBaseline) {
  const max = Math.max(
    0,
    ...rows.flatMap(({ current, baseline }) => [current, baseline]).filter(Number.isFinite),
  )
  const bar = (value, series) => {
    const width = max && Number.isFinite(value) ? Math.max(0, (value / max) * 100) : 0
    return `<div class="bar-row"><div class="track" aria-hidden="true"><div class="${series}" style="width:${width}%"></div></div><span>${showBaseline ? `${series} ` : ''}${Number.isFinite(value) ? number.format(value / divisor) : 'Unavailable'}</span></div>`
  }
  return `<ul class="chart" aria-label="${escape(unit)}">${rows
    .map(
      (row) => `
    <li><div class="metric"><strong>${escape(row.name)}</strong>${Number.isFinite(row.delta) ? `<span class="delta">Δ ${row.delta > 0 ? '+' : ''}${number.format(row.delta / divisor)}</span>` : ''}</div>
      ${bar(row.current, 'Current')}
      ${showBaseline ? bar(row.baseline, 'Baseline') : ''}
    </li>`,
    )
    .join('')}</ul>`
}

function staffTabTable(rows) {
  const format = (value) => (Number.isFinite(value) ? number.format(value) : 'Unavailable')
  return `<div class="table-scroll"><table>
    <thead><tr><th>Transition</th><th>Timed / attempted</th><th>p50 / p95 (ms)</th><th>Max movement (px)</th><th>Skeleton / loading / blank</th><th>API reads</th><th>Nav slot changes</th></tr></thead>
    <tbody>${rows
      .map(
        (row) => `<tr><th scope="row">${escape(row.transition)}</th>
      <td>${row.timed} / ${row.attempted}</td><td>${format(row.p50Ms)} / ${format(row.p95Ms)}</td>
      <td>${format(row.maxMovementPx)}</td><td>${row.skeletonFlashes} / ${row.loadingFlashes} / ${row.blankFlashes}</td>
      <td>${row.reads}</td><td>${row.navSlotChanges}</td></tr>`,
      )
      .join('')}</tbody>
  </table></div>`
}

function staffTabSection(report, rawFile, baseline) {
  if (!report) return ''
  return `<section class="panel staff-tabs"><h2>Staff tab switching</h2>
    <p>Administrator, ${report.activeStudents} synthetic students, Chromium on a local Docker network. <a href="${escape(rawFile)}">Raw observations</a></p>
    ${staffTabTable(report.summary)}
    ${baseline ? `<details><summary>Baseline totals</summary>${staffTabTable(baseline.summary)}</details>` : ''}
    ${report.configurations
      .map(
        ({ device, language, viewport, summary, error }) => `
      <details><summary>${escape(device)} ${escape(language)} (${viewport.width} × ${viewport.height})${error ? ' · failed' : ''}</summary>
      ${error ? `<p>${escape(error)}</p>` : ''}
      ${staffTabTable(summary)}
      ${report.screenshots
        .filter((image) => image.device === device && image.language === language)
        .map(
          ({ file, screen }) => `<p><a href="${escape(file)}">${escape(screen)} screenshot</a></p>`,
        )
        .join('')}
      </details>`,
      )
      .join('')}
    <p class="meta">Timing starts at the trusted browser click or tap. Movement is the largest change of any shared tab edge in CSS pixels. A nav slot changes when a tab moves more than 1 px between the start and end of a transition or when its box is unavailable.</p>
  </section>`
}

export function renderReport(card, baselineMetrics, notes) {
  const { label, manifest, metrics, comparison } = card
  const stages = manifest.stages ?? []
  const passed = stages.filter(({ status }) => status === 'passed').length
  const showBaseline = comparison?.comparable === true
  const charts = groups.map(([title, unit, divisor, definitions]) => {
    const rows = definitions.map(([name, key]) => ({
      name,
      current: metrics[key],
      baseline: showBaseline ? baselineMetrics[key] : null,
      delta: comparison?.deltas?.[key],
    }))
    const samples =
      title === 'Sync and load latency'
        ? `<p class="meta">Load p95 from ${metrics.loadSamples} observations${showBaseline ? `, baseline ${baselineMetrics.loadSamples}` : ''}. One observation per measured sync path.</p>`
        : ''
    return `<section class="panel"><h2>${title} <small>${unit}</small></h2>${chart(rows, unit, divisor, showBaseline)}${samples}</section>`
  })
  const stageRows = stages.map(({ name, status, seconds }) => ({
    name: `${name} (${status})`,
    current: status === 'skipped' ? null : seconds,
  }))
  const staffTabRows = staffTabSection(
    metrics.staffTabs,
    stages.find(({ name }) => name === 'staff-tabs')?.report,
    showBaseline ? baselineMetrics.staffTabs : null,
  )
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Wartaqi benchmark · ${escape(label)}</title>
  <style>
    :root { color-scheme: light dark; --ink: var(--foreground, CanvasText); --line: var(--border, color-mix(in srgb, CanvasText 22%, Canvas)); }
    body { margin: 0; font: 15px/1.45 var(--font-sans, system-ui, sans-serif); color: var(--ink); }
    main { max-width: 1040px; margin: 24px auto; }
    h1 { font-size: clamp(1.4rem, 4vw, 2rem); margin: 0 0 .4rem; overflow-wrap: anywhere; }
    h2 { margin: 0 0 .75rem; font-size: 1rem; }
    h2 small { margin-left: .4em; font-weight: normal; }
    p { margin: .45rem 0; }
    code { overflow-wrap: anywhere; }
    a { color: LinkText; }
    nav { display: flex; flex-wrap: wrap; gap: .45rem 1.25rem; margin: .85rem 0; }
    .meta, small { color: var(--muted-foreground, var(--ink)); }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 21rem), 1fr)); gap: 12px; margin-top: 16px; }
    .panel { min-width: 0; padding: 14px; border: 1px solid var(--line); border-radius: var(--radius, 8px); }
    .chart { list-style: none; display: grid; gap: .55rem; margin: 0; padding: 0; }
    .metric, .bar-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: .6rem; }
    .metric { overflow-wrap: anywhere; }
    .bar-row { grid-template-columns: minmax(0, 1fr) min(48%, 21ch); font-size: .84rem; font-variant-numeric: tabular-nums; }
    .bar-row span { text-align: right; overflow-wrap: anywhere; }
    .track { height: 8px; background: var(--secondary, color-mix(in srgb, CanvasText 11%, Canvas)); border-radius: 4px; }
    .track div { height: 100%; border-radius: inherit; }
    .Current { background: var(--chart-1, #2878c3); }
    .Baseline { background: var(--chart-2, #a06429); }
    .delta { font-size: .85rem; font-variant-numeric: tabular-nums; }
    details { margin: 1rem 0; }
    summary { margin-bottom: .65rem; cursor: pointer; }
    .staff-tabs { margin-top: 16px; }
    .table-scroll { overflow-x: auto; }
    .staff-tabs table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
    .staff-tabs :is(th, td) { padding: .45rem .6rem; border-bottom: 1px solid var(--line); text-align: end; }
    .staff-tabs th:first-child { text-align: start; }
    @media (max-width: 440px) { main { margin: 12px auto; } .panel { padding: 10px; } }
  </style>
</head>
<body><main>
  <h1>Wartaqi benchmark · ${escape(label)}</h1>
  <p class="meta">Report v${reportVersion} · ${escape(manifest.profile ?? 'Unknown profile')} · ${escape(manifest.protocol ?? 'Unknown protocol')}</p>
  <p>Checkout <code>${escape(manifest.branch || '(detached)')}</code> at <code>${escape(manifest.commit ?? 'unavailable')}</code>${manifest.dirty ? ' with local edits' : ''}.</p>
  <p>${passed} of ${stages.length} stages passed${passed !== stages.length ? '. Incomplete run.' : '.'}</p>
  <nav aria-label="Run files"><a href="${escape(label)}-card.md">Markdown card</a><a href="${escape(label)}-card.json">Metrics JSON</a><a href="${escape(label)}-benchmark.json">Run manifest</a></nav>
  ${comparison ? `<p>Baseline <strong>${escape(comparison.baseline)}</strong> at <code>${escape(comparison.baselineCommit ?? 'unavailable')}</code>. ${showBaseline ? 'Δ shows current minus baseline.' : `Comparison unavailable because ${escape(comparison.reasons.join(', '))} differ or are missing.`}${comparison.schemaChanged ? ' Database migrations differ.' : ''}</p>` : ''}
  <div class="grid">${charts.join('')}</div>
  ${staffTabRows}
  <details><summary>Stage coverage and duration (s)</summary>${chart(stageRows, 'seconds', 1, false)}</details>
  <details><summary>Measurement notes</summary><p>${escape(notes)}</p></details>
</main></body>
</html>
`
}
