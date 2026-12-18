import { parseArgs } from 'node:util'
import { createAgent, type AgentModel } from '../telegram/runtime/agent'
import { labCases, syntheticAccess, type LabCase } from './agent-lab-fixtures'

export async function runLabCase(fixture: LabCase) {
  const calls: string[] = []
  let modelCalls = 0
  const model: AgentModel | undefined =
    fixture.plan === undefined ? undefined : async () => fixture.plan
  const run = createAgent(
    model &&
      (async (...args) => {
        modelCalls++
        return model(...args)
      }),
  )
  const result = await run({
    question: fixture.question,
    lang: fixture.lang ?? 'en',
    access: syntheticAccess(fixture.role ?? 'guest', fixture.data ?? 'normal', calls),
  })
  const ok =
    result.source === fixture.expected &&
    (!fixture.includes || result.text.includes(fixture.includes)) &&
    calls.join() === (fixture.calls ?? []).join()
  return { ...result, calls, modelCalls, ok }
}

if (import.meta.main) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: 'boolean' },
      ar: { type: 'boolean' },
      role: { type: 'string', default: 'guest' },
    },
  })
  const role = values.role
  if (role !== 'guest' && role !== 'student' && role !== 'staff')
    throw new Error('Choose --role guest, student or staff.')
  if (positionals.length > 0) {
    const calls: string[] = []
    const result = await createAgent()({
      question: positionals.join(' '),
      lang: values.ar ? 'ar' : 'en',
      access: syntheticAccess(role, 'normal', calls),
    })
    console.info(values.json ? JSON.stringify({ ...result, calls }) : result.text)
  } else {
    let passed = 0
    for (const fixture of labCases) {
      const result = await runLabCase(fixture)
      if (result.ok) passed++
      console.info(
        values.json
          ? JSON.stringify({ id: fixture.id, question: fixture.question, ...result })
          : `${result.ok ? 'PASS' : 'FAIL'} ${fixture.id} (${result.source}${result.reason ? `, ${result.reason}` : ''})${!result.ok ? `: ${result.text}` : ''}`,
      )
    }
    const report = values.json ? console.error : console.info
    report(`${passed}/${labCases.length} cases passed.`)
    if (passed !== labCases.length) process.exitCode = 1
  }
}
