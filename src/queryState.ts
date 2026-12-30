import {
  browserNavigationDriver,
  decodeTableState,
  encodeTableState,
  queryHref as workspaceQueryHref,
  readTableStates as readNavigationTables,
  sanitizedSearch as sanitizeNavigationSearch,
  updateTableState,
  viewLinkFrom as navigationViewLink,
  type SearchPolicy,
  type TablePolicy,
  type TableState as NavigationTableState,
} from '@nasooholabi/sanad-core/navigation'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { messageGroupSchema, messagePeerSchema } from './messaging/contracts'
import { appViewQueryKeys } from './appViewQueryKeys'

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
  .enum(['accounts', 'students', 'teachers', 'hub', 'courses', 'create-accounts'])
  .catch('accounts')
export type Tab = z.infer<typeof tabSchema>
export function isAttendanceTab(tab: Tab) {
  return tab === 'attendance' || tab === 'summary' || tab === 'charts'
}

const damascusDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Damascus',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function today() {
  return damascusDate.format(new Date())
}
function subscribe(callback: () => void) {
  return browserNavigationDriver().subscribe(callback)
}
export function useQueryState() {
  const search = useSyncExternalStore(subscribe, workspaceSearch)
  const query = sanitizedSearch(search)
  const explicitTab = tabSchema.safeParse(query.get('tab')).data
  const explicitDate = z.iso.date().safeParse(query.get('date')).data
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
    date: explicitDate ?? today(),
    explicitDate,
    from: z.iso.date().safeParse(query.get('from')).data ?? today().slice(0, 7) + '-01',
    to: z.iso.date().safeParse(query.get('to')).data ?? today(),
    q: query.get('q') ?? '',
    group: query.get('group') ?? '',
    student: query.get('student') ?? '',
    rosterTeacher: z.uuid().safeParse(query.get('rosterTeacher')).data ?? '',
    inviteMessage: z.uuid().safeParse(query.get('inviteMessage')).data ?? '',
    account: z.string().min(1).max(256).safeParse(query.get('account')).data ?? '',
    course: z.uuid().safeParse(query.get('course')).data ?? '',
    messageCourse: query.get('messageCourse') ?? '',
    messageGroup: query.get('messageGroup') ?? '',
    messagePeer: query.get('messagePeer') ?? '',
    messageView: z.enum(['new', 'whatsapp']).safeParse(query.get('messageView')).data ?? '',
    waPage: waPages.safeParse(query.get('waPage')).data ?? '',
    waStudent: z.uuid().safeParse(query.get('waStudent')).data ?? '',
    waCourse: z.uuid().safeParse(query.get('waCourse')).data ?? '',
    waDate: z.iso.date().safeParse(query.get('waDate')).data ?? '',
    waTask: waTasks.safeParse(query.get('waTask')).data ?? '',
    courseScope:
      z.union([z.uuid(), z.literal('none'), z.literal('all')]).safeParse(query.get('course'))
        .data ?? '',
    courseView:
      z
        .enum([
          'create',
          'edit',
          'students',
          'groups',
          'grades',
          'history',
          'whatsapp',
          'whatsapp-groups',
          'whatsapp-diff',
          'whatsapp-invites',
        ])
        .safeParse(query.get('courseView')).data ?? '',
    studentMode:
      z.enum(['all', 'groups', 'books']).safeParse(query.get('studentMode')).data ?? 'all',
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
const waKeys = ['waPage', 'waTask', 'waStudent', 'waCourse', 'waDate']
const waPages = z.enum([
  'new',
  'contact',
  'follow-up',
  'absences',
  'history',
  'tasks',
  'announcement',
  'community',
  'conversations',
])
const waTasks = z.union([z.iso.date(), z.enum(['general', 'invite', 'announcement'])])
const messageKeys = new Set([
  'page',
  'view',
  'login',
  'course',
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
export const whatsAppInbox = {
  ...messagesInbox,
  messageView: 'whatsapp',
  waPage: '',
  waStudent: '',
  waTask: '',
}

export function followUpParent(student: string) {
  return student ? { view: 'student', student } : whatsAppInbox
}

function sanitizeMessageNavigation(query: URLSearchParams) {
  if (
    query.get('view') === 'messages' &&
    query.get('messageView') === 'whatsapp' &&
    !messagePeerSchema.safeParse(query.get('messagePeer')).success &&
    !(
      z.uuid().safeParse(query.get('messageCourse')).success &&
      messageGroupSchema.safeParse(query.get('messageGroup')).success
    )
  ) {
    const keys = new Set(['page', 'view', 'login', 'messageView', ...waKeys])
    for (const key of [...query.keys()]) if (!keys.has(key)) query.delete(key)
    if (!waPages.safeParse(query.get('waPage')).success) query.delete('waPage')
    for (const key of ['waCourse', 'waStudent']) {
      const id = z.uuid().safeParse(query.get(key)).data
      if (id) query.set(key, id.toLowerCase())
      else query.delete(key)
    }
    if (!z.iso.date().safeParse(query.get('waDate')).success) query.delete('waDate')
    const page = query.get('waPage')
    if (page !== 'contact' && page !== 'follow-up') query.delete('waStudent')
    if (
      page !== 'contact' ||
      !query.has('waStudent') ||
      !waTasks.safeParse(query.get('waTask')).success
    )
      query.delete('waTask')
    return
  }
  for (const key of waKeys) query.delete(key)
  if (query.get('view') === 'messages') {
    for (const key of [...query.keys()]) if (!messageKeys.has(key)) query.delete(key)
    if (
      !z.union([z.uuid(), z.literal('none'), z.literal('all')]).safeParse(query.get('course'))
        .success
    )
      query.delete('course')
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
    !query.get('student') &&
    !query.get('rosterTeacher')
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
    (view !== 'settings' && view !== 'administration') ||
    query.get('settingsSection') !== 'teachers'
  )
    query.delete('rosterTeacher')
  if (
    view !== 'settings' &&
    view !== 'administration' &&
    !['courses', 'add-student', 'edit-student', 'student'].includes(view ?? '')
  )
    query.delete('settingsSection')
}

function workspaceParent(query: URLSearchParams) {
  const view = query.get('view') ?? 'notebook'
  const tab = query.get('tab')
  const courseView = query.get('courseView')
  const section = query.get('settingsSection')
  function parent(values: Record<string, string>) {
    const next = new URLSearchParams(query)
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    return sanitizedSearch(next.toString())
  }
  const dashboard = () => parent({ ...settingsReset, view: 'notebook', inviteMessage: '' })
  const settings = () => parent(settingsDestination('hub'))
  const notebook = (tab: string) =>
    parent({ view: 'notebook', tab, student: '', courseView: '', before: '' })
  const directory = (settingsSection: string) =>
    parent({
      view: 'settings',
      settingsSection,
      account: '',
      student: '',
      rosterTeacher: '',
      inviteMessage: '',
    })

  switch (view) {
    case 'notebook':
      if (tab === 'history') return settings()
      if (tab === 'summary' || tab === 'charts') return notebook('attendance')
      return tab === 'attendance' || tab === 'roster' ? dashboard() : undefined
    case 'settings':
    case 'administration':
      if (query.has('account') && courseView === 'grades' && query.has('course'))
        return parent({ view: 'courses', account: '' })
      if (query.has('account')) return directory('accounts')
      if (query.has('rosterTeacher')) return directory('teachers')
      if (query.has('student')) return directory('students')
      return isSettingsHub(query) ? dashboard() : settings()
    case 'courses':
      if (courseView && section !== 'hub')
        return parent({ courseView: '', course: '', student: '', q: '', group: '', before: '' })
      return section === 'hub' || section === 'courses' ? settings() : dashboard()
    case 'student':
      return courseView === 'students' || courseView === 'grades'
        ? parent({ view: 'courses', student: '' })
        : notebook(tab || 'roster')
    case 'add-student':
      if (courseView === 'students' && query.has('course')) return parent({ view: 'courses' })
      if (section === 'hub') return settings()
      if (section === 'students') return directory('students')
      return notebook(tab ?? '')
    case 'edit-student':
      return parent({ view: 'student' })
    case 'history':
    case 'telegram':
      return settings()
    case 'invitation-message':
      return directory('accounts')
    case 'messages':
      if (query.get('waPage') === 'follow-up')
        return parent(followUpParent(query.get('waStudent') ?? ''))
      if (query.has('waPage')) return parent(whatsAppInbox)
      return ['messagePeer', 'messageGroup', 'messageView'].some((key) => query.has(key))
        ? parent(messagesInbox)
        : dashboard()
    case 'changes':
    case 'profile':
      return notebook(tab ?? '')
    default:
      return undefined
  }
}

const settingsDestinations = {
  hub: { view: 'settings', settingsSection: 'hub' },
  groups: { view: 'courses', settingsSection: 'hub', courseView: 'groups' },
  whatsapp: { view: 'courses', settingsSection: 'hub', courseView: 'whatsapp' },
  'whatsapp-groups': { view: 'courses', settingsSection: 'hub', courseView: 'whatsapp-groups' },
  'whatsapp-diff': { view: 'courses', settingsSection: 'hub', courseView: 'whatsapp-diff' },
  'whatsapp-invites': { view: 'courses', settingsSection: 'hub', courseView: 'whatsapp-invites' },
  'manage-students': { view: 'courses', settingsSection: 'hub', courseView: 'students' },
  grades: { view: 'courses', settingsSection: 'hub', courseView: 'grades' },
  'edit-course': { view: 'courses', settingsSection: 'hub', courseView: 'edit' },
  'add-student': { view: 'add-student', settingsSection: 'hub' },
  'create-accounts': { view: 'settings', settingsSection: 'create-accounts' },
  'create-course': { view: 'courses', settingsSection: 'hub', courseView: 'create' },
  students: { view: 'settings', settingsSection: 'students' },
  teachers: { view: 'settings', settingsSection: 'teachers' },
  accounts: { view: 'settings' },
  courses: { view: 'courses', settingsSection: 'courses' },
  history: { view: 'history' },
  telegram: { view: 'telegram' },
}

function normalizeWorkspaceSearch(query: URLSearchParams) {
  query.delete('all')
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
  if (tables?.trimStart().startsWith('{')) {
    const encoded = encodeTableState(decodeTableState(tables, tablePolicy), tablePolicy)
    if (encoded) query.set('tables', encoded)
    else query.delete('tables')
  }
}

export function sanitizedSearch(search: string) {
  return sanitizeNavigationSearch(search, workspaceSearchPolicy)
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

export function viewLinkFrom(url: URL) {
  return navigationViewLink(url, shareableSearchPolicy)
}

export function currentViewLink(attendanceAccountId?: string) {
  const url = new URL(window.location.href)
  const search = sanitizedSearch(url.search)
  if (
    attendanceAccountId &&
    (search.get('view') ?? 'notebook') === 'notebook' &&
    search.get('tab') === 'attendance'
  ) {
    url.search = search.toString()
    const tables = readTableStates(url.search)
    const attendance = tables[attendanceTableId] ?? emptyTableState
    if (!attendance.sorting.length && !attendance.unsorted) {
      const saved = parseSortingPreference(readSortingPreference(attendanceAccountId))
      try {
        const state = { ...attendance, sorting: attendanceDefaultSorting(saved) }
        url.searchParams.set(
          'tables',
          updateTableState(url.search, attendanceTableId, state, tablePolicy),
        )
      } catch {
        // A view whose table state is already at the size limit can still be shared.
      }
    }
  }
  return viewLinkFrom(url)
}

export function queryHref(values: Record<string, string>) {
  return workspaceQueryHref(browserNavigationDriver().current(), values, workspaceSearchPolicy)
}

function workspaceChain(query: URLSearchParams) {
  const chain = [query]
  for (let parent = workspaceParent(query); parent; parent = workspaceParent(parent))
    chain.unshift(parent)
  const course = query.get('course')
  if (course && chain.length > 1 && !chain[0].has('course')) chain[0].set('course', course)
  return chain
}

function workspaceDepth() {
  const depth = window.history.state?.workspaceDepth
  return Number.isSafeInteger(depth) && depth >= 0 ? depth : undefined
}

function isCourseDetail(query: URLSearchParams) {
  return (
    query.get('view') === 'courses' &&
    query.has('courseView') &&
    query.get('settingsSection') !== 'hub'
  )
}

function writeWorkspaceEntry(query: URLSearchParams, depth: number, push: boolean, hash = '') {
  browserNavigationDriver().write(
    push ? 'push' : 'replace',
    window.location.pathname + (query.size ? '?' + query.toString() : '') + hash,
    {
      workspaceDepth: depth,
      workspaceChild: depth > 0,
      settingsHubDepth: isSettingsChild(query) ? 1 : undefined,
      courseListDepth: isCourseDetail(query) ? 1 : undefined,
    },
  )
}

export function initializeWorkspaceHistory() {
  const query = sanitizedSearch(window.location.search)
  if (query.get('page') !== 'app' || workspaceDepth() !== undefined) return
  const hash = window.location.hash
  workspaceChain(query).forEach((entry, depth, chain) =>
    writeWorkspaceEntry(entry, depth, depth > 0, depth === chain.length - 1 ? hash : ''),
  )
}

let sectionTraversal: string | undefined
let queuedSection: (() => void) | undefined

function workspaceSearch() {
  return sectionTraversal ?? window.location.search
}

export function navigateWorkspaceTab(values: Record<string, string>, reload = false) {
  if (sectionTraversal !== undefined) {
    queuedSection = () => navigateWorkspaceTab(values)
    return
  }
  const href = queryHref(values)
  if (href === window.location.pathname + window.location.search) return
  const destination = new URL(href, window.location.href).searchParams
  if (destination.get('page') !== 'app') {
    setQuery(values, true)
    return
  }
  initializeWorkspaceHistory()
  const driver = browserNavigationDriver()
  const depth = workspaceDepth() ?? 0
  const chain = workspaceChain(destination)
  const finish = (replaceSibling = false) => {
    if (replaceSibling) writeWorkspaceEntry(destination, 1, false)
    else if (chain.length === 1) writeWorkspaceEntry(destination, 0, false)
    else chain.slice(1).forEach((entry, index) => writeWorkspaceEntry(entry, index + 1, true))
    if (reload && !queuedSection) driver.reload()
    else {
      driver.publish()
      driver.scrollTop()
    }
  }
  if (depth <= 1 && (depth === 0 || chain.length === 2)) {
    finish(depth === 1)
    return
  }
  // Keep the current screen visible until the history cursor reaches Dashboard.
  sectionTraversal = window.location.search
  const stopTraversal = driver.onTraversal(() => {
    stopTraversal()
    sectionTraversal = undefined
    finish()
    const queued = queuedSection
    queuedSection = undefined
    queued?.()
  })
  driver.go(-depth)
}

function writeQuery(values: Record<string, string>, push: boolean, child = false) {
  if (sectionTraversal !== undefined) return
  const href = queryHref(values)
  const current = window.location.pathname + window.location.search + window.location.hash
  if (href === current) return
  if (push) initializeWorkspaceHistory()
  const previous = window.history.state
  const depth = workspaceDepth()
  const previousDepth = previous?.settingsHubDepth
  const source = sanitizedSearch(window.location.search)
  const destination = new URL(href, window.location.href).searchParams
  let settingsHubDepth: number | undefined
  if (child || previousDepth) {
    // Skip intermediate course tabs when returning to the filtered Settings page.
    if (isSettingsChild(destination)) {
      if (push && child && isSettingsHub(source)) settingsHubDepth = 1
      else if (isSettingsChild(source) && Number.isSafeInteger(previousDepth) && previousDepth > 0)
        settingsHubDepth = previousDepth + Number(push)
    }
  }
  let courseListDepth: number | undefined
  if (isCourseDetail(destination) && source.get('view') === 'courses') {
    if (push && child && !source.has('courseView')) courseListDepth = 1
    else if (isCourseDetail(source) && previous?.courseListDepth)
      courseListDepth = previous.courseListDepth + Number(push)
  }
  const state = push
    ? child || settingsHubDepth || depth !== undefined
      ? {
          workspaceChild: child,
          settingsHubDepth,
          courseListDepth,
          workspaceDepth: (depth ?? 0) + 1,
        }
      : null
    : previousDepth === settingsHubDepth && previous?.courseListDepth === courseListDepth
      ? previous
      : { ...previous, settingsHubDepth, courseListDepth }
  const driver = browserNavigationDriver()
  driver.write(push ? 'push' : 'replace', href, state)
  driver.publish()
  if (push) driver.scrollTop()
}

export function setQuery(values: Record<string, string>, push = false) {
  writeQuery(values, push)
}

export function openChildView(values: Record<string, string>) {
  writeQuery(values, true, true)
}

export function returnToParent(fallback: Record<string, string>) {
  if (sectionTraversal !== undefined) return
  if (window.history.state?.workspaceChild === true) window.history.back()
  else setQuery(fallback)
}

export function backToSettings(ar: boolean) {
  return {
    label: ar ? 'العودة إلى الإعدادات' : 'Back to settings',
    onClick: () => {
      const depth = window.history.state?.settingsHubDepth
      if (sectionTraversal !== undefined) return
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
      if (sectionTraversal !== undefined) return
      const depth = window.history.state?.courseListDepth
      if (Number.isSafeInteger(depth) && depth > 0) {
        window.history.go(-depth)
        return
      }
      const values = {
        view: 'courses',
        courseView: '',
        course: '',
        q: '',
        ...(clearStudentFilters ? { group: '', student: '' } : {}),
      }
      returnToParent(values)
    },
  }
}

export function navigatePage(page: 'home' | 'app') {
  const driver = browserNavigationDriver()
  driver.write('push', window.location.pathname + (page === 'app' ? '?page=app' : ''), null)
  driver.publish()
  driver.scrollTop()
}

const coursePreferenceSchema = z.union([z.literal(''), z.uuid()])
const coursePreferenceKey = (accountId: string) => `halaqa-course:${accountId}`

export function saveCoursePreference(accountId: string, course: string) {
  try {
    localStorage.setItem(coursePreferenceKey(accountId), JSON.stringify(course))
  } catch {
    // The URL remains usable when preference storage is unavailable.
  }
}

function resolveCoursePreference(
  accountId: string | undefined,
  loaded: boolean,
  courses: { id: string }[],
) {
  if (!accountId) return { selection: '' }
  if (!loaded) return
  let selection = ''
  try {
    const stored = localStorage.getItem(coursePreferenceKey(accountId))
    if (stored !== null) selection = coursePreferenceSchema.safeParse(JSON.parse(stored)).data ?? ''
  } catch {
    // Ignore an unavailable or malformed preference.
  }
  if (selection && !courses.some((course) => course.id === selection)) selection = ''
  const query = new URLSearchParams(window.location.search)
  const notebook = !query.has('view') || query.get('view') === 'notebook'
  const explicit = query.get('course')
  if (notebook && explicit === null && selection) return { selection, redirect: selection }
  if (
    explicit &&
    explicit !== 'all' &&
    explicit !== 'none' &&
    (!z.uuid().safeParse(explicit).success || !courses.some((course) => course.id === explicit))
  ) {
    return { selection, redirect: 'none' }
  }
  return { selection }
}

export function useCoursePreference(
  accountId: string | undefined,
  loaded: boolean,
  courses: { id: string }[],
) {
  // A warm notebook can render immediately unless its URL needs correction.
  const [selection, setSelection] = useState(() => {
    const initial = resolveCoursePreference(accountId, loaded, courses)
    return initial?.redirect ? undefined : initial?.selection
  })
  useEffect(() => {
    if (selection !== undefined) return
    const preference = resolveCoursePreference(accountId, loaded, courses)
    if (!preference) return
    if (preference.redirect) setQuery({ course: preference.redirect })
    // oxlint-disable-next-line react/set-state-in-effect
    setSelection(preference.selection)
  }, [accountId, loaded, courses, selection])
  function chooseDefault(course: string) {
    if (accountId) saveCoursePreference(accountId, course)
    setSelection(course)
    const scope = course || 'none'
    if (new URLSearchParams(window.location.search).get('course') !== scope)
      setQuery({ course: scope, student: '' }, true)
  }
  return { ready: selection !== undefined, defaultCourse: selection ?? '', chooseDefault }
}

export function notebookDestination(
  tab: Tab,
  defaultCourse: string | undefined,
  values: Record<string, string> = {},
) {
  return {
    ...values,
    view: 'notebook',
    settingsSection: '',
    tab,
    course: defaultCourse === undefined ? '' : defaultCourse || 'none',
  }
}

export function navigateNotebook(
  tab: Tab,
  defaultCourse: string | undefined,
  values?: Record<string, string>,
) {
  navigateWorkspaceTab(notebookDestination(tab, defaultCourse, values))
}

const accountGroupingSchema = z.enum(['role', 'status'])
const sortingSchema = z.array(z.object({ id: z.string().max(100), desc: z.boolean() })).max(30)
type TableState = Omit<NavigationTableState, 'groupBy'> & {
  groupBy?: z.infer<typeof accountGroupingSchema>
}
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
const tablePolicy: TablePolicy = {
  allowSort: (table, column) => table !== attendanceTableId || attendanceSortColumns.has(column),
  allowGroup: (_table, group) => accountGroupingSchema.safeParse(group).success,
}
const workspaceSearchPolicy: SearchPolicy = {
  keys: [...appViewQueryKeys, 'inviteMessage', 'login'],
  normalize: normalizeWorkspaceSearch,
  reset: [
    { on: ['view', 'tab', 'course', 'courseView', 'student', 'q', 'group'], clear: ['before'] },
  ],
}
const shareableSearchPolicy: SearchPolicy = { ...workspaceSearchPolicy, tables: tablePolicy }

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

function readTableStates(search: string) {
  // The grouping policy narrows Sanad's generic group names to Wartaq's choices.
  return readNavigationTables(search, tablePolicy) as Record<string, TableState>
}
export function useTableQuery(id: string) {
  const search = useSyncExternalStore(subscribe, workspaceSearch)
  return readTableStates(search)[id] ?? emptyTableState
}
export function setTableQuery(id: string, state: TableState) {
  let encoded: string
  try {
    encoded = updateTableState(window.location.search, id, state, tablePolicy)
  } catch {
    // Keep the previous filters when the new state exceeds the URL codec's bounds.
    return
  }
  setQuery({ tables: encoded })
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
