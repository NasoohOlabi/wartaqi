import { ArrowLeft, ArrowRight, Pencil, RefreshCw, X } from 'lucide-react'
import { useId, useLayoutEffect, useRef } from 'react'
import {
  ASSISTANT_FIX_BRIEF_LIMIT,
  isAssistantFixBrief,
  type AssistantFixRequest,
} from './siteAssistantApi'
import { assistantFixCopy } from './siteAssistantFixCopy'
import type { useAssistantFixRequests } from './useAssistantFixRequests'
import type { Language } from './useLanguage'
import './siteAssistantFixes.css'

export function SiteAssistantFixes({
  fixes,
  language,
  onBack,
}: {
  fixes: ReturnType<typeof useAssistantFixRequests>
  language: Language
  onBack: () => void
}) {
  const { requests, draft, review, pending, notice, needsRefresh, setDraft, submit, edit } = fixes
  const labels = assistantFixCopy[language]
  const titleId = useId()
  const fieldId = useId()
  const helpId = useId()
  const statusId = useId()
  const title = useRef<HTMLHeadingElement>(null)
  const reviewTitle = useRef<HTMLHeadingElement>(null)
  const statusTitle = useRef<HTMLHeadingElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const editing = useRef(false)
  const locked = pending !== null
  const Back = language === 'ar' ? ArrowRight : ArrowLeft

  useLayoutEffect(() => title.current?.focus(), [])
  useLayoutEffect(() => {
    if (review) reviewTitle.current?.focus()
    else if (editing.current) {
      field.current?.focus()
      editing.current = false
    }
  }, [review])
  useLayoutEffect(() => {
    if (notice === 'queued' || notice === 'cancelled' || notice === 'uncertain') {
      statusTitle.current?.focus()
    }
  }, [notice])

  if (!requests || draft === null) return null
  const date = new Intl.DateTimeFormat(language, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Damascus',
  })

  return (
    <section className="site-assistant-fixes" aria-labelledby={titleId}>
      <header className="site-assistant-header">
        <button
          className="site-assistant-icon"
          type="button"
          title={labels.back}
          aria-label={labels.back}
          disabled={locked && pending !== 'list'}
          onClick={onBack}
        >
          <Back size={20} aria-hidden="true" />
        </button>
        <div className="site-assistant-header-title">
          <h2 id={titleId} ref={title} tabIndex={-1}>
            {labels.title}
          </h2>
        </div>
      </header>
      <div className="site-assistant-fixes-scroll">
        <div className="site-assistant-fixes-content">
          {review ? (
            <section className="site-assistant-fix-card">
              <div className="site-assistant-fix-heading">
                <h3 ref={reviewTitle} tabIndex={-1}>
                  {labels.reviewTitle}
                </h3>
                <button
                  className="site-assistant-icon"
                  type="button"
                  title={labels.edit}
                  aria-label={labels.edit}
                  disabled={locked}
                  onClick={() => {
                    editing.current = true
                    edit()
                  }}
                >
                  <Pencil size={18} aria-hidden="true" />
                </button>
              </div>
              <p className="site-assistant-fix-brief" dir="auto">
                {review.brief}
              </p>
              <dl className="site-assistant-fix-scope">
                <div>
                  <dt>{labels.project}</dt>
                  <dd>Wartaqi</dd>
                </div>
                <div>
                  <dt>{labels.workspace}</dt>
                  <dd>{labels.branch}</dd>
                </div>
                <div>
                  <dt>{labels.delivery}</dt>
                  <dd>{labels.pullRequest}</dd>
                </div>
                <div>
                  <dt>{labels.approval}</dt>
                  <dd>{labels.desktop}</dd>
                </div>
              </dl>
              <button
                className="primary site-assistant-fix-action"
                type="button"
                disabled={locked || needsRefresh}
                onClick={() => void submit({ action: 'confirm', id: review.id })}
              >
                {labels.queue}
              </button>
            </section>
          ) : (
            <form
              className="site-assistant-fix-card"
              onSubmit={(event) => {
                event.preventDefault()
                if (isAssistantFixBrief(draft))
                  void submit({ action: 'prepare', brief: draft.trim() })
              }}
            >
              <label htmlFor={fieldId}>{labels.brief}</label>
              <p className="site-assistant-fix-meta" id={helpId}>
                {labels.privateData} {labels.length}.
              </p>
              <textarea
                ref={field}
                id={fieldId}
                dir="auto"
                rows={4}
                maxLength={2 * ASSISTANT_FIX_BRIEF_LIMIT}
                aria-describedby={helpId}
                readOnly={locked}
                value={draft}
                onChange={(event) => setDraft(event.currentTarget.value)}
              />
              <button
                className="primary site-assistant-fix-action"
                type="submit"
                disabled={locked || needsRefresh || !isAssistantFixBrief(draft)}
              >
                {labels.review}
              </button>
            </form>
          )}
          <section aria-labelledby={statusId}>
            <div className="site-assistant-fix-heading">
              <h3 id={statusId} ref={statusTitle} tabIndex={-1}>
                {labels.statusTitle}
              </h3>
              <button
                className="site-assistant-icon"
                type="button"
                title={labels.refresh}
                aria-label={labels.refresh}
                disabled={locked}
                onClick={() => void submit({ action: 'list' })}
              >
                <RefreshCw size={18} aria-hidden="true" />
              </button>
            </div>
            <p className="site-assistant-fix-feedback" role="status">
              {pending ? labels.working : notice ? labels.notices[notice] : ''}
            </p>
            {requests.length ? (
              <ul className="site-assistant-fix-list">
                {requests.map((request: AssistantFixRequest) => (
                  <li key={request.id}>
                    <div className="site-assistant-fix-heading">
                      <div className="site-assistant-fix-row-meta">
                        <strong data-status={request.status}>
                          {labels.statuses[request.status]}
                        </strong>
                        <time dateTime={request.createdAt}>
                          {date.format(new Date(request.createdAt))}
                        </time>
                      </div>
                      {request.status === 'queued' && (
                        <button
                          className="site-assistant-icon"
                          type="button"
                          title={labels.cancel}
                          aria-label={labels.cancel}
                          aria-describedby={`fix-${request.id}`}
                          disabled={locked || needsRefresh}
                          onClick={() => void submit({ action: 'cancel', id: request.id })}
                        >
                          <X size={18} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    <p className="site-assistant-fix-brief" id={`fix-${request.id}`} dir="auto">
                      {request.brief}
                    </p>
                    <p className="site-assistant-fix-meta">
                      <bdi dir="ltr">Wartaqi fix {request.id.slice(0, 8)}</bdi>
                    </p>
                    {request.threadId && (
                      <p className="site-assistant-fix-meta">
                        {labels.thread} <bdi>{request.threadId}</bdi>
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="site-assistant-fix-meta">{labels.empty}</p>
            )}
          </section>
        </div>
      </div>
    </section>
  )
}
