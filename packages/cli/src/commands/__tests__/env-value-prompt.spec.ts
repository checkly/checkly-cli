import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { text } from 'node:stream/consumers'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { FixtureSandbox } from '../../testing/fixture-sandbox.js'

type When = 'at once' | 'when asked'

const QUESTION = 'What is the value of FOO?'

describe('env add and env update without a value argument', { timeout: 30_000 }, () => {
  let sandbox: FixtureSandbox
  const requests: Array<{ method?: string, value: unknown }> = []
  const server = createServer((request, response) => {
    void text(request).then(body => {
      requests.push({ method: request.method, value: JSON.parse(body).value })
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    })
  })

  beforeAll(async () => {
    sandbox = await FixtureSandbox.create({})
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  })

  beforeEach(() => {
    requests.length = 0
  })

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await sandbox.destroy()
  })

  async function run (action: string, stdin: string, when: When) {
    const child = spawn(
      process.execPath,
      [sandbox.abspath('node_modules/checkly/bin/run.cjs'), 'env', action, 'FOO'],
      {
        cwd: sandbox.root,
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
    if (when === 'at once') {
      child.stdin.end(stdin)
    } else {
      let shown = ''
      child.stderr.on('data', chunk => {
        const asked = shown.includes(QUESTION)
        shown += chunk
        if (!asked && shown.includes(QUESTION)) {
          child.stdin.end(stdin)
        }
      })
    }
    const [stdout, stderr, [code]] = await Promise.all([text(child.stdout), text(child.stderr), once(child, 'close')])
    return { stdout, stderr, code }
  }

  // oclif takes a value that is piped in at once. A later one answers the
  // question, which needs a newline, so a bare 'secret' does not.
  it.each<[string, string, When]>([
    ['add', '', 'at once'],
    ['add', '', 'when asked'],
    ['add', 'secret', 'when asked'],
    ['update', '', 'at once'],
  ])('env %s fails when stdin gives %j and ends %s', async (action, stdin, when) => {
    const { stdout, stderr, code } = await run(action, stdin, when)
    expect(code).toBe(2)
    expect(stdout).toBe('')
    expect(stderr).toContain('No value received for "FOO"')
    expect(requests).toEqual([])
  })

  it.each<[string, string, string, When]>([
    ['add', 'POST', 'secret\n', 'at once'],
    ['add', 'POST', 'secret', 'at once'],
    ['add', 'POST', 'secret\n', 'when asked'],
    ['update', 'PUT', 'secret\n', 'at once'],
    ['update', 'PUT', 'secret', 'at once'],
  ])('env %s (%s) takes a piped value %j %s', async (action, method, stdin, when) => {
    const { code } = await run(action, stdin, when)
    expect(code).toBe(0)
    expect(requests).toEqual([{ method, value: 'secret' }])
  })
})
