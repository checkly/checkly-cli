import path from 'node:path'

import { ExecaError } from 'execa'
import * as uuid from 'uuid'
import { describe, expect, beforeAll, afterAll, it } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { runCheckly } from '../run-checkly'

// Real results of checks that fail for different reasons: the output has to say why.
describe('failed check results', { timeout: 60_000 }, () => {
  let fixt: FixtureSandbox
  let testSessionId: string
  const results = new Map<string, { checkId: string, checkResultId: string }>()
  const env = { EXECUTION_ID: uuid.v4() }

  // The checks fail on purpose, and with them the command that runs them.
  async function runFailing (args: string[]): Promise<string> {
    try {
      return (await runCheckly(fixt, args, { env, timeout: 280_000 })).stdout
    } catch (err) {
      if (err instanceof ExecaError && err.exitCode === 1) return err.stdout as string
      throw err
    }
  }

  async function checkResult (name: string, output: string): Promise<string> {
    const { checkId, checkResultId } = results.get(name)!
    const args = ['checks', 'get', checkId, '--result', checkResultId, '--output', output]
    const { stdout } = await runCheckly(fixt, args, { env })
    show(name, stdout)
    return stdout
  }

  // Temporary, for the evidence of the pull request.
  function show (name: string, stdout: string) {
    // eslint-disable-next-line no-console
    console.log(`--- ${name}\n${stdout.replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '<id>').split('\n').map(line => line.slice(0, 160)).join('\n')}`)
  }

  beforeAll(async () => {
    fixt = await FixtureSandbox.create({
      source: path.join(__dirname, 'fixtures', 'failing-checks-project'),
      template: 'playwright-1.53',
    })
    await runCheckly(fixt, ['deploy', '--force'], { env, timeout: 120_000 })

    const [checkRun, trigger] = await Promise.all([
      runFailing(['checks', 'run', '--tags', env.EXECUTION_ID, '--output', 'json']),
      runFailing(['trigger', '--tags', env.EXECUTION_ID, '--record']),
    ])
    for (const session of JSON.parse(checkRun).sessions) {
      const result = session.results[0]
      results.set(result.name, result)
    }
    testSessionId = trigger.match(/Test session ID: (\S+)/)![1]
  }, 420_000)

  afterAll(async () => {
    try {
      await runCheckly(fixt, ['destroy', '--force'], { env, timeout: 120_000 })
    } catch {
      // cleanup best-effort
    }
    await fixt?.destroy()
  })

  it.each(['detail', 'md'])('marks the failed assertion of an API check (%s)', async output => {
    const stdout = await checkResult('api-assertion', output)
    expect(stdout).toContain('✖ status code equals target "201". Received: 200.')
    expect(stdout).toContain('✔ status code is less than target "500". Received: 200.')
    // The API has no received value for a length, only the error.
    expect(stdout).toMatch(/✖ JSON body property "\$\.length" equals target "0"\. Expected \d+ to be equal to 0\./)
  })

  it.each(['detail', 'md'])('names the status code of a URL monitor (%s)', async output => {
    expect(await checkResult('url-assertion', output))
      .toContain('HTTP 200 OK doesn\'t meet the status code assertion of the check')
    expect(await checkResult('url-not-found', output)).toContain('HTTP 404 Not Found')
  })

  it.each(['detail', 'md'])('shows the error of a Playwright check suite once (%s)', async output => {
    const stdout = await checkResult('playwright-suite', output)
    expect(stdout).toContain('failing.test.ts › cart › adds up the total [chromium] (2 times)')
    expect(stdout).toContain('Expected: 3')
    expect(stdout).toContain('Received: 2')
  })

  it('points to the error of a TCP monitor, whose result has no reason', async () => {
    const stdout = await checkResult('tcp-refused', 'detail')
    const [, checkId, errorGroupId] = stdout.match(/checkly checks get (\S+) --error-group (\S+)/)!
    const args = ['checks', 'get', checkId, '--error-group', errorGroupId]
    expect((await runCheckly(fixt, args, { env })).stdout).toContain('ECONNREFUSED')
  })

  it('shows the reasons for test session results too', async () => {
    const get = ['test-sessions', 'get', testSessionId]
    const { stdout } = await runCheckly(fixt, [...get, '--output', 'json'], { env })
    const testResult = async (name: string) => {
      const { testSessionResultId } = JSON.parse(stdout).results.find((result: any) => result.name === name)
      const { stdout } = await runCheckly(fixt, [...get, '--result', testSessionResultId], { env })
      show(`test session ${name}`, stdout)
      return stdout
    }

    expect(await testResult('api-assertion')).toContain('✖ status code equals target "201". Received: 200.')
    expect(await testResult('playwright-suite')).toContain('Expected: 3')
    expect(await testResult('url-assertion')).toMatch(/--error-group \S+/)
  })
})
