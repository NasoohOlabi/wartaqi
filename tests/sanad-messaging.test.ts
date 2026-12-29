import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest-runner'

const userId = 'synthetic-user'
const courseId = '51000000-0000-4000-8000-000000000001'
const groupId = '51000000-0000-4000-8000-000000000002'
const peerId = '51000000-0000-4000-8000-000000000003'
const id = '51000000-0000-4000-8000-000000000004'
const earlierId = '51000000-0000-4000-8000-000000000005'
const room = { courseId, groupId }
const ownMessage = {
  id,
  sequence: 10,
  body: 'Check the schedule',
  mine: true,
  senderName: 'Synthetic Student',
  createdAt: '2026-01-02T03:04:05Z',
}
const json = (body: unknown) => Response.json(body)

function session() {
  return { userId, signal: new AbortController().signal }
}

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), { location: new URL('https://app.test/') }),
  )
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
})

afterEach(() => vi.unstubAllGlobals())

describe('Wartaqi messaging', () => {
  it('uses the direct endpoints and retries the same normalized draft with the same receipt ID', async () => {
    const fetch = vi
      .fn<(path: string, request: RequestInit) => Promise<Response>>()
      .mockRejectedValueOnce(new TypeError('connection dropped after the send'))
      .mockResolvedValueOnce(json({ message: ownMessage }))
    vi.stubGlobal('fetch', fetch)
    const { sendDirectMessage } = await import('../src/messaging/api')
    const draft = { id, body: ' Check the schedule ' }
    const active = session()
    await expect(sendDirectMessage(active, peerId, draft)).rejects.toThrow('connection dropped')
    await expect(sendDirectMessage(active, peerId, draft)).resolves.toEqual(ownMessage)
    for (const [path, request] of fetch.mock.calls) {
      expect(path).toBe('/api/messages/direct/send')
      expect(request).toMatchObject({
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
      })
      expect(new Headers(request.headers).get('X-User-Id')).toBe(userId)
      expect(JSON.parse(String(request.body))).toEqual({ peerId, id, body: ownMessage.body })
    }
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('rejects a reply for the wrong peer and retains Wartaqi room and picker fields', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          json({ room: { peerId: groupId, peerName: 'Other', canPost: true } }),
        )
        .mockResolvedValueOnce(
          json({ rooms: [{ peerId, peerName: 'Staff', canPost: true, peerRole: 'teacher' }] }),
        )
        .mockResolvedValueOnce(
          json({
            rooms: [
              {
                ...room,
                courseName: 'Synthetic course',
                groupName: 'Group',
                courseOpen: true,
                canPost: true,
                activeStudentCount: 0,
              },
            ],
          }),
        ),
    )
    const { readConversation, readDirectContacts, readRooms } = await import('../src/messaging/api')
    const active = session()
    await expect(readConversation(active, { peerId })).rejects.toThrow()
    await expect(readDirectContacts(active)).resolves.toMatchObject([
      { peerId, peerRole: 'teacher' },
    ])
    await expect(readRooms(active)).resolves.toMatchObject([{ ...room, activeStudentCount: 0 }])
  })

  it('looks up only a validated roster ID and supports students without a direct-message target', async () => {
    const fetch = vi.fn().mockResolvedValue(json({ room: null }))
    vi.stubGlobal('fetch', fetch)
    const { readDirectTarget } = await import('../src/messaging/api')
    const active = session()
    await expect(readDirectTarget(active, 'not-a-roster-id')).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
    await expect(readDirectTarget(active, earlierId)).resolves.toBeNull()
    expect(fetch.mock.calls[0][0]).toBe(`/api/messages/direct/target?studentId=${earlierId}`)
  })

  it('reads ordered room history and poll updates and rejects a direct cursor regression', async () => {
    const earlier = { ...ownMessage, sequence: 9, id: earlierId, mine: false }
    const poll = {
      question: ownMessage.body,
      options: [
        { label: 'Morning', votes: 1 },
        { label: 'Evening', votes: 0 },
      ],
      multiple: false,
      selected: [0],
      canVote: true,
    }
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(
        json({ messages: [ownMessage, earlier], hasMore: false, pollUpdates: [{ id, poll }] }),
      )
      .mockResolvedValueOnce(json({ messages: [earlier], hasMore: false }))
    vi.stubGlobal('fetch', fetch)
    const { readHistory } = await import('../src/messaging/api')
    const active = session()
    await expect(
      readHistory(active, room, { after: 8, wait: false, polls: [id] }),
    ).resolves.toEqual({
      messages: [earlier, ownMessage],
      hasMore: false,
      pollUpdates: [{ id, poll }],
    })
    expect(fetch.mock.calls[0][0]).toBe(
      `/api/messages/history?courseId=${courseId}&groupId=${groupId}&after=8&polls=${id}`,
    )
    await expect(readHistory(active, { peerId }, { after: 9, wait: true })).rejects.toThrow()
    expect(fetch.mock.calls[1][0]).toBe(
      `/api/messages/direct/history?peerId=${peerId}&after=9&wait=1`,
    )
  })

  it('preserves the poll and multipart layouts and trusts the server-sniffed attachment type', async () => {
    const poll = {
      question: ownMessage.body,
      options: [
        { label: 'Morning', votes: 0 },
        { label: 'Evening', votes: 0 },
      ],
      multiple: false,
      selected: [],
      canVote: true,
    }
    const upload = new File(['synthetic'], 'schedule "updated".png', { type: 'image/png' })
    const attachment = {
      kind: 'image',
      filename: 'schedule %22updated%22.png',
      mimeType: 'image/jpeg',
      bytes: upload.size,
    }
    const fetch = vi
      .fn<(path: string, request: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(json({ message: { ...ownMessage, poll } }))
      .mockResolvedValueOnce(json({ message: { ...ownMessage, body: '', attachment } }))
    vi.stubGlobal('fetch', fetch)
    const { sendAttachment, sendMessage } = await import('../src/messaging/api')
    const active = session()
    await expect(
      sendMessage(active, room, {
        id,
        body: ownMessage.body,
        poll: { options: [' Morning ', 'Evening'], multiple: false },
      }),
    ).resolves.toMatchObject({ poll })
    expect(fetch.mock.calls[0][0]).toBe('/api/messages/send')
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({
      ...room,
      id,
      body: ownMessage.body,
      poll: { options: ['Morning', 'Evening'], multiple: false },
    })
    await expect(
      sendAttachment(active, room, { id, body: '', kind: 'image', file: upload }),
    ).resolves.toMatchObject({ attachment })
    const [path, request] = fetch.mock.calls[1]
    expect(path).toBe('/api/messages/media')
    expect(new Headers(request.headers).has('Content-Type')).toBe(false)
    const form = request.body as FormData
    expect(JSON.parse(String(form.get('metadata')))).toEqual({
      ...room,
      id,
      body: '',
      kind: 'image',
    })
    expect(await (form.get('file') as File).text()).toBe('synthetic')
  })

  it('treats 403 as a room denial, reports a current 401, and ignores a retired account’s 401', async () => {
    const denied = vi.fn()
    window.addEventListener('neon-access-denied', denied)
    const late = Promise.withResolvers<Response>()
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockReturnValueOnce(late.promise)
    vi.stubGlobal('fetch', fetch)
    const { accessDenied, readHistory } = await import('../src/messaging/api')
    const { captureAccountRequestScope } = await import('../src/sanadQuery')
    const active = session()
    const forbidden = await readHistory(active, room).catch((cause: unknown) => cause)
    expect(forbidden).toMatchObject({ status: 403 })
    expect(accessDenied(forbidden)).toBe(true)
    expect(denied).not.toHaveBeenCalled()
    await expect(readHistory(active, room)).rejects.toMatchObject({ status: 401 })
    expect(denied.mock.calls[0][0]).toMatchObject({ userId, status: 401 })
    const oldRequest = readHistory(active, { peerId })
    captureAccountRequestScope('different-user')
    late.resolve(new Response(null, { status: 401 }))
    await expect(oldRequest).rejects.toMatchObject({ name: 'AbortError' })
    expect(denied).toHaveBeenCalledTimes(1)
  })

  it('rejects an aborted history response and only reconciles an exact own draft from history', async () => {
    const controller = new AbortController()
    const late = Promise.withResolvers<Response>()
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(late.promise))
    const { readHistory } = await import('../src/messaging/api')
    const { confirmsDraft } = await import('../src/messaging/draft')
    const reading = readHistory({ userId, signal: controller.signal }, room)
    controller.abort()
    late.resolve(json({ messages: [ownMessage], hasMore: false }))
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' })
    const draft = { receipt: id, text: ownMessage.body }
    expect(confirmsDraft(ownMessage, draft)).toBe(true)
    expect(confirmsDraft({ ...ownMessage, mine: false }, draft)).toBe(false)
    expect(confirmsDraft({ ...ownMessage, body: 'different' }, draft)).toBe(false)
    expect(confirmsDraft(ownMessage, { ...draft, receipt: earlierId })).toBe(false)
  })

  it('only accepts a matching ballot receipt and never posts an invalid selection', async () => {
    const poll = {
      question: 'Choose a session',
      options: [
        { label: 'Morning', votes: 1 },
        { label: 'Evening', votes: 0 },
      ],
      multiple: true,
      selected: [],
      canVote: true,
    }
    const saved = { ...poll, selected: [0, 1] }
    const fetch = vi
      .fn<(path: string, request: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(json({ poll: saved }))
      .mockResolvedValueOnce(json({ poll: { ...saved, selected: [0] } }))
    vi.stubGlobal('fetch', fetch)
    const { voteInPoll } = await import('../src/messaging/api')
    const active = session()
    await expect(voteInPoll(active, room, id, poll, [0, 2])).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
    await expect(voteInPoll(active, room, id, poll, [1, 0])).resolves.toEqual(saved)
    const [path, request] = fetch.mock.calls[0]
    expect(path).toBe('/api/messages/vote')
    expect(JSON.parse(String(request.body))).toEqual({ ...room, id, choices: [1, 0] })
    await expect(voteInPoll(active, room, id, poll, [1, 0])).rejects.toThrow(
      'Unexpected ballot receipt',
    )
  })
})
