import path from 'node:path'

import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import { FixtureSandbox } from '../../testing/fixture-sandbox.js'
import { ParseProjectOutput } from '../../commands/debug/parse-project.js'

/**
 * Loading a project lists the exports of the files on each construct's call
 * stack, not just those of the check files. The fixture declares constructs
 * in modules the check glob does not match: through a barrel, through a
 * helper whose caller exports the result, and in ES and CommonJS modules
 * that jiti (a TypeScript check file's import) and Node's own loader (a .mjs
 * or .cjs check file's import) evaluate.
 */

// Each parse spawns the packed CLI, parses and bundles the fixture.
const PARSE_TIMEOUT = 180_000

describe('parseProject() construct exports', () => {
  let fixt: FixtureSandbox
  let output: ParseProjectOutput
  let stderr: string

  beforeAll(async () => {
    fixt = await FixtureSandbox.create({
      source: path.join(__dirname, 'project-parser-fixtures', 'construct-exports-project'),
    })
    const result = await fixt.run('pnpm', ['checkly', 'debug', 'parse-project']).catch(err => err)
    if (result.exitCode !== 0) {
      // eslint-disable-next-line no-console
      console.error('stderr', result.stderr)
    }
    expect(result.exitCode).toBe(0)
    output = JSON.parse(result.stdout)
    stderr = result.stderr
    // A failed parse still exits 0, with the error in the output instead.
    expect((output as { errors?: unknown }).errors).toBeUndefined()
  }, PARSE_TIMEOUT)

  afterAll(async () => {
    await fixt?.destroy()
  })

  /** Each `file#exportName` the construct is exported by, in listed order. */
  function exportsOf (logicalId: string): string[] {
    return (output.constructExports ?? [])
      .filter(e => e.logicalId === logicalId)
      .map(e => `${e.file}#${e.exportName}`)
  }

  it('evaluates no module twice', () => {
    // A module declaring constructs would declare them again.
    expect(output.diagnostics).toEqual({ fatal: false, benign: true, observations: [] })
    // One without any would only run its code again.
    expect(stderr.match(/evaluated src\/shared\/index\.ts/g)).toHaveLength(1)
  })

  it('lists the declaring module, then a barrel re-exporting it, then the check file', () => {
    const ops = exportsOf('ops')
    expect(ops[0]).toBe('src/shared/alerts.ts#ops')
    // The barrel's own export order is up to the loader.
    expect(ops.slice(1, 3).sort()).toEqual(['src/shared/index.ts#ops', 'src/shared/index.ts#opsChannel'])
    expect(ops.slice(3)).toEqual(['src/a.check.ts#checkOps'])

    expect(exportsOf('shared-group')).toEqual(['src/shared/alerts.ts#group', 'src/shared/index.ts#group'])
  })

  it('lists the export by the caller of a helper that created the construct', () => {
    expect(exportsOf('storefront')).toEqual(['src/lib/groups.ts#storefront'])
  })

  it('lists the exports of ES modules, whichever loader evaluated them', () => {
    expect(exportsOf('sms')).toEqual(['src/native/sms.mjs#sms'])
    expect(exportsOf('chat')).toEqual(['src/native/chat.js#chat'])
    expect(exportsOf('pager')).toEqual(['src/native/pager.mjs#pager'])
  })

  it('lists the exports of CommonJS modules, whichever loader evaluated them', () => {
    expect(exportsOf('webhook')).toEqual(['src/native/webhook.cjs#webhook'])
    // Node's ESM view of a CommonJS module adds `default` and
    // `module.exports`, which name the whole module.
    expect(exportsOf('voice').filter(e => !/#(default|module\.exports)$/.test(e)))
      .toEqual(['src/native/voice.cjs#voice'])
  })

  it('lists a module whose exports are a construct as exporting it as default only', () => {
    expect(exportsOf('whole')).toEqual(['src/native/whole.cjs#default'])
    expect(exportsOf('whole-extra')).toEqual([])
    // jiti hands back a check file's exports wrapped in a Proxy.
    expect(exportsOf('cjs-ts')).toEqual(['src/cjs-ts.check.ts#default'])
  })

  it('binds a default import to the construct exported by default', () => {
    expect(exportsOf('ts-default')).toEqual(['src/shared/default-alert.ts#default'])
    // The check subscribes to the constructs its default imports bound.
    const subscribed = (output.payload?.resources ?? [])
      .filter(r => r.type === 'alert-channel-subscription')
      .map(r => r.payload as { checkId: unknown, alertChannelId: unknown })
      .filter(p => JSON.stringify(p.checkId) === JSON.stringify({ ref: 'a' }))
      .map(p => JSON.stringify(p.alertChannelId))
    for (const logicalId of ['whole', 'esm-default', 'ts-default']) {
      expect(subscribed).toContain(JSON.stringify({ ref: logicalId }))
    }
  })

  it('lists the default export of ES modules but not of CommonJS source (.cjs, .cts) setting exports.default', () => {
    expect(exportsOf('esm-default')).toEqual(['src/plain/esm.js#default'])
    expect(exportsOf('transpiled')).toEqual([])
    expect(exportsOf('typed')).toEqual([])
    // A non-enumerable `default`, which the check file still loads with.
    expect(exportsOf('hidden')).toEqual([])
  })
})
