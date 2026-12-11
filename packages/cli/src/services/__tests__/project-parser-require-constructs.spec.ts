import path from 'node:path'

import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import { FixtureSandbox } from '../../testing/fixture-sandbox.js'
import { ParseProjectOutput } from '../../commands/debug/parse-project.js'

/**
 * A TypeScript check file that requires `checkly/constructs` gets the
 * constructs the CLI itself loaded. jiti compiles TypeScript files, and its
 * require would compile the CLI's ES module build into a second copy whose
 * constructs belong to no project.
 */

// Each parse spawns the packed CLI, parses and bundles the fixture.
const PARSE_TIMEOUT = 180_000

describe('parseProject() with constructs required from TypeScript', () => {
  let fixt: FixtureSandbox
  let output: ParseProjectOutput

  beforeAll(async () => {
    fixt = await FixtureSandbox.create({
      source: path.join(__dirname, 'project-parser-fixtures', 'require-constructs-project'),
    })
    const result = await fixt.run('pnpm', ['checkly', 'debug', 'parse-project']).catch(err => err)
    if (result.exitCode !== 0) {
      // eslint-disable-next-line no-console
      console.error('stderr', result.stderr)
    }
    expect(result.exitCode).toBe(0)
    output = JSON.parse(result.stdout)
  }, PARSE_TIMEOUT)

  afterAll(async () => {
    await fixt?.destroy()
  })

  it('creates the constructs in the project', () => {
    // A failed parse still exits 0, with the error in the output instead.
    expect((output as { errors?: unknown }).errors).toBeUndefined()
    const logicalIds = (output.payload?.resources ?? []).map(r => r.logicalId)
    expect(logicalIds).toEqual(expect.arrayContaining(['required-alert', 'required-check']))
    expect(output.constructExports).toEqual(expect.arrayContaining([
      expect.objectContaining({ logicalId: 'required-alert', exportName: 'alert' }),
    ]))
  })
})
