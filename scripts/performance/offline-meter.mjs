import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer, request as httpRequest } from 'node:http'
import { connect } from 'node:net'

export async function startOfflineMeter(listenPort, upstreamPort) {
  const samples = []
  const sockets = new Set()
  const upgrades = new Set()
  const stalls = new Set()
  let phase = 'setup'
  let condition = 'connected'
  let rule

  function record(request) {
    const item = { phase, method: request.method, path: request.url.split('?')[0] }
    samples.push(item)
    return item
  }

  const server = createServer((request, reply) => {
    const item = record(request)
    if (
      condition === 'disconnected' ||
      (condition === 'broken-socket' && /^\/socket\.io\/?$/.test(item.path))
    ) {
      item.fault = condition
      reply.destroy()
      return
    }
    if (
      condition === 'stalled' &&
      (item.path.startsWith('/api/') || /^\/socket\.io\/?$/.test(item.path))
    ) {
      item.fault = 'stalled'
      stalls.add(reply)
      reply.on('close', () => stalls.delete(reply))
      request.resume()
      return
    }
    const match = rule?.path === item.path && rule.method === item.method ? rule : undefined
    const attempt = match ? ++match.state.attempts : 0
    const hash = match?.drop ? createHash('sha256') : null
    if (hash) {
      request.on('data', (chunk) => hash.update(chunk))
      request.on('end', () => {
        const digest = hash.digest('hex')
        if (attempt === 1) match.digest = digest
        else match.state.samePayload = (match.state.samePayload ?? true) && match.digest === digest
      })
    }

    const upstream = httpRequest(
      {
        hostname: '127.0.0.1',
        port: upstreamPort,
        path: request.url,
        method: item.method,
        headers: request.headers,
      },
      (response) => {
        item.status = response.statusCode
        response.on('error', () => reply.destroy())
        const forward = () => {
          if (reply.destroyed) return
          reply.writeHead(response.statusCode, response.rawHeaders)
          response.pipe(reply)
        }
        if (attempt !== 1) {
          forward()
        } else if (match.drop) {
          item.fault = 'dropped-reply'
          response.on('end', () => {
            match.state.firstStatus = response.statusCode
            reply.destroy()
          })
          response.resume()
        } else {
          item.fault = 'held-reply'
          match.state.firstStatus = response.statusCode
          match.gate.then(forward)
        }
      },
    )
    request.on('error', () => upstream.destroy())
    reply.on('finish', () => (item.finished = true))
    reply.on('close', () => {
      if (!reply.writableFinished) upstream.destroy()
    })
    upstream.on('error', () => {
      if (reply.headersSent) reply.destroy()
      else if (!reply.destroyed) reply.writeHead(502).end()
    })
    request.pipe(upstream)
  })

  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  server.on('upgrade', (request, browser, head) => {
    const item = record(request)
    if (condition !== 'connected') {
      item.fault = 'broken-socket'
      browser.destroy()
      return
    }
    const upstream = connect(upstreamPort, '127.0.0.1')
    upgrades.add(browser)
    browser.on('error', () => upstream.destroy())
    browser.on('close', () => {
      upgrades.delete(browser)
      item.closed = true
      upstream.destroy()
    })
    upstream.on('error', () => browser.destroy())
    upstream.on('close', () => browser.destroy())
    let handshake = ''
    upstream.on('data', function readStatus(chunk) {
      handshake += chunk.toString('latin1', 0, 64)
      const status = /^HTTP\/1\.[01] (\d{3}) /.exec(handshake)
      if (status || handshake.length >= 64) {
        if (status) item.status = Number(status[1])
        upstream.off('data', readStatus)
      }
    })
    const headers = request.rawHeaders
    const lines = [`${request.method} ${request.url} HTTP/${request.httpVersion}`]
    for (let i = 0; i < headers.length; i += 2) lines.push(`${headers[i]}: ${headers[i + 1]}`)
    upstream.write(lines.join('\r\n') + '\r\n\r\n')
    if (head.length) upstream.write(head)
    browser.pipe(upstream).pipe(browser)
  })

  server.listen(listenPort, '127.0.0.1')
  await once(server, 'listening')
  return {
    port: server.address().port,
    samples,
    phase(name) {
      phase = name
    },
    network(next) {
      condition = next
      if (next === 'disconnected' || next === 'stalled') {
        for (const socket of sockets) socket.destroy()
      } else {
        for (const reply of stalls) reply.destroy()
        if (next === 'broken-socket') for (const socket of upgrades) socket.destroy()
      }
    },
    reply(path, { method = 'POST', drop = false } = {}) {
      if (rule) throw new Error('Clear the previous reply fault before arming another')
      const { promise: gate, resolve: release } = Promise.withResolvers()
      const state = { attempts: 0 }
      rule = { path, method, drop, state, gate, release }
      return { state, release }
    },
    reset() {
      this.network('disconnected')
      rule?.release()
      rule = undefined
      this.network('connected')
    },
    async close() {
      for (const socket of sockets) socket.destroy()
      rule?.release()
      await new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      )
    },
  }
}
