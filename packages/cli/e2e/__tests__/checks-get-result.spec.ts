import path from 'node:path'

import axios from 'axios'
import config from 'config'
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
    return (await runCheckly(fixt, args, { env })).stdout
  }

  // Runs the slow check and cancels it. A cancel only reaches a run that has started, so it is repeated.
  async function runCancelled (): Promise<void> {
    const args = ['checks', 'run', '--tags', `${env.EXECUTION_ID}-cancelled`, '--detach', '--output', 'json']
    const { stdout } = await runCheckly(fixt, args, { env, timeout: 60_000 })
    const { checkSessionId } = JSON.parse(stdout).sessions[0]
    const api = axios.create({
      baseURL: config.get<string>('baseURL'),
      headers: {
        'x-checkly-account': config.get<string>('accountId'),
        'Authorization': `Bearer ${config.get<string>('apiKey')}`,
      },
    })
    while (true) {
      const { data: session } = await api.get(`/v2/check-sessions/${checkSessionId}`)
      if (session.stoppedAt) {
        expect(session.status).toBe('CANCELLED')
        results.set('playwright-cancelled', session.results[0])
        return
      }
      if (session.status === 'PROGRESS') await api.post(`/v1/check-sessions/${checkSessionId}/cancel`, {})
      await new Promise(resolve => setTimeout(resolve, 5_000))
    }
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
      runCancelled(),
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
    expect(stdout).toMatch(/✖ JSON body property "\$\.length" equals target "0"\. Expected \d+ to be equal to 0/)
  })

  it.each(['detail', 'md'])('names the status in the words of Checkly (%s)', async output => {
    const status = (label: string) => output === 'md' ? `| Status | ${label} |` : new RegExp(`Status:\\s+${label}\\n`)
    for (const [name, label] of [['api-assertion', 'failed'], ['playwright-cancelled', 'cancelled']]) {
      expect(await checkResult(name, output)).toMatch(status(label))
      const args = ['checks', 'get', results.get(name)!.checkId, '--output', output]
      const { stdout } = await runCheckly(fixt, args, { env })
      expect(stdout.slice(stdout.search(/recent results/i))).toContain(label)
    }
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

  it.each(['detail', 'md'])('shows the error of the other check types (%s)', async output => {
    expect(await checkResult('browser-check', output)).toContain('Expected: "Welcome"')
    expect(await checkResult('multi-step-check', output)).toContain('Expected: 201')
    expect(await checkResult('traceroute-assertion', output)).toMatch(/✖ HOP_COUNT is less than target "1"\. Received: \d+/)
    expect(await checkResult('ssl-assertion', output)).toMatch(/✖ .* is greater than target "5000"\. Received: \d+/)
    expect(await checkResult('grpc-refused', output)).toContain('connection refused')
  })

  it.each([
    ['TCP', 'tcp-refused', 'ECONNREFUSED'],
    ['DNS', 'dns-assertion', 'NXDOMAIN'],
    ['ICMP', 'icmp-unreachable', '192.0.2.1'],
  ])('points to the error of a %s monitor, whose result has no reason', async (type, name, error) => {
    const stdout = await checkResult(name, 'detail')
    const [, checkId, errorGroupId] = stdout.match(/checkly checks get (\S+) --error-group (\S+)/)!
    const args = ['checks', 'get', checkId, '--error-group', errorGroupId]
    const errorGroup = await runCheckly(fixt, args, { env })
    // eslint-disable-next-line no-console
    console.log(`<<<${name} group\n${errorGroup.stdout}\n>>>`)
    expect(errorGroup.stdout).toContain(error)
  })

  // Temporary, to collect real outputs for the pull request.
  it('prints every result', async () => {
    for (const name of [...results.keys()].sort()) {
      const { checkId, checkResultId } = results.get(name)!
      for (const output of ['detail', 'md']) {
        const args = ['checks', 'get', checkId, '--result', checkResultId, '--output', output]
        const { stdout } = await runCheckly(fixt, args, { env, reject: false } as any)
        // eslint-disable-next-line no-console
        console.log(`<<<${name} ${output}\n${stdout.slice(0, 7000)}\n>>>`)
      }
    }
  }, 240_000)

  it('shows the reasons for test session results too', async () => {
    const get = ['test-sessions', 'get', testSessionId]
    const { stdout } = await runCheckly(fixt, [...get, '--output', 'json'], { env })
    const testResult = async (name: string) => {
      const { testSessionResultId } = JSON.parse(stdout).results.find((result: any) => result.name === name)
      return (await runCheckly(fixt, [...get, '--result', testSessionResultId], { env })).stdout
    }

    expect(await testResult('api-assertion')).toContain('✖ status code equals target "201". Received: 200.')
    expect(await testResult('playwright-suite')).toContain('Expected: 3')
    expect(await testResult('url-assertion')).toMatch(/--error-group \S+/)
  })
})
