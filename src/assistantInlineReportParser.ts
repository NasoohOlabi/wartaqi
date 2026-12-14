const reportTags = [
  'h2',
  'h3',
  'h4',
  'p',
  'strong',
  'em',
  'small',
  'ul',
  'ol',
  'li',
  'section',
  'article',
  'header',
  'footer',
  'table',
  'caption',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'blockquote',
  'hr',
  'br',
  'meter',
] as const

type ReportTag = (typeof reportTags)[number]
const allowedTags: ReadonlySet<string> = new Set(reportTags)
const allowedChildren: Partial<Record<ReportTag, readonly ReportTag[]>> = {
  ul: ['li'],
  ol: ['li'],
  table: ['caption', 'thead', 'tbody', 'tfoot', 'tr'],
  thead: ['tr'],
  tbody: ['tr'],
  tfoot: ['tr'],
  tr: ['th', 'td'],
}
const requiresParent = new Set<ReportTag>([
  'li',
  'caption',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
])
const phrasingTags = new Set<ReportTag>(['strong', 'em', 'small', 'br', 'meter'])
const phrasingParents = new Set<ReportTag>([
  'h2',
  'h3',
  'h4',
  'p',
  'caption',
  'strong',
  'em',
  'small',
  'meter',
])
const allowedTablePredecessors: Partial<Record<ReportTag, readonly ReportTag[]>> = {
  caption: [],
  thead: ['caption'],
  tbody: ['caption', 'thead', 'tbody'],
  tr: ['caption', 'thead', 'tr'],
  tfoot: ['caption', 'thead', 'tbody', 'tr'],
}

type ReportElement =
  | { tag: Exclude<ReportTag, 'meter' | 'hr' | 'br'>; children: ReportNode[] }
  | { tag: 'meter'; children: ReportNode[]; value: number }
  | { tag: 'hr' | 'br'; children: [] }

export type ReportNode = string | ReportElement
export type InlineReport = ReportNode[]

const maxBytes = 24_000
const maxDepth = 16
const maxElements = 1200
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" } as const

function isReportTag(tag: string): tag is ReportTag {
  return allowedTags.has(tag)
}

function isAllowedChild(parent: ReportElement | undefined, tag: ReportTag) {
  if (parent?.tag === 'table') {
    const predecessors = allowedTablePredecessors[tag]
    const previous = parent.children.at(-1)
    return (
      !!predecessors &&
      (!previous || (typeof previous !== 'string' && predecessors.includes(previous.tag)))
    )
  }
  const children = parent && allowedChildren[parent.tag]
  if (children) return children.includes(tag)
  return (
    !requiresParent.has(tag) &&
    (!parent || !phrasingParents.has(parent.tag) || phrasingTags.has(tag))
  )
}

export function parseAssistantInlineReport(html: string): InlineReport | null {
  if (html.length > maxBytes || new TextEncoder().encode(html).length > maxBytes) return null
  if (/(?![\t\n\r])\p{Cc}|[\u202a-\u202e\u2066-\u2069]/u.test(html)) return null

  const root: ReportNode[] = []
  const frames: ReportElement[] = []
  const tokens = /<[^>]*>|[^<]+/gy
  let elements = 0
  while (tokens.lastIndex < html.length) {
    const token = tokens.exec(html)?.[0]
    if (!token) return null

    const frame = frames.at(-1)
    const children = frame?.children ?? root
    if (!token.startsWith('<')) {
      if (!frame || allowedChildren[frame.tag]) {
        if (/[^\t\n\r ]/u.test(token)) return null
      } else {
        if (/&(?!amp;|lt;|gt;|quot;|#39;)/u.test(token)) return null
        children.push(
          token.replace(
            /&(amp|lt|gt|quot|#39);/gu,
            (_, name: keyof typeof entities) => entities[name],
          ),
        )
      }
      continue
    }

    const markup = /^<(\/?)([a-z][a-z0-9]*)([^>]*)>$/u.exec(token)
    if (!markup) return null
    const [, closing, tag, attributes] = markup
    if (!isReportTag(tag)) return null
    if (closing) {
      if (attributes || frame?.tag !== tag) return null
      frames.pop()
      continue
    }

    elements += 1
    if (elements > maxElements || frames.length >= maxDepth || !isAllowedChild(frame, tag))
      return null

    if (tag === 'hr' || tag === 'br') {
      if (attributes) return null
      children.push({ tag, children: [] })
      continue
    }

    if (tag === 'meter') {
      const value = /^ value="(100|[1-9]?[0-9])"$/u.exec(attributes)?.[1]
      if (value === undefined || frames.some((ancestor) => ancestor.tag === 'meter')) return null
      frames.push({ tag, value: Number(value), children: [] })
    } else {
      if (attributes) return null
      if (
        (tag === 'header' || tag === 'footer') &&
        frames.some(({ tag }) => tag === 'header' || tag === 'footer')
      )
        return null
      frames.push({ tag, children: [] })
    }
    children.push(frames[frames.length - 1])
  }

  return frames.length === 0 && elements > 0 ? root : null
}

export function formatReportPercent(value: number, language: string) {
  return new Intl.NumberFormat(language, { style: 'percent' }).format(value / 100)
}

export function inlineReportText(report: InlineReport, language: string): string {
  function toText(node: ReportNode): string {
    if (typeof node === 'string') return node.replace(/[\t\n\f\r ]+/gu, ' ')
    const content = node.children.map(toText).join('')
    switch (node.tag) {
      case 'strong':
      case 'em':
      case 'small':
      case 'thead':
      case 'tbody':
      case 'tfoot':
        return content
      case 'br':
      case 'hr':
        return '\n'
      case 'meter': {
        const percent = formatReportPercent(node.value, language)
        const label = content.trim()
        return !label || /^\p{Decimal_Number}+\s*[%٪]?$/u.test(label) || label === percent
          ? percent
          : `${label} (${percent})`
      }
      case 'ul':
      case 'ol':
        return (
          node.children
            .map(
              (item, index) =>
                `\n${node.tag === 'ol' ? `${index + 1}.` : '•'} ${toText(item).trim()}`,
            )
            .join('') + '\n'
        )
      case 'tr':
        return `${node.children.map((cell) => toText(cell).trim()).join(' | ')}\n`
      default:
        return `\n${content}\n`
    }
  }

  return report
    .map(toText)
    .join('')
    .replace(/ *\n */gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}
