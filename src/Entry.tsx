import { lazy, Suspense } from 'react'
import { z } from 'zod'
import { invitationCodeSchema } from '../shared/invitations'
import { App } from './App'
import { sanitizedSearch } from './queryState'

const DraftGallery = lazy(() =>
  import('./design-drafts/Gallery').then(({ DraftGallery }) => ({ default: DraftGallery })),
)

const entryQuery = new URLSearchParams(window.location.search)
const design = z.enum(['a', 'b']).safeParse(entryQuery.get('design')).data
const search = sanitizedSearch(window.location.search)
if (design) search.set('design', design)
const fragment = new URLSearchParams(window.location.hash.slice(1))
const courseIds = fragment.getAll('course')
const invitation = fragment.has('invite')
  ? {
      code: invitationCodeSchema.safeParse(fragment.get('invite')).data ?? null,
      courseId:
        courseIds.length === 1 ? z.uuid().safeParse(courseIds[0]).data?.toLowerCase() : undefined,
    }
  : undefined
const hash = invitation || fragment.has('access') ? '' : window.location.hash
const historyState = window.history.state
const settingsHubDepth = historyState?.settingsHubDepth
window.history.replaceState(
  !invitation &&
    !fragment.has('access') &&
    Number.isSafeInteger(settingsHubDepth) &&
    settingsHubDepth > 0
    ? { settingsHubDepth, workspaceChild: historyState.workspaceChild === true }
    : null,
  '',
  window.location.pathname + (search.size ? `?${search}` : '') + hash,
)
try {
  sessionStorage.removeItem('halaqa-access-v1')
} catch {
  /* Storage is optional. */
}
window.addEventListener('hashchange', () => {
  const fragment = new URLSearchParams(window.location.hash.slice(1))
  if (fragment.has('invite')) window.location.reload()
  else if (fragment.has('access'))
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
})

export function ApplicationEntry() {
  if (invitation || !design) return <App invitation={invitation} />
  return (
    <Suspense
      fallback={
        <p role="status" lang="ar" dir="rtl">
          جارٍ تحميل مسودات وارتق…
        </p>
      }
    >
      <DraftGallery initialDesign={design} />
    </Suspense>
  )
}
