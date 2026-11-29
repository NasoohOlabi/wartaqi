import { useEffect, useState } from 'react'
import { useLanguage } from './useLanguage'
import { appWasUpdated } from './pwa'

export function AppUpdatedToast() {
  const { language } = useLanguage()
  const [visible, setVisible] = useState(appWasUpdated)
  useEffect(() => {
    if (!visible) return
    const timeout = window.setTimeout(() => setVisible(false), 4000)
    return () => window.clearTimeout(timeout)
  }, [visible])

  if (!visible) return null
  return (
    <div className="status-toast" role="status">
      <span className="rounded-lg bg-[var(--dark-active,#004d57)] px-4 py-2.5 text-sm font-medium text-white shadow-lg">
        {language === 'ar' ? 'تم تحديث التطبيق' : 'App updated'}
      </span>
    </div>
  )
}
