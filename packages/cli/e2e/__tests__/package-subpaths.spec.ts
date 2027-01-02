import path from 'node:path'

import * as uuid from 'uuid'
import { afterEach, describe, expect, it } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { runCheckly } from '../run-checkly'

describe('parts of supported packages', () => {
  let fixt: FixtureSandbox

  afterEach(async () => {
    await fixt?.destroy()
  })

  it('Should run checks that import them in every runtime that has them', async () => {
    fixt = await FixtureSandbox.create({
      source: path.join(__dirname, 'fixtures', 'package-subpaths-project'),
      template: 'playwright',
    })
    const { stdout } = await runCheckly(fixt, ['test', '--reporter=list'], {
      timeout: 170_000,
      env: { PROJECT_LOGICAL_ID: `package-subpaths-project-${uuid.v4()}` },
    })
    expect(stdout).toContain('6 passed, 6 total')
  }, 180_000)
})
