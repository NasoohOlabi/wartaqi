import { useEffect, useState, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { messageGroupSchema, messagePeerSchema } from './messaging/contracts'
import { appViewQueryKeys } from './appViewQueryKeys'
import type { AssistantAttendanceLink } from './siteAssistantApi'

export function useRosterSearch(
  query: Pick<ReturnType<typeof useQueryState>, 'q' | 'view' | 'tab'>,
) {
  const [privateSearch, setPrivateSearch] = useState<string | null>(null)
  const active = query.view === 'student' || (query.view === 'notebook' && query.tab === 'roster')
  if (!active && privateSearch !== null) setPrivateSearch(null)
  function setRosterSearch(value: string) {
    const privateTerm = /\p{Nd}/u.test(value) || /^[\s+().-]+$/.test(value)
    setPrivateSearch(privateTerm ? value : null)
    setQuery({ q: privateTerm ? '' : value })
  }
  return { rosterQ: privateSearch ?? query.q, setRosterSearch }
}

const registrationSchema = z.enum(['all', 'recorded', 'unmarked'])
export type Registration = z.infer<typeof registrationSchema>
const tabSchema = z.enum(['dashboard', 'attendance', 'roster', 'summary', 'charts'])
const settingsSectionSchema = z
  .enum(['accounts', 'students', 'hub', 'courses', 'create-accounts'])
  .catch('accounts')
export type Tab = z.infer<typeof tabSchema>
export function isAttendanceTab(tab: Tab) {
  return tab === 'attendance' || tab === 'summary' || tab === 'charts'
}
export function today() {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
function subscribe(callback: () => void) {
  window.addEventListener('popstate', callback)
  return () => window.removeEventListener('popstate', callback)
}
export function useQueryState() {
  const search = useSyncExternalStore(subscribe, () => window.location.search)
  const query = sanitizedSearch(search)
  const explicitTab = tabSchema.safeParse(query.get('tab')).data
  const view =
    z
      .enum([
        'invitation-message',
        'settings',
        'administration',
        'add-student',
        'edit-student',
        'notebook',
        'courses',
        'student',
        'profile',
        'history',
        'telegram',
        'changes',
        'messages',
      ])
      .safeParse(query.get('view')).data ?? 'notebook'
  const registration =
    registrationSchema.safeParse(query.get('registration')).data ??
    (query.get('unmarked') === '1' ? 'unmarked' : 'all')
  return {
    page: z.enum(['home', 'app']).safeParse(query.get('page')).data ?? 'home',
    phoneSignIn: query.get('login') === 'phone',
    view: view === 'notebook' && query.get('tab') === 'history' ? 'history' : view,
    settingsSection: settingsSectionSchema.parse(query.get('settingsSection')),
    settingsHub: isSettingsHub(query),
    settingsSearch: query.get('settingsSearch') ?? '',
    tab: explicitTab ?? 'dashboard',
    explicitTab,
    date: z.iso.date().safeParse(query.get('date')).data ?? today(),
    from: z.iso.date().safeParse(query.get('from')).data ?? today().slice(0, 7) + '-01',
    to: z.iso.date().safeParse(query.get('to')).data ?? today(),
    q: query.get('q') ?? '',
    group: query.get('group') ?? '',
    student: query.get('student') ?? '',
    inviteMessage: z.uuid().safeParse(query.get('inviteMessage')).data ?? '',
    account: z.string().min(1).max(256).safeParse(query.get('account')).data ?? '',
    course: z.uuid().safeParse(query.get('course')).data ?? '',
    messageCourse: query.get('messageCourse') ?? '',
    messageGroup: query.get('messageGroup') ?? '',
    messagePeer: query.get('messagePeer') ?? '',
    messageView: z.literal('new').safeParse(query.get('messageView')).data ?? '',
    courseScope:
      z.union([z.uuid(), z.literal('none'), z.literal('all')]).safeParse(query.get('course'))
        .data ?? '',
    courseView:
      z
        .enum(['create', 'edit', 'students', 'groups', 'grades', 'history'])
        .safeParse(query.get('courseView')).data ?? '',
    studentMode:
      z.enum(['all', 'groups', 'books']).safeParse(query.get('studentMode')).data ?? 'all',
    all: query.get('all') === '1',
    missingScores: query.get('missing') === '1',
    registration,
    unmarked: registration === 'unmarked',
    before:
      z
        .string()
        .regex(/^[1-9]\d{0,18}$/)
        .safeParse(query.get('before')).data ?? '',
  }
}
// Invitation receipts and sign-in stay in the URL and are absent from the service worker allowlist.
const allowedKeys = new Set<string>([...appViewQueryKeys, 'inviteMessage', 'login'])
const messageKeys = new Set([
  'page',
  'view',
  'login',
  'messageCourse',
  'messageGroup',
  'messagePeer',
  'messageView',
  'q',
])
export const messagesInbox = {
  view: 'messages',
  messageCourse: '',
  messageGroup: '',
  messagePeer: '',
  messageView: '',
  q: '',
}

function sanitizeMessageNavigation(query: URLSearchParams) {
  if (query.get('view') === 'messages') {
    for (const key of [...query.keys()]) if (!messageKeys.has(key)) query.delete(key)
    const peer = messagePeerSchema.safeParse(query.get('messagePeer')).data
    if (peer) {
      query.set('messagePeer', peer.toLowerCase())
      query.delete('messageCourse')
      query.delete('messageGroup')
      query.delete('messageView')
      query.delete('q')
      return
    }
    query.delete('messagePeer')
    const course = z.uuid().safeParse(query.get('messageCourse')).data
    const group = messageGroupSchema.safeParse(query.get('messageGroup')).data
    if (course && group) {
      query.set('messageCourse', course.toLowerCase())
      query.set('messageGroup', group.toLowerCase())
      query.delete('messageView')
      query.delete('q')
      return
    }
    // Both the inbox and the contact picker use q. An open room clears it above.
  }
  query.delete('messagePeer')
  query.delete('messageCourse')
  query.delete('messageGroup')
  if (query.get('view') !== 'messages' || query.get('messageView') !== 'new')
    query.delete('messageView')
}

function isSettingsHub(query: URLSearchParams) {
  return (
    query.get('view') === 'settings' &&
    query.get('settingsSection') === 'hub' &&
    !query.get('account') &&
    !query.get('student')
  )
}

function isSettingsChild(query: URLSearchParams) {
  const view = query.get('view')
  const section = query.get('settingsSection')
  return (
    (view === 'settings' && !isSettingsHub(query)) ||
    view === 'history' ||
    view === 'telegram' ||
    (['courses', 'add-student', 'edit-student', 'student'].includes(view ?? '') &&
      (section === 'hub' || section === 'courses'))
  )
}

function sanitizeSettingsNavigation(query: URLSearchParams) {
  if (!isSettingsHub(query)) query.delete('settingsSearch')
  const view = query.get('view')
  if (
    view !== 'settings' &&
    view !== 'administration' &&
    !['courses', 'add-student', 'edit-student', 'student'].includes(view ?? '')
  )
    query.delete('settingsSection')
}

const settingsDestinations = {
  hub: { view: 'settings', settingsSection: 'hub' },
  groups: { view: 'courses', settingsSection: 'hub', courseView: 'groups' },
  'manage-students': { view: 'courses', settingsSection: 'hub', courseView: 'students' },
  grades: { view: 'courses', settingsSection: 'hub', courseView: 'grades' },
  'edit-course': { view: 'courses', settingsSection: 'hub', courseView: 'edit' },
  'add-student': { view: 'add-student', settingsSection: 'hub' },
  'create-accounts': { view: 'settings', settingsSection: 'create-accounts' },
  'create-course': { view: 'courses', settingsSection: 'hub', courseView: 'create' },
  students: { view: 'settings', settingsSection: 'students' },
  accounts: { view: 'settings' },
  courses: { view: 'courses', settingsSection: 'courses' },
  history: { view: 'history' },
  telegram: { view: 'telegram' },
}

const settingsReset = Object.fromEntries(
  appViewQueryKeys.filter((key) => key !== 'page' && key !== 'course').map((key) => [key, '']),
)

export function settingsDestination(
  destination: keyof typeof settingsDestinations,
  courseId?: string,
): Record<string, string> {
  return {
    ...settingsReset,
    inviteMessage: '',
    ...settingsDestinations[destination],
    ...(courseId === undefined ? {} : { course: courseId }),
  }
}

export function sanitizedSearch(search: string) {
  const query = new URLSearchParams(search)
  for (const key of [...query.keys()]) if (!allowedKeys.has(key)) query.delete(key)
  sanitizeMessageNavigation(query)
  if (query.get('view') === 'diagnostics') {
    query.set('view', 'settings')
    query.delete('settingsSection')
    query.delete('account')
  }
  sanitizeSettingsNavigation(query)
  if (!['username', 'phone'].includes(query.get('login') ?? '')) query.delete('login')
  if (query.get('tab') === 'notes') {
    query.set('tab', 'attendance')
    for (const key of ['from', 'to', 'student', 'q', 'group']) query.delete(key)
  }
  const tables = query.get('tables')
  if (tables && tables.length <= maxTableStateLength && isLegacyTableState(tables))
    query.set('tables', encodeTableState(tables))
  return query
}
function publicHash(hash: string) {
  const value = hash.startsWith('#') ? hash.slice(1) : hash
  if (!value || new URLSearchParams(value).has('access')) return ''
  return `#${value}`
}

export function viewLinkFrom(url: URL) {
  const search = sanitizedSearch(url.search).toString()
  return `${url.origin}${url.pathname}${search ? `?${search}` : ''}${publicHash(url.hash)}`
}

export function currentViewLink(attendanceAccountId?: string) {
  const url = new URL(window.location.href)
  const search = sanitizedSearch(url.search)
  if (
    attendanceAccountId &&
    (search.get('view') ?? 'notebook') === 'notebook' &&
    search.get('tab') === 'attendance'
  ) {
    const tables = readTableStates(url.search)
    const attendance = tables[attendanceTableId] ?? emptyTableState
    if (!attendance.sorting.length && !attendance.unsorted) {
      const saved = parseSortingPreference(readSortingPreference(attendanceAccountId))
      tables[attendanceTableId] = { ...attendance, sorting: attendanceDefaultSorting(saved) }
      url.searchParams.set('tables', encodeTableState(JSON.stringify(tables)))
    }
  }
  return viewLinkFrom(url)
}

export function attendanceLinkHref(link: AssistantAttendanceLink) {
  const query = new URLSearchParams({
    page: 'app',
    view: 'notebook',
    tab: 'attendance',
  })
  if (link.courseId) query.set('course', link.courseId.toLowerCase())
  if (link.page !== 'attendance') query.set('date', link.date)
  return `/?${query}`
}

export function queryHref(values: Record<string, string>) {
  const query = sanitizedSearch(window.location.search)
  if (
    ['view', 'tab', 'course', 'courseView', 'student', 'q', 'group'].some(
      (key) => key in values && (query.get(key) ?? '') !== values[key],
    )
  )
    query.delete('before')
  for (const [key, value] of Object.entries(values)) {
    if (!allowedKeys.has(key)) continue
    if (value) query.set(key, value)
    else query.delete(key)
  }
  sanitizeMessageNavigation(query)
  sanitizeSettingsNavigation(query)
  const search = query.toString()
  return window.location.pathname + (search ? `?${search}` : '')
}

function writeQuery(values: Record<string, string>, push: boolean, child = false) {
  const href = queryHref(values)
  const current = window.location.pathname + window.location.search + window.location.hash
  if (href === current) return
  const previous = window.history.state
  const previousDepth = previous?.settingsHubDepth
  let settingsHubDepth: number | undefined
  if (child || previousDepth) {
    const source = sanitizedSearch(window.location.search)
    const destination = new URL(href, window.location.href).searchParams
    // Skip intermediate course tabs when returning to the filtered Settings page.
    if (isSettingsChild(destination)) {
      if (push && child && isSettingsHub(source)) settingsHubDepth = 1
      else if (isSettingsChild(source) && Number.isSafeInteger(previousDepth) && previousDepth > 0)
        settingsHubDepth = previousDepth + Number(push)
    }
  }
  const state = push
    ? child || settingsHubDepth
      ? { workspaceChild: child, settingsHubDepth }
      : null
    : previousDepth === settingsHubDepth
      ? previous
      : { ...previous, settingsHubDepth }
  window.history[push ? 'pushState' : 'replaceState'](state, '', href)
  window.dispatchEvent(new PopStateEvent('popstate'))
  if (push) window.scrollTo(0, 0)
}

export function setQuery(values: Record<string, string>, push = false) {
  writeQuery(values, push)
}

export function openChildView(values: Record<string, string>) {
  writeQuery(values, true, true)
}

export function returnToParent(fallback: Record<string, string>) {
  if (window.history.state?.workspaceChild === true) window.history.back()
  else setQuery(fallback)
}

export function backToSettings(ar: boolean) {
  return {
    label: ar ? 'العودة إلى الإعدادات' : 'Back to settings',
    onClick: () => {
      const depth = window.history.state?.settingsHubDepth
      if (Number.isSafeInteger(depth) && depth > 0) window.history.go(-depth)
      else setQuery(settingsDestination('hub'))
    },
  }
}

export function courseListBack(ar: boolean, { clearStudentFilters = false } = {}) {
  const section = sanitizedSearch(window.location.search).get('settingsSection')
  if (section === 'hub') return backToSettings(ar)
  return {
    label: ar ? 'كل الدورات' : 'All courses',
    onClick: () => {
      const values = {
        view: 'courses',
        courseView: '',
        course: '',
        q: '',
        ...(clearStudentFilters ? { group: '', student: '' } : {}),
      }
      if (section === 'courses') returnToParent(values)
      else setQuery(values, true)
    },
  }
}

export function navigatePage(page: 'home' | 'app') {
  window.history.pushState(null, '', window.location.pathname + (page === 'app' ? '?page=app' : ''))
  window.dispatchEvent(new PopStateEvent('popstate'))
  window.scrollTo(0, 0)
}

const coursePreferenceSchema = z.union([z.literal(''), z.uuid()])
const coursePreferenceKey = (accountId: string) => `halaqa-course:${accountId}`

function saveCoursePreference(accountId: string, course: string) {
  try {
    localStorage.setItem(coursePreferenceKey(accountId), JSON.stringify(course))
  } catch {
    // The URL remains usable when preference storage is unavailable.
  }
}

export function useCoursePreference(
  accountId: string | undefined,
  loaded: boolean,
  courses: { id: string }[],
) {
  const [ready, setReady] = useState(!accountId)
  const [defaultCourse, setDefaultCourse] = useState('')
  useEffect(() => {
    if (!accountId || !loaded || ready) return
    let selection = ''
    try {
      const stored = localStorage.getItem(coursePreferenceKey(accountId))
      if (stored !== null)
        selection = coursePreferenceSchema.safeParse(JSON.parse(stored)).data ?? ''
    } catch {
      // Ignore an unavailable or malformed preference.
    }
    if (selection && !courses.some((course) => course.id === selection)) selection = ''
    const query = new URLSearchParams(window.location.search)
    const notebook = !query.has('view') || query.get('view') === 'notebook'
    const explicit = query.get('course')
    if (notebook && explicit === null && selection) setQuery({ course: selection })
    else if (
      explicit &&
      explicit !== 'all' &&
      explicit !== 'none' &&
      (!z.uuid().safeParse(explicit).success || !courses.some((course) => course.id === explicit))
    ) {
      setQuery({ course: 'none' })
    }
    // oxlint-disable-next-line react/set-state-in-effect
    setDefaultCourse(selection)
    setReady(true)
  }, [accountId, loaded, courses, ready])
  function chooseDefault(course: string) {
    if (accountId) saveCoursePreference(accountId, course)
    setDefaultCourse(course)
    const scope = course || 'none'
    if (new URLSearchParams(window.location.search).get('course') !== scope)
      setQuery({ course: scope, student: '' }, true)
  }
  return { ready, defaultCourse, chooseDefault }
}

export function navigateNotebook(
  tab: Tab,
  defaultCourse: string | undefined,
  values: Record<string, string> = {},
) {
  setQuery(
    {
      ...values,
      view: 'notebook',
      settingsSection: '',
      tab,
      course: defaultCourse === undefined ? '' : defaultCourse || 'none',
    },
    true,
  )
}

const accountGroupingSchema = z.enum(['role', 'status'])
const sortingSchema = z.array(z.object({ id: z.string().max(100), desc: z.boolean() })).max(30)
const tableStateSchema = z.object({
  sorting: sortingSchema,
  filters: z.array(z.object({ id: z.string().max(100), value: z.string().max(200) })).max(30),
  groupBy: accountGroupingSchema.optional().catch(undefined),
  unsorted: z.literal(true).optional().catch(undefined),
})
type TableState = z.infer<typeof tableStateSchema>
export const attendanceTableId = 'attendance'
export const attendanceColumn = {
  student: 'student',
  level: 'level',
  teacher: 'teacher',
  mark: 'attendance',
}
const attendanceSortColumns = new Set(Object.values(attendanceColumn))
const teacherAscending: TableState['sorting'] = [{ id: attendanceColumn.teacher, desc: false }]
const emptyTableState: TableState = { sorting: [], filters: [] }
const maxTableStateLength = 10000

const sortingPreferenceKey = (accountId: string) => `halaqa-attendance-sort:${accountId}`
const sortingPreferenceEvent = 'halaqa-attendance-sort-change'

function readSortingPreference(accountId: string) {
  try {
    return localStorage.getItem(sortingPreferenceKey(accountId))
  } catch {
    return null
  }
}

function validAttendanceSorting(sorting: TableState['sorting']) {
  return sorting.filter((item) => attendanceSortColumns.has(item.id))
}

function parseSortingPreference(stored: string | null): TableState['sorting'] {
  if (!stored || stored.length > maxTableStateLength) return []
  try {
    return validAttendanceSorting(sortingSchema.safeParse(JSON.parse(stored)).data ?? [])
  } catch {
    return []
  }
}

function attendanceDefaultSorting(saved: TableState['sorting']) {
  return saved.length ? saved : teacherAscending
}

function subscribeSortingPreference(callback: () => void) {
  window.addEventListener('storage', callback)
  window.addEventListener(sortingPreferenceEvent, callback)
  return () => {
    window.removeEventListener('storage', callback)
    window.removeEventListener(sortingPreferenceEvent, callback)
  }
}

export function useAttendanceSortPreference(accountId: string) {
  const stored = useSyncExternalStore(subscribeSortingPreference, () =>
    readSortingPreference(accountId),
  )
  const saved = parseSortingPreference(stored)
  return {
    sorting: attendanceDefaultSorting(saved),
    saved: saved.length > 0,
    write: (sorting: TableState['sorting']) => {
      const key = sortingPreferenceKey(accountId)
      try {
        if (sorting.length) localStorage.setItem(key, JSON.stringify(sorting))
        else localStorage.removeItem(key)
      } catch {
        return false
      }
      window.dispatchEvent(new Event(sortingPreferenceEvent))
      return true
    },
  }
}

function isLegacyTableState(value: string) {
  return value.trimStart().startsWith('{')
}

function encodeTableState(json: string) {
  // Some share targets decode URL escapes before detecting links in pasted text.
  const bytes = Array.from(new TextEncoder().encode(json), (byte) => String.fromCharCode(byte))
  return btoa(bytes.join('')).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function readTableStates(search: string) {
  const raw = new URLSearchParams(search).get('tables')
  // UTF-8 can use three bytes per UTF-16 code unit, then Base64 uses four characters per three bytes.
  if (!raw || raw.length > maxTableStateLength * 4) return {}
  try {
    const json = isLegacyTableState(raw)
      ? raw
      : new TextDecoder('utf-8', { fatal: true }).decode(
          Uint8Array.from(atob(raw.replaceAll('-', '+').replaceAll('_', '/')), (byte) =>
            byte.charCodeAt(0),
          ),
        )
    if (json.length > maxTableStateLength) return {}
    const tables =
      z.record(z.string().max(100), tableStateSchema).safeParse(JSON.parse(json)).data ?? {}
    const attendance = tables[attendanceTableId]
    if (attendance) attendance.sorting = validAttendanceSorting(attendance.sorting)
    return tables
  } catch {
    return {}
  }
}
export function useTableQuery(id: string) {
  const search = useSyncExternalStore(subscribe, () => window.location.search)
  return readTableStates(search)[id] ?? emptyTableState
}
export function setTableQuery(id: string, state: TableState) {
  const states = readTableStates(window.location.search)
  if (!state.sorting.length && !state.filters.length && !state.groupBy && !state.unsorted)
    delete states[id]
  else states[id] = state
  setQuery({ tables: Object.keys(states).length ? encodeTableState(JSON.stringify(states)) : '' })
}

export const accountsTableId = 'admin-accounts'

export function useAccountGrouping() {
  const { groupBy } = useTableQuery(accountsTableId)
  return {
    groupBy,
    setGroupBy: (value: string) => {
      const current = readTableStates(window.location.search)[accountsTableId] ?? emptyTableState
      setTableQuery(accountsTableId, {
        ...current,
        groupBy: accountGroupingSchema.safeParse(value).data,
      })
    },
  }
}
