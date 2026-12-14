import { z } from 'zod'

export const studentSearchHistoryKey = 'wartaq-student-search-history-v1'
const scopeLimit = 32
const historyLimit = 256
const maxChoices = 4
const maxAge = 90 * 24 * 60 * 60 * 1000
const historySchema = z
  .array(
    z.object({
      scope: z.string().min(1).max(600),
      studentId: z.string().min(1).max(256),
      count: z.number().int().min(1).max(maxChoices),
      updatedAt: z.number().int().nonnegative(),
    }),
  )
  .max(historyLimit)

type HistoryStorage = Pick<Storage, 'getItem' | 'setItem'>

function readHistory(storage: HistoryStorage, now: number) {
  try {
    const raw = storage.getItem(studentSearchHistoryKey)
    if (!raw || raw.length > 256000) return []
    const history = historySchema.safeParse(JSON.parse(raw))
    return history.success
      ? history.data.filter(({ updatedAt }) => updatedAt <= now && now - updatedAt < maxAge)
      : []
  } catch {
    return []
  }
}

export function readStudentSearchChoices(
  storage: HistoryStorage,
  scope: string,
  now = Date.now(),
): ReadonlyMap<string, number> {
  return new Map(
    readHistory(storage, now)
      .filter((entry) => entry.scope === scope)
      .map(({ studentId, count }) => [studentId, count]),
  )
}

export function recordStudentSearchChoice(
  storage: HistoryStorage,
  scope: string,
  studentId: string,
  now: number,
) {
  try {
    const history = readHistory(storage, now)
    const index = history.findIndex(
      (entry) => entry.scope === scope && entry.studentId === studentId,
    )
    const previous = index < 0 ? undefined : history.splice(index, 1)[0]
    const scoped = history.filter((entry) => entry.scope === scope)
    const dropped = new Set(scoped.slice(0, Math.max(0, scoped.length + 1 - scopeLimit)))
    const next = history.filter((entry) => !dropped.has(entry)).slice(1 - historyLimit)
    next.push({
      scope,
      studentId,
      count: Math.min(maxChoices, (previous?.count ?? 0) + 1),
      updatedAt: now,
    })
    storage.setItem(studentSearchHistoryKey, JSON.stringify(next))
  } catch {
    // Search remains available when this browser cannot store preferences.
  }
}
