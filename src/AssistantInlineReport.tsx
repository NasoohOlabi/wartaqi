import { createElement, type ReactNode } from 'react'
import {
  formatReportPercent,
  inlineReportText,
  type InlineReport,
  type ReportNode,
} from './assistantInlineReportParser'
import type { Language } from './useLanguage'
import './assistantInlineReport.css'

const labels = {
  en: { region: 'Inline report', table: 'Report table', meter: 'Percentage' },
  ar: { region: 'تقرير مضمن', table: 'جدول التقرير', meter: 'النسبة المئوية' },
} as const

type Element = Exclude<ReportNode, string>
type TableGroup = { tag: 'caption' | 'thead' | 'tbody' | 'tfoot'; children: ReportNode[] }

function elements(nodes: ReportNode[]) {
  return nodes.filter((node): node is Element => typeof node !== 'string')
}

function tableGroups(table: Element) {
  const groups: TableGroup[] = []
  for (const node of elements(table.children)) {
    const { tag, children } = node
    if (tag === 'tr') {
      const last = groups.at(-1)
      if (last?.tag === 'tbody') last.children.push(node)
      else groups.push({ tag: 'tbody', children: [node] })
    } else if (tag === 'caption' || tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
      groups.push({ tag, children })
    }
  }
  return groups
}

function tableColumnLabels(groups: TableGroup[], language: Language) {
  const headers = groups.filter((group) => group.tag === 'thead')
  if (headers.length !== 1 || headers[0].children.length !== 1) return []
  const cells = elements(elements(headers[0].children)[0].children)
  if (!cells.length || cells.some(({ tag }) => tag !== 'th')) return []
  const columns = cells.map(({ children }) => inlineReportText(children, language))
  const sameWidth = groups
    .filter(({ tag }) => tag === 'tbody' || tag === 'tfoot')
    .every(({ children }) =>
      elements(children).every((row) => row.children.length === columns.length),
    )
  return sameWidth && columns.every(Boolean) ? columns : []
}

function renderTable(table: Element, language: Language, key: number) {
  const groups = tableGroups(table)
  const columns = tableColumnLabels(groups, language)
  const caption = groups.find(({ tag }) => tag === 'caption')
  const name = (caption && inlineReportText(caption.children, language)) || labels[language].table
  const stacked = columns.length > 0

  return (
    <div
      className="assistant-inline-report-table-frame"
      tabIndex={stacked ? undefined : 0}
      role={stacked ? undefined : 'group'}
      aria-label={stacked ? undefined : name}
      key={key}
    >
      <table className="assistant-inline-report-table" data-stacked={stacked} role="table">
        {groups.map(({ tag, children }, groupIndex) => {
          if (tag === 'caption') {
            return <caption key={groupIndex}>{renderNodes(children, language)}</caption>
          }
          const heading = tag === 'thead'
          const rows = elements(children).map((row, rowIndex) => (
            <tr key={rowIndex} role="row">
              {elements(row.children).map((cell, cellIndex) => {
                const content = renderNodes(cell.children, language)
                const label = !heading && columns[cellIndex]
                const cellContent = label ? (
                  <>
                    <span className="assistant-inline-report-cell-label" aria-hidden="true">
                      {label}
                    </span>
                    <div className="assistant-inline-report-cell-value">{content}</div>
                  </>
                ) : (
                  content
                )
                return cell.tag === 'th' ? (
                  <th
                    key={cellIndex}
                    scope={heading ? 'col' : 'row'}
                    role={heading ? 'columnheader' : 'rowheader'}
                  >
                    {cellContent}
                  </th>
                ) : (
                  <td key={cellIndex} role="cell">
                    {cellContent}
                  </td>
                )
              })}
            </tr>
          ))
          return createElement(tag, { key: groupIndex, role: 'rowgroup' }, rows)
        })}
      </table>
    </div>
  )
}

function renderNodes(nodes: InlineReport, language: Language): ReactNode[] {
  return nodes.map((node, key) => {
    if (typeof node === 'string') return node
    if (node.tag === 'table') return renderTable(node, language, key)
    if (node.tag === 'br' || node.tag === 'hr') return createElement(node.tag, { key })
    const children = renderNodes(node.children, language)
    if (node.tag === 'meter') {
      const percent = formatReportPercent(node.value, language)
      const content = inlineReportText(node.children, language)
      const label = /\p{Letter}/u.test(content) ? content : labels[language].meter
      return (
        <span className="assistant-inline-report-metric" key={key}>
          <meter max={100} value={node.value} aria-label={label}>
            {children}
          </meter>
          <span aria-hidden="true">{percent}</span>
        </span>
      )
    }
    return createElement(node.tag, { key }, children)
  })
}

export function AssistantInlineReport({
  report,
  language,
}: {
  report: InlineReport
  language: Language
}) {
  return (
    <section
      className="assistant-inline-report"
      aria-label={labels[language].region}
      dir={language === 'ar' ? 'rtl' : 'ltr'}
    >
      {renderNodes(report, language)}
    </section>
  )
}
