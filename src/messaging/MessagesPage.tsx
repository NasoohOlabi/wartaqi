import { ArrowLeft, ChevronRight, Megaphone, MessagesSquare } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react'
import type { CachedAccess } from '../offlineAccess'
import type { Profile } from '../ProfileMenu'
import { openChildView, returnToParent, useQueryState } from '../queryState'
import { subscribeWorkspaceChanges } from '../syncStream'
import { useLanguage, type Language } from '../useLanguage'
import { WorkspaceNavigation } from '../WorkspaceNavigation'
import { WorkspacePageHeader } from '../WorkspacePageHeader'
import { accessDenied, readRooms } from './api'
import { ChatRoom } from './ChatRoom'
import type { MessageRoom } from './contracts'
import type { Draft } from './draft'
import { PushPreferences } from './PushPreferences'
import './messages.css'

type RoomList = { kind: 'loading' | 'failed' | 'denied' } | { kind: 'ready'; rooms: MessageRoom[] }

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
  const { messageCourse, messageGroup } = useQueryState()
  const roomKey = messageCourse && messageGroup ? `${messageCourse}:${messageGroup}` : ''
  const chatOpen = Boolean(roomKey && !cached)
  const workspace = useRef<HTMLDivElement>(null)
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
  const back = roomKey
    ? {
        label: ar ? 'كل المحادثات' : 'All conversations',
        onClick: () => returnToParent({ view: 'messages', messageCourse: '', messageGroup: '' }),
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
          ) : (
            <LiveMessages
              userId={userId}
              roomKey={roomKey}
              draft={localDraft?.roomKey === roomKey ? localDraft.draft : null}
              setDraft={setDraft}
              back={back}
            />
          )}
        </div>
      </main>
    </div>
  )
}

function LiveMessages({
  userId,
  roomKey,
  draft,
  setDraft,
  back,
}: {
  userId: string
  roomKey: string
  draft: Draft | null
  setDraft: (next: SetStateAction<Draft | null>) => void
  back?: { label: string; onClick: () => void }
}) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const [list, setList] = useState<RoomList>({ kind: 'loading' })
  const [version, setVersion] = useState(0)
  const [roomAccess, setRoomAccess] = useState({ roomKey, denied: false })
  if (roomAccess.roomKey !== roomKey) setRoomAccess({ roomKey, denied: false })
  const refresh = useCallback(() => {
    setList({ kind: 'loading' })
    setVersion((value) => value + 1)
  }, [])
  const onRoomDenied = useCallback(
    (operation: 'read' | 'send') => {
      if (operation === 'read') setRoomAccess({ roomKey, denied: true })
      setDraft(null)
      refresh()
    },
    [refresh, roomKey, setDraft],
  )
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const stop = subscribeWorkspaceChanges(
      userId,
      async () => {
        try {
          setList({ kind: 'ready', rooms: await readRooms({ userId, signal }) })
        } catch (cause) {
          if (signal.aborted) return
          if (accessDenied(cause)) setList({ kind: 'denied' })
          else setList((current) => (current.kind === 'ready' ? current : { kind: 'failed' }))
        }
      },
      { skipLedger: true },
    )
    return () => {
      controller.abort()
      stop()
    }
  }, [userId, version])

  const room =
    list.kind === 'ready' && !roomAccess.denied
      ? list.rooms.find((entry) => `${entry.courseId}:${entry.groupId}` === roomKey)
      : undefined
  return (
    <>
      {back ? (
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
            {room?.groupId === 'announcements' ? (
              <Megaphone size={22} />
            ) : (
              <MessagesSquare size={22} />
            )}
          </span>
          <div>
            <h1>
              <bdi>{room ? roomName(room, language) : ar ? 'الرسائل' : 'Messages'}</bdi>
            </h1>
            {room && (
              <p>
                <bdi>{room.courseName}</bdi>
              </p>
            )}
          </div>
        </header>
      ) : (
        <WorkspacePageHeader
          title={ar ? 'الرسائل' : 'Messages'}
          actions={list.kind === 'ready' && <PushPreferences userId={userId} />}
        />
      )}
      {list.kind === 'loading' && (
        <p role="status">{ar ? 'جارٍ تحميل المحادثات…' : 'Loading conversations…'}</p>
      )}
      {list.kind === 'failed' && (
        <div className="chat-status">
          <p role="alert">{ar ? 'تعذّر تحميل المحادثات.' : 'Could not load conversations.'}</p>
          <button className="secondary" type="button" onClick={refresh}>
            {t('Try again')}
          </button>
        </div>
      )}
      {list.kind === 'denied' && (
        <p role="alert">
          {ar ? 'لا يمكنك الوصول إلى الرسائل.' : 'Messages are unavailable for your account.'}
        </p>
      )}
      {list.kind === 'ready' &&
        (roomKey ? (
          room ? (
            <ChatRoom
              key={roomKey}
              room={room}
              userId={userId}
              draft={draft}
              setDraft={setDraft}
              onDenied={onRoomDenied}
            />
          ) : (
            <p role="status">
              {ar ? 'هذه المحادثة غير متاحة.' : 'This conversation is unavailable.'}
            </p>
          )
        ) : (
          <CourseRooms rooms={list.rooms} language={language} />
        ))}
    </>
  )
}

function CourseRooms({ rooms, language }: { rooms: MessageRoom[]; language: Language }) {
  if (!rooms.length)
    return (
      <p className="muted">
        {language === 'ar' ? 'لا توجد محادثات متاحة.' : 'No conversations yet.'}
      </p>
    )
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
          <h2>
            <bdi>{course.name}</bdi>
          </h2>
          <ul>
            {course.rooms.map((room) => {
              const Icon = room.groupId === 'announcements' ? Megaphone : MessagesSquare
              return (
                <li key={room.groupId}>
                  <button
                    type="button"
                    className="message-room-link"
                    onClick={() =>
                      openChildView({
                        view: 'messages',
                        messageCourse: room.courseId,
                        messageGroup: room.groupId,
                      })
                    }
                  >
                    <Icon size={20} aria-hidden="true" />
                    <bdi>{roomName(room, language)}</bdi>
                    <ChevronRight className="icon-directional" size={18} aria-hidden="true" />
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
