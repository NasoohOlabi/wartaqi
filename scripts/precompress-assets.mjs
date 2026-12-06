import { readdir, readFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'

const root = process.argv[2] ?? 'dist'
const dir = join(root, 'assets')
const brotli = promisify(brotliCompress)
const deflate = promisify(gzip)
const files = (await readdir(dir)).filter((name) => /-[A-Za-z0-9_-]{8}\.(js|css)$/.test(name))
await Promise.all(
  files.map(async (name) => {
    const file = join(dir, name)
    const bytes = await readFile(file)
    const encodings = [
      {
        suffix: '.br',
        compress: () => brotli(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }),
      },
      { suffix: '.gz', compress: () => deflate(bytes) },
    ]
    for (const { suffix, compress } of encodings) {
      const output = file + suffix
      const compressed = bytes.length >= 1024 ? await compress() : bytes
      if (compressed.length < bytes.length) await writeFile(output, compressed)
      else await rm(output, { force: true })
    }
  }),
)
