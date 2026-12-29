import {
  newEditVersion as createEditVersion,
  type EditVersion,
} from '@nasooholabi/sanad-core/query'

export function newEditVersion(after?: EditVersion): EditVersion {
  const edit = createEditVersion()
  // The server breaks timestamp ties by UUID. Keep submissions from one editor ordered.
  if (after && edit.time <= after.time)
    return { ...edit, time: new Date(Date.parse(after.time) + 1).toISOString() }
  return edit
}
