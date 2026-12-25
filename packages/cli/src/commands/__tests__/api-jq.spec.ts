import { execFile, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FixtureSandbox } from '../../testing/fixture-sandbox.js'

const execFileAsync = promisify(execFile)
const hasJq = spawnSync('jq', ['--version']).status === 0

// Larger than a pipe buffer and execFile's default 1 MiB output limit.
const json = JSON.stringify(Array.from({ length: 60_000 }, (_, id) => ({ id, name: `check ${id}` })))

describe.skipIf(!hasJq)('checkly api --jq with a large response', () => {
  let sandbox: FixtureSandbox
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' }).end(json)
  })

  beforeAll(async () => {
    sandbox = await FixtureSandbox.create({})
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await sandbox.destroy()
  })

  function run (filter: string) {
    return execFileAsync(
      process.execPath,
      [sandbox.abspath('node_modules/checkly/bin/run.cjs'), 'api', '/large', '--jq', filter],
      {
        cwd: sandbox.root,
        maxBuffer: Infinity,
        env: {
          ...process.env,
          CHECKLY_SKIP_AUTH: '1',
          CHECKLY_API_KEY: 'test-key',
          CHECKLY_ACCOUNT_ID: 'test-account',
          CHECKLY_ENV: 'local',
          CHECKLY_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          CHECKLY_E2E_CLI_VERSION: '99.0.0',
          NO_PROXY: '127.0.0.1',
          no_proxy: '127.0.0.1',
        },
      },
    )
  }

  it('passes the whole result through', async () => {
    const { stdout } = await run('.')
    expect(JSON.parse(stdout)).toEqual(JSON.parse(json))
  })

  it('reports an invalid filter', async () => {
    const result = await run('.[ bad').catch(error => error)
    expect(result).toMatchObject({ code: 1, stdout: '' })
    expect(result.stderr).toContain('jq failed:')
    expect(result.stderr).not.toContain('EPIPE')
  })
})
