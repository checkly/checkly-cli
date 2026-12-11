import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { JitiFileLoader } from '../jiti.js'

// `loadedFile` relies on jiti internals: it keeps the modules it evaluates in
// Node's global `require.cache`, under the file name its stack frames report.
// A failure after a jiti upgrade means that layout changed, not flakiness.
//
// The ES module case reads Node's ESM cache through `import()`, which vitest
// intercepts; project-parser-construct-exports.spec.ts covers it with the
// packed CLI.
describe('JitiFileLoader.loadedFile', () => {
  let dir: string
  const evaluations = () => (globalThis as { loadedFileEvaluations?: string[] }).loadedFileEvaluations ?? []

  beforeAll(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jiti-loaded-file-')))
    fs.writeFileSync(path.join(dir, 'package.json'), '{ "type": "module" }')
    const module = (name: string, body: string) => fs.writeFileSync(path.join(dir, name), [
      `const g = globalThis as { loadedFileEvaluations?: string[] }`,
      `;(g.loadedFileEvaluations ??= []).push(${JSON.stringify(name)})`,
      body,
    ].join('\n'))
    module('alerts.ts', `export const ops = { name: 'ops' }`)
    // Imported with a .js specifier, which jiti resolves differently from
    // an absolute path.
    module('main.ts', `export { ops } from './alerts.js'`)
    module('unloaded.ts', `export const unused = 1`)
  })

  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('reads a module jiti evaluated from its cache, and never evaluates one', async () => {
    const loader = new JitiFileLoader()
    const main = await loader.loadFile<Record<string, unknown>>(path.join(dir, 'main.ts'))

    const alerts = await loader.loadedFile<Record<string, unknown>>(path.join(dir, 'alerts.ts'))
    expect(alerts?.ops).toBe(main.ops)

    expect(await loader.loadedFile(path.join(dir, 'unloaded.ts'))).toBeUndefined()
    expect(evaluations()).toEqual(['alerts.ts', 'main.ts'])
  })
})
