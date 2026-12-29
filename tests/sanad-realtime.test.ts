import { EventEmitter } from 'node:events'
import type { RealtimeSocketOptions } from '@nasooholabi/sanad-core/realtime'
import { afterEach, beforeEach, expect, test, vi } from 'vitest-runner'
import { watchHomepageSession } from '../src/sanadRealtimeHomepage'
import { createWorkspaceSync } from '../src/sanadRealtimeWorkspace'
import { announceSessionChange } from '../src/sessionChange'

class Socket extends EventEmitter {
  io = new EventEmitter()
  active = false
  connected = false
  connect = vi.fn(() => {
    this.active = true
  })
  disconnect = vi.fn(() => {
    this.active = this.connected = false
  })
  ready() {
    this.connected = true
    this.io.emit('open')
    this.emit('connect')
  }
}

const browser = new EventTarget()
const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
const network = { onLine: true }
const sockets: Socket[] = []
const disposers: (() => void)[] = []
const io = vi.fn<(options: RealtimeSocketOptions) => Socket | PromiseLike<Socket>>()
const checkDeploymentVersion = vi.fn((hint: unknown) =>
  typeof hint === 'string' && /^[a-f0-9]{16}$/.test(hint) ? hint : undefined,
)
let sync: ReturnType<typeof createWorkspaceSync>

function own(dispose: () => void) {
  disposers.push(dispose)
  return dispose
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  vi.stubGlobal('window', Object.assign(browser, { setTimeout, clearTimeout }))
  vi.stubGlobal('document', page)
  vi.stubGlobal('navigator', network)
  network.onLine = true
  page.visibilityState = 'visible'
  io.mockImplementation(() => {
    const socket = new Socket()
    sockets.push(socket)
    return socket
  })
  sync = createWorkspaceSync({ createSocket: io, onDeploymentHint: checkDeploymentVersion })
})

afterEach(() => {
  disposers
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose())
  sockets.length = 0
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.clearAllMocks()
})

test('one socket delivers deployment wakeups, scopes account switches, and detaches old listeners', async () => {
  const { subscribeWorkspaceChanges, subscribeDeploymentHints } = sync
  const previous = vi.fn()
  const current = vi.fn()
  const stopPrevious = own(subscribeWorkspaceChanges('previous-account', previous))
  const oldHold = own(subscribeDeploymentHints('previous-account'))
  await vi.advanceTimersByTimeAsync(0)
  expect(io).toHaveBeenCalledExactlyOnceWith({
    path: '/socket.io',
    auth: { userId: 'previous-account' },
    forceNew: true,
    autoConnect: false,
    tryAllTransports: true,
    transports: ['websocket', 'polling'],
  })
  const old = sockets[0]!
  old.ready()
  old.emit('app:version', 'a1b2c3d4e5f6a7b8')
  old.emit('app:version', 'a1b2c3d4e5f6a7b8')
  expect(checkDeploymentVersion).toHaveBeenCalledTimes(1)

  const stopCurrent = own(subscribeWorkspaceChanges('current-account', current))
  const currentHold = own(subscribeDeploymentHints('current-account'))
  stopPrevious()
  oldHold()
  old.emit('workspace:changed')
  old.emit('app:version', '0123456789abcdef')
  expect(old.disconnect).toHaveBeenCalledTimes(1)
  expect(old.eventNames()).toEqual([])
  expect(old.io.eventNames()).toEqual([])
  await vi.advanceTimersByTimeAsync(0)
  expect(io).toHaveBeenCalledTimes(2)
  expect(io.mock.lastCall?.[0].auth).toEqual({ userId: 'current-account' })
  const next = sockets[1]!
  next.ready()
  next.emit('app:version', 'a1b2c3d4e5f6a7b8')
  await vi.advanceTimersByTimeAsync(40)
  expect(previous).not.toHaveBeenCalled()
  expect(current).toHaveBeenCalledTimes(1)
  expect(checkDeploymentVersion).toHaveBeenCalledTimes(2)

  stopCurrent()
  expect(next.disconnect).not.toHaveBeenCalled()
  next.ready()
  next.emit('app:version', 'a1b2c3d4e5f6a7b8')
  expect(checkDeploymentVersion).toHaveBeenCalledTimes(3)
  currentHold()
  expect(next.disconnect).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

test('a rejected in-flight projection read leaves one trailing read, and a switch cancels more reads', async () => {
  const { subscribeWorkspaceChanges } = sync
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const refresh = vi.fn(() => Promise.resolve())
  refresh.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const stop = own(subscribeWorkspaceChanges('previous-account', refresh))
  await vi.advanceTimersByTimeAsync(0)
  sockets[0]!.ready()
  await vi.advanceTimersByTimeAsync(39)
  expect(refresh).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(refresh).toHaveBeenCalledTimes(1)

  sockets[0]!.emit('workspace:changed', 'ledger')
  sockets[0]!.emit('workspace:changed')
  browser.dispatchEvent(new Event('focus'))
  await vi.advanceTimersByTimeAsync(120)
  expect(refresh).toHaveBeenCalledTimes(1)
  first.reject(new Error('Projection unavailable'))
  await vi.advanceTimersByTimeAsync(40)
  expect(refresh).toHaveBeenCalledTimes(2)

  sockets[0]!.emit('workspace:changed')
  const replacement = vi.fn()
  own(subscribeWorkspaceChanges('current-account', replacement))
  stop()
  second.resolve()
  await vi.advanceTimersByTimeAsync(0)
  sockets[1]!.ready()
  await vi.advanceTimersByTimeAsync(400)
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(replacement).toHaveBeenCalledTimes(1)
})

test('a late socket from the abandoned account closes without connecting or handling hints', async () => {
  const delayed = Promise.withResolvers<Socket>()
  io.mockReturnValueOnce(delayed.promise)
  const abandoned = own(sync.subscribeDeploymentHints('abandoned-account'))
  await vi.advanceTimersByTimeAsync(0)
  expect(io).toHaveBeenCalledTimes(1)

  own(sync.subscribeDeploymentHints('active-account'))
  await vi.advanceTimersByTimeAsync(0)
  const current = sockets[0]!
  expect(current.connect).toHaveBeenCalledTimes(1)
  const old = new Socket()
  delayed.resolve(old)
  await vi.advanceTimersByTimeAsync(0)
  abandoned()
  old.emit('app:version', 'a1b2c3d4e5f6a7b8')
  expect(old.connect).not.toHaveBeenCalled()
  expect(old.disconnect).toHaveBeenCalledTimes(1)
  expect(checkDeploymentVersion).not.toHaveBeenCalled()
  expect(current.disconnect).not.toHaveBeenCalled()
})

test('ledger hints keep the complete repair due, and a hidden offline tab recovers without an online event', async () => {
  const { subscribeWorkspaceChanges } = sync
  network.onLine = false
  page.visibilityState = 'hidden'
  const data = vi.fn()
  const grants = vi.fn()
  own(subscribeWorkspaceChanges('account', data))
  own(subscribeWorkspaceChanges('account', grants, { skipLedger: true }))
  await vi.advanceTimersByTimeAsync(0)
  const socket = sockets[0]!
  socket.ready()
  await vi.advanceTimersByTimeAsync(40)
  expect(grants).toHaveBeenCalledTimes(1)

  browser.dispatchEvent(new Event('focus'))
  page.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(59)
  expect(grants).toHaveBeenCalledTimes(1)
  network.onLine = true
  await vi.advanceTimersByTimeAsync(40)
  expect(grants).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(grants).toHaveBeenCalledTimes(2)
  expect(data).toHaveBeenCalledTimes(2)

  page.visibilityState = 'visible'
  for (const delay of [29_800, 29_900, 29_900, 28_900]) {
    await vi.advanceTimersByTimeAsync(delay)
    socket.emit('workspace:changed', 'ledger')
    await vi.advanceTimersByTimeAsync(40)
  }
  expect(grants).toHaveBeenCalledTimes(2)
  expect(data).toHaveBeenCalledTimes(6)
  await vi.advanceTimersByTimeAsync(31_240)
  expect(grants).toHaveBeenCalledTimes(3)
  expect(data).toHaveBeenCalledTimes(7)
})

test('projection reads continue after a socket factory error and recover on the next visible focus', async () => {
  io.mockImplementationOnce(() => {
    throw new Error('Socket setup unavailable')
  })
  const refresh = vi.fn()
  own(sync.subscribeWorkspaceChanges('account', refresh))
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(40)
  expect(refresh).toHaveBeenCalledTimes(1)
  page.visibilityState = 'hidden'
  browser.dispatchEvent(new Event('focus'))
  await vi.advanceTimersByTimeAsync(30_000)
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(io).toHaveBeenCalledTimes(1)

  page.visibilityState = 'visible'
  page.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(0)
  sockets[0]!.ready()
  await vi.advanceTimersByTimeAsync(40)
  expect(io).toHaveBeenCalledTimes(2)
  expect(refresh).toHaveBeenCalledTimes(2)
})

test('the offline homepage retries on network recovery and discards a late session response after identity changes', async () => {
  network.onLine = false
  const prior = Promise.withResolvers<Response>()
  const pending = Promise.withResolvers<Response>()
  const fetchSession = vi
    .fn()
    .mockReturnValueOnce(prior.promise)
    .mockResolvedValueOnce(Response.json({ user: { id: 'current-account' } }))
    .mockReturnValueOnce(pending.promise)
  vi.stubGlobal('fetch', fetchSession)
  const dispose = watchHomepageSession(sync.subscribeDeploymentHints)
  try {
    await vi.advanceTimersByTimeAsync(100)
    expect(fetchSession).not.toHaveBeenCalled()
    network.onLine = true
    await vi.advanceTimersByTimeAsync(201)
    expect(fetchSession).toHaveBeenCalledTimes(1)
    const [path, options] = fetchSession.mock.calls[0]!
    expect(path).toBe('/api/auth/get-session?disableRefresh=true')
    expect(options.cache).toBe('no-store')

    announceSessionChange()
    expect(options.signal.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(io.mock.lastCall?.[0].auth).toEqual({ userId: 'current-account' })
    prior.resolve(Response.json({ user: { id: 'previous-account' } }))
    await vi.advanceTimersByTimeAsync(1)
    expect(io).toHaveBeenCalledTimes(1)

    browser.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
    expect(sockets[0]!.disconnect).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchSession).toHaveBeenCalledTimes(3)
  } finally {
    dispose()
  }
  expect(fetchSession.mock.lastCall?.[1].signal.aborted).toBe(true)
  pending.resolve(Response.json({ user: { id: 'stale-account' } }))
  await vi.advanceTimersByTimeAsync(6_000)
  expect(io).toHaveBeenCalledTimes(1)
})
