import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type Dispatch } from 'react'
import { NeonRequestError } from '../neon'
import { useLanguage, type Language } from '../useLanguage'
import { accessDenied, readHistory, sendMessage } from './api'
import { maximumMessageLength, type ChatMessage, type MessageRoom } from './contracts'

export type Draft = { text: string; receipt?: string }

type History = {
  messages: ChatMessage[]
  hasOlder: boolean
}

function mergeMessages(saved: ChatMessage[], incoming: ChatMessage[]) {
  return [
    ...new Map([...saved, ...incoming].map((message) => [message.id, message])).values(),
  ].sort((first, second) => first.sequence - second.sequence)
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const timer = window.setTimeout(resume, ms)
    signal.addEventListener('abort', resume, { once: true })
    function resume() {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', resume)
      resolve()
    }
  })
}

const MessageList = memo(function MessageList({
  messages,
  language,
}: {
  messages: ChatMessage[]
  language: Language
}) {
  const formatter = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <ol className="chat-messages">
      {messages.map((message) => (
        <li className="chat-bubble" data-mine={message.mine} key={message.id}>
          <div className="chat-message-byline">
            <strong dir="auto">{message.senderName}</strong>
            <time dateTime={message.createdAt}>
              {formatter.format(Date.parse(message.createdAt))}
            </time>
          </div>
          <p dir="auto">{message.body}</p>
        </li>
      ))}
    </ol>
  )
})

export function ChatRoom({
  userId,
  room,
  draft,
  setDraft,
  onDenied,
}: {
  userId: string
  room: MessageRoom
  draft: Draft | null
  setDraft: Dispatch<React.SetStateAction<Draft | null>>
  onDenied: (operation: 'read' | 'send') => void
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const { courseId, groupId } = room
  const [history, setHistory] = useState<History>()
  const [connectionLost, setConnectionLost] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [olderFailed, setOlderFailed] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<'failed' | 'rate-limited' | null>(null)
  const [attempt, setAttempt] = useState(0)
  const lifetime = useRef<AbortController | null>(null)
  const log = useRef<HTMLDivElement>(null)
  const followTail = useRef(true)
  const prepend = useRef<{ height: number; top: number } | null>(null)
  const composerId = useId()
  const messageLabel = ar ? 'الرسالة' : 'Message'
  const logLabel = ar ? 'سجل الرسائل' : 'Message history'
  const text = draft?.text ?? ''
  const body = text.trim()
  const validation =
    body.length > maximumMessageLength ? 'length' : body.includes('\0') ? 'characters' : null

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    const { signal } = controller
    const session = { userId, signal }
    const key = { courseId, groupId }
    let cursor: number | undefined
    let wait = true
    let backoff = 1000

    async function listen() {
      while (!signal.aborted) {
        const startedAt = performance.now()
        try {
          const initial = cursor === undefined
          const page = await readHistory(
            session,
            key,
            cursor === undefined ? undefined : { after: cursor, wait },
          )
          const last = page.messages.at(-1)?.sequence
          cursor = last ?? cursor ?? 0
          wait = initial || !page.hasMore
          backoff = 1000
          setConnectionLost(false)
          if (initial) setHistory({ messages: page.messages, hasOlder: page.hasMore })
          else if (page.messages.length) {
            setHistory(
              (previous) =>
                previous && {
                  ...previous,
                  messages: mergeMessages(previous.messages, page.messages),
                },
            )
          }
          if (page.messages.length) {
            setDraft((current) =>
              current?.receipt && page.messages.some((item) => item.id === current.receipt)
                ? null
                : current,
            )
          }
          if (!page.messages.length && wait) {
            // A proxy or synthetic server may return an empty poll immediately.
            const remaining = 500 - (performance.now() - startedAt)
            if (remaining > 0) await pause(remaining, signal)
          }
        } catch (cause) {
          if (signal.aborted) return
          if (accessDenied(cause)) {
            controller.abort()
            onDenied('read')
            return
          }
          setConnectionLost(true)
          await pause(backoff, signal)
          backoff = Math.min(backoff * 2, 15_000)
        }
      }
    }

    void listen()
    return () => {
      controller.abort()
      lifetime.current = null
    }
  }, [attempt, courseId, groupId, onDenied, setDraft, userId])

  useLayoutEffect(() => {
    if (!log.current) return
    if (prepend.current) {
      log.current.scrollTop =
        prepend.current.top + log.current.scrollHeight - prepend.current.height
      prepend.current = null
    } else if (followTail.current) {
      log.current.scrollTop = log.current.scrollHeight
    }
  }, [history])

  useEffect(() => {
    function keepTailVisible() {
      if (followTail.current && log.current) log.current.scrollTop = log.current.scrollHeight
    }
    window.addEventListener('resize', keepTailVisible)
    return () => window.removeEventListener('resize', keepTailVisible)
  }, [])

  async function loadOlder() {
    const before = history?.messages[0]?.sequence
    const controller = lifetime.current
    if (!before || !controller || loadingOlder) return
    setLoadingOlder(true)
    setOlderFailed(false)
    try {
      const { messages, hasMore } = await readHistory(
        { userId, signal: controller.signal },
        { courseId, groupId },
        { before },
      )
      if (log.current)
        prepend.current = { height: log.current.scrollHeight, top: log.current.scrollTop }
      setHistory(
        (previous) =>
          previous && { messages: mergeMessages(previous.messages, messages), hasOlder: hasMore },
      )
    } catch (cause) {
      if (controller.signal.aborted) return
      if (accessDenied(cause)) {
        controller.abort()
        onDenied('read')
        return
      }
      setOlderFailed(true)
    } finally {
      if (!controller.signal.aborted) setLoadingOlder(false)
    }
  }

  async function submit() {
    const controller = lifetime.current
    if (
      !controller ||
      !room.canPost ||
      sending ||
      !history ||
      !body ||
      validation ||
      connectionLost
    )
      return
    const id = draft?.receipt ?? crypto.randomUUID()
    setDraft({ text, receipt: id })
    setSending(true)
    setSendError(null)
    try {
      const message = await sendMessage(
        { userId, signal: controller.signal },
        { courseId, groupId },
        { id, body },
      )
      followTail.current = true
      setHistory(
        (previous) =>
          previous && { ...previous, messages: mergeMessages(previous.messages, [message]) },
      )
      setDraft((current) => (current?.receipt === id ? null : current))
    } catch (cause) {
      if (controller.signal.aborted) return
      if (accessDenied(cause)) {
        controller.abort()
        onDenied('send')
        return
      }
      setSendError(
        cause instanceof NeonRequestError && cause.status === 429 ? 'rate-limited' : 'failed',
      )
    } finally {
      if (!controller.signal.aborted) setSending(false)
    }
  }

  return (
    <section className="panel chat-room">
      {connectionLost && (
        <div className="chat-status">
          <p role="status">
            {ar
              ? 'تعذّر تحديث الرسائل. جارٍ إعادة الاتصال…'
              : 'Could not refresh messages. Reconnecting…'}
          </p>
          {!history && (
            <button
              className="secondary"
              type="button"
              onClick={() => setAttempt((value) => value + 1)}
            >
              {t('Try again')}
            </button>
          )}
        </div>
      )}
      {!history && !connectionLost && (
        <p role="status">{ar ? 'جارٍ تحميل الرسائل…' : 'Loading messages…'}</p>
      )}
      {history && (
        <>
          {history.hasOlder && (
            <button
              type="button"
              className="secondary chat-older"
              disabled={loadingOlder}
              onClick={() => void loadOlder()}
            >
              {ar ? 'تحميل الرسائل السابقة' : 'Load earlier messages'}
            </button>
          )}
          {olderFailed && (
            <p role="alert">
              {ar ? 'تعذّر تحميل الرسائل السابقة.' : 'Could not load earlier messages.'}
            </p>
          )}
          <div
            ref={log}
            role="log"
            aria-label={logLabel}
            tabIndex={history.messages.length ? 0 : undefined}
            className="chat-log"
            onScroll={(event) => {
              const list = event.currentTarget
              followTail.current = list.scrollHeight - list.clientHeight - list.scrollTop < 50
            }}
          >
            {history.messages.length ? (
              <MessageList messages={history.messages} language={language} />
            ) : (
              <p className="muted">{ar ? 'لا توجد رسائل بعد.' : 'No messages yet.'}</p>
            )}
          </div>
        </>
      )}
      {room.canPost && history && (
        <form
          className="chat-composer"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <label htmlFor={composerId} className="sr-only">
            {messageLabel}
          </label>
          <textarea
            id={composerId}
            rows={2}
            dir="auto"
            placeholder={ar ? 'اكتب رسالة' : 'Write a message'}
            maxLength={maximumMessageLength * 2}
            value={text}
            readOnly={sending}
            aria-invalid={Boolean(validation) || undefined}
            aria-describedby={validation ? `${composerId}-validation` : undefined}
            onChange={(event) => {
              setDraft({ text: event.target.value })
              setSendError(null)
            }}
          />
          <button
            type="submit"
            className="primary"
            disabled={sending || !body || Boolean(validation) || connectionLost}
          >
            {sending ? (ar ? 'جارٍ الإرسال…' : 'Sending…') : ar ? 'إرسال' : 'Send'}
          </button>
          {validation && (
            <p id={`${composerId}-validation`}>
              {validation === 'length'
                ? ar
                  ? 'الحد الأقصى ٢٠٠٠ حرف.'
                  : 'Use 2,000 characters or fewer.'
                : ar
                  ? 'احذف الرموز غير المدعومة.'
                  : 'Remove unsupported characters.'}
            </p>
          )}
          {sendError && draft?.receipt && (
            <p role="alert">
              {sendError === 'rate-limited'
                ? ar
                  ? 'أرسلت رسائل كثيرة. انتظر قليلاً ثم حاول مجدداً.'
                  : 'Too many messages. Wait a moment and try again.'
                : ar
                  ? 'تعذّر تأكيد الإرسال. اضغط إرسال للمحاولة مجدداً.'
                  : 'Could not confirm delivery. Press Send to try again.'}
            </p>
          )}
        </form>
      )}
    </section>
  )
}
