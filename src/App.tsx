import { lazy, Suspense, useEffect, useState } from 'react'
import { LanguageProvider } from './i18n'
import { useLanguage } from './useLanguage'
import { navigatePage, useQueryState } from './queryState'
import { HomePage } from './HomePage'
import { InstallApp } from './InstallApp'
import { AppUpdatedToast } from './AppUpdate'
import { WorkspaceLoading } from './WorkspaceLoading'
import { Toaster } from './Toast'
import { canReceiveDeploymentHints } from './pwa'
import { watchHomepageSession } from './sanadRealtimeHomepage'

const Workspace = lazy(() => import('./Workspace'))
const InvitationSignIn = lazy(() =>
  import('./InvitationSignIn').then(({ InvitationSignIn }) => ({ default: InvitationSignIn })),
)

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
      edit: ar ? 'اسم الدورة' : 'Course name',
      students: ar ? 'طلاب الدورة' : 'Course students',
      groups: ar ? 'المجموعات' : 'Groups',
      grades: ar ? 'الدرجات' : 'Grades',
      history: ar ? 'سجل الدورة' : 'Course history',
    }[query.courseView],
    settings: {
      accounts: ar ? 'الحسابات' : 'Accounts',
      students: ar ? 'الطلاب' : 'Students',
      teachers: query.rosterTeacher
        ? ar
          ? 'تعديل المعلم'
          : 'Edit teacher'
        : ar
          ? 'المعلمون'
          : 'Teachers',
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

function SkipText() {
  const { t } = useLanguage()
  return t('Skip to main content')
}
