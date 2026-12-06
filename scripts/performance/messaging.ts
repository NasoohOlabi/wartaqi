import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import {
  messagePage,
  messagingFixture,
  messagingRequest,
  sendResponse,
} from '../../tests/messaging-fixture'

const label = process.argv[2]
const database = process.env.TEST_RAILWAY_DATABASE_URL
if (
  !label ||
  !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(label) ||
  !database ||
  !process.env.TEST_RUST_WEB_BINARY
)
  throw new Error(
    'Provide a fresh benchmark label, disposable TEST_RAILWAY_DATABASE_URL and TEST_RUST_WEB_BINARY',
  )

function distribution(values: number[]) {
  const sorted = values.slice().sort((left, right) => left - right)
  function percentile(target: number) {
    return Math.round(sorted[Math.ceil(sorted.length * target) - 1] * 100) / 100
  }
  return {
    samples: values.length,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    maxMs: percentile(1),
  }
}

const fixture = await messagingFixture(database)
try {
  const [teacher, student, anotherStudent, originB] = await Promise.all([
    fixture.staff('Synthetic teacher', 'teacher'),
    fixture.student('Synthetic learner A'),
    fixture.student('Synthetic learner B'),
    fixture.start(),
  ])
  const courseId = await fixture.course('Synthetic messaging load')
  const groupId = teacher.id
  await Promise.all([
    fixture.enroll(courseId, student.id, groupId),
    fixture.enroll(courseId, anotherStudent.id, groupId),
  ])
  const route = `history?${new URLSearchParams({ courseId, groupId })}`
  const post = async () => {
    const id = randomUUID()
    const response = await messagingRequest(fixture.origin, teacher, 'send', {
      id,
      courseId,
      groupId,
      body: 'Synthetic benchmark message',
    })
    if (!response.ok) throw new Error(`Send returned HTTP ${response.status}`)
    const { message } = sendResponse.parse(await response.json())
    if (message.id !== id || !message.mine) throw new Error('Send acknowledged a different message')
    return message
  }
  let cursor = (await post()).sequence
  const loads = []
  for (const readers of [1, 16, 48, 96]) {
    const sendTimes: number[] = []
    const deliveryTimes: number[] = []
    const bodyBytes: number[] = []
    for (let iteration = 0; iteration < 10; iteration++) {
      let began = 0
      const polls = Array.from({ length: readers }, async (_, reader) => {
        const actor = reader % 2 ? student : anotherStudent
        const response = await messagingRequest(originB, actor, `${route}&after=${cursor}&wait=1`)
        if (!response.ok) throw new Error(`Poll returned HTTP ${response.status}`)
        const body = await response.text()
        const delivered = performance.now() - began
        const page = messagePage.parse(JSON.parse(body))
        if (!began || page.messages.length !== 1 || page.messages[0].mine)
          throw new Error('Poll did not return one newly sent message')
        return { id: page.messages[0].id, delivered, bytes: Buffer.byteLength(body) }
      })
      const results = Promise.all(polls)
      // Observe rejections even before the sender starts.
      void results.catch(() => {})
      await delay(250)
      began = performance.now()
      const sent = await post()
      const acknowledged = performance.now() - began
      const received = await results
      if (received.some(({ id }) => id !== sent.id)) throw new Error('Wrong poll delivery')
      cursor = sent.sequence
      if (iteration === 0) continue
      sendTimes.push(acknowledged)
      deliveryTimes.push(...received.map(({ delivered }) => delivered))
      bodyBytes.push(...received.map(({ bytes }) => bytes))
    }
    loads.push({
      concurrentPolls: readers,
      send: distribution(sendTimes),
      crossInstanceDelivery: distribution(deliveryTimes),
      averageResponseBodyBytes: Math.round(
        bodyBytes.reduce((sum, size) => sum + size, 0) / bodyBytes.length,
      ),
    })
  }
  const disconnectedCursor = cursor
  const backlog = await Promise.all(Array.from({ length: 60 }, post))
  const expected = new Set(backlog.map(({ id }) => id))
  const beganCatchup = performance.now()
  let pages = 0
  do {
    const response = await messagingRequest(originB, student, `${route}&after=${cursor}`)
    if (!response.ok) throw new Error(`Catch-up returned HTTP ${response.status}`)
    const page = messagePage.parse(await response.json())
    pages++
    for (const message of page.messages) {
      if (message.sequence <= cursor || !expected.delete(message.id))
        throw new Error('Catch-up returned an unexpected message or an out-of-order cursor')
      cursor = message.sequence
    }
    if (!page.hasMore) break
  } while (pages < 10)
  if (expected.size || cursor <= disconnectedCursor) throw new Error('Catch-up lost messages')
  const report = {
    protocol: 'wartaq-messaging-v1',
    label,
    loads,
    reconnect: {
      messages: backlog.length,
      pages,
      totalMs: Math.round(performance.now() - beganCatchup),
    },
  }
  await mkdir('.artifacts/performance', { recursive: true })
  const json = JSON.stringify(report, null, 2)
  await writeFile(`.artifacts/performance/${label}-messaging.json`, `${json}\n`, { flag: 'wx' })
  console.log(json)
} finally {
  await fixture.close()
}
