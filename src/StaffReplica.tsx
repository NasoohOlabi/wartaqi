import { Toast } from '@base-ui/react/toast'
import { useEffect, useState, type ReactNode } from 'react'
import type { NeonTeacher } from '../shared/neon'
import type { CachedAccess } from './offlineAccess'
import type { NotebookFocus } from './neon'
import { useQueryState } from './queryState'
import { useLanguage } from './useLanguage'
import { useLedger } from './useLedger'

import { openStaffChanges, StaffLedgerContext } from './staffReplicaContext'

export function StaffReplicaProvider({
  neon,
  cached,
  notebookView,
  focus,
  children,
}: {
  neon: { userId: string; teacher: NeonTeacher }
  cached?: CachedAccess
  notebookView: boolean
  focus?: NotebookFocus
  children: ReactNode
}) {
  const [started, setStarted] = useState(notebookView)
  const ledger = useLedger(neon, cached?.offline ?? false, started || notebookView, focus)
  const { language, errorMessage } = useLanguage()
  const { add, close } = Toast.useToastManager()
  const { view } = useQueryState()
  const access = ledger.snapshotTeacher ?? neon.teacher
  const canReview =
    view !== 'changes' && access.canRead && access.canWrite && !ledger.offlineExpired
  const needsReview = ledger.offlineNeedsReview
  const showPending =
    canReview &&
    ledger.offlinePendingCount > 0 &&
    (needsReview || !ledger.offline || ledger.delivering)
  const errorTitle =
    ledger.loaded &&
    ledger.error &&
    !ledger.pending.length &&
    !ledger.storageBlocked &&
    !ledger.invalidSnapshot
      ? errorMessage(ledger.error)
      : ''

  useEffect(() => {
    if (!showPending) return
    const id = 'ledger-pending'
    const ar = language === 'ar'
    const notify = () => {
      close('ledger-saved')
      add({
        id,
        type: 'warning',
        timeout: 0,
        title: needsReview
          ? ar
            ? 'توجد تغييرات تحتاج إلى مراجعتك.'
            : 'Some changes need your review.'
          : ar
            ? 'حُفظت على جهازك. المزامنة قيد الانتظار.'
            : 'Saved on this device. Waiting to sync.',
        actionProps: {
          children: needsReview
            ? ar
              ? 'مراجعة التغييرات'
              : 'Review changes'
            : ar
              ? 'تغييراتي'
              : 'My changes',
          onClick: openStaffChanges,
        },
      })
    }
    if (needsReview) notify()
    const timer = needsReview ? undefined : window.setTimeout(notify, 1200)
    return () => {
      window.clearTimeout(timer)
      close(id)
    }
  }, [add, close, language, needsReview, showPending])

  useEffect(() => {
    if (!errorTitle) return
    const id = 'ledger-error'
    add({ id, title: errorTitle, type: 'warning' })
    return () => close(id)
  }, [add, close, errorTitle])

  if (!started && (notebookView || ledger.offlinePendingCount > 0 || ledger.pending.length > 0))
    setStarted(true)
  useEffect(() => {
    if (cached?.offline && ledger.loaded && !ledger.offline) cached.reconnect()
  }, [cached, ledger.loaded, ledger.offline])
  return <StaffLedgerContext.Provider value={ledger}>{children}</StaffLedgerContext.Provider>
}
