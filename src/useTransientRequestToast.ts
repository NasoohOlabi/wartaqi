import { Toast } from '@base-ui/react/toast'
import { useEffect, useRef } from 'react'
import { useLanguage } from './useLanguage'

export function isTransientRequestError(error: string) {
  return (
    error === 'The request failed. Please try again.' ||
    error === 'Another tab is saving this account. Wait and try again.'
  )
}

export function useTransientRequestToast(error: string) {
  const { add, close } = Toast.useToastManager()
  const { errorMessage } = useLanguage()
  const title = isTransientRequestError(error) ? errorMessage(error) : ''
  const previous = useRef('')
  useEffect(() => {
    if (previous.current === title) return
    previous.current = title
    if (!title) return
    // Close after four seconds even when the pointer or focus pauses toast timers.
    let timer: number
    const id = add({
      title,
      type: 'warning',
      timeout: 0,
      onClose: () => window.clearTimeout(timer),
    })
    timer = window.setTimeout(() => close(id), 4000)
  }, [add, close, title])
  return Boolean(title)
}
