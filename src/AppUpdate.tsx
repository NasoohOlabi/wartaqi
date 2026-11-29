import { useEffect, useEffectEvent } from 'react'
import { useLanguage } from './useLanguage'
import { appWasUpdated } from './pwa'
import { Toast } from '@base-ui/react/toast'

export function AppUpdatedToast() {
  const { language } = useLanguage()
  const { add } = Toast.useToastManager()
  const notifyUpdated = useEffectEvent(() => {
    add({
      id: 'app-updated',
      type: 'success',
      title: language === 'ar' ? 'تم تحديث التطبيق' : 'App updated',
    })
  })
  useEffect(() => {
    if (appWasUpdated) notifyUpdated()
  }, [])
  return null
}
