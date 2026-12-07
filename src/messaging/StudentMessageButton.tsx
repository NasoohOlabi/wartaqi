import { MessageCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { messagesInbox, openChildView } from '../queryState'
import { subscribeWorkspaceChanges } from '../syncStream'
import { useLanguage } from '../useLanguage'
import { readDirectTarget } from './api'

export function StudentMessageButton({ userId, studentId }: { userId: string; studentId: string }) {
  const [peerId, setPeerId] = useState('')
  const { language } = useLanguage()
  const label = language === 'ar' ? 'إرسال رسالة مباشرة' : 'Send direct message'

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const stop = subscribeWorkspaceChanges(
      userId,
      async () => {
        try {
          const room = await readDirectTarget({ userId, signal }, studentId)
          if (!signal.aborted) setPeerId(room?.canPost ? room.peerId : '')
        } catch {
          if (!signal.aborted) setPeerId('')
        }
      },
      { skipLedger: true },
    )
    return () => {
      controller.abort()
      stop()
    }
  }, [studentId, userId])

  if (!peerId) return null
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={label}
      title={label}
      onClick={() => openChildView({ ...messagesInbox, messagePeer: peerId })}
    >
      <MessageCircle size={20} aria-hidden="true" />
    </button>
  )
}
