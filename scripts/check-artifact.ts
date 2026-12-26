import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'

async function walk(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const groups = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory() ? walk(join(directory, entry.name)) : [join(directory, entry.name)],
    ),
  )
  return groups.flat()
}
const files = await walk('dist')
for (const file of files) {
  if (!/\.(html|css|js|png|jpg|ico|svg|woff2|txt|webmanifest)$/.test(file))
    throw new Error(`Unexpected deployment file: ${file}`)
  if (/\.(png|jpg|ico|woff2)$/.test(file)) continue
  const text = await readFile(file, 'utf8')
  for (const secret of [
    process.env.DATABASE_URL,
    process.env.DATABASE_URL_UNPOOLED,
    process.env.NEON_API_KEY,
    process.env.BETTER_AUTH_SECRET,
    process.env.OPENAI_API_KEY,
    process.env.TELEGRAM_WORKER_SECRET,
    process.env.WA_ACCESS_TOKEN,
    process.env.WA_APP_SECRET,
    process.env.WA_VERIFY_TOKEN,
    process.env.GOOGLE_CONTACTS_CLIENT_JSON,
    process.env.GOOGLE_CONTACTS_REFRESH_TOKEN,
    process.env.MIGRATION_TARGET_DATABASE_URL,
  ])
    if (secret && text.includes(secret)) throw new Error(`Server credential found in ${file}`)
  if (/postgres(?:ql)?:\/\/[^\s"']+:[^\s"']+@/.test(text))
    throw new Error(`Database credential found in ${file}`)
  if (/sheetdb\.io/i.test(text)) throw new Error(`Retired provider endpoint found in ${file}`)
  if (
    /manager\.json|Management credentials loaded|globalCredentialsSchema|SHEETDB_GLOBAL|sourceMappingURL=/.test(
      text,
    )
  )
    throw new Error(`Private manager or source map in ${file}`)
}
const html = await readFile('dist/index.html', 'utf8')
const version = (await readFile('dist/asset-version.txt', 'utf8')).trim()
const worker = await readFile('dist/sw.js', 'utf8')
if (
  !/^[a-f0-9]{16}$/.test(version) ||
  !html.includes(`<meta name="wartaq-asset-version" content="${version}">`) ||
  !worker.includes(`const cacheName = prefix + "${version}"`)
)
  throw new Error('Deployment build ID differs across shell, worker and server assets')
if (!html.includes('no-referrer') || !html.includes('Content-Security-Policy'))
  throw new Error('Teacher security policy missing')
if (/src="\/(?!\/)/.test(html) || /href="\/(?!\/)/.test(html))
  throw new Error('Absolute asset path breaks repository Pages hosting')
console.info(`Deployment boundary checked: ${files.length} teacher-only files`)
