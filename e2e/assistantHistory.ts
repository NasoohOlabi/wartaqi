import { expect, type Route } from '@playwright/test'
import type { AssistantChat, AssistantChatMessage } from '../src/siteAssistantApi'

export function chatFixture(ar: boolean) {
  const recent = ar ? 'حضور دورة التجويد' : 'Recitation attendance'
  const older = ar ? 'دورات الفصل السابق' : 'Last term courses'
  const response = ar ? 'هذه قائمة الدورات السابقة.' : 'These are the previous courses.'
  const records = new Map<string, { chat: AssistantChat; messages: AssistantChatMessage[] }>()
  const changes: string[] = []
  for (const [i, title] of [recent, older].entries()) {
    const updatedAt = new Date(Date.now() - i * 86400000 * 3).toISOString()
    const id = crypto.randomUUID()
    const preview =
      i === 1
        ? response
        : ar
          ? 'راجع الحضور قبل إرسال التقرير.'
          : 'Check attendance before sending the report.'
    const chat = { id, title, preview, updatedAt, pinned: i === 1, archived: false, revision: 1 }
    const messages: AssistantChatMessage[] = [
      { kind: 'question', text: title, at: updatedAt },
      { kind: 'answer', text: preview, at: updatedAt },
    ]
    if (i === 0) {
      messages.push(
        { kind: 'proposal', text: ar ? 'تغيير سابق' : 'Previous proposal', at: updatedAt },
        { kind: 'report', text: '', at: updatedAt },
      )
    }
    records.set(id, { chat, messages })
  }
  const history = async (route: Route) => {
    const input = route.request().postDataJSON()
    if (input.action === 'list') {
      const chats = Array.from(records.values(), ({ chat }) => chat)
      chats.sort(
        (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt),
      )
      return route.fulfill({ json: { chats } })
    }
    const record = records.get(input.conversationId)
    if (!record) return route.fulfill({ status: 404 })
    if (input.action === 'open') return route.fulfill({ json: record })
    expect(input.revision).toBe(record.chat.revision)
    changes.push(input.action)
    if (input.action === 'delete') {
      records.delete(input.conversationId)
      return route.fulfill({ json: { deleted: true } })
    }
    const chat = record.chat
    if (input.action === 'rename') chat.title = input.title
    else if (input.action === 'pin') chat.pinned = input.pinned
    else if (input.action === 'archive') chat.archived = input.archived
    else throw new Error('Unexpected chat action')
    chat.revision += 1
    return route.fulfill({ json: { chat } })
  }
  return { history, records, recent, older, response, changes }
}
