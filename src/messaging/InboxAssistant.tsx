import { History, Sparkles, SquarePen } from 'lucide-react'
import { useEffect, useId, useState, useSyncExternalStore } from 'react'
import type { Profile } from '../ProfileMenu'
import { AssistantDialog, type AssistantLaunchMode, type AssistantRole } from '../SiteAssistant'
import { listAssistantChats } from '../siteAssistantApi'
import { newestChatFirst } from '../siteAssistantHistoryModel'
import { useLanguage } from '../useLanguage'
import './inboxAssistant.css'

const copy = {
  en: {
    title: 'Site assistant',
    privacy: 'Private chats',
    open: 'Open site assistant',
    history: 'Assistant chat history',
    newChat: 'New assistant chat',
  },
  ar: {
    title: 'مساعد الموقع',
    privacy: 'محادثات خاصة',
    open: 'فتح مساعد الموقع',
    history: 'سجل محادثات المساعد',
    newChat: 'محادثة جديدة مع المساعد',
  },
}

function subscribeToConnection(change: () => void) {
  window.addEventListener('online', change)
  window.addEventListener('offline', change)
  return () => {
    window.removeEventListener('online', change)
    window.removeEventListener('offline', change)
  }
}

function isOnline() {
  return navigator.onLine
}

export function InboxAssistant({ profile, role }: { profile: Profile; role: AssistantRole }) {
  const { assistant, accounts } = profile
  if (!assistant || (accounts && accounts.currentUserId !== assistant.userId)) return null

  return (
    <InboxAssistantSession
      key={`${assistant.userId}:${assistant.accountId}:${role}:${assistant.canWrite}`}
      userId={assistant.userId}
      available={assistant.available}
      canWrite={assistant.canWrite}
      role={role}
    />
  )
}

function InboxAssistantSession({
  userId,
  available,
  canWrite,
  role,
}: {
  userId: string
  available: boolean
  canWrite: boolean
  role: AssistantRole
}) {
  const online = useSyncExternalStore(subscribeToConnection, isOnline)
  const connected = available && online
  const [mode, setMode] = useState<AssistantLaunchMode | null>(null)
  const [refreshVersion, setRefreshVersion] = useState(0)

  return (
    <>
      {connected && (
        <InboxAssistantEntry userId={userId} onLaunch={setMode} refreshVersion={refreshVersion} />
      )}
      {mode && (
        <AssistantDialog
          userId={userId}
          connected={connected}
          canWrite={canWrite}
          role={role}
          launchMode={mode}
          onClose={() => {
            setMode(null)
            setRefreshVersion((version) => version + 1)
          }}
        />
      )}
    </>
  )
}

function InboxAssistantEntry({
  userId,
  onLaunch,
  refreshVersion,
}: {
  userId: string
  onLaunch: (mode: AssistantLaunchMode) => void
  refreshVersion: number
}) {
  const { language } = useLanguage()
  const labels = copy[language]
  const descriptionId = useId()
  const [latestTitle, setLatestTitle] = useState('')

  useEffect(() => {
    if (!isOnline()) return
    const request = new AbortController()
    async function refresh() {
      try {
        const chats = await listAssistantChats(userId, request.signal)
        if (request.signal.aborted || !isOnline()) return
        const latest = chats.filter(({ archived }) => !archived).sort(newestChatFirst)[0]
        setLatestTitle(latest?.title.trim() ?? '')
      } catch {
        if (!request.signal.aborted) setLatestTitle('')
      }
    }

    void refresh()
    return () => request.abort()
  }, [userId, refreshVersion])

  return (
    <div className="inbox-assistant">
      <button
        type="button"
        className="inbox-assistant-open"
        aria-label={labels.open}
        aria-describedby={descriptionId}
        aria-haspopup="dialog"
        title={labels.open}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true })
          onLaunch('resume')
        }}
      >
        <span className="inbox-assistant-mark" aria-hidden="true">
          <Sparkles size={19} strokeWidth={1.6} />
        </span>
        <span className="inbox-assistant-label">
          <strong>{labels.title}</strong>
          <span id={descriptionId}>
            <bdi>{latestTitle || labels.privacy}</bdi>
          </span>
        </span>
      </button>
      <button
        type="button"
        className="inbox-assistant-action"
        aria-label={labels.history}
        aria-haspopup="dialog"
        title={labels.history}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true })
          onLaunch('history')
        }}
      >
        <History size={19} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="inbox-assistant-action inbox-assistant-new"
        aria-label={labels.newChat}
        aria-haspopup="dialog"
        title={labels.newChat}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true })
          onLaunch('new')
        }}
      >
        <SquarePen size={19} aria-hidden="true" />
      </button>
    </div>
  )
}
