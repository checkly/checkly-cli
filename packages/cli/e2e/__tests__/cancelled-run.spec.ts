import path from 'node:path'

import axios from 'axios'
import config from 'config'
import { execa } from 'execa'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { checklyEnv } from '../run-checkly'

// A session that is cancelled from outside the command leaves its check without a result, in the
// same shape that the API gives a check that Checkly could not run: cancelled, and not failed.
describe('a run that is cancelled from outside the command', () => {
  let fixt: FixtureSandbox

  beforeAll(async () => {
    fixt = await FixtureSandbox.create({
      source: path.join(__dirname, 'fixtures', 'cancelled-run-project'),
      template: 'playwright-1.53',
    })
  }, 180_000)

  afterAll(async () => {
    await fixt?.destroy()
  })

  async function runAndCancel (args: string[]) {
    const command = execa('pnpm', ['checkly', ...args, '--record', '--reporter', 'ci'], {
      cwd: fixt.root,
      extendEnv: false,
      reject: false,
      timeout: 200_000,
      env: {
        // See FixtureSandbox.run().
        pnpm_config_verify_deps_before_run: 'false',
        // The API reports cancelled checks as failed to a CLI older than 8.0.0.
        ...checklyEnv({ cliVersion: '10.15.2' }),
      },
    })
    let output = ''
    for (const stream of [command.stdout, command.stderr]) {
      stream.on('data', chunk => {
        output += chunk
      })
    }

    let finished = false
    const result = command.finally(() => {
      finished = true
    })

    const api = axios.create({
      baseURL: config.get<string>('baseURL'),
      headers: {
        'x-checkly-account': config.get<string>('accountId'),
        'Authorization': `Bearer ${config.get<string>('apiKey')}`,
      },
    })
    // A cancel only reaches a run that has started, so it is repeated.
    while (!finished) {
      const testSessionId = output.match(/Test session ID: (\S+)/)?.[1]
      if (testSessionId) {
        await api.post(`/v1/test-sessions/${testSessionId}/cancel`, {}).catch(err => {
          // The session can end between two requests.
          if (!err.response) throw err
        })
      }
      await Promise.race([result, new Promise(resolve => setTimeout(resolve, 5_000))])
    }
    return await result
  }

  it.each(['test', 'pw-test'])('makes %s exit 1', async command => {
    const { exitCode, stdout, stderr } = await runAndCancel([command])
    expect(stdout).toContain('1 cancelled, 1 total')
    expect(exitCode).toBe(1)
    expect(stderr).toContain('1 check was cancelled or could not run in Checkly.')
  }, 210_000)
})
