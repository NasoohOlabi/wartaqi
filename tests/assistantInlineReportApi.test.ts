import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest-runner'

let openAssistantChat: typeof import('../src/siteAssistantApi').openAssistantChat
let requestAssistant: typeof import('../src/siteAssistantApi').requestAssistant

beforeAll(async () => {
  const browser = Object.assign(new EventTarget(), { location: new URL('http://localhost/') })
  vi.stubGlobal('window', browser)
  try {
    const api = await import('../src/siteAssistantApi')
    openAssistantChat = api.openAssistantChat
    requestAssistant = api.requestAssistant
  } finally {
    vi.unstubAllGlobals()
  }
})

const id = '784cdb09-5aa9-466f-92a4-8229938764fd'
const at = '2026-12-14T05:30:00Z'
const answer = {
  kind: 'answer',
  text: 'Attendance for today',
  html: '<h2>Attendance</h2>',
  feedbackId: '6535c8b3-ec5d-4c8f-b67e-c72a3d8d1c8b',
  rating: 'up',
} as const
const chat = {
  id,
  title: 'Attendance',
  preview: answer.text,
  updatedAt: at,
  pinned: false,
  archived: false,
  revision: 1,
}

function respond(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(body)),
  )
}

function ask() {
  return requestAssistant(
    'test-user',
    id,
    0,
    'en',
    { action: 'ask', question: 'Show attendance' },
    new AbortController().signal,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('inline report response envelopes', () => {
  it('preserves HTML and feedback for fresh and saved answers', async () => {
    respond({ ...answer, chat })
    await expect(ask()).resolves.toEqual({ ...answer, chat })

    respond({ chat, messages: [{ ...answer, at }] })
    await expect(openAssistantChat('test-user', id, new AbortController().signal)).resolves.toEqual(
      {
        chat,
        messages: [{ ...answer, at }],
      },
    )
  })

  it('keeps the plain answer available when the report field is malformed', async () => {
    respond({ ...answer, html: { unsupported: true } })
    await expect(ask()).resolves.toEqual({ ...answer, html: '' })

    respond({ chat, messages: [{ ...answer, at, html: null }] })
    await expect(openAssistantChat('test-user', id, new AbortController().signal)).resolves.toEqual(
      {
        chat,
        messages: [{ ...answer, at, html: '' }],
      },
    )
  })

  it('keeps ordinary answer text separate and ignores HTML on other history kinds', async () => {
    const text = '<h2>Printed literally</h2>'
    respond({ kind: 'answer', text })
    await expect(ask()).resolves.toEqual({ kind: 'answer', text })

    respond({ chat, messages: [{ kind: 'question', text, at, html: answer.html }] })
    await expect(openAssistantChat('test-user', id, new AbortController().signal)).resolves.toEqual(
      {
        chat,
        messages: [{ kind: 'question', text, at }],
      },
    )
  })

  it('rejects malformed required fields', async () => {
    respond({ ...answer, text: 42 })
    await expect(ask()).rejects.toThrow()
    respond({ chat, messages: [{ ...answer, at, feedbackId: 'invalid' }] })
    await expect(openAssistantChat('test-user', id, new AbortController().signal)).rejects.toThrow()
  })

  it('allows 115 seconds for questions and retains the standard timeout for decisions and history', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    respond(answer)
    await ask()
    expect(timeout).toHaveBeenLastCalledWith(115_000)

    await requestAssistant(
      'test-user',
      id,
      1,
      'en',
      { action: 'cancel', approvalId: 'test-approval' },
      new AbortController().signal,
    )
    expect(timeout).toHaveBeenLastCalledWith(55_000)

    respond({ chat, messages: [] })
    await openAssistantChat('test-user', id, new AbortController().signal)
    expect(timeout).toHaveBeenLastCalledWith(55_000)
  })
})
