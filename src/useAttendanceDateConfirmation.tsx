import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import { today } from './queryState'
import { useLanguage } from './useLanguage'

type DateRequest = {
  date: string
  day: string
  resolve: (confirmed: boolean) => void
}

export function useAttendanceDateConfirmation(scope: string, date: string) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const titleId = useId()
  const descriptionId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const request = useRef<DateRequest | null>(null)
  const approved = useRef<{ date: string; day: string } | null>(null)
  const [pending, setPending] = useState<DateRequest | null>(null)

  const finish = useCallback((confirm: boolean) => {
    const active = request.current
    if (!active) return
    const confirmed = confirm && !document.hidden && active.day === today()
    if (confirmed) approved.current = { date: active.date, day: active.day }
    request.current = null
    dialog.current?.close()
    setPending(null)
    active.resolve(confirmed)
  }, [])

  useLayoutEffect(() => {
    function reset() {
      approved.current = null
      finish(false)
    }

    function onVisibilityChange() {
      if (document.hidden) reset()
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pagehide', reset)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', reset)
      reset()
    }
  }, [scope, date, finish])

  useLayoutEffect(() => {
    if (!pending || request.current !== pending) return
    dialog.current?.showModal()
    cancel.current?.focus()
    const timer = window.setInterval(() => {
      if (pending.day !== today()) finish(false)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [pending, finish])

  function confirmAttendanceDate(targetDate = date) {
    const day = today()
    if (request.current || document.hidden) return Promise.resolve(false)
    if (approved.current?.date === targetDate && approved.current.day === day)
      return Promise.resolve(true)
    approved.current = null
    if (targetDate === day) return Promise.resolve(true)
    return new Promise<boolean>((resolve) => {
      const active = { date: targetDate, day, resolve }
      request.current = active
      setPending(active)
    })
  }

  const attendanceDateDialog = (
    <dialog
      ref={dialog}
      role="alertdialog"
      aria-modal="true"
      className="grade-dialog rounded-xl"
      dir={ar ? 'rtl' : 'ltr'}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault()
        finish(false)
      }}
    >
      <h2 id={titleId} className="text-lg font-semibold">
        {ar ? 'تأكيد تاريخ الحضور' : 'Confirm attendance date'}
      </h2>
      {pending && (
        <p id={descriptionId} className="mt-2">
          {ar ? 'سيُعدّل الحضور لتاريخ ' : 'Attendance will change for '}
          <time className="font-semibold" dateTime={pending.date}>
            {new Intl.DateTimeFormat(ar ? 'ar-SY' : 'en-GB', {
              dateStyle: 'full',
              timeZone: 'UTC',
            }).format(new Date(`${pending.date}T00:00:00Z`))}
          </time>
          {'.'}
        </p>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button
          ref={cancel}
          type="button"
          className="secondary min-h-11"
          onClick={() => finish(false)}
        >
          {t('Cancel')}
        </button>
        <button type="button" className="primary min-h-11" onClick={() => finish(true)}>
          {ar ? 'المتابعة لهذا التاريخ' : 'Continue for this date'}
        </button>
      </div>
    </dialog>
  )

  return { confirmAttendanceDate, attendanceDateDialog }
}
