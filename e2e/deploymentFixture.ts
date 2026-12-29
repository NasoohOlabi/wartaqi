import { readdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Socket } from 'node:net'
import { extname, join, relative, resolve } from 'node:path'
import { Server } from 'socket.io'

const userId = '10000000-0000-4000-8000-000000000001'
const versionMeta = /<meta name="wartaq-asset-version" content="[a-f0-9]{16}">/
const workerVersion = /(const cacheName = prefix \+ ")([a-f0-9]{16})(")/
const contentTypes = new Map([
  ['.html', 'text/html;charset=utf-8'],
  ['.js', 'text/javascript;charset=utf-8'],
  ['.css', 'text/css;charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.webmanifest', 'application/manifest+json'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.woff2', 'font/woff2'],
])

async function loadBuild(assets: string) {
  const directory = resolve(assets)
  const files = new Map<string, Buffer>()
  for (const file of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!file.isFile() || /\.(?:br|gz)$/.test(file.name)) continue
    const path = join(file.parentPath, file.name)
    files.set(relative(directory, path).replaceAll('\\', '/'), await readFile(path))
  }
  const html = files.get('index.html')?.toString()
  const worker = files.get('sw.js')?.toString()
  const version = worker?.match(workerVersion)?.[2]
  if (!html || !worker || !version) throw new Error('Missing built shell or service worker version')
  return { files, html, worker, version }
}

// CI can simulate a redeploy with one build. For an upgrade rehearsal, serve the
// previous release first so its own client creates the private browser data.
export async function startDeploymentFixture(assets = 'dist', previousAssets?: string) {
  const next = await loadBuild(assets)
  let build = previousAssets ? await loadBuild(previousAssets) : next
  const initialVersion = build.version
  if (previousAssets && initialVersion === next.version)
    throw new Error('The previous and current frontend builds must be distinct')
  const [simulatedVersion, failedVersion] = [
    '1111111111111111',
    '2222222222222222',
    '3333333333333333',
    '4444444444444444',
  ].filter((version) => version !== initialVersion && version !== next.version)
  const nextVersion = previousAssets ? next.version : simulatedVersion
  let version = initialVersion
  let failPrecache = false
  const counts = {
    connections: 0,
    socketAttempts: 0,
    workerRequests: 0,
    failedPrecache: 0,
    navigations: 0,
    requests: 0,
    bytes: 0,
  }
  const authenticated = (cookies: string | undefined) =>
    cookies?.split('; ').includes('fixture-session=active') === true

  const http = createServer((request, response) => {
    const { html, worker, files } = build
    const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    const file = path === '/' ? 'index.html' : path.slice(1)
    const send = (body: string | Buffer, type: string, cache = 'no-cache') => {
      counts.requests++
      counts.bytes += Buffer.byteLength(body)
      response.writeHead(200, { 'content-type': type, 'cache-control': cache }).end(body)
    }
    if (path === '/api/auth/get-session') {
      send(
        JSON.stringify(
          authenticated(request.headers.cookie)
            ? { user: { id: userId, name: 'Deployment fixture' }, session: { userId } }
            : null,
        ),
        'application/json',
        'no-store',
      )
      return
    }
    if (file === 'index.html') {
      if (path === '/') counts.navigations++
      const meta = `<meta name="wartaq-asset-version" content="${version}">`
      send(
        versionMeta.test(html)
          ? html.replace(versionMeta, meta)
          : html.replace('</head>', `${meta}</head>`),
        'text/html;charset=utf-8',
      )
      return
    }
    if (file === 'sw.js') {
      counts.workerRequests++
      send(
        worker.replace(
          workerVersion,
          (_match, prefix, _version, suffix) => `${prefix}${version}${suffix}`,
        ),
        'text/javascript;charset=utf-8',
      )
      return
    }
    const bytes = files.get(file)
    if (!bytes || (file === 'pwa-192.png' && failPrecache)) {
      if (file === 'pwa-192.png' && failPrecache) counts.failedPrecache++
      response.writeHead(404, { 'cache-control': 'no-store' }).end()
      return
    }
    send(
      file === 'favicon.svg' ? `${bytes.toString()}\n<!-- fixture release ${version} -->` : bytes,
      contentTypes.get(extname(file)) ?? 'application/octet-stream',
      file.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    )
  })
  const connections = new Set<Socket>()
  http.on('connection', (socket) => {
    connections.add(socket)
    socket.once('close', () => connections.delete(socket))
  })
  const io = new Server(http, { serveClient: false })
  io.use((socket, next) => {
    counts.socketAttempts++
    next(
      authenticated(socket.request.headers.cookie) && socket.handshake.auth.userId === userId
        ? undefined
        : new Error('Unauthorized'),
    )
  })
  io.on('connection', (socket) => {
    counts.connections++
    socket.emit('app:version', version)
  })
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(0, '127.0.0.1', resolve)
  })
  const address = http.address()
  if (!address || typeof address === 'string') throw new Error('Missing deployment listener')
  const origin = `http://127.0.0.1:${address.port}`
  return {
    origin,
    cookie: { name: 'fixture-session', value: 'active', url: origin, httpOnly: true },
    counts,
    initialVersion,
    nextVersion,
    hint(payload: unknown) {
      io.emit('app:version', payload)
    },
    deploy({ breakPrecache = false } = {}) {
      build = next
      version = breakPrecache ? failedVersion : nextVersion
      failPrecache = breakPrecache
      const publishedAt = performance.now()
      // Railway closes old connections as the previous instance retires.
      for (const socket of io.sockets.sockets.values()) socket.conn.close()
      return publishedAt
    },
    close() {
      const closed = io.close()
      // The browser can still hold precache requests open during fixture teardown.
      for (const socket of connections) socket.destroy()
      return closed
    },
  }
}
