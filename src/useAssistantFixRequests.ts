import { useLayoutEffect, useRef, useState } from 'react'
import {
  AssistantRequestError,
  requestAssistantFix,
  type AssistantFixAction,
  type AssistantFixRequest,
  type PreparedAssistantFix,
} from './siteAssistantApi'

type FixNotice = 'queued' | 'cancelled' | 'readFailed' | 'invalid' | 'prepareFailed' | 'uncertain'

export function useAssistantFixRequests(userId: string, eligible: boolean) {
  const active = useRef<AbortController | null>(null)
  const [requests, setRequests] = useState<AssistantFixRequest[] | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [review, setReview] = useState<PreparedAssistantFix | null>(null)
  const [pending, setPending] = useState<AssistantFixAction['action'] | null>(null)
  const [notice, setNotice] = useState<FixNotice | null>(null)
  const [needsRefresh, setNeedsRefresh] = useState(false)
  const authorized = eligible && requests !== null

  useLayoutEffect(() => {
    if (!eligible) {
      // Discard the capability and private state before painting a disconnected session.
      // oxlint-disable-next-line react/set-state-in-effect
      setRequests(null)
      setDraft(null)
      setReview(null)
      setPending(null)
      setNotice(null)
      setNeedsRefresh(false)
      return
    }
    if (!navigator.onLine) return
    const controller = new AbortController()
    void requestAssistantFix(userId, { action: 'list' }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted && navigator.onLine && 'requests' in result)
          setRequests(result.requests)
      })
      .catch(() => {
        // The action stays hidden until the server confirms access.
      })
    const abort = () => {
      controller.abort()
      active.current?.abort()
      active.current = null
    }
    window.addEventListener('pagehide', abort)
    return () => {
      abort()
      window.removeEventListener('pagehide', abort)
    }
  }, [eligible, userId])

  function open(brief: string) {
    if (!authorized || !navigator.onLine || active.current) return false
    setDraft(brief)
    return true
  }

  function close() {
    if (active.current && pending !== 'list') return false
    setDraft(null)
    setReview(null)
    if (!needsRefresh) setNotice(null)
    return true
  }

  function edit() {
    if (!review || active.current) return
    setDraft(review.brief)
    setReview(null)
  }

  async function submit(action: AssistantFixAction) {
    if (
      !authorized ||
      !navigator.onLine ||
      active.current ||
      (needsRefresh && action.action !== 'list')
    )
      return false

    const controller = new AbortController()
    active.current = controller
    setNotice(null)
    setPending(action.action)
    try {
      const result = await requestAssistantFix(userId, action, controller.signal)
      if (controller.signal.aborted || !navigator.onLine) return false
      if ('requests' in result) {
        setRequests(result.requests)
        setNeedsRefresh(false)
        if (action.action === 'confirm') setNotice('queued')
        if (action.action === 'cancel') setNotice('cancelled')
      } else {
        setReview(result)
      }
      return true
    } catch (error) {
      if (controller.signal.aborted) return false
      const status = error instanceof AssistantRequestError ? error.status : null
      if (status === 401 || status === 403) {
        setRequests(null)
        setDraft(null)
        setReview(null)
        setNeedsRefresh(false)
      } else if (action.action === 'prepare') {
        setNotice(status === 400 || status === 422 ? 'invalid' : 'prepareFailed')
      } else if (action.action === 'list') {
        setNotice('readFailed')
      } else {
        // A failed response may follow a committed change. Require a fresh list before another write.
        setNeedsRefresh(true)
        setNotice('uncertain')
      }
      return false
    } finally {
      if (active.current === controller) {
        active.current = null
        if (action.action === 'confirm') {
          setReview(null)
          if (!controller.signal.aborted && navigator.onLine) {
            setDraft((previous) => (previous === null ? null : ''))
          }
        }
        setPending(null)
      }
    }
  }

  return {
    requests: authorized ? requests : null,
    draft: authorized ? draft : null,
    review,
    pending,
    notice,
    needsRefresh,
    open,
    close,
    edit,
    setDraft,
    submit,
  }
}
