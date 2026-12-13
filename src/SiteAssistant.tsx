import { ArrowUp, Download, Sparkles, X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import {
  ASSISTANT_QUESTION_LIMIT,
  assistantWorkbook,
  requestAssistant,
  type AssistantAction,
} from './siteAssistantApi'
import { useLanguage } from './useLanguage'
import './siteAssistant.css'

const copy = {
  en: {
    title: 'Site assistant',
    shortTitle: 'Assistant',
    close: 'Close assistant',
    question: 'Your question',
    send: 'Send question',
    you: 'You',
    prompts: 'Suggested questions',
    staff: ['List courses'],
    student: ['Show my attendance'],
    intro:
      'AI may process your question and relevant records. Leave out passwords, phone numbers and sign-in codes.',
    offline: 'Connect to Wartaq to use the assistant.',
    asking: 'Waiting for the assistant…',
    confirming: 'Saving the confirmed change…',
    cancelling: 'Cancelling the proposed change…',
    preview: 'Proposed change',
    review: 'Review the proposed change before confirming.',
    confirm: 'Confirm change',
    cancel: 'Cancel change',
    report: 'Excel report ready',
    download: 'Download Excel report',
    filename: 'wartaq-report.xlsx',
    askError: 'The assistant could not answer.',
    cancelError: 'The cancellation could not be verified. No change was confirmed.',
    confirmError:
      'The result could not be verified. The change may have been saved. Check the records before requesting it again.',
  },
  ar: {
    title: 'مساعد الموقع',
    shortTitle: 'المساعد',
    close: 'إغلاق المساعد',
    question: 'سؤالك',
    send: 'إرسال السؤال',
    you: 'أنت',
    prompts: 'أسئلة مقترحة',
    staff: ['اعرض الدورات'],
    student: ['أرني سجل حضوري'],
    intro:
      'قد يعالج الذكاء الاصطناعي سؤالك والسجلات المرتبطة به. لا ترسل كلمات المرور أو أرقام الهاتف أو رموز تسجيل الدخول.',
    offline: 'اتصل بوارتق لاستخدام المساعد.',
    asking: 'بانتظار رد المساعد…',
    confirming: 'جارٍ حفظ التغيير المؤكّد…',
    cancelling: 'جارٍ إلغاء التغيير المقترح…',
    preview: 'تغيير مقترح',
    review: 'راجع التغيير المقترح قبل تأكيده.',
    confirm: 'تأكيد التغيير',
    cancel: 'إلغاء التغيير',
    report: 'تقرير إكسل جاهز',
    download: 'تنزيل تقرير إكسل',
    filename: 'تقرير-وارتق.xlsx',
    askError: 'تعذّر على المساعد الإجابة.',
    cancelError: 'تعذّر التحقق من الإلغاء. لم يُؤكَّد التغيير.',
    confirmError: 'تعذّر التحقق من النتيجة. ربما حُفظ التغيير. راجع السجلات قبل طلبه مجددًا.',
  },
}

type Message =
  { kind: 'question' | 'answer' | 'approval'; text: string } | { kind: 'report'; workbook: Blob }

type Role = 'administrator' | 'teacher' | 'student'

export function SiteAssistant({
  userId,
  available,
  canWrite,
  role,
}: {
  userId: string
  available: boolean
  canWrite: boolean
  role: Role
}) {
  const { language } = useLanguage()
  const labels = copy[language]
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        className="site-assistant-launch"
        type="button"
        aria-label={labels.title}
        aria-haspopup="dialog"
        title={labels.title}
        onClick={() => setOpen(true)}
      >
        <Sparkles size={19} aria-hidden="true" />
        <span>{labels.shortTitle}</span>
      </button>
      {open && (
        <AssistantDialog
          userId={userId}
          available={available}
          canWrite={canWrite}
          role={role}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function AssistantDialog({
  userId,
  available,
  canWrite,
  role,
  onClose,
}: {
  userId: string
  available: boolean
  canWrite: boolean
  role: Role
  onClose: () => void
}) {
  const { language } = useLanguage()
  const labels = copy[language]
  const titleId = useId()
  const questionId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const questionInput = useRef<HTMLTextAreaElement>(null)
  const preview = useRef<HTMLDivElement>(null)
  const conversation = useRef<string | null>(null)
  const active = useRef<{ controller: AbortController; action: AssistantAction['action'] } | null>(
    null,
  )
  const approval = useRef<string | null>(null)
  const [reviewing, setReviewing] = useState(false)
  const [messages, setMessages] = useState<Message[]>([])
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState<AssistantAction['action'] | null>(null)
  const [issue, setIssue] = useState<AssistantAction['action'] | null>(null)
  const [online, setOnline] = useState(() => navigator.onLine)
  const connected = available && online

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    if (!element.open) element.showModal()
    heading.current?.focus()
    const goOnline = () => setOnline(true)
    const goOffline = () => setOnline(false)
    const abort = () => active.current?.controller.abort()
    const viewport = window.visualViewport
    const viewportChanged = () => {
      if (!viewport) return
      const keyboard = viewport.scale === 1 && window.innerHeight - viewport.height > 100
      if (keyboard) {
        element.style.setProperty('--assistant-keyboard-height', `${viewport.height}px`)
        element.style.setProperty('--assistant-keyboard-top', `${viewport.offsetTop}px`)
        const bottom = window.innerHeight - viewport.height - viewport.offsetTop
        element.style.setProperty('--assistant-keyboard-bottom', `${Math.max(0, bottom)}px`)
      } else {
        element.style.removeProperty('--assistant-keyboard-height')
        element.style.removeProperty('--assistant-keyboard-top')
        element.style.removeProperty('--assistant-keyboard-bottom')
      }
    }
    viewport?.addEventListener('resize', viewportChanged)
    viewport?.addEventListener('scroll', viewportChanged)
    viewportChanged()
    window.addEventListener('online', goOnline)
    window.addEventListener('offline', goOffline)
    window.addEventListener('pagehide', abort)
    return () => {
      abort()
      viewport?.removeEventListener('resize', viewportChanged)
      viewport?.removeEventListener('scroll', viewportChanged)
      window.removeEventListener('online', goOnline)
      window.removeEventListener('offline', goOffline)
      window.removeEventListener('pagehide', abort)
    }
  }, [])

  useLayoutEffect(() => {
    if (connected) return
    const wasConfirming = active.current?.action === 'confirm'
    active.current?.controller.abort()
    active.current = null
    conversation.current = null
    approval.current = null
    // Drop private state before paint when the confirmed connection is lost.
    // oxlint-disable-next-line react/set-state-in-effect
    setReviewing(false)
    setMessages([])
    setDraft('')
    setPending(null)
    setIssue((previous) => (wasConfirming || previous === 'confirm' ? 'confirm' : null))
  }, [connected])

  useLayoutEffect(() => {
    const element = log.current
    if (reviewing) preview.current?.focus()
    else if (element) element.scrollTop = element.scrollHeight
  }, [messages, pending, reviewing, issue])

  async function send(action: AssistantAction) {
    if (!connected || !navigator.onLine || active.current || issue === 'confirm') return
    if (action.action === 'ask') {
      if (approval.current) return
      setDraft('')
      setMessages((previous) => [...previous, { kind: 'question', text: action.question }])
    } else {
      if (action.approvalId !== approval.current) return
      approval.current = null
      setReviewing(false)
      heading.current?.focus()
    }
    const request = { controller: new AbortController(), action: action.action }
    active.current = request
    setPending(action.action)
    setIssue(null)
    try {
      conversation.current ??= crypto.randomUUID()
      const result = await requestAssistant(
        userId,
        conversation.current,
        language,
        action,
        request.controller.signal,
      )
      if (active.current !== request || request.controller.signal.aborted) return
      if (!navigator.onLine) throw new Error('Assistant connection lost')
      if (action.action !== 'ask' && result.kind !== 'answer')
        throw new Error('Unexpected approval decision response')
      if (result.kind === 'report' && role !== 'administrator')
        throw new Error('Unexpected assistant report for this role')
      if (result.kind === 'approval') {
        if (!canWrite) throw new Error('Unexpected assistant approval for this account')
        approval.current = result.approvalId
        setReviewing(true)
      }
      const message: Message =
        result.kind === 'report'
          ? { kind: 'report', workbook: assistantWorkbook(result.base64) }
          : { kind: result.kind, text: result.text }
      setMessages((previous) => [...previous, message])
    } catch {
      if (active.current !== request || request.controller.signal.aborted) return
      setIssue(action.action)
    } finally {
      if (active.current === request && !request.controller.signal.aborted) {
        active.current = null
        setPending(null)
      }
    }
  }

  function decide(action: 'confirm' | 'cancel') {
    const approvalId = approval.current
    if (approvalId) void send({ action, approvalId })
  }

  function close() {
    if (active.current?.action === 'confirm') return
    active.current?.controller.abort()
    dialog.current?.close()
  }

  function download(workbook: Blob) {
    if (!connected || !navigator.onLine) return
    const url = URL.createObjectURL(workbook)
    const link = document.createElement('a')
    link.href = url
    link.download = labels.filename
    try {
      link.click()
    } finally {
      URL.revokeObjectURL(url)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="site-assistant-dialog"
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <div className="site-assistant-shell">
        <header className="site-assistant-header">
          <Sparkles size={22} aria-hidden="true" />
          <h2 id={titleId} ref={heading} tabIndex={-1}>
            {labels.title}
          </h2>
          <button
            type="button"
            className="site-assistant-close"
            title={labels.close}
            aria-label={labels.close}
            disabled={pending === 'confirm'}
            onClick={close}
          >
            <X size={21} aria-hidden="true" />
          </button>
        </header>
        <div
          className="site-assistant-log"
          ref={log}
          role="log"
          aria-label={labels.title}
          tabIndex={0}
        >
          {connected && messages.length === 0 && (
            <div className="site-assistant-welcome">
              <p>{labels.intro}</p>
              <div role="group" aria-label={labels.prompts} className="site-assistant-prompts">
                {(role === 'student' ? labels.student : labels.staff).map((prompt) => (
                  <button
                    className="secondary"
                    key={prompt}
                    type="button"
                    onClick={() => {
                      setDraft(prompt)
                      questionInput.current?.focus()
                    }}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}
          {messages.map((message, index) => (
            <div
              key={index}
              className="site-assistant-message"
              data-kind={message.kind}
              ref={reviewing && index === messages.length - 1 ? preview : undefined}
              tabIndex={reviewing && index === messages.length - 1 ? -1 : undefined}
            >
              <strong>
                {message.kind === 'question'
                  ? labels.you
                  : message.kind === 'approval'
                    ? labels.preview
                    : labels.shortTitle}
              </strong>
              {message.kind === 'report' ? (
                <>
                  <p>{labels.report}</p>
                  <button
                    className="secondary"
                    type="button"
                    aria-label={labels.download}
                    title={labels.download}
                    disabled={!connected}
                    onClick={() => download(message.workbook)}
                  >
                    <Download size={19} aria-hidden="true" />
                    <span>XLSX</span>
                  </button>
                </>
              ) : (
                <p dir="auto">{message.text}</p>
              )}
            </div>
          ))}
          {pending && (
            <p className="site-assistant-status" role="status">
              {pending === 'ask'
                ? labels.asking
                : pending === 'confirm'
                  ? labels.confirming
                  : labels.cancelling}
            </p>
          )}
          {issue && (
            <p className="site-assistant-error" role="alert">
              {issue === 'confirm'
                ? labels.confirmError
                : issue === 'cancel'
                  ? labels.cancelError
                  : labels.askError}
            </p>
          )}
          {!connected && (
            <p className="site-assistant-status" role="status">
              {labels.offline}
            </p>
          )}
        </div>
        {connected && reviewing && (
          <div className="site-assistant-review">
            <p>{labels.review}</p>
            <div className="site-assistant-decisions">
              <button type="button" className="secondary" onClick={() => decide('cancel')}>
                {labels.cancel}
              </button>
              <button type="button" className="primary" onClick={() => decide('confirm')}>
                {labels.confirm}
              </button>
            </div>
          </div>
        )}
        {connected && !reviewing && issue !== 'confirm' && (
          <form
            className="site-assistant-form"
            onSubmit={(event) => {
              event.preventDefault()
              const question = draft.trim()
              if (question.length > 0 && question.length <= ASSISTANT_QUESTION_LIMIT)
                void send({ action: 'ask', question })
            }}
          >
            <label htmlFor={questionId}>{labels.question}</label>
            <div className="site-assistant-compose">
              <textarea
                ref={questionInput}
                id={questionId}
                rows={2}
                dir="auto"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                maxLength={ASSISTANT_QUESTION_LIMIT}
                readOnly={pending !== null}
                autoComplete="off"
              />
              <button
                type="submit"
                className="primary"
                aria-label={labels.send}
                title={labels.send}
                disabled={pending !== null || !draft.trim()}
              >
                <ArrowUp size={21} aria-hidden="true" />
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  )
}
