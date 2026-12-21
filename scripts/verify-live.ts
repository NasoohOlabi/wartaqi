const usage = 'Usage: npm run verify:live -- --origin <http(s)://host>'
const javascript = /^(?:application|text)\/javascript(?:\s*;|$)/i

export function parseOrigin(value: string) {
  const url = URL.parse(value)
  if (
    !url ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.href !== `${url.origin}/`
  )
    throw new Error('Expected a plain HTTP(S) origin')
  return url.origin
}

function extractEntryAsset(html: string) {
  for (const [tag] of html.matchAll(/<script\b[^>]*>/gi)) {
    if (!/\stype=["']module["']/i.test(tag)) continue
    const asset = tag.match(/\ssrc=["'](?:\.\/|\/)?(assets\/[\w.-]+\.js)["']/)?.[1]
    if (asset) return asset
  }
  throw new Error('Could not locate a same-origin built JavaScript entry in the page')
}

function workerAssets(worker: string): unknown {
  const assets = worker.match(/^const urls = (\[.*\])\.map\(/m)?.[1]
  try {
    return assets ? JSON.parse(assets) : null
  } catch {
    return null
  }
}

export async function verifyLive(origin: string) {
  origin = parseOrigin(origin)

  async function get(path: string, type: RegExp) {
    const response = await fetch(`${origin}${path}`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
    })
    if (response.status !== 200 || !type.test(response.headers.get('content-type') ?? '')) {
      await response.body?.cancel()
      throw new Error(`${path} returned HTTP ${response.status} or an unexpected content type`)
    }
    return response
  }

  async function json(response: Response, path: string): Promise<unknown> {
    try {
      return await response.json()
    } catch {
      throw new Error(`${path} returned invalid JSON`)
    }
  }

  function cacheIncludes(response: Response, directive: string) {
    return response.headers
      .get('cache-control')
      ?.split(',')
      .some((value) => value.trim().toLowerCase() === directive)
  }

  const jsonType = /^application\/json(?:\s*;|$)/i
  const health = await get('/health', jsonType)
  const healthBody = (await json(health, '/health')) as { ok?: unknown } | null
  if (healthBody?.ok !== true || !cacheIncludes(health, 'no-store'))
    throw new Error('/health must report ok: true with Cache-Control: no-store')

  const shell = await (await get('/', /^text\/html(?:\s*;|$)/i)).text()
  const entryAsset = extractEntryAsset(shell)
  const build = shell.match(/<meta name="wartaq-asset-version" content="([a-f0-9]{16})">/)?.[1]
  const [version, worker, entry] = await Promise.all([
    get('/asset-version.txt', /^text\/plain(?:\s*;|$)/i).then((response) => response.text()),
    get('/sw.js', javascript).then((response) => response.text()),
    get(`/${entryAsset}`, javascript),
  ])
  const entryBody = await entry.text()
  if (!cacheIncludes(entry, 'immutable') || !entryBody.trim())
    throw new Error(`/${entryAsset} must serve nonempty JavaScript with immutable caching`)
  const assets = workerAssets(worker)
  if (
    !build ||
    version.trim() !== build ||
    worker.match(/^const cacheName = prefix \+ "([a-f0-9]{16})"$/m)?.[1] !== build ||
    !Array.isArray(assets) ||
    !assets.includes(entryAsset)
  )
    throw new Error('Page, asset version and service worker disagree about the deployed build')

  const sessionPath = '/api/auth/get-session'
  if ((await json(await get(sessionPath, jsonType), sessionPath)) !== null)
    throw new Error('Expected a null session for the anonymous probe')

  const metadataPath = '/.well-known/oauth-protected-resource/mcp'
  const metadata = (await json(await get(metadataPath, jsonType), metadataPath)) as {
    resource?: unknown
  } | null
  if (metadata?.resource !== `${origin}/mcp`)
    throw new Error('MCP protected-resource metadata reported a different origin or path')

  return { origin, entryAsset, build }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) {
    console.info(usage)
  } else if (args.length !== 2 || args[0] !== '--origin') {
    console.error(usage)
    process.exitCode = 1
  } else {
    try {
      console.info(JSON.stringify(await verifyLive(args[1]), null, 2))
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'Live verification failed')
      process.exitCode = 1
    }
  }
}
