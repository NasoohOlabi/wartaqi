import type { AttachmentFile } from './chatMedia'
import { maximumMessageLength, pollDraftSchema } from './contracts'

export type Draft = {
  text: string
  receipt?: string
  details?:
    AttachmentFile | { kind: 'poll'; options: { id: string; label: string }[]; multiple: boolean }
}

export function draftValidation(draft: Draft) {
  const body = draft.text.trim()
  if ([...body].length > maximumMessageLength) return 'length'
  if (body.includes('\0')) return 'characters'
  if (draft.details?.kind === 'poll') {
    const options = draft.details.options.map(({ label }) => label.trim())
    if (
      !body ||
      !pollDraftSchema.safeParse({ options, multiple: draft.details.multiple }).success ||
      options.some((option) => option.includes('\0')) ||
      new Set(options).size !== options.length
    )
      return 'poll'
  }
  return null
}
