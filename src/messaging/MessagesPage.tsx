import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Megaphone,
  MessageCircle,
  MessagesSquare,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react'
import type { CachedAccess } from '../offlineAccess'
import type { Profile } from '../ProfileMenu'
import {
  messagesInbox,
  openChildView,
  returnToParent,
  setQuery,
  useQueryState,
} from '../queryState'
import { subscribeWorkspaceChanges } from '../syncStream'
import { useLanguage, type Language } from '../useLanguage'
import { WorkspaceNavigation } from '../WorkspaceNavigation'
import { WorkspacePageHeader } from '../WorkspacePageHeader'
import { accessDenied, readConversation, readDirectRooms, readRooms, type ChatSession } from './api'
import { ChatRoom } from './ChatRoom'
import type { ConversationKey, DirectRoom, MessageRoom } from './contracts'
import type { Draft } from './draft'
import { PushPreferences } from './PushPreferences'
import './messages.css'

type ChatData<Value> = { kind: 'loading' | 'failed' | 'denied' } | { kind: 'ready'; value: Value }
type ChatQuery<Value> = { data: ChatData<Value>; refresh: () => void }

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = () => setMatches(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  return matches
}

function roomName(room: MessageRoom, language: Language) {
  if (room.groupId === 'announcements') return language === 'ar' ? 'الإعلانات' : 'Announcements'
  if (room.groupId === 'unassigned') return language === 'ar' ? 'بلا معلّم' : 'Unassigned'
  return room.groupName || (language === 'ar' ? 'محادثة المجموعة' : 'Group chat')
}

export default function MessagesPage({
  userId,
  profile,
  signOut,
  role,
  cached,
}: {
  userId: string
  profile: Profile
  signOut: () => void
  role: 'administrator' | 'student' | 'teacher'
  cached?: CachedAccess
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const { messageCourse, messageGroup, messagePeer } = useQueryState()
  const selection = useMemo<ConversationKey | null>(
    () =>
      messagePeer
        ? { peerId: messagePeer }
        : messageCourse && messageGroup
          ? { courseId: messageCourse, groupId: messageGroup }
          : null,
    [messageCourse, messageGroup, messagePeer],
  )
  const roomKey = messagePeer ? `direct:${messagePeer}` : `${messageCourse}:${messageGroup}`
  const chatOpen = Boolean(selection && !cached)
  const desktop = useMediaQuery('(min-width: 64rem)')
  const loadLists = !cached && (!chatOpen || desktop)
  // An open course room also needs its course metadata on narrow screens.
  const courses = useChatData(userId, readRooms, loadLists || (chatOpen && !messagePeer))
  const direct = useChatData(userId, readDirectRooms, loadLists)
  const [activeDirectRoom, setActiveDirectRoom] = useState<DirectRoom>()
  const workspace = useRef<HTMLDivElement>(null)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [localDraft, setLocalDraft] = useState<{ roomKey: string; draft: Draft } | null>(null)
  const setDraft = useCallback(
    (next: SetStateAction<Draft | null>) =>
      setLocalDraft((current) => {
        const previous = current?.roomKey === roomKey ? current.draft : null
        const draft = typeof next === 'function' ? next(previous) : next
        return draft === previous ? current : draft && { roomKey, draft }
      }),
    [roomKey],
  )
  const back = selection
    ? {
        label: messagePeer ? (ar ? 'رجوع' : 'Back') : ar ? 'كل المحادثات' : 'All conversations',
        onClick: () => returnToParent(messagesInbox),
      }
    : undefined

  useEffect(() => {
    const viewport = window.visualViewport
    const element = workspace.current
    const site = element?.closest<HTMLElement>('.wartaq-site')
    if (!chatOpen || !viewport || !element || !site) return
    const phone = window.matchMedia('(max-width: 700px)')
    function resize() {
      if (!element || !viewport || !site) return
      const keyboard =
        phone.matches && viewport.scale === 1 && window.innerHeight - viewport.height > 100
      element.toggleAttribute('data-chat-keyboard', keyboard)
      if (keyboard) site.style.setProperty('--chat-viewport-height', `${viewport.height}px`)
      else site.style.removeProperty('--chat-viewport-height')
    }
    resize()
    viewport.addEventListener('resize', resize)
    window.addEventListener('resize', resize)
    return () => {
      viewport.removeEventListener('resize', resize)
      window.removeEventListener('resize', resize)
      element.removeAttribute('data-chat-keyboard')
      site.style.removeProperty('--chat-viewport-height')
    }
  }, [chatOpen])

  return (
    <div ref={workspace} className={chatOpen ? 'workspace workspace-chat' : 'workspace'}>
      <WorkspaceNavigation
        administrator={role === 'administrator'}
        student={role === 'student'}
        offline={cached?.offline}
        profile={profile}
        leave={signOut}
        back={chatOpen ? undefined : back}
      />
      <main id="main-content" tabIndex={-1} className="workspace-main">
        <div className="messages-page" data-chat-open={chatOpen || undefined}>
          {cached ? (
            <>
              <WorkspacePageHeader title={ar ? 'الرسائل' : 'Messages'} />
              <p role="status">
                {cached.offline
                  ? ar
                    ? 'اتصل بوارتق لفتح الرسائل.'
                    : 'Connect to Wartaq to open messages.'
                  : t('Checking your access…')}
              </p>
              {cached.offline && (
                <button className="secondary" type="button" onClick={cached.reconnect}>
                  {t('Try again')}
                </button>
              )}
            </>
          ) : selection && back ? (
            <>
              {desktop && (
                <aside className="chat-sidebar" aria-label={ar ? 'المحادثات' : 'Conversations'}>
                  <header className="chat-sidebar-heading">
                    <h2>{ar ? 'المحادثات' : 'Conversations'}</h2>
                  </header>
                  <div className="chat-sidebar-body">
                    <ConversationList
                      courses={courses}
                      direct={direct}
                      archiveOpen={archiveOpen}
                      setArchiveOpen={setArchiveOpen}
                      current={selection}
                      activeDirectRoom={
                        activeDirectRoom?.peerId === messagePeer ? activeDirectRoom : undefined
                      }
                    />
                  </div>
                </aside>
              )}
              <div className="chat-pane">
                <LiveConversation
                  key={roomKey}
                  userId={userId}
                  selection={selection}
                  courses={courses}
                  draft={localDraft?.roomKey === roomKey ? localDraft.draft : null}
                  setDraft={setDraft}
                  back={back}
                  onDirectRoom={setActiveDirectRoom}
                  onMessageSent={direct.reload}
                />
              </div>
            </>
          ) : (
            <>
              <WorkspacePageHeader
                title={ar ? 'الرسائل' : 'Messages'}
                actions={courses.data.kind === 'ready' && <PushPreferences userId={userId} />}
              />
              <ConversationList
                courses={courses}
                direct={direct}
                archiveOpen={archiveOpen}
                setArchiveOpen={setArchiveOpen}
              />
            </>
          )}
        </div>
      </main>
    </div>
  )
}

function useChatData<Value>(
  userId: string,
  read: (session: ChatSession) => Promise<Value>,
  enabled = true,
) {
  const [data, setData] = useState<ChatData<Value>>({ kind: 'loading' })
  const [version, setVersion] = useState(0)
  const reload = useCallback(() => setVersion((value) => value + 1), [])
  const refresh = useCallback(() => {
    setData({ kind: 'loading' })
    reload()
  }, [reload])
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    const { signal } = controller
    const stop = subscribeWorkspaceChanges(
      userId,
      async () => {
        try {
          const value = await read({ userId, signal })
          if (!signal.aborted) setData({ kind: 'ready', value })
        } catch (cause) {
          if (signal.aborted) return
          if (accessDenied(cause)) setData({ kind: 'denied' })
          else setData((current) => (current.kind === 'ready' ? current : { kind: 'failed' }))
        }
      },
      { skipLedger: true },
    )
    return () => {
      controller.abort()
      stop()
    }
  }, [enabled, read, userId, version])
  return { data, refresh, reload }
}

function ChatStatus({
  kind,
  retry,
  direct = false,
  sidebar = false,
}: {
  kind: ChatData<unknown>['kind']
  retry: () => void
  direct?: boolean
  sidebar?: boolean
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  if (kind === 'loading')
    return (
      <p role="status">
        {direct
          ? ar
            ? 'جارٍ تحميل الرسائل المباشرة…'
            : 'Loading direct messages…'
          : ar
            ? 'جارٍ تحميل المحادثات…'
            : 'Loading conversations…'}
      </p>
    )
  if (kind === 'failed')
    return (
      <div className="chat-status">
        <p role={sidebar ? 'status' : 'alert'}>
          {direct
            ? ar
              ? 'تعذّر تحميل الرسائل المباشرة.'
              : 'Could not load direct messages.'
            : ar
              ? 'تعذّر تحميل المحادثات.'
              : 'Could not load conversations.'}
        </p>
        <button className="secondary" type="button" onClick={retry}>
          {t('Try again')}
        </button>
      </div>
    )
  if (kind === 'denied')
    return (
      <p role={sidebar ? 'status' : 'alert'}>
        {direct
          ? ar
            ? 'الرسائل المباشرة غير متاحة لحسابك.'
            : 'Direct messages are unavailable for your account.'
          : ar
            ? 'لا يمكنك الوصول إلى الرسائل.'
            : 'Messages are unavailable for your account.'}
      </p>
    )
  return null
}

function LiveConversation({
  userId,
  selection,
  courses,
  draft,
  setDraft,
  back,
  onDirectRoom,
  onMessageSent,
}: {
  userId: string
  selection: ConversationKey
  courses: ChatQuery<MessageRoom[]>
  draft: Draft | null
  setDraft: (next: SetStateAction<Draft | null>) => void
  back: { label: string; onClick: () => void }
  onDirectRoom: (room: DirectRoom | undefined) => void
  onMessageSent: () => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const direct = 'peerId' in selection
  const load = useCallback(
    (session: ChatSession) => readConversation(session, selection),
    [selection],
  )
  const directRoom = useChatData(userId, load, direct)
  const courseData = courses.data
  const data = direct
    ? directRoom.data
    : courseData.kind === 'ready'
      ? {
          kind: courseData.kind,
          value: courseData.value.find(
            (room) => room.courseId === selection.courseId && room.groupId === selection.groupId,
          ),
        }
      : courseData
  const refresh = direct ? directRoom.refresh : courses.refresh
  const [denied, setDenied] = useState(false)
  const onDenied = useCallback(
    (operation: 'read' | 'send') => {
      setDraft(null)
      if (direct || operation === 'read') setDenied(true)
      else refresh()
    },
    [direct, refresh, setDraft],
  )
  const room = !denied && data.kind === 'ready' ? data.value : undefined
  useEffect(() => {
    if (!direct) return
    onDirectRoom(room && 'peerId' in room ? room : undefined)
    return () => onDirectRoom(undefined)
  }, [direct, onDirectRoom, room])
  const courseRoom = room && 'courseId' in room ? room : undefined
  const title = room
    ? 'peerId' in room
      ? room.peerName
      : roomName(room, language)
    : ar
      ? 'الرسائل'
      : 'Messages'
  const Icon = direct
    ? MessageCircle
    : courseRoom?.groupId === 'announcements'
      ? Megaphone
      : MessagesSquare
  return (
    <>
      <header className="chat-heading">
        <button
          type="button"
          className="chat-icon"
          aria-label={back.label}
          title={back.label}
          onClick={back.onClick}
        >
          <ArrowLeft className="icon-directional" size={22} aria-hidden="true" />
        </button>
        <span className="chat-heading-icon" aria-hidden="true">
          <Icon size={22} />
        </span>
        <div>
          <h1>
            <bdi>{title}</bdi>
          </h1>
          {courseRoom && (
            <p>
              <bdi>{courseRoom.courseName}</bdi>
            </p>
          )}
        </div>
      </header>
      {room ? (
        <ChatRoom
          room={room}
          userId={userId}
          draft={draft}
          setDraft={setDraft}
          onDenied={onDenied}
          onMessageSent={onMessageSent}
        />
      ) : denied || data.kind === 'ready' || data.kind === 'denied' ? (
        <p role="status">{ar ? 'هذه المحادثة غير متاحة.' : 'This conversation is unavailable.'}</p>
      ) : (
        <ChatStatus kind={data.kind} retry={refresh} />
      )}
    </>
  )
}

function ConversationList({
  courses,
  direct,
  archiveOpen,
  setArchiveOpen,
  current,
  activeDirectRoom,
}: {
  courses: ChatQuery<MessageRoom[]>
  direct: ChatQuery<DirectRoom[]>
  archiveOpen: boolean
  setArchiveOpen: (open: boolean) => void
  current?: ConversationKey
  activeDirectRoom?: DirectRoom
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const Heading = current ? 'h3' : 'h2'
  const active =
    courses.data.kind === 'ready' ? courses.data.value.filter((room) => room.courseOpen) : []
  const closed =
    courses.data.kind === 'ready' ? courses.data.value.filter((room) => !room.courseOpen) : []
  const listedDirect = direct.data.kind === 'ready' ? direct.data.value : []
  const directRooms =
    activeDirectRoom && !listedDirect.some((room) => room.peerId === activeDirectRoom.peerId)
      ? [activeDirectRoom, ...listedDirect]
      : listedDirect
  return (
    <>
      <ChatStatus kind={courses.data.kind} retry={courses.refresh} sidebar={Boolean(current)} />
      {active.length > 0 && <CourseRooms rooms={active} language={language} current={current} />}
      <section className="panel message-course" aria-labelledby="direct-messages-heading">
        <Heading id="direct-messages-heading">
          {ar ? 'الرسائل المباشرة' : 'Direct messages'}
        </Heading>
        {(direct.data.kind === 'ready' || directRooms.length > 0) && (
          <DirectRooms rooms={directRooms} language={language} current={current} />
        )}
        <ChatStatus
          kind={direct.data.kind}
          retry={direct.refresh}
          direct
          sidebar={Boolean(current)}
        />
      </section>
      {closed.length > 0 && (
        <details
          className="message-course-archive"
          open={archiveOpen}
          onToggle={(event) => setArchiveOpen(event.currentTarget.open)}
        >
          <summary className="panel message-archive-summary">
            {ar ? 'أرشيف الدورات المغلقة' : 'Closed course archive'}
            <ChevronDown size={20} aria-hidden="true" />
          </summary>
          <CourseRooms rooms={closed} language={language} current={current} />
        </details>
      )}
    </>
  )
}

function DirectRooms({
  rooms,
  language,
  current,
}: {
  rooms: DirectRoom[]
  language: Language
  current?: ConversationKey
}) {
  if (!rooms.length)
    return (
      <p className="muted">
        {language === 'ar' ? 'لا توجد رسائل مباشرة بعد.' : 'No direct messages yet.'}
      </p>
    )
  return (
    <ul>
      {rooms.map((room) => (
        <li key={room.peerId}>
          <ConversationButton
            icon={MessageCircle}
            name={room.peerName}
            selection={room}
            current={current}
          />
        </li>
      ))}
    </ul>
  )
}

function CourseRooms({
  rooms,
  language,
  current,
}: {
  rooms: MessageRoom[]
  language: Language
  current?: ConversationKey
}) {
  const Heading = current ? 'h3' : 'h2'
  const courses = new Map<string, { name: string; rooms: MessageRoom[] }>()
  for (const room of rooms) {
    const course = courses.get(room.courseId)
    if (course) course.rooms.push(room)
    else courses.set(room.courseId, { name: room.courseName, rooms: [room] })
  }
  return (
    <div className="message-course-grid">
      {[...courses].map(([id, course]) => (
        <section className="panel message-course" key={id}>
          <Heading>
            <bdi>{course.name}</bdi>
          </Heading>
          <ul>
            {course.rooms.map((room) => (
              <li key={room.groupId}>
                <ConversationButton
                  icon={room.groupId === 'announcements' ? Megaphone : MessagesSquare}
                  name={roomName(room, language)}
                  selection={room}
                  current={current}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function ConversationButton({
  icon: Icon,
  name,
  selection,
  current,
}: {
  icon: typeof MessageCircle
  name: string
  selection: ConversationKey
  current?: ConversationKey
}) {
  const active =
    current &&
    ('peerId' in selection
      ? 'peerId' in current && current.peerId === selection.peerId
      : 'courseId' in current &&
        current.courseId === selection.courseId &&
        current.groupId === selection.groupId)

  function open() {
    if (active) return
    const query =
      'peerId' in selection
        ? { ...messagesInbox, messagePeer: selection.peerId }
        : { ...messagesInbox, messageCourse: selection.courseId, messageGroup: selection.groupId }
    if (current) setQuery(query, true)
    else openChildView(query)
  }

  return (
    <button
      type="button"
      className="message-room-link"
      aria-current={active ? 'page' : undefined}
      onClick={open}
    >
      <Icon size={20} aria-hidden="true" />
      <bdi>{name}</bdi>
      <ChevronRight className="icon-directional" size={18} aria-hidden="true" />
    </button>
  )
}
