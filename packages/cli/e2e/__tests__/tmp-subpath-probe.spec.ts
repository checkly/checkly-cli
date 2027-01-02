import fs from 'node:fs'
import path from 'node:path'

import * as uuid from 'uuid'
import { expect, it } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { runCheckly } from '../run-checkly'

// Temporary: shows in the CI log what the runtimes really load. Removed before review.
it('probe', async () => {
  const fixt = await FixtureSandbox.create({
    source: path.join(__dirname, 'fixtures', 'tmp-subpath-probe-project'),
    template: 'playwright',
  })
  const result = await runCheckly(fixt, [
    'test', '--reporter=json', '--record', '--no-verify-runtime-dependencies',
  ], {
    timeout: 170_000,
    env: { PROJECT_LOGICAL_ID: `tmp-subpath-probe-${uuid.v4()}` },
  }).catch(err => err)
  const report = JSON.parse(fs.readFileSync(path.join(fixt.root, 'checkly-json-report.json'), 'utf8'))
  for (const { name, errors } of report.checks) {
    // eslint-disable-next-line no-console
    console.log(name, errors?.[0]?.message)
  }
  expect(result.exitCode).toBe(1)
  await fixt.destroy()
}, 180_000)
