import { Toast } from '@base-ui/react/toast'
import { useEffect, useState, type ReactNode } from 'react'
import type { NeonTeacher } from '../shared/neon'
import type { CachedAccess } from './offlineAccess'
import type { NotebookFocus } from './neon'
import { useQueryState } from './queryState'
import { useLanguage } from './useLanguage'
import { useLedger } from './useLedger'
import { useTransientRequestToast } from './useTransientRequestToast'

import { openStaffChanges, StaffLedgerContext } from './staffReplicaContext'

export function StaffReplicaProvider({
  neon,
  cached,
  notebookView,
  catalogOnly,
  focus,
  children,
}: {
  neon: { userId: string; teacher: NeonTeacher }
  cached?: CachedAccess
  notebookView: boolean
  catalogOnly: boolean
  focus?: NotebookFocus
  children: ReactNode
}) {
  const [started, setStarted] = useState(notebookView)
  // Every notebook scope includes the catalog. Keep the last scope across pages
  // that need only the course list or do not read notebook records.
  const [lastFocus, setLastFocus] = useState(focus)
  const requested = !notebookView || (catalogOnly && started) ? lastFocus : focus
  if (JSON.stringify(lastFocus) !== JSON.stringify(requested)) setLastFocus(requested)
  const ledger = useLedger(neon, cached?.offline ?? false, started || notebookView, requested)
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
    !ledger.offlinePendingCount &&
    !ledger.offlineExpired &&
    !ledger.invalidSnapshot
      ? ledger.error
      : ''
  const transient = useTransientRequestToast(ledger.loaded ? errorTitle : '')
  const persistentTitle = !transient && errorTitle ? errorMessage(errorTitle) : ''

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
    if (!persistentTitle) return
    const id = 'ledger-error'
    add({ id, title: persistentTitle, type: 'warning', timeout: 0 })
    return () => close(id)
  }, [add, close, persistentTitle])

  if (!started && (notebookView || ledger.offlinePendingCount > 0 || ledger.pending.length > 0))
    setStarted(true)
  useEffect(() => {
    if (cached?.offline && ledger.loaded && !ledger.offline) cached.reconnect()
  }, [cached, ledger.loaded, ledger.offline])
  return <StaffLedgerContext.Provider value={ledger}>{children}</StaffLedgerContext.Provider>
}
