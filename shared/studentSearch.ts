import Fuse from 'fuse.js'

type IndexedEntry<T> = { item: T; text: string }
type IndexedRow<T> = { item: T; source: string }
type IndexedList<T> = {
  rows: IndexedRow<T>[]
  known: Set<T>
  strict: Fuse<IndexedEntry<T>>
  fuzzy: Fuse<IndexedEntry<T>>
}

const normalizedText = new Map<string, string>()
const matchedText = new Map<string, Map<string, boolean>>()

function remember<K, V>(cache: Map<K, V>, key: K, value: V, limit: number) {
  if (!cache.has(key) && cache.size >= limit) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, value)
}

export function normalizeSearchText(value: string) {
  const found = normalizedText.get(value)
  if (found !== undefined) return found
  const next = value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[أإآٱ]/g, 'ا')
    .toLocaleLowerCase()
    .trim()
    .replace(/\s+/g, ' ')
  remember(normalizedText, value, next, 4000)
  return next
}

function exactTerm(term: string) {
  return term.length < 3
}

function searchOptions(term: string) {
  return { ignoreLocation: true, threshold: exactTerm(term) ? 0 : 0.34 }
}

export function matchesText(value: string, query: string): boolean {
  const term = normalizeSearchText(query)
  if (!term) return true
  const text = normalizeSearchText(value)
  const byText = matchedText.get(term) ?? new Map<string, boolean>()
  const hit = byText.get(text)
  if (hit !== undefined) return hit
  const matched = Fuse.match(term, text, searchOptions(term)).isMatch
  remember(byText, text, matched, 4000)
  if (!matchedText.has(term)) remember(matchedText, term, byText, 48)
  return matched
}

function indexList<T>(items: readonly T[], field: (item: T) => string): IndexedList<T> {
  const rows = items.map((item) => {
    const source = field(item)
    return { item, source, text: normalizeSearchText(source) }
  })
  const entries = rows.map((row) => ({ item: row.item, text: row.text }))
  const keys = ['text']
  const index = Fuse.createIndex<IndexedEntry<T>>(keys, entries)
  const shared = { ignoreLocation: true, includeScore: true, keys }
  return {
    rows,
    known: new Set(items),
    strict: new Fuse(entries, { ...shared, threshold: searchOptions('aa').threshold }, index),
    fuzzy: new Fuse(entries, { ...shared, threshold: searchOptions('aaa').threshold }, index),
  }
}

function sameSources<T>(
  items: readonly T[],
  rows: readonly IndexedRow<T>[],
  field: (item: T) => string,
) {
  if (items.length !== rows.length) return false
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    const row = rows[index]
    if (item === undefined || row === undefined || item !== row.item || field(item) !== row.source)
      return false
  }
  return true
}

function fuseFor<T>(indexed: IndexedList<T>, term: string) {
  return exactTerm(term) ? indexed.strict : indexed.fuzzy
}

export function createStudentSearch<T extends { name: string }>(students: T[]) {
  let indexed: IndexedList<T> | undefined
  let term = ''
  let ranked: T[] | undefined
  return (query: string) => {
    const next = normalizeSearchText(query)
    if (!next) return students
    if (!indexed || !sameSources(students, indexed.rows, (student) => student.name)) {
      indexed = indexList(students, (student) => student.name)
      term = ''
      ranked = undefined
    }
    if (ranked && term === next) return ranked.slice()
    term = next
    ranked = fuseFor(indexed, next)
      .search(next)
      .map(({ item }) => item.item)
    return ranked.slice()
  }
}

export function rankStudents<T extends { name: string }>(students: T[], query: string): T[] {
  const term = normalizeSearchText(query)
  if (!term) return students
  const entries = students.map((student) => ({ student, name: normalizeSearchText(student.name) }))
  return new Fuse(entries, { ...searchOptions(term), keys: ['name'] })
    .search(term)
    .map(({ item }) => item.student)
}

export function createTextRanker<T>(items: readonly T[], field: (item: T) => string) {
  let indexed: IndexedList<T> | undefined
  let last: { term: string; scores: ReadonlyMap<T, number> } | undefined
  return (term: string): ReadonlyMap<T, number> => {
    indexed ??= indexList(items, field)
    if (last?.term !== term) {
      last = {
        term,
        scores: new Map(
          fuseFor(indexed, term)
            .search(term)
            .map(({ item, score }) => [item.item, score ?? 1]),
        ),
      }
    }
    return last.scores
  }
}

export function createTextFilter<T>(items: T[], field: (item: T) => string) {
  let indexed: IndexedList<T> | undefined
  let term = ''
  let matched: Set<T> | undefined
  return (query: string, rows: readonly T[] = items) => {
    const next = normalizeSearchText(query)
    if (!next) return [...rows]
    if (!indexed || !sameSources(items, indexed.rows, field)) {
      indexed = indexList(items, field)
      term = ''
      matched = undefined
    }
    if (!matched || term !== next) {
      term = next
      matched = new Set(
        fuseFor(indexed, next)
          .search(next)
          .map(({ item }) => item.item),
      )
    }
    const hits = matched
    const known = indexed.known
    return rows.filter((item) =>
      known.has(item) ? hits.has(item) : matchesText(field(item), query),
    )
  }
}
