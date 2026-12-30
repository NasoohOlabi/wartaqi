import './SettingsHub.css'
import {
  BookOpen,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Pencil,
  Plus,
  Search,
  Send,
  ShieldCheck,
  UserRound,
  UserPlus,
  Users,
  UsersRound,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useRef } from 'react'
import { matchesText } from '../shared/studentSearch'
import { AssistantSettings } from './AssistantSettings'
import { assistantSettingsLabels } from './assistantSettingsLabels'
import {
  openChildView,
  queryHref,
  setQuery,
  settingsDestination,
  useQueryState,
} from './queryState'
import { useLanguage } from './useLanguage'
import { WorkspacePageHeader } from './WorkspacePageHeader'
import { whatsAppPages } from './whatsAppPages'

type SettingsItem = {
  destination: Parameters<typeof settingsDestination>[0]
  Icon: LucideIcon
  label: string
  description?: string
  aliases?: readonly string[]
}

type SettingsHubProps = {
  userId: string
  offline: boolean
  courses: readonly { id: string; name: string; open: boolean }[]
  selectedCourseId: string
  onSelectCourse: (id: string) => void
  canWrite: boolean
  coursesLoaded: boolean
}

function SettingsLink({ item, courseId }: { item: SettingsItem; courseId?: string }) {
  const { destination, Icon, label, description } = item
  const values = settingsDestination(destination, courseId)
  const labelId = `settings-hub-${destination}-label`
  const descriptionId = description && `settings-hub-${destination}-description`

  return (
    <a
      className="settings-hub-link"
      href={queryHref(values)}
      aria-labelledby={labelId}
      aria-describedby={descriptionId}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return
        event.preventDefault()
        openChildView(values)
      }}
    >
      <span className="settings-hub-link-icon">
        <Icon size={18} aria-hidden="true" />
      </span>
      <span className="settings-hub-link-copy">
        <strong id={labelId}>{label}</strong>
        {description && <span id={descriptionId}>{description}</span>}
      </span>
      <ChevronRight
        className="settings-hub-link-arrow icon-directional"
        size={16}
        aria-hidden="true"
      />
    </a>
  )
}

export function SettingsHub({
  userId,
  offline,
  courses,
  selectedCourseId,
  onSelectCourse,
  canWrite,
  coursesLoaded,
}: SettingsHubProps) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const { settingsSearch } = useQueryState()
  const search = useRef<HTMLInputElement>(null)
  const course = courses.find(({ id }) => id === selectedCourseId)

  const courseItems: SettingsItem[] = [
    {
      destination: 'groups',
      Icon: UsersRound,
      label: ar ? 'إدارة المجموعات' : 'Manage groups',
      aliases: ar ? ['توزيع الطلاب', 'تعيين المعلمين'] : ['teacher assignments', 'move students'],
    },
    {
      destination: 'manage-students',
      Icon: Users,
      label: ar ? 'إدارة الطلاب' : 'Manage students',
      aliases: ar
        ? ['التسجيل', 'العضوية', 'مستوى الدورة']
        : ['enrollment', 'membership', 'course level'],
    },
    {
      destination: 'grades',
      Icon: ClipboardList,
      label: ar ? 'الدرجات' : 'Grades',
      aliases: ar ? ['العلامات', 'النتائج'] : ['scores', 'results'],
    },
  ]
  if (canWrite)
    courseItems.push({
      destination: 'edit-course',
      Icon: Pencil,
      label: ar ? 'تعديل الدورة' : 'Edit course',
      aliases: ar ? ['إعدادات الدورة'] : ['course settings'],
    })

  const quickItems: SettingsItem[] = canWrite
    ? [
        {
          destination: 'add-student',
          Icon: UserPlus,
          label: t('Add student'),
          aliases: ar ? ['طالب جديد'] : ['new student'],
        },
        {
          destination: 'create-accounts',
          Icon: ShieldCheck,
          label: ar ? 'إنشاء حسابات' : 'Create accounts',
          aliases: ar ? ['دعوات', 'رابط دعوة'] : ['invitations', 'invite users'],
        },
        {
          destination: 'create-course',
          Icon: Plus,
          label: ar ? 'إنشاء دورة' : 'Create course',
          aliases: ar ? ['دورة جديدة', 'إضافة دورة'] : ['new course', 'add course'],
        },
      ]
    : []

  const directory: { label: string; items: SettingsItem[]; courseId?: string }[] = [
    {
      label: ar ? 'الأشخاص والصلاحيات' : 'People & access',
      items: [
        {
          destination: 'students',
          Icon: Users,
          label: t('Students'),
          description: ar ? 'سجل الطلاب وملفاتهم' : 'Student register and profiles',
          aliases: ar ? ['قائمة الطلاب'] : ['roster'],
        },
        {
          destination: 'teachers',
          Icon: UserRound,
          label: ar ? 'المعلمون' : 'Teachers',
          description: ar ? 'سجل المعلمين وملفاتهم' : 'Teacher register and profiles',
          aliases: ar ? ['قائمة المعلمين'] : ['staff roster'],
        },
        {
          destination: 'accounts',
          Icon: ShieldCheck,
          label: ar ? 'الحسابات' : 'Accounts',
          description: ar ? 'الأدوار وصلاحيات الدخول' : 'Roles and sign-in access',
          aliases: ar ? ['الموافقات'] : ['permissions', 'approvals'],
        },
      ],
    },
    {
      label: ar ? 'الدورات والنشاط' : 'Courses & activity',
      items: [
        {
          destination: 'courses',
          Icon: BookOpen,
          label: ar ? 'الدورات' : 'Courses',
          description: ar ? 'الدورات المفتوحة والمغلقة' : 'Open and closed courses',
        },
        {
          destination: 'history',
          Icon: CalendarClock,
          label: t('History & corrections'),
          description: ar
            ? 'مراجعة الحضور والملاحظات وتصحيحها'
            : 'Review and correct attendance and notes',
        },
        {
          destination: 'telegram',
          Icon: Send,
          label: ar ? 'تيليغرام' : 'Telegram',
          description: ar ? 'المحادثات وحالة تسليم الرسائل' : 'Conversations and message delivery',
        },
      ],
    },
  ]
  if (canWrite && !offline)
    directory.unshift({
      label: ar ? 'واتساب' : 'WhatsApp',
      items: [...whatsAppPages(ar)],
      courseId: course?.id,
    })

  const searchLabel = ar ? 'البحث في الإعدادات' : 'Search settings'
  const clearLabel = ar ? 'مسح البحث' : 'Clear search'
  const selectCourseLabel = ar ? 'اختيار الدورة' : 'Select course'
  const courseHeading = ar ? 'إدارة الدورة' : 'Course management'
  const searchTerm = settingsSearch.trim()
  const assistantLabels = assistantSettingsLabels[language]
  const showAssistant = [assistantLabels.title, assistantLabels.description, 'OpenAI'].some(
    (label) => matchesText(label, searchTerm),
  )
  const assistant = <AssistantSettings userId={userId} language={language} offline={offline} />
  const matches = ({ label, description = '', aliases = [] }: SettingsItem) =>
    [label, description, ...aliases].some((text) => text && matchesText(text, searchTerm))
  const visibleCourseItems = searchTerm ? courseItems.filter(matches) : courseItems
  const results = [{ items: quickItems, courseId: undefined }, ...directory].flatMap(
    ({ items, courseId }) => items.filter(matches).map((item) => ({ item, courseId })),
  )
  const showCoursePanel =
    visibleCourseItems.length > 0 ||
    matchesText(selectCourseLabel, searchTerm) ||
    matchesText(courseHeading, searchTerm)

  const coursePanel = (
    <section className="settings-hub-course" aria-labelledby="settings-hub-course-title">
      <div className="settings-hub-course-heading">
        <BookOpen size={22} aria-hidden="true" />
        <h2 id="settings-hub-course-title">{courseHeading}</h2>
      </div>
      {courses.length > 0 ? (
        <label className="settings-hub-course-select">
          <span className="sr-only">{selectCourseLabel}</span>
          <select value={course?.id ?? ''} onChange={(event) => onSelectCourse(event.target.value)}>
            <option value="" disabled>
              {selectCourseLabel}
            </option>
            {courses.map(({ id, name, open }) => (
              <option key={id} value={id}>
                {name}
                {open ? '' : ar ? ' (مغلقة)' : ' (closed)'}
              </option>
            ))}
          </select>
          <ChevronDown size={18} aria-hidden="true" />
        </label>
      ) : (
        <p className="settings-hub-course-status" role="status">
          {coursesLoaded
            ? ar
              ? 'لا توجد دورات محفوظة'
              : 'No saved courses'
            : ar
              ? 'جارٍ تحميل الدورات…'
              : 'Loading courses…'}
        </p>
      )}
      {course && visibleCourseItems.length > 0 && (
        <div className="settings-hub-course-actions">
          {visibleCourseItems.map((item) => (
            <SettingsLink key={item.destination} item={item} courseId={course.id} />
          ))}
        </div>
      )}
    </section>
  )

  return (
    <div className="settings-hub">
      <WorkspacePageHeader
        title={ar ? 'الإعدادات' : 'Settings'}
        actions={
          <div className="settings-hub-search" role="search" aria-label={searchLabel}>
            <Search size={19} aria-hidden="true" />
            <input
              ref={search}
              type="search"
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={settingsSearch}
              onChange={(event) => setQuery({ settingsSearch: event.target.value })}
            />
            {settingsSearch && (
              <button
                type="button"
                className="icon-button"
                aria-label={clearLabel}
                title={clearLabel}
                onClick={() => {
                  setQuery({ settingsSearch: '' })
                  search.current?.focus()
                }}
              >
                <X size={17} aria-hidden="true" />
              </button>
            )}
          </div>
        }
      />
      {searchTerm ? (
        <section className="settings-hub-results" aria-labelledby="settings-hub-results-title">
          <h2 id="settings-hub-results-title">{ar ? 'نتائج البحث' : 'Search results'}</h2>
          {showCoursePanel && coursePanel}
          {results.length > 0 && (
            <div className="panel settings-hub-results-grid">
              {results.map(({ item, courseId }) => (
                <SettingsLink key={item.destination} item={item} courseId={courseId} />
              ))}
            </div>
          )}
          {showAssistant && assistant}
          {!showCoursePanel && !showAssistant && results.length === 0 && (
            <p className="panel settings-hub-no-results" role="status">
              {ar ? 'لا توجد إعدادات مطابقة' : 'No matching settings'}
            </p>
          )}
        </section>
      ) : (
        <>
          <div className="settings-hub-primary">
            {coursePanel}
            {quickItems.length > 0 && (
              <nav className="panel settings-hub-quick" aria-labelledby="settings-hub-quick-title">
                <h2 id="settings-hub-quick-title">{ar ? 'وصول سريع' : 'Quick access'}</h2>
                {quickItems.map((item) => (
                  <SettingsLink key={item.destination} item={item} />
                ))}
              </nav>
            )}
          </div>
          <nav className="settings-hub-directory" aria-labelledby="settings-hub-directory-title">
            <h2 id="settings-hub-directory-title">
              {ar ? 'دليل الإعدادات' : 'Settings directory'}
            </h2>
            <div className="settings-hub-directory-grid">
              {directory.map(({ label, items, courseId }) => (
                <div className="panel settings-hub-category" key={label}>
                  <h3>{label}</h3>
                  {items.map((item) => (
                    <SettingsLink key={item.destination} item={item} courseId={courseId} />
                  ))}
                </div>
              ))}
            </div>
          </nav>
          <div className="settings-hub-assistant">{assistant}</div>
        </>
      )}
    </div>
  )
}
