import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FixtureSandbox } from '../../testing/fixture-sandbox.js'

const execFileAsync = promisify(execFile)

// Larger than a pipe buffer.
const json = JSON.stringify({ message: 'x'.repeat(1_000_000) })

describe('checkly api with a large error response', () => {
  let sandbox: FixtureSandbox
  const server = createServer((_request, response) => {
    response.writeHead(500, { 'content-type': 'application/json' }).end(json)
  })

  beforeAll(async () => {
    sandbox = await FixtureSandbox.create({})
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await sandbox.destroy()
  })

  it('writes all of it to a pipe before exiting with code 1', async () => {
    const result = await execFileAsync(
      process.execPath,
      [sandbox.abspath('node_modules/checkly/bin/run.cjs'), 'api', '/large'],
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
    ).catch(error => error)
    expect(result.code).toBe(1)
    expect(result.stdout).toHaveLength(json.length + 1)
    expect(JSON.parse(result.stdout)).toEqual(JSON.parse(json))
  })
})
