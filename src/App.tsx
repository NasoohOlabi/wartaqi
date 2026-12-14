import { lazy, Suspense, useEffect, useState } from 'react'
import { z } from 'zod'
import { LanguageProvider } from './i18n'
import { useLanguage } from './useLanguage'
import { navigatePage, useQueryState } from './queryState'
import { HomePage } from './HomePage'
import { InstallApp } from './InstallApp'
import { AppUpdatedToast } from './AppUpdate'
import { WorkspaceLoading } from './WorkspaceLoading'
import { Toaster } from './Toast'
import { canReceiveDeploymentHints } from './pwa'
import { subscribeSessionChanges } from './sessionChange'
import { subscribeDeploymentHints } from './syncStream'

const Workspace = lazy(() => import('./Workspace'))
const InvitationSignIn = lazy(() =>
  import('./InvitationSignIn').then(({ InvitationSignIn }) => ({ default: InvitationSignIn })),
)
const homepageSessionSchema = z.object({ user: z.object({ id: z.string().min(1) }) })

export function App({ invitation }: { invitation?: { code: string | null; courseId?: string } }) {
  const [pendingInvitation, setPendingInvitation] = useState(invitation)
  return (
    <LanguageProvider>
      <Toaster>
        <div className="wartaq-site">
          <a className="skip-link" href="#main-content">
            <SkipText />
          </a>
          <InstallApp />
          <AppUpdatedToast />
          {pendingInvitation ? (
            <Suspense fallback={<InvitationLoading />}>
              <InvitationSignIn
                code={pendingInvitation.code}
                courseId={pendingInvitation.courseId}
                dismiss={() => {
                  navigatePage('app')
                  setPendingInvitation(undefined)
                }}
              />
            </Suspense>
          ) : (
            <AppContent />
          )}
        </div>
      </Toaster>
    </LanguageProvider>
  )
}

function InvitationLoading() {
  const { language } = useLanguage()
  return <WorkspaceLoading message={language === 'ar' ? 'جارٍ تسجيل الدخول…' : 'Signing you in…'} />
}

function workspaceTitle(query: ReturnType<typeof useQueryState>, ar: boolean) {
  const sections = {
    notebook: {
      dashboard: ar ? 'الرئيسية' : 'Dashboard',
      attendance: ar ? 'الحضور' : 'Attendance',
      roster: ar ? 'الطلاب' : 'Students',
      summary: ar ? 'ملخص الدورة' : 'Course summary',
      charts: ar ? 'المخططات' : 'Charts',
    }[query.tab],
    courses: {
      '': ar ? 'الدورات' : 'Courses',
      create: ar ? 'إنشاء دورة' : 'Create course',
      edit: ar ? 'تعديل الدورة' : 'Edit course',
      students: ar ? 'طلاب الدورة' : 'Course students',
      groups: ar ? 'المجموعات' : 'Groups',
      grades: ar ? 'الدرجات' : 'Grades',
      history: ar ? 'سجل الدورة' : 'Course history',
    }[query.courseView],
    settings: {
      accounts: ar ? 'الحسابات' : 'Accounts',
      students: ar ? 'الطلاب' : 'Students',
      hub: ar ? 'الإعدادات' : 'Settings',
      courses: ar ? 'الدورات' : 'Courses',
      'create-accounts': ar ? 'إنشاء حسابات' : 'Create accounts',
    }[query.settingsSection],
    administration: ar ? 'الإدارة' : 'Administration',
    student: ar ? 'معلومات الطالب' : 'Student information',
    'add-student': ar ? 'إضافة طالب' : 'Add student',
    'edit-student': ar ? 'تعديل الطالب' : 'Edit student',
    profile: ar ? 'إعدادات الملف الشخصي' : 'Profile settings',
    history: ar ? 'السجل' : 'History',
    telegram: ar ? 'تيليغرام' : 'Telegram',
    'invitation-message': ar ? 'رسالة الدعوة الخاصة' : 'Private invitation message',
    changes: ar ? 'تغييراتي' : 'My changes',
    messages: ar ? 'الرسائل' : 'Messages',
  }
  const title =
    query.view === 'settings' && query.account ? (ar ? 'الحساب' : 'Account') : sections[query.view]
  return `${title} · ${ar ? 'وارتق' : 'Wartaq'}`
}

function AppContent() {
  const { language, t } = useLanguage()
  const query = useQueryState()
  useEffect(() => {
    if (query.page === 'home' && canReceiveDeploymentHints()) return watchHomepageSession()
  }, [query.page])
  const ar = language === 'ar'
  const title =
    query.page === 'home'
      ? ar
        ? 'وارتق · دورة تلاوة القرآن'
        : 'Wartaq · Quran recitation course'
      : workspaceTitle(query, ar)
  useEffect(() => {
    document.title = title
  }, [title])
  if (query.page === 'home') return <HomePage onOpenApp={() => navigatePage('app')} />
  return (
    <Suspense fallback={<WorkspaceLoading message={t('Loading your session…')} />}>
      <Workspace goHome={() => navigatePage('home')} />
    </Suspense>
  )
}

function watchHomepageSession() {
  let release: (() => void) | undefined
  let userId: string | undefined
  let request: AbortController | undefined
  let timer: number | undefined
  const setUser = (next?: string) => {
    if (next === userId) return
    release?.()
    userId = next
    release = next ? subscribeDeploymentHints(next) : undefined
  }
  const checkSession = () => {
    request?.abort()
    if (!navigator.onLine || timer !== undefined) return
    timer = window.setTimeout(async () => {
      timer = undefined
      const current = new AbortController()
      request = current
      try {
        const response = await fetch('/api/auth/get-session?disableRefresh=true', {
          cache: 'no-store',
          signal: current.signal,
        })
        if (!response.ok && response.status !== 401 && response.status !== 403) return
        const data = homepageSessionSchema.safeParse(response.ok ? await response.json() : null)
        if (!current.signal.aborted) setUser(data.data?.user.id)
      } catch {
        // The next online or session-change event can retry.
      } finally {
        if (request === current) request = undefined
      }
    }, 0)
  }
  const sessionChanged = () => {
    setUser()
    checkSession()
  }
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) sessionChanged()
  }
  const stopSessionChanges = subscribeSessionChanges(sessionChanged)
  window.addEventListener('pageshow', onPageShow)
  window.addEventListener('online', checkSession)
  checkSession()
  return () => {
    window.clearTimeout(timer)
    request?.abort()
    release?.()
    stopSessionChanges()
    window.removeEventListener('pageshow', onPageShow)
    window.removeEventListener('online', checkSession)
  }
}

function SkipText() {
  const { t } = useLanguage()
  return t('Skip to main content')
}
