import { createElement, type HTMLAttributes, type ReactNode } from 'react'
import type { Language } from './useLanguage'

const tags = new Set(
  'article section div header footer h2 h3 h4 p span strong b em i small br hr bdi time ul ol li dl dt dd table caption thead tbody tfoot tr th td details summary progress mark'.split(
    ' ',
  ),
)
const voidTags = new Set(['br', 'hr'])
const tableGroups = new Set(['thead', 'tbody', 'tfoot'])
const maxBytes = 32_768
const maxNodes = 2_048
const maxDepth = 20

type ReportProps = HTMLAttributes<HTMLElement> & {
  key?: number
  'data-status'?: string
  scope?: 'row' | 'col'
  max?: number
  value?: number
}

function reportProps(element: Element, progressLabel: string): ReportProps | undefined {
  const tag = element.localName
  const props: ReportProps = {}
  for (const { name, value } of element.attributes) {
    if (name === 'dir' && (value === 'ltr' || value === 'rtl' || value === 'auto')) {
      props.dir = value
    } else if (
      name === 'data-status' &&
      (value === 'present' || value === 'absent' || value === 'excused')
    ) {
      props['data-status'] = value
    } else if (tag === 'th' && name === 'scope' && (value === 'row' || value === 'col')) {
      props.scope = value
    } else if (tag === 'progress' && (name === 'max' || name === 'value')) {
      if (value.length > 16 || !/^\d+(?:\.\d+)?$/u.test(value)) return
      const number = Number(value)
      if (!Number.isFinite(number) || (name === 'max' && number <= 0)) return
      props[name] = number
    } else return
  }
  if (tag === 'progress') {
    if (props.value !== undefined && props.value > (props.max ?? 1)) return
    props['aria-label'] = progressLabel
  }
  return props
}

function tableLabels(table: HTMLTableElement) {
  const heading = Array.from(table.tHead?.rows ?? []).at(-1)
  if (!heading) return
  const cells = Array.from(heading.cells)
  if (!cells.length || cells.some((cell) => cell.localName !== 'th' || cell.scope === 'row')) return
  const labels = cells.map((cell) => cell.textContent?.trim() ?? '')
  if (labels.some((label) => !label || label.length > 160)) return
  if (Array.from(table.rows).some((row) => row.cells.length !== labels.length)) return
  return labels
}

export function reportMarkup(html: string | undefined, language: Language) {
  if (!html || html.length > maxBytes || new TextEncoder().encode(html).length > maxBytes) return
  const source = html.trim()
  if (!source || source.includes('\0')) return

  // The fragment stays in the template's inert document. Only approved names,
  // validated values and plain text reach React. Never adopt parsed DOM nodes.
  const template = document.createElement('template')
  try {
    template.innerHTML = source
  } catch {
    return
  }
  if (!template.content.childElementCount) return
  let nodeCount = 0
  let hasText = false
  const progressLabel = language === 'ar' ? 'التقدّم' : 'Progress'
  function render(
    node: Node,
    depth: number,
    parentTag: string,
    section: string,
    labels: string[] | undefined,
    column: number,
  ): ReactNode | undefined {
    nodeCount += 1
    if (nodeCount > maxNodes || depth > maxDepth) return
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.textContent ?? ''
      if (value.trim()) hasText = true
      if (parentTag === 'table' || parentTag === 'tr' || tableGroups.has(parentTag))
        return value.trim() ? undefined : null
      return value
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const element = node as Element
    const tag = element.localName
    if (!tags.has(tag) || element.namespaceURI !== 'http://www.w3.org/1999/xhtml') return
    const props = reportProps(element, progressLabel)
    if (!props) return
    props.key = nodeCount

    if (tag === 'table') {
      labels = tableLabels(element as HTMLTableElement)
      section = ''
      props.role = 'table'
      if (labels) props.className = 'assistant-report-stacked-table'
    } else if (tableGroups.has(tag)) {
      section = tag
      props.role = 'rowgroup'
    } else if (tag === 'tr') {
      props.role = 'row'
    } else if (tag === 'th') {
      props.role =
        (props.scope ?? (section === 'thead' ? 'col' : 'row')) === 'col'
          ? 'columnheader'
          : 'rowheader'
    } else if (tag === 'td') {
      props.role = 'cell'
    }

    if (voidTags.has(tag)) return createElement(tag, props)
    const children: ReactNode[] = []
    let childColumn = 0
    for (const child of node.childNodes) {
      const rendered = render(child, depth + 1, tag, section, labels, childColumn)
      if (rendered === undefined) return
      children.push(rendered)
      if (child.nodeType === Node.ELEMENT_NODE) childColumn += 1
    }
    const label = parentTag === 'tr' && section !== 'thead' ? labels?.[column] : undefined
    if (label && (tag === 'th' || tag === 'td')) {
      return createElement(
        tag,
        props,
        <span className="assistant-report-mobile-label" aria-hidden="true">
          {label}
        </span>,
        <div className="assistant-report-cell-content">{children}</div>,
      )
    }
    return createElement(tag, props, children)
  }

  const content: ReactNode[] = []
  for (const node of template.content.childNodes) {
    const rendered = render(node, 1, '', '', undefined, 0)
    if (rendered === undefined) return
    content.push(rendered)
  }
  // The server already serializes the sanitized fragment. A mismatch indicates
  // repair or dropped source, such as a missing closing tag or a duplicate attribute.
  if (hasText && template.innerHTML === source) return content
}
