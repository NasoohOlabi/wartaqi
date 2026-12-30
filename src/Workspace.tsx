import { DirectionProvider } from '@base-ui/react/direction-provider'
import { getSortedRowModel } from '@tanstack/react-table'
import { AttendanceTotals } from './AttendanceTotals'
import { attendanceRate } from './attendanceRate'
import { RowActions } from './RowActions'
import { LevelInput } from './level'
import { formatLevel } from './levelFormat'
import { PhoneNumber } from './PhoneNumber'
import { StudentContactPhoneList } from './StudentContactPhones'
import { courseContacts, downloadContacts } from './courseContacts'
import { downloadRosterCsv, downloadRosterExcel, rosterRows } from './rosterExport'
import { TableHeader, TableToolbar } from './DataTable'
import { useDataTable, type TableColumn } from './useDataTable'
import { createStaffStudentSearch, createTextFilter } from './studentSearch'
import { useStudentSearchChoices } from './useStudentSearchChoices'
import {
  BookOpen,
  Cake,
  CalendarDays,
  ChevronRight,
  ClipboardCheck,
  Download,
  MapPin,
  MessageCircle,
  Pencil,
  RefreshCw,
  StickyNote,
  Table2,
  UserRound,
} from 'lucide-react'
import { useLanguage, type TranslationKey } from './useLanguage'
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { attendanceExitDuration, AttendanceRows } from './AttendanceRows'
import {
  AttendanceEnrollmentSearch,
  type AttendanceEnrollmentSearchState,
} from './AttendanceEnrollmentSearch'
import { useAttendanceEnrollment } from './useAttendanceEnrollment'
import { effectiveAttendance, type AttendanceRecord } from '../shared/effectiveAttendance'
import {
  attendanceScopeKey,
  projectEvents,
  normalizeStatus,
  normalizedNoteTags,
  statuses,
  type Attendance,
  type LedgerEvent,
  type Payload,
  type Status,
  type Student,
} from '../shared/ledger'
import {
  attendanceColumn,
  attendanceTableId,
  backToSettings,
  courseListBack,
  isAttendanceTab,
  navigateNotebook,
  navigateWorkspaceTab,
  openChildView,
  returnToParent,
  setQuery,
  setTableQuery,
  today,
  useAttendanceSortPreference,
  useRosterSearch,
  useCoursePreference,
  useQueryState,
  useTableQuery,
  whatsAppInbox,
} from './queryState'
import { AttendanceCharts } from './AttendanceCharts'
import { SummaryAbsences, SummaryInsights } from './SummaryInsights'
import { summarizeAttendance } from '../shared/summaryAnalytics'
import type { NotebookSummary } from './notebookSummary'
import { CourseReadiness } from './CourseReadiness'
import { courseAttendance, effectiveGradeResult } from '../shared/courseGrading'
import { NotebookDashboard, SessionDateStepper } from './NotebookDashboard'
import { WorkspaceNavigation } from './WorkspaceNavigation'
import { CopyViewLink } from './CopyViewLink'
import { SettingsHub } from './SettingsHub'
import type { SaveStudentProfile } from './useLedger'
import { StaffReplicaProvider } from './StaffReplica'
import { openStaffChanges, useStaffReplica } from './staffReplicaContext'
import type { CachedAccess } from './offlineAccess'
import { AdminReplicaProvider } from './useRoleReplica'
import { GradeSyncNotice } from './gradeSyncNotice'
import { NeonAuth } from './NeonAuth'
import type { NotebookFocus } from './neon'
import { WorkspaceLoading } from './WorkspaceLoading'
import { AdminConsole } from './AdminConsole'
import { InvitationMessageViewer } from './InvitationMessageViewer'
import { StudentAttendance } from './StudentAttendance'
import { StudentAttendanceCalendar } from './StudentAttendanceCalendar'
import { CoursePageHeader, Courses } from './Courses'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import type { Profile } from './ProfileMenu'
import { ProfileSettings } from './ProfileSettings'
import {
  teacherStudentUpdateSchema,
  type NeonRosterStudent,
  type NeonTeacher,
} from '../shared/neon'
import { OfflineAttendance } from './OfflineAttendance'
import { TelegramConversationsPage } from './TelegramConversationsPage'
import { StudentMessageButton } from './messaging/StudentMessageButton'
import { studentDisplayNames } from './studentDisplayName'
import { useAttendanceDateConfirmation } from './useAttendanceDateConfirmation'
import { isTransientRequestError } from './useTransientRequestToast'

const MessagesPage = lazy(() => import('./messaging/MessagesPage'))

type Projection = ReturnType<typeof projectEvents>
type Save = (payloads: Payload[]) => Promise<boolean>

const maximumBirthYear = new Date().getFullYear()

function administratorNotebookFocus(
  query: ReturnType<typeof useQueryState>,
): NotebookFocus | undefined {
  if (query.view === 'history' || (query.view === 'courses' && query.courseView === 'history'))
    return { kind: 'history', course: query.course, student: query.student, before: query.before }
  if (query.view === 'student' && query.student) return { kind: 'student', student: query.student }
  if (['settings', 'administration', 'add-student', 'edit-student', 'changes'].includes(query.view))
    return { kind: 'catalog' }
  if (query.view === 'courses') {
    return query.courseView === 'grades' && query.course
      ? { kind: 'summary', course: query.course }
      : { kind: 'catalog' }
  }
  if (query.view !== 'notebook') return
  if (query.tab === 'summary' || query.tab === 'charts' || (query.tab === 'roster' && query.course))
    return { kind: 'summary', course: query.course }
  if (query.tab === 'roster') return { kind: 'register' }
  return { kind: 'session', date: query.date, course: query.course }
}

export default function Workspace({ goHome }: { goHome: () => void }) {
  const query = useQueryState()
  const { language, t } = useLanguage()
  return (
    <NeonAuth onSignOut={goHome} phoneSignIn={query.phoneSignIn}>
      {(userId, account, signOut, profile, cached) => {
        const administrator = account.role === 'administrator'
        const messages = query.view === 'messages'
        const messageContent = messages ? (
          <Suspense fallback={<WorkspaceLoading message={t('Loading records…')} />}>
            <MessagesPage
              key={`${userId}:${account.role}:${account.id}`}
              userId={userId}
              role={account.role}
              canWrite={account.canWrite}
              profile={profile}
              signOut={signOut}
              cached={cached}
            />
          </Suspense>
        ) : null
        const liveOnly =
          query.view === 'profile' ||
          (administrator && ['invitation-message', 'telegram'].includes(query.view))
        const cachedLiveContent =
          cached && liveOnly ? (
            !cached.offline ? (
              <WorkspaceLoading message={t('Checking your access…')} />
            ) : (
              <div className="workspace">
                <WorkspaceNavigation
                  administrator={administrator}
                  student={account.role === 'student'}
                  offline
                  profile={profile}
                  leave={signOut}
                  back={query.view === 'telegram' ? backToSettings(language === 'ar') : undefined}
                />
                <main id="main-content" tabIndex={-1} className="workspace-main">
                  {query.view === 'telegram' && (
                    <WorkspaceBackButton {...backToSettings(language === 'ar')} />
                  )}
                  <p role="status">
                    {language === 'ar'
                      ? 'اتصل بوارتق لفتح هذه الصفحة.'
                      : 'Connect to Wartaq to open this page.'}
                  </p>
                  <button className="secondary" onClick={cached.reconnect}>
                    {t('Try again')}
                  </button>
                </main>
              </div>
            )
          ) : null
        const administratorSettings =
          administrator &&
          ['settings', 'administration', 'add-student', 'edit-student'].includes(query.view)
        const settingsHub = administrator && query.settingsHub
        const newStudentCourse =
          query.view === 'add-student' && query.courseView === 'students' ? query.course : ''
        const content = messageContent ?? cachedLiveContent ?? (
          <>
            {query.view !== 'student' && (
              <CopyViewLink
                key={`copy:${userId}:${account.role}:${account.id}`}
                attendanceAccountId={account.role === 'student' ? undefined : userId}
              />
            )}
            {!cached && query.view === 'telegram' && account.role === 'administrator' ? (
              <TelegramConversationsPage
                key={userId}
                userId={userId}
                profile={profile}
                signOut={signOut}
              />
            ) : !cached &&
              query.view === 'invitation-message' &&
              account.role === 'administrator' ? (
              <InvitationMessageViewer
                key={`${userId}:${query.inviteMessage}`}
                userId={userId}
                requestId={query.inviteMessage}
                profile={profile}
                signOut={signOut}
              />
            ) : !cached && query.view === 'profile' ? (
              <ProfileSettings
                key={userId}
                profile={profile}
                signOut={signOut}
                role={account.role}
              />
            ) : account.role === 'student' ? (
              <StudentAttendance
                key={`${userId}:${account.id}`}
                accountId={account.id}
                userId={userId}
                signOut={signOut}
                profile={profile}
                cached={cached}
              />
            ) : settingsHub ? (
              <AdministratorSettingsHub
                userId={userId}
                canWrite={account.canWrite}
                signOut={signOut}
                profile={profile}
                cached={cached}
              />
            ) : administratorSettings ? (
              <AdminConsole
                cached={cached}
                key={`${userId}:${account.id}:${query.view}:${query.settingsSection}`}
                userId={userId}
                canWrite={account.canWrite}
                signOut={signOut}
                profile={profile}
                initialCreateStudent={query.view === 'add-student'}
                courseId={newStudentCourse}
              />
            ) : (
              <Notebook
                key={`${userId}:${account.role}:${account.id}`}
                neon={{ userId, teacher: account }}
                leave={signOut}
                profile={profile}
                cached={cached}
              />
            )}
          </>
        )
        if (account.role === 'student') return content
        const staff = (
          <StaffReplicaProvider
            key={`${userId}:${account.role}:${account.id}`}
            neon={{ userId, teacher: account }}
            cached={cached}
            catalogOnly={settingsHub}
            notebookView={
              !messages &&
              !liveOnly &&
              (!administratorSettings ||
                settingsHub ||
                Boolean(newStudentCourse) ||
                (query.view === 'add-student' && query.settingsSection === 'hub'))
            }
            focus={administrator ? administratorNotebookFocus(query) : undefined}
          >
            {content}
          </StaffReplicaProvider>
        )
        return administrator ? (
          <AdminReplicaProvider
            key={`${userId}:${account.id}`}
            userId={userId}
            enabled={!settingsHub && !messages && !liveOnly}
          >
            <GradeSyncNotice userId={userId} confirmed={!cached} />
            {staff}
          </AdminReplicaProvider>
        ) : (
          staff
        )
      }}
    </NeonAuth>
  )
}

function AdministratorSettingsHub({
  userId,
  canWrite,
  signOut,
  profile,
  cached,
}: {
  userId: string
  canWrite: boolean
  signOut: () => void
  profile: Profile
  cached?: CachedAccess
}) {
  const { t, errorMessage } = useLanguage()
  const { course } = useQueryState()
  const ledger = useStaffReplica()
  const offline = Boolean(cached) || ledger.offline
  const preference = useCoursePreference(userId, ledger.loaded, ledger.courses)
  const selectedCourse =
    ledger.courses.find((item) => item.id === course) ??
    ledger.courses.find((item) => item.id === preference.defaultCourse) ??
    ledger.courses.find((item) => item.open) ??
    ledger.courses[0]
  const coursesLoaded = ledger.loaded && preference.ready

  return (
    <div className="workspace">
      <WorkspaceNavigation
        administrator
        defaultCourse={preference.defaultCourse}
        offline={offline}
        deferUpdate={Boolean(cached)}
        profile={
          ledger.offlinePendingCount > 0 ? { ...profile, openChanges: openStaffChanges } : profile
        }
        leave={signOut}
      />
      <main id="main-content" className="workspace-main" tabIndex={-1}>
        <SettingsHub
          userId={userId}
          offline={offline}
          courses={ledger.courses}
          selectedCourseId={selectedCourse?.id ?? ''}
          onSelectCourse={(id) => setQuery({ course: id })}
          canWrite={canWrite && !offline}
          coursesLoaded={coursesLoaded}
        />
        {ledger.error &&
          (!coursesLoaded ||
            !isTransientRequestError(ledger.error) ||
            ledger.invalidSnapshot ||
            ledger.offlinePendingCount > 0 ||
            ledger.pending.length > 0) && (
            <div className="space-y-2">
              <p role="alert">{errorMessage(ledger.error)}</p>
              <button
                className="secondary"
                disabled={ledger.busy}
                onClick={() => void ledger.refresh()}
              >
                {t('Try again')}
              </button>
            </div>
          )}
      </main>
    </div>
  )
}

function Notebook({
  leave,
  neon,
  profile,
  cached,
}: {
  cached?: CachedAccess
  neon: { userId: string; teacher: NeonTeacher }
  leave: () => void
  profile: Profile
}) {
  const { t, language, errorMessage } = useLanguage()
  const query = useQueryState()
  const { rosterQ, setRosterSearch } = useRosterSearch(query)
  const administrator = neon.teacher.role === 'administrator'
  const settingsHistory = query.view === 'history' && administrator
  const courseHistory = query.view === 'courses' && query.courseView === 'history' && administrator
  const history = settingsHistory || courseHistory
  const tab = history ? 'history' : query.tab
  const attendancePage = !history && isAttendanceTab(query.tab)
  const rosterPage = query.view === 'notebook' && tab === 'roster'
  const dashboardPage =
    tab === 'dashboard' &&
    (query.view === 'notebook' || (!administrator && query.view === 'student'))
  useEffect(() => {
    if (query.view === 'history') {
      if (!administrator) setQuery({ view: 'notebook', tab: '' })
      else if (new URLSearchParams(window.location.search).get('tab') === 'history')
        setQuery({ view: 'history', tab: '' })
    }
  }, [administrator, query.view])
  const [sessionMarks, setSessionMarks] = useState<Record<string, AttendanceMarks>>({})
  const sessionKey = `${query.courseScope}:${query.date}`
  const { confirmAttendanceDate, attendanceDateDialog } = useAttendanceDateConfirmation(
    `${neon.userId}:${query.view}:${tab}:${query.courseScope}:${query.courseView}:${query.student}:${query.before}`,
    query.date,
  )
  const attendanceSaves = useRef<Promise<void>>(Promise.resolve())
  const listOrigin = useRef<{ trigger: HTMLElement; top: number; search: string } | null>(null)
  const previousView = useRef(query.view)
  useEffect(() => {
    const origin = listOrigin.current
    if (origin && previousView.current === 'student' && query.view === 'notebook') {
      requestAnimationFrame(() => {
        if (origin.trigger.isConnected && window.location.search === origin.search) {
          origin.trigger.focus({ preventScroll: true })
          window.scrollTo(0, origin.top)
        }
      })
    }
    previousView.current = query.view
  }, [query.view])
  const openStudent = (studentId: string, trigger: HTMLElement) => {
    listOrigin.current = { trigger, top: window.scrollY, search: window.location.search }
    openChildView({ view: 'student', student: studentId, courseView: '', tab: query.tab })
  }
  const fromCourse = query.courseView === 'students' || query.courseView === 'grades'
  const studentParentTab = query.explicitTab ?? 'roster'
  const studentBackLabel = fromCourse
    ? query.courseView === 'grades'
      ? language === 'ar'
        ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u062f\u0631\u062c\u0627\u062a'
        : 'Back to grades'
      : language === 'ar'
        ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0637\u0644\u0627\u0628'
        : 'Back to students'
    : {
        dashboard:
          language === 'ar'
            ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0631\u0626\u064a\u0633\u064a\u0629'
            : 'Back to dashboard',
        roster:
          language === 'ar'
            ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0637\u0644\u0627\u0628'
            : 'Back to students',
        attendance:
          language === 'ar'
            ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u062d\u0636\u0648\u0631'
            : 'Back to attendance',
        summary:
          language === 'ar'
            ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0645\u0644\u062e\u0635'
            : 'Back to summary',
        charts: language === 'ar' ? 'العودة إلى المخططات' : 'Back to charts',
      }[studentParentTab]

  const returnToList = () => {
    returnToParent({
      view: fromCourse ? 'courses' : 'notebook',
      tab: fromCourse ? '' : studentParentTab,
      student: '',
    })
  }
  const ledger = useStaffReplica()
  const userId = neon.userId
  const access = ledger.snapshotTeacher ?? neon.teacher
  const studentSearchScope = JSON.stringify([userId, access.id, query.course])
  const canCacheOffline = Boolean(access?.canRead && access.canWrite)
  const reviewChanges = query.view === 'changes' && canCacheOffline
  const { refresh } = ledger
  const preference = useCoursePreference(neon.userId, ledger.loaded, ledger.courses)
  const baseProjection = useMemo(() => projectEvents(ledger.events), [ledger.events])
  const historyPage = ledger.focus?.kind === 'history' ? ledger.focus : undefined
  const selectedCourse = ledger.courses.find((course) => course.id === query.course)
  const closedCourse = selectedCourse?.open === false ? selectedCourse : undefined
  const selectedEnrollments = useMemo(
    () => ledger.enrollments.filter((entry) => entry.courseId === query.course),
    [ledger.enrollments, query.course],
  )
  const activeEnrollments = selectedEnrollments.filter((entry) => entry.active)
  const scopedProjection = useMemo(() => {
    if (historyPage)
      return { ...baseProjection, reversed: new Set(historyPage.reversedIds), invalidReversals: 0 }
    const selectedIds = new Set(selectedEnrollments.map((entry) => entry.id))
    const byId = new Map(baseProjection.events.map((event) => [event.id, event]))
    const events = baseProjection.events.filter((event) => {
      const target = event.payload.kind === 'reversal' ? byId.get(event.payload.targetId) : event
      return (
        !target ||
        target.payload.kind !== 'attendance' ||
        (query.course
          ? !!target.payload.enrollmentId && selectedIds.has(target.payload.enrollmentId)
          : !target.payload.enrollmentId)
      )
    })
    return projectEvents(events)
  }, [baseProjection, historyPage, selectedEnrollments, query.course])
  const courseStudents = useMemo(() => {
    if (!query.course) return ledger.roster
    const currentRoster = tab === 'dashboard' || tab === 'attendance' || tab === 'roster'
    const enrolledStudents = new Set(
      selectedEnrollments
        .filter((entry) => !currentRoster || entry.active)
        .map((entry) => entry.studentId),
    )
    return ledger.roster.filter((student) => enrolledStudents.has(student.studentId))
  }, [ledger.roster, query.course, selectedEnrollments, tab])
  const projected = { ...scopedProjection, students: courseStudents }
  const summary = ledger.focus?.kind === 'summary' ? ledger.focus.summary : undefined
  const pendingMarks = sessionMarks[sessionKey]
  const overviewAttendance = useMemo(() => {
    if (query.view === 'student') {
      const student = ledger.roster.find(({ studentId }) => studentId === query.student)
      if (!student) return []
      const membership = selectedEnrollments.find(({ studentId }) => studentId === query.student)
      let explicit: AttendanceRecord[] = baseProjection.attendance
      if (membership) {
        const prefix = `${query.courseScope}:`
        for (const [key, marks] of Object.entries(sessionMarks)) {
          if (key.startsWith(prefix) && marks[student.studentId]) {
            explicit = overlaySessionMarks(explicit, [membership], key.slice(prefix.length), marks)
          }
        }
      }
      return effectiveAttendance(
        explicit,
        ledger.enrollments,
        [student],
        (ledger.focus?.kind === 'student' ? ledger.focus.sessionDates : undefined) ??
          ledger.peerSessionDates,
      ).filter(({ value }) => value.studentId === student.studentId)
    }

    const roster = query.view === 'notebook' && tab === 'roster'
    const grades = query.view === 'courses' && query.courseView === 'grades'
    const overview = query.view === 'notebook' && (tab === 'summary' || tab === 'charts')
    if (!roster && !grades && !overview) return []
    const register = roster && !query.course
    const explicit = attendanceOverviewRecords(
      register ? baseProjection : scopedProjection,
      ledger.focus?.kind === 'register' && register ? ledger.focus.summary : summary,
    )
    const students = grades ? ledger.roster : courseStudents
    const studentIds = new Set(students.map(({ studentId }) => studentId))
    return effectiveAttendance(
      explicit,
      register ? ledger.enrollments : selectedEnrollments,
      students,
      ledger.peerSessionDates,
    ).filter(({ value }) => studentIds.has(value.studentId))
  }, [
    baseProjection,
    courseStudents,
    ledger.enrollments,
    ledger.focus,
    ledger.peerSessionDates,
    ledger.roster,
    query.course,
    query.courseScope,
    query.courseView,
    query.student,
    query.view,
    scopedProjection,
    selectedEnrollments,
    sessionMarks,
    summary,
    tab,
  ])
  const sessionAttendance = useMemo(() => {
    if (!dashboardPage && (query.view !== 'notebook' || tab !== 'attendance')) return []
    const dashboard = tab === 'dashboard'
    const explicit = dashboard
      ? scopedProjection.attendance
      : overlaySessionMarks(
          scopedProjection.attendance.filter(({ value }) => value.date === query.date),
          selectedEnrollments,
          query.date,
          pendingMarks,
        )
    const peerDates = ledger.peerSessionDates
    const days = new Set(
      dashboard
        ? [
            ...new Set([
              ...explicit.map(({ value }) => value.date),
              ...selectedEnrollments.flatMap(({ id }) => peerDates?.[id] ?? []),
            ]),
          ]
            .filter((day) => day <= query.date)
            .sort()
            .slice(-6)
        : [query.date],
    )
    return effectiveAttendance(
      explicit.filter(({ value }) => days.has(value.date)),
      selectedEnrollments,
      courseStudents,
      peerDates &&
        Object.fromEntries(
          selectedEnrollments.map(({ id }) => [
            id,
            (peerDates[id] ?? []).filter((day) => days.has(day)),
          ]),
        ),
    )
  }, [
    courseStudents,
    dashboardPage,
    ledger.peerSessionDates,
    pendingMarks,
    query.date,
    query.view,
    scopedProjection.attendance,
    selectedEnrollments,
    tab,
  ])
  const groups = [
    ...new Set(projected.students.map((student) => student.group).filter(Boolean)),
  ].sort()
  // Search stays outside this list so the Fuse index is not rebuilt on each query.
  const listedStudentId = query.view === 'student' && tab === 'roster' ? '' : query.student
  const listedStudents = useMemo(
    () =>
      courseStudents.filter(
        (student) =>
          (tab === 'attendance' || !listedStudentId || student.studentId === listedStudentId) &&
          (tab === 'attendance' || !query.group || student.group === query.group),
      ),
    [courseStudents, listedStudentId, query.group, tab],
  )
  const matchListedName = useMemo(
    () => createTextFilter(listedStudents, (student) => student.name),
    [listedStudents],
  )
  const students =
    tab === 'attendance' || tab === 'roster' ? listedStudents : matchListedName(query.q)
  const attendanceStudents = useMemo(
    () =>
      listedStudents.filter(
        (student) =>
          (!query.course ||
            ledger.courses.some((course) => course.id === query.course && course.open)) &&
          (query.course ||
            !ledger.enrollments.some((entry) => entry.studentId === student.studentId)),
      ),
    [ledger.courses, ledger.enrollments, listedStudents, query.course],
  )
  const sessionStudentIds = new Set(courseStudents.map((student) => student.studentId))
  const sessionCounts = { present: 0, absent: 0, excused: 0 } satisfies Record<Status, number>
  for (const { value } of sessionAttendance) {
    if (value.date === query.date && sessionStudentIds.has(value.studentId))
      sessionCounts[value.status]++
  }
  const markedToday = projected.attendance.filter(
    ({ value }) => value.date === query.date && sessionStudentIds.has(value.studentId),
  ).length
  const disabled =
    (ledger.busy && !ledger.offline) ||
    !!ledger.pending.length ||
    !!ledger.storageBlocked ||
    !ledger.loaded ||
    !access.canWrite ||
    ledger.invalidSnapshot ||
    ledger.offlineExpired ||
    (ledger.offline && !ledger.offlinePrepared)
  const attendanceEnrollment = useAttendanceEnrollment({
    userId,
    courseId: query.course,
    date: query.date,
    roster: ledger.roster,
    memberships: selectedEnrollments,
    enabled:
      administrator &&
      access.role === 'administrator' &&
      access.canRead &&
      access.canWrite &&
      query.view === 'notebook' &&
      tab === 'attendance' &&
      selectedCourse?.open === true &&
      !cached &&
      !ledger.offline &&
      ledger.loaded &&
      !ledger.invalidSnapshot &&
      !ledger.offlineExpired,
    disabled,
    confirmAttendanceDate,
    refreshAfterWrite: ledger.refreshAfterWrite,
  })
  async function markAttendance(studentId: string, status: Status | null, date = query.date) {
    const enrollment = activeEnrollments.find((entry) => entry.studentId === studentId)
    if (
      disabled ||
      !selectedCourse?.open ||
      !enrollment ||
      !ledger.roster.some((student) => student.studentId === studentId)
    )
      return false
    const markSessionKey = `${query.courseScope}:${date}`
    const mark = { status }
    const observed = sessionMarks[markSessionKey]?.[studentId]
      ? undefined
      : (scopedProjection.attendanceVersions.get(
          attendanceScopeKey({ studentId, enrollmentId: enrollment.id, date }),
        )?.event.id ?? null)
    setSessionMarks((previous) => ({
      ...previous,
      [markSessionKey]: { ...previous[markSessionKey], [studentId]: mark },
    }))
    // Keep local commits in tap order, including taps across sessions.
    const save = attendanceSaves.current.then(async () => {
      try {
        return await ledger.save(
          [{ kind: 'attendance', studentId, enrollmentId: enrollment.id, date, status }],
          observed,
        )
      } finally {
        setSessionMarks((previous) => {
          const marks = previous[markSessionKey]
          if (marks?.[studentId] !== mark) return previous
          const remaining = { ...marks }
          delete remaining[studentId]
          if (Object.keys(remaining).length) return { ...previous, [markSessionKey]: remaining }
          const sessions = { ...previous }
          delete sessions[markSessionKey]
          return sessions
        })
      }
    })
    attendanceSaves.current = save.then(
      () => undefined,
      () => undefined,
    )
    return save
  }
  const switchingSection =
    ledger.changingFocus && query.view === 'notebook' && !ledger.offlineExpired && !ledger.error
  if (!switchingSection && (!ledger.loaded || !preference.ready))
    return ledger.offlineExpired || ledger.error ? (
      <main id="main-content" tabIndex={-1} className="workspace-auth panel space-y-3">
        <p role="alert">
          {ledger.offlineExpired
            ? t('Offline access expired. Connect and sign in again.')
            : errorMessage(ledger.error)}
        </p>
        <button className="secondary" disabled={ledger.busy} onClick={() => void ledger.refresh()}>
          {t('Try again')}
        </button>
      </main>
    ) : (
      <WorkspaceLoading message={t('Loading records…')} />
    )
  const showCourseSwitcher =
    query.view === 'notebook' || query.view === 'student' || settingsHistory
  const changesBack = {
    label: language === 'ar' ? 'رجوع' : 'Back',
    onClick: () => returnToParent({ view: 'notebook' }),
  }
  const settingsBack = backToSettings(language === 'ar')
  const settingsCourses =
    administrator &&
    query.view === 'courses' &&
    !query.courseView &&
    query.settingsSection === 'courses'
  const back =
    query.view === 'student'
      ? { label: studentBackLabel, onClick: returnToList }
      : reviewChanges
        ? changesBack
        : administrator && query.view === 'courses' && query.courseView
          ? courseListBack(language === 'ar', {
              clearStudentFilters:
                !selectedCourse || query.courseView === 'create' || query.courseView === 'edit',
            })
          : settingsHistory || settingsCourses
            ? settingsBack
            : undefined
  const navigation = (
    <WorkspaceNavigation
      back={back}
      defaultCourse={preference.defaultCourse}
      courses={
        showCourseSwitcher
          ? ledger.courses.map((course) => ({
              id: course.id,
              name: course.name,
              closed: !course.open,
            }))
          : undefined
      }
      currentCourse={query.courseScope}
      chooseDefault={showCourseSwitcher ? preference.chooseDefault : undefined}
      courseName={ledger.courses.find((course) => course.id === query.course)?.name}
      administrator={administrator}
      offline={ledger.offline || cached?.offline}
      profile={
        canCacheOffline && ledger.offlinePendingCount > 0
          ? {
              ...profile,
              openChanges: () => {
                if (reviewChanges) return
                openStaffChanges()
              },
            }
          : profile
      }
      leave={leave}
      disabled={ledger.busy}
      deferUpdate={
        Boolean(cached) || Object.values(sessionMarks).some((marks) => Object.keys(marks).length)
      }
    />
  )
  if (switchingSection)
    return (
      <div className="workspace">
        {navigation}
        <main id="main-content" tabIndex={-1} className="workspace-main">
          <p role="status">{t('Loading records…')}</p>
        </main>
      </div>
    )
  const needsConnection = ['profile', 'invitation-message', 'telegram'].includes(query.view)
  const offlineNotice = ledger.offline && (
    <div
      role="status"
      className="mb-4 flex flex-wrap items-center gap-3 rounded-lg bg-amber-50 p-3 text-amber-900"
    >
      <span>
        {language === 'ar' ? '\u063a\u064a\u0631 \u0645\u062a\u0635\u0644' : 'Offline'}
        {ledger.offlinePendingCount > 0
          ? ` \u00b7 ${ledger.offlinePendingCount} ${language === 'ar' ? '\u062a\u063a\u064a\u064a\u0631\u0627\u062a \u0645\u0639\u0644\u0642\u0629' : 'pending changes'}`
          : ''}
      </span>
      <button className="secondary" disabled={ledger.busy} onClick={() => void refresh()}>
        {t('Try again')}
      </button>
      {ledger.offlinePendingCount > 0 && (
        <button className="secondary" onClick={openStaffChanges}>
          {language === 'ar' ? '\u062a\u063a\u064a\u064a\u0631\u0627\u062a\u064a' : 'My changes'}
        </button>
      )}
    </div>
  )
  if ((ledger.offline || cached) && needsConnection)
    return (
      <div className="workspace">
        {navigation}
        <main id="main-content" tabIndex={-1} className="workspace-main">
          {offlineNotice}
          <p>
            {language === 'ar'
              ? 'اتصل بوارتق لفتح هذه الصفحة.'
              : 'Connect to Wartaq to open this page.'}
          </p>
        </main>
      </div>
    )
  if (reviewChanges)
    return (
      <div className="workspace">
        {navigation}
        <main id="main-content" tabIndex={-1} className="workspace-main">
          <OfflineAttendance
            userId={neon.userId}
            syncChanges={refresh}
            syncing={ledger.busy}
            offline={ledger.offline}
            back={changesBack}
          />
        </main>
      </div>
    )
  const refreshButton = (className: string) => (
    <button
      className={className}
      aria-label={t('Refresh')}
      title={t('Refresh')}
      disabled={ledger.busy}
      onClick={() => void refresh()}
    >
      <RefreshCw size={20} strokeWidth={1.6} aria-hidden="true" focusable="false" />
    </button>
  )
  return (
    <div className={`workspace${rosterPage && rosterQ.trim() ? ' roster-search-active' : ''}`}>
      {navigation}
      {attendanceDateDialog}
      <main id="main-content" tabIndex={-1} className="workspace-main">
        {offlineNotice}
        {settingsHistory && (
          <WorkspacePageHeader
            title={t('History & corrections')}
            parent={<WorkspaceBackButton {...settingsBack} />}
          />
        )}
        {courseHistory && selectedCourse && (
          <CoursePageHeader course={selectedCourse} ar={language === 'ar'} current="history" />
        )}
        {!history && !attendancePage && query.view !== 'courses' && query.view !== 'student' && (
          <WorkspacePageHeader
            title={t('Attendance & notes')}
            actions={
              <>
                {rosterPage && refreshButton('icon-button')}
                <div className="workspace-count">
                  <strong>{projected.students.length}</strong>
                  <span>{t('Students')}</span>
                </div>
              </>
            }
          />
        )}
        {(query.view !== 'courses' || courseHistory) && query.course && closedCourse && (
          <p role="status">
            <strong dir="auto">{closedCourse.name}</strong>{' '}
            {language === 'ar'
              ? 'الدورة مغلقة. لا يمكن تسجيل حضور جديد.'
              : 'This course is closed. New attendance is disabled.'}
          </p>
        )}
        <div
          className="workspace-student-filters mb-6 flex flex-wrap items-end gap-3"
          hidden={
            tab === 'dashboard' ||
            attendancePage ||
            (query.view === 'courses' && (!courseHistory || !selectedCourse)) ||
            query.view === 'student'
          }
        >
          <label className="grow">
            {t('Find a student')}
            <input
              type="search"
              value={rosterPage ? rosterQ : query.q}
              onChange={(event) =>
                rosterPage
                  ? setRosterSearch(event.target.value)
                  : setQuery({ q: event.target.value })
              }
              dir="auto"
              enterKeyHint="search"
              placeholder={
                rosterPage
                  ? language === 'ar'
                    ? 'الاسم، الهاتف، الموقع'
                    : 'Name, phone or location'
                  : t('Name / اسم الطالب')
              }
            />
          </label>
          <label>
            {t('Group')}
            <select
              value={query.group}
              onChange={(event) => setQuery({ group: event.target.value })}
            >
              <option value="">{t('All groups')}</option>
              {groups.map((group) => (
                <option key={group} value={group}>
                  {formatLevel(group)}
                </option>
              ))}
            </select>
          </label>
          {query.student && (
            <button className="secondary" onClick={() => setQuery({ student: '' }, true)}>
              {t('All my students')}
            </button>
          )}
          {refreshButton(rosterPage ? 'icon-button roster-search-refresh' : 'icon-button')}
        </div>
        {ledger.storageBlocked && (
          <p role="alert" className="mb-4 rounded-lg bg-red-50 p-4 text-red-800">
            {errorMessage(ledger.storageBlocked)}
          </p>
        )}
        {ledger.error && (ledger.pending.length > 0 || ledger.invalidSnapshot) && (
          <p role="alert" className="mb-4 rounded-lg bg-red-50 p-4 text-red-800">
            {errorMessage(ledger.error)}
          </p>
        )}
        {projected.conflicts > 0 && (
          <p role="alert" className="mb-4 text-red-800">
            {language === 'ar'
              ? `تم اكتشاف ${projected.conflicts} معرّفات مكررة متعارضة. اطلب من المسؤول فحص الجدول.`
              : `${projected.conflicts} conflicting duplicate IDs detected. Ask the manager to inspect the records.`}
          </p>
        )}
        {(ledger.invalid > 0 || projected.invalidReversals > 0) && (
          <p role="status" className="mb-4 text-amber-800">
            {language === 'ar'
              ? `تم تجاوز ${ledger.invalid} صفوف غير صالحة و${projected.invalidReversals} تصحيحات غير صالحة. اطلب من المسؤول فحص الجدول.`
              : `${ledger.invalid} invalid rows and ${projected.invalidReversals} invalid corrections were skipped. Ask the manager to inspect the records.`}
          </p>
        )}
        {ledger.pending.length > 0 && (
          <div className="panel mb-4 space-y-3">
            <h2 className="font-semibold">
              {language === 'ar'
                ? `${ledger.pending.length} سجلات بانتظار التأكيد`
                : `${ledger.pending.length} records awaiting confirmation`}
            </h2>
            <p className="muted">
              {t('Retry reuses the original IDs, so each record is counted once.')}
            </p>
            <div className="flex flex-wrap gap-3">
              <button
                disabled={ledger.busy || !!ledger.storageBlocked || !neon.teacher.canWrite}
                className="primary"
                onClick={() => void ledger.retry()}
              >
                {t('Retry pending batch')}
              </button>
              <button
                disabled={ledger.busy}
                className="secondary"
                onClick={() => void ledger.discard()}
              >
                {t('Discard pending retry')}
              </button>
            </div>
          </div>
        )}
        {query.view === 'courses' && administrator && (!courseHistory || !selectedCourse) && (
          <Courses
            canWrite={access.canWrite}
            cached={
              cached ??
              (ledger.offline ? { offline: true, reconnect: () => void refresh() } : undefined)
            }
            userId={neon.userId}
            courses={ledger.courses}
            enrollments={ledger.enrollments}
            gradeEnrollments={ledger.enrollments.filter((entry) =>
              ledger.roster.some((student) => student.studentId === entry.studentId),
            )}
            attendance={overviewAttendance}
            refreshAfterWrite={ledger.refreshAfterWrite}
            defaultCourse={preference.defaultCourse}
            chooseDefault={preference.chooseDefault}
          />
        )}
        {query.view === 'student' && (
          <StudentDetails
            key={query.student}
            student={ledger.roster.find((student) => student.studentId === query.student)}
            projectedNotes={baseProjection.notes}
            allAttendance={overviewAttendance}
            courses={ledger.courses}
            enrollments={ledger.enrollments}
            courseId={query.course}
            refresh={ledger.refresh}
            busy={ledger.busy}
            canWrite={!disabled}
            canMessage={!cached && access.canWrite}
            offline={ledger.offline}
            save={ledger.save}
            saveStudentProfile={ledger.saveStudentProfile}
            date={query.date}
            calendarDate={query.explicitDate ?? (tab === 'attendance' ? query.date : undefined)}
            onMarkCalendar={access.canWrite ? markAttendance : undefined}
            administrator={administrator}
            userId={userId}
            onBack={returnToList}
            backLabel={studentBackLabel}
          />
        )}
        <div
          hidden={
            (query.view === 'courses' && !courseHistory) ||
            query.view === 'student' ||
            (courseHistory && !selectedCourse)
          }
          className={tab === 'attendance' ? 'workspace-content' : ''}
        >
          <fieldset
            disabled={disabled && (tab === 'roster' || tab === 'history')}
            className="min-w-0"
          >
            {dashboardPage && (
              <NotebookDashboard
                key={studentSearchScope}
                projected={{ students: courseStudents, attendance: sessionAttendance }}
                marked={markedToday}
                date={query.date}
                canAdd={administrator && !ledger.offline}
                canRecord={!disabled && selectedCourse?.open === true}
                whatsAppCourse={
                  !cached && !ledger.offline && !disabled && selectedCourse?.open
                    ? selectedCourse.id
                    : undefined
                }
                onStudent={openStudent}
                active={query.view === 'notebook'}
                teacher={
                  !administrator && access.canRead
                    ? {
                        searchScope: studentSearchScope,
                        canWrite: !disabled,
                        saveError:
                          ledger.error || ledger.storageBlocked
                            ? errorMessage(ledger.error || ledger.storageBlocked)
                            : '',
                        save: ledger.save,
                      }
                    : undefined
                }
                onAttendance={(unmarked = false) =>
                  navigateNotebook('attendance', query.courseScope || '', {
                    date: query.date,
                    student: '',
                    q: '',
                    group: '',
                    unmarked: '',
                    registration: unmarked ? 'unmarked' : '',
                  })
                }
                onAdd={() => openChildView({ view: 'add-student', courseView: '', student: '' })}
              >
                {administrator && selectedCourse && (
                  <CourseReadiness
                    course={selectedCourse}
                    enrollments={selectedEnrollments}
                    students={ledger.roster}
                    attendance={scopedProjection.attendance}
                    recordedEnrollmentIds={
                      ledger.focus?.kind === 'session'
                        ? ledger.focus.recordedEnrollmentIds
                        : undefined
                    }
                    onGrades={() => navigateWorkspaceTab({ view: 'courses', courseView: 'grades' })}
                  />
                )}
              </NotebookDashboard>
            )}
            {attendancePage && (
              <nav
                className="attendance-siblings"
                aria-label={
                  language === 'ar'
                    ? '\u0635\u0641\u062d\u0627\u062a \u0627\u0644\u062d\u0636\u0648\u0631'
                    : 'Attendance pages'
                }
              >
                <button
                  type="button"
                  aria-current={tab === 'attendance' ? 'page' : undefined}
                  onClick={() => {
                    if (tab !== 'attendance') returnToParent({ tab: 'attendance' })
                  }}
                >
                  {language === 'ar' ? '\u0627\u0644\u062c\u0644\u0633\u0629' : 'Session'}
                </button>
                <button
                  type="button"
                  aria-label={t('Summary')}
                  aria-current={tab === 'summary' ? 'page' : undefined}
                  onClick={() => {
                    if (tab === 'attendance') openChildView({ tab: 'summary' })
                    else if (tab !== 'summary') setQuery({ tab: 'summary' })
                  }}
                >
                  {language === 'ar'
                    ? '\u0645\u0644\u062e\u0635 \u0627\u0644\u062f\u0648\u0631\u0629'
                    : 'Course summary'}
                </button>
                <button
                  type="button"
                  aria-current={tab === 'charts' ? 'page' : undefined}
                  onClick={() => {
                    if (tab === 'attendance') openChildView({ tab: 'charts' })
                    else if (tab !== 'charts') setQuery({ tab: 'charts' })
                  }}
                >
                  {t('Charts')}
                </button>
              </nav>
            )}
            {tab === 'attendance' && (!query.course || closedCourse) && (
              <section className="panel">
                <h1 className="sr-only">{t('Attendance')}</h1>
                <p>
                  {language === 'ar'
                    ? '\u0627\u062e\u062a\u0631 \u062f\u0648\u0631\u0629 \u0645\u0641\u062a\u0648\u062d\u0629 \u0644\u062a\u0633\u062c\u064a\u0644 \u0627\u0644\u062d\u0636\u0648\u0631.'
                    : 'Choose an open course to take attendance.'}
                </p>
                <button
                  className="primary mt-4"
                  onClick={() =>
                    neon.teacher.role === 'administrator' && !ledger.offline
                      ? navigateWorkspaceTab({ view: 'courses', courseView: '', q: '', tab: '' })
                      : navigateNotebook('dashboard', preference.defaultCourse)
                  }
                >
                  {neon.teacher.role === 'administrator' && !ledger.offline
                    ? language === 'ar'
                      ? '\u0627\u0644\u062f\u0648\u0631\u0627\u062a'
                      : 'Go to courses'
                    : language === 'ar'
                      ? '\u0644\u0648\u062d\u0629 \u0627\u0644\u0631\u0626\u064a\u0633\u064a\u0629'
                      : 'Dashboard'}
                </button>
              </section>
            )}
            {tab === 'attendance' && query.course && !closedCourse && (
              <AttendanceView
                key={query.course}
                userId={userId}
                searchScope={studentSearchScope}
                pendingMarks={pendingMarks ?? {}}
                onMark={markAttendance}
                enrollmentSearch={attendanceEnrollment}
                confirmAttendanceDate={confirmAttendanceDate}
                enrollments={activeEnrollments}
                courseSelected={!!query.course}
                courseName={selectedCourse?.name}
                students={attendanceStudents}
                projected={projected}
                effectiveMarks={sessionAttendance}
                disabled={disabled}
                date={query.date}
                onOpenStudent={openStudent}
              />
            )}
            {tab === 'roster' && (
              <RosterView
                students={students}
                searchScope={studentSearchScope}
                searchQuery={rosterQ}
                exportStudents={courseStudents}
                selectedCourse={selectedCourse}
                courseSelected={!!query.course}
                enrollments={selectedEnrollments}
                courses={ledger.courses}
                allEnrollments={ledger.enrollments}
                attendance={overviewAttendance}
                onOpenStudent={openStudent}
              />
            )}
            {tab === 'summary' && (
              <Summary
                key={query.course}
                courseId={query.course}
                scope={
                  selectedCourse?.name ||
                  (language === 'ar' ? 'السجل السابق / بلا دورة' : 'Previous / no course')
                }
                students={projected.students}
                notes={projected.notes}
                noteCounts={summary?.noteCounts}
                records={overviewAttendance}
                activeEnrollments={activeEnrollments}
                onOpenStudent={openStudent}
              />
            )}
            {tab === 'charts' && query.view === 'notebook' && (
              <AttendanceCharts
                key={query.course}
                students={projected.students}
                attendance={overviewAttendance}
                courseTeachers={
                  query.course
                    ? new Map(
                        selectedEnrollments.flatMap(({ studentId, teacherId, teacherName }) =>
                          teacherId
                            ? [[studentId, { id: teacherId, name: teacherName ?? '' }] as const]
                            : [],
                        ),
                      )
                    : undefined
                }
                courseLevels={
                  query.course
                    ? new Map(selectedEnrollments.map(({ studentId, level }) => [studentId, level]))
                    : undefined
                }
                scope={
                  selectedCourse?.name ||
                  (language === 'ar' ? 'السجل السابق / بلا دورة' : 'Previous / no course')
                }
              />
            )}
            {tab === 'history' && (
              <History
                key={query.course}
                projected={projected}
                students={students}
                save={ledger.save}
                confirmAttendanceDate={confirmAttendanceDate}
                showHeading={!settingsHistory}
                page={historyPage}
              />
            )}
          </fieldset>
          {tab === 'attendance' && query.course && !closedCourse && (
            <aside className="workspace-context" aria-label={t('Summary')}>
              <section className="panel">
                <h2>{t('Summary')}</h2>
                <div className="workspace-metrics">
                  <div>
                    <strong>{courseStudents.length}</strong>
                    <span>{t('Students')}</span>
                  </div>
                  <div>
                    <strong>{markedToday}</strong>
                    <span>{language === 'ar' ? 'تم تسجيل الحضور' : 'Marked on this date'}</span>
                  </div>
                  {statuses.map((status) => (
                    <div key={status}>
                      <strong>{sessionCounts[status]}</strong>
                      <span>{t(status).replace(/^./, (initial) => initial.toUpperCase())}</span>
                    </div>
                  ))}
                </div>
              </section>
            </aside>
          )}
        </div>
      </main>
    </div>
  )
}

function StudentDetails({
  student,
  projectedNotes,
  allAttendance,
  courses,
  enrollments,
  courseId,
  refresh,
  busy,
  canWrite,
  canMessage,
  offline,
  save,
  saveStudentProfile,
  date,
  calendarDate,
  onMarkCalendar,
  administrator,
  userId,
  onBack,
  backLabel,
}: {
  userId?: string
  onBack: () => void
  backLabel: string
  student: import('../shared/neon').NeonRosterStudent | undefined
  projectedNotes: Projection['notes']
  allAttendance: AttendanceRecord[]
  courses: import('../shared/neon').Course[]
  enrollments: import('../shared/neon').Enrollment[]
  courseId: string
  refresh?: () => Promise<boolean>
  busy: boolean
  canWrite: boolean
  canMessage: boolean
  offline: boolean
  save: Save
  saveStudentProfile: SaveStudentProfile
  date: string
  calendarDate?: string
  onMarkCalendar?: (studentId: string, status: Status | null, date: string) => Promise<boolean>
  administrator: boolean
}) {
  const { t, language } = useLanguage()
  const ar = language === 'ar'
  const [editing, setEditing] = useState(false)
  const [note, setNote] = useState('')
  const [tags, setTags] = useState('')
  const [noteEditor, setNoteEditor] = useState<{ date: string; inOverview: boolean } | null>(null)
  const [saving, setSaving] = useState(false)
  const memberships = enrollments.filter((entry) => entry.studentId === student?.studentId)
  const courseMembership = memberships.find((entry) => entry.courseId === courseId)
  const detailRecords = allAttendance.filter(
    ({ value }) => !courseId || (!!courseMembership && value.enrollmentId === courseMembership.id),
  )
  const attendanceCourseName = (enrollmentId: string | undefined) => {
    const membership = enrollments.find((entry) => entry.id === enrollmentId)
    return (
      courses.find((course) => course.id === membership?.courseId)?.name ??
      (ar ? 'بلا دورة' : 'No course')
    )
  }
  const detailTable = useDataTable('student-history', detailRecords, [
    {
      id: 'date',
      filterMode: 'literal',
      label: ar ? 'التاريخ' : 'Date',
      value: (row) => row.value.date,
    },
    {
      id: 'course',
      label: ar ? 'الدورة' : 'Course',
      value: (row) => attendanceCourseName(row.value.enrollmentId),
    },
    {
      id: 'status',
      choices: [t('present'), t('absent'), t('excused')],
      label: ar ? 'الحالة' : 'Status',
      value: (row) => t(row.value.status),
    },
  ])
  const [historyView, setHistoryView] = useState<'calendar' | 'table'>()
  const historyViewControl = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (historyView) historyViewControl.current?.focus({ preventScroll: true })
  }, [historyView])
  const [historyDisclosure, setHistoryDisclosure] = useState<{ courseId: string; open: boolean }>()
  const tableState = detailTable.table.getState()
  const showTable = historyView
    ? historyView === 'table'
    : !!(tableState.sorting.length || tableState.columnFilters.length)
  if (!student)
    return (
      <section className="panel">
        <p>{ar ? 'الطالب غير متاح' : 'Student unavailable'}</p>
        <WorkspaceBackButton label={backLabel} onClick={onBack} />
      </section>
    )
  const counts = { present: 0, absent: 0, excused: 0 }
  for (const { value } of detailRecords) counts[value.status]++
  const sessionRecords = detailRecords.filter(({ value }) => value.date === date)
  const notes = projectedNotes.filter(({ value }) => value.studentId === student.studentId)
  const suggestedTags = noteEditor
    ? enteredNoteTags(projectedNotes.flatMap(({ value }) => value.tags).join(', ')).sort((a, b) =>
        a.localeCompare(b, language),
      )
    : []
  const selectedTags = enteredNoteTags(tags)
  const selectedCourse = courses.find((course) => course.id === courseId)
  const historyOpen =
    historyDisclosure?.courseId === courseId
      ? historyDisclosure.open
      : selectedCourse?.open === true
  const activeCourses = courses.filter((course) =>
    memberships.some((entry) => entry.courseId === course.id && entry.active),
  )
  const followUpCourse =
    (selectedCourse?.open && courseMembership?.active && selectedCourse.id) ||
    activeCourses.find((course) => course.open)?.id
  const eligible = !courseId
    ? !memberships.length
    : courseMembership?.active && selectedCourse?.open
  const sessionStatus = sessionRecords[0]?.value.status
  const editInSettings = administrator && !offline
  const editLabel = ar ? 'تعديل الطالب' : 'Edit student'
  const historyLabel = ar ? 'سجل الحضور' : 'Attendance history'
  const takeAttendanceLabel = ar ? 'تسجيل الحضور' : 'Take attendance'
  const addTodayNoteLabel = ar ? 'إضافة ملاحظة لليوم' : 'Add a note for today'
  const showTableLabel = ar ? 'عرض الجدول' : 'Show table'
  const showCalendarLabel = ar ? 'عرض التقويم' : 'Show calendar'
  const noteForm = noteEditor && (
    <form
      className="role-editor mt-3"
      onSubmit={async (event) => {
        event.preventDefault()
        if (!canWrite || saving || !note.trim()) return
        setSaving(true)
        if (
          await save([
            {
              kind: 'note',
              studentId: student.studentId,
              date: noteEditor.date,
              tags: normalizedNoteTags(tags),
              text: note,
            },
          ])
        ) {
          setNote('')
          setTags('')
          setNoteEditor(null)
        }
        setSaving(false)
      }}
    >
      <p className="muted">
        {ar ? 'تاريخ الملاحظة' : 'Note date'}{' '}
        <time dateTime={noteEditor.date}>{noteEditor.date}</time>
      </p>
      <label>
        {t('Note')}
        <textarea
          autoFocus
          required
          maxLength={10000}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </label>
      <label>
        {t('Tags, separated by commas')}
        <input value={tags} onChange={(event) => setTags(event.target.value)} />
      </label>
      {!!suggestedTags.length && (
        <div className="mt-2 mb-3 flex flex-wrap gap-2">
          {suggestedTags.map((tag) => {
            const selected = selectedTags.includes(tag)
            return (
              <button
                key={tag}
                type="button"
                className={`${selected ? 'primary' : 'secondary'} min-w-11 max-w-full rounded-full px-3 text-sm`}
                aria-label={ar ? `تبديل الوسم ${tag}` : `Toggle tag ${tag}`}
                aria-pressed={selected}
                onClick={() =>
                  setTags(
                    (selected
                      ? selectedTags.filter((value) => value !== tag)
                      : [...selectedTags, tag]
                    ).join(', '),
                  )
                }
              >
                <bdi>{tag}</bdi>
              </button>
            )
          })}
        </div>
      )}
      <button className="primary" disabled={!canWrite || saving || !note.trim()}>
        {t('Save note')}
      </button>
      <button
        type="button"
        className="secondary"
        disabled={saving}
        onClick={() => setNoteEditor(null)}
      >
        {t('Cancel')}
      </button>
    </form>
  )
  return (
    <div className="student-details">
      <section className="panel student-details-overview" aria-labelledby="student-details-title">
        <WorkspacePageHeader
          parent={<WorkspaceBackButton label={backLabel} onClick={onBack} />}
          title={
            <span id="student-details-title">
              {ar
                ? '\u0645\u0639\u0644\u0648\u0645\u0627\u062a \u0627\u0644\u0637\u0627\u0644\u0628'
                : 'Student information'}
            </span>
          }
          actions={
            <>
              {userId && canMessage && !offline && (
                <StudentMessageButton
                  key={`${userId}:${student.studentId}`}
                  userId={userId}
                  studentId={student.studentId}
                />
              )}
              {(editInSettings || (userId && canWrite && !editing)) && (
                <button
                  className="icon-button"
                  aria-label={editLabel}
                  title={editLabel}
                  onClick={() => {
                    if (editInSettings)
                      openChildView({
                        view: 'edit-student',
                        student: student.studentId,
                        account: '',
                      })
                    else setEditing(true)
                  }}
                >
                  <Pencil size={20} aria-hidden="true" />
                </button>
              )}
              {refresh && (
                <button
                  className="icon-button"
                  aria-label={t('Refresh')}
                  title={t('Refresh')}
                  disabled={busy}
                  onClick={() => void refresh()}
                >
                  <RefreshCw size={20} aria-hidden="true" />
                </button>
              )}
              {canWrite && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={addTodayNoteLabel}
                  title={addTodayNoteLabel}
                  disabled={saving}
                  onClick={() => setNoteEditor({ date: today(), inOverview: true })}
                >
                  <StickyNote size={20} aria-hidden="true" />
                </button>
              )}
            </>
          }
        />
        {selectedCourse && !courseMembership?.active && (
          <p className="student-course-warning" role="status">
            {ar ? 'الطالب غير مسجل في الدورة' : 'Student is not enrolled in'}{' '}
            <bdi>{selectedCourse.name}</bdi>
          </p>
        )}
        {userId && editing && (
          <TeacherStudentForm
            key={student.studentId}
            student={student}
            disabled={!canWrite}
            saveStudentProfile={saveStudentProfile}
            cancel={() => setEditing(false)}
          />
        )}
        <div className="student-detail-profile">
          <div className="student-detail-top">
            <strong className="student-detail-name">
              <bdi>
                {student.firstName
                  ? [student.firstName, student.lastName].filter(Boolean).join(' ')
                  : student.name}
              </bdi>
            </strong>
            <span className="student-detail-level">
              {ar ? 'المستوى' : 'Level'}{' '}
              <bdi>
                {formatLevel(courseId ? (courseMembership?.level ?? '') : student.group) ||
                  '\u2014'}
              </bdi>
            </span>
            <div className="student-detail-courses">
              <h2 className="sr-only">{ar ? 'الدورات' : 'Courses'}</h2>
              {activeCourses.length ? (
                <ul>
                  {activeCourses.map((course) => (
                    <li key={course.id}>
                      {administrator ? (
                        <a
                          className="course-name-link"
                          href={`?${new URLSearchParams({ page: 'app', view: 'courses', course: course.id, courseView: 'students' })}`}
                          onClick={(event) => {
                            event.preventDefault()
                            setQuery(
                              {
                                view: 'courses',
                                course: course.id,
                                courseView: 'students',
                                student: '',
                              },
                              true,
                            )
                          }}
                        >
                          <bdi>{course.name}</bdi>
                        </a>
                      ) : (
                        <bdi>{course.name}</bdi>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">{ar ? 'لا يوجد' : 'None'}</p>
              )}
            </div>
          </div>
          <div className="student-detail-meta">
            <div className="student-detail-primary-contact">
              <span className="sr-only">
                {ar ? '\u0631\u0642\u0645 \u0627\u0644\u0647\u0627\u062a\u0641' : 'Phone'}:{' '}
              </span>
              {student.whatsapp ? (
                <>
                  <PhoneNumber value={student.whatsapp} part="dial" />
                  <PhoneNumber value={student.whatsapp} part="whatsapp" />
                </>
              ) : ar ? (
                '\u063a\u064a\u0631 \u0645\u062a\u0648\u0641\u0631'
              ) : (
                'Not provided'
              )}
            </div>
            {student.location && (
              <span className="student-detail-meta-item">
                <MapPin size={14} aria-hidden="true" />
                <span className="sr-only">
                  {ar ? '\u0627\u0644\u0645\u0646\u0637\u0642\u0629' : 'Location'}:{' '}
                </span>
                <bdi>{student.location}</bdi>
              </span>
            )}
            {student.fatherName && (
              <span className="student-detail-meta-item">
                {ar ? 'اسم الأب' : 'Father’s name'} <bdi>{student.fatherName}</bdi>
              </span>
            )}
            {student.birthYear != null && (
              <span className="student-detail-meta-item">
                <Cake size={14} aria-hidden="true" />
                <span className="sr-only">
                  {ar
                    ? '\u0633\u0646\u0629 \u0627\u0644\u0645\u064a\u0644\u0627\u062f'
                    : 'Birth year'}
                  :{' '}
                </span>
                <bdi>{student.birthYear}</bdi>
              </span>
            )}
            <CopyViewLink attendanceAccountId={userId} />
          </div>
          <div className="student-detail-contact-actions">
            <StudentContactPhoneList student={student} ar={ar} />
          </div>
        </div>
        {noteEditor?.inOverview && noteForm}
      </section>
      {canMessage && !offline && followUpCourse && (
        <button
          type="button"
          className="student-detail-follow-up"
          aria-labelledby="student-follow-up-title"
          aria-describedby="student-follow-up-description"
          onClick={() =>
            openChildView({
              ...whatsAppInbox,
              waPage: 'follow-up',
              waStudent: student.studentId,
              waCourse: followUpCourse,
            })
          }
        >
          <span className="student-follow-up-icon" aria-hidden="true">
            <MessageCircle size={22} />
          </span>
          <span className="student-follow-up-copy">
            <strong id="student-follow-up-title">
              {ar ? 'رسالة متابعة' : 'Follow-up message'}
            </strong>
            <small id="student-follow-up-description">
              {ar
                ? 'اكتب رسالة وراجعها قبل إرسالها عبر واتساب.'
                : 'Draft and review a message before sending it on WhatsApp.'}
            </small>
          </span>
          <span className="student-follow-up-arrow" aria-hidden="true">
            <ChevronRight className="icon-directional" size={18} />
          </span>
        </button>
      )}
      <div className="student-details-activity">
        <section
          className="panel student-details-attendance"
          aria-labelledby="student-attendance-title"
        >
          <header className="student-details-section-heading">
            <h2 id="student-attendance-title">{t('Attendance')}</h2>
            {canWrite && eligible && (
              <button
                type="button"
                className="icon-button"
                aria-label={takeAttendanceLabel}
                title={takeAttendanceLabel}
                onClick={() =>
                  navigateNotebook('attendance', courseId, { q: '', group: '', student: '' })
                }
              >
                <ClipboardCheck size={20} aria-hidden="true" />
              </button>
            )}
          </header>
          <div className="student-attendance-session">
            <p className="muted">
              {selectedCourse && (
                <>
                  <bdi>{selectedCourse.name}</bdi> ·{' '}
                </>
              )}
              {t('Session date')} (<time dateTime={date}>{date}</time>):{' '}
              {!selectedCourse && sessionRecords.length > 1 ? (
                sessionRecords.map(({ value }, index) => (
                  <span key={attendanceScopeKey(value)}>
                    {index > 0 && ' · '}
                    <bdi>{attendanceCourseName(value.enrollmentId)}</bdi> ·{' '}
                    <strong className="capitalize">{t(value.status)}</strong>
                  </span>
                ))
              ) : (
                <strong className="capitalize">{t(sessionStatus ?? 'Not marked')}</strong>
              )}
            </p>
          </div>
          {administrator && memberships.length > 0 && (
            <div className="student-course-results">
              <h3>{ar ? 'نتائج الدورات' : 'Course results'}</h3>
              <table className="mobile-record-table role-table">
                <thead>
                  <tr>
                    <th>{ar ? 'الدورة' : 'Course'}</th>
                    <th>{ar ? 'نظري' : 'Theory'}</th>
                    <th>{ar ? 'عملي' : 'Practical'}</th>
                    <th>{ar ? 'نسبة الحضور' : 'Attendance rate'}</th>
                    <th>{ar ? 'النتيجة' : 'Result'}</th>
                  </tr>
                </thead>
                <tbody>
                  {memberships.map((entry) => {
                    const course = courses.find((item) => item.id === entry.courseId)
                    if (!course) return null
                    const { ratio } = courseAttendance(allAttendance, entry)
                    const result = effectiveGradeResult(course, entry, ratio)
                    const resultLabel =
                      result === 'pass'
                        ? ar
                          ? 'ناجح'
                          : 'Pass'
                        : result === 'fail'
                          ? ar
                            ? 'راسب'
                            : 'Fail'
                          : ar
                            ? 'قيد الانتظار'
                            : 'Pending'
                    return (
                      <tr key={entry.id}>
                        <td data-label={ar ? 'الدورة' : 'Course'}>
                          <bdi>{course.name}</bdi>
                          {!course.open && ` (${ar ? 'مغلقة' : 'Closed'})`}
                          {!entry.active && ` (${ar ? 'منسحب' : 'Withdrawn'})`}
                        </td>
                        <td data-label={ar ? 'نظري' : 'Theory'}>{entry.theory ?? '\u2014'}</td>
                        <td data-label={ar ? 'عملي' : 'Practical'}>
                          {entry.practical ?? '\u2014'}
                        </td>
                        <td data-label={ar ? 'نسبة الحضور' : 'Attendance rate'}>
                          <bdi>{ratio === null ? '\u2014' : `${ratio.toFixed(1)}%`}</bdi>
                        </td>
                        <td data-label={ar ? 'النتيجة' : 'Result'}>{resultLabel}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          <AttendanceTotals counts={counts} recorded={detailRecords.length} />
        </section>
        <section className="panel student-details-history">
          <details
            key={courseId}
            open={historyOpen}
            onToggle={(event) => setHistoryDisclosure({ courseId, open: event.currentTarget.open })}
          >
            <summary>{historyLabel}</summary>
            <div role="region" aria-label={historyLabel}>
              {!!detailRecords.length && showTable ? (
                <>
                  <TableToolbar model={detailTable} className="student-history-table-toolbar">
                    <button
                      ref={historyViewControl}
                      type="button"
                      className="icon-button"
                      aria-label={showCalendarLabel}
                      title={showCalendarLabel}
                      onClick={() => setHistoryView('calendar')}
                    >
                      <CalendarDays size={20} aria-hidden="true" />
                    </button>
                  </TableToolbar>
                  <div className="role-table-scroll" tabIndex={0}>
                    <table className="mobile-record-table role-table">
                      <TableHeader model={detailTable} />
                      <tbody>
                        {detailTable.rows.map(({ value }) => (
                          <tr key={attendanceScopeKey(value)}>
                            <td data-label={ar ? 'التاريخ' : 'Date'}>{value.date}</td>
                            <td data-label={ar ? 'الدورة' : 'Course'}>
                              {attendanceCourseName(value.enrollmentId)}
                            </td>
                            <td data-label={ar ? 'الحالة' : 'Status'}>{t(value.status)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <StudentAttendanceCalendar
                  key={`${courseId}:${calendarDate ?? ''}`}
                  records={detailRecords}
                  courseName={attendanceCourseName}
                  initialDate={calendarDate}
                  editor={
                    courseMembership?.active && selectedCourse?.open && onMarkCalendar
                      ? {
                          disabled: !canWrite || !historyOpen,
                          save: (date, status) => onMarkCalendar(student.studentId, status, date),
                        }
                      : undefined
                  }
                  viewAction={
                    detailRecords.length > 0 && (
                      <button
                        ref={historyViewControl}
                        type="button"
                        className="icon-button"
                        aria-label={showTableLabel}
                        title={showTableLabel}
                        onClick={() => setHistoryView('table')}
                      >
                        <Table2 size={20} aria-hidden="true" />
                      </button>
                    )
                  }
                />
              )}
            </div>
          </details>
        </section>
        <section className="panel student-details-notes" aria-labelledby="student-notes-title">
          <header className="student-details-section-heading">
            <h2 id="student-notes-title">{ar ? 'ملاحظات الطالب' : 'Student notes'}</h2>
            {canWrite && (
              <button
                type="button"
                className="icon-button"
                aria-label={t('Add note')}
                title={t('Add note')}
                disabled={saving}
                onClick={() => setNoteEditor({ date, inOverview: false })}
              >
                <StickyNote size={20} aria-hidden="true" />
              </button>
            )}
          </header>
          {noteEditor && !noteEditor.inOverview && noteForm}
          {notes.length ? (
            <ul className="student-detail-notes" aria-labelledby="student-notes-title">
              {notes.map(({ event, value }) => (
                <li key={event.id}>
                  <time className="muted" dateTime={value.date}>
                    {value.date}
                  </time>
                  <p className="whitespace-pre-wrap">
                    <bdi>{value.text}</bdi>
                  </p>
                  <p className="muted flex flex-wrap gap-x-2">
                    <bdi>{event.actor}</bdi>
                    {[...new Set(value.tags)].map((tag) => (
                      <bdi key={tag} dir="ltr">
                        #{tag}
                      </bdi>
                    ))}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            (!noteEditor || noteEditor.inOverview) && (
              <p className="muted">{ar ? 'لا توجد ملاحظات' : 'No student notes'}</p>
            )
          )}
        </section>
      </div>
    </div>
  )
}

function studentLevel(
  student: Student,
  courseSelected: boolean,
  enrollments: import('../shared/neon').Enrollment[],
) {
  return courseSelected
    ? formatLevel(enrollments.find((entry) => entry.studentId === student.studentId)?.level ?? '')
    : formatLevel(student.group)
}

type AttendanceMarks = Partial<Record<string, { status: Status | null }>>

function overlaySessionMarks(
  records: AttendanceRecord[],
  enrollments: import('../shared/neon').Enrollment[],
  date: string,
  pendingMarks?: AttendanceMarks,
) {
  if (!pendingMarks || !Object.keys(pendingMarks).length) return records
  const attendance = new Map(records.map((record) => [attendanceScopeKey(record.value), record]))
  for (const { id: enrollmentId, studentId } of enrollments) {
    const pending = pendingMarks[studentId]
    if (!pending) continue
    const scope = { studentId, enrollmentId, date }
    const key = attendanceScopeKey(scope)
    if (pending.status === null) attendance.delete(key)
    else attendance.set(key, { value: { ...scope, kind: 'attendance', status: pending.status } })
  }
  return [...attendance.values()]
}

function enteredNoteTags(value: string) {
  const hasTags = value.split(/[,،]/).some((tag) => !['', '#'].includes(tag.trim()))
  return hasTags ? normalizedNoteTags(value) : []
}

function AttendanceView({
  userId,
  searchScope,
  pendingMarks,
  onMark,
  enrollmentSearch,
  confirmAttendanceDate,
  students,
  projected,
  effectiveMarks,
  date,
  enrollments,
  courseSelected,
  courseName,
  disabled,
  onOpenStudent,
}: {
  userId: string
  searchScope: string
  pendingMarks: AttendanceMarks
  onMark: (studentId: string, status: Status | null) => Promise<boolean>
  enrollmentSearch: AttendanceEnrollmentSearchState
  confirmAttendanceDate: () => Promise<boolean>
  onOpenStudent: (studentId: string, element: HTMLElement) => void
  disabled: boolean
  courseSelected: boolean
  courseName?: string
  enrollments: import('../shared/neon').Enrollment[]
  students: NeonRosterStudent[]
  effectiveMarks: AttendanceRecord[]
  projected: Projection
  date: string
}) {
  const { t, language } = useLanguage()
  const ar = language === 'ar'
  const query = useQueryState()
  const [privateSearch, setPrivateSearch] = useState<string | null>(null)
  const searchQuery = privateSearch ?? query.q
  const { choices, recordChoice } = useStudentSearchChoices(searchScope, searchQuery)
  const sortPreference = useAttendanceSortPreference(userId)
  const [rowScope, setRowScope] = useState({ date, unmarked: query.unmarked })
  const [retainedRows, setRetainedRows] = useState<
    Partial<Record<string, { status: Status; filterStatus: Status | null; exiting: boolean }>>
  >({})
  const rowHolds = useRef(new Map<string, { timer: number | undefined }>())
  const searchInput = useRef<HTMLInputElement>(null)
  const previousSearch = useRef(searchQuery)
  useLayoutEffect(() => {
    if (previousSearch.current === searchQuery) return
    previousSearch.current = searchQuery
    if (query.view === 'notebook')
      searchInput.current?.scrollIntoView({ block: 'start', behavior: 'instant' })
  }, [searchQuery, query.view])
  if (rowScope.date !== date || rowScope.unmarked !== query.unmarked) {
    setRowScope({ date, unmarked: query.unmarked })
    setRetainedRows({})
  }
  const current = new Map(
    projected.attendance
      .filter(({ value }) => value.date === date)
      .map(({ value }) => [value.studentId, value.status]),
  )
  const effective = new Map(effectiveMarks.map(({ value }) => [value.studentId, value.status]))
  const candidates = useMemo(
    () => [...students].sort((a, b) => a.name.localeCompare(b.name, language)),
    [language, students],
  )
  const searchAttendance = useMemo(() => createStaffStudentSearch(candidates), [candidates])
  const level = (student: Student) => studentLevel(student, courseSelected, enrollments)
  const studentLabel = useMemo(() => studentDisplayNames(candidates), [candidates])
  const attendanceColumns: TableColumn<NeonRosterStudent>[] = [
    { id: attendanceColumn.student, label: t('Student'), value: studentLabel },
    { id: attendanceColumn.level, label: language === 'ar' ? 'المستوى' : 'Level', value: level },
    {
      id: attendanceColumn.teacher,
      label: language === 'ar' ? '\u0627\u0644\u0645\u0639\u0644\u0645' : 'Teacher',
      value: (student) =>
        enrollments.find((entry) => entry.studentId === student.studentId)?.teacherName ?? '',
    },
    {
      id: attendanceColumn.mark,
      choices: [t('Not marked'), t('present'), t('absent'), t('excused')],
      label: language === 'ar' ? 'الحضور' : 'Attendance',
      value: (student) => {
        const held = retainedRows[student.studentId]
        const status = held ? held.filterStatus : effective.get(student.studentId)
        return t(status ?? 'Not marked')
      },
    },
  ]
  const attendanceTable = useDataTable(attendanceTableId, candidates, attendanceColumns, {
    sortPreference,
  })
  function releaseRetainedRow(id: string) {
    const timer = rowHolds.current.get(id)?.timer
    if (timer !== undefined) window.clearTimeout(timer)
    rowHolds.current.delete(id)
    setRetainedRows((previous) => {
      if (!previous[id]) return previous
      const next = { ...previous }
      delete next[id]
      return next
    })
  }
  async function markRow(id: string, status: 'present' | null) {
    if (!(await confirmAttendanceDate())) return
    if (status) recordChoice(id)
    if (!query.unmarked) {
      await onMark(id, status)
      return
    }
    releaseRetainedRow(id)
    if (!status) {
      await onMark(id, null)
      return
    }
    const hold: { timer: number | undefined } = { timer: undefined }
    rowHolds.current.set(id, hold)
    const row = { status, filterStatus: effective.get(id) ?? null }
    setRetainedRows((previous) => ({ ...previous, [id]: { ...row, exiting: false } }))
    const saved = await onMark(id, status)
    if (rowHolds.current.get(id) !== hold) return
    if (!saved) {
      releaseRetainedRow(id)
      return
    }
    hold.timer = window.setTimeout(() => {
      setRetainedRows((previous) => ({ ...previous, [id]: { ...row, exiting: true } }))
      hold.timer = window.setTimeout(() => releaseRetainedRow(id), attendanceExitDuration)
    }, 650)
  }
  useEffect(() => {
    const holds = rowHolds.current
    return () => {
      for (const { timer } of holds.values()) window.clearTimeout(timer)
      holds.clear()
    }
  }, [date, query.unmarked])
  const exitingRows = new Set(Object.keys(retainedRows).filter((id) => retainedRows[id]?.exiting))
  const eligibleRows = attendanceTable.rows.filter((student) => {
    const pending = pendingMarks[student.studentId]
    const recorded = pending ? pending.status !== null : current.has(student.studentId)
    return (
      query.registration === 'all' ||
      (query.unmarked ? !recorded || !!retainedRows[student.studentId] : recorded)
    )
  })
  const searching = !!searchQuery.trim()
  const eligible = new Set(eligibleRows)
  const visible = searching
    ? searchAttendance(
        searchQuery,
        choices,
        candidates.filter((student) => eligible.has(student)),
      )
    : eligibleRows
  const unenrolledMatches = enrollmentSearch.find(searchQuery, choices)
  const completed =
    !searching && query.unmarked && attendanceTable.table.getState().columnFilters.length === 0
  const enrollmentByStudent = new Map(enrollments.map((entry) => [entry.studentId, entry]))
  function rosterEntry(student: Student) {
    const enrollment = enrollmentByStudent.get(student.studentId)
    return {
      level: courseSelected ? formatLevel(enrollment?.level ?? '') : formatLevel(student.group),
      teacherName: enrollment?.teacherName ?? '',
      teacherId: enrollment?.teacherId ?? null,
    }
  }
  // Use the current ordering without hiding roster members behind search or filters.
  const roster = getSortedRowModel<NeonRosterStudent>()({
    ...attendanceTable.table,
    getPreSortedRowModel: attendanceTable.table.getCoreRowModel,
  })().rows.map(({ original }) => rosterEntry(original))
  const attendanceRows = visible.map((student) => ({
    id: student.studentId,
    name: studentLabel(student),
    nameWithoutBirthYear: studentLabel(student, { includeBirthYear: false }),
    birthYear: student.birthYear,
    ...rosterEntry(student),
    saved:
      pendingMarks[student.studentId]?.status === null
        ? null
        : (current.get(student.studentId) ?? null),
    draft:
      retainedRows[student.studentId]?.status ?? pendingMarks[student.studentId]?.status ?? null,
  }))
  return (
    <section className="panel attendance-session">
      <TableToolbar
        model={candidates.length ? attendanceTable : undefined}
        registration={{
          value: query.registration,
          onChange: (value) =>
            setQuery({ registration: value === 'all' ? '' : value, unmarked: '' }, true),
        }}
      >
        <h1 className="title">
          {courseName ? (
            <>
              {t('Attendance')} · <bdi>{courseName}</bdi>
            </>
          ) : (
            t('Who is here today?')
          )}
        </h1>
      </TableToolbar>
      <div className="mt-2 mb-2 grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-2">
        <input
          ref={searchInput}
          className="w-full scroll-mt-2"
          aria-label={t('Find a student')}
          type="search"
          value={searchQuery}
          onFocus={(event) => event.currentTarget.scrollIntoView({ block: 'start' })}
          onChange={(event) => {
            const value = event.target.value
            const privateTerm = /\p{Nd}/u.test(value) || /^[\s+().-]+$/.test(value)
            setPrivateSearch(privateTerm ? value : null)
            setQuery({ q: privateTerm ? '' : value })
          }}
          dir="auto"
          enterKeyHint="search"
          placeholder={t('Find a student')}
        />
        <input
          className="attendance-session-date w-full"
          aria-label={t('Session date')}
          type="date"
          required
          value={date}
          onChange={(event) => {
            if (event.target.value) setQuery({ date: event.target.value })
          }}
        />
      </div>
      <SessionDateStepper date={date} className="attendance-date-stepper" />
      {!candidates.length ? (
        unenrolledMatches.length === 0 && (
          <Empty
            text={
              language === 'ar'
                ? '\u0644\u0627 \u064a\u0648\u062c\u062f \u0637\u0644\u0627\u0628 \u0645\u0633\u062c\u0644\u0648\u0646.'
                : 'No enrolled students.'
            }
          />
        )
      ) : (
        <>
          <DirectionProvider direction={language === 'ar' ? 'rtl' : 'ltr'}>
            <AttendanceRows
              key={date}
              rows={attendanceRows}
              roster={roster}
              searching={searching}
              exitingRows={exitingRows}
              disabled={disabled}
              onOpenStudent={(studentId, trigger) => {
                recordChoice(studentId)
                onOpenStudent(studentId, trigger)
              }}
              onMark={(id, status) => void markRow(id, status)}
            />
          </DirectionProvider>
          {!visible.length &&
            unenrolledMatches.length === 0 &&
            (completed ? (
              <Empty
                text={
                  ar
                    ? 'تم تسجيل حضور جميع الطلاب لهذا التاريخ.'
                    : 'All students marked for this date.'
                }
                action={{
                  label: ar ? 'عرض الكل' : 'Show all',
                  onClick: () => setQuery({ registration: '', unmarked: '' }, true),
                }}
              />
            ) : (
              <FilteredStudentsEmpty
                ar={ar}
                searching={searching}
                onClear={() => {
                  setPrivateSearch(null)
                  attendanceTable.table.resetColumnFilters()
                  setQuery({ q: '', registration: '', unmarked: '' }, true)
                }}
              />
            ))}
        </>
      )}
      <AttendanceEnrollmentSearch
        state={enrollmentSearch}
        matches={unenrolledMatches}
        recordChoice={recordChoice}
      />
    </section>
  )
}

function RosterView({
  students,
  searchScope,
  searchQuery,
  exportStudents,
  selectedCourse,
  courseSelected,
  enrollments,
  courses,
  allEnrollments,
  attendance,
  onOpenStudent,
}: {
  onOpenStudent: (studentId: string, element: HTMLElement) => void
  searchScope: string
  searchQuery: string
  students: import('../shared/neon').NeonRosterStudent[]
  exportStudents: import('../shared/neon').NeonRosterStudent[]
  selectedCourse: import('../shared/neon').Course | undefined
  courseSelected: boolean
  enrollments: import('../shared/neon').Enrollment[]
  courses: import('../shared/neon').Course[]
  allEnrollments: import('../shared/neon').Enrollment[]
  attendance: { value: Attendance }[]
}) {
  const { t, language } = useLanguage()
  const ar = language === 'ar'
  const { choices, recordChoice } = useStudentSearchChoices(searchScope, searchQuery)
  const searchRoster = useMemo(
    () => createStaffStudentSearch(students, { locations: true }),
    [students],
  )
  const contacts = selectedCourse ? courseContacts(exportStudents) : []
  const omitted = exportStudents.length - contacts.length
  const exportLabel = ar ? 'تصدير الطلاب' : 'Export students'
  const exportId = useId()
  const exportPopup = useRef<HTMLDivElement>(null)
  const exportTrigger = useRef<HTMLButtonElement>(null)
  const [exportErrorCourse, setExportErrorCourse] = useState<string | null>(null)
  const coursesByStudent = useMemo(() => {
    const members = new Map<string, Set<string>>()
    for (const { active, courseId, studentId } of allEnrollments) {
      if (!active) continue
      const ids = members.get(courseId) ?? new Set<string>()
      ids.add(studentId)
      members.set(courseId, ids)
    }
    // Keep the catalog order for both the table controls and the course badges.
    const byStudent = new Map<string, typeof courses>()
    for (const course of courses) {
      for (const studentId of members.get(course.id) ?? []) {
        const list = byStudent.get(studentId) ?? []
        list.push(course)
        byStudent.set(studentId, list)
      }
    }
    return byStudent
  }, [allEnrollments, courses])
  const attendanceCounts = useMemo(() => {
    const counts = new Map<string, { present: number; total: number }>()
    for (const { value } of attendance) {
      const count = counts.get(value.studentId) ?? { present: 0, total: 0 }
      count.total++
      if (value.status === 'present') count.present++
      counts.set(value.studentId, count)
    }
    return counts
  }, [attendance])
  const exportRoster = async (download: () => void | Promise<void>) => {
    if (!selectedCourse) return
    exportPopup.current?.hidePopover()
    exportTrigger.current?.focus()
    setExportErrorCourse(null)
    try {
      await download()
    } catch {
      setExportErrorCourse(selectedCourse.id)
    }
  }
  const studentLabel = useMemo(() => studentDisplayNames(students), [students])
  const showFatherColumn = students.some((student) => !!student.fatherName)
  const rosterTable = useDataTable('roster', students, [
    {
      id: 'first',
      label: ar ? 'الاسم الأول' : 'First name',
      value: (s) => s.firstName ?? s.name,
    },
    { id: 'last', label: ar ? 'اسم العائلة' : 'Last name', value: (s) => s.lastName },
    ...(showFatherColumn
      ? [
          {
            id: 'father',
            label: ar ? 'اسم الأب' : 'Father’s name',
            value: (student: import('../shared/neon').NeonRosterStudent) => student.fatherName,
          },
        ]
      : []),
    {
      id: 'phone',
      filterMode: 'literal',
      label: ar ? 'رقم الهاتف' : 'Phone',
      value: (s) => s.whatsapp,
    },
    {
      id: 'attendance',
      label: ar ? 'الحضور' : 'Attendance',
      value: (s) => {
        const count = attendanceCounts.get(s.studentId)
        return count ? (count.present / count.total) * 100 : null
      },
      filterText: (s) => {
        const count = attendanceCounts.get(s.studentId)
        return count ? attendanceRate(count.present, count.total) : ar ? 'غير مسجل' : 'Not recorded'
      },
    },
    {
      id: 'level',
      label: ar ? 'المستوى' : 'Level',
      value: (s) => studentLevel(s, courseSelected, enrollments),
    },
    {
      id: 'birthYear',
      filterMode: 'literal',
      label: ar ? 'سنة الميلاد' : 'Birth year',
      value: (s) => s.birthYear,
    },
    {
      id: 'courses',
      label: ar ? 'الدورات' : 'Courses',
      value: (s) =>
        coursesByStudent
          .get(s.studentId)
          ?.map((course) => course.name)
          .join(', ') || (ar ? 'لا يوجد' : 'None'),
    },
  ])
  const matches = searchRoster(searchQuery, choices)
  const eligible = new Set(rosterTable.rows)
  const visible = searchQuery.trim()
    ? matches.filter((student) => eligible.has(student))
    : rosterTable.rows
  function openResult(studentId: string, trigger: HTMLElement) {
    recordChoice(studentId)
    onOpenStudent(studentId, trigger)
  }
  return (
    <section className="panel">
      <TableToolbar
        model={rosterTable}
        className={selectedCourse ? 'mb-3 flex-wrap' : 'mb-3'}
        actions={
          selectedCourse && (
            <>
              <button
                ref={exportTrigger}
                type="button"
                className="icon-button"
                aria-label={exportLabel}
                title={exportLabel}
                popoverTarget={exportId}
              >
                <Download size={20} aria-hidden="true" />
              </button>
              <div
                ref={exportPopup}
                id={exportId}
                popover="auto"
                role="group"
                aria-label={exportLabel}
                className="table-control-popup row-actions-popup"
              >
                <button
                  type="button"
                  onClick={() =>
                    void exportRoster(() =>
                      downloadRosterCsv(
                        selectedCourse.name,
                        rosterRows(exportStudents, enrollments, ar),
                      ),
                    )
                  }
                >
                  CSV
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void exportRoster(() =>
                      downloadRosterExcel(
                        selectedCourse.name,
                        rosterRows(exportStudents, enrollments, ar),
                      ),
                    )
                  }
                >
                  Excel
                </button>
                <button
                  type="button"
                  disabled={!contacts.length}
                  onClick={() =>
                    void exportRoster(() => downloadContacts(selectedCourse.name, contacts))
                  }
                >
                  {ar ? 'جهات الاتصال' : 'Contacts'}
                </button>
                <p role="status" className="px-3 pb-2 text-sm">
                  {ar
                    ? `${contacts.length} جهة اتصال للتصدير، ${omitted} بدون رقم صالح`
                    : `${contacts.length} ready to export, ${omitted} without a usable number`}
                </p>
              </div>
            </>
          )
        }
      >
        <h2 className="title">{t('Your students')}</h2>
      </TableToolbar>
      {selectedCourse?.id === exportErrorCourse && (
        <p role="alert" className="mb-3">
          {ar ? 'تعذر تصدير الطلاب' : 'Could not export students'}
        </p>
      )}
      <div
        className="role-table-scroll"
        role="region"
        aria-label={ar ? 'قائمة الطلاب' : 'Student list'}
        tabIndex={0}
      >
        <table className="mobile-record-table role-table roster-table roster-students-table">
          <colgroup>
            <col className="roster-name-column" />
            <col className="roster-name-column" />
            {showFatherColumn && <col className="roster-name-column" />}
            <col className="roster-phone-column" />
            <col className="roster-summary-column" />
            <col className="roster-level-column" />
            <col className="roster-birth-year-column" />
            <col className="roster-courses-column" />
            <col className="roster-actions-column" />
          </colgroup>
          <TableHeader model={rosterTable} actions />
          <tbody>
            {visible.map((student) => {
              const count = attendanceCounts.get(student.studentId)
              const level = studentLevel(student, courseSelected, enrollments)
              const names = coursesByStudent.get(student.studentId) ?? []
              return (
                <tr key={student.studentId} data-student-id={student.studentId}>
                  <td
                    className="roster-student-name"
                    data-label={ar ? 'الاسم الأول' : 'First name'}
                  >
                    <button
                      type="button"
                      className="roster-first-name student-name-link"
                      onClick={(event) => openResult(student.studentId, event.currentTarget)}
                    >
                      <bdi>{student.firstName ?? student.name}</bdi>
                    </button>
                    <button
                      type="button"
                      className="icon-button roster-mobile-open"
                      aria-label={`${t('Open student')}: ${studentLabel(student)}`}
                      title={t('Open student')}
                      onClick={(event) => openResult(student.studentId, event.currentTarget)}
                    >
                      <bdi>{studentLabel(student)}</bdi>
                      <ChevronRight
                        className="icon-directional shrink-0"
                        size={20}
                        aria-hidden="true"
                      />
                    </button>
                  </td>
                  <td className="roster-last-name" data-label={ar ? 'اسم العائلة' : 'Last name'}>
                    <bdi>{student.lastName || '—'}</bdi>
                  </td>
                  {showFatherColumn && (
                    <td className="roster-last-name" data-label={ar ? 'اسم الأب' : 'Father’s name'}>
                      <bdi>{student.fatherName || '—'}</bdi>
                    </td>
                  )}
                  <td
                    className="roster-student-phone"
                    data-label={ar ? 'رقم الهاتف' : 'Phone'}
                    data-empty={!student.whatsapp || undefined}
                  >
                    {student.whatsapp ? (
                      <PhoneNumber value={student.whatsapp} />
                    ) : ar ? (
                      'غير متوفر'
                    ) : (
                      'Not provided'
                    )}
                  </td>
                  <td className="roster-attendance-rate" data-label={ar ? 'الحضور' : 'Attendance'}>
                    {count ? (
                      <>
                        <strong>
                          <bdi>{attendanceRate(count.present, count.total)}</bdi>
                        </strong>
                        <br />
                        <small
                          className="roster-session-count"
                          title={ar ? 'الجلسات المسجلة' : 'Recorded sessions'}
                        >
                          <span>{ar ? 'الجلسات المسجلة' : 'Recorded sessions'}: </span>
                          {count.total}
                        </small>
                      </>
                    ) : ar ? (
                      'غير مسجل'
                    ) : (
                      'Not recorded'
                    )}
                  </td>
                  <td
                    className="roster-level"
                    data-label={ar ? 'المستوى' : 'Level'}
                    data-empty={!level || undefined}
                  >
                    <bdi title={ar ? 'المستوى' : 'Level'}>{level || '—'}</bdi>
                  </td>
                  <td
                    className="roster-birth-year"
                    data-label={ar ? 'سنة الميلاد' : 'Birth year'}
                    data-empty={student.birthYear == null || undefined}
                  >
                    <Cake className="roster-mobile-detail-icon" size={16} aria-hidden="true" />
                    <bdi>{student.birthYear ?? '—'}</bdi>
                  </td>
                  <td
                    className="roster-courses"
                    data-label={ar ? 'الدورات' : 'Courses'}
                    data-empty={!names.length || undefined}
                  >
                    {names.length ? (
                      <>
                        <div className="roster-courses-desktop">
                          {names.map((course) => (
                            <span key={course.id} className="roster-course-badge" dir="auto">
                              {course.name}
                            </span>
                          ))}
                        </div>
                        <details className="roster-courses-mobile">
                          <summary
                            aria-label={
                              ar ? `الدورات (${names.length})` : `Courses (${names.length})`
                            }
                          >
                            <BookOpen className="roster-course-icon" size={16} aria-hidden="true" />
                            {names.length}
                          </summary>
                          <div>
                            {names.map((course) => (
                              <span key={course.id} className="roster-course-badge" dir="auto">
                                {course.name}
                              </span>
                            ))}
                          </div>
                        </details>
                      </>
                    ) : ar ? (
                      'لا يوجد'
                    ) : (
                      'None'
                    )}
                  </td>
                  <td className="roster-desktop-action" data-label={ar ? 'الإجراءات' : 'Actions'}>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={t('Open student')}
                      title={t('Open student')}
                      onClick={(event) => openResult(student.studentId, event.currentTarget)}
                    >
                      <UserRound size={20} strokeWidth={1.6} aria-hidden="true" focusable="false" />
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {!matches.length ? (
        <Empty text={t('No assigned students match this view.')} />
      ) : !visible.length ? (
        <FilteredStudentsEmpty ar={ar} onClear={() => rosterTable.table.resetColumnFilters()} />
      ) : null}
    </section>
  )
}
function TeacherStudentForm({
  student,
  disabled,
  saveStudentProfile,
  cancel,
}: {
  student: import('../shared/neon').NeonRosterStudent
  disabled: boolean
  saveStudentProfile: SaveStudentProfile
  cancel: () => void
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const [expected] = useState(() => ({
    firstName: student.firstName ?? student.name,
    lastName: student.lastName ?? '',
    group: student.group,
    whatsapp: student.whatsapp ?? null,
    location: student.location ?? null,
    birthYear: student.birthYear ?? null,
  }))
  const [firstName, setFirstName] = useState(student.firstName ?? student.name)
  const [lastName, setLastName] = useState(student.lastName ?? '')
  const group = student.group
  const [location, setLocation] = useState(student.location ?? '')
  const [birthYear, setBirthYear] = useState(student.birthYear?.toString() ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <form
      className="role-editor"
      onSubmit={(event) => {
        event.preventDefault()
        if (disabled || busy) return
        const input = teacherStudentUpdateSchema.safeParse({
          studentId: student.studentId,
          firstName,
          lastName,
          group,
          whatsapp: expected.whatsapp,
          location: location.trim() || null,
          birthYear: birthYear ? Number(birthYear) : null,
          expected,
        })
        if (!input.success) {
          setError(
            ar
              ? '\u062a\u062d\u0642\u0642 \u0645\u0646 \u0627\u0644\u0645\u0639\u0644\u0648\u0645\u0627\u062a'
              : 'Check the entered information',
          )
          return
        }
        setBusy(true)
        void saveStudentProfile(input.data)
          .then((success) => {
            if (success) cancel()
            else
              setError(
                ar
                  ? '\u062a\u0639\u0630\u0631 \u0627\u0644\u062d\u0641\u0638'
                  : 'Could not save. Please try again.',
              )
          })
          .catch(() =>
            setError(
              ar
                ? '\u062a\u0639\u0630\u0631 \u0627\u0644\u062d\u0641\u0638'
                : 'Could not save. Please try again.',
            ),
          )
          .finally(() => setBusy(false))
      }}
    >
      <div className="role-fields">
        <label>
          {ar ? '\u0627\u0644\u0627\u0633\u0645 \u0627\u0644\u0623\u0648\u0644' : 'First name'}
          <input
            required
            maxLength={200}
            dir="auto"
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
          />
        </label>
        <label>
          {ar ? '\u0627\u0633\u0645 \u0627\u0644\u0639\u0627\u0626\u0644\u0629' : 'Last name'}
          <input
            maxLength={200}
            dir="auto"
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
          />
        </label>
        <label>
          {ar ? '\u0627\u0644\u0645\u0633\u062a\u0648\u0649' : 'Level'}
          <LevelInput maxLength={100} dir="auto" readOnly value={group} />
        </label>
        <label>
          {ar ? '\u0631\u0642\u0645 \u0648\u0627\u062a\u0633\u0627\u0628' : 'WhatsApp number'}
          <input type="tel" dir="ltr" readOnly value={student.whatsapp ?? ''} />
        </label>
        <label>
          {ar ? '\u0627\u0644\u0645\u0646\u0637\u0642\u0629' : 'Location'}
          <input
            maxLength={200}
            dir="auto"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
          />
        </label>
        <label>
          {ar ? '\u0633\u0646\u0629 \u0627\u0644\u0645\u064a\u0644\u0627\u062f' : 'Birth year'}
          <input
            type="number"
            min={1900}
            max={maximumBirthYear}
            value={birthYear}
            onChange={(e) => setBirthYear(e.target.value)}
          />
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      <button className="primary" disabled={disabled || busy}>
        {ar ? '\u062d\u0641\u0638' : 'Save'}
      </button>{' '}
      <button className="secondary" type="button" disabled={busy} onClick={cancel}>
        {ar ? '\u0625\u0644\u063a\u0627\u0621' : 'Cancel'}
      </button>
    </form>
  )
}

function attendanceOverviewRecords(projected: Projection, summary?: NotebookSummary) {
  if (!summary) return projected.attendance
  const attendance = new Map(
    summary.attendance.map((record) => [attendanceScopeKey(record.value), record]),
  )
  for (const [key, { value }] of projected.attendanceVersions) {
    if (value) attendance.set(key, { value })
    else attendance.delete(key)
  }
  return [...attendance.values()]
}

function Summary({
  courseId,
  scope,
  students,
  records,
  notes,
  noteCounts,
  activeEnrollments,
  onOpenStudent,
}: {
  courseId: string
  scope: string
  students: Student[]
  records: AttendanceRecord[]
  notes: Projection['notes']
  noteCounts?: NotebookSummary['noteCounts']
  activeEnrollments: { studentId: string }[]
  onOpenStudent: (studentId: string, trigger: HTMLElement) => void
}) {
  const { t, language } = useLanguage()
  const ar = language === 'ar'
  const analytics = useMemo(() => summarizeAttendance(students, records), [students, records])
  const rosterIds = new Set(activeEnrollments.map(({ studentId }) => studentId))
  const currentStudentIds = new Set(
    students
      .filter(({ studentId }) => !courseId || rosterIds.has(studentId))
      .map(({ studentId }) => studentId),
  )
  const distributionTable = 'summary-distribution'
  const distributionScope = courseId || 'previous'
  const { filters } = useTableQuery(distributionTable)
  const selection = filters.find(({ id }) => id === distributionScope)?.value
  const selectedDays =
    analytics.buckets.find(({ days }) => String(days) === selection)?.days ?? null
  const filteredStudents =
    selectedDays === null
      ? students
      : students.filter(({ studentId }) => analytics.daysPresent.get(studentId) === selectedDays)
  const numbers = new Intl.NumberFormat(ar ? 'ar-SY-u-nu-arab' : 'en')

  function selectDays(days: number | null) {
    setTableQuery(distributionTable, {
      sorting: [],
      filters: days === null ? [] : [{ id: distributionScope, value: String(days) }],
    })
  }

  const totals = new Map(
    students.map((student) => [student.studentId, { present: 0, absent: 0, excused: 0, notes: 0 }]),
  )
  for (const { value } of records) {
    const counts = totals.get(value.studentId)
    if (counts) counts[value.status]++
  }
  for (const [studentId, count] of noteCounts ?? []) {
    const counts = totals.get(studentId)
    if (counts) counts.notes = count
  }
  for (const { value } of notes) {
    const counts = totals.get(value.studentId)
    if (counts) counts.notes++
  }
  const summaryTable = useDataTable('summary', filteredStudents, [
    { id: 'student', label: t('Student'), value: (student) => student.name },
    ...statuses.map((status) => ({
      id: status,
      label: t(status),
      value: (student: Student) => totals.get(student.studentId)?.[status] ?? 0,
    })),
    {
      id: 'notes',
      label: t('Notes'),
      value: (student) => totals.get(student.studentId)?.notes ?? 0,
    },
  ])
  return (
    <section className="panel @container/overview">
      <TableToolbar model={summaryTable} className="mb-6 @min-[72rem]/overview:mb-4">
        <h1 className="title">{t('Attendance overview')}</h1>
      </TableToolbar>

      <SummaryInsights
        analytics={analytics}
        students={students}
        currentStudentIds={currentStudentIds}
        scope={scope}
        selectedDays={selectedDays}
        onSelectDays={selectDays}
        onOpenStudent={onOpenStudent}
      />
      <div className="@min-[72rem]/overview:grid @min-[72rem]/overview:grid-cols-[28rem_minmax(0,1fr)] @min-[72rem]/overview:items-start @min-[72rem]/overview:gap-6">
        <SummaryAbsences students={students} records={records} />
        <div
          id="summary-students"
          className="overflow-x-auto"
          role="region"
          aria-label={t('Attendance overview')}
          tabIndex={0}
        >
          {selectedDays !== null && (
            <div className="summary-bucket-filter">
              <span role="status">
                {ar
                  ? `أيام الحضور: ${numbers.format(selectedDays)} · الطلاب المطابقون: ${numbers.format(summaryTable.rows.length)}`
                  : `Days present: ${numbers.format(selectedDays)} · Matching students: ${numbers.format(summaryTable.rows.length)}`}
              </span>
              <button type="button" className="secondary min-h-11" onClick={() => selectDays(null)}>
                {ar ? 'عرض كل أيام الحضور' : 'Clear days present filter'}
              </button>
            </div>
          )}
          <table className="mobile-record-table role-table summary-table min-w-[42rem] table-fixed text-start text-sm">
            <TableHeader model={summaryTable} />
            <tbody>
              {summaryTable.rows.map((student) => (
                <tr key={student.studentId} className="border-t border-slate-100">
                  <th scope="row" dir="auto" className="record-title p-3 text-start font-medium">
                    {student.name}
                  </th>
                  {statuses.map((status) => (
                    <td data-label={t(status)} key={status} className="p-3">
                      {totals.get(student.studentId)?.[status] ?? 0}
                    </td>
                  ))}
                  <td data-label={t('Notes')} className="p-3">
                    {totals.get(student.studentId)?.notes ?? 0}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!!students.length && !summaryTable.rows.length && (
            <FilteredStudentsEmpty
              ar={ar}
              onClear={() => {
                summaryTable.table.resetColumnFilters()
                if (selectedDays !== null) selectDays(null)
              }}
            />
          )}
        </div>
      </div>
    </section>
  )
}

function History({
  projected,
  students,
  save,
  confirmAttendanceDate,
  showHeading,
  page,
}: {
  projected: Projection
  students: Student[]
  save: Save
  confirmAttendanceDate: (date: string) => Promise<boolean>
  showHeading: boolean
  page?: { nextBefore: string | null }
}) {
  const { t, language } = useLanguage()
  const [target, setTarget] = useState('')
  const targetEvent = target ? projected.events.find((event) => event.id === target) : undefined
  const [expandedRecords, setExpandedRecords] = useState<string[]>([])
  const [reason, setReason] = useState('')
  const query = useQueryState()
  const ids = new Set(students.map((student) => student.studentId))
  const visible = projected.events.filter((event) => {
    const payload = event.payload
    if (query.student && !page) {
      if (payload.kind === 'reversal') {
        const target = projected.events.find((item) => item.id === payload.targetId)
        return (
          !!target &&
          target.payload.kind !== 'reversal' &&
          target.payload.studentId === query.student
        )
      }
      return payload.studentId === query.student
    }
    return (
      (!query.q && !query.group) ||
      payload.kind === 'reversal' ||
      !payload.studentId ||
      ids.has(payload.studentId)
    )
  })
  return (
    <section className="panel">
      {showHeading && <h2 className="title">{t('History & corrections')}</h2>}
      {page && (query.q || query.group || query.student) && (
        <label className="block max-w-md mt-3">
          {language === 'ar' ? 'ابحث في السجل الكامل باسم الطالب' : 'Search all history by student'}
          <select
            value={query.student}
            onChange={(event) => {
              const student = event.target.value
              setQuery(student ? { student } : { student: '', q: '', group: '' })
            }}
          >
            <option value="">{language === 'ar' ? 'اختر طالبًا' : 'Choose a student'}</option>
            {students.map((student) => (
              <option key={student.studentId} value={student.studentId}>
                {student.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="muted mt-2 mb-6">
        {t(
          'Undo appends a correction. The original stays in the record. Undoing the latest attendance restores the previous status.',
        )}{' '}
        {projected.duplicates > 0
          ? language === 'ar'
            ? `تم احتساب ${projected.duplicates} عمليات إرسال مكررة مرة واحدة.`
            : `${projected.duplicates} duplicate deliveries were counted once.`
          : ''}
      </p>
      {target && (
        <form
          className="mb-6 space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4"
          aria-label={t('Undo record')}
          onSubmit={async (event) => {
            event.preventDefault()
            const payload = targetEvent?.payload
            if (payload?.kind === 'attendance' && !(await confirmAttendanceDate(payload.date)))
              return
            if (await save([{ kind: 'reversal', targetId: target, reason }])) {
              setTarget('')
              setReason('')
            }
          }}
        >
          {targetEvent && (
            <p className="font-medium" dir="auto">
              {targetEvent.payload.kind === 'student'
                ? `${targetEvent.payload.name} · ${(targetEvent.receivedAt || targetEvent.clientTime).slice(0, 10)} · ${language === 'ar' ? 'تحديث بيانات الطالب' : 'Student update'}`
                : describeEvent(targetEvent, projected.students, t, true)}
            </p>
          )}
          <p>
            {t('Undo record')} <code className="break-all">{target}</code>
          </p>
          <label>
            {t('Reason')}
            <input
              required
              maxLength={1000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <div className="flex gap-3">
            <button className="primary">{t('Append correction')}</button>
            <button type="button" className="secondary" onClick={() => setTarget('')}>
              {t('Cancel')}
            </button>
          </div>
        </form>
      )}
      {!visible.length && (
        <Empty text={t('New attendance, notes and student changes will appear here.')} />
      )}
      <ol className="divide-y divide-slate-100">
        {visible.toReversed().map((event) => (
          <li key={event.id} className="flex flex-wrap items-start justify-between gap-3 py-4">
            <div className="min-w-0 flex-1">
              {event.payload.kind === 'student' ? (
                <dl className="grid grid-cols-3 gap-2 break-words">
                  <div>
                    <dt>{t('Student')}</dt>
                    <dd dir="auto">{event.payload.name}</dd>
                  </div>
                  <div>
                    <dt>{language === 'ar' ? 'المستوى' : 'Level'}</dt>
                    <dd dir="auto">{formatLevel(event.payload.group) || '—'}</dd>
                  </div>
                </dl>
              ) : (
                <p dir="auto" className="font-medium">
                  {describeEvent(event, projected.students, t)}
                </p>
              )}
              <p className="muted mt-1">
                <bdi>{event.actor}</bdi> ·{' '}
                {event.receivedAt
                  ? `${event.receivedAt} (server)`
                  : `${event.clientTime} (${t('device')})`}
                {projected.reversed.has(event.id) ? ` · ${t('Undone')}` : ''}
              </p>
              {expandedRecords.includes(event.id) && (
                <pre
                  dir="ltr"
                  className="mt-2 text-start text-xs text-slate-500 whitespace-pre-wrap break-all"
                >
                  {JSON.stringify(event, null, 2)}
                </pre>
              )}
            </div>
            <RowActions
              name={language === 'ar' ? 'السجل' : 'record'}
              ar={language === 'ar'}
              actions={[
                {
                  label: t('Record details'),
                  onClick: () =>
                    setExpandedRecords((items) =>
                      items.includes(event.id)
                        ? items.filter((id) => id !== event.id)
                        : [...items, event.id],
                    ),
                },
                ...(event.payload.kind !== 'reversal' && !projected.reversed.has(event.id)
                  ? [{ label: t('Undo'), onClick: () => setTarget(event.id) }]
                  : []),
              ]}
            />
          </li>
        ))}
      </ol>
      {page && (query.before || page.nextBefore) && (
        <nav
          className="mt-4 flex flex-wrap gap-2"
          aria-label={language === 'ar' ? 'صفحات السجل' : 'History pages'}
        >
          {query.before && (
            <button className="secondary" onClick={() => setQuery({ before: '' }, true)}>
              {language === 'ar' ? 'أحدث السجلات' : 'Newest records'}
            </button>
          )}
          {page.nextBefore && (
            <button
              className="secondary"
              onClick={() => setQuery({ before: page.nextBefore ?? '' }, true)}
            >
              {language === 'ar' ? 'سجلات أقدم' : 'Older records'}
            </button>
          )}
        </nav>
      )}
    </section>
  )
}
function describeEvent(
  event: LedgerEvent,
  students: Student[],
  t: (text: TranslationKey) => string,
  excerpt = false,
) {
  const value = event.payload
  if (value.kind === 'reversal') return `${t('Correction')}: ${value.reason}`
  const name =
    students.find((student) => student.studentId === value.studentId)?.name ??
    t('General / unknown student')
  if (value.kind === 'student') return `${t('Student')}: ${value.name}`
  if (value.kind === 'attendance')
    return `${name} · ${value.date} · ${t(value.status === null ? 'Not marked' : normalizeStatus(value.status))}`
  if (excerpt) {
    const text = value.text.replace(/\s+/gu, ' ')
    return `${name} · ${value.date} · ${text.length > 120 ? `${text.slice(0, 120).trimEnd()}…` : text}`
  }
  return `${name} · ${value.date} · #${value.tags.join(' #')} · ${value.text}`
}
function FilteredStudentsEmpty({
  ar,
  searching,
  onClear,
}: {
  ar: boolean
  searching?: boolean
  onClear: () => void
}) {
  const text = searching
    ? ar
      ? 'لا يوجد طلاب مطابقون. غيّر البحث أو عوامل التصفية.'
      : 'No matching students. Change the search or filters.'
    : ar
      ? 'لا يوجد طلاب مطابقون. غيّر عوامل التصفية أو امسحها.'
      : 'No matching students. Change or clear filters.'
  const label = searching
    ? ar
      ? 'مسح البحث والتصفية'
      : 'Clear search and filters'
    : ar
      ? 'مسح التصفية'
      : 'Clear filters'
  return <Empty text={text} action={{ label, onClick: onClear }} />
}

function Empty({
  text,
  action,
}: {
  text: string
  action?: { label: string; onClick: () => void }
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 p-5 text-slate-600">
      <p role={action ? 'status' : undefined}>{text}</p>
      {action && (
        <button type="button" className="secondary" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  )
}
