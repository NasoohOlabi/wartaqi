import { useState, useSyncExternalStore, type MouseEvent } from 'react'
import { isAppleMobile, type InstallResult } from '@nasooholabi/sanad-core/pwa'
import { useLanguage } from './useLanguage'
import { install, installAvailability, subscribeInstall } from './installPrompt'
import './install.css'

const copy = {
  en: {
    install: 'Install Wartaq',
    opening: 'Opening install prompt…',
    close: 'Close install help',
    ios: 'In Safari, tap Share, then Add to Home Screen.',
    other: 'Open your browser menu and choose Install app or Add to Home screen, if available.',
    dismissed: 'Installation was dismissed. You can use your browser menu to install later.',
    accepted: 'Follow your browser’s instructions to finish installing.',
    completed: 'The app was installed or opened.',
    aborted: 'Installation was canceled or could not complete.',
    error: 'The install prompt could not open. Use your browser menu to install.',
  },
  ar: {
    install: 'تثبيت وارتق',
    opening: 'جارٍ فتح طلب التثبيت…',
    close: 'إغلاق إرشادات التثبيت',
    ios: 'في سفاري، اضغط على مشاركة، ثم إضافة إلى الشاشة الرئيسية.',
    other:
      'افتح قائمة المتصفح واختر تثبيت التطبيق أو إضافة إلى الشاشة الرئيسية، إن كان الخيار متاحًا.',
    dismissed: 'تم إغلاق طلب التثبيت. يمكنك استخدام قائمة المتصفح للتثبيت لاحقًا.',
    accepted: 'اتبع تعليمات المتصفح لإكمال التثبيت.',
    completed: 'تم تثبيت التطبيق أو فتحه.',
    aborted: 'تم إلغاء التثبيت أو تعذر إكماله.',
    error: 'تعذر فتح طلب التثبيت. استخدم قائمة المتصفح للتثبيت.',
  },
}

export function InstallApp() {
  const { language } = useLanguage()
  const text = copy[language]
  const availability = useSyncExternalStore(subscribeInstall, installAvailability)
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<Exclude<InstallResult, 'instructions' | 'ignored'> | null>(
    null,
  )
  const [busy, setBusy] = useState(false)

  if (availability === 'installed' || availability === 'checking') return null

  async function onInstall(event: MouseEvent<HTMLButtonElement>) {
    if (!event.nativeEvent.isTrusted || busy) return
    // Keep the native call inside the trusted click to preserve user activation.
    const result = install(event.nativeEvent)
    setBusy(true)
    setStatus(null)
    try {
      const outcome = await result
      if (outcome === 'ignored') return
      setOpen(outcome === 'instructions')
      setStatus(outcome === 'instructions' ? null : outcome)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="install-strip" aria-label={text.install}>
      <div className="install-strip-inner">
        <button
          type="button"
          className="install-button"
          disabled={busy}
          onClick={(event) => void onInstall(event)}
        >
          {busy ? text.opening : text.install}
        </button>
        {open && (
          <button type="button" className="install-close" onClick={() => setOpen(false)}>
            {text.close}
          </button>
        )}
      </div>
      {open && (
        <p className="install-guidance">{isAppleMobile(navigator) ? text.ios : text.other}</p>
      )}
      {status && (
        <p className="install-guidance" role="status">
          {text[status]}
        </p>
      )}
    </section>
  )
}
