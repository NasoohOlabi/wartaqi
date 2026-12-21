import { expect, test, vi } from 'vitest-runner'
import {
  backToSettings,
  openChildView,
  queryHref,
  sanitizedSearch,
  setQuery,
  settingsDestination,
  viewLinkFrom,
} from '../src/queryState'

test('view URLs discard unknown parameters including bearer credentials', () => {
  expect(sanitizedSearch('?tab=attendance&token=secret&access=private').toString()).toBe(
    'tab=attendance',
  )
})

test('view URLs discard the retired student status filter', () => {
  expect(sanitizedSearch('?page=app&tab=roster&all=1').toString()).toBe('page=app&tab=roster')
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
