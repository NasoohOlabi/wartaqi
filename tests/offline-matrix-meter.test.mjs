import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startOfflineMeter } from '../scripts/performance/offline-meter.mjs'

async function harness(t) {
  const reached = []
  const upstream = createServer((request, response) => {
    reached.push(request.url)
    request.resume()
    request.on('end', () => response.end('ok'))
  })
  const upgraded = new Set()
  upstream.on('upgrade', (_req, socket) => {
    upgraded.add(socket)
    socket.on('close', () => upgraded.delete(socket))
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
    )
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const meter = await startOfflineMeter(0, upstream.address().port)
  t.after(async () => {
    await meter.close()
    for (const socket of upgraded) socket.destroy()
    upstream.closeAllConnections()
    await new Promise((resolve) => upstream.close(resolve))
  })
  const send = (path, args) =>
    fetch(`http://127.0.0.1:${meter.port}${path}`, { signal: AbortSignal.timeout(3000), ...args })
  return { reached, send, meter }
}

async function until(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return
    await delay(10)
  }
  assert.fail('Timed out waiting for proxy event')
}

test(
  'stall blocks API delivery, retains shell access and ends pending requests on reconnect',
  { timeout: 5000 },
  async (t) => {
    const { meter, send, reached } = await harness(t)
    meter.network('stalled')
    const stalled = assert.rejects(send('/api/me?private=value'))
    await until(() => meter.samples.some(({ fault }) => fault === 'stalled'))
    assert.equal(await (await send('/')).text(), 'ok')
    assert.deepEqual(reached, ['/'])
    assert.equal(meter.samples[0].path, '/api/me')
    meter.network('connected')
    await stalled
    assert.equal(await (await send('/api/me')).text(), 'ok')
  },
)

for (const condition of ['broken-socket', 'disconnected']) {
  test(
    `${condition} closes an existing workspace socket and blocks replacement upgrades`,
    { timeout: 5000 },
    async (t) => {
      const { meter, send } = await harness(t)
      async function upgrade() {
        const socket = connect(meter.port, '127.0.0.1')
        socket.on('error', () => {})
        socket.resume()
        const closed = once(socket, 'close')
        t.after(() => socket.destroy())
        await once(socket, 'connect')
        socket.write(
          'GET /socket.io/?transport=websocket HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
        )
        return closed
      }
      const first = upgrade()
      await until(() => meter.samples[0]?.status === 101)
      meter.network(condition)
      await first
      await until(() => meter.samples[0].closed)
      await upgrade()
      assert.equal(meter.samples[1].fault, 'broken-socket')
      if (condition === 'broken-socket') {
        await assert.rejects(send('/socket.io/?transport=polling'))
        assert.equal(await (await send('/api/notebook')).text(), 'ok')
      } else await assert.rejects(send('/api/notebook'))
    },
  )
}

test(
  'late replies wait for release while independent requests keep moving',
  { timeout: 5000 },
  async (t) => {
    const { meter, send } = await harness(t)
    const held = meter.reply('/api/write')
    const request = send('/api/write', { method: 'POST' })
    await until(() => held.state.firstStatus === 200)
    assert.equal(meter.samples[0].finished, undefined)
    assert.equal(await (await send('/api/read')).text(), 'ok')
    held.release()
    assert.equal(await (await request).text(), 'ok')
  },
)

test(
  'lost replies record the upstream status and compare retries without reporting the body',
  { timeout: 5000 },
  async (t) => {
    const { meter, send, reached } = await harness(t)
    const body = 'a synthetic private field'
    const dropped = meter.reply('/api/write', { drop: true })
    await assert.rejects(send('/api/write', { method: 'POST', body }))
    assert.equal(dropped.state.firstStatus, 200)
    assert.equal(await (await send('/api/write', { method: 'POST', body })).text(), 'ok')
    assert.equal(dropped.state.samePayload, true)
    assert.equal(dropped.state.attempts, 2)
    assert.equal(reached.length, 2)
    assert.ok(!JSON.stringify(meter.samples).includes(body))
    await send('/api/write', { method: 'POST', body: 'a different operation' })
    assert.equal(dropped.state.samePayload, false)
  },
)
