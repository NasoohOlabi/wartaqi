import { InviteAccounts } from './InviteAccounts'
import { AccountsDirectory } from './AccountsDirectory'
import { accountStatus, accountStatusLabels } from './accountStatus'
import { LevelInput } from './level'
import { formatLevel } from './levelFormat'
import { PhoneNumber } from './PhoneNumber'
import { StudentContactPhones } from './StudentContactPhones'
import { studentContactPhoneChanges, studentContactPhoneValues } from './studentContactPhoneValues'
import { TableHeader, TableToolbar } from './DataTable'
import { useDataTable } from './useDataTable'
import { ChevronDown, Copy, Pencil, Plus, RefreshCw, UserRoundPlus } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import {
  phoneSignInPath,
  signInLinkMessage,
  signInLinkResponseSchema,
  teacherPhoneInputSchema,
} from '../shared/invitations'
import {
  accountProfileLabel,
  neonAdminBoardSchema,
  neonAdminDisableSchema,
  neonAdminGrantSchema,
  neonAdminGeneratedPasswordResetResponseSchema,
  neonAdminStudentEnrollmentsSchema,
  neonAdminStudentWriteSchema,
} from '../shared/neon'
import { useLanguage } from './useLanguage'
import type { Profile } from './ProfileMenu'
import { WorkspaceNavigation } from './WorkspaceNavigation'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import { NeonRequestError, request } from './neon'
import type { CachedAccess } from './offlineAccess'
import { useAdminBoardReplica } from './useRoleReplica'
import { openStaffChanges, useStaffReplica } from './staffReplicaContext'
import { backToSettings, openChildView, returnToParent, useQueryState } from './queryState'
import { StudentIdentityFields } from './StudentIdentityFields'
import { useStudentIdentity } from './useStudentIdentity'
import type { StudentNameError } from '../shared/studentIdentity'
import { InvitationCoursePicker } from './InvitationCoursePicker'
import { CreateLinkedAccount, PersonAccountAccess, type RosterPerson } from './PersonAccountAccess'
import { TeacherDirectory, TeacherProfileForm } from './TeacherProfiles'
import { usePhoneDraft } from './usePhoneDraft'

type Board = z.infer<typeof neonAdminBoardSchema>
type Account = Board['accounts'][number]
type Student = Board['students'][number]
type NewEnrollments = z.infer<typeof neonAdminStudentEnrollmentsSchema>['enrollments']
const studentConflict =
  'This student changed while you were editing. Reopen this form and try again.'
export function AdminConsole({
  userId,
  canWrite,
  signOut,
  profile,
  cached,
  initialCreateStudent = false,
  courseId = '',
}: {
  userId: string
  canWrite: boolean
  signOut: () => void
  profile: Profile
  cached?: CachedAccess
  initialCreateStudent?: boolean
  courseId?: string
}) {
  const { language, t, errorMessage } = useLanguage()
  const ar = language === 'ar'
  const createAccountsLabel = ar ? 'إنشاء حسابات' : 'Create accounts'
  const addStudentLabel = ar ? 'إضافة طالب' : 'Add student'
  const editLabel = ar ? 'تعديل' : 'Edit'
  const query = useQueryState()
  const { data: board, error: boardError, refresh } = useAdminBoardReplica()
  const ledger = useStaffReplica()
  const hasChanges = ledger.offlinePendingCount > 0
  const offline = Boolean(cached)
  const readOnly = offline || !canWrite
  const connectionRequired = ar
    ? 'اتصل بوارتق لحفظ تغييرات الإدارة.'
    : 'Connect to Wartaq to save administration changes.'
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const writing = useRef(false)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const [invitingFromAccounts, setInvitingFromAccounts] = useState(false)
  const [accountSearch, setAccountSearch] = useState('')
  const [inviteSending, setInviteSending] = useState(false)
  const courseName = ledger.courses.find((course) => course.id === courseId)?.name ?? ''
  const courseError = courseId && !courseName ? ledger.error : ''
  const directAccount = initialCreateStudent
    ? undefined
    : board?.accounts.find((account) => account.authUserId === query.account)
  const teacherDirectory = board?.teacherDirectory ?? []
  const studentIds = new Set(board?.students.map((student) => student.studentId))
  const teacherIds = new Set(teacherDirectory.map((teacher) => teacher.teacherId))
  const legacyPendingTeachers =
    board?.pendingTeachers.filter((teacher) => !teacherIds.has(teacher.id)) ?? []
  const accountStudentId = (account?: Account) =>
    account?.role === 'student' && account.studentId && studentIds.has(account.studentId)
      ? account.studentId
      : ''
  const accountTeacherId = (account?: Account) =>
    account?.role === 'teacher' && account.teacherId && teacherIds.has(account.teacherId)
      ? account.teacherId
      : ''
  const editingStudentId = initialCreateStudent
    ? ''
    : query.account
      ? accountStudentId(directAccount)
      : query.student
  const editingTeacherId = initialCreateStudent
    ? ''
    : query.account
      ? accountTeacherId(directAccount)
      : query.rosterTeacher
  const linkedStudent = editingStudentId
    ? board?.students.find((student) => student.studentId === editingStudentId)
    : undefined
  const editingTeacher = teacherDirectory.find((teacher) => teacher.teacherId === editingTeacherId)
  const selectedSection =
    initialCreateStudent ||
    editingStudentId ||
    (!query.account && query.settingsSection === 'students')
      ? 'students'
      : editingTeacherId || (!query.account && query.settingsSection === 'teachers')
        ? 'teachers'
        : 'accounts'
  if ((selectedSection !== 'accounts' || query.account) && invitingFromAccounts)
    setInvitingFromAccounts(false)
  const invitingFromSettings =
    query.view === 'settings' &&
    query.settingsSection === 'create-accounts' &&
    !query.account &&
    !editingStudentId
  const inviting = invitingFromSettings || invitingFromAccounts
  const addStudentFromSettings =
    initialCreateStudent && query.settingsSection === 'hub' && !query.courseView
  const editFromDirectory = query.view === 'settings' || query.view === 'administration'
  const addFromDirectory = initialCreateStudent && query.settingsSection === 'students'
  const studentFormOpen = initialCreateStudent || !!editingStudentId
  const showStudentTable = !studentFormOpen
  const settingsBack = backToSettings(ar)
  const returnFromNewStudent = addStudentFromSettings
    ? settingsBack.onClick
    : () =>
        returnToParent(
          courseId
            ? { view: 'courses', courseView: 'students' }
            : addFromDirectory
              ? { view: 'settings', settingsSection: 'students' }
              : { view: 'notebook' },
        )
  const returnFromEdit = () => {
    setError('')
    if (query.account) {
      returnFromAccount()
      return
    }
    returnToParent(
      editFromDirectory
        ? { view: 'settings', settingsSection: 'students', student: '' }
        : { view: 'student' },
    )
  }
  const accountsBackLabel = ar
    ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u062d\u0633\u0627\u0628\u0627\u062a'
    : 'Back to accounts'
  const teachersBackLabel = ar ? 'العودة إلى المعلمين' : 'Back to teachers'
  const accountFromGrades = query.courseView === 'grades' && query.course
  const returnFromAccount = () =>
    returnToParent(
      accountFromGrades
        ? { view: 'courses', account: '' }
        : { account: '', student: '', settingsSection: 'accounts' },
    )
  const returnToAccounts = () => {
    setInvitingFromAccounts(false)
    void refresh()
  }
  const canInvite = !readOnly
  const directory = !studentFormOpen && !editingTeacherId && !inviting && !query.account
  const directoryTitle =
    selectedSection === 'students'
      ? t('Students')
      : selectedSection === 'teachers'
        ? ar
          ? 'المعلمون'
          : 'Teachers'
        : ar
          ? 'الحسابات'
          : 'Accounts'
  const backsToSettings = directory || addStudentFromSettings || invitingFromSettings
  const back = initialCreateStudent
    ? addStudentFromSettings
      ? settingsBack
      : {
          label: courseId
            ? ar
              ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0637\u0644\u0627\u0628 \u0627\u0644\u062f\u0648\u0631\u0629'
              : 'Back to course students'
            : query.tab === 'roster' || addFromDirectory
              ? ar
                ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0637\u0644\u0627\u0628'
                : 'Back to students'
              : ar
                ? '\u0627\u0644\u0639\u0648\u062f\u0629 \u0625\u0644\u0649 \u0627\u0644\u0631\u0626\u064a\u0633\u064a\u0629'
                : 'Back to dashboard',
          onClick: returnFromNewStudent,
        }
    : query.account
      ? {
          label: accountFromGrades
            ? ar
              ? 'العودة إلى الدرجات'
              : 'Back to grades'
            : accountsBackLabel,
          onClick: returnFromAccount,
        }
      : editingStudentId
        ? {
            label: editFromDirectory
              ? ar
                ? 'العودة إلى الطلاب'
                : 'Back to students'
              : ar
                ? 'العودة إلى الطالب'
                : 'Back to student',
            onClick: returnFromEdit,
          }
        : editingTeacherId
          ? {
              label: teachersBackLabel,
              onClick: () => returnToParent({ rosterTeacher: '', settingsSection: 'teachers' }),
            }
          : inviting
            ? inviteSending
              ? undefined
              : invitingFromSettings
                ? settingsBack
                : { label: accountsBackLabel, onClick: returnToAccounts }
            : settingsBack
  const refreshButton = (
    <button
      className="icon-button"
      aria-label={t('Refresh')}
      title={t('Refresh')}
      onClick={() => {
        cached?.reconnect()
        void refresh()
      }}
    >
      <RefreshCw size={20} strokeWidth={1.6} aria-hidden="true" focusable="false" />
    </button>
  )
  const showFatherColumn = board?.students.some((student) => !!student.fatherName)
  const studentTable = useDataTable('admin-students', board?.students ?? [], [
    { id: 'first', label: ar ? 'الاسم الأول' : 'First name', value: (s) => s.firstName },
    { id: 'last', label: ar ? 'اسم العائلة' : 'Last name', value: (s) => s.lastName },
    { id: 'level', label: ar ? 'المستوى' : 'Level', value: (s) => formatLevel(s.group) },
    {
      id: 'phone',
      filterMode: 'literal',
      label: ar ? 'واتساب' : 'WhatsApp',
      value: (s) => s.whatsapp,
    },
    { id: 'location', label: ar ? 'المنطقة' : 'Location', value: (s) => s.location },
    {
      id: 'year',
      filterMode: 'literal',
      label: ar ? 'سنة الميلاد' : 'Birth year',
      value: (s) => s.birthYear,
    },
    {
      id: 'teacher',
      label: ar ? 'المعلم' : 'Teacher',
      value: (s) =>
        board?.teachers.find((teacher) => teacher.teacherId === s.teacherId)?.name ??
        (ar ? 'غير معين' : 'Unassigned'),
    },
    ...(showFatherColumn
      ? [
          {
            id: 'father',
            label: ar ? 'اسم الأب' : 'Father’s name',
            value: (s: Student) => s.fatherName,
          },
        ]
      : []),
  ])
  async function save(
    path: string,
    body: unknown,
    editingLevel = false,
    onIdentityConflict?: (error: StudentNameError) => void,
  ) {
    if (readOnly || writing.current) return false
    writing.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await request(path, userId, body)
      await refresh()
      setMessage(ar ? 'تم الحفظ.' : 'Saved.')
      return true
    } catch (cause) {
      if (cause instanceof NeonRequestError && cause.studentNameError && onIdentityConflict) {
        onIdentityConflict(cause.studentNameError)
      } else if (
        editingLevel &&
        cause instanceof NeonRequestError &&
        cause.status === 409 &&
        !cause.stale
      ) {
        await refresh()
        setError(studentConflict)
      } else {
        setError(cause instanceof Error ? cause.message : 'The request failed. Please try again.')
      }
      return false
    } finally {
      writing.current = false
      setBusy(false)
    }
  }
  function renderAccountEditor(account: Account, personEditor = false) {
    if (account.authUserId === userId) {
      return (
        <div className="account-editor">
          <strong dir="auto">{accountProfileLabel(account)}</strong>
          <p>
            {account.verifiedPhone ? (
              <bdi dir="ltr">{account.verifiedPhone}</bdi>
            ) : ar ? (
              'رقم الهاتف غير متاح'
            ) : (
              'Phone unavailable'
            )}
          </p>
        </div>
      )
    }
    return (
      <AccountForm
        key={account.authUserId}
        account={account}
        now={now}
        personEditor={personEditor}
        userId={userId}
        students={board?.students ?? []}
        busy={busy || readOnly}
        offline={readOnly}
        save={save}
        ar={ar}
      />
    )
  }
  function renderPersonAccountAccess(
    person: RosterPerson,
    rosterPhone: string | null,
    eligible = true,
  ) {
    const personId = person.role === 'student' ? person.studentId : person.teacherId
    const account = board?.accounts.find(
      (item) =>
        item.role === person.role &&
        (person.role === 'student' ? item.studentId : item.teacherId) === personId,
    )
    return (
      <PersonAccountAccess
        key={`${person.role}:${personId}:${query.account}`}
        ar={ar}
        initiallyOpen={!!query.account}
      >
        {account ? (
          renderAccountEditor(account, true)
        ) : (
          <CreateLinkedAccount
            person={person}
            rosterPhone={rosterPhone}
            eligible={eligible}
            disabled={busy || readOnly}
            save={save}
            ar={ar}
          />
        )}
      </PersonAccountAccess>
    )
  }
  return (
    <div className="workspace">
      <WorkspaceNavigation
        administrator
        offline={offline}
        profile={hasChanges ? { ...profile, openChanges: openStaffChanges } : profile}
        back={back}
        leave={signOut}
      />
      <main id="main-content" className="workspace-main" tabIndex={-1}>
        {(!directory || !board) && (
          <WorkspacePageHeader
            title={
              initialCreateStudent
                ? ar
                  ? '\u0625\u0636\u0627\u0641\u0629 \u0637\u0627\u0644\u0628'
                  : 'Add student'
                : editingStudentId
                  ? ar
                    ? '\u062a\u0639\u062f\u064a\u0644 \u0627\u0644\u0637\u0627\u0644\u0628'
                    : 'Edit student'
                  : editingTeacherId
                    ? ar
                      ? 'تعديل المعلم'
                      : 'Edit teacher'
                    : inviting
                      ? createAccountsLabel
                      : query.account
                        ? ar
                          ? '\u0627\u0644\u062d\u0633\u0627\u0628'
                          : 'Account'
                        : directoryTitle
            }
            parent={
              back && (backsToSettings || !inviting) ? <WorkspaceBackButton {...back} /> : undefined
            }
            actions={refreshButton}
          />
        )}
        {cached?.offline && <p role="status">{connectionRequired}</p>}
        {(error || boardError || courseError) && (
          <p role="alert">
            {error === studentConflict
              ? ar
                ? 'تغيّرت بيانات الطالب أثناء التعديل. أعد فتح النموذج وحاول مرة أخرى.'
                : studentConflict
              : errorMessage(error || boardError || courseError)}
          </p>
        )}
        {message && <p role="status">{message}</p>}
        {!board && !boardError && !cached?.offline && (
          <p role="status">{ar ? 'جارٍ التحميل…' : 'Loading…'}</p>
        )}
        {board && (
          <>
            {selectedSection === 'accounts' && !initialCreateStudent && (
              <section className="panel role-section">
                {inviting ? (
                  <fieldset disabled={!canInvite} hidden={!canInvite}>
                    <InviteAccounts
                      userId={userId}
                      ar={ar}
                      done={invitingFromSettings ? settingsBack.onClick : returnToAccounts}
                      openAccount={(authUserId) => {
                        const source = window.location.search
                        void Promise.resolve(refresh()).then(() => {
                          if (window.location.search !== source) return
                          setInvitingFromAccounts(false)
                          openChildView({ account: authUserId, settingsSection: '' })
                        })
                      }}
                      backLabel={invitingFromSettings ? undefined : accountsBackLabel}
                      onSendingChange={setInviteSending}
                    />
                  </fieldset>
                ) : query.account ? (
                  <>
                    {directAccount ? (
                      <>
                        {directAccount.authUserId !== userId && (
                          <>
                            <h2 className="title" dir="auto">
                              {directAccount.name}
                            </h2>
                            <p className="muted mt-2">
                              {directAccount.verifiedPhone ? (
                                <bdi dir="ltr">{directAccount.verifiedPhone}</bdi>
                              ) : ar ? (
                                'رقم الهاتف غير متاح'
                              ) : (
                                'Phone unavailable'
                              )}
                            </p>
                          </>
                        )}
                        {renderAccountEditor(directAccount)}
                      </>
                    ) : (
                      <p>{ar ? 'الحساب غير متاح' : 'Account unavailable'}</p>
                    )}
                  </>
                ) : (
                  <>
                    <AccountsDirectory
                      accounts={board.accounts}
                      userId={userId}
                      now={now}
                      search={accountSearch}
                      setSearch={setAccountSearch}
                      parent={<WorkspaceBackButton {...settingsBack} />}
                      actions={
                        <>
                          <button
                            type="button"
                            className="icon-button shrink-0"
                            aria-label={createAccountsLabel}
                            title={createAccountsLabel}
                            disabled={!canInvite}
                            onClick={() => {
                              setInvitingFromAccounts(true)
                              window.scrollTo(0, 0)
                            }}
                          >
                            <Plus size={22} aria-hidden="true" />
                          </button>
                          {refreshButton}
                        </>
                      }
                      hasPerson={(account) =>
                        !!(accountStudentId(account) || accountTeacherId(account))
                      }
                      renderEditor={renderAccountEditor}
                    />
                    {legacyPendingTeachers.length > 0 && (
                      <section className="mt-5 space-y-2">
                        <h3 className="font-semibold">
                          {ar ? 'معلمون بدون حسابات' : 'Teachers without accounts'}
                        </h3>
                        {legacyPendingTeachers.map((teacher) => (
                          <PendingTeacherForm
                            key={teacher.id}
                            teacher={teacher}
                            ar={ar}
                            disabled={busy || readOnly}
                            save={save}
                          />
                        ))}
                      </section>
                    )}
                  </>
                )}
              </section>
            )}
            {selectedSection === 'teachers' &&
              (editingTeacherId ? (
                editingTeacher ? (
                  <>
                    <TeacherProfileForm
                      key={editingTeacher.teacherId}
                      teacher={editingTeacher}
                      disabled={busy || readOnly}
                      save={save}
                      ar={ar}
                    />
                    {renderPersonAccountAccess(
                      { role: 'teacher', teacherId: editingTeacher.teacherId },
                      editingTeacher.phone,
                      editingTeacher.active,
                    )}
                  </>
                ) : (
                  <p>{ar ? 'المعلم غير متاح' : 'Teacher unavailable'}</p>
                )
              ) : (
                <TeacherDirectory
                  teachers={teacherDirectory}
                  open={(rosterTeacher) => openChildView({ rosterTeacher })}
                  ar={ar}
                  parent={<WorkspaceBackButton {...settingsBack} />}
                  actions={refreshButton}
                />
              ))}
            {selectedSection === 'students' && (
              <section className="panel role-section">
                {showStudentTable && (
                  <TableToolbar
                    model={studentTable}
                    className="role-students-toolbar mb-4"
                    actions={
                      <>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={addStudentLabel}
                          title={addStudentLabel}
                          onClick={() =>
                            openChildView({
                              view: 'add-student',
                              settingsSection: 'students',
                              student: '',
                            })
                          }
                        >
                          <UserRoundPlus size={22} aria-hidden="true" />
                        </button>
                        {refreshButton}
                      </>
                    }
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <WorkspaceBackButton {...settingsBack} />
                      <h1 className="title">{directoryTitle}</h1>
                    </div>
                  </TableToolbar>
                )}
                {editingStudentId && !linkedStudent && (
                  <p>
                    {ar
                      ? '\u0627\u0644\u0637\u0627\u0644\u0628 \u063a\u064a\u0631 \u0645\u062a\u0627\u062d'
                      : 'Student unavailable'}
                  </p>
                )}
                {(initialCreateStudent || linkedStudent) && (
                  <StudentForm
                    key={linkedStudent?.studentId ?? (courseId || 'new')}
                    student={linkedStudent ?? null}
                    teachers={board.teachers}
                    busy={busy || readOnly || (!!courseId && !courseName)}
                    ar={ar}
                    courseId={courseId}
                    courses={ledger.courses}
                    save={async (value, enrollments, onIdentityConflict) => {
                      const source = window.location.search
                      const path = enrollments.length
                        ? '/api/admin/students/enroll'
                        : '/api/admin/students'
                      const { expectedGroup, ...student } = value
                      const editingLevel = expectedGroup !== undefined
                      const body = enrollments.length ? { student, enrollments } : value
                      if (
                        (await save(path, body, editingLevel, onIdentityConflict)) &&
                        window.location.search === source
                      ) {
                        if (initialCreateStudent) {
                          returnFromNewStudent()
                          return
                        }
                        returnFromEdit()
                      }
                    }}
                    cancel={() => {
                      if (initialCreateStudent) {
                        returnFromNewStudent()
                        return
                      }
                      returnFromEdit()
                    }}
                  />
                )}
                {showStudentTable && (
                  <div
                    className="role-table-scroll"
                    role="region"
                    aria-label={ar ? 'قائمة الطلاب' : 'Student list'}
                    tabIndex={0}
                  >
                    <table className="mobile-record-table role-table role-students-table">
                      <TableHeader model={studentTable} actions />
                      <tbody>
                        {studentTable.rows.map((student) => {
                          const level = formatLevel(student.group)
                          return (
                            <tr key={student.studentId}>
                              <td
                                className="role-student-first"
                                data-label={ar ? 'الاسم الأول' : 'First name'}
                              >
                                <bdi>
                                  {student.firstName}
                                  {student.lastName && (
                                    <span className="role-student-mobile-family">
                                      {` ${student.lastName}`}
                                    </span>
                                  )}
                                </bdi>
                              </td>
                              <td
                                className={
                                  student.lastName
                                    ? 'role-student-last'
                                    : 'role-student-last role-student-empty'
                                }
                                data-label={ar ? 'اسم العائلة' : 'Last name'}
                              >
                                <bdi>{student.lastName || '—'}</bdi>
                              </td>
                              <td
                                className={
                                  level
                                    ? 'role-student-level'
                                    : 'role-student-level role-student-empty'
                                }
                                data-label={ar ? 'المستوى' : 'Level'}
                              >
                                <bdi>{level}</bdi>
                              </td>
                              <td
                                className={
                                  student.whatsapp
                                    ? 'roster-student-phone'
                                    : 'roster-student-phone role-student-empty'
                                }
                                data-label={ar ? 'واتساب' : 'WhatsApp'}
                              >
                                {student.whatsapp ? <PhoneNumber value={student.whatsapp} /> : '—'}
                              </td>
                              <td
                                className={
                                  student.location
                                    ? 'role-student-meta'
                                    : 'role-student-meta role-student-empty'
                                }
                                data-label={ar ? 'المنطقة' : 'Location'}
                              >
                                <bdi>{student.location || '—'}</bdi>
                              </td>
                              <td
                                className={
                                  student.birthYear == null
                                    ? 'role-student-meta role-student-empty'
                                    : 'role-student-meta'
                                }
                                data-label={ar ? 'سنة الميلاد' : 'Birth year'}
                              >
                                {student.birthYear ?? '—'}
                              </td>
                              <td
                                className="role-student-meta"
                                data-label={ar ? 'المعلم' : 'Teacher'}
                              >
                                <bdi>
                                  {board.teachers.find(
                                    (teacher) => teacher.teacherId === student.teacherId,
                                  )?.name ?? (ar ? 'غير معين' : 'Unassigned')}
                                </bdi>
                              </td>
                              {showFatherColumn && (
                                <td
                                  className={
                                    student.fatherName
                                      ? 'role-student-meta order-10'
                                      : 'role-student-empty'
                                  }
                                  data-label={ar ? 'اسم الأب' : 'Father’s name'}
                                >
                                  <span className="md:hidden">
                                    {ar ? 'اسم الأب' : 'Father’s name'}{' '}
                                  </span>
                                  <bdi>{student.fatherName || '—'}</bdi>
                                </td>
                              )}
                              <td
                                className="role-student-edit"
                                data-label={ar ? 'الإجراءات' : 'Actions'}
                              >
                                <button
                                  type="button"
                                  className="icon-button"
                                  aria-label={editLabel}
                                  title={editLabel}
                                  onClick={() => openChildView({ student: student.studentId })}
                                >
                                  <Pencil size={18} aria-hidden="true" />
                                </button>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}
            {linkedStudent &&
              renderPersonAccountAccess(
                { role: 'student', studentId: linkedStudent.studentId },
                linkedStudent.whatsapp,
              )}
          </>
        )}
      </main>
    </div>
  )
}

function PendingTeacherForm({
  teacher,
  ar,
  disabled,
  save,
}: {
  teacher: Board['pendingTeachers'][number]
  ar: boolean
  disabled: boolean
  save: (path: string, input: unknown) => Promise<boolean>
}) {
  const [phone, setPhone] = useState(teacher.phone ?? '')
  const [invalid, setInvalid] = useState(false)
  return (
    <details className="role-account">
      <summary>
        <strong className="account-summary-name" dir="auto">
          {teacher.name}
        </strong>
        <ChevronDown className="account-chevron" size={18} aria-hidden="true" />
      </summary>
      <form
        className="account-editor role-fields"
        onSubmit={(event) => {
          event.preventDefault()
          if (disabled) return
          const parsed = teacherPhoneInputSchema.safeParse({
            teacherId: teacher.id,
            phone,
            phoneConfirmed: true,
          })
          setInvalid(!parsed.success)
          if (parsed.success) void save('/api/admin/teachers/phone', parsed.data)
        }}
      >
        <label>
          {ar ? 'رقم هاتف الدخول' : 'Sign-in phone number'}
          <input
            type="tel"
            dir="ltr"
            required
            maxLength={40}
            value={phone}
            onChange={(event) => {
              setPhone(event.target.value)
              setInvalid(false)
            }}
          />
        </label>
        {invalid && (
          <p role="alert">
            {ar
              ? 'أدخل رقم هاتف صحيحاً مع رمز البلد.'
              : 'Enter a valid phone number with country code.'}
          </p>
        )}
        <button type="submit" className="secondary" disabled={disabled || !phone.trim()}>
          {ar ? 'تأكيد الرقم' : 'Confirm phone'}
        </button>
      </form>
    </details>
  )
}
function AccountForm({
  account,
  now,
  personEditor,
  userId,
  students,
  busy,
  offline,
  save,
  ar,
}: {
  account: Account
  now: number
  personEditor: boolean
  userId: string
  students: Student[]
  busy: boolean
  offline: boolean
  save: (path: string, body: unknown) => Promise<boolean>
  ar: boolean
}) {
  const [grantDraft, setGrantDraft] = useState<{
    role?: NonNullable<Account['role']>
    name?: string
    studentId?: string
    expires?: string
  }>({})
  const [phoneDraft, setPhoneDraft] = useState<string | null>(null)
  const verifiedPhone = phoneDraft ?? account.verifiedPhone ?? ''
  const role = grantDraft.role ?? account.role ?? 'teacher'
  const name = grantDraft.name ?? account.name
  const studentId = grantDraft.studentId ?? account.studentId ?? ''
  const status = accountStatus(account, now)
  const reactivating = personEditor && status !== 'active' && role === account.role
  const [reset, setReset] = useState<
    | { kind: 'idle' | 'pending' | 'failed' }
    | { kind: 'done'; credentials: z.infer<typeof neonAdminGeneratedPasswordResetResponseSchema> }
  >({ kind: 'idle' })
  const resetButton = useRef<HTMLButtonElement>(null)
  const [signInLink, setSignInLink] = useState<
    { kind: 'idle' | 'pending' | 'failed' } | { kind: 'done'; code: string }
  >({ kind: 'idle' })
  const signInLinkButton = useRef<HTMLButtonElement>(null)
  const canCreateSignInLink =
    status === 'active' &&
    account.verifiedPhone &&
    (account.role === 'student' || account.role === 'teacher')
  const phoneId = useId()
  const expires =
    grantDraft.expires ??
    (() => {
      if (!account.expiresAt) return ''
      const date = new Date(account.expiresAt)
      return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
    })()
  const saving = busy || reset.kind === 'pending' || signInLink.kind === 'pending'
  const expiredReactivation = reactivating && !!expires && new Date(expires).getTime() <= now
  const saveLabel = reactivating
    ? ar
      ? 'إعادة تفعيل الوصول'
      : 'Reactivate access'
    : role === 'teacher'
      ? ar
        ? 'حفظ بيانات المعلم'
        : 'Save teacher'
      : ar
        ? 'حفظ الحساب'
        : 'Save account'
  async function createSignInLink() {
    if (offline || !canCreateSignInLink) return
    setSignInLink({ kind: 'pending' })
    try {
      const { code } = signInLinkResponseSchema.parse(
        await request('/api/admin/accounts/create-sign-in-link', userId, {
          authUserId: account.authUserId,
        }),
      )
      setSignInLink({ kind: 'done', code })
    } catch {
      setSignInLink({ kind: 'failed' })
    }
  }
  async function resetPassword() {
    if (offline) return
    setReset({ kind: 'pending' })
    try {
      const credentials = neonAdminGeneratedPasswordResetResponseSchema.parse(
        await request('/api/admin/accounts/reset-password-generated', userId, {
          authUserId: account.authUserId,
        }),
      )
      setReset({ kind: 'done', credentials })
    } catch {
      setReset({ kind: 'failed' })
    }
  }
  return (
    <>
      <div className="account-editor">
        {personEditor && (
          <dl className="person-account-status">
            <dt>{ar ? 'حالة الحساب' : 'Account status'}</dt>
            <dd>{accountStatusLabels(ar)[status]}</dd>
          </dl>
        )}
        <form
          className="account-details role-fields"
          onSubmit={(event) => {
            event.preventDefault()
            if (saving || expiredReactivation) return
            const date = expires ? new Date(expires) : null
            if (date && Number.isNaN(date.getTime())) return
            const expiresAt = date?.toISOString() ?? null
            const input =
              role === 'administrator'
                ? { role, authUserId: account.authUserId, name }
                : role === 'teacher'
                  ? { role, authUserId: account.authUserId, name, expiresAt }
                  : { role, authUserId: account.authUserId, studentId, expiresAt }
            const parsed = neonAdminGrantSchema.safeParse(input)
            if (parsed.success)
              void save('/api/admin/accounts/grant', parsed.data).then((saved) => {
                if (saved) setGrantDraft((draft) => (draft === grantDraft ? {} : draft))
              })
          }}
        >
          <label>
            {ar ? 'الدور' : 'Role'}
            <select
              value={role}
              onChange={(event) => {
                const v = z.enum(['administrator', 'teacher', 'student']).parse(event.target.value)
                setGrantDraft((draft) => ({ ...draft, role: v }))
              }}
            >
              <option value="administrator">{ar ? 'مسؤول' : 'Administrator'}</option>
              <option value="teacher">{ar ? 'معلم' : 'Teacher'}</option>
              <option value="student">{ar ? 'طالب' : 'Student'}</option>
            </select>
          </label>
          {role === 'student' ? (
            <label>
              {ar ? 'الطالب' : 'Student'}
              <select
                required
                value={studentId}
                onChange={(e) =>
                  setGrantDraft((draft) => ({ ...draft, studentId: e.target.value }))
                }
              >
                <option value="">{ar ? 'اختر طالباً' : 'Choose a student'}</option>
                {students.map((student) => (
                  <option key={student.studentId} value={student.studentId}>
                    {student.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            (!personEditor || role !== account.role) && (
              <label>
                {ar ? 'الاسم' : 'Name'}
                <input
                  required
                  maxLength={100}
                  dir="auto"
                  value={name}
                  onChange={(e) => setGrantDraft((draft) => ({ ...draft, name: e.target.value }))}
                />
              </label>
            )
          )}
          {role !== 'administrator' && (
            <label>
              {ar ? 'انتهاء الصلاحية (اختياري)' : 'Expires (optional)'}
              <input
                type="datetime-local"
                value={expires}
                onChange={(e) => setGrantDraft((draft) => ({ ...draft, expires: e.target.value }))}
              />
            </label>
          )}
          <button type="submit" className="primary" disabled={saving || expiredReactivation}>
            {saveLabel}
          </button>
          {expiredReactivation && (
            <p className="muted basis-full">
              {ar
                ? 'غيّر تاريخ انتهاء الصلاحية إلى تاريخ مستقبلي أو اتركه فارغاً لإعادة تفعيل الوصول.'
                : 'To reactivate access, choose a future expiration date or leave it blank.'}
            </p>
          )}
        </form>
        <div className="account-access">
          <div className="account-phone">
            <label htmlFor={phoneId}>{ar ? 'رقم هاتف الدخول' : 'Sign-in phone number'}</label>
            <p className="muted" id={`${phoneId}-help`}>
              {ar
                ? 'تحقق من الرقم مع صاحب الحساب قبل تأكيده.'
                : 'Check the number with the account holder before confirming.'}
            </p>
            <div className="account-phone-controls">
              <input
                id={phoneId}
                type="tel"
                dir="ltr"
                value={verifiedPhone}
                onChange={(event) => setPhoneDraft(event.target.value)}
              />
              <button
                type="button"
                className="secondary"
                aria-describedby={`${phoneId}-help`}
                disabled={saving || !account.active || !verifiedPhone.trim()}
                onClick={() =>
                  void save('/api/admin/accounts/verify-phone', {
                    authUserId: account.authUserId,
                    phone: verifiedPhone,
                    phoneConfirmed: true,
                  }).then((saved) => {
                    if (saved) setPhoneDraft((draft) => (draft === phoneDraft ? null : draft))
                  })
                }
              >
                {ar ? 'تأكيد الرقم' : 'Confirm phone'}
              </button>
            </div>
          </div>
          <div className="account-access-actions">
            {(account.role === 'student' || account.role === 'teacher') && (
              <button
                ref={signInLinkButton}
                type="button"
                className="secondary"
                disabled={offline || saving || !canCreateSignInLink}
                onClick={() => void createSignInLink()}
              >
                {ar ? 'إنشاء رابط تسجيل الدخول' : 'Create sign-in link'}
              </button>
            )}
            <button
              ref={resetButton}
              type="button"
              className="secondary"
              disabled={saving || !account.verifiedPhone}
              onClick={() => void resetPassword()}
            >
              {ar ? 'إعادة تعيين كلمة المرور' : 'Reset password'}
            </button>
            <button
              type="button"
              className="secondary"
              disabled={saving || !account.active}
              onClick={() =>
                void save(
                  '/api/admin/accounts/disable',
                  neonAdminDisableSchema.parse({ authUserId: account.authUserId }),
                )
              }
            >
              {ar ? 'تعطيل الوصول' : 'Disable access'}
            </button>
          </div>
        </div>
        {signInLink.kind === 'failed' && (
          <p role="alert">
            {ar
              ? 'تعذّر إنشاء رابط تسجيل الدخول. حاول مجدداً.'
              : 'Could not create the sign-in link. Try again.'}
          </p>
        )}
        {reset.kind === 'failed' && (
          <p role="alert">
            {ar
              ? 'تعذر تأكيد إعادة التعيين. قد تكون كلمة المرور قد تغيرت. حاول مجدداً.'
              : 'The reset could not be confirmed. The password may have changed. Try again.'}
          </p>
        )}
      </div>
      {!offline && signInLink.kind === 'done' && (
        <AccountMessage
          ar={ar}
          title={ar ? 'رابط تسجيل الدخول' : 'Sign-in link'}
          label={ar ? 'رسالة تسجيل الدخول' : 'Sign-in message'}
          text={(courseId) =>
            signInLinkMessage(account.name, signInLink.code, ar, window.location.origin, courseId)
          }
          coursePickerUserId={account.role === 'teacher' ? userId : undefined}
          dismiss={() => {
            setSignInLink({ kind: 'idle' })
            signInLinkButton.current?.focus()
          }}
        />
      )}
      {!offline && reset.kind === 'done' && (
        <PasswordResetMessage
          ar={ar}
          name={account.name}
          credentials={reset.credentials}
          dismiss={() => {
            setReset({ kind: 'idle' })
            resetButton.current?.focus()
          }}
        />
      )}
    </>
  )
}

function PasswordResetMessage({
  ar,
  name,
  credentials,
  dismiss,
}: {
  ar: boolean
  name: string
  credentials: z.infer<typeof neonAdminGeneratedPasswordResetResponseSchema>
  dismiss: () => void
}) {
  const url = window.location.origin + phoneSignInPath
  const phone =
    credentials.loginMethod === 'phone'
      ? credentials.loginIdentifier
      : ar
        ? 'رقم الهاتف غير متاح'
        : 'Phone unavailable'
  const text = ar
    ? `مرحباً ${name}،\nتمت إعادة تعيين كلمة المرور. افتح الرابط وأدخل رقم هاتفك وكلمة المرور للدخول إلى وارتق.\n${url}\nرقم الهاتف: ${phone}\nكلمة المرور المؤقتة: ${credentials.temporaryPassword}`
    : `Hello ${name},\nYour Wartaq password has been reset. Open this link and enter your phone number and password to use Wartaq.\n${url}\nPhone: ${phone}\nTemporary password: ${credentials.temporaryPassword}`
  return (
    <AccountMessage
      ar={ar}
      title={ar ? 'تمت إعادة تعيين كلمة المرور' : 'Password reset'}
      label={ar ? 'رسالة إعادة التعيين' : 'Reset message'}
      text={text}
      dismiss={dismiss}
    />
  )
}

function AccountMessage({
  ar,
  title,
  label,
  text,
  coursePickerUserId,
  dismiss,
}: {
  ar: boolean
  title: string
  label: string
  text: string | ((courseId: string) => string)
  coursePickerUserId?: string
  dismiss: () => void
}) {
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const message = useRef<HTMLTextAreaElement>(null)
  const [courseId, setCourseId] = useState('')
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'manual'>('idle')
  const value = typeof text === 'string' ? text : text(courseId)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    const close = () => element?.close()
    window.addEventListener('pagehide', close)
    return () => window.removeEventListener('pagehide', close)
  }, [])
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      if (message.current?.value === value) setCopyStatus('copied')
    } catch {
      const field = message.current
      if (!field || field.value !== value) return
      field.focus({ preventScroll: true })
      field.select()
      setCopyStatus('manual')
    }
  }
  return (
    <dialog ref={dialog} className="grade-dialog" aria-labelledby={titleId} onClose={dismiss}>
      <div className="grid gap-2">
        <h3 id={titleId} className="text-lg font-semibold">
          {title}
        </h3>
        <p className="muted">
          {ar
            ? 'أرسل هذه الرسالة إلى صاحب الحساب بشكل خاص.'
            : 'Send this message privately to the account holder.'}
        </p>
        {coursePickerUserId && (
          <InvitationCoursePicker
            userId={coursePickerUserId}
            ar={ar}
            courseId={courseId}
            chooseCourse={(course) => {
              setCourseId(course)
              setCopyStatus('idle')
            }}
          />
        )}
        <label>
          {label}
          <textarea
            ref={message}
            className="invite-message"
            readOnly
            rows={7}
            dir={ar ? 'rtl' : 'ltr'}
            value={value}
          />
        </label>
        <p role="status" className="muted">
          {copyStatus === 'copied' && (ar ? 'تم نسخ الرسالة' : 'Message copied')}
          {copyStatus === 'manual' &&
            (ar ? 'الرسالة محددة، انسخها يدوياً.' : 'The message is selected. Copy it manually.')}
        </p>
        <div className="role-actions">
          <button type="button" className="primary inline-flex items-center gap-2" onClick={copy}>
            <Copy size={16} aria-hidden="true" />
            {ar ? 'نسخ الرسالة' : 'Copy message'}
          </button>
          <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
            {ar ? 'إغلاق' : 'Close'}
          </button>
        </div>
      </div>
    </dialog>
  )
}

function StudentForm({
  student,
  teachers,
  busy,
  ar,
  save,
  cancel,
  courseId,
  courses,
}: {
  student: Student | null
  teachers: Board['teachers']
  busy: boolean
  ar: boolean
  save: (
    value: z.infer<typeof neonAdminStudentWriteSchema>,
    enrollments: NewEnrollments,
    onIdentityConflict: (error: StudentNameError) => void,
  ) => Promise<void>
  cancel: () => void
  courseId: string
  courses: ReturnType<typeof useStaffReplica>['courses']
}) {
  const [studentId] = useState(() => student?.studentId ?? crypto.randomUUID())
  const [firstName, setFirstName] = useState(student?.firstName ?? '')
  const [lastName, setLastName] = useState(student?.lastName ?? '')
  const [nameError, setNameError] = useState<'required' | 'length' | ''>('')
  const [initialGroup] = useState(student?.group)
  const [group, setGroup] = useState(initialGroup ?? '')
  const savedWhatsapp = student?.whatsapp ?? ''
  const [whatsapp, setWhatsapp] = usePhoneDraft(savedWhatsapp)
  const [initialContactPhones] = useState(() => studentContactPhoneValues(student))
  const [contactPhones, setContactPhones] = useState(initialContactPhones)
  const [location, setLocation] = useState(student?.location ?? '')
  const identity = useStudentIdentity(student)
  const [teacherId, setTeacherId] = useState(student?.teacherId ?? '')
  const [selectedCourses, setSelectedCourses] = useState<
    Record<string, { id: string; teacherId: string; selected: boolean }>
  >(() =>
    courseId && !student
      ? { [courseId]: { id: crypto.randomUUID(), teacherId: '', selected: true } }
      : {},
  )
  const courseChoices = courses.filter(
    (course) => course.open || course.id === courseId || selectedCourses[course.id]?.selected,
  )
  const unavailableCourses = Object.entries(selectedCourses).filter(
    ([id, entry]) => entry.selected && !courseChoices.some((course) => course.id === id),
  )
  return (
    <form
      className="role-editor"
      onSubmit={(e) => {
        e.preventDefault()
        if (busy || unavailableCourses.length) return
        if (!firstName.trim()) {
          setNameError('required')
          return
        }
        if ([firstName.trim(), lastName.trim()].filter(Boolean).join(' ').length > 200) {
          setNameError('length')
          return
        }
        setNameError('')
        const identityFields = identity.read({ showYear: true })
        if (!identityFields) return
        const value = neonAdminStudentWriteSchema.safeParse({
          studentId,
          firstName,
          lastName,
          ...identityFields,
          group,
          expectedGroup:
            initialGroup !== undefined && group.trim() !== initialGroup.trim()
              ? initialGroup
              : undefined,
          whatsapp:
            !student || whatsapp.trim() !== savedWhatsapp.trim()
              ? whatsapp.trim() || null
              : undefined,
          ...studentContactPhoneChanges(contactPhones, initialContactPhones),
          location: location || null,
          teacherId: student ? teacherId || null : null,
        })
        if (value.success)
          void save(
            value.data,
            Object.entries(selectedCourses)
              .filter(([, entry]) => entry.selected)
              .map(([courseId, entry]) => ({
                id: entry.id,
                courseId,
                teacherId: entry.teacherId || null,
              })),
            identity.require,
          )
      }}
    >
      <div className="role-fields">
        <label>
          {ar ? 'الاسم الأول' : 'First name'}
          <input
            required
            maxLength={200}
            dir="auto"
            value={firstName}
            readOnly={busy}
            onChange={(e) => {
              setFirstName(e.target.value)
              identity.changeName()
            }}
          />
        </label>
        <label>
          {ar ? 'اسم العائلة' : 'Last name'}
          <input
            maxLength={200}
            dir="auto"
            value={lastName}
            readOnly={busy}
            onChange={(e) => {
              setLastName(e.target.value)
              identity.changeName()
            }}
          />
        </label>
        <StudentIdentityFields
          identity={identity}
          ar={ar}
          busy={busy}
          showFather={!!student}
          showYear
        />
        <label>
          {ar ? 'المستوى' : 'Level'}
          <LevelInput
            maxLength={100}
            dir="auto"
            value={group}
            onChange={(e) => setGroup(e.target.value)}
          />
        </label>
        <label>
          {ar ? 'رقم واتساب' : 'WhatsApp number'}
          <input
            type="tel"
            dir="ltr"
            maxLength={40}
            value={whatsapp}
            onChange={(e) => setWhatsapp(e.target.value)}
          />
        </label>
        <label>
          {ar ? 'المنطقة' : 'Location'}
          <input
            maxLength={200}
            dir="auto"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
          />
        </label>
        {student && (
          <label>
            {ar ? 'المعلم' : 'Teacher'}
            <select value={teacherId} onChange={(e) => setTeacherId(e.target.value)}>
              <option value="">{ar ? 'غير معين' : 'Unassigned'}</option>
              {teachers
                .filter((teacher) => teacher.active || teacher.teacherId === student?.teacherId)
                .map((teacher) => (
                  <option key={teacher.teacherId} value={teacher.teacherId}>
                    {teacher.name}
                  </option>
                ))}
            </select>
          </label>
        )}
      </div>
      <StudentContactPhones
        phones={contactPhones}
        onChange={setContactPhones}
        ar={ar}
        readOnly={busy}
      />
      {!student && (
        <fieldset className="mt-4 min-w-0">
          <legend>{ar ? 'الدورات (اختياري)' : 'Courses (optional)'}</legend>
          {courseChoices.length === 0 && !courseId && (
            <p className="muted">{ar ? 'لا توجد دورات مفتوحة.' : 'No open courses.'}</p>
          )}
          <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
            {courseChoices.map((course) => {
              const entry = selectedCourses[course.id]
              return (
                <div key={course.id} className="min-w-0 max-w-full">
                  <label className="min-h-11 flex-row items-center">
                    <input
                      type="checkbox"
                      checked={entry?.selected ?? false}
                      disabled={course.id === courseId}
                      onChange={(event) =>
                        setSelectedCourses((current) => ({
                          ...current,
                          [course.id]: {
                            id: current[course.id]?.id ?? crypto.randomUUID(),
                            teacherId: current[course.id]?.teacherId ?? '',
                            selected: event.target.checked,
                          },
                        }))
                      }
                    />
                    <span className="wrap-anywhere" dir="auto">
                      {course.name}
                    </span>
                  </label>
                  {entry?.selected && (
                    <label className="wrap-anywhere">
                      {ar ? `المعلم للدورة ${course.name}` : `Teacher for ${course.name}`}
                      <select
                        value={entry.teacherId}
                        onChange={(event) =>
                          setSelectedCourses((current) => ({
                            ...current,
                            [course.id]: { ...entry, teacherId: event.target.value },
                          }))
                        }
                      >
                        <option value="">{ar ? 'غير معين' : 'Unassigned'}</option>
                        {teachers
                          .filter((teacher) => teacher.active)
                          .map((teacher) => (
                            <option key={teacher.teacherId} value={teacher.teacherId}>
                              {teacher.name}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                </div>
              )
            })}
          </div>
          {unavailableCourses.length > 0 && !unavailableCourses.some(([id]) => id === courseId) && (
            <div className="mt-2">
              <p role="alert">
                {ar ? 'بعض الدورات المختارة غير متاحة.' : 'Some selected courses are unavailable.'}
              </p>
              <button
                className="secondary"
                type="button"
                onClick={() =>
                  setSelectedCourses((current) =>
                    Object.fromEntries(
                      Object.entries(current).filter(([id]) =>
                        courseChoices.some((course) => course.id === id),
                      ),
                    ),
                  )
                }
              >
                {ar ? 'إزالة الدورات غير المتاحة' : 'Remove unavailable courses'}
              </button>
            </div>
          )}
        </fieldset>
      )}
      {nameError && (
        <p role="alert">
          {nameError === 'required'
            ? ar
              ? 'الاسم الأول مطلوب.'
              : 'First name is required.'
            : ar
              ? 'يجب ألا يزيد الاسم الكامل عن 200 حرف.'
              : 'The full name must contain at most 200 characters.'}
        </p>
      )}
      <div className="role-actions">
        <button className="primary" disabled={busy || unavailableCourses.length > 0}>
          {ar ? 'حفظ الطالب' : 'Save student'}
        </button>
        <button className="secondary" type="button" onClick={cancel}>
          {ar ? 'إلغاء' : 'Cancel'}
        </button>
      </div>
    </form>
  )
}
