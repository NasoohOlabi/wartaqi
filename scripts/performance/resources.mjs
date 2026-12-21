import { execFile } from 'node:child_process'
import { get } from 'node:http'
import { promisify } from 'node:util'
import { z } from 'zod'

const exec = promisify(execFile)
const counter = z.number().nonnegative()
const statsSchema = z.object({
  cpu_stats: z.object({ cpu_usage: z.object({ total_usage: counter }) }),
  memory_stats: z.object({
    usage: counter,
    stats: z
      .object({ inactive_file: counter.optional(), total_inactive_file: counter.optional() })
      .optional(),
  }),
  blkio_stats: z
    .object({
      io_service_bytes_recursive: z.array(z.object({ op: z.string(), value: counter })).nullish(),
    })
    .optional(),
})

async function dockerSocket() {
  const { stdout } = await exec(
    'docker',
    ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
    { timeout: 10_000 },
  )
  const endpoint = (!process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST) || stdout.trim()
  if (endpoint.startsWith('npipe://')) return endpoint.slice(8).replaceAll('/', '\\')
  if (endpoint.startsWith('unix://')) return endpoint.slice(7)
  throw new Error('Resource sampling requires a local Docker Engine socket')
}

function containerSnapshot(socketPath, container) {
  return new Promise((resolve, reject) => {
    const request = get(
      {
        socketPath,
        path: '/containers/' + encodeURIComponent(container) + '/stats?stream=false&one-shot=true',
        signal: AbortSignal.timeout(10_000),
      },
      async (response) => {
        try {
          if (response.statusCode !== 200 || !response.headers['content-type']?.includes('json')) {
            response.resume()
            throw new Error(
              'Docker could not sample ' + container + ' (' + response.statusCode + ')',
            )
          }
          let body = ''
          response.setEncoding('utf8')
          for await (const chunk of response) body += chunk
          const stats = statsSchema.parse(JSON.parse(body))
          const memory = stats.memory_stats
          const cpu = stats.cpu_stats.cpu_usage.total_usage
          const io = stats.blkio_stats?.io_service_bytes_recursive
          const bytes = (operation) =>
            io.reduce(
              (sum, entry) => (entry.op.toLowerCase() === operation ? sum + entry.value : sum),
              0,
            )
          resolve({
            usage_usec: cpu / 1000,
            memory_bytes: memory.usage,
            inactive_file: memory.stats?.total_inactive_file ?? memory.stats?.inactive_file,
            ...(Array.isArray(io) && {
              io_read_bytes: bytes('read'),
              io_write_bytes: bytes('write'),
            }),
          })
        } catch (error) {
          reject(error)
        }
      },
    )
    request.on('error', reject)
  })
}

export async function readContainerResources(name) {
  return containerSnapshot(await dockerSocket(), name)
}

export async function sampleResources() {
  const web = process.env.WARTAQ_PERF_WEB
  const database = process.env.WARTAQ_PERF_DB
  const socketPath = web || database ? await dockerSocket() : null
  const samples = []
  let stopped = false
  let timer
  let current
  async function sample() {
    const names = { web, database }
    const containers = await Promise.all(
      Object.entries(names).flatMap(([key, name]) =>
        name ? [containerSnapshot(socketPath, name).then((value) => [key, value])] : [],
      ),
    )
    samples.push({ time: Date.now(), ...Object.fromEntries(containers) })
  }
  function schedule() {
    if (stopped || (!web && !database)) return
    timer = setTimeout(() => {
      current = sample().finally(schedule)
      // Missing measurements still fail stop(), without an unhandled rejection.
      void current.catch(() => {})
    }, 1000)
  }
  await sample()
  schedule()
  return async () => {
    stopped = true
    clearTimeout(timer)
    await current
    await sample()
    return samples
  }
}
