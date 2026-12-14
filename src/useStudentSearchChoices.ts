import { useMemo } from 'react'
import { isStudentNameSearch } from './studentSearch'
import { readStudentSearchChoices, recordStudentSearchChoice } from './studentSearchHistory'

export function useStudentSearchChoices(scope: string, query: string) {
  // Hold a snapshot while the same search is open so selecting a row keeps it in place.
  const choices = useMemo(() => {
    if (isStudentNameSearch(query)) {
      try {
        return readStudentSearchChoices(window.localStorage, scope)
      } catch {
        // Access to localStorage itself can also be denied.
      }
    }
    return new Map<string, number>()
  }, [scope, query])

  function recordChoice(studentId: string) {
    if (!isStudentNameSearch(query)) return
    try {
      recordStudentSearchChoice(window.localStorage, scope, studentId, Date.now())
    } catch {
      // Access to localStorage itself can also be denied.
    }
  }

  return { choices, recordChoice }
}
