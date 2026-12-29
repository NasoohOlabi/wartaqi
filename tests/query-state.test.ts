import { expect, test, vi } from 'vitest-runner'
import {
  backToSettings,
  currentViewLink,
  openChildView,
  queryHref,
  sanitizedSearch,
  setQuery,
  setTableQuery,
  settingsDestination,
  viewLinkFrom,
} from '../src/queryState'

test('view URLs keep roster navigation and discard obsolete filters and credentials', () => {
  const search = sanitizedSearch('?page=app&tab=roster&all=1&token=secret&access=private')
  expect(search.toString()).toBe('page=app&tab=roster')
})

test('Messages preserves the inbox filter and removes it from room links', () => {
  const inbox = '?page=app&view=messages&q=group'
  const target = '40000000-0000-4000-8000-000000000001'
  expect(sanitizedSearch(inbox).get('q')).toBe('group')
  expect(sanitizedSearch(inbox + '&messageView=new').get('q')).toBe('group')
  for (const room of [
    `messagePeer=${target}`,
    `messageCourse=${target}&messageGroup=announcements`,
  ])
    expect(sanitizedSearch(`${inbox}&${room}`).has('q')).toBe(false)
})

test('legacy Notes bookmarks open attendance with the same date and course', () => {
  const course = '40000000-0000-4000-8000-000000000001'
  const search = sanitizedSearch(`?page=app&tab=notes&date=2026-11-18&course=${course}&tag=review`)
  expect(search.toString()).toBe(`page=app&tab=attendance&date=2026-11-18&course=${course}`)
})

test('shared view links keep the open screen and drop secrets', () => {
  const course = '40000000-0000-4000-8000-000000000001'
  const link = viewLinkFrom(
    new URL(
      `https://wartaq.example/notebook/?page=app&view=notebook&tab=attendance&course=${course}&token=secret#how-it-works`,
    ),
  )
  expect(link).toBe(
    `https://wartaq.example/notebook/?page=app&view=notebook&tab=attendance&course=${course}#how-it-works`,
  )
  expect(viewLinkFrom(new URL('https://wartaq.example/?page=home#access=secret'))).toBe(
    'https://wartaq.example/?page=home',
  )
  expect(
    viewLinkFrom(
      new URL('https://wartaq.example/?page=app&invite=private#invite=private&course=test'),
    ),
  ).toBe('https://wartaq.example/?page=app')
})

test('repeated navigation keys are dropped and a projection change clears the history cursor', () => {
  const location = new URL('https://wartaq.example/?page=app&view=history&before=19&q=archive')
  vi.stubGlobal('window', { location })
  try {
    expect(sanitizedSearch('?page=app&view=history&view=student&before=19').toString()).toBe(
      'page=app&before=19',
    )
    expect(queryHref({ q: 'archive' })).toContain('before=19')
    expect(queryHref({ q: 'recent' })).toBe('/?page=app&view=history&q=recent')
    expect(queryHref({ student: 'student', before: '9' })).toBe(
      '/?page=app&view=history&q=archive&student=student&before=9',
    )
  } finally {
    vi.unstubAllGlobals()
  }
})

function decodedTableState(href: string) {
  const encoded = new URL(href).searchParams.get('tables')
  expect(encoded).toMatch(/^[\w-]+$/)
  return JSON.parse(Buffer.from(encoded!, 'base64url').toString('utf8'))
}

test('legacy table search keeps Arabic text and grouping and copies the real attendance sort', () => {
  const attendance = {
    sorting: [{ id: 'old-sort', desc: true }],
    filters: [{ id: 'student', value: 'طلاب' }],
  }
  const accounts = { sorting: [], filters: [], groupBy: 'role' }
  const raw = JSON.stringify({ attendance, 'admin-accounts': accounts })
  const location = new URL('https://wartaq.example/notebook/?page=app&tab=attendance#main-content')
  location.searchParams.set('tables', raw)
  const savedSort = [{ id: 'level', desc: true }]
  const getItem = vi.fn(() => JSON.stringify(savedSort))
  vi.stubGlobal('window', { location })
  vi.stubGlobal('localStorage', { getItem })
  try {
    const migrated = sanitizedSearch(location.search).get('tables')
    expect(migrated).toMatch(/^[\w-]+$/)
    const link = currentViewLink('account')
    expect(getItem).toHaveBeenCalledExactlyOnceWith('halaqa-attendance-sort:account')
    expect(new URL(link).hash).toBe('#main-content')
    expect(decodedTableState(link)).toEqual({
      attendance: { ...attendance, sorting: savedSort },
      'admin-accounts': accounts,
    })

    location.searchParams.set(
      'tables',
      JSON.stringify({ attendance: { ...attendance, unsorted: true } }),
    )
    expect(decodedTableState(currentViewLink('account'))).toEqual({
      attendance: { ...attendance, sorting: [], unsorted: true },
    })
    expect(getItem).toHaveBeenCalledTimes(1)
  } finally {
    vi.unstubAllGlobals()
  }
})

test('table writes replace the active entry without losing the other tables or projection filters', () => {
  const location = new URL('https://wartaq.example/?page=app&tab=attendance&q=class&before=7')
  const group = { sorting: [], filters: [], groupBy: 'role' }
  location.searchParams.set('tables', JSON.stringify({ 'admin-accounts': group }))
  const state = { workspaceChild: true, workspaceDepth: 1 }
  const replaceState = vi.fn((_state: unknown, _unused: string, href: string) => {
    location.href = new URL(href, location).href
  })
  const dispatchEvent = vi.fn()
  vi.stubGlobal('PopStateEvent', Event)
  vi.stubGlobal('window', { location, history: { state, replaceState }, dispatchEvent })
  try {
    const attendance = { sorting: [], filters: [{ id: 'student', value: 'طالب' }] }
    setTableQuery('attendance', attendance)
    expect(replaceState).toHaveBeenCalledTimes(1)
    expect(replaceState.mock.calls[0]?.[0]).toBe(state)
    expect(dispatchEvent).toHaveBeenCalledTimes(1)
    expect(location.searchParams.get('q')).toBe('class')
    expect(location.searchParams.get('before')).toBe('7')
    expect(decodedTableState(location.href)).toEqual({ 'admin-accounts': group, attendance })

    setTableQuery('attendance', { sorting: [], filters: [] })
    expect(decodedTableState(location.href)).toEqual({ 'admin-accounts': group })
  } finally {
    vi.unstubAllGlobals()
  }
})

test('account destinations survive URL sanitization', () => {
  expect(
    sanitizedSearch('?page=app&view=settings&account=auth%2Fsubject&token=secret').toString(),
  ).toBe('page=app&view=settings&account=auth%2Fsubject')
  expect(
    sanitizedSearch(
      '?page=app&view=diagnostics&settingsSection=students&account=auth%2Fsubject',
    ).toString(),
  ).toBe('page=app&view=settings')
})

test('Settings keeps search on the hub and clears unrelated view state when opening destinations', () => {
  const course = '40000000-0000-4000-8000-000000000001'
  vi.stubGlobal('window', {
    location: new URL(
      `https://wartaq.example/?page=app&view=notebook&course=${course}&tab=attendance&q=stale&student=old&tables=state&before=4`,
    ),
  })
  try {
    const hub = queryHref(settingsDestination('hub'))
    expect(hub).toBe(`/?page=app&view=settings&course=${course}&settingsSection=hub`)
    window.location.search = `${hub.split('?')[1]}&settingsSearch=%D8%B7%D9%84%D8%A7%D8%A8`
    expect(sanitizedSearch(window.location.search).get('settingsSearch')).toBe('طلاب')
    expect(queryHref(settingsDestination('manage-students', course))).toBe(
      `/?page=app&view=courses&course=${course}&settingsSection=hub&courseView=students`,
    )
    expect(queryHref(settingsDestination('history'))).toBe(
      `/?page=app&view=history&course=${course}`,
    )
    expect(queryHref(settingsDestination('create-accounts'))).toBe(
      `/?page=app&view=settings&course=${course}&settingsSection=create-accounts`,
    )
    expect(
      sanitizedSearch(
        '?view=settings&settingsSection=hub&account=example&settingsSearch=stale',
      ).has('settingsSearch'),
    ).toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})

test('Settings Back uses its hub history entry and falls back on a direct link', () => {
  const course = '40000000-0000-4000-8000-000000000001'
  const location = new URL(
    `https://wartaq.example/?page=app&view=settings&settingsSection=hub&course=${course}&settingsSearch=groups`,
  )
  let state: unknown = null
  const write = (value: unknown, _unused: string, href: string) => {
    state = value
    location.href = new URL(href, location).href
  }
  const go = vi.fn()
  vi.stubGlobal('PopStateEvent', Event)
  vi.stubGlobal('window', {
    location,
    history: {
      get state() {
        return state
      },
      pushState: write,
      replaceState: write,
      go,
    },
    dispatchEvent: vi.fn(),
    scrollTo: vi.fn(),
  })
  try {
    openChildView(settingsDestination('groups', course))
    expect(location.searchParams.has('settingsSearch')).toBe(false)
    setQuery({ courseView: 'grades' }, true)
    backToSettings(false).onClick()
    expect(go).toHaveBeenCalledExactlyOnceWith(-2)
    state = null
    backToSettings(true).onClick()
    expect(location.searchParams.get('settingsSection')).toBe('hub')
    expect(location.searchParams.get('course')).toBe(course)
    expect(location.searchParams.has('courseView')).toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})
