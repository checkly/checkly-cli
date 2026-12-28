import fs from 'node:fs'
import path from 'node:path'

import * as uuid from 'uuid'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { checklyEnv } from '../run-checkly'

describe('test --reporter json', () => {
  let fixt: FixtureSandbox

  beforeAll(async () => {
    fixt = await FixtureSandbox.create({
      source: path.join(__dirname, 'fixtures', 'json-report-project'),
      template: 'playwright',
    })
  }, 180_000)

  afterAll(async () => {
    await fixt?.destroy()
  })

  it('Should say why each check failed', async () => {
    await expect(fixt.run('pnpm', ['checkly', 'test', '--reporter=json', '--record'], {
      timeout: 140_000,
      env: checklyEnv({ env: { PROJECT_LOGICAL_ID: `json-report-project-${uuid.v4()}` } }),
    })).rejects.toMatchObject({ exitCode: 1 })

    const json = fs.readFileSync(path.join(fixt.root, 'checkly-json-report.json'), 'utf8')
    // The report of a real run, for whoever reads the CI log.
    // eslint-disable-next-line no-console
    console.log(json)
    const report = JSON.parse(json)
    const checks = Object.fromEntries(report.checks.map((check: any) => [check.name, check]))

    for (const check of report.checks) {
      expect(check.testSessionResultId, check.name).toEqual(expect.any(String))
      expect(check.link, check.name).toContain(check.testSessionResultId)
    }

    expect(checks['Passing']).toMatchObject({ result: 'Pass', errors: [], failedAssertions: [] })

    expect(checks['Failed assertions']).toMatchObject({
      result: 'Fail',
      errors: [],
      failedAssertions: [
        { source: 'STATUS_CODE', comparison: 'EQUALS', target: '201', actual: 200, error: expect.any(String) },
        { source: 'TEXT_BODY', comparison: 'CONTAINS', actual: expect.any(String), error: expect.any(String) },
      ],
    })
    expect(json).not.toContain('e2e-secret-that-must-stay-out')

    expect(checks['Error status']).toMatchObject({
      result: 'Fail',
      errors: [{ message: 'Response status code was 404.' }],
      failedAssertions: [],
    })
    expect(checks['Request error']).toMatchObject({
      result: 'Fail',
      errors: [{ message: expect.stringContaining('does-not-exist.checklyhq.com') }],
      failedAssertions: [],
    })
    expect(checks['Too slow']).toMatchObject({
      result: 'Fail',
      errors: [{ message: expect.stringMatching(/^Response time was \d+ms \(maximum: 1ms\)\.$/) }],
    })
    expect(checks['Connection refused']).toMatchObject({
      result: 'Fail',
      errors: [{ message: expect.stringContaining('"127.0.0.1:12345" was refused') }],
    })
    expect(checks['Script error']).toMatchObject({
      result: 'Fail',
      errors: [{ message: expect.stringContaining('Failing on purpose') }],
    })
  }, 150_000)
})
