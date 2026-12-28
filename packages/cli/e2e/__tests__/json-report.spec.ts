import fs from 'node:fs'
import path from 'node:path'

import * as uuid from 'uuid'
import { afterEach, describe, expect, it } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { checklyEnv } from '../run-checkly'

// Runs a command that has to fail with a failed check, and reads the report it wrote.
async function runFailing (fixt: FixtureSandbox, args: string[], env?: Record<string, string>) {
  const result = await fixt.run('pnpm', ['checkly', ...args], { timeout: 170_000, env: checklyEnv({ env }) })
    .catch(err => err)
  const file = path.join(fixt.root, 'checkly-json-report.json')
  if (!fs.existsSync(file)) {
    throw new Error(`No report was written.\n${result.stderr}\n${result.stdout}`)
  }
  expect(result.exitCode).toBe(1)
  const json = fs.readFileSync(file, 'utf8')
  // The report of a real run, for whoever reads the CI log.
  // eslint-disable-next-line no-console
  console.log(json)
  return { json, checks: JSON.parse(json).checks as any[] }
}

describe('--reporter json', () => {
  let fixt: FixtureSandbox

  afterEach(async () => {
    await fixt?.destroy()
  })

  it('Should say why each check failed', async () => {
    fixt = await FixtureSandbox.create({
      source: path.join(__dirname, 'fixtures', 'json-report-project'),
      template: 'playwright',
    })
    const { json, checks } = await runFailing(fixt, ['test', '--reporter=json', '--record'], {
      PROJECT_LOGICAL_ID: `json-report-project-${uuid.v4()}`,
    })

    for (const check of checks) {
      expect(check.testSessionResultId, check.name).toEqual(expect.any(String))
      expect(check.link, check.name).toContain(check.testSessionResultId)
    }
    expect(json).not.toContain('e2e-secret-that-must-stay-out')

    const reasons = Object.fromEntries(checks.map(({ name, result, errors, failedAssertions }) =>
      [name, { result, errors, failedAssertions }]))
    const failsWith = (message: unknown) => ({ result: 'Fail', errors: [{ message }], failedAssertions: [] })
    expect(reasons).toEqual({
      'Passing': { result: 'Pass', errors: [], failedAssertions: [] },
      'Failed assertions': {
        result: 'Fail',
        errors: [],
        failedAssertions: [
          {
            source: 'STATUS_CODE',
            property: null,
            regex: null,
            comparison: 'EQUALS',
            target: '201',
            actual: 200,
            error: expect.any(String),
          },
          expect.objectContaining({
            source: 'TEXT_BODY',
            comparison: 'CONTAINS',
            target: 'not in the response',
            actual: expect.any(String),
            error: expect.any(String),
          }),
        ],
      },
      'Error status': failsWith('Response status code was 404.'),
      'Request error': failsWith(expect.stringMatching(/does-not-exist\.checklyhq\.com\/\*+"/)),
      'Too slow': failsWith(expect.stringMatching(/^Response time was \d+ms \(maximum: 1ms\)\.$/)),
      'Connection refused': failsWith(expect.stringMatching(/refused.*127\.0\.0\.1:12345/i)),
      'Script error': failsWith(expect.stringContaining('Failing on purpose')),
    })
  }, 180_000)

  it('Should name the failed test of a Playwright check suite', async () => {
    fixt = await FixtureSandbox.create({
      source: path.join(__dirname, 'fixtures', 'test-pwt-native'),
      template: 'playwright-1.53',
    })
    // No test can finish in a millisecond.
    const { checks } = await runFailing(fixt, [
      'pw-test', '--reporter=json', '--', '--grep', '@TAG-B', '--timeout=1',
    ])

    expect(checks).toHaveLength(1)
    expect(checks[0].errors[0]).toEqual({
      message: expect.stringContaining('timeout of 1ms exceeded'),
      testTitle: expect.stringContaining('@TAG-B'),
      testFile: expect.stringContaining('.test.ts'),
      projectName: expect.any(String),
    })
  }, 180_000)
})
