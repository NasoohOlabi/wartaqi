import {
  ArrowDown,
  ArrowUp,
  ChartNoAxesColumnIncreasing,
  Check,
  Copy,
  Download,
  MessageSquareText,
  PanelLeftOpen,
  PanelRightOpen,
  Sparkles,
  SquarePen,
  ThumbsDown,
  ThumbsUp,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { AssistantAnswer } from './AssistantAnswer'
import { AssistantInlineReport } from './AssistantInlineReport'
import {
  inlineReportText,
  parseAssistantInlineReport,
  type InlineReport,
} from './assistantInlineReportParser'
import { SiteAssistantHistory } from './SiteAssistantHistory'
import { SiteAssistantQuality } from './SiteAssistantQuality'
import {
  ASSISTANT_QUESTION_LIMIT,
  AssistantRequestError,
  assistantWorkbook,
  changeAssistantChat,
  listAssistantChats,
  openAssistantChat,
  rateAssistantAnswer,
  requestAssistant,
  type AssistantAction,
  type AssistantChat,
  type AssistantChatAction,
  type AssistantChatMessage,
  type AssistantRating,
} from './siteAssistantApi'
import {
  assistantHistoryCopy,
  newestChatFirst,
  type AssistantHistoryError,
} from './siteAssistantHistoryModel'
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
    savedProposal: 'Past proposal',
    savedReport: 'Past Excel report',
    confirm: 'Confirm change',
    cancel: 'Cancel change',
    report: 'Excel report ready',
    download: 'Download Excel report',
    filename: 'wartaq-report.xlsx',
    jump: 'Jump to latest',
    copyAnswer: 'Copy answer',
    copied: 'Copied',
    copyError: 'Could not copy',
    helpful: 'Helpful answer',
    unhelpful: 'Unhelpful answer',
    ratingError: 'Could not save your rating. Try again.',
    quality: 'Quality',
    qualityTitle: 'Assistant quality',
    qualityDisclosure:
      'Your ratings help us improve answers. We review ratings and quality signals for 7 days without sharing chat text.',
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
    savedProposal: 'اقتراح سابق',
    savedReport: 'تقرير إكسل سابق',
    confirm: 'تأكيد التغيير',
    cancel: 'إلغاء التغيير',
    report: 'تقرير إكسل جاهز',
    download: 'تنزيل تقرير إكسل',
    filename: 'تقرير-وارتق.xlsx',
    jump: 'انتقل إلى آخر رسالة',
    copyAnswer: 'نسخ الإجابة',
    copied: 'تم النسخ',
    copyError: 'تعذّر النسخ',
    helpful: 'إجابة مفيدة',
    unhelpful: 'إجابة غير مفيدة',
    ratingError: 'تعذّر حفظ تقييمك. حاول مجددًا.',
    quality: 'الجودة',
    qualityTitle: 'جودة المساعد',
    qualityDisclosure:
      'تقييمك يساعدنا على تحسين الإجابات. نراجع التقييمات ومؤشرات الجودة لمدة ٧ أيام دون مشاركة نص المحادثة.',
    askError: 'تعذّر على المساعد الإجابة.',
    cancelError: 'تعذّر التحقق من الإلغاء. لم يُؤكَّد التغيير.',
    confirmError: 'تعذّر التحقق من النتيجة. ربما حُفظ التغيير. راجع السجلات قبل طلبه مجددًا.',
  },
}

type AnswerContent = Pick<
  Extract<AssistantChatMessage, { kind: 'answer' }>,
  'text' | 'html' | 'feedbackId' | 'rating'
>

type AnswerMessage = Omit<AnswerContent, 'html'> & {
  kind: 'answer'
  receivedAt: Date
  inlineReport?: InlineReport | null
}

type Message =
  | { kind: 'question' | 'approval' | 'proposal' | 'past-report'; text: string }
  | AnswerMessage
  | { kind: 'report'; workbook: Blob }

export type AssistantRole = 'administrator' | 'teacher' | 'student'
export type AssistantLaunchMode = 'resume' | 'new' | 'history'

function answerMessage(
  { text, html, feedbackId, rating }: AnswerContent,
  receivedAt: Date,
): AnswerMessage {
  return {
    kind: 'answer',
    text,
    receivedAt,
    inlineReport: html === undefined ? undefined : parseAssistantInlineReport(html),
    feedbackId,
    rating,
  }
}

function fromHistory(message: AssistantChatMessage): Message {
  const { kind, text, at } = message
  if (kind === 'answer') return answerMessage(message, new Date(at))
  if (kind === 'report') return { kind: 'past-report', text }
  return { kind, text }
}

function historyProblem(error: unknown, fallback: AssistantHistoryError): AssistantHistoryError {
  if (error instanceof AssistantRequestError) {
    if (error.status === 404 || error.status === 409) return 'stale'
    if (error.status === 429) return 'limit'
  }
  return fallback
}

function phoneLayout() {
  return window.matchMedia('(max-width: 700px)').matches
}

function desktopInput() {
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches
}

function atLatest(element: HTMLElement) {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= 48
}

export function AssistantDialog({
  userId,
  connected,
  canWrite,
  role,
  onClose,
  launchMode,
}: {
  userId: string
  connected: boolean
  canWrite: boolean
  role: AssistantRole
  onClose: () => void
  launchMode: AssistantLaunchMode
}) {
  const { language } = useLanguage()
  const labels = copy[language]
  const historyLabels = assistantHistoryCopy[language]
  const historyId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const qualityTrigger = useRef<HTMLButtonElement>(null)
  const focusQualityTrigger = useRef(false)
  const historyToggle = useRef<HTMLButtonElement>(null)
  const focusHistory = useRef(launchMode === 'history')
  const focusHeading = useRef(false)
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
  const read = useRef<AbortController | null>(null)
  const edit = useRef<AbortController | null>(null)
  const approval = useRef<string | null>(null)
  const uncertainConfirmation = useRef(false)
  const resumeLatest = launchMode === 'resume'
  const restoreOnReload = useRef(resumeLatest)
  const [chats, setChats] = useState<AssistantChat[]>([])
  const [chat, setChat] = useState<AssistantChat | null>(null)
  const [readStage, setReadStage] = useState<'list' | 'open' | null>('list')
  const [transcriptReady, setTranscriptReady] = useState(true)
  const [editing, setEditing] = useState(false)
  const [historyError, setHistoryError] = useState<AssistantHistoryError | null>(null)
  const [desktopHistory, setDesktopHistory] = useState(true)
  const [mobileHistory, setMobileHistory] = useState(launchMode === 'history')
  const [reviewing, setReviewing] = useState(false)
  const [messages, setMessages] = useState<Message[]>([])
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState<AssistantAction['action'] | null>(null)
  const [issue, setIssue] = useState<AssistantAction['action'] | 'limit' | null>(null)
  const [awayFromLatest, setAwayFromLatest] = useState(false)
  const [showQuality, setShowQuality] = useState(false)
  const qualityOpen = connected && role === 'administrator' && showQuality
  const uncertain = issue === 'confirm'
  const syncRequired = historyError === 'stale' || historyError === 'changeError'
  const chatLocked = !connected || pending !== null || reviewing || uncertain || editing
  const canCompose =
    connected &&
    transcriptReady &&
    !chat?.archived &&
    !readStage &&
    !editing &&
    !syncRequired &&
    !reviewing &&
    !uncertain

  const saveSummary = useCallback((summary: AssistantChat) => {
    setChats((previous) => [...previous.filter(({ id }) => id !== summary.id), summary])
  }, [])

  const prepareTranscript = useCallback((summary: AssistantChat | null) => {
    conversation.current = summary?.id ?? null
    following.current = true
    lastMessageCount.current = 0
    setChat(summary)
    setMessages([])
    setDraft('')
    setIssue(null)
    setTranscriptReady(!summary)
  }, [])

  const loadTranscript = useCallback(
    async (summary: AssistantChat, controller: AbortController) => {
      prepareTranscript(summary)
      setReadStage('open')
      const result = await openAssistantChat(userId, summary.id, controller.signal)
      if (read.current !== controller || controller.signal.aborted || !navigator.onLine) return
      setChat(result.chat)
      saveSummary(result.chat)
      setMessages(result.messages.map(fromHistory))
      setTranscriptReady(true)
    },
    [prepareTranscript, saveSummary, userId],
  )

  const loadChats = useCallback(
    async (preferredId: string | null, restoreLatest: boolean) => {
      read.current?.abort()
      const controller = new AbortController()
      read.current = controller
      setReadStage('list')
      setHistoryError(null)
      let opening = false
      try {
        const saved = await listAssistantChats(userId, controller.signal)
        if (read.current !== controller || controller.signal.aborted || !navigator.onLine) return
        restoreOnReload.current = false
        setChats(saved)
        const selected = restoreLatest
          ? saved.filter(({ archived }) => !archived).sort(newestChatFirst)[0]
          : saved.find(({ id }) => id === preferredId)
        if (selected) {
          opening = true
          await loadTranscript(selected, controller)
        } else if (preferredId) prepareTranscript(null)
      } catch (error) {
        if (read.current !== controller || controller.signal.aborted || !navigator.onLine) return
        if (preferredId && !opening) {
          setMessages([])
          setTranscriptReady(false)
        }
        if (opening) setHistoryError(historyProblem(error, 'openError'))
        else
          setHistoryError(
            error instanceof AssistantRequestError && error.status === 429 ? 'limit' : 'listError',
          )
      } finally {
        if (read.current === controller && !controller.signal.aborted) {
          read.current = null
          setReadStage(null)
        }
      }
    },
    [loadTranscript, prepareTranscript, userId],
  )

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    if (!element.open) element.showModal()
    if (desktopInput() && questionInput.current) questionInput.current.focus()
    else heading.current?.focus()
    const abort = () => {
      active.current?.controller.abort()
      read.current?.abort()
      edit.current?.abort()
    }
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
    window.addEventListener('pagehide', abort)
    return () => {
      abort()
      viewport?.removeEventListener('resize', viewportChanged)
      viewport?.removeEventListener('scroll', viewportChanged)
      window.removeEventListener('pagehide', abort)
    }
  }, [])

  useLayoutEffect(() => {
    if (connected) return
    const wasConfirming = active.current?.action === 'confirm'
    if (wasConfirming) uncertainConfirmation.current = true
    restoreOnReload.current = resumeLatest
    active.current?.controller.abort()
    active.current = null
    read.current?.abort()
    read.current = null
    edit.current?.abort()
    edit.current = null
    conversation.current = null
    approval.current = null
    following.current = true
    returnToComposer.current = false
    // Drop private state before paint when the confirmed connection is lost.
    // oxlint-disable-next-line react/set-state-in-effect
    setReviewing(false)
    setChats([])
    setChat(null)
    setMessages([])
    setDraft('')
    setPending(null)
    setReadStage(null)
    setTranscriptReady(true)
    setEditing(false)
    setHistoryError(null)
    setMobileHistory(false)
    setShowQuality(false)
    setIssue((previous) => (wasConfirming || previous === 'confirm' ? 'confirm' : null))
  }, [connected, resumeLatest])

  useLayoutEffect(() => {
    if (!qualityOpen && focusQualityTrigger.current) {
      qualityTrigger.current?.focus({ preventScroll: true })
      focusQualityTrigger.current = false
    }
  }, [qualityOpen])

  useEffect(() => {
    // Populate history from the account whenever the connection is established.
    // oxlint-disable-next-line react/set-state-in-effect
    if (connected && !uncertain) void loadChats(null, resumeLatest)
  }, [connected, loadChats, resumeLatest, uncertain])

  useLayoutEffect(() => {
    if (focusHistory.current) {
      document.getElementById(historyId)?.querySelector('h3')?.focus({ preventScroll: true })
      focusHistory.current = false
    }
    if (focusHeading.current) {
      heading.current?.focus({ preventScroll: true })
      focusHeading.current = false
    }
  }, [desktopHistory, historyId, mobileHistory, readStage])

  useLayoutEffect(() => {
    if (
      canCompose &&
      desktopInput() &&
      document.activeElement === heading.current &&
      !phoneLayout()
    ) {
      questionInput.current?.focus({ preventScroll: true })
    }
  }, [canCompose])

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
    if (
      !connected ||
      !navigator.onLine ||
      active.current ||
      edit.current ||
      read.current ||
      !transcriptReady ||
      chat?.archived ||
      syncRequired ||
      uncertainConfirmation.current
    )
      return
    if (action.action === 'ask') {
      if (approval.current) return
      restoreOnReload.current = false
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
      const id = conversation.current
      const result = await requestAssistant(
        userId,
        id,
        chat?.revision ?? 0,
        language,
        action,
        request.controller.signal,
      )
      if (active.current !== request || request.controller.signal.aborted) return
      if (!navigator.onLine) throw new Error('Assistant connection lost')
      if (result.chat && result.chat.id !== id) throw new Error('Unexpected assistant conversation')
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
            ? answerMessage(result, new Date())
            : { kind: 'approval', text: result.text }
      if (result.chat) {
        setChat(result.chat)
        saveSummary(result.chat)
      }
      if (action.action !== 'ask' && desktopInput() && document.activeElement === heading.current)
        returnToComposer.current = true
      setMessages((previous) => [...previous, message])
    } catch (error) {
      if (active.current !== request || request.controller.signal.aborted) return
      const problem = historyProblem(error, 'changeError')
      if (problem === 'stale' && action.action !== 'confirm') {
        if (action.action === 'ask') setMessages((previous) => previous.slice(0, -1))
        setHistoryError(problem)
      } else if (problem === 'limit' && action.action === 'ask') setIssue(problem)
      else {
        if (action.action === 'confirm') uncertainConfirmation.current = true
        setIssue(action.action)
      }
    } finally {
      if (active.current === request && !request.controller.signal.aborted) {
        active.current = null
        setPending(null)
      }
    }
  }

  function canNavigateChats() {
    return (
      connected &&
      navigator.onLine &&
      !active.current &&
      !approval.current &&
      !edit.current &&
      !uncertainConfirmation.current
    )
  }

  function showHistory() {
    focusHistory.current = true
    if (phoneLayout()) setMobileHistory(true)
    else setDesktopHistory(true)
  }

  function hideHistory() {
    setDesktopHistory(false)
    requestAnimationFrame(() => historyToggle.current?.focus({ preventScroll: true }))
  }

  function backToChat() {
    focusHeading.current = true
    setMobileHistory(false)
  }

  function newChat() {
    if (!canNavigateChats() || readStage === 'list' || syncRequired) return
    read.current?.abort()
    read.current = null
    restoreOnReload.current = false
    setReadStage(null)
    prepareTranscript(null)
    if (historyError === 'openError') setHistoryError(null)
    if (phoneLayout()) {
      if (mobileHistory) backToChat()
      else heading.current?.focus({ preventScroll: true })
    } else if (questionInput.current) questionInput.current.focus({ preventScroll: true })
    else {
      heading.current?.focus({ preventScroll: true })
      returnToComposer.current = true
    }
  }

  async function selectChat(summary: AssistantChat) {
    if (!canNavigateChats() || readStage === 'list' || syncRequired) return
    if (phoneLayout()) backToChat()
    if (summary.id === chat?.id && transcriptReady && !read.current) return
    read.current?.abort()
    const controller = new AbortController()
    read.current = controller
    setHistoryError(null)
    try {
      await loadTranscript(summary, controller)
    } catch (error) {
      if (read.current === controller && !controller.signal.aborted && navigator.onLine)
        setHistoryError(historyProblem(error, 'openError'))
    } finally {
      if (read.current === controller && !controller.signal.aborted) {
        read.current = null
        setReadStage(null)
      }
    }
  }

  async function manageChat(summary: AssistantChat, action: AssistantChatAction) {
    if (!canNavigateChats() || read.current || syncRequired) return
    const controller = new AbortController()
    edit.current = controller
    setEditing(true)
    setHistoryError(null)
    try {
      const result = await changeAssistantChat(userId, summary, action, controller.signal)
      if (edit.current !== controller || controller.signal.aborted || !navigator.onLine) return
      if (result) {
        saveSummary(result)
        if (chat?.id === result.id) {
          setChat(result)
          if (result.archived) {
            setDraft('')
            setMessages((previous) =>
              previous.map((message): Message => {
                if (message.kind === 'report') return { kind: 'past-report', text: '' }
                if (message.kind === 'approval') return { kind: 'proposal', text: message.text }
                return message
              }),
            )
          }
        }
      } else {
        setChats((previous) => previous.filter(({ id }) => id !== summary.id))
        if (chat?.id === summary.id) prepareTranscript(null)
      }
    } catch (error) {
      if (edit.current === controller && !controller.signal.aborted && navigator.onLine)
        setHistoryError(historyProblem(error, 'changeError'))
    } finally {
      if (edit.current === controller && !controller.signal.aborted) {
        edit.current = null
        setEditing(false)
      }
    }
  }

  function reloadChats() {
    if (!canNavigateChats() || read.current) return
    const preferredId = chat?.id ?? (historyError === 'stale' ? conversation.current : null)
    void loadChats(preferredId, restoreOnReload.current)
  }

  function decide(action: 'confirm' | 'cancel') {
    const approvalId = approval.current
    if (approvalId) void send({ action, approvalId })
  }

  function close() {
    if (active.current?.action === 'confirm') return
    active.current?.controller.abort()
    read.current?.abort()
    edit.current?.abort()
    dialog.current?.close()
  }

  function closeQuality() {
    focusQualityTrigger.current = true
    setShowQuality(false)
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
      aria-label={labels.title}
      onClose={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        if (qualityOpen) closeQuality()
        else if (phoneLayout() && mobileHistory) backToChat()
        else close()
      }}
    >
      <div
        className="site-assistant-board"
        inert={qualityOpen}
        data-desktop-history={connected && desktopHistory}
        data-mobile-history={connected && mobileHistory}
      >
        {connected && (
          <SiteAssistantHistory
            id={historyId}
            language={language}
            chats={chats}
            selectedId={chat?.id ?? null}
            loading={readStage === 'list'}
            updating={editing}
            error={historyError}
            locked={chatLocked || readStage === 'list' || syncRequired}
            changesLocked={chatLocked || readStage !== null || syncRequired}
            refreshLocked={chatLocked || readStage !== null}
            onHide={hideHistory}
            onBack={backToChat}
            onNew={newChat}
            onOpen={(summary) => void selectChat(summary)}
            onChange={(summary, action) => void manageChat(summary, action)}
            onRefresh={reloadChats}
          />
        )}
        <div className="site-assistant-shell">
          <header className="site-assistant-header">
            {connected && (
              <button
                ref={historyToggle}
                type="button"
                className="site-assistant-icon site-assistant-history-toggle"
                aria-label={historyLabels.history}
                title={historyLabels.history}
                aria-controls={historyId}
                onClick={showHistory}
              >
                <MessageSquareText
                  className="site-assistant-phone-icon"
                  size={19}
                  aria-hidden="true"
                />
                {language === 'ar' ? (
                  <PanelRightOpen
                    className="site-assistant-desktop-icon"
                    size={19}
                    aria-hidden="true"
                  />
                ) : (
                  <PanelLeftOpen
                    className="site-assistant-desktop-icon"
                    size={19}
                    aria-hidden="true"
                  />
                )}
              </button>
            )}
            <span className="site-assistant-brand" aria-hidden="true">
              <Sparkles size={17} />
            </span>
            <div className="site-assistant-header-title">
              {chat && <span>{labels.title}</span>}
              <h2 ref={heading} tabIndex={-1}>
                {chat ? <bdi>{chat.title || historyLabels.untitled}</bdi> : labels.title}
              </h2>
            </div>
            <button
              type="button"
              className="site-assistant-icon site-assistant-header-new"
              title={labels.newChat}
              aria-label={labels.newChat}
              disabled={chatLocked || readStage === 'list' || syncRequired}
              onClick={newChat}
            >
              <SquarePen size={19} aria-hidden="true" />
            </button>
            {connected && role === 'administrator' && (
              <button
                ref={qualityTrigger}
                type="button"
                className="site-assistant-quality-launch"
                aria-label={labels.qualityTitle}
                title={labels.qualityTitle}
                onClick={() => setShowQuality(true)}
              >
                <ChartNoAxesColumnIncreasing size={17} aria-hidden="true" />
                {labels.quality}
              </button>
            )}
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
          <p className="site-assistant-quality-disclosure">{labels.qualityDisclosure}</p>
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
                {canCompose && !chat && messages.length === 0 && (
                  <div className="site-assistant-welcome">
                    <span className="site-assistant-motif" aria-hidden="true">
                      <Sparkles size={21} strokeWidth={1.5} />
                    </span>
                    <h3>{labels.welcome}</h3>
                    <div
                      role="group"
                      aria-label={labels.prompts}
                      className="site-assistant-prompts"
                    >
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
                    key={`${chat?.id ?? 'draft'}:${index}`}
                    className="site-assistant-message"
                    data-kind={message.kind}
                    ref={index === messages.length - 1 ? latestMessage : undefined}
                    tabIndex={reviewing && index === messages.length - 1 ? -1 : undefined}
                  >
                    {message.kind === 'answer' && (
                      <>
                        <span className="sr-only">{labels.shortTitle}</span>
                        {message.inlineReport === undefined ? (
                          <AssistantAnswer text={message.text} />
                        ) : (
                          <p className="site-assistant-plain" dir="auto">
                            {message.text}
                          </p>
                        )}
                        {message.inlineReport && (
                          <AssistantInlineReport
                            report={message.inlineReport}
                            language={language}
                          />
                        )}
                        <AnswerMeta language={language} message={message} userId={userId} />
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
                    {(message.kind === 'proposal' || message.kind === 'past-report') && (
                      <>
                        <strong>
                          {message.kind === 'proposal' ? labels.savedProposal : labels.savedReport}
                        </strong>
                        {message.text && (
                          <p className="site-assistant-plain" dir="auto">
                            {message.text}
                          </p>
                        )}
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
                {readStage && connected && (
                  <p className="site-assistant-status" role="status">
                    {readStage === 'open' ? historyLabels.opening : historyLabels.loading}
                  </p>
                )}
                {historyError && connected && (
                  <div className="site-assistant-inline-history-error">
                    <p className="site-assistant-error" role="alert">
                      {historyLabels[historyError]}
                    </p>
                    <button
                      type="button"
                      className="secondary"
                      disabled={chatLocked || readStage !== null}
                      onClick={reloadChats}
                    >
                      {historyLabels.reload}
                    </button>
                  </div>
                )}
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
                        : issue === 'limit'
                          ? historyLabels.limit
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
          {connected && chat?.archived && transcriptReady && !readStage && (
            <div className="site-assistant-column site-assistant-archived">
              <p>{historyLabels.archived}</p>
              <button
                type="button"
                className="secondary"
                disabled={chatLocked || syncRequired}
                onClick={() => void manageChat(chat, { action: 'archive', archived: false })}
              >
                {historyLabels.restoreToContinue}
              </button>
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
              <p className="site-assistant-compose-privacy">{historyLabels.privacy}</p>
            </form>
          )}
        </div>
      </div>
      {qualityOpen && (
        <SiteAssistantQuality userId={userId} language={language} onBack={closeQuality} />
      )}
    </dialog>
  )
}

function AnswerMeta({
  language,
  message,
  userId,
}: {
  language: keyof typeof copy
  message: AnswerMessage
  userId: string
}) {
  const labels = copy[language]
  const { text, inlineReport, receivedAt: at, feedbackId, rating } = message
  const [feedback, setFeedback] = useState<'copied' | 'copyError' | null>(null)

  useEffect(() => {
    if (!feedback) return
    const timer = window.setTimeout(() => setFeedback(null), 2500)
    return () => window.clearTimeout(timer)
  }, [feedback])

  async function copyAnswer() {
    try {
      const report = inlineReport && inlineReportText(inlineReport, language)
      await navigator.clipboard.writeText(report ? `${text}\n\n${report}` : text)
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
      {feedbackId && (
        <AnswerRating
          key={feedbackId}
          feedbackId={feedbackId}
          userId={userId}
          initialRating={rating ?? null}
          labels={labels}
        />
      )}
      <span aria-live="polite">{feedback && labels[feedback]}</span>
    </div>
  )
}

function AnswerRating({
  feedbackId,
  initialRating,
  labels,
  userId,
}: {
  feedbackId: string
  initialRating: AssistantRating
  labels: (typeof copy)[keyof typeof copy]
  userId: string
}) {
  const request = useRef<AbortController | null>(null)
  const [rating, setRating] = useState(initialRating)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)

  useEffect(() => () => request.current?.abort(), [])

  async function rate(choice: NonNullable<AssistantRating>) {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    const next = rating === choice ? null : choice
    setRating(next)
    setSaving(true)
    setError(false)
    try {
      await rateAssistantAnswer(userId, feedbackId, next, controller.signal)
    } catch {
      if (controller.signal.aborted) return
      setRating(rating)
      setError(true)
    } finally {
      request.current = null
      if (!controller.signal.aborted) setSaving(false)
    }
  }

  return (
    <>
      <button
        className="site-assistant-icon site-assistant-rating"
        type="button"
        aria-label={labels.helpful}
        title={labels.helpful}
        aria-pressed={rating === 'up'}
        aria-disabled={saving}
        onClick={() => void rate('up')}
      >
        <ThumbsUp size={16} aria-hidden="true" />
      </button>
      <button
        className="site-assistant-icon site-assistant-rating"
        type="button"
        aria-label={labels.unhelpful}
        title={labels.unhelpful}
        aria-pressed={rating === 'down'}
        aria-disabled={saving}
        onClick={() => void rate('down')}
      >
        <ThumbsDown size={16} aria-hidden="true" />
      </button>
      {error && (
        <span className="site-assistant-rating-error" role="alert">
          {labels.ratingError}
        </span>
      )}
    </>
  )
}
