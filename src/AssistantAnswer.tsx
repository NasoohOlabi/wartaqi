import { ArrowUpRight, ChevronDown, ChevronUp } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import {
  attendanceStatuses,
  attendanceStatusLabels,
  hasSessionHeading,
  parseSessionAnswer,
  type SessionAnswer,
} from './assistantSessionAnswer'
import { attendanceLinkHref } from './queryState'
import type { AssistantAttendanceLink } from './siteAssistantApi'
import { useLanguage, type Language } from './useLanguage'
import './assistantAnswer.css'

const previewRows = 8
const labels = {
  en: {
    attendance: 'Session attendance',
    student: 'Student',
    status: 'Status',
    showAll: 'Show all',
    showFewer: 'Show fewer',
    openSession: 'Open full attendance table',
    openAttendance: 'Open attendance',
    newTab: ' (opens in a new tab)',
    rowCount: (shown: number, total: number) =>
      shown === total
        ? `${total} ${total === 1 ? 'record' : 'records'} in this reply`
        : `Showing ${shown} of ${total} records in this reply`,
  },
  ar: {
    attendance: 'حضور الجلسة',
    student: 'الطالب',
    status: 'الحالة',
    showAll: 'عرض الكل',
    showFewer: 'عرض أقل',
    openSession: 'فتح جدول الحضور الكامل',
    openAttendance: 'فتح صفحة الحضور',
    newTab: ' (يفتح في علامة تبويب جديدة)',
    rowCount: (shown: number, total: number) =>
      shown === total
        ? `عدد السجلات في الرد ${total}`
        : `يظهر ${shown} من أصل ${total} في هذا الرد`,
  },
}

function InlineAnswer({ text }: { text: string }) {
  return text
    .split(/(?<![\\*])(\*\*[^*\r\n]+\*\*)(?!\*)/u)
    .map((part, index) => (index % 2 ? <strong key={index}>{part.slice(2, -2)}</strong> : part))
}

function ProseAnswer({ text }: { text: string }) {
  // Keep HTML-like text, code fences and unrecognized session formats verbatim.
  if (/[<>]|```|~~~/u.test(text) || hasSessionHeading(text)) {
    return (
      <p className="assistant-answer-prose" dir="auto">
        {text}
      </p>
    )
  }

  type Block = { kind: 'list' | 'paragraph'; lines: string[] }
  const blocks: Block[] = []
  let block: Block | undefined
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim()) {
      block = undefined
      continue
    }
    const item = /^[-*•] (\S.*)$/u.exec(line)?.[1]
    const kind = item === undefined ? 'paragraph' : 'list'
    if (block?.kind !== kind) {
      block = { kind, lines: [] }
      blocks.push(block)
    }
    block.lines.push(item ?? line)
  }

  return blocks.map(({ kind, lines }, index) =>
    kind === 'list' ? (
      <ul className="assistant-answer-bullets" key={index}>
        {lines.map((line, lineIndex) => (
          <li dir="auto" key={lineIndex}>
            <InlineAnswer text={line} />
          </li>
        ))}
      </ul>
    ) : (
      <p className="assistant-answer-prose" dir="auto" key={index}>
        <InlineAnswer text={lines.join('\n')} />
      </p>
    ),
  )
}

function SessionAttendance({
  answer,
  language,
  link,
}: {
  answer: SessionAnswer
  language: Language
  link: ReactNode
}) {
  const word = labels[language]
  const marks = attendanceStatusLabels[language]
  const [expanded, setExpanded] = useState(false)
  const rowsId = useId()
  const total = answer.rows.length
  const rows = expanded ? answer.rows : answer.rows.slice(0, previewRows)
  const counts = { present: 0, absent: 0, excused: 0, unmarked: 0 }
  for (const { status } of answer.rows) counts[status] += 1
  if (answer.filter) counts[answer.filter.status] = answer.filter.total

  return (
    <>
      <div className="assistant-answer-heading">
        <h3>{answer.course ? <bdi>{answer.course}</bdi> : word.attendance}</h3>
        <time dateTime={answer.date} dir="ltr">
          {answer.date}
        </time>
      </div>
      {link}
      {answer.empty ? (
        <p dir="auto">{answer.empty}</p>
      ) : (
        <>
          <div className="assistant-answer-meta">
            <p className="assistant-answer-row-count" aria-live="polite">
              {word.rowCount(rows.length, total)}
            </p>
            {total > previewRows && (
              <button
                type="button"
                className="assistant-answer-toggle"
                aria-controls={rowsId}
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? word.showFewer : word.showAll}
                {expanded ? (
                  <ChevronUp size={16} aria-hidden="true" />
                ) : (
                  <ChevronDown size={16} aria-hidden="true" />
                )}
              </button>
            )}
          </div>
          <ul className="assistant-answer-summary" role="list">
            {attendanceStatuses.map(
              (status) =>
                counts[status] > 0 && (
                  <li className="assistant-answer-mark" data-status={status} key={status}>
                    <b>{counts[status]}</b> {marks[status]}
                  </li>
                ),
            )}
          </ul>
          {answer.notice && (
            <p className="assistant-answer-notice" dir="auto">
              {answer.notice}
            </p>
          )}
          <table className="assistant-answer-table" aria-label={word.attendance} role="table">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">
                  {word.student}
                </th>
                <th scope="col" role="columnheader">
                  {word.status}
                </th>
              </tr>
            </thead>
            <tbody id={rowsId} role="rowgroup">
              {rows.map(({ name, status }, index) => (
                <tr role="row" key={index}>
                  <th scope="row" role="rowheader">
                    <span className="assistant-answer-mobile-label" aria-hidden="true">
                      {word.student}
                    </span>
                    <span>
                      <bdi>{name}</bdi>
                    </span>
                  </th>
                  <td role="cell">
                    <span className="assistant-answer-mobile-label" aria-hidden="true">
                      {word.status}
                    </span>
                    <span className="assistant-answer-mark" data-status={status}>
                      {marks[status]}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  )
}

export function AssistantAnswer({
  text,
  attendanceLink,
}: {
  text: string
  attendanceLink?: AssistantAttendanceLink
}) {
  const { language } = useLanguage()
  const session = parseSessionAnswer(text)
  const word = labels[language]
  const link = attendanceLink && (
    <a
      className="assistant-answer-link"
      href={attendanceLinkHref(attendanceLink)}
      target="_blank"
      rel="noopener noreferrer"
    >
      <span>{attendanceLink.page === 'attendance' ? word.openAttendance : word.openSession}</span>
      <span className="sr-only">{word.newTab}</span>
      <ArrowUpRight size={16} aria-hidden="true" />
    </a>
  )

  return (
    <div className="assistant-answer">
      {session ? (
        <SessionAttendance key={text} answer={session} language={language} link={link} />
      ) : (
        <>
          <ProseAnswer text={text} />
          {link}
        </>
      )}
    </div>
  )
}
