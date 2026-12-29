import { createPollTracker, trackedPolls } from '@nasooholabi/sanad-core/messaging'
import { ArrowDown, MessageCircle } from 'lucide-react'
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
} from 'react'
import { NeonRequestError } from '../neon'
import { useLanguage, type Language } from '../useLanguage'
import {
  accessDenied,
  readHistory,
  readPollVoters,
  sendAttachment,
  sendDirectMessage,
  sendMessage,
  voteInPoll,
} from './api'
import { ChatAttachment } from './ChatAttachment'
import { ChatComposer } from './ChatComposer'
import { ChatPoll } from './ChatPoll'
import type { ChatMessage, Conversation, ConversationKey, MessagePoll } from './contracts'
import { confirmsDraft, draftValidation, type Draft } from './draft'

type History = {
  messages: readonly ChatMessage[]
  hasOlder: boolean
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

const ChatBubble = memo(function ChatBubble({
  message,
  timestamp,
  language,
  connected,
  vote,
  viewVoters,
}: {
  message: ChatMessage
  timestamp: string
  language: Language
  connected: boolean
  vote: (id: string, poll: MessagePoll, choices: number[]) => Promise<void>
  viewVoters: (id: string) => ReturnType<typeof readPollVoters>
}) {
  const { poll } = message
  return (
    <li
      className="chat-bubble"
      data-mine={message.mine}
      data-poll-id={message.poll ? message.id : undefined}
    >
      <strong className="chat-sender">
        <bdi>{message.senderName}</bdi>
      </strong>
      {poll ? (
        <ChatPoll
          poll={poll}
          language={language}
          connected={connected}
          vote={(choices) => vote(message.id, poll, choices)}
          viewVoters={() => viewVoters(message.id)}
        />
      ) : (
        <>
          {message.attachment && (
            <ChatAttachment
              kind={message.attachment.kind}
              filename={message.attachment.filename}
              source={`/api/messages/media/${message.id}`}
              language={language}
            />
          )}
          {message.body && (
            <p className="chat-body" dir="auto">
              {message.body}
            </p>
          )}
        </>
      )}
      <time dateTime={message.createdAt}>{timestamp}</time>
    </li>
  )
})

const MessageList = memo(function MessageList({
  messages,
  language,
  connected,
  vote,
  viewVoters,
}: {
  messages: readonly ChatMessage[]
  language: Language
  connected: boolean
  vote: (id: string, poll: MessagePoll, choices: number[]) => Promise<void>
  viewVoters: (id: string) => ReturnType<typeof readPollVoters>
}) {
  const formatter = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <ol className="chat-messages">
      {messages.map((message) => (
        <ChatBubble
          key={message.id}
          message={message}
          timestamp={formatter.format(Date.parse(message.createdAt))}
          language={language}
          connected={connected}
          vote={vote}
          viewVoters={viewVoters}
        />
      ))}
    </ol>
  )
})

function historyPollIds(log: HTMLDivElement | null) {
  if (!log) return []
  const items = [...log.querySelectorAll<HTMLElement>('[data-poll-id]')].flatMap((element) => {
    const id = element.dataset.pollId
    if (!id) return []
    const { top, bottom } = element.getBoundingClientRect()
    return [{ id, top, bottom }]
  })
  return trackedPolls(items, log.getBoundingClientRect())
}

export function ChatRoom({
  userId,
  room,
  draft,
  setDraft,
  onDenied,
  onMessageSent,
}: {
  userId: string
  room: Conversation
  draft: Draft | null
  setDraft: Dispatch<React.SetStateAction<Draft | null>>
  onDenied: (operation: 'read' | 'send') => void
  onMessageSent?: () => void
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const peerId = 'peerId' in room ? room.peerId : ''
  const courseId = 'courseId' in room ? room.courseId : ''
  const groupId = 'groupId' in room ? room.groupId : ''
  const key = useMemo(
    (): ConversationKey => (peerId ? { peerId } : { courseId, groupId }),
    [peerId, courseId, groupId],
  )
  const [history, setHistory] = useState<History>()
  const [connectionLost, setConnectionLost] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [olderFailed, setOlderFailed] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<'failed' | 'rate-limited' | 'format' | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [atTail, setAtTail] = useState(true)
  const lifetime = useRef<AbortController | null>(null)
  const log = useRef<HTMLDivElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const followTail = useRef(true)
  const prepend = useRef<{ height: number; top: number } | null>(null)
  const olderRequest = useRef<AbortController | null>(null)
  const sendRequest = useRef<AbortController | null>(null)
  const [polls] = useState(createPollTracker)

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    const { signal } = controller
    const session = { userId, signal }
    let cursor: number | undefined
    let wait = true
    let backoff = 1000

    async function listen() {
      while (!signal.aborted) {
        const startedAt = performance.now()
        const requestedAtRevision = polls.revision()
        try {
          const initial = cursor === undefined
          const page = await readHistory(
            session,
            key,
            cursor === undefined
              ? undefined
              : { after: cursor, wait, polls: 'peerId' in key ? [] : historyPollIds(log.current) },
          )
          const last = page.messages.at(-1)?.sequence
          cursor = last ?? cursor ?? 0
          wait = initial || !page.hasMore
          backoff = 1000
          setConnectionLost(false)
          if (initial) setHistory({ messages: page.messages, hasOlder: page.hasMore })
          else if (page.messages.length || page.pollUpdates.length) {
            setHistory((previous) => {
              if (!previous) return previous
              const messages = polls.merge(
                previous.messages,
                page.messages,
                page.pollUpdates,
                requestedAtRevision,
              )
              return messages === previous.messages ? previous : { ...previous, messages }
            })
          }
          if (page.messages.length) {
            setDraft((current) =>
              current?.receipt && page.messages.some((item) => confirmsDraft(item, current))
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
  }, [attempt, key, onDenied, polls, setDraft, userId])

  useLayoutEffect(() => {
    const element = log.current
    if (!element) return
    if (prepend.current) {
      element.scrollTop = prepend.current.top + element.scrollHeight - prepend.current.height
      prepend.current = null
    } else if (followTail.current) {
      element.scrollTop = element.scrollHeight
    }
  }, [history])

  useEffect(() => {
    const element = log.current
    const contents = transcript.current
    if (!element || !contents) return
    const observer = new ResizeObserver(() => {
      if (followTail.current) element.scrollTop = element.scrollHeight
    })
    observer.observe(element)
    observer.observe(contents)
    return () => observer.disconnect()
  }, [])

  async function loadOlder() {
    const before = history?.messages[0]?.sequence
    const controller = lifetime.current
    if (!before || !controller || controller.signal.aborted || olderRequest.current === controller)
      return
    olderRequest.current = controller
    setLoadingOlder(true)
    setOlderFailed(false)
    const revision = polls.revision()
    try {
      const { messages, hasMore, pollUpdates } = await readHistory(
        { userId, signal: controller.signal },
        key,
        {
          before,
        },
      )
      if (log.current)
        prepend.current = { height: log.current.scrollHeight, top: log.current.scrollTop }
      setHistory(
        (previous) =>
          previous && {
            messages: polls.merge(previous.messages, messages, pollUpdates, revision),
            hasOlder: hasMore,
          },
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
      if (olderRequest.current === controller) olderRequest.current = null
      if (!controller.signal.aborted) setLoadingOlder(false)
    }
  }

  async function submit() {
    const controller = lifetime.current
    if (
      !controller ||
      controller.signal.aborted ||
      !room.canPost ||
      sendRequest.current === controller ||
      !history ||
      !draft ||
      draftValidation(draft) ||
      connectionLost ||
      !navigator.onLine
    )
      return
    const body = draft.text.trim()
    if (!body && !draft.details) return
    const id = draft.receipt ?? crypto.randomUUID()
    const pending = { ...draft, receipt: id }
    sendRequest.current = controller
    setDraft(pending)
    setSending(true)
    setSendError(null)
    const revision = polls.revision()
    try {
      const session = { userId, signal: controller.signal }
      const details = draft.details
      const message =
        'peerId' in key
          ? await sendDirectMessage(session, key.peerId, { id, body })
          : details?.kind === 'attachment'
            ? await sendAttachment(session, key, {
                id,
                body,
                kind: details.media,
                file: details.file,
              })
            : await sendMessage(session, key, {
                id,
                body,
                poll: details && {
                  options: details.options.map(({ label }) => label.trim()),
                  multiple: details.multiple,
                },
              })
      if (!confirmsDraft(message, pending)) throw new TypeError('Unexpected message receipt')
      followTail.current = true
      setAtTail(true)
      setHistory(
        (previous) =>
          previous && {
            ...previous,
            messages: polls.merge(previous.messages, [message], [], revision),
          },
      )
      setDraft((current) => (current?.receipt === id ? null : current))
      if ('peerId' in key) onMessageSent?.()
    } catch (cause) {
      if (controller.signal.aborted) return
      if (accessDenied(cause)) {
        controller.abort()
        onDenied('send')
        return
      }
      const status = cause instanceof NeonRequestError ? cause.status : 0
      setSendError(
        status === 429
          ? 'rate-limited'
          : [400, 413, 415, 422].includes(status)
            ? 'format'
            : 'failed',
      )
    } finally {
      if (sendRequest.current === controller) sendRequest.current = null
      if (!controller.signal.aborted) setSending(false)
    }
  }

  const vote = useCallback(
    async (id: string, current: MessagePoll, choices: number[]) => {
      const controller = lifetime.current
      if (!controller || controller.signal.aborted || !navigator.onLine || 'peerId' in key)
        throw new Error('Course chat is unavailable')
      try {
        const poll = await voteInPoll(
          { userId, signal: controller.signal },
          key,
          id,
          current,
          choices,
        )
        polls.voted(id)
        const revision = polls.revision()
        setHistory(
          (previous) =>
            previous && {
              ...previous,
              messages: polls.merge(previous.messages, [], [{ id, poll }], revision),
            },
        )
      } catch (cause) {
        if (!controller.signal.aborted && accessDenied(cause)) {
          controller.abort()
          onDenied('send')
        }
        throw cause
      }
    },
    [key, onDenied, polls, userId],
  )

  const viewVoters = useCallback(
    async (id: string) => {
      const controller = lifetime.current
      if (!controller || controller.signal.aborted || 'peerId' in key)
        throw new Error('Course chat is unavailable')
      try {
        return await readPollVoters({ userId, signal: controller.signal }, key, id)
      } catch (cause) {
        if (!controller.signal.aborted && accessDenied(cause)) {
          controller.abort()
          onDenied('read')
        }
        throw cause
      }
    },
    [key, onDenied, userId],
  )

  return (
    <section className="chat-room">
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
      <div className="chat-transcript">
        <div
          ref={log}
          role="log"
          aria-label={ar ? 'سجل الرسائل' : 'Message history'}
          tabIndex={history?.messages.length ? 0 : undefined}
          className="chat-log"
          onScroll={(event) => {
            const list = event.currentTarget
            const tail = list.scrollHeight - list.clientHeight - list.scrollTop < 50
            followTail.current = tail
            setAtTail(tail)
          }}
        >
          <div className="chat-log-contents" ref={transcript}>
            {!history && !connectionLost && (
              <p className="chat-empty" role="status">
                {ar ? 'جارٍ تحميل الرسائل…' : 'Loading messages…'}
              </p>
            )}
            {history?.hasOlder && (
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
            {history &&
              (history.messages.length ? (
                <MessageList
                  messages={history.messages}
                  language={language}
                  connected={!connectionLost}
                  vote={vote}
                  viewVoters={viewVoters}
                />
              ) : (
                <div className="chat-empty">
                  <MessageCircle size={30} aria-hidden="true" />
                  <p>{ar ? 'لا توجد رسائل بعد.' : 'No messages yet.'}</p>
                </div>
              ))}
          </div>
        </div>
        {history?.messages.length && !atTail ? (
          <button
            type="button"
            className="chat-latest chat-icon"
            aria-label={ar ? 'أحدث الرسائل' : 'Latest messages'}
            title={ar ? 'أحدث الرسائل' : 'Latest messages'}
            onClick={() => {
              followTail.current = true
              setAtTail(true)
              if (log.current) log.current.scrollTop = log.current.scrollHeight
            }}
          >
            <ArrowDown size={20} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      {history &&
        (room.canPost ? (
          <ChatComposer
            allowExtras={!peerId}
            draft={draft}
            setDraft={setDraft}
            send={() => void submit()}
            sending={sending}
            connectionLost={connectionLost}
            sendError={sendError}
            language={language}
          />
        ) : (
          <p className="chat-read-only muted">
            {ar ? 'هذه المحادثة للقراءة فقط.' : 'This conversation is read-only.'}
          </p>
        ))}
    </section>
  )
}
