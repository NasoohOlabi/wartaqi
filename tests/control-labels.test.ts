import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it } from 'vitest-runner'

it('requires accessible names for empty or icon-only buttons and standalone fields', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wartaqi-control-labels-'))
  try {
    const file = join(dir, 'controls.tsx')
    writeFileSync(
      file,
      `import { X as Close } from 'lucide-react'
import * as Icons from 'lucide-react'
import { Button, Toggle } from './control-components'
export const Controls = ({ open }) => <>
  <button><Close aria-hidden="true" /></button>
  <Button><span><Icons.Plus /></span></Button>
  <button>{open ? <Close /> : <Icons.Plus />}</button>
  <button />
  <Toggle aria-label=" "><Close /></Toggle>
  <input />
  <textarea placeholder="Message" />
  <select />
  <button aria-label="Close"><Close /></button>
  <button><Close /> Close</button>
  <button><span><bdi>{'Samira'}</bdi></span></button>
  <label>Name<input /></label>
  <label htmlFor="phone">Phone</label><input id={'phone'} />
  <input id="separate" /><label htmlFor="separate">Other field</label>
  <input type="hidden" />
  <input hidden type="file" />
  <textarea aria-labelledby="message-label" />
</>`,
    )
    const result = spawnSync(
      process.execPath,
      [
        'node_modules/oxlint/bin/oxlint',
        '--config',
        resolve('.oxlintrc.json'),
        '--no-ignore',
        '--format',
        'json',
        file,
      ],
      { encoding: 'utf8' },
    )
    expect(result.status, result.stderr).toBe(1)
    const { diagnostics } = JSON.parse(result.stdout) as {
      diagnostics: { code: string; labels: { span: { line: number } }[] }[]
    }
    expect(diagnostics.map(({ code }) => code)).toEqual(Array(8).fill('wartaqi(control-labels)'))
    expect(diagnostics.map(({ labels }) => labels[0].span.line).sort((a, b) => a - b)).toEqual([
      5, 6, 7, 8, 9, 10, 11, 12,
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
