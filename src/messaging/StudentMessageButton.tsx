import { MessageCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { messagesInbox, openChildView } from '../queryState'
import { subscribeWorkspaceChanges } from '../syncStream'
import { useLanguage } from '../useLanguage'
import { readDirectTarget } from './api'

export function StudentMessageButton({ userId, studentId }: { userId: string; studentId: string }) {
  const [target, setTarget] = useState<{ userId: string; studentId: string; peerId: string }>()
  const peerId = target?.userId === userId && target.studentId === studentId ? target.peerId : ''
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
          if (!signal.aborted)
            setTarget(room?.canPost ? { userId, studentId, peerId: room.peerId } : undefined)
        } catch {
          if (!signal.aborted) setTarget(undefined)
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
