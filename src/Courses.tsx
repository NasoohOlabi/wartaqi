import { Toast } from '@base-ui/react/toast'
import './course-sections.css'
import { WorkspaceBackButton } from './WorkspaceBackButton'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { Community } from './Community'
import { whatsAppPages } from './whatsAppPages'
import { RowActions } from './RowActions'
import { formatLevel } from './levelFormat'
import { TableControls, TableHeader, TableToolbar } from './DataTable'
import { useDataTable } from './useDataTable'
import { useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { pointerIntersection } from '@dnd-kit/collision'
import { Accessibility } from '@dnd-kit/dom'
import {
  DragDropProvider,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useDragOperation,
} from '@dnd-kit/react'
import { useAdminBoardReplica } from './useRoleReplica'
import {
  ArrowRightLeft,
  ChevronDown,
  Download,
  GripVertical,
  MessageCircle,
  Pencil,
  Plus,
  Save,
} from 'lucide-react'
import {
  accountProfileLabel,
  enrollmentAssignmentSchema,
  neonAdminBoardSchema,
  type Course,
  type Enrollment,
  type EnrollmentAssignment,
} from '../shared/neon'
import type { AttendanceRecord } from '../shared/effectiveAttendance'
import {
  courseAttendanceRatios,
  missingCourseScores,
  savedGradeResult,
} from '../shared/courseGrading'
import { applyGradeChanges, gradeValuesSchema, type GradeValues } from '../shared/gradeSync'
import { gradeAcceptedEvent, gradeScope, queueGradeEdit, useGradeQueue } from './gradeSync'
import type { CachedAccess } from './offlineAccess'
import { CourseExportDialog } from './CourseExportDialog'
import { CourseSwipeRow } from './CourseSwipeRow'
import { newEditVersion } from './accountRequest'
import { NeonRequestError, request } from './neon'
import { captureAccountRequestScope } from './sanadQuery'
import { useLanguage } from './useLanguage'
import {
  backToSettings,
  courseListBack,
  openChildView,
  setQuery,
  useQueryState,
} from './queryState'
import { createStudentSearch } from './studentSearch'
import { studentDisplayNames } from './studentDisplayName'

type Board = ReturnType<typeof neonAdminBoardSchema.parse>

type Draft = { id?: string; teacherId?: string }

const mobileCourseRoster = '(max-width: 700px)'

function useMobileCourseRoster() {
  const [mobile, setMobile] = useState(() => window.matchMedia(mobileCourseRoster).matches)
  useEffect(() => {
    const media = window.matchMedia(mobileCourseRoster)
    const update = () => setMobile(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return mobile
}

type GroupMoveMember = {
  name: string
  enrollmentId: Enrollment['id']
  teacherId: Enrollment['teacherId']
}

type Group = {
  name: string
  members: (Pick<GroupMoveMember, 'name' | 'enrollmentId'> & Pick<Enrollment, 'level'>)[]
}

function GroupMember({
  name,
  level,
  enrollmentId,
  teacherId,
  canMove,
  ar,
  disabled,
  openMove,
}: GroupMoveMember & {
  level: Enrollment['level']
  canMove: boolean
  ar: boolean
  disabled: boolean
  openMove: (member: GroupMoveMember) => void
}) {
  const { ref, handleRef, isDragging } = useDraggable({
    id: enrollmentId,
    disabled: disabled || !canMove,
    data: { teacherId, name },
  })
  const moveLabel = ar ? `نقل ${name} إلى مجموعة` : `Move ${name} to group`
  const dragLabel = `${ar ? 'اسحب الطالب' : 'Drag student'}: ${name}`
  return (
    <li ref={ref} className={`course-group-member${isDragging ? ' is-dragging' : ''}`}>
      {canMove && (
        <button
          ref={handleRef}
          type="button"
          tabIndex={-1}
          className="course-group-grip"
          aria-label={dragLabel}
          title={dragLabel}
          disabled={disabled}
        >
          <GripVertical size={18} aria-hidden="true" />
        </button>
      )}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <bdi>{name}</bdi>{' '}
        {level && (
          <span className="roster-course-badge m-0! max-w-full align-middle text-sm">
            <span className="sr-only">{ar ? 'المستوى: ' : 'Level: '}</span>
            <bdi>{formatLevel(level)}</bdi>
          </span>
        )}
      </span>
      {canMove && (
        <button
          type="button"
          className="secondary course-group-move"
          aria-label={moveLabel}
          aria-haspopup="dialog"
          title={moveLabel}
          disabled={disabled}
          onClick={() => openMove({ name, enrollmentId, teacherId })}
        >
          <ArrowRightLeft size={18} aria-hidden="true" />
        </button>
      )}
    </li>
  )
}

function GroupSection({
  teacherId,
  group,
  canMove,
  ar,
  disabled,
  openMove,
  eligible,
}: {
  teacherId: Enrollment['teacherId']
  eligible: boolean
  group: Group
  canMove: boolean
  ar: boolean
  disabled: boolean
  openMove: (member: GroupMoveMember) => void
}) {
  const { source } = useDragOperation()
  const { ref, isDropTarget } = useDroppable({
    id: teacherId ?? 'unassigned',
    disabled: disabled || !eligible || source?.data?.teacherId === teacherId,
    collisionDetector: pointerIntersection,
  })
  return (
    <details ref={ref} className="rounded-lg border border-[var(--dark-border,#cde1df)] px-3">
      <summary
        data-course-group={teacherId ?? 'unassigned'}
        data-drop-target={isDropTarget || undefined}
        className={`course-group-target min-h-11 cursor-pointer py-2.5 font-medium [overflow-wrap:anywhere]${isDropTarget ? ' is-drop-target' : ''}`}
      >
        <bdi>{group.name}</bdi> ({group.members.length})
      </summary>
      {group.members.length ? (
        <ul className="space-y-2 pb-3">
          {group.members.map(({ name, enrollmentId, level }) => (
            <GroupMember
              key={enrollmentId}
              {...{ name, level, enrollmentId, teacherId, canMove, ar, disabled, openMove }}
            />
          ))}
        </ul>
      ) : (
        <p className="muted pb-3">{ar ? 'لا يوجد طلاب' : 'No students'}</p>
      )}
    </details>
  )
}

function CourseGroups({
  ar,
  board,
  enrollments,
  disabled,
  move,
}: {
  ar: boolean
  board: Board
  enrollments: Enrollment[]
  disabled: boolean
  move: (enrollmentId: string, teacherId: Enrollment['teacherId']) => void
}) {
  const [member, setMember] = useState<GroupMoveMember | null>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open) dialog.showModal()
  }, [member])
  function closeMove() {
    dialogRef.current?.close()
    setMember(null)
  }

  const unassigned = ar ? 'غير معيّن' : 'Unassigned'
  const groups = new Map<Enrollment['teacherId'], Group>()
  for (const teacher of board.teachers)
    groups.set(teacher.teacherId, { name: teacher.name, members: [] })
  groups.set(null, { name: unassigned, members: [] })
  const activeByStudent = new Map(
    enrollments.filter((entry) => entry.active).map((entry) => [entry.studentId, entry]),
  )
  const studentLabel = studentDisplayNames(board.students)
  for (const student of board.students) {
    const entry = activeByStudent.get(student.studentId)
    if (!entry) continue
    const group = groups.get(entry.teacherId) ?? {
      name: entry.teacherName ?? (ar ? 'معلم غير متاح' : 'Unavailable teacher'),
      members: [],
    }
    group.members.push({ name: studentLabel(student), enrollmentId: entry.id, level: entry.level })
    groups.set(entry.teacherId, group)
  }
  const destinations = [
    ...board.teachers.map(({ teacherId, name }) => ({ teacherId, name })),
    { teacherId: null, name: unassigned },
  ]
  const visibleGroups = [...groups].filter(
    ([teacherId, group]) => !teacherId || group.members.length,
  )
  return (
    <DragDropProvider
      sensors={[PointerSensor]}
      plugins={(defaults) => defaults.filter((plugin) => plugin !== Accessibility)}
      onDragEnd={(event) => {
        const { source, target } = event.operation
        if (event.canceled || disabled || !source || !target) return
        const enrollment = enrollments.find((entry) => entry.id === source.id && entry.active)
        const destination = destinations.find(
          (entry) => (entry.teacherId ?? 'unassigned') === target.id,
        )
        if (enrollment && destination && enrollment.teacherId !== destination.teacherId)
          move(enrollment.id, destination.teacherId)
      }}
    >
      {visibleGroups.map(([teacherId, group]) => (
        <GroupSection
          key={teacherId ?? 'unassigned'}
          {...{ teacherId, group, ar, disabled }}
          openMove={setMember}
          eligible={destinations.some((destination) => destination.teacherId === teacherId)}
          canMove={destinations.some((destination) => destination.teacherId !== teacherId)}
        />
      ))}
      {member && (
        <dialog
          ref={dialogRef}
          className="grade-dialog course-group-move-dialog rounded-xl border border-[var(--dark-border,#cde1df)]"
          aria-labelledby="group-move-title"
          dir={ar ? 'rtl' : 'ltr'}
          onCancel={(event) => {
            event.preventDefault()
            closeMove()
          }}
        >
          <h2 id="group-move-title" className="text-lg font-semibold [overflow-wrap:anywhere]">
            {ar ? 'نقل' : 'Move'} <bdi>{member.name}</bdi> {ar ? 'إلى مجموعة' : 'to group'}
          </h2>
          <div className="course-group-destinations">
            {destinations
              .filter((destination) => destination.teacherId !== member.teacherId)
              .map((destination) => (
                <button
                  key={destination.teacherId ?? 'unassigned'}
                  type="button"
                  className="secondary"
                  disabled={disabled}
                  onClick={() => {
                    closeMove()
                    move(member.enrollmentId, destination.teacherId)
                  }}
                >
                  <bdi>{destination.name}</bdi>
                </button>
              ))}
          </div>
          <button type="button" className="secondary justify-self-end" onClick={closeMove}>
            {ar ? 'إلغاء' : 'Cancel'}
          </button>
        </dialog>
      )}
      <DragOverlay className="course-group-overlay">
        {(source) => <bdi>{typeof source.data?.name === 'string' ? source.data.name : ''}</bdi>}
      </DragOverlay>
    </DragDropProvider>
  )
}

function CourseForm({
  course,
  ar,
  busy,
  submit,
}: {
  course?: Course
  ar: boolean
  busy: boolean
  submit: (id: string, name: string) => Promise<void>
}) {
  const [id] = useState(() => course?.id ?? crypto.randomUUID())
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        const name = new FormData(event.currentTarget).get('name')
        if (typeof name === 'string') void submit(id, name)
      }}
    >
      <label>
        {ar ? 'اسم الدورة' : 'Course name'}
        <input
          name="name"
          autoComplete="off"
          data-protonpass-ignore="true"
          required
          maxLength={200}
          defaultValue={course?.name ?? ''}
        />
      </label>
      <button className="primary" disabled={busy}>
        {ar ? 'حفظ الدورة' : 'Save course'}
      </button>
    </form>
  )
}

function CourseLevelEditor({
  entry,
  name,
  ar,
  disabled,
  save,
  iconOnly = false,
}: {
  entry: Enrollment
  name: string
  ar: boolean
  disabled: boolean
  save: (value: Extract<EnrollmentAssignment, { kind: 'level' }>) => void
  iconOnly?: boolean
}) {
  const [original, setOriginal] = useState<{ level: string }>()
  const dialog = useRef<HTMLDialogElement>(null)
  const editLabel = ar ? 'تعديل مستوى الدورة' : 'Edit course level'
  useEffect(() => {
    if (original) dialog.current?.showModal()
  }, [original])
  return (
    <>
      <button
        type="button"
        className={
          iconOnly
            ? 'icon-button'
            : 'secondary inline-flex min-h-11 min-w-11 max-w-full items-center gap-1 px-2 text-start'
        }
        title={editLabel}
        aria-label={`${editLabel}: ${name}`}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOriginal({ level: entry.level })}
      >
        {!iconOnly && <bdi>{formatLevel(entry.level) || '—'}</bdi>}
        <Pencil size={iconOnly ? 18 : 14} className="shrink-0" aria-hidden="true" />
      </button>
      {original && (
        <dialog
          ref={dialog}
          className="grade-dialog"
          aria-label={`${editLabel}: ${name}`}
          onClose={() => setOriginal(undefined)}
        >
          <h2 className="text-lg font-semibold [overflow-wrap:anywhere]">
            {editLabel} · <bdi>{name}</bdi>
          </h2>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              const parsed = enrollmentAssignmentSchema.safeParse({
                kind: 'level',
                id: entry.id,
                courseId: entry.courseId,
                originalLevel: original.level,
                level: new FormData(event.currentTarget).get('level'),
              })
              if (!parsed.success || parsed.data.kind !== 'level') return
              dialog.current?.close()
              if (parsed.data.level !== original.level) save(parsed.data)
            }}
          >
            <label>
              {ar ? 'مستوى الدورة' : 'Course level'}
              <input
                autoFocus
                name="level"
                maxLength={200}
                dir="auto"
                defaultValue={original.level}
              />
            </label>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
                {ar ? 'إلغاء' : 'Cancel'}
              </button>
              <button className="primary" disabled={disabled}>
                {ar ? 'حفظ' : 'Save'}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </>
  )
}

type CourseSection = 'students' | 'groups' | 'grades' | 'history' | 'edit'

function CourseSections({
  courseId,
  ar,
  current,
}: {
  courseId: string
  ar: boolean
  current: CourseSection
}) {
  const { settingsSection } = useQueryState()
  const sections: { id: CourseSection; label: string; accessible?: string }[] = [
    {
      id: 'students',
      label: ar ? 'الطلاب' : 'Students',
      accessible: ar ? 'إدارة طلاب الدورة' : 'Manage course students',
    },
    {
      id: 'groups',
      label: ar ? '\u0627\u0644\u0645\u062c\u0645\u0648\u0639\u0627\u062a' : 'Groups',
      accessible: ar
        ? '\u0625\u062f\u0627\u0631\u0629 \u0627\u0644\u0645\u062c\u0645\u0648\u0639\u0627\u062a'
        : 'Manage groups',
    },
    {
      id: 'grades',
      label: ar ? 'الدرجات' : 'Grades',
      accessible: ar ? 'درجات الدورة' : 'Course grades',
    },
    {
      id: 'history',
      label: ar ? 'السجل' : 'History',
      accessible: ar ? 'سجل الدورة' : 'Course history',
    },
    { id: 'edit', label: ar ? 'اسم الدورة' : 'Course name' },
  ]
  return (
    <nav aria-label={ar ? 'أقسام الدورة' : 'Course sections'} className="workspace-sections">
      {sections.map(({ id, label, accessible }) => (
        <a
          key={id}
          aria-label={accessible}
          onClick={(event) => {
            if (
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return
            event.preventDefault()
            if (current === id) return
            setQuery(
              {
                view: 'courses',
                course: courseId,
                courseView: id,
                tab: '',
                q: '',
                group: '',
                student: '',
              },
              true,
            )
          }}
          aria-current={current === id ? 'page' : undefined}
          href={`?${new URLSearchParams({
            page: 'app',
            view: 'courses',
            course: courseId,
            courseView: id,
            ...((settingsSection === 'hub' || settingsSection === 'courses') && {
              settingsSection,
            }),
          })}`}
        >
          {label}
        </a>
      ))}
    </nav>
  )
}

export function CoursePageHeader({
  course,
  ar,
  current,
  actions,
}: {
  course: Pick<Course, 'id' | 'name'>
  ar: boolean
  current: CourseSection
  actions?: React.ReactNode
}) {
  const section = {
    students: ar
      ? '\u0625\u062f\u0627\u0631\u0629 \u0627\u0644\u0637\u0644\u0627\u0628'
      : 'Manage students',
    groups: ar
      ? '\u0625\u062f\u0627\u0631\u0629 \u0627\u0644\u0645\u062c\u0645\u0648\u0639\u0627\u062a'
      : 'Manage groups',
    grades: ar ? '\u0627\u0644\u062f\u0631\u062c\u0627\u062a' : 'Grades',
    history: ar ? '\u0627\u0644\u0633\u062c\u0644' : 'History',
    edit: ar ? 'اسم الدورة' : 'Course name',
  }[current]
  const back = courseListBack(ar)
  return (
    <WorkspacePageHeader
      parent={<WorkspaceBackButton {...back} />}
      title={
        <>
          <bdi>{course.name}</bdi>
          {' \u2014 '}
          {section}
        </>
      }
      actions={actions}
    >
      <CourseSections courseId={course.id} ar={ar} current={current} />
    </WorkspacePageHeader>
  )
}

export function Courses({
  canWrite,
  userId,
  courses,
  enrollments,
  gradeEnrollments,
  attendance,
  refreshAfterWrite,
  defaultCourse,
  chooseDefault,
  cached,
}: {
  canWrite: boolean
  userId: string
  courses: Course[]
  enrollments: Enrollment[]
  gradeEnrollments: Enrollment[]
  attendance: AttendanceRecord[]
  refreshAfterWrite: () => Promise<boolean>
  defaultCourse: string
  chooseDefault: (course: string) => void
  cached?: CachedAccess
}) {
  const { language } = useLanguage()
  const ar = language === 'ar'
  const createCourseLabel = ar ? 'إنشاء دورة' : 'Create course'
  const editCourseLabel = ar ? 'تعديل' : 'Edit'
  const addStudentLabel = ar ? 'إضافة طالب جديد إلى هذه الدورة' : 'Add new student to this course'
  const query = useQueryState()
  const course = courses.find((item) => item.id === query.course)
  const whatsAppPage = whatsAppPages(ar).find((item) => item.destination === query.courseView)
  const { data: board, error: boardError, refresh: refreshBoard } = useAdminBoardReplica()
  const offline = Boolean(cached)
  const offlineRef = useRef(offline)
  useEffect(() => {
    offlineRef.current = offline
  }, [offline])
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [error, setError] = useState('')
  const { add: addToast, close: closeToast } = Toast.useToastManager()
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const [bulkTeacher, setBulkTeacher] = useState('unchanged')
  const [failedSaves, setFailedSaves] = useState<Record<string, () => void>>({})
  const [pendingMembership, setPendingMembership] = useState<Record<string, boolean>>({})
  const mobileRoster = useMobileCourseRoster()
  const [expandedStudent, setExpandedStudent] = useState<string>()
  const [revealedStudent, setRevealedStudent] = useState<string>()
  const [rosterTutorialCourse, setRosterTutorialCourse] = useState<string>()
  const [tutorialStudent, setTutorialStudent] = useState<string | null>()
  const teacherSelectRef = useRef<HTMLSelectElement>(null)
  const writeQueue = useRef<Promise<void>>(Promise.resolve())
  const readbackQueue = useRef<Promise<void>>(Promise.resolve())
  const pendingSaves = useRef(0)
  const lastEdit = useRef<ReturnType<typeof newEditVersion>>(undefined)
  function submit(
    path: string,
    body: unknown,
    onSuccess?: () => void,
    saveKey?: string,
    options?: {
      refreshOnly?: boolean
      membership?: { key: string; active: boolean }
      edit?: ReturnType<typeof newEditVersion>
      undo?: () => void
    },
  ) {
    const { refreshOnly = false, membership } = options ?? {}
    if (offline) return Promise.resolve(false)
    const isCurrent = captureAccountRequestScope(userId)
    const edit = options?.edit ?? (lastEdit.current = newEditVersion(lastEdit.current))
    if (membership)
      setPendingMembership((current) => ({ ...current, [membership.key]: membership.active }))
    pendingSaves.current += 1
    setBusy(true)
    const write = writeQueue.current.then(async () => {
      if (!isCurrent()) return
      if (offlineRef.current) throw new Error('Connect to Wartaq to save course changes.')
      if (!refreshOnly) await request(path, userId, body, true, edit)
    })
    writeQueue.current = write.catch(() => undefined)
    const operation = readbackQueue.current.then(async () => {
      setError('')
      if (saveKey)
        setFailedSaves((current) => {
          const next = { ...current }
          delete next[saveKey]
          return next
        })
      let writeSucceeded = refreshOnly
      try {
        await write
        if (!isCurrent()) return false
        writeSucceeded = true
        if (path === '/api/admin/courses/status') {
          await refreshBoard()
          if (!isCurrent()) return false
        }
        if (!(await refreshAfterWrite()) && saveKey)
          throw new Error('Could not refresh student changes')
        if (!isCurrent()) return false
        onSuccess?.()
        addToast({
          id: 'course-saved',
          type: 'course-saved',
          title: ar ? 'تم الحفظ' : 'Saved',
          actionProps: options?.undo
            ? {
                children: ar ? 'تراجع' : 'Undo',
                onClick: () => {
                  if (offlineRef.current || pendingSaves.current) return
                  closeToast('course-saved')
                  if (isCurrent()) options.undo?.()
                },
              }
            : undefined,
        })
        return true
      } catch (cause) {
        if (!isCurrent() || (cause instanceof NeonRequestError && cause.stale)) return false
        if (saveKey)
          setFailedSaves((current) => ({
            ...current,
            [saveKey]: () => {
              if (!isCurrent()) return
              void submit(path, body, onSuccess, saveKey, {
                refreshOnly: writeSucceeded,
                membership,
                edit,
                undo: options?.undo,
              })
            },
          }))
        else setError(cause instanceof Error ? cause.message : 'Save failed')
        return false
      } finally {
        if (membership)
          setPendingMembership((current) => {
            const next = { ...current }
            delete next[membership.key]
            return next
          })
        pendingSaves.current -= 1
        if (!pendingSaves.current) setBusy(false)
      }
    })
    readbackQueue.current = operation.then(() => undefined)
    return operation
  }
  const settingsCourseList = query.settingsSection === 'courses'
  const settingsShortcut = query.settingsSection === 'hub'
  const go = (courseView: string, courseId = query.course) => {
    const values = {
      courseView,
      course: courseId,
      q: '',
      group: '',
      student: '',
      ...(settingsShortcut && !courseView ? { settingsSection: 'courses' } : {}),
    }
    if (!query.courseView && courseView) openChildView(values)
    else setQuery(values, true)
  }
  const back = courseListBack(ar, { clearStudentFilters: true })
  const courseEntries = enrollments.filter((item) => item.courseId === query.course)
  const whatsappEnrollments = new Map(courseEntries.map((entry) => [entry.studentId, entry]))
  const boardStudents = board?.students
  const whatsAppCatalog = new Map(
    (board?.teachers ?? [])
      .filter(({ active }) => active)
      .map(({ teacherId, name }) => [teacherId, name]),
  )
  for (const { teacherId, teacherName } of courseEntries) {
    if (teacherId && teacherName && !whatsAppCatalog.has(teacherId))
      whatsAppCatalog.set(teacherId, teacherName)
  }
  const studentLabel = useMemo(() => studentDisplayNames(boardStudents ?? []), [boardStudents])
  const showIdentityColumns = boardStudents?.some((student) => !!student.fatherName)
  const courseStudentSearch = useMemo(
    () => (boardStudents ? createStudentSearch(boardStudents) : undefined),
    [boardStudents],
  )
  const matching = useMemo(
    () => (courseStudentSearch ? courseStudentSearch(query.q) : []),
    [courseStudentSearch, query.q],
  )
  const courseTable = useDataTable('courses', courses, [
    { id: 'name', label: ar ? 'الدورة' : 'Course', value: (item) => item.name },
    {
      id: 'status',
      choices: ar ? ['مفتوحة', 'مغلقة'] : ['Open', 'Closed'],
      label: ar ? 'الحالة' : 'Status',
      value: (item) => (item.open ? (ar ? 'مفتوحة' : 'Open') : ar ? 'مغلقة' : 'Closed'),
    },
  ])
  const membershipColumns: Parameters<typeof useDataTable<(typeof matching)[number]>>[2] = [
    { id: 'first', label: ar ? 'الاسم الأول' : 'First name', value: (s) => s.firstName },
    { id: 'last', label: ar ? 'اسم العائلة' : 'Last name', value: (s) => s.lastName },
    ...(showIdentityColumns
      ? [
          {
            id: 'father',
            label: ar ? 'اسم الأب' : 'Father’s name',
            value: (student: Board['students'][number]) => student.fatherName,
          },
          {
            id: 'year',
            label: ar ? 'سنة الميلاد' : 'Birth year',
            filterMode: 'literal' as const,
            value: (student: Board['students'][number]) => student.birthYear,
          },
        ]
      : []),
    {
      id: 'course-level',
      label: ar ? 'مستوى الدورة' : 'Course level',
      value: (s) =>
        formatLevel(
          courseEntries.find((entry) => entry.studentId === s.studentId)?.level ?? s.group,
        ),
    },
    {
      id: 'teacher',
      label: ar ? 'المعلم' : 'Teacher',
      value: (s) => {
        const teacherId =
          drafts[`${course?.id}:${s.studentId}`]?.teacherId ??
          courseEntries.find((entry) => entry.studentId === s.studentId)?.teacherId
        return board?.teachers.find((teacher) => teacher.teacherId === teacherId)?.name ?? ''
      },
    },
    {
      id: 'enrolled',
      choices: ar ? ['نعم', 'لا'] : ['Yes', 'No'],
      label: ar ? 'مسجل' : 'Enrolled',
      value: (s) =>
        courseEntries.find((entry) => entry.studentId === s.studentId)?.active
          ? ar
            ? 'نعم'
            : 'Yes'
          : ar
            ? 'لا'
            : 'No',
    },
    {
      id: 'handbook',
      choices: ar ? ['نعم', 'لا'] : ['Yes', 'No'],
      label: ar ? 'استلم الكتاب' : 'Handbook received',
      value: (s) =>
        courseEntries.find((entry) => entry.studentId === s.studentId)?.handbookReceived
          ? ar
            ? 'نعم'
            : 'Yes'
          : ar
            ? 'لا'
            : 'No',
    },
  ]
  const membershipTable = useDataTable(
    'course-students',
    matching,
    membershipColumns.filter(
      (column) =>
        query.studentMode === 'all' ||
        (query.studentMode === 'groups'
          ? column.id !== 'handbook'
          : ['first', 'last', 'father', 'year', 'enrolled', 'handbook'].includes(column.id)),
    ),
  )
  const selectedIds = selected[course?.id ?? ''] ?? []
  const visibleIds = membershipTable.rows.flatMap((student) => {
    const entry = courseEntries.find((item) => item.studentId === student.studentId && item.active)
    return entry ? [entry.id] : []
  })
  const retries = Object.values(failedSaves)
  const mobileRosterCourse =
    mobileRoster && query.courseView === 'students' ? course?.id : undefined
  const firstRosterStudent = membershipTable.rows[0]?.studentId
  if (rosterTutorialCourse !== mobileRosterCourse) {
    setRosterTutorialCourse(mobileRosterCourse)
    setRevealedStudent(undefined)
    setTutorialStudent(mobileRosterCourse && !offline ? firstRosterStudent : undefined)
  } else if (
    mobileRosterCourse &&
    !offline &&
    tutorialStudent === undefined &&
    firstRosterStudent
  ) {
    setTutorialStudent(firstRosterStudent)
  } else if (tutorialStudent && tutorialStudent !== firstRosterStudent) {
    setTutorialStudent(null)
  }

  function renderStudentRoster(course: Course) {
    const regionLabel = ar ? 'طلاب الدورة' : 'Course students'
    const levelLabel = ar ? 'مستوى الدورة' : 'Course level'
    const teacherLabel = ar ? 'المعلم' : 'Teacher'
    const enrolledLabel = ar ? 'مسجل' : 'Enrolled'
    const handbookLabel = ar ? 'استلم الكتاب' : 'Handbook received'
    const noTeacher = ar ? 'بلا معلم' : 'No teacher'
    const entries = new Map(courseEntries.map((item) => [item.studentId, item]))
    const rows = membershipTable.rows.map((student) => {
      const entry = entries.get(student.studentId)
      const draftKey = `${course.id}:${student.studentId}`
      const storedDraft = drafts[draftKey]
      const draft = {
        id: storedDraft?.id ?? entry?.id ?? '',
        teacherId: storedDraft?.teacherId ?? entry?.teacherId ?? '',
      }
      const name = studentLabel(student)
      const level = formatLevel(entry?.level ?? student.group) || '—'
      const active = pendingMembership[draftKey] ?? entry?.active ?? false
      const expanded = expandedStudent === draftKey
      const canWrite = !busy && !offline
      const clearTeacherDraft = (value: string) => {
        setDrafts((current) => {
          const stored = current[draftKey]
          if (!stored || stored.teacherId !== value) return current
          const next = { ...stored }
          delete next.teacherId
          return { ...current, [draftKey]: next }
        })
      }
      const saveMembership = (active: boolean) => {
        if (!active && entry)
          setSelected((current) => ({
            ...current,
            [course.id]: (current[course.id] ?? []).filter((id) => id !== entry.id),
          }))
        const id = draft.id || crypto.randomUUID()
        if (!entry)
          setDrafts((current) => ({
            ...current,
            [draftKey]: { ...current[draftKey], id },
          }))
        void submit(
          entry ? '/api/admin/enrollments/assignment' : '/api/admin/enrollments/membership',
          entry
            ? { kind: 'edit', courseId: course.id, id, active }
            : {
                id,
                courseId: course.id,
                studentId: student.studentId,
                teacherId: draft.teacherId || null,
                active,
              },
          entry ? undefined : () => clearTeacherDraft(draft.teacherId),
          `membership:${draftKey}`,
          { membership: { key: draftKey, active } },
        )
      }
      const saveHandbook = (handbookReceived: boolean) => {
        if (entry)
          void submit(
            '/api/admin/enrollments/handbook',
            { id: entry.id, handbookReceived },
            undefined,
            `handbook:${draftKey}`,
          )
      }
      const studentLink = (label: string) => (
        <a
          className="course-name-link"
          href={`?${new URLSearchParams({ page: 'app', view: 'student', student: student.studentId, course: course.id, courseView: 'students' })}`}
          onClick={(event) => {
            event.preventDefault()
            openChildView({ view: 'student', student: student.studentId })
          }}
        >
          <bdi>{label}</bdi>
        </a>
      )
      const selection = query.studentMode === 'groups' && entry?.active && (
        <input
          type="checkbox"
          aria-label={`${ar ? 'تحديد' : 'Select'}: ${name}`}
          checked={selectedIds.includes(entry.id)}
          onChange={(event) => {
            const checked = event.target.checked
            setSelected((current) => {
              const ids = current[course.id] ?? []
              return {
                ...current,
                [course.id]: checked ? [...ids, entry.id] : ids.filter((id) => id !== entry.id),
              }
            })
          }}
        />
      )
      const levelEditor = entry && (
        <CourseLevelEditor
          key={entry.id}
          entry={entry}
          name={name}
          ar={ar}
          disabled={!canWrite}
          iconOnly={mobileRoster}
          save={(value) => {
            const path = '/api/admin/enrollments/assignment'
            const key = `level:${draftKey}`
            // The level endpoint compares the saved value before applying the inverse edit.
            void submit(path, value, undefined, key, {
              undo: mobileRoster
                ? () =>
                    void submit(
                      path,
                      { ...value, originalLevel: value.level, level: value.originalLevel },
                      undefined,
                      key,
                    )
                : undefined,
            })
          }}
        />
      )
      const teacherSelect = (
        <select
          ref={mobileRoster && expanded ? teacherSelectRef : undefined}
          aria-label={`${teacherLabel}: ${name}`}
          value={draft.teacherId}
          disabled={offline || (busy && !entry)}
          onChange={(event) => {
            const teacherId = event.target.value
            setDrafts((current) => ({
              ...current,
              [draftKey]: { ...current[draftKey], teacherId },
            }))
            if (entry)
              void submit(
                '/api/admin/enrollments/assignment',
                { kind: 'edit', courseId: course.id, id: entry.id, teacherId: teacherId || null },
                () => clearTeacherDraft(teacherId),
                `teacher:${draftKey}`,
              )
          }}
        >
          <option value="">{noTeacher}</option>
          {board?.teachers.map((teacher) => (
            <option key={teacher.teacherId} value={teacher.teacherId}>
              {teacher.name}
            </option>
          ))}
        </select>
      )
      const membershipSwitch = (
        <input
          type="checkbox"
          role="switch"
          aria-label={`${enrolledLabel}: ${name}`}
          checked={active}
          disabled={!canWrite}
          onChange={(event) => saveMembership(event.target.checked)}
        />
      )
      const handbookCheckbox = (
        <input
          type="checkbox"
          aria-label={`${handbookLabel}: ${name}`}
          checked={entry?.handbookReceived ?? false}
          disabled={!canWrite || !entry}
          onChange={(event) => saveHandbook(event.target.checked)}
        />
      )

      if (mobileRoster) {
        const teacherName = draft.teacherId
          ? (board?.teachers.find((teacher) => teacher.teacherId === draft.teacherId)?.name ??
            entry?.teacherName ??
            '—')
          : noTeacher
        const toggle = () => {
          setTutorialStudent(null)
          setRevealedStudent(undefined)
          setExpandedStudent(expanded ? undefined : draftKey)
        }
        const openTeacher = () => {
          flushSync(() => {
            setRevealedStudent(undefined)
            setExpandedStudent(draftKey)
          })
          const select = teacherSelectRef.current
          select?.focus()
          try {
            select?.showPicker?.()
          } catch {
            // The focused select remains available when the browser restricts opening its picker.
          }
        }
        return (
          <CourseSwipeRow
            key={draftKey}
            expanded={expanded}
            onToggle={toggle}
            revealed={revealedStudent === draftKey}
            onRevealChange={(open) => {
              setTutorialStudent(null)
              setRevealedStudent((current) =>
                open ? draftKey : current === draftKey ? undefined : current,
              )
            }}
            actions={[
              {
                label: ar ? 'تسجيل' : 'Enroll',
                onClick:
                  canWrite && !active
                    ? () => {
                        setRevealedStudent(undefined)
                        saveMembership(true)
                      }
                    : undefined,
              },
              {
                label: ar ? 'تسليم الكتاب' : 'Give book',
                onClick:
                  canWrite && entry && !entry.handbookReceived
                    ? () => {
                        setRevealedStudent(undefined)
                        saveHandbook(true)
                      }
                    : undefined,
              },
              {
                label: teacherLabel,
                onClick:
                  canWrite && board && (board.teachers.length || draft.teacherId)
                    ? openTeacher
                    : undefined,
              },
            ]}
            tutorial={!offline && student.studentId === tutorialStudent}
            details={
              <div className="course-mobile-details">
                {studentLink(ar ? 'فتح معلومات الطالب' : 'Open student')}
                {showIdentityColumns && (
                  <dl className="course-mobile-identity">
                    <div>
                      <dt>{ar ? 'اسم الأب' : 'Father’s name'}</dt>
                      <dd>
                        <bdi>{student.fatherName || '—'}</bdi>
                      </dd>
                    </div>
                    <div>
                      <dt>{ar ? 'سنة الميلاد' : 'Birth year'}</dt>
                      <dd>
                        <bdi>{student.birthYear ?? '—'}</bdi>
                      </dd>
                    </div>
                  </dl>
                )}
                <div className="course-mobile-field">
                  <span>{levelLabel}</span>
                  <div className="course-mobile-level">
                    <bdi>{level}</bdi>
                    {levelEditor}
                  </div>
                </div>
                <label className="course-mobile-field">
                  <span>{teacherLabel}</span>
                  {teacherSelect}
                </label>
                <label className="course-mobile-field">
                  {enrolledLabel}
                  {membershipSwitch}
                </label>
                <label className="course-mobile-field">
                  {handbookLabel}
                  {handbookCheckbox}
                </label>
                {selection && (
                  <label className="course-mobile-field">
                    {ar ? 'تحديد للمجموعة' : 'Select for group'}
                    {selection}
                  </label>
                )}
              </div>
            }
          >
            <span className="course-mobile-summary">
              <bdi className="course-mobile-name">{student.name}</bdi>
              <span className="course-mobile-meta">
                <span>
                  {teacherLabel} <bdi>{teacherName}</bdi>
                </span>
                <span>
                  {levelLabel} <bdi>{level}</bdi>
                </span>
              </span>
              <span className="course-mobile-status" data-enrolled={active}>
                {active ? enrolledLabel : ar ? 'غير مسجل' : 'Not enrolled'}
              </span>
              <ChevronDown
                size={20}
                className="course-mobile-chevron"
                aria-hidden="true"
                data-expanded={expanded}
              />
            </span>
          </CourseSwipeRow>
        )
      }

      return (
        <tr key={student.studentId}>
          <td data-label={ar ? 'الاسم الأول' : 'First name'}>
            {selection ? (
              <div className="course-student-check course-student-name">
                {selection}
                {studentLink(student.firstName)}
              </div>
            ) : (
              studentLink(student.firstName)
            )}
          </td>
          <td dir="auto" data-label={ar ? 'اسم العائلة' : 'Last name'}>
            {student.lastName || '—'}
          </td>
          {showIdentityColumns && (
            <>
              <td data-label={ar ? 'اسم الأب' : 'Father’s name'}>
                <bdi>{student.fatherName || '—'}</bdi>
              </td>
              <td data-label={ar ? 'سنة الميلاد' : 'Birth year'}>
                <bdi>{student.birthYear ?? '—'}</bdi>
              </td>
            </>
          )}
          {query.studentMode !== 'books' && (
            <>
              <td data-label={levelLabel}>{levelEditor ?? <bdi>{level}</bdi>}</td>
              <td className="course-student-teacher" data-label={teacherLabel}>
                {teacherSelect}
              </td>
            </>
          )}
          <td data-label={enrolledLabel}>{membershipSwitch}</td>
          {query.studentMode !== 'groups' && (
            <td data-label={handbookLabel}>
              <label className="inline-flex size-11 items-center justify-center align-middle">
                {handbookCheckbox}
              </label>
            </td>
          )}
        </tr>
      )
    })

    return mobileRoster ? (
      <div className="course-mobile-roster" role="region" aria-label={regionLabel}>
        {rows}
      </div>
    ) : (
      <div className="role-table-scroll" role="region" aria-label={regionLabel} tabIndex={0}>
        <table
          className={`mobile-record-table role-table course-students-table course-students-${query.studentMode}`}
        >
          <TableHeader model={membershipTable} />
          <tbody>{rows}</tbody>
        </table>
      </div>
    )
  }
  return (
    <section className="panel space-y-5">
      {!query.courseView && (
        <TableToolbar
          model={courses.length ? courseTable : undefined}
          actions={
            <button
              type="button"
              className="icon-button"
              aria-label={createCourseLabel}
              title={createCourseLabel}
              onClick={() => go('create', '')}
            >
              <Plus size={22} aria-hidden="true" />
            </button>
          }
        >
          <div className="flex min-w-0 items-center gap-2">
            {settingsCourseList && <WorkspaceBackButton {...backToSettings(ar)} />}
            <h1 className="title">{ar ? 'الدورات' : 'Courses'}</h1>
          </div>
        </TableToolbar>
      )}
      {cached?.offline && (
        <p role="status">
          {query.courseView === 'grades'
            ? ar
              ? 'اتصل بوارتق لتغيير الحدود أو تعديل النتائج أو إغلاق الدورة.'
              : 'Connect to Wartaq to change thresholds, override results, or close the course.'
            : ar
              ? 'اتصل بوارتق لحفظ تغييرات الدورة.'
              : 'Connect to Wartaq to save course changes.'}
        </p>
      )}
      {(error || boardError) && <p role="alert">{error || boardError}</p>}
      {retries.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert">
            {ar ? 'تعذر تأكيد حفظ تغييرات الطلاب.' : 'Could not confirm the student changes.'}
          </p>
          <button
            className="secondary"
            disabled={busy || offline}
            onClick={() => retries.forEach((retry) => retry())}
          >
            {ar ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </div>
      )}
      {!query.courseView && (
        <>
          {!courses.length && <p>{ar ? 'لا توجد دورات بعد.' : 'No courses yet.'}</p>}
          {courses.length > 0 && (
            <div
              className="role-table-scroll course-list-scroll"
              role="region"
              aria-label={ar ? 'قائمة الدورات' : 'Course list'}
              tabIndex={0}
            >
              <table className="role-table course-list-table w-full table-fixed" role="table">
                <TableHeader model={courseTable} actions />
                <tbody role="rowgroup">
                  {courseTable.rows.map((item) => (
                    <tr key={item.id} role="row">
                      <td role="cell">
                        <a
                          className="course-name-link"
                          onClick={(event) => {
                            if (
                              event.button !== 0 ||
                              event.metaKey ||
                              event.ctrlKey ||
                              event.shiftKey ||
                              event.altKey
                            )
                              return
                            event.preventDefault()
                            go('students', item.id)
                          }}
                          href={`?${new URLSearchParams({ page: 'app', view: 'courses', course: item.id, courseView: 'students' })}`}
                        >
                          <bdi>{item.name}</bdi>
                        </a>
                        {item.id === defaultCourse && (
                          <span className="course-current">
                            {ar ? 'الدورة الحالية' : 'Current course'}
                          </span>
                        )}
                      </td>
                      <td role="cell">
                        {item.open ? (ar ? 'مفتوحة' : 'Open') : ar ? 'مغلقة' : 'Closed'}
                      </td>
                      <td role="cell">
                        <button
                          className="icon-button"
                          type="button"
                          aria-label={editCourseLabel}
                          title={editCourseLabel}
                          onClick={() => go('students', item.id)}
                        >
                          <Pencil size={20} aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {query.courseView === 'create' && (
        <>
          <WorkspacePageHeader
            parent={<WorkspaceBackButton {...back} />}
            title={ar ? 'إنشاء دورة' : 'Create course'}
          />
          <CourseForm
            ar={ar}
            busy={busy || offline}
            submit={async (id, name) => {
              const source = window.location.search
              if (!(await submit('/api/admin/courses', { id, name }))) return
              if (window.location.search !== source) return
              if (settingsCourseList) back.onClick()
              else go('', '')
            }}
          />
        </>
      )}
      {course && query.courseView === 'edit' && (
        <>
          <CoursePageHeader course={course} ar={ar} current="edit" />
          <CourseForm
            key={course.id}
            course={course}
            ar={ar}
            busy={busy || offline}
            submit={async (id, name) => {
              await submit('/api/admin/courses', { id, name })
            }}
          />
          <div className="flex flex-wrap items-center gap-3">
            {course.id !== defaultCourse && (
              <button
                className="secondary min-h-11"
                type="button"
                disabled={!course.open}
                onClick={() => chooseDefault(course.id)}
              >
                {ar ? 'تعيين كافتراضية' : 'Make default'}
              </button>
            )}
            <button
              className="secondary min-h-11"
              type="button"
              disabled={busy || offline}
              onClick={() =>
                void submit('/api/admin/courses/status', { id: course.id, open: !course.open })
              }
            >
              {course.open
                ? ar
                  ? 'إغلاق الدورة'
                  : 'Close course'
                : ar
                  ? 'إعادة فتح الدورة'
                  : 'Reopen course'}
            </button>
          </div>
        </>
      )}
      {whatsAppPage && (
        <div className="wa-page">
          <WorkspacePageHeader
            title={(ar ? 'واتساب · ' : 'WhatsApp · ') + whatsAppPage.label}
            parent={<WorkspaceBackButton {...back} />}
          />
          {offline || !canWrite ? (
            <p role="status">
              {ar
                ? 'يلزم اتصال بالإنترنت وصلاحية الإدارة.'
                : 'An online administrator is required.'}
            </p>
          ) : (
            <>
              {(courses.length > 1 || !course) && (
                <label className="wa-course">
                  {ar ? 'الدورة' : 'Course'}
                  <select
                    value={course?.id ?? ''}
                    onChange={(event) => {
                      setQuery({ course: event.target.value })
                    }}
                  >
                    <option value="" disabled>
                      {ar ? 'اختر الدورة' : 'Choose a course'}
                    </option>
                    {courses.map(({ id, name }) => (
                      <option key={id} value={id} dir="auto">
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {course && board && (
                <Community
                  key={course.id}
                  canSwitchCourse={courses.length > 1}
                  page={whatsAppPage.destination}
                  ar={ar}
                  courseId={course.id}
                  userId={userId}
                  entries={courseEntries.map(({ active, studentId, teacherId }) => ({
                    active,
                    studentId,
                    groupId: teacherId,
                  }))}
                  students={board.students.map((student) => {
                    const teacherId = whatsappEnrollments.get(student.studentId)?.teacherId
                    return {
                      ...student,
                      groupName: (teacherId && whatsAppCatalog.get(teacherId)) || '',
                    }
                  })}
                  catalog={whatsAppCatalog}
                  refreshContacts={() => {
                    void refreshBoard()
                    void refreshAfterWrite()
                  }}
                />
              )}
            </>
          )}
        </div>
      )}
      {!whatsAppPage && query.courseView && query.courseView !== 'create' && !course && (
        <WorkspacePageHeader
          title={
            ar
              ? '\u0627\u0644\u062f\u0648\u0631\u0629 \u063a\u064a\u0631 \u0645\u062a\u0627\u062d\u0629'
              : 'Course unavailable'
          }
          parent={<WorkspaceBackButton {...back} />}
        />
      )}
      {course && query.courseView === 'groups' && (
        <>
          <CoursePageHeader course={course} ar={ar} current="groups" />
          {board && (
            <CourseGroups
              key={course.id}
              ar={ar}
              board={board}
              enrollments={courseEntries}
              disabled={busy || offline}
              move={(id, teacherId) =>
                void submit(
                  '/api/admin/enrollments/assignment',
                  { kind: 'group', courseId: course.id, ids: [id], teacherId },
                  undefined,
                  `group:${course.id}:${id}`,
                )
              }
            />
          )}
        </>
      )}
      {course && (query.courseView === 'students' || query.courseView === 'grades') && (
        <>
          {query.courseView === 'students' && (
            <CoursePageHeader
              course={course}
              ar={ar}
              current="students"
              actions={
                <div className="table-toolbar-actions">
                  <TableControls model={membershipTable} />
                </div>
              }
            />
          )}
          {query.courseView === 'grades' && !board && (
            <CoursePageHeader course={course} ar={ar} current="grades" />
          )}
          {query.courseView === 'students' && (
            <>
              <div className="course-student-tools flex flex-wrap items-end gap-3">
                {board && canWrite && !offline && (
                  <button
                    className="primary inline-flex min-h-11 items-center gap-2"
                    type="button"
                    onClick={() => openChildView({ courseView: 'whatsapp-diff' })}
                  >
                    <MessageCircle size={20} aria-hidden="true" />
                    {ar ? 'واتساب' : 'WhatsApp'}
                  </button>
                )}
                <label>
                  {ar ? 'طريقة العرض' : 'View'}
                  <select
                    aria-label={ar ? 'عرض الطلاب' : 'Student view'}
                    value={query.studentMode}
                    onChange={(event) => setQuery({ studentMode: event.target.value })}
                  >
                    <option value="all">{ar ? 'كل الأعمدة' : 'All columns'}</option>
                    <option value="groups">{ar ? 'المجموعات' : 'Groups'}</option>
                    <option value="books">{ar ? 'الكتب' : 'Books'}</option>
                  </select>
                </label>
                <div className="flex min-w-0 flex-[1_0_10rem] items-end gap-2">
                  <label className="min-w-0 flex-1">
                    {ar ? 'البحث عن طالب' : 'Find a student'}
                    <input
                      type="search"
                      value={query.q}
                      onChange={(event) => setQuery({ q: event.target.value })}
                      dir="auto"
                    />
                  </label>
                  <button
                    type="button"
                    className="icon-button shrink-0"
                    aria-label={addStudentLabel}
                    title={addStudentLabel}
                    onClick={() => openChildView({ view: 'add-student', courseView: 'students' })}
                  >
                    <Plus size={22} aria-hidden="true" />
                  </button>
                </div>
              </div>
              {query.studentMode === 'groups' && (
                <div className="flex flex-wrap items-end gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      className="secondary"
                      disabled={busy || !visibleIds.length}
                      onClick={() =>
                        setSelected((current) => ({
                          ...current,
                          [course.id]: [...new Set([...selectedIds, ...visibleIds])],
                        }))
                      }
                    >
                      {ar ? 'تحديد الظاهرين' : 'Select visible'}
                    </button>
                    <span role="status">
                      {ar ? `المحدد: ${selectedIds.length}` : `Selected: ${selectedIds.length}`}
                    </span>
                  </div>
                  {selectedIds.length > 0 && (
                    <>
                      <button
                        className="secondary"
                        disabled={busy || !selectedIds.length}
                        onClick={() => setSelected((current) => ({ ...current, [course.id]: [] }))}
                      >
                        {ar ? 'مسح التحديد' : 'Clear selection'}
                      </button>
                      <label>
                        {ar ? 'المعلم للمحدد' : 'Teacher for selected'}
                        <select
                          value={bulkTeacher}
                          onChange={(event) => setBulkTeacher(event.target.value)}
                        >
                          <option value="unchanged">{ar ? 'بدون تغيير' : 'Keep unchanged'}</option>
                          <option value="none">{ar ? 'بلا معلم' : 'No teacher'}</option>
                          {board?.teachers.map((teacher) => (
                            <option key={teacher.teacherId} value={teacher.teacherId}>
                              {teacher.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        className="primary"
                        disabled={
                          busy || offline || !selectedIds.length || bulkTeacher === 'unchanged'
                        }
                        onClick={() => {
                          const ids = selectedIds
                          const snapshot = drafts
                          const draftKeys = courseEntries
                            .filter((entry) => ids.includes(entry.id))
                            .map((entry) => `${course.id}:${entry.studentId}`)
                          void submit(
                            '/api/admin/enrollments/assignment',
                            {
                              kind: 'group',
                              courseId: course.id,
                              ids,
                              ...(bulkTeacher !== 'unchanged'
                                ? { teacherId: bulkTeacher === 'none' ? null : bulkTeacher }
                                : {}),
                            },
                            () => {
                              setDrafts((current) =>
                                Object.fromEntries(
                                  Object.entries(current).map(([key, draft]) => {
                                    if (!draftKeys.includes(key)) return [key, draft]
                                    const next = { ...draft }
                                    if (
                                      bulkTeacher !== 'unchanged' &&
                                      next.teacherId === snapshot[key]?.teacherId
                                    )
                                      delete next.teacherId
                                    return [key, next]
                                  }),
                                ),
                              )
                              setSelected((current) => ({
                                ...current,
                                [course.id]: (current[course.id] ?? []).filter(
                                  (id) => !ids.includes(id),
                                ),
                              }))
                            },
                            `group:${course.id}`,
                          )
                        }}
                      >
                        {ar ? 'تطبيق على المحددين' : 'Apply to selected'}
                      </button>
                    </>
                  )}
                </div>
              )}
              {renderStudentRoster(course)}
            </>
          )}
          {query.courseView === 'grades' && board && (
            <GradePage
              key={course.id}
              userId={userId}
              refreshAfterWrite={refreshAfterWrite}
              course={course}
              entries={gradeEnrollments.filter((item) => item.courseId === course.id)}
              exportEntries={courseEntries}
              students={board.students}
              accounts={board.accounts}
              attendance={attendance}
              busy={busy}
              offline={offline}
              ar={ar}
              save={submit}
            />
          )}
        </>
      )}
    </section>
  )
}

type ScoreDraft = { original: number | null; value: string; badInput: boolean }

type GradeDraft = {
  practical?: ScoreDraft
  theory?: ScoreDraft
  notes?: { original: string; value: string }
}

function GradePage({
  userId,
  refreshAfterWrite,
  course,
  entries,
  exportEntries,
  students,
  accounts,
  attendance,
  busy,
  offline,
  ar,
  save,
}: {
  userId: string
  refreshAfterWrite: () => Promise<boolean>
  course: Course
  entries: Enrollment[]
  exportEntries: Enrollment[]
  students: Board['students']
  accounts: Board['accounts']
  attendance: AttendanceRecord[]
  busy: boolean
  offline: boolean
  ar: boolean
  save: (path: string, body: unknown) => Promise<boolean>
}) {
  const [drafts, setDrafts] = useState<Record<string, GradeDraft>>({})
  const [persisting, setPersisting] = useState<Record<string, boolean>>({})
  const [savingAll, setSavingAll] = useState(false)
  const [saveError, setSaveError] = useState<'score' | 'storage' | null>(null)
  const pendingGrades = useGradeQueue(userId)
  const studentLabel = useMemo(() => studentDisplayNames(students), [students])
  const showIdentityColumns = students.some((student) => !!student.fatherName)
  useEffect(() => {
    function accepted(event: Event) {
      if (event instanceof CustomEvent && event.detail === gradeScope(userId)?.generation)
        void refreshAfterWrite()
    }
    window.addEventListener(gradeAcceptedEvent, accepted)
    return () => window.removeEventListener(gradeAcceptedEvent, accepted)
  }, [refreshAfterWrite, userId])
  async function saveGrades(entry: Enrollment, scope: ReturnType<typeof gradeScope>) {
    if (!scope) {
      setSaveError('storage')
      return false
    }
    const raw = drafts[entry.id]
    if (!raw) return true
    const previous: GradeValues = {
      practical: raw.practical ? raw.practical.original : entry.practical,
      theory: raw.theory ? raw.theory.original : entry.theory,
      notes: raw.notes?.original ?? entry.notes,
    }
    const next: GradeValues = {
      practical: raw.practical
        ? raw.practical.value === ''
          ? null
          : Number(raw.practical.value)
        : entry.practical,
      theory: raw.theory
        ? raw.theory.value === ''
          ? null
          : Number(raw.theory.value)
        : entry.theory,
      notes: raw.notes?.value ?? entry.notes,
    }
    if (
      raw.practical?.badInput ||
      raw.theory?.badInput ||
      !gradeValuesSchema.safeParse(next).success
    ) {
      setSaveError('score')
      return false
    }
    const student = students.find((item) => item.studentId === entry.studentId)
    const label = student ? `${course.name} · ${studentLabel(student)}` : course.name
    setPersisting((current) => ({ ...current, [entry.id]: true }))
    setSaveError(null)
    try {
      await queueGradeEdit({ scope, id: entry.id, label, previous, next })
      setDrafts((current) => {
        const updated = { ...current }
        delete updated[entry.id]
        return updated
      })
      return true
    } catch {
      setSaveError('storage')
      return false
    } finally {
      setPersisting((current) => ({ ...current, [entry.id]: false }))
    }
  }
  const [decisionEntry, setDecisionEntry] = useState<string | null>(null)
  const [decisionError, setDecisionError] = useState(false)
  const dialogRef = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (decisionEntry) dialogRef.current?.showModal()
  }, [decisionEntry])
  const { missingScores: showMissing } = useQueryState()
  const missing = missingCourseScores(entries)
  const [exportOpen, setExportOpen] = useState(false)
  const [decisions, setDecisions] = useState<
    Record<string, { requestId: string; result: 'pass' | 'fail' | 'calculated'; note: string }>
  >({})
  const [settings, setSettings] = useState({
    attendanceMinimum: String(course.attendanceMinimum),
    practicalMinimum: String(course.practicalMinimum),
    theoryMinimum: String(course.theoryMinimum),
  })
  const settingsDirty =
    Number(settings.attendanceMinimum) !== course.attendanceMinimum ||
    Number(settings.practicalMinimum) !== course.practicalMinimum ||
    Number(settings.theoryMinimum) !== course.theoryMinimum ||
    Object.values(settings).some((value) => value === '')
  const gradePending = (id: string) => pendingGrades.find((item) => item.operation.id === id)
  function hasUnsavedDraft(entry: Enrollment) {
    const draft = drafts[entry.id]
    return Boolean(
      [draft?.practical, draft?.theory].some(
        (score) => score && (score.badInput || score.value !== (score.original?.toString() ?? '')),
      ) ||
      (draft?.notes && draft.notes.value !== draft.notes.original),
    )
  }
  const editedEntries = entries.filter(hasUnsavedDraft)
  const unsavedEntries = editedEntries.filter(
    (entry) => !busy && !persisting[entry.id] && !gradePending(entry.id),
  )
  const gradeDirty = editedEntries.length > 0 || entries.some((entry) => gradePending(entry.id))
  const savingGrades = savingAll || Object.values(persisting).includes(true)
  const hasUnsavedChanges = editedEntries.length > 0 || settingsDirty
  useEffect(() => {
    if (!hasUnsavedChanges) return
    function warnBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warnBeforeUnload)
    return () => window.removeEventListener('beforeunload', warnBeforeUnload)
  }, [hasUnsavedChanges])
  async function saveAllGrades() {
    const scope = gradeScope(userId)
    setSavingAll(true)
    try {
      for (const entry of unsavedEntries) {
        if (!(await saveGrades(entry, scope))) break
      }
    } finally {
      setSavingAll(false)
    }
  }
  const gradeResult = (entry: Enrollment, ratio: number | null) => {
    if (settingsDirty || hasUnsavedDraft(entry) || gradePending(entry.id)) return 'pending'
    return savedGradeResult(course, entry, ratio)
  }
  const attendanceRatio = useMemo(() => courseAttendanceRatios(attendance), [attendance])
  const resultLabel = (result: string) =>
    result === 'pending'
      ? ar
        ? 'قيد الانتظار'
        : 'Pending'
      : result === 'pass'
        ? ar
          ? 'ناجح'
          : 'Pass'
        : ar
          ? 'راسب'
          : 'Fail'
  const gradeTable = useDataTable(
    'grades',
    showMissing ? missing : entries,
    [
      {
        id: 'first',
        label: ar ? 'الاسم الأول' : 'First name',
        value: (entry) => students.find((s) => s.studentId === entry.studentId)?.firstName,
      },
      {
        id: 'last',
        label: ar ? 'اسم العائلة' : 'Last name',
        value: (entry) => students.find((s) => s.studentId === entry.studentId)?.lastName,
      },
      ...(showIdentityColumns
        ? [
            {
              id: 'father',
              label: ar ? 'اسم الأب' : 'Father’s name',
              value: (entry: Enrollment) =>
                students.find((s) => s.studentId === entry.studentId)?.fatherName,
            },
            {
              id: 'year',
              label: ar ? 'سنة الميلاد' : 'Birth year',
              filterMode: 'literal' as const,
              value: (entry: Enrollment) =>
                students.find((s) => s.studentId === entry.studentId)?.birthYear,
            },
          ]
        : []),
      {
        id: 'level',
        label: ar ? 'مستوى الدورة' : 'Course level',
        value: (entry) => formatLevel(entry.level),
      },
      {
        id: 'attendance',
        label: ar ? 'الحضور' : 'Attendance',
        value: attendanceRatio,
        filterText: (entry) => {
          const ratio = attendanceRatio(entry)
          return ratio === null ? (ar ? 'غير متاح' : 'Unavailable') : `${ratio.toFixed(1)}%`
        },
      },
      ...(['theory', 'practical'] as const).map((key) => ({
        id: key,
        label: key === 'practical' ? (ar ? 'عملي' : 'Practical') : ar ? 'نظري' : 'Theory',
        value: (entry: Enrollment) => {
          const pending = gradePending(entry.id)?.operation.fields[key]
          const value = drafts[entry.id]?.[key]?.value ?? (pending ? pending.next : entry[key])
          return value == null || value === '' ? null : Number(value)
        },
      })),
      {
        id: 'notes',
        label: ar ? 'ملاحظة أداء الدورة' : 'Course performance note',
        value: (entry) =>
          drafts[entry.id]?.notes?.value ??
          gradePending(entry.id)?.operation.fields.notes?.next ??
          entry.notes,
      },
      {
        id: 'result',
        choices: ar ? ['قيد الانتظار', 'ناجح', 'راسب'] : ['Pending', 'Pass', 'Fail'],
        label: ar ? 'النتيجة' : 'Result',
        value: (entry) => {
          const last = entry.gradeDecisions.at(-1)
          const result =
            last && last.result !== 'calculated'
              ? last.result
              : gradeResult(entry, attendanceRatio(entry))
          const average =
            entry.practical === null || entry.theory === null
              ? -1
              : (entry.practical + entry.theory) / 2
          // Include the missing-score sentinel (-1) in each separate status band.
          return (result === 'pass' ? 204 : result === 'fail' ? 102 : 0) + average
        },
      },
    ],
    { filtersEnabled: false },
  )
  return (
    <>
      <CoursePageHeader
        course={course}
        ar={ar}
        current="grades"
        actions={
          <div className="table-toolbar-actions">
            <button
              className="secondary flex items-center gap-2"
              aria-label={ar ? 'تصدير Excel' : 'Export Excel'}
              title={ar ? 'تصدير Excel' : 'Export Excel'}
              disabled={busy || offline || settingsDirty || !!gradeDirty}
              onClick={() => setExportOpen(true)}
            >
              <Download size={20} aria-hidden="true" />
              <span className="hidden sm:inline">{ar ? 'تصدير Excel' : 'Export Excel'}</span>
            </button>
            <TableControls model={gradeTable} />
          </div>
        }
      />
      {exportOpen && (
        <CourseExportDialog
          course={course}
          entries={exportEntries}
          students={students}
          attendance={attendance}
          ar={ar}
          onClose={() => setExportOpen(false)}
        />
      )}
      <div className="flex flex-wrap items-end gap-3 ltr:flex-row-reverse">
        <form
          className="ml-auto flex flex-wrap items-end justify-end gap-3"
          dir="ltr"
          onSubmit={(event) => {
            event.preventDefault()
            void save('/api/admin/courses/settings', {
              id: course.id,
              attendanceMinimum: Number(settings.attendanceMinimum),
              practicalMinimum: Number(settings.practicalMinimum),
              theoryMinimum: Number(settings.theoryMinimum),
            })
          }}
        >
          {(
            [
              ['attendanceMinimum', ar ? 'الحد الأدنى للحضور %' : 'Minimum attendance %'],
              ['practicalMinimum', ar ? 'درجة النجاح العملي' : 'Practical passing grade'],
              ['theoryMinimum', ar ? 'درجة النجاح النظري' : 'Theory passing grade'],
            ] as const
          ).map(([key, label]) => (
            <label className="w-full max-w-48" key={key} dir={ar ? 'rtl' : 'ltr'}>
              {label}
              <input
                type="number"
                disabled={busy}
                min="0"
                max="100"
                step="any"
                required
                value={settings[key]}
                onChange={(event) =>
                  setSettings((current) => ({ ...current, [key]: event.target.value }))
                }
              />
            </label>
          ))}
          <button className="secondary" disabled={busy || offline || !settingsDirty}>
            {ar ? 'حفظ الحدود' : 'Save thresholds'}
          </button>
        </form>
        {(missing.length > 0 || showMissing) && (
          <button
            type="button"
            className="secondary mr-auto"
            aria-pressed={showMissing}
            onClick={() => setQuery({ missing: showMissing ? '' : '1' })}
          >
            {ar
              ? `إظهار الدرجات الناقصة (${missing.length})`
              : `Show missing scores (${missing.length})`}
          </button>
        )}
      </div>
      <p>
        {ar
          ? 'نسبة الحضور هي عدد مرات الحضور من مجموع الجلسات المسجلة. في الجلسة المسجلة يُحسب الطالب النشط غائبًا إذا لم تُسجّل له حالة.'
          : 'Attendance is the share of recorded sessions marked Present. Active members with no mark on a recorded session count as absent.'}
      </p>
      {saveError && (
        <p className="form-error" role="alert">
          {saveError === 'score'
            ? ar
              ? 'أدخل درجات بين ٠ و١٠٠ قبل الحفظ.'
              : 'Enter grades between 0 and 100 before saving.'
            : ar
              ? 'تعذر حفظ تغييرات الدرجات على هذا الجهاز.'
              : 'Unable to save grade changes on this device.'}
        </p>
      )}
      {editedEntries.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span role="status">
            {ar
              ? `تعديلات درجات غير محفوظة (${editedEntries.length})`
              : `${editedEntries.length} unsaved grade ${editedEntries.length === 1 ? 'edit' : 'edits'}`}
          </span>
          {unsavedEntries.length > 0 && (
            <button
              type="button"
              className="secondary"
              disabled={savingGrades}
              onClick={() => void saveAllGrades()}
            >
              {ar
                ? `حفظ جميع التعديلات (${unsavedEntries.length})`
                : `Save all changes (${unsavedEntries.length})`}
            </button>
          )}
          <button
            type="button"
            className="secondary"
            disabled={savingGrades}
            onClick={() => {
              setDrafts({})
              setSaveError(null)
            }}
          >
            {ar ? 'تجاهل التعديلات' : 'Discard edits'}
          </button>
        </div>
      )}
      <div
        className="role-table-scroll grade-table-scroll"
        role="region"
        aria-label={ar ? 'درجات الدورة' : 'Course grades'}
        tabIndex={0}
      >
        <table className="mobile-record-table role-table min-w-[68rem] [&_th]:whitespace-nowrap [&_input]:w-24 [&_td]:align-top">
          <TableHeader model={gradeTable} actions />
          <tbody>
            {gradeTable.rows.map((entry) => {
              const student = students.find((item) => item.studentId === entry.studentId)
              if (!student) return null
              const pending = gradePending(entry.id)
              const displayed = pending ? applyGradeChanges(entry, pending.operation.fields) : entry
              const raw = drafts[entry.id]
              const draft = {
                practical: raw?.practical?.value ?? displayed.practical?.toString() ?? '',
                theory: raw?.theory?.value ?? displayed.theory?.toString() ?? '',
                notes: raw?.notes?.value ?? displayed.notes,
              }
              const unsaved = hasUnsavedDraft(entry)
              const gradeLocked = busy || savingAll || !!persisting[entry.id] || !!pending
              const ratio = attendanceRatio(entry)
              const result = gradeResult(entry, ratio)
              const lastDecision = entry.gradeDecisions.at(-1)
              const effective =
                lastDecision && lastDecision.result !== 'calculated' ? lastDecision.result : result
              const decisionDraft = decisions[entry.id] ?? {
                requestId: crypto.randomUUID(),
                result: 'pass' as const,
                note: '',
              }
              const formId = `grades-${entry.id}`
              return (
                <tr
                  key={entry.id}
                  className={`grade-row-${effective}`}
                  data-dirty={unsaved || undefined}
                >
                  <td dir="auto" data-label={ar ? 'الاسم الأول' : 'First name'}>
                    <a
                      className="course-name-link"
                      href={`?${new URLSearchParams({ page: 'app', view: 'student', student: student.studentId, course: course.id, courseView: 'grades' })}`}
                      onClick={(event) => {
                        event.preventDefault()
                        openChildView({ view: 'student', student: student.studentId })
                      }}
                    >
                      {student.firstName}
                    </a>
                  </td>
                  <td dir="auto" data-label={ar ? 'اسم العائلة' : 'Last name'}>
                    {student.lastName || '—'}
                  </td>
                  {showIdentityColumns && (
                    <>
                      <td data-label={ar ? 'اسم الأب' : 'Father’s name'}>
                        <bdi>{student.fatherName || '—'}</bdi>
                      </td>
                      <td data-label={ar ? 'سنة الميلاد' : 'Birth year'}>
                        <bdi>{student.birthYear ?? '—'}</bdi>
                      </td>
                    </>
                  )}
                  <td data-label={ar ? 'مستوى الدورة' : 'Course level'}>
                    <bdi>{formatLevel(entry.level) || '—'}</bdi>
                  </td>
                  <td data-label={ar ? 'الحضور' : 'Attendance'}>
                    <span
                      className={
                        !settingsDirty && ratio !== null
                          ? ratio >= course.attendanceMinimum
                            ? 'grade-pass'
                            : 'grade-fail'
                          : undefined
                      }
                    >
                      {ratio === null ? (ar ? 'غير متاح' : 'Unavailable') : `${ratio.toFixed(1)}%`}
                    </span>
                  </td>
                  {(['theory', 'practical'] as const).map((key) => (
                    <td
                      key={key}
                      data-label={
                        key === 'practical' ? (ar ? 'عملي' : 'Practical') : ar ? 'نظري' : 'Theory'
                      }
                    >
                      <input
                        form={formId}
                        className={
                          !settingsDirty &&
                          entry[key] !== null &&
                          draft[key] === entry[key].toString()
                            ? entry[key] >=
                              (key === 'practical' ? course.practicalMinimum : course.theoryMinimum)
                              ? 'grade-pass'
                              : 'grade-fail'
                            : undefined
                        }
                        aria-label={`${key === 'practical' ? (ar ? 'عملي' : 'Practical') : ar ? 'نظري' : 'Theory'}: ${studentLabel(student)}`}
                        type="number"
                        disabled={gradeLocked}
                        min="0"
                        max="100"
                        step="any"
                        value={draft[key]}
                        onChange={(event) => {
                          const value = event.target.value
                          const badInput = event.target.validity.badInput
                          setDrafts((current) => {
                            const existing = current[entry.id]
                            return {
                              ...current,
                              [entry.id]: {
                                ...existing,
                                [key]: {
                                  value,
                                  badInput,
                                  original: existing?.[key] ? existing[key].original : entry[key],
                                },
                              },
                            }
                          })
                        }}
                      />
                    </td>
                  ))}
                  <td
                    className="grade-notes"
                    data-label={ar ? 'ملاحظة أداء الدورة' : 'Course performance note'}
                  >
                    <textarea
                      form={formId}
                      className="resize-y min-[1025px]:min-w-48"
                      aria-label={`${ar ? 'ملاحظة أداء الدورة' : 'Course performance note'}: ${studentLabel(student)}`}
                      disabled={gradeLocked}
                      value={draft.notes}
                      onChange={(event) => {
                        const value = event.target.value
                        setDrafts((current) => ({
                          ...current,
                          [entry.id]: {
                            ...current[entry.id],
                            notes: {
                              value,
                              original: current[entry.id]?.notes?.original ?? entry.notes,
                            },
                          },
                        }))
                      }}
                    />
                  </td>
                  <td data-label={ar ? 'النتيجة' : 'Result'}>
                    <div>
                      {lastDecision && lastDecision.result !== 'calculated' && (
                        <>{ar ? 'المحسوبة' : 'Calculated'}: </>
                      )}
                      <span className={result === 'pending' ? undefined : `grade-${result}`}>
                        {resultLabel(result)}
                      </span>
                    </div>
                    {lastDecision && lastDecision.result !== 'calculated' && (
                      <div>
                        {ar ? 'النهائية' : 'Effective'}:{' '}
                        <span className={`grade-${effective}`}>{resultLabel(effective)}</span>
                      </div>
                    )}
                  </td>
                  <td className="grade-actions" data-label={ar ? 'الإجراءات' : 'Actions'}>
                    <form
                      id={formId}
                      onSubmit={(event) => {
                        event.preventDefault()
                        if (!gradeLocked && unsaved) void saveGrades(entry, gradeScope(userId))
                      }}
                    >
                      <button
                        className="icon-button gap-2"
                        disabled={gradeLocked || !unsaved}
                        aria-label={ar ? 'حفظ الدرجات' : 'Save grades'}
                        title={ar ? 'حفظ الدرجات' : 'Save grades'}
                      >
                        <Save size={20} className="shrink-0" aria-hidden="true" />
                        <span>{ar ? 'حفظ الدرجات' : 'Save grades'}</span>
                      </button>
                    </form>
                    <RowActions
                      name={studentLabel(student)}
                      ar={ar}
                      actions={[
                        {
                          label: ar ? 'تعديل النتيجة' : 'Override result',
                          disabled: busy,
                          onClick: () => {
                            setDecisionError(false)
                            setDecisionEntry(entry.id)
                          },
                        },
                      ]}
                    />
                    {decisionEntry === entry.id && (
                      <dialog
                        ref={dialogRef}
                        className="grade-dialog"
                        aria-labelledby={`decision-title-${entry.id}`}
                        onClose={() => setDecisionEntry(null)}
                        onCancel={(event) => {
                          if (busy) event.preventDefault()
                        }}
                      >
                        <h2 id={`decision-title-${entry.id}`}>
                          {ar ? 'تعديل النتيجة' : 'Override result'}: {studentLabel(student)}
                        </h2>
                        <form
                          onSubmit={(event) => {
                            event.preventDefault()
                            setDecisions((current) => ({ ...current, [entry.id]: decisionDraft }))
                            void save('/api/admin/enrollments/decision', {
                              id: entry.id,
                              ...decisionDraft,
                            }).then((ok) => {
                              if (!ok) {
                                setDecisionError(true)
                                return
                              }
                              dialogRef.current?.close()
                              setDecisions((current) => {
                                const next = { ...current }
                                delete next[entry.id]
                                return next
                              })
                            })
                          }}
                        >
                          <label>
                            {ar ? 'القرار' : 'Decision'}
                            <select
                              value={decisionDraft.result}
                              disabled={busy}
                              onChange={(event) => {
                                const result = event.target.value
                                if (
                                  result === 'pass' ||
                                  result === 'fail' ||
                                  result === 'calculated'
                                )
                                  setDecisions((current) => ({
                                    ...current,
                                    [entry.id]: { ...decisionDraft, result },
                                  }))
                              }}
                            >
                              <option value="pass">{ar ? 'ناجح' : 'Pass'}</option>
                              <option value="fail">{ar ? 'راسب' : 'Fail'}</option>
                              <option value="calculated">
                                {ar ? 'استعادة النتيجة المحسوبة' : 'Restore calculated result'}
                              </option>
                            </select>
                          </label>
                          <label>
                            {ar ? 'سبب القرار (مطلوب)' : 'Decision note (required)'}
                            <textarea
                              required
                              maxLength={2000}
                              disabled={busy}
                              value={decisionDraft.note}
                              onChange={(event) =>
                                setDecisions((current) => ({
                                  ...current,
                                  [entry.id]: { ...decisionDraft, note: event.target.value },
                                }))
                              }
                            />
                          </label>
                          {decisionError && (
                            <p role="alert">
                              {ar
                                ? 'تعذر حفظ القرار. حاول مرة أخرى.'
                                : 'Could not save decision. Try again.'}
                            </p>
                          )}
                          <button
                            className="secondary"
                            disabled={busy || offline || !decisionDraft.note.trim()}
                          >
                            {ar ? 'حفظ القرار' : 'Save decision'}
                          </button>
                        </form>
                        {entry.gradeDecisions.length > 0 && (
                          <details className="decision-history">
                            <summary>
                              {ar ? 'سجل القرارات' : 'Decision history'} (
                              {entry.gradeDecisions.length})
                            </summary>
                            <ul>
                              {[...entry.gradeDecisions].reverse().map((item) => {
                                const actor = accounts.find(
                                  (account) => account.authUserId === item.actor,
                                )
                                return (
                                  <li key={item.requestId}>
                                    <div className="decision-history-heading">
                                      <strong
                                        className={
                                          item.result === 'calculated'
                                            ? undefined
                                            : `grade-${item.result}`
                                        }
                                      >
                                        {item.result === 'calculated'
                                          ? ar
                                            ? 'المحسوبة'
                                            : 'Calculated'
                                          : resultLabel(item.result)}
                                      </strong>
                                      <time dateTime={item.at}>
                                        {new Intl.DateTimeFormat(ar ? 'ar' : 'en', {
                                          dateStyle: 'medium',
                                          timeStyle: 'short',
                                        }).format(new Date(item.at))}
                                      </time>
                                    </div>
                                    <p dir="auto">{item.note}</p>
                                    {actor ? (
                                      <a
                                        className="decision-history-actor"
                                        dir="auto"
                                        href={`?${new URLSearchParams({ page: 'app', view: 'settings', account: actor.authUserId })}`}
                                        onClick={(event) => {
                                          if (
                                            event.button !== 0 ||
                                            event.metaKey ||
                                            event.ctrlKey ||
                                            event.shiftKey ||
                                            event.altKey
                                          )
                                            return
                                          event.preventDefault()
                                          openChildView({
                                            view: 'settings',
                                            account: actor.authUserId,
                                          })
                                        }}
                                      >
                                        {accountProfileLabel(actor)}
                                      </a>
                                    ) : (
                                      <span>
                                        {ar
                                          ? 'اسم المسؤول غير متاح'
                                          : 'Administrator name unavailable'}
                                      </span>
                                    )}
                                  </li>
                                )
                              })}
                            </ul>
                          </details>
                        )}
                        <button
                          type="button"
                          className="secondary"
                          disabled={busy}
                          onClick={() => dialogRef.current?.close()}
                        >
                          {ar ? 'إلغاء' : 'Cancel'}
                        </button>
                      </dialog>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {!course.open && <p role="status">{ar ? 'الدورة مغلقة' : 'Course closed'}</p>}
      {course.open && (
        <button
          className="primary"
          disabled={busy || offline || settingsDirty || !!gradeDirty || missing.length > 0}
          onClick={() => void save('/api/admin/courses/status', { id: course.id, open: false })}
        >
          {ar ? 'إغلاق الدورة' : 'Close course'}
        </button>
      )}
    </>
  )
}
