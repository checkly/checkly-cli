import http from 'node:http'
import type { AddressInfo } from 'node:net'

import config from 'config'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { runCheckly } from '../run-checkly'

const PLACEHOLDER_KEY = 'cu_not_a_real_key'

interface ReadOnlyGateway {
  url: string
  /** The writes the CLI tried, none of which reached Checkly. */
  refused: string[]
  /** The checks Checkly listed. */
  listed: { activated: boolean, checkType: string }[]
  close: () => Promise<void>
}

/**
 * Passes reads on to Checkly and refuses everything else. The test account is
 * shared and `checks run` starts real monitoring runs, which use quota and can
 * alert people, so no run may ever start from here. The CLI gets a placeholder
 * key that only this gateway swaps for the real one: a CLI that went around the
 * gateway could not authenticate.
 */
async function startReadOnlyGateway (): Promise<ReadOnlyGateway> {
  const refused: string[] = []
  const listed: ReadOnlyGateway['listed'] = []

  const forward = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const target = new URL(req.url ?? '/', config.get<string>('baseURL'))
    if (req.method !== 'GET') {
      refused.push(`${req.method} ${target.pathname}`)
      res.writeHead(403, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ statusCode: 403, error: 'Forbidden', message: 'Refused by the test gateway' }))
      return
    }

    const response = await fetch(target, {
      headers: {
        'authorization': `Bearer ${config.get<string>('apiKey')}`,
        'x-checkly-account': config.get<string>('accountId'),
        'x-checkly-cli-version': String(req.headers['x-checkly-cli-version']),
      },
    })
    const body = await response.text()
    if (target.pathname === '/v1/checks' && response.ok) {
      listed.push(...JSON.parse(body))
    }
    const contentRange = response.headers.get('content-range')
    res.writeHead(response.status, {
      'content-type': 'application/json',
      ...contentRange ? { 'content-range': contentRange } : {},
    })
    res.end(body)
  }

  const server = http.createServer((req, res) => {
    forward(req, res).catch(() => {
      res.writeHead(502)
      res.end()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    refused,
    listed,
    close: () => new Promise(resolve => {
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}

describe('checkly checks run without a selection', { timeout: 60_000 }, () => {
  const TRIGGER = 'POST /v2/check-sessions/trigger'
  let fixt: FixtureSandbox
  let gateway: ReadOnlyGateway

  beforeAll(async () => {
    fixt = await FixtureSandbox.create({})
    gateway = await startReadOnlyGateway()
  }, 180_000)

  beforeEach(() => {
    gateway.refused.length = 0
    gateway.listed.length = 0
  })

  afterAll(async () => {
    await gateway?.close()
    await fixt?.destroy()
  })

  function run (mode: 'interactive' | 'agent' | 'ci', args: string[] = [], promptsInjection?: boolean[]) {
    return runCheckly(fixt, ['checks', 'run', ...args], {
      apiKey: PLACEHOLDER_KEY,
      promptsInjection,
      reject: false,
      env: { CHECKLY_ENV: 'local', CHECKLY_API_URL: gateway.url, CHECKLY_CLI_MODE: mode },
    })
  }

  function runnable () {
    return gateway.listed
      .filter(({ activated, checkType }) => activated && !['HEARTBEAT', 'AGENTIC'].includes(checkType))
      .length
  }

  it('stops an agent and names the number of checks', async () => {
    const { exitCode, stdout } = await run('agent')

    expect(gateway.refused).toEqual([])
    expect(exitCode).toBe(3)
    expect(runnable()).toBeGreaterThan(1)
    const envelope = JSON.parse(stdout)
    expect(envelope.status).toBe('confirmation_required')
    expect(envelope.changes[0]).toContain(`Run all ${runnable()} active checks in account `)
    expect(envelope.confirmCommand).toBe('npx checkly checks run --force')
  })

  it('runs nothing when a person answers no', async () => {
    const { exitCode, stdout, stderr } = await run('interactive', [], [false])

    expect(gateway.refused).toEqual([])
    expect(exitCode).toBe(0)
    expect(stdout.trim()).toBe('')
    expect(stderr).toContain(`Run all ${runnable()} active checks in account `)
  })

  it('goes ahead without asking with --force', async () => {
    await run('agent', ['--force'])

    expect(gateway.refused).toEqual([TRIGGER])
  })

  it('goes ahead without asking in CI', async () => {
    await run('ci')

    expect(gateway.refused).toEqual([TRIGGER])
  })
})
