import { Toast } from '@base-ui/react/toast'
import { CircleCheck, Info, TriangleAlert, X } from 'lucide-react'
import type { ReactNode } from 'react'
import { useLanguage } from './useLanguage'

// shadcn/ui's Base UI toaster, using the app's palette and CSP-compatible layout.
export function Toaster({ children }: { children: ReactNode }) {
  return (
    <Toast.Provider timeout={4000} limit={3}>
      {children}
      <ToastViewport />
    </Toast.Provider>
  )
}

function ToastViewport() {
  const { language } = useLanguage()
  const { toasts } = Toast.useToastManager()
  const close = language === 'ar' ? 'إخفاء الإشعار' : 'Dismiss notification'
  return (
    <Toast.Portal>
      <Toast.Viewport
        className="toast-viewport"
        data-slot="toast-viewport"
        dir={language === 'ar' ? 'rtl' : 'ltr'}
        aria-label={language === 'ar' ? 'الإشعارات' : 'Notifications'}
      >
        {toasts.map((toast) => {
          const Icon =
            toast.type === 'warning'
              ? TriangleAlert
              : toast.type === 'success' || toast.type === 'course-saved'
                ? CircleCheck
                : Info
          return (
            <Toast.Root key={toast.id} toast={toast} className="toast-item" data-slot="toast">
              <Toast.Content className="toast-content">
                <Icon className="toast-icon" size={18} aria-hidden="true" />
                <Toast.Title className="toast-title" data-slot="toast-title" />
                <Toast.Close
                  className="toast-close"
                  aria-hidden={false}
                  aria-label={close}
                  title={close}
                >
                  <X size={18} aria-hidden="true" />
                </Toast.Close>
                {toast.actionProps && <Toast.Action className="toast-action" />}
              </Toast.Content>
            </Toast.Root>
          )
        })}
      </Toast.Viewport>
    </Toast.Portal>
  )
}
