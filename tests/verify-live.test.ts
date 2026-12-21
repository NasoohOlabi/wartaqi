import { createServer } from 'node:http'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest-runner'
import { parseOrigin, verifyLive } from '../scripts/verify-live.ts'

it('accepts a plain origin and rejects paths, credentials and non-HTTP schemes', () => {
  expect(parseOrigin('https://example.test/')).toBe('https://example.test')
  expect(parseOrigin('http://127.0.0.1:5173')).toBe('http://127.0.0.1:5173')
  for (const invalid of [
    'file:///tmp/fixture',
    'https://name:password@example.test',
    'https://example.test/assets',
    'https://example.test/?page=app',
    'https://example.test/#secret',
  ]) {
    expect(() => parseOrigin(invalid)).toThrow('Expected a plain HTTP(S) origin')
  }
})

describe('verifyLive against a disposable loopback fixture', () => {
  const build = '0123456789abcdef'
  const entryAsset = 'assets/index-ab012345.js'
  const shell = `<!doctype html><meta name="wartaq-asset-version" content="${build}"><script type="module" src="./${entryAsset}"></script>`
  const worker = `const cacheName = prefix + "${build}"\nconst urls = ["${entryAsset}"].map((file) => new URL(file, scope).href)`
  let origin = ''
  let routes: Record<string, [string, string, string?]>
  const server = createServer((request, response) => {
    const route = request.url && routes[request.url]
    if (!route) {
      response.writeHead(404).end()
      return
    }
    const [type, body, cache] = route
    response.setHeader('content-type', type)
    if (cache) response.setHeader('cache-control', cache)
    response.end(body)
  })

  beforeAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected TCP address')
    origin = `http://127.0.0.1:${address.port}`
  })
  beforeEach(() => {
    routes = {
      '/': ['text/html;charset=utf-8', shell],
      '/health': ['application/json', '{"ok":true}', 'no-store'],
      '/asset-version.txt': ['text/plain;charset=utf-8', build],
      '/sw.js': ['text/javascript;charset=utf-8', worker],
      [`/${entryAsset}`]: ['text/javascript', 'console.log("ok")', 'public, immutable'],
      '/api/auth/get-session': ['application/json', 'null'],
      '/.well-known/oauth-protected-resource/mcp': [
        'application/json',
        JSON.stringify({ resource: `${origin}/mcp` }),
      ],
    }
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  it('accepts a coherent public build and anonymous API responses', async () => {
    await expect(verifyLive(origin)).resolves.toEqual({ origin, build, entryAsset })
  })

  it('rejects a stale worker version or precache entry', async () => {
    routes['/sw.js'][1] = worker.replace(build, 'fedcba9876543210')
    await expect(verifyLive(origin)).rejects.toThrow('disagree about the deployed build')
    routes['/sw.js'][1] = worker.replace(entryAsset, 'assets/previous.js')
    await expect(verifyLive(origin)).rejects.toThrow('disagree about the deployed build')
  })

  it('rejects a stale version file', async () => {
    routes['/asset-version.txt'][1] = 'fedcba9876543210'
    await expect(verifyLive(origin)).rejects.toThrow('disagree about the deployed build')
  })

  it('rejects an HTML fallback or missing immutable directive for the entry asset', async () => {
    routes[`/${entryAsset}`][0] = 'text/html'
    await expect(verifyLive(origin)).rejects.toThrow('unexpected content type')
    routes[`/${entryAsset}`][0] = 'text/javascript'
    routes[`/${entryAsset}`][2] = 'public, no-cache'
    await expect(verifyLive(origin)).rejects.toThrow('immutable caching')
  })

  it('rejects a page that references a cross-origin entry', async () => {
    routes['/'][1] = shell.replace(`./${entryAsset}`, `https://example.test/${entryAsset}`)
    await expect(verifyLive(origin)).rejects.toThrow('same-origin built JavaScript entry')
  })
})
