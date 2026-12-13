import { ArrowDown, ArrowUp, Check, Copy, Download, Sparkles, SquarePen, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { AssistantAnswer } from './AssistantAnswer'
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
    newChat: 'New chat',
    question: 'Your question',
    placeholder: 'Ask the assistant…',
    send: 'Send question',
    you: 'You',
    welcome: 'What would you like to check?',
    prompts: 'Suggested questions',
    staff: ['List courses', 'How do I take attendance?'],
    student: ['Show my attendance', 'What does excused mean?'],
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
    jump: 'Jump to latest',
    copyAnswer: 'Copy answer',
    copied: 'Copied',
    copyError: 'Could not copy',
    askError: 'The assistant could not answer.',
    cancelError: 'The cancellation could not be verified. No change was confirmed.',
    confirmError:
      'The result could not be verified. The change may have been saved. Check the records before requesting it again.',
  },
  ar: {
    title: 'مساعد الموقع',
    shortTitle: 'المساعد',
    close: 'إغلاق المساعد',
    newChat: 'محادثة جديدة',
    question: 'سؤالك',
    placeholder: 'اسأل المساعد…',
    send: 'إرسال السؤال',
    you: 'أنت',
    welcome: 'كيف أساعدك؟',
    prompts: 'أسئلة مقترحة',
    staff: ['اعرض الدورات', 'كيف أسجّل الحضور؟'],
    student: ['أرني سجل حضوري', 'ما معنى معذور؟'],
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
    jump: 'انتقل إلى آخر رسالة',
    copyAnswer: 'نسخ الإجابة',
    copied: 'تم النسخ',
    copyError: 'تعذّر النسخ',
    askError: 'تعذّر على المساعد الإجابة.',
    cancelError: 'تعذّر التحقق من الإلغاء. لم يُؤكَّد التغيير.',
    confirmError: 'تعذّر التحقق من النتيجة. ربما حُفظ التغيير. راجع السجلات قبل طلبه مجددًا.',
  },
}

type Message =
  | { kind: 'question' | 'approval'; text: string }
  | { kind: 'answer'; text: string; receivedAt: Date }
  | { kind: 'report'; workbook: Blob }

type Role = 'administrator' | 'teacher' | 'student'

function desktopInput() {
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches
}

function atLatest(element: HTMLElement) {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= 48
}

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
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const latestMessage = useRef<HTMLDivElement>(null)
  const lastMessageCount = useRef(0)
  const following = useRef(true)
  const questionInput = useRef<HTMLTextAreaElement>(null)
  const returnToComposer = useRef(false)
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
  const [awayFromLatest, setAwayFromLatest] = useState(false)
  const connected = available && online
  const canCompose = connected && !reviewing && issue !== 'confirm'

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    if (!element.open) element.showModal()
    if (desktopInput() && questionInput.current) questionInput.current.focus()
    else heading.current?.focus()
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
        element.style.setProperty('--assistant-bottom-inset', '0px')
      } else {
        element.style.removeProperty('--assistant-keyboard-height')
        element.style.removeProperty('--assistant-keyboard-top')
        element.style.removeProperty('--assistant-bottom-inset')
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
    following.current = true
    returnToComposer.current = false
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
    if (!element) return
    const newest = latestMessage.current
    const added = messages.length > lastMessageCount.current
    lastMessageCount.current = messages.length
    if (reviewing) newest?.focus({ preventScroll: true })
    if (!following.current && !reviewing) return
    if (added && newest) {
      // Retain a short question above the reply when there is room to read both.
      const previous = newest.previousElementSibling
      const target =
        newest.dataset.kind === 'answer' &&
        previous instanceof HTMLElement &&
        previous.dataset.kind === 'question' &&
        previous.offsetHeight <= Math.min(96, element.clientHeight / 4)
          ? previous
          : newest
      const start = target.getBoundingClientRect().top - element.getBoundingClientRect().top
      const end = element.scrollHeight - element.clientHeight
      element.scrollTop = Math.min(end, element.scrollTop + start - 16)
    } else {
      element.scrollTop = element.scrollHeight
    }
  }, [messages, pending, reviewing, issue])

  useLayoutEffect(() => {
    const element = log.current
    const timeline = content.current
    if (!element || !timeline) return
    const observer = new ResizeObserver(() => setAwayFromLatest(!atLatest(element)))
    observer.observe(element)
    observer.observe(timeline)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    const input = questionInput.current
    if (!canCompose || !input) return
    if (returnToComposer.current) {
      input.focus({ preventScroll: true })
      returnToComposer.current = false
    }
    if (CSS.supports('field-sizing', 'content')) return
    const fit = () => {
      input.style.height = '0px'
      input.style.height = `${input.scrollHeight}px`
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [canCompose, draft, pending])

  async function send(action: AssistantAction) {
    if (!connected || !navigator.onLine || active.current || issue === 'confirm') return
    if (action.action === 'ask') {
      if (approval.current) return
      if (desktopInput()) questionInput.current?.focus({ preventScroll: true })
      setDraft('')
      setMessages((previous) => [...previous, { kind: 'question', text: action.question }])
    } else {
      if (action.approvalId !== approval.current) return
      approval.current = null
      setReviewing(false)
      heading.current?.focus()
    }
    following.current = true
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
          : result.kind === 'answer'
            ? { kind: 'answer', text: result.text, receivedAt: new Date() }
            : { kind: 'approval', text: result.text }
      if (action.action !== 'ask' && desktopInput() && document.activeElement === heading.current)
        returnToComposer.current = true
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

  function newChat() {
    if (!connected || active.current || approval.current || issue === 'confirm') return
    conversation.current = null
    following.current = true
    setMessages([])
    setDraft('')
    setIssue(null)
    if (desktopInput()) questionInput.current?.focus({ preventScroll: true })
    else heading.current?.focus({ preventScroll: true })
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
          <span className="site-assistant-brand" aria-hidden="true">
            <Sparkles size={17} />
          </span>
          <h2 id={titleId} ref={heading} tabIndex={-1}>
            {labels.title}
          </h2>
          <button
            type="button"
            className="site-assistant-icon"
            title={labels.newChat}
            aria-label={labels.newChat}
            disabled={!connected || pending !== null || reviewing || issue === 'confirm'}
            onClick={newChat}
          >
            <SquarePen size={19} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="site-assistant-icon"
            title={labels.close}
            aria-label={labels.close}
            disabled={pending === 'confirm'}
            onClick={close}
          >
            <X size={21} aria-hidden="true" />
          </button>
        </header>
        <div className="site-assistant-timeline">
          <div
            className="site-assistant-log"
            ref={log}
            role="log"
            aria-label={labels.title}
            tabIndex={0}
            onScroll={(event) => {
              following.current = atLatest(event.currentTarget)
              setAwayFromLatest(!following.current)
            }}
          >
            <div className="site-assistant-column site-assistant-content" ref={content}>
              {connected && messages.length === 0 && (
                <div className="site-assistant-welcome">
                  <span className="site-assistant-motif" aria-hidden="true">
                    <Sparkles size={21} strokeWidth={1.5} />
                  </span>
                  <h3>{labels.welcome}</h3>
                  <div role="group" aria-label={labels.prompts} className="site-assistant-prompts">
                    {(role === 'student' ? labels.student : labels.staff).map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => {
                          setDraft(prompt)
                          questionInput.current?.focus({ preventScroll: true })
                        }}
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                  <p>{labels.intro}</p>
                </div>
              )}
              {messages.map((message, index) => (
                <div
                  key={index}
                  className="site-assistant-message"
                  data-kind={message.kind}
                  ref={index === messages.length - 1 ? latestMessage : undefined}
                  tabIndex={reviewing && index === messages.length - 1 ? -1 : undefined}
                >
                  {message.kind === 'answer' && (
                    <>
                      <span className="sr-only">{labels.shortTitle}</span>
                      <AssistantAnswer text={message.text} />
                      <AnswerMeta language={language} text={message.text} at={message.receivedAt} />
                    </>
                  )}
                  {message.kind === 'question' && (
                    <>
                      <span className="sr-only">{labels.you}</span>
                      <p className="site-assistant-plain" dir="auto">
                        {message.text}
                      </p>
                    </>
                  )}
                  {message.kind === 'approval' && (
                    <>
                      <strong>{labels.preview}</strong>
                      <p className="site-assistant-plain" dir="auto">
                        {message.text}
                      </p>
                    </>
                  )}
                  {message.kind === 'report' && (
                    <>
                      <p>{labels.report}</p>
                      <button
                        className="secondary site-assistant-download"
                        type="button"
                        aria-label={labels.download}
                        title={labels.download}
                        disabled={!connected}
                        onClick={() => download(message.workbook)}
                      >
                        <Download size={18} aria-hidden="true" />
                        <span>XLSX</span>
                      </button>
                    </>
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
          </div>
          {awayFromLatest && (
            <button
              className="site-assistant-jump"
              type="button"
              title={labels.jump}
              aria-label={labels.jump}
              onClick={() => {
                const element = log.current
                if (!element) return
                element.focus({ preventScroll: true })
                element.scrollTop = element.scrollHeight
              }}
            >
              <ArrowDown size={18} aria-hidden="true" />
              <span>{labels.jump}</span>
            </button>
          )}
        </div>
        {connected && reviewing && (
          <div className="site-assistant-column site-assistant-review">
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
        {canCompose && (
          <form
            className="site-assistant-column site-assistant-form"
            onSubmit={(event) => {
              event.preventDefault()
              const question = draft.trim()
              if (question.length > 0 && question.length <= ASSISTANT_QUESTION_LIMIT)
                void send({ action: 'ask', question })
            }}
          >
            <div className="site-assistant-compose">
              <textarea
                ref={questionInput}
                aria-label={labels.question}
                placeholder={labels.placeholder}
                rows={1}
                dir={draft.trim() ? 'auto' : language === 'ar' ? 'rtl' : 'ltr'}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key !== 'Enter' ||
                    event.shiftKey ||
                    event.ctrlKey ||
                    event.altKey ||
                    event.metaKey ||
                    event.nativeEvent.isComposing ||
                    event.nativeEvent.keyCode === 229 ||
                    !desktopInput()
                  )
                    return
                  event.preventDefault()
                  if (pending === null) event.currentTarget.form?.requestSubmit()
                }}
                maxLength={ASSISTANT_QUESTION_LIMIT}
                readOnly={pending !== null}
                autoComplete="off"
              />
              <button
                type="submit"
                className="site-assistant-send"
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

function AnswerMeta({
  language,
  text,
  at,
}: {
  language: keyof typeof copy
  text: string
  at: Date
}) {
  const labels = copy[language]
  const [feedback, setFeedback] = useState<'copied' | 'copyError' | null>(null)

  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(null), 2500)
    return () => window.clearTimeout(timer)
  }, [feedback])

  async function copyAnswer() {
    try {
      await navigator.clipboard.writeText(text)
      setFeedback('copied')
    } catch {
      setFeedback('copyError')
    }
  }

  return (
    <div className="site-assistant-meta">
      <time dateTime={at.toISOString()}>
        {at.toLocaleTimeString(language, { hour: 'numeric', minute: '2-digit' })}
      </time>
      <button
        className="site-assistant-icon"
        type="button"
        aria-label={labels.copyAnswer}
        title={labels.copyAnswer}
        onClick={() => void copyAnswer()}
      >
        {feedback === 'copied' ? (
          <Check size={16} aria-hidden="true" />
        ) : (
          <Copy size={16} aria-hidden="true" />
        )}
      </button>
      <span aria-live="polite">{feedback && labels[feedback]}</span>
    </div>
  )
}
