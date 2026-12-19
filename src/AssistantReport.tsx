import { Maximize2, X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Language } from './useLanguage'
import './assistantReport.css'

const reportLabels = {
  en: {
    expand: 'Open full report',
    title: 'Assistant report',
    close: 'Close report',
  },
  ar: {
    expand: 'عرض التقرير كاملاً',
    title: 'تقرير المساعد',
    close: 'إغلاق التقرير',
  },
}

export function AssistantReport({ content, language }: { content: ReactNode; language: Language }) {
  const labels = reportLabels[language]
  const [expanded, setExpanded] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const titleId = useId()

  useLayoutEffect(() => {
    const element = dialog.current
    if (!expanded || !element || element.open) return
    element.showModal()
    title.current?.focus({ preventScroll: true })
  }, [expanded])

  return (
    <>
      <div className="assistant-report-preview">
        <div className="assistant-report-content">{content}</div>
        <button
          ref={trigger}
          type="button"
          className="assistant-report-expand"
          aria-haspopup="dialog"
          onClick={() => setExpanded(true)}
        >
          <Maximize2 size={16} aria-hidden="true" />
          {labels.expand}
        </button>
      </div>
      {expanded && (
        <dialog
          ref={dialog}
          className="assistant-report-dialog"
          aria-labelledby={titleId}
          aria-live="off"
          onCancel={(event) => event.stopPropagation()}
          onClose={() => {
            setExpanded(false)
            trigger.current?.focus({ preventScroll: true })
          }}
        >
          <div className="assistant-report-toolbar">
            <h2 id={titleId} ref={title} tabIndex={-1}>
              {labels.title}
            </h2>
            <button
              type="button"
              className="site-assistant-icon"
              aria-label={labels.close}
              title={labels.close}
              onClick={() => dialog.current?.close()}
            >
              <X size={20} aria-hidden="true" />
            </button>
          </div>
          <div className="assistant-report-content">{content}</div>
        </dialog>
      )}
    </>
  )
}
