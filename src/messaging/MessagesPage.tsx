import {
  ArrowLeft,
  Archive,
  ChevronDown,
  ChevronRight,
  Megaphone,
  MessageCircle,
  MessagesSquare,
  Plus,
  Search,
  UserRound,
  UsersRound,
  X,
} from 'lucide-react'
import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type SetStateAction,
} from 'react'
import { createTextFilter, matchesText } from '../../shared/studentSearch'
import type { CachedAccess } from '../offlineAccess'
import type { Profile } from '../ProfileMenu'
import {
  followUpParent,
  messagesInbox,
  openChildView,
  returnToParent,
  setQuery,
  useCoursePreference,
  useQueryState,
  whatsAppInbox,
} from '../queryState'
import { subscribeWorkspaceChanges } from '../syncStream'
import { useLanguage, type Language } from '../useLanguage'
import { WorkspaceNavigation, type WorkspaceBack } from '../WorkspaceNavigation'
import { WorkspaceBackButton } from '../WorkspaceBackButton'
import { WorkspacePageHeader } from '../WorkspacePageHeader'
import { StaffLedgerContext } from '../staffReplicaContext'
import { deferPwaReload } from '../pwa'
import {
  accessDenied,
  readConversation,
  readDirectContacts,
  readDirectRooms,
  readGroupMembers,
  readRooms,
  type ChatSession,
} from './api'
import { ChatRoom } from './ChatRoom'
import type {
  Conversation,
  ConversationKey,
  DirectContact,
  DirectRoom,
  MessageRoom,
} from './contracts'
import type { Draft } from './draft'
import { InboxAssistant } from './InboxAssistant'
import { PushPreferences } from './PushPreferences'
import { watchChatViewport } from './useChatViewport'
import './messages.css'
import './outreach.css'

const WhatsApp = lazy(() => import('./WhatsApp'))

function subscribeOnline(update: () => void) {
  window.addEventListener('online', update)
  window.addEventListener('offline', update)
  return () => {
    window.removeEventListener('online', update)
    window.removeEventListener('offline', update)
  }
}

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

function newChatLabel(ar: boolean) {
  return ar ? 'محادثة جديدة' : 'New chat'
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
  canWrite,
  cached,
}: {
  userId: string
  profile: Profile
  signOut: () => void
  role: 'administrator' | 'student' | 'teacher'
  canWrite: boolean
  cached?: CachedAccess
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const { messageCourse, messageGroup, messagePeer, messageView, q, waPage, waStudent, course } =
    useQueryState()
  const ledger = useContext(StaffLedgerContext)
  const preference = useCoursePreference(
    ledger ? userId : undefined,
    !!ledger?.loaded,
    ledger?.courses ?? [],
  )
  const selection = useMemo<ConversationKey | null>(
    () =>
      messagePeer
        ? { peerId: messagePeer.toLowerCase() }
        : messageCourse && messageGroup
          ? { courseId: messageCourse.toLowerCase(), groupId: messageGroup.toLowerCase() }
          : null,
    [messageCourse, messageGroup, messagePeer],
  )
  const roomKey = (
    messagePeer ? `direct:${messagePeer}` : `${messageCourse}:${messageGroup}`
  ).toLowerCase()
  const chatOpen = Boolean(selection && !cached)
  const canStartChat = canWrite && (role === 'teacher' || role === 'administrator')
  const newChat = canStartChat && messageView === 'new'
  const whatsapp = messageView === 'whatsapp'
  const followUp = whatsapp && waPage === 'follow-up'
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine)
  const whatsappConnected = online && !cached && !ledger?.offline
  const openCourse = (id: string) =>
    ledger?.courses.some((entry) => entry.id === id && entry.open) ? id : ''
  const desktop = useMediaQuery('(min-width: 64rem)')
  const loadLists = !whatsapp && !cached && !newChat && (!chatOpen || desktop)
  // An open course room also needs its course metadata on narrow screens.
  const courses = useChatData(userId, readRooms, loadLists || (chatOpen && !messagePeer))
  const direct = useChatData(userId, readDirectRooms, loadLists)
  const [activeDirectRoom, setActiveDirectRoom] = useState<DirectRoom>()
  const workspace = useRef<HTMLDivElement>(null)
  const followUpTitle = useRef<HTMLSpanElement>(null)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(() => new Map())
  const setDraft = useCallback(
    (next: SetStateAction<Draft | null>) =>
      setDrafts((current) => {
        const previous = current.get(roomKey) ?? null
        const draft = typeof next === 'function' ? next(previous) : next
        if (draft === previous) return current
        const updated = new Map(current)
        if (draft) updated.set(roomKey, draft)
        else updated.delete(roomKey)
        return updated
      }),
    [roomKey],
  )
  const back = {
    label: messageCourse ? (ar ? 'كل المحادثات' : 'All conversations') : ar ? 'رجوع' : 'Back',
    onClick: () =>
      returnToParent(
        followUp ? followUpParent(waStudent) : whatsapp ? whatsAppInbox : messagesInbox,
      ),
  }
  const channels = canStartChat && whatsappConnected && (!whatsapp || !waPage) && (
    <nav className="wa-channels" aria-label={ar ? 'قناة الرسائل' : 'Message channel'}>
      <button
        type="button"
        aria-current={!whatsapp ? 'page' : undefined}
        onClick={() => setQuery(messagesInbox)}
      >
        {ar ? 'وارتق' : 'Wartaq'}
      </button>
      <button
        type="button"
        aria-current={whatsapp ? 'page' : undefined}
        onClick={() => {
          if (!whatsapp) setQuery({ ...whatsAppInbox, waCourse: openCourse(course) })
        }}
      >
        {ar ? 'واتساب' : 'WhatsApp'}
      </button>
    </nav>
  )

  useEffect(() => deferPwaReload(), [])

  useEffect(() => {
    if (followUp) followUpTitle.current?.focus({ preventScroll: true })
  }, [followUp, waStudent])

  useEffect(() => {
    const element = workspace.current
    const site = element?.closest<HTMLElement>('.wartaq-site')
    if (!chatOpen || !element || !site) return
    const phone = window.matchMedia('(max-width: 700px)')
    return watchChatViewport(element, site, () => phone.matches)
  }, [chatOpen])

  return (
    <div ref={workspace} className={chatOpen ? 'workspace workspace-chat' : 'workspace'}>
      <WorkspaceNavigation
        administrator={role === 'administrator'}
        student={role === 'student'}
        offline={cached?.offline || ledger?.offline || (whatsapp && !online)}
        defaultCourse={preference.defaultCourse || undefined}
        deferUpdate={Boolean(cached || drafts.size)}
        profile={profile}
        leave={signOut}
        back={
          !chatOpen && !followUp && (selection || newChat || (whatsapp && waPage))
            ? back
            : undefined
        }
      />
      <main id="main-content" tabIndex={-1} className="workspace-main messages-main">
        <div
          className="messages-page"
          data-chat-open={chatOpen || undefined}
          data-inbox={(!whatsapp && !cached && !selection && !newChat) || undefined}
          data-whatsapp={whatsapp ? waPage || 'home' : undefined}
        >
          {whatsapp ? (
            <>
              <WorkspacePageHeader
                title={
                  followUp ? (
                    <span ref={followUpTitle} tabIndex={-1}>
                      {ar ? 'رسالة متابعة' : 'Follow-up message'}
                    </span>
                  ) : ar ? (
                    'الرسائل'
                  ) : (
                    'Messages'
                  )
                }
                parent={waPage && <WorkspaceBackButton {...back} />}
              />
              {channels}
              {!whatsappConnected ? (
                <>
                  <p role="status">
                    {cached && !cached.offline
                      ? t('Checking your access…')
                      : ar
                        ? 'اتصل بوارتق لفتح الرسائل.'
                        : 'Connect to Wartaq to open messages.'}
                  </p>
                  {cached?.offline && (
                    <button className="secondary" type="button" onClick={cached.reconnect}>
                      {t('Try again')}
                    </button>
                  )}
                </>
              ) : canStartChat ? (
                <Suspense fallback={<p role="status">{t('Loading records…')}</p>}>
                  <WhatsApp
                    key={userId}
                    userId={userId}
                    admin={role === 'administrator'}
                    preferred={openCourse(preference.defaultCourse)}
                    ar={ar}
                  />
                </Suspense>
              ) : (
                <p role="status">
                  {ar
                    ? 'واتساب غير متاح لهذا الحساب.'
                    : 'WhatsApp is unavailable for this account.'}
                </p>
              )}
            </>
          ) : cached ? (
            <>
              <WorkspacePageHeader title={ar ? 'الرسائل' : 'Messages'} />
              {/* Keep an existing dialog's uncertain-write warning while offline. */}
              {!selection && !newChat && (
                <InboxAssistant key="assistant" profile={profile} role={role} />
              )}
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
          ) : selection ? (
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
                        activeDirectRoom?.peerId === messagePeer.toLowerCase()
                          ? activeDirectRoom
                          : undefined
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
                  draft={drafts.get(roomKey) ?? null}
                  setDraft={setDraft}
                  back={back}
                  onDirectRoom={setActiveDirectRoom}
                  onMessageSent={direct.reload}
                />
              </div>
            </>
          ) : newChat ? (
            <NewChat userId={userId} back={back} search={q} />
          ) : (
            <>
              <WorkspacePageHeader
                title={ar ? 'الرسائل' : 'Messages'}
                actions={
                  (canStartChat || courses.data.kind === 'ready') && (
                    <>
                      {courses.data.kind === 'ready' && <PushPreferences userId={userId} />}
                      {canStartChat && (
                        <button
                          type="button"
                          className="primary message-start-button"
                          aria-label={newChatLabel(ar)}
                          title={newChatLabel(ar)}
                          onClick={() => openChildView({ ...messagesInbox, messageView: 'new' })}
                        >
                          <Plus size={22} aria-hidden="true" />
                        </button>
                      )}
                    </>
                  )
                }
              />
              {channels}
              <InboxAssistant key="assistant" profile={profile} role={role} />
              <ConversationSearch search={q} />
              <div className="message-inbox-list">
                <ConversationList
                  courses={courses}
                  direct={direct}
                  archiveOpen={archiveOpen}
                  setArchiveOpen={setArchiveOpen}
                  search={q}
                />
              </div>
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
  scope = 'conversations',
  sidebar = false,
}: {
  kind: ChatData<unknown>['kind']
  retry: () => void
  scope?: 'conversations' | 'direct' | 'contacts' | 'members'
  sidebar?: boolean
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  if (kind === 'ready') return null
  const labels = {
    conversations: {
      loading: ar ? 'جارٍ تحميل المحادثات…' : 'Loading conversations…',
      failed: ar ? 'تعذّر تحميل المحادثات.' : 'Could not load conversations.',
      denied: ar ? 'لا يمكنك الوصول إلى الرسائل.' : 'Messages are unavailable for your account.',
    },
    direct: {
      loading: ar ? 'جارٍ تحميل الرسائل المباشرة…' : 'Loading direct messages…',
      failed: ar ? 'تعذّر تحميل الرسائل المباشرة.' : 'Could not load direct messages.',
      denied: ar
        ? 'الرسائل المباشرة غير متاحة لحسابك.'
        : 'Direct messages are unavailable for your account.',
    },
    contacts: {
      loading: ar ? 'جارٍ تحميل جهات الاتصال…' : 'Loading contacts…',
      failed: ar ? 'تعذّر تحميل جهات الاتصال.' : 'Could not load contacts.',
      denied: ar ? 'جهات الاتصال غير متاحة لحسابك.' : 'Contacts are unavailable for your account.',
    },
    members: {
      loading: ar ? 'جارٍ تحميل أعضاء المجموعة…' : 'Loading group members…',
      failed: ar ? 'تعذّر تحميل أعضاء المجموعة.' : 'Could not load group members.',
      denied: ar ? 'أعضاء المجموعة غير متاحين.' : 'Group members are unavailable.',
    },
  }
  const label = labels[scope][kind]
  if (kind === 'failed')
    return (
      <div className="chat-status">
        <p role={sidebar ? 'status' : 'alert'}>{label}</p>
        <button className="secondary" type="button" onClick={retry}>
          {t('Try again')}
        </button>
      </div>
    )
  return <p role={kind === 'loading' || sidebar ? 'status' : 'alert'}>{label}</p>
}

function GroupMembers({ userId, room }: { userId: string; room: MessageRoom }) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const labelId = useId()
  const { courseId, groupId, activeStudentCount } = room
  const load = useCallback(
    (session: ChatSession) => readGroupMembers(session, { courseId, groupId }),
    [courseId, groupId],
  )
  const { data: members, refresh } = useChatData(userId, load)
  const count = members.kind === 'ready' ? members.value.length : activeStudentCount

  return (
    <div>
      <dt id={labelId}>{ar ? 'الطلاب المسجّلون' : 'Enrolled students'}</dt>
      <dd>
        {count != null && members.kind !== 'denied' && (
          <p>{new Intl.NumberFormat(language).format(count)}</p>
        )}
        {members.kind === 'ready' ? (
          members.value.length > 0 ? (
            <ul className="chat-group-members" aria-labelledby={labelId}>
              {members.value.map((name, index) => (
                <li key={index}>
                  <bdi>{name}</bdi>
                </li>
              ))}
            </ul>
          ) : (
            <p role="status">{ar ? 'لا يوجد طلاب مسجّلون.' : 'No enrolled students.'}</p>
          )
        ) : (
          <ChatStatus kind={members.kind} retry={refresh} scope="members" />
        )}
      </dd>
    </div>
  )
}

function GroupInfo({ userId, room, title }: { userId: string; room: MessageRoom; title: string }) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const groupDialog = useRef<HTMLDialogElement>(null)
  const groupDialogTitle = useId()
  const groupInfoLabel = ar ? 'معلومات المجموعة' : 'Group info'
  const [open, setOpen] = useState(false)

  return (
    <>
      <ChevronRight className="icon-directional chat-group-chevron" size={18} aria-hidden="true" />
      <button
        type="button"
        className="chat-group-trigger"
        aria-label={groupInfoLabel}
        aria-haspopup="dialog"
        title={groupInfoLabel}
        onClick={() => {
          groupDialog.current?.showModal()
          setOpen(true)
        }}
      />
      <dialog
        ref={groupDialog}
        className="chat-group-info"
        aria-labelledby={groupDialogTitle}
        onClose={() => setOpen(false)}
      >
        <form className="chat-composer-heading" method="dialog">
          <h2 id={groupDialogTitle}>{groupInfoLabel}</h2>
          <button
            type="submit"
            className="chat-icon"
            aria-label={ar ? 'إغلاق' : 'Close'}
            title={ar ? 'إغلاق' : 'Close'}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </form>
        <dl className="chat-group-details">
          <div>
            <dt>{ar ? 'المجموعة' : 'Group'}</dt>
            <dd>
              <bdi>{title}</bdi>
            </dd>
          </div>
          <div>
            <dt>{ar ? 'الدورة' : 'Course'}</dt>
            <dd>
              <bdi>{room.courseName}</bdi>
            </dd>
          </div>
          <div>
            <dt>{ar ? 'حالة الدورة' : 'Course status'}</dt>
            <dd>{room.courseOpen ? (ar ? 'مفتوحة' : 'Open') : ar ? 'مغلقة' : 'Closed'}</dd>
          </div>
          {open && <GroupMembers userId={userId} room={room} />}
        </dl>
      </dialog>
    </>
  )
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
  back: WorkspaceBack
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
  const unavailable = data.kind === 'denied' || (data.kind === 'ready' && !data.value)
  useEffect(() => {
    if (unavailable) setDraft(null)
  }, [setDraft, unavailable])
  useEffect(() => {
    if (!direct) return
    onDirectRoom(room && 'peerId' in room ? room : undefined)
    return () => onDirectRoom(undefined)
  }, [direct, onDirectRoom, room])
  const courseRoom = room && 'courseId' in room ? room : undefined
  const group = courseRoom?.groupId === 'announcements' ? undefined : courseRoom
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
        <div className="chat-heading-identity">
          <span className="chat-heading-icon" aria-hidden="true">
            <Icon size={22} />
          </span>
          <div className="chat-heading-label">
            <h1>
              <bdi>{title}</bdi>
            </h1>
            {courseRoom && (
              <p>
                <bdi>{courseRoom.courseName}</bdi>
              </p>
            )}
          </div>
          {group && <GroupInfo userId={userId} room={group} title={title} />}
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

function ConversationSearch({ search }: { search: string }) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const searchLabel = ar ? 'البحث في المحادثات' : 'Search conversations'
  const clearLabel = ar ? 'مسح البحث' : 'Clear search'
  const searchDirection = search.trim() ? 'auto' : ar ? 'rtl' : 'ltr'
  const field = useRef<HTMLInputElement>(null)

  return (
    <div className="message-inbox-search">
      <Search size={19} aria-hidden="true" />
      <input
        ref={field}
        type="search"
        dir={searchDirection}
        value={search}
        placeholder={searchLabel}
        aria-label={searchLabel}
        onChange={(event) => setQuery({ messageView: '', q: event.target.value })}
      />
      {search && (
        <button
          type="button"
          className="icon-button message-search-clear"
          aria-label={clearLabel}
          title={clearLabel}
          onClick={() => {
            setQuery({ messageView: '', q: '' })
            field.current?.focus()
          }}
        >
          <X size={18} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

function ConversationList({
  courses,
  direct,
  archiveOpen,
  setArchiveOpen,
  current,
  activeDirectRoom,
  search = '',
}: {
  courses: ChatQuery<MessageRoom[]>
  direct: ChatQuery<DirectRoom[]>
  archiveOpen: boolean
  setArchiveOpen: (open: boolean) => void
  current?: ConversationKey
  activeDirectRoom?: DirectRoom
  search?: string
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const Heading = current ? 'h3' : 'h2'
  const filter = useMemo(() => {
    const courseRooms = courses.data.kind === 'ready' ? courses.data.value : []
    const listedDirect = direct.data.kind === 'ready' ? direct.data.value : []
    const directRooms =
      activeDirectRoom && !listedDirect.some((room) => room.peerId === activeDirectRoom.peerId)
        ? [activeDirectRoom, ...listedDirect]
        : listedDirect
    return createTextFilter<Conversation>([...courseRooms, ...directRooms], (room) =>
      'peerId' in room ? room.peerName : `${room.courseName} ${roomName(room, language)}`,
    )
  }, [activeDirectRoom, courses.data, direct.data, language])
  const active: MessageRoom[] = []
  const closed: MessageRoom[] = []
  const directRooms: DirectRoom[] = []
  for (const room of filter(search)) {
    if ('peerId' in room) directRooms.push(room)
    else if (room.courseOpen) active.push(room)
    else closed.push(room)
  }
  const searching = Boolean(search.trim())
  const noMatches =
    searching &&
    courses.data.kind === 'ready' &&
    direct.data.kind === 'ready' &&
    !active.length &&
    !directRooms.length &&
    !closed.length

  return (
    <>
      <ChatStatus kind={courses.data.kind} retry={courses.refresh} sidebar={Boolean(current)} />
      {active.length > 0 && <CourseRooms rooms={active} language={language} current={current} />}
      {(!searching || directRooms.length > 0 || direct.data.kind !== 'ready') && (
        <section
          className={current ? 'panel message-course' : 'message-course'}
          aria-labelledby="direct-messages-heading"
        >
          <Heading id="direct-messages-heading">
            {ar ? 'الرسائل المباشرة' : 'Direct messages'}
          </Heading>
          {(direct.data.kind === 'ready' || directRooms.length > 0) && (
            <DirectRooms
              rooms={directRooms}
              emptyMessage={ar ? 'لا توجد رسائل مباشرة بعد.' : 'No direct messages yet.'}
              current={current}
              inbox={!current}
            />
          )}
          <ChatStatus
            kind={direct.data.kind}
            retry={direct.refresh}
            scope="direct"
            sidebar={Boolean(current)}
          />
        </section>
      )}
      {closed.length > 0 && (
        <details
          key={searching ? 'search' : 'inbox'}
          className="message-course-archive"
          open={searching || archiveOpen}
          onToggle={searching ? undefined : (event) => setArchiveOpen(event.currentTarget.open)}
        >
          <summary
            className={current ? 'panel message-archive-summary' : 'message-archive-summary'}
          >
            {!current && <Archive size={19} aria-hidden="true" />}
            <span>{ar ? 'أرشيف الدورات المغلقة' : 'Closed course archive'}</span>
            <ChevronDown className="message-archive-chevron" size={18} aria-hidden="true" />
          </summary>
          <CourseRooms rooms={closed} language={language} current={current} />
        </details>
      )}
      {noMatches && (
        <p className="muted message-list-empty" role="status">
          {ar ? 'لا توجد محادثات مطابقة للبحث.' : 'No conversations match your search.'}
        </p>
      )}
    </>
  )
}

function NewChat({
  userId,
  back,
  search,
}: {
  userId: string
  back: WorkspaceBack
  search: string
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const { data, refresh } = useChatData(userId, readDirectContacts)
  return (
    <>
      <WorkspacePageHeader
        title={newChatLabel(ar)}
        parent={
          <button
            type="button"
            className="icon-button workspace-page-back"
            aria-label={back.label}
            title={back.label}
            onClick={back.onClick}
          >
            <ArrowLeft className="icon-directional" size={22} aria-hidden="true" />
          </button>
        }
      />
      {data.kind === 'ready' ? (
        <section className="panel grid min-w-0 gap-3" aria-label={ar ? 'جهات الاتصال' : 'Contacts'}>
          {data.value.length > 0 && (
            <label className="w-full max-w-sm">
              {ar ? 'البحث بالاسم' : 'Search by name'}
              <input
                type="search"
                value={search}
                onChange={(event) => setQuery({ q: event.target.value })}
                dir="auto"
              />
            </label>
          )}
          <DirectRooms
            rooms={data.value.filter(({ peerName }) => matchesText(peerName, search))}
            emptyMessage={
              data.value.length > 0
                ? ar
                  ? 'لا توجد جهات اتصال مطابقة للبحث.'
                  : 'No contacts match your search.'
                : ar
                  ? 'لا توجد جهات اتصال متاحة.'
                  : 'No contacts are available.'
            }
          />
        </section>
      ) : (
        <ChatStatus kind={data.kind} retry={refresh} scope="contacts" />
      )}
    </>
  )
}

function DirectRooms({
  rooms,
  emptyMessage,
  current,
  inbox = false,
}: {
  rooms: (DirectRoom | DirectContact)[]
  emptyMessage: string
  current?: ConversationKey
  inbox?: boolean
}) {
  const { language } = useLanguage()
  const roles =
    language === 'ar'
      ? { teacher: 'معلّم', student: 'طالب' }
      : { teacher: 'Teacher', student: 'Student' }
  if (!rooms.length)
    return (
      <p className="muted" role="status">
        {emptyMessage}
      </p>
    )
  return (
    <ul>
      {rooms.map((room) => (
        <li key={room.peerId}>
          <ConversationButton
            icon={inbox ? UserRound : MessageCircle}
            initials={inbox ? peerInitials(room.peerName) : undefined}
            avatarKind="direct"
            name={room.peerName}
            detail={'peerRole' in room ? roles[room.peerRole] : undefined}
            selection={room}
            current={current}
          />
        </li>
      ))}
    </ul>
  )
}

function peerInitials(name: string) {
  const words = name.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)
  return words
    ?.slice(0, 2)
    .map((word) => word.match(/^[\p{L}\p{N}]\p{M}*/u)?.[0])
    .join('')
    .toLocaleUpperCase()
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
        <section className={current ? 'panel message-course' : 'message-course'} key={id}>
          <Heading>
            <bdi>{course.name}</bdi>
          </Heading>
          <ul>
            {course.rooms.map((room) => {
              const announcement = room.groupId === 'announcements'
              const unassigned = room.groupId === 'unassigned'
              return (
                <li key={room.groupId}>
                  <ConversationButton
                    icon={announcement ? Megaphone : current ? MessagesSquare : UsersRound}
                    avatarKind={announcement ? 'announcement' : unassigned ? 'unassigned' : 'group'}
                    name={roomName(room, language)}
                    selection={room}
                    current={current}
                  />
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}

function ConversationButton({
  icon: Icon,
  avatarKind,
  initials,
  name,
  detail,
  selection,
  current,
}: {
  icon: typeof MessageCircle
  avatarKind: 'announcement' | 'group' | 'unassigned' | 'direct'
  initials?: string
  name: string
  detail?: string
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
      <span className="message-room-avatar" data-kind={avatarKind} aria-hidden="true">
        {initials ? <span dir="auto">{initials}</span> : <Icon size={20} />}
      </span>
      <span>
        <bdi>{name}</bdi>
        {detail && <small className="muted block">{detail}</small>}
      </span>
      <ChevronRight className="icon-directional" size={18} aria-hidden="true" />
    </button>
  )
}
