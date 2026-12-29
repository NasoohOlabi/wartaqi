import { cleanPoll } from '@nasooholabi/sanad-core/messaging'
import type { AttachmentFile } from './chatMedia'
import { maximumMessageLength, type AttachmentKind, type ChatMessage } from './contracts'

export type Draft = {
  text: string
  receipt?: string
  details?:
    AttachmentFile | { kind: 'poll'; options: { id: string; label: string }[]; multiple: boolean }
}

export function draftValidation(draft: Draft) {
  const body = draft.text.trim()
  if ([...body].length > maximumMessageLength) return 'length'
  if (body.includes('\0') || /[\ud800-\udfff]/u.test(body)) return 'characters'
  if (draft.details?.kind === 'poll') {
    if (!body) return 'poll'
    try {
      cleanPoll({
        options: draft.details.options.map(({ label }) => label),
        multiple: draft.details.multiple,
      })
    } catch {
      return 'poll'
    }
  }
  return null
}

export function confirmsDraft(message: ChatMessage, draft: Draft) {
  if (!message.mine || message.id !== draft.receipt || message.body !== draft.text.trim())
    return false
  const { details } = draft
  if (details?.kind === 'attachment') {
    return confirmsAttachment(message.attachment, details.media, details.file)
  }
  if (details?.kind === 'poll') {
    const { poll } = message
    return (
      !!poll &&
      poll.question === message.body &&
      poll.multiple === details.multiple &&
      poll.options.length === details.options.length &&
      details.options.every(({ label }, index) => label.trim() === poll.options[index].label)
    )
  }
  return !message.attachment && !message.poll
}

export function confirmsAttachment(
  attachment: ChatMessage['attachment'],
  kind: AttachmentKind,
  file: File,
) {
  const filename = file.name.trim()
  return (
    attachment?.kind === kind &&
    attachment.bytes === file.size &&
    // Multipart encodes quotes as %22 and servers may retain that spelling.
    (attachment.filename === filename || attachment.filename === filename.replaceAll('"', '%22'))
  )
}
