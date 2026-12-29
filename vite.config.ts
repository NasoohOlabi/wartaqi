import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { appViewQueryKeys } from './src/appViewQueryKeys.ts'

const legacyIcons = new Set([
  'favicon.ico',
  'maskable-icon-512x512.png',
  'pwa-192x192.png',
  'pwa-512x512.png',
  'pwa-64x64.png',
  'pwa-maskable-512.png',
])

function publicAssets(directory: string, prefix = ''): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const name = prefix + entry.name
    return entry.isDirectory()
      ? publicAssets(join(directory, entry.name), `${name}/`)
      : !legacyIcons.has(name) && /\.(?:js|png|jpg|ico|svg|woff2|webmanifest)$/.test(name)
        ? [name]
        : []
  })
}

function pwa(): Plugin {
  return {
    name: 'pwa-service-worker',
    enforce: 'post',
    apply: 'build',
    async generateBundle(_options, bundle) {
      const files = publicAssets('public').sort()
      const hash = createHash('sha256')
      for (const file of files) hash.update(file).update(readFileSync(join('public', file)))
      for (const [name, output] of Object.entries(bundle).sort(([a], [b]) => a.localeCompare(b))) {
        if (!/\.(?:html|js|css|woff2|svg|png)$/.test(name)) continue
        files.push(name)
        hash.update(name).update(output.type === 'chunk' ? output.code : output.source)
      }
      const bundledWorker = await build({
        configFile: false,
        envDir: false,
        publicDir: false,
        logLevel: 'warn',
        build: {
          write: false,
          minify: false,
          lib: {
            entry: fileURLToPath(new URL('./src/serviceWorker.js', import.meta.url)),
            name: 'wartaqPublicShell',
            formats: ['iife'],
          },
        },
      })
      const outputs = Array.isArray(bundledWorker) ? bundledWorker : [bundledWorker]
      const output = outputs.flatMap((result) => ('output' in result ? result.output : []))
      const [entry] = output
      if (
        output.length !== 1 ||
        entry?.type !== 'chunk' ||
        entry.imports.length ||
        entry.dynamicImports.length
      ) {
        this.error('The service worker must bundle into one self-contained script')
      }
      const worker = (version: string) => `
const scope = new URL(self.registration.scope)
const prefix = 'wartaq-' + encodeURIComponent(scope.pathname) + '-'
const cacheName = prefix + ${JSON.stringify(version)}
const urls = ${JSON.stringify(files)}.map((file) => new URL(file, scope).href)
${entry.code}
wartaqPublicShell.attachPublicShell(scope, cacheName, urls, ${JSON.stringify(appViewQueryKeys)})
`
      const version = hash.update(worker('')).digest('hex').slice(0, 16)
      const shell = bundle['index.html']
      if (shell?.type !== 'asset' || typeof shell.source !== 'string') {
        this.error('Missing built HTML shell for the service worker')
      }
      shell.source = shell.source.replace(
        '</head>',
        `<meta name="wartaq-asset-version" content="${version}">\n</head>`,
      )
      this.emitFile({ type: 'asset', fileName: 'asset-version.txt', source: version })
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: worker(version),
      })
    },
  }
}

const backend = process.env.WARTAQ_DEV_BACKEND

export default defineConfig(({ mode }) => ({
  base: './',
  // Browser shards consume the files, never the per-file gzip size estimates.
  build: { reportCompressedSize: mode !== 'verification' },
  plugins: [
    pwa(),
    react(),
    tailwindcss(),
    ...(mode === 'verification'
      ? [
          {
            name: 'verification-api-boundary',
            configurePreviewServer(server) {
              server.middlewares.use('/api', (request, response) => {
                const path = request.url?.split('?')[0]
                const chooser = request.method === 'GET' && path === '/device-accounts'
                response.statusCode = chooser || path === '/auth/get-session' ? 200 : 401
                response.setHeader('Content-Type', 'application/json')
                response.end(chooser ? JSON.stringify({ accounts: [] }) : 'null')
              })
            },
          } satisfies Plugin,
        ]
      : []),
    {
      name: 'development-security-policy',
      transformIndexHtml(html, context) {
        return context.server
          ? html.replace(/\s*<meta\s+http-equiv="Content-Security-Policy"[^>]*>/, '')
          : html
      },
    },
  ],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': backend ?? 'http://127.0.0.1:3000',
      ...(backend
        ? {
            '/health': backend,
            '/.well-known': backend,
            '/mcp': backend,
            '/socket.io': { target: backend, ws: true },
          }
        : {}),
    },
  },
}))
