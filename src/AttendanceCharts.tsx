import { useMemo, useRef, useState } from 'react'
import { Download, FileArchive, Pencil, Plus, Share2, Users } from 'lucide-react'
import type { Attendance, Student } from '../shared/ledger'
import { attendanceChartRows, drawAttendanceChart, labelChartRows } from './attendanceChart'
import { MoveChartStudents, type ChartGroupOption } from './MoveChartStudents'
import { formatLevel } from './levelFormat'
import { useLanguage } from './useLanguage'
import './AttendanceCharts.css'

type ChartSource = {
  students: Student[]
  attendance: { value: Attendance }[]
  scope: string
  courseLevels?: ReadonlyMap<string, string>
  courseTeachers?: ReadonlyMap<string, { id: string; name: string }>
}

type ChartPage = Parameters<typeof drawAttendanceChart>[0]
type Group = {
  id: string
  label: { kind: 'all' | 'new' | 'level' | 'teacher'; value?: string }
  name?: string
  title?: string
  showNames: boolean
}

type Grouping = 'level' | 'teacher'
const initialGroup: Group = { id: 'all', label: { kind: 'all' }, showNames: true }

function groupName(group: Group, ar: boolean) {
  if (group.name?.trim()) return group.name.trim()
  const { kind, value } = group.label
  switch (kind) {
    case 'all':
      return ar ? 'جميع الطلاب' : 'All students'
    case 'new':
      return ar ? 'مجموعة جديدة' : 'New group'
    case 'level':
      if (!value) return ar ? 'بلا مستوى' : 'No level'
      return ar ? `المستوى ${value}` : `Level ${value}`
    case 'teacher':
      return value || (ar ? 'بلا معلّم' : 'Unassigned')
  }
}

function autoGroupLabel(
  mode: Grouping,
  student: Student,
  courseLevels: ChartSource['courseLevels'],
  courseTeachers: ChartSource['courseTeachers'],
) {
  if (mode === 'teacher') {
    const teacher = courseTeachers?.get(student.studentId)
    return { id: `teacher:${teacher?.id ?? ''}`, label: { kind: mode, value: teacher?.name } }
  }
  const level = courseLevels ? (courseLevels.get(student.studentId) ?? '') : student.group
  const value = formatLevel(level.trim())
  return { id: `level:${value}`, label: { kind: mode, value } }
}

export function AttendanceCharts({
  students,
  attendance,
  scope,
  courseLevels,
  courseTeachers,
}: ChartSource) {
  const { language, t } = useLanguage()
  const ar = language === 'ar'
  const number = useMemo(() => new Intl.NumberFormat(language), [language])
  const [groups, setGroups] = useState<Group[]>([initialGroup])
  const [assignments, setAssignments] = useState<ReadonlyMap<string, string>>(() => new Map())
  const [groupId, setGroupId] = useState(initialGroup.id)
  const [editor, setEditor] = useState<'edit' | 'move' | null>(null)
  const [regroup, setRegroup] = useState<Grouping | null>(null)
  const [packing, setPacking] = useState(false)
  const [zipError, setZipError] = useState(false)
  const groupSwitcher = useRef<HTMLSelectElement>(null)
  const rows = useMemo(() => attendanceChartRows(students, attendance), [students, attendance])
  const active = groups.find((group) => group.id === groupId) ?? groups[0]
  const roster = useMemo(() => {
    const byGroup = new Map<string, typeof rows>(groups.map(({ id }) => [id, []]))
    const byStudent = new Map<string, string>()
    for (const row of rows) {
      const id = row.student.studentId
      const assigned = assignments.get(id)
      const group = assigned && byGroup.has(assigned) ? assigned : groups[0].id
      byGroup.get(group)?.push(row)
      byStudent.set(id, group)
    }
    return { byGroup, byStudent }
  }, [assignments, groups, rows])
  const groupOptions = groups.map((group): ChartGroupOption => ({
    id: group.id,
    name: groupName(group, ar),
    count: roster.byGroup.get(group.id)?.length ?? 0,
  }))
  const charts = useMemo(() => {
    if (!attendance.length) return []
    const populated = groups.filter((group) => roster.byGroup.get(group.id)?.length)
    return populated.flatMap((group, index) => {
      const groupRows = roster.byGroup.get(group.id)
      if (!groupRows) return []
      const chart: ChartPage = {
        rows: labelChartRows(groupRows, language, group.showNames, ''),
        scope,
        page: index + 1,
        pages: populated.length,
        language,
        groupTitle: group.title?.trim() || groupName(group, ar),
      }
      return [{ id: group.id, chart }]
    })
  }, [ar, attendance.length, groups, language, roster, scope])
  const preview = charts.find(({ id }) => id === active.id)
  const activeName = groupName(active, ar)
  const activeCount = roster.byGroup.get(active.id)?.length ?? 0
  const zipLabel = ar ? 'تنزيل جميع الصور (ZIP)' : 'Download all images (ZIP)'

  function updateActive(changes: Partial<Pick<Group, 'name' | 'title' | 'showNames'>>) {
    setGroups((previous) =>
      previous.map((group) => (group.id === active.id ? { ...group, ...changes } : group)),
    )
  }

  function addGroup() {
    const id = crypto.randomUUID()
    setGroups((previous) => [...previous, { id, label: { kind: 'new' }, showNames: true }])
    setGroupId(id)
    setRegroup(null)
    setEditor('edit')
  }

  function removeEmptyGroup() {
    const remaining = groups.find(({ id }) => id !== active.id)
    if (!remaining) return
    setGroups((previous) => previous.filter(({ id }) => id !== active.id))
    setGroupId(remaining.id)
    setEditor(null)
    groupSwitcher.current?.focus()
  }

  function moveStudents(studentIds: ReadonlySet<string>, destination: string) {
    setAssignments((previous) => {
      const next = new Map(previous)
      for (const id of studentIds) next.set(id, destination)
      return next
    })
    setGroupId(destination)
    setEditor(null)
    groupSwitcher.current?.focus()
  }

  function groupAutomatically(mode: Grouping) {
    const nextGroups = new Map<string, Group>()
    const nextAssignments = new Map<string, string>()
    const anonymous = new Set(groups.filter(({ showNames }) => !showNames).map(({ id }) => id))
    for (const student of students) {
      const { id, label } = autoGroupLabel(mode, student, courseLevels, courseTeachers)
      const group = nextGroups.get(id) ?? { id, label, showNames: true }
      const previousGroup = roster.byStudent.get(student.studentId)
      if (previousGroup && anonymous.has(previousGroup)) group.showNames = false
      nextGroups.set(id, group)
      nextAssignments.set(student.studentId, id)
    }
    const sorted = [...nextGroups.values()].sort((a, b) => {
      if (!a.label.value || !b.label.value) return Number(!a.label.value) - Number(!b.label.value)
      return a.label.value.localeCompare(b.label.value, language, { numeric: true })
    })
    if (!sorted.length) return
    setGroups(sorted)
    setAssignments(nextAssignments)
    setGroupId(sorted[0].id)
    setRegroup(null)
    setEditor(null)
    groupSwitcher.current?.focus()
  }

  function requestGrouping(mode: Grouping) {
    if (groups.length === 1 && active === initialGroup) {
      groupAutomatically(mode)
    } else {
      setRegroup(mode)
      setEditor(null)
    }
  }

  async function downloadAll() {
    setPacking(true)
    setZipError(false)
    try {
      const { downloadAttendancePages } = await import('./downloadAttendancePages')
      await downloadAttendancePages(charts.length, (page) =>
        drawAttendanceChart(charts[page - 1].chart),
      )
    } catch {
      setZipError(true)
    } finally {
      setPacking(false)
    }
  }

  return (
    <section
      className="panel attendance-chart-workspace @container/charts space-y-3 p-3 sm:space-y-4 sm:p-5"
      aria-labelledby="attendance-charts"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="title" id="attendance-charts">
          {t('Charts')}
        </h1>
        {charts.length > 0 && (
          <button
            className="primary inline-flex max-w-full items-center justify-center gap-2 px-2.5 text-start text-sm sm:px-4"
            type="button"
            disabled={packing}
            onClick={() => void downloadAll()}
          >
            <FileArchive className="shrink-0" size={20} aria-hidden="true" />
            <span>{zipLabel}</span>
          </button>
        )}
      </header>
      {packing && <p role="status">{ar ? 'جارٍ تجهيز الصور…' : 'Preparing images…'}</p>}
      {zipError && (
        <p role="alert">
          {ar
            ? 'تعذر تجهيز الملف المضغوط. يمكنك تنزيل كل مخطط على حدة.'
            : 'Could not prepare the ZIP. You can download each chart separately.'}
        </p>
      )}
      {charts.length === 0 ? (
        <p className="muted">
          {ar ? 'لا توجد سجلات حضور لعرضها.' : 'No attendance records to chart.'}
        </p>
      ) : (
        <div className="grid items-start gap-3 @min-[46rem]/charts:grid-cols-[17rem_minmax(0,1fr)] @min-[46rem]/charts:gap-6">
          <div className="attendance-chart-inspector min-w-0 space-y-2 rounded-xl border px-2 pt-2 @min-[46rem]/charts:px-4 @min-[46rem]/charts:pt-4">
            <label className="flex-row items-center gap-2 @min-[46rem]/charts:flex-col @min-[46rem]/charts:items-stretch">
              {ar ? 'المجموعة' : 'Group'}
              <select
                ref={groupSwitcher}
                className="min-w-0 grow"
                value={active.id}
                onChange={(event) => {
                  setGroupId(event.target.value)
                  setRegroup(null)
                  setEditor(null)
                }}
              >
                {groupOptions.map(({ id, name, count }) => (
                  <option key={id} value={id}>
                    {`${name} (${number.format(count)})`}
                  </option>
                ))}
              </select>
            </label>
            <div
              className={courseTeachers ? 'grid grid-cols-3 gap-1.5' : 'grid grid-cols-2 gap-1.5'}
            >
              <button
                className="secondary inline-flex min-w-0 items-center justify-center gap-1 px-1 text-sm leading-tight"
                type="button"
                onClick={addGroup}
              >
                <Plus className="hidden shrink-0 min-[390px]:block" size={16} aria-hidden="true" />
                {ar ? 'إضافة مجموعة' : 'Add group'}
              </button>
              <button
                className="secondary min-w-0 px-1 text-sm leading-tight"
                type="button"
                aria-label={ar ? 'التجميع حسب المستوى' : 'Group by level'}
                onClick={() => requestGrouping('level')}
              >
                {ar ? 'حسب المستوى' : 'By level'}
              </button>
              {courseTeachers && (
                <button
                  className="secondary min-w-0 px-1 text-sm leading-tight"
                  type="button"
                  aria-label={ar ? 'التجميع حسب المعلّم' : 'Group by teacher'}
                  onClick={() => requestGrouping('teacher')}
                >
                  {ar ? 'حسب المعلّم' : 'By teacher'}
                </button>
              )}
            </div>
            {regroup && (
              <div className="attendance-chart-editor space-y-2 border-t pt-3">
                <p className="muted">
                  {ar
                    ? 'سيحل التجميع التلقائي محل مجموعات المخططات الحالية.'
                    : 'Automatic grouping will replace the current chart groups.'}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    className="primary px-3 text-sm"
                    type="button"
                    onClick={() => groupAutomatically(regroup)}
                  >
                    {ar ? 'استبدال المجموعات' : 'Replace groups'}
                  </button>
                  <button
                    className="secondary px-3 text-sm"
                    type="button"
                    onClick={() => setRegroup(null)}
                  >
                    {ar ? 'إلغاء' : 'Cancel'}
                  </button>
                </div>
              </div>
            )}
            <div className="attendance-chart-editor grid grid-cols-2 gap-x-2 border-t">
              <button
                className="inline-flex items-center gap-2 rounded-md px-1 text-start text-sm font-semibold hover:underline"
                type="button"
                aria-expanded={editor === 'edit'}
                onClick={() => {
                  setRegroup(null)
                  setEditor(editor === 'edit' ? null : 'edit')
                }}
              >
                <Pencil size={16} aria-hidden="true" />
                {ar ? 'تعديل المجموعة' : 'Edit group'}
              </button>
              <button
                className="inline-flex items-center gap-2 rounded-md px-1 text-start text-sm font-semibold hover:underline"
                type="button"
                aria-expanded={editor === 'move'}
                onClick={() => {
                  setRegroup(null)
                  setEditor(editor === 'move' ? null : 'move')
                }}
              >
                <Users size={17} aria-hidden="true" />
                {ar ? 'نقل الطلاب' : 'Move students'}
              </button>
            </div>
            {editor === 'edit' && (
              <div className="space-y-2 pb-3">
                <label>
                  {ar ? 'اسم المجموعة' : 'Group name'}
                  <input
                    dir="auto"
                    maxLength={100}
                    value={active.name ?? ''}
                    placeholder={groupName({ ...active, name: undefined }, ar)}
                    onChange={(event) => updateActive({ name: event.target.value })}
                  />
                </label>
                <label>
                  {ar ? 'عنوان المخطط' : 'Chart title'}
                  <input
                    dir="auto"
                    maxLength={140}
                    value={active.title ?? ''}
                    placeholder={activeName}
                    onChange={(event) => updateActive({ title: event.target.value })}
                  />
                </label>
                <label className="min-h-11 flex-row items-center gap-2">
                  <input
                    type="checkbox"
                    checked={active.showNames}
                    onChange={(event) => updateActive({ showNames: event.target.checked })}
                  />
                  {ar ? 'إظهار أسماء الطلاب' : 'Show student names'}
                </label>
                {activeCount === 0 && groups.length > 1 && (
                  <button
                    className="secondary px-3 text-sm"
                    type="button"
                    onClick={removeEmptyGroup}
                  >
                    {ar ? 'حذف المجموعة الفارغة' : 'Remove empty group'}
                  </button>
                )}
              </div>
            )}
            {editor === 'move' && (
              <div className="pb-3">
                <MoveChartStudents
                  key={active.id}
                  active={active.id}
                  groups={groupOptions}
                  studentGroups={roster.byStudent}
                  students={students}
                  onMove={moveStudents}
                />
              </div>
            )}
          </div>
          <Chart
            key={active.id}
            chart={preview?.chart}
            language={language}
            name={activeName}
            count={activeCount}
          />
        </div>
      )}
    </section>
  )
}

function Chart({
  chart,
  language,
  name,
  count,
}: {
  chart?: ChartPage
  language: 'en' | 'ar'
  name: string
  count: number
}) {
  const ar = language === 'ar'
  const [shareError, setShareError] = useState(false)
  const filename = `attendance-${chart?.page}-of-${chart?.pages}.png`
  const png = useMemo(() => {
    if (!chart) return null
    try {
      const canvas = drawAttendanceChart(chart)
      const url = canvas.toDataURL('image/png')
      return url.startsWith('data:image/png;')
        ? { url, width: canvas.width, height: canvas.height }
        : null
    } catch {
      return null
    }
  }, [chart])
  const file = useMemo(() => {
    if (!png || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function')
      return null
    try {
      const bytes = Uint8Array.from(atob(png.url.slice(png.url.indexOf(',') + 1)), (char) =>
        char.charCodeAt(0),
      )
      const candidate = new File([bytes], filename, { type: 'image/png' })
      return navigator.canShare({ files: [candidate] }) ? candidate : null
    } catch {
      return null
    }
  }, [png, filename])

  async function share() {
    if (!file) return
    setShareError(false)
    try {
      await navigator.share({ files: [file] })
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === 'AbortError')) setShareError(true)
    }
  }

  const format = new Intl.NumberFormat(language)
  const number = format.format(chart?.page ?? 1)
  const downloadLabel = ar ? `تنزيل المخطط ${number} بصيغة PNG` : `Download chart ${number} as PNG`
  const shareLabel = ar ? `مشاركة المخطط ${number}` : `Share chart ${number}`
  return (
    <section
      className="attendance-chart-preview min-w-0 rounded-xl border"
      aria-labelledby="attendance-chart-group-title"
    >
      <header className="flex items-center justify-between gap-2 px-2 py-1 sm:px-4 sm:py-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold wrap-anywhere" id="attendance-chart-group-title">
            <bdi>{name}</bdi>
          </h2>
          <p className="muted">
            {ar
              ? `الطلاب (${format.format(count)})`
              : `${format.format(count)} ${count === 1 ? 'student' : 'students'}`}
          </p>
        </div>
        {png && (
          <div className="flex shrink-0 gap-1">
            {file && (
              <button
                className="icon-button"
                type="button"
                aria-label={shareLabel}
                title={shareLabel}
                onClick={() => void share()}
              >
                <Share2 size={20} aria-hidden="true" />
              </button>
            )}
            <a
              className="secondary inline-flex size-11 items-center justify-center p-0"
              aria-label={downloadLabel}
              title={downloadLabel}
              href={png.url}
              download={filename}
            >
              <Download size={20} aria-hidden="true" />
            </a>
          </div>
        )}
      </header>
      {shareError && (
        <p className="px-3 pb-2 text-sm" role="alert">
          {ar
            ? 'تعذرت المشاركة. يمكنك تنزيل الصورة.'
            : 'Sharing failed. You can download the image.'}
        </p>
      )}
      <div className="attendance-chart-paper-frame rounded-b-xl border-t p-2 sm:p-4">
        {png ? (
          <img
            className="attendance-chart-paper mx-auto block h-auto w-full max-w-[55rem] rounded-sm"
            src={png.url}
            width={png.width}
            height={png.height}
            alt={
              ar ? `مخطط الحضور، ${chart?.groupTitle}` : `Attendance chart, ${chart?.groupTitle}`
            }
          />
        ) : chart ? (
          <p role="alert">{ar ? 'تعذر إنشاء الصورة.' : 'Could not create the image.'}</p>
        ) : (
          <p className="muted">
            {ar
              ? 'انقل طلابًا إلى هذه المجموعة لإنشاء المخطط.'
              : 'Move students into this group to create its chart.'}
          </p>
        )}
      </div>
      <ol className="sr-only" aria-label={ar ? 'بيانات المخطط' : 'Chart data'}>
        {chart?.rows.map((row) => (
          <li key={row.id}>
            {row.label} · {row.evidence}
          </li>
        ))}
      </ol>
    </section>
  )
}
