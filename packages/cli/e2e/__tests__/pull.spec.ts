import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import config from 'config'
import axios from 'axios'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import Projects from '../../src/rest/projects'
import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { runCheckly } from '../run-checkly'

const api = axios.create({
  baseURL: config.get<string>('baseURL'),
  headers: {
    'x-checkly-account': config.get<string>('accountId'),
    'Authorization': `Bearer ${config.get<string>('apiKey')}`,
  },
})
const projects = new Projects(() => api)

describe('pull', () => {
  let fixt: FixtureSandbox
  // The prefix lets the sweep in deploy.spec.ts remove a project that a
  // stopped run left behind, with its checks.
  const projectLogicalId = `e2e-test-deploy-project-pull-${randomUUID()}`

  const run = async (...args: string[]) => {
    const { stdout } = await runCheckly(fixt, args, {
      timeout: 120_000,
      env: { PROJECT_LOGICAL_ID: projectLogicalId, NO_COLOR: '1' },
    })
    return stdout
  }
  /** The project's checks as Checkly holds them, by check type. */
  const checks = async () => {
    const { data } = await api.get('/v1/checks', { params: { tag: projectLogicalId } })
    expect(data).toHaveLength(3)
    return new Map<string, { id: string, retryStrategy: { type: string, onlyOn?: string[] } }>(
      data.map((check: { checkType: string }) => [check.checkType, check]),
    )
  }
  /** Sets the retry strategy of all three checks outside the project, as the web app does. */
  const setRetryStrategy = async (retryStrategy: object) => {
    for (const { id } of (await checks()).values()) {
      await api.put(`/v1/checks/${id}`, { retryStrategy }, { params: { autoAssignAlerts: false } })
    }
  }
  /** The retry strategy in the code of each construct. */
  const strategies = async () => {
    const source = await fs.readFile(fixt.abspath('retries.check.ts'), 'utf8')
    return [...source.matchAll(/new (\w+)\([^]*?retryStrategy: RetryStrategyBuilder\.(\w+\([^]*?\)),\r?\n/g)]
      .map(([, construct, strategy]) => `${construct} ${strategy.replace(/\s+/g, ' ')}`)
  }
  /** The project's webhook alert channel as Checkly holds it. */
  const webhook = async () => {
    for (let page = 1; ; page++) {
      const { data } = await api.get('/v1/alert-channels', { params: { limit: 100, page } })
      const channel = data.find(({ config }: { config: { name?: string } }) => config.name?.endsWith(projectLogicalId))
      if (channel !== undefined) {
        return channel
      }
      // Past the last page without the channel.
      expect(data).not.toHaveLength(0)
    }
  }

  beforeAll(async () => {
    fixt = await FixtureSandbox.create({
      source: path.join(__dirname, 'fixtures', 'pull-project'),
    })
  }, 180_000)

  afterAll(async () => {
    try {
      await projects.deleteProject(projectLogicalId)
    } finally {
      await fixt?.destroy()
    }
  }, 60_000)

  it('should leave a retry onlyOn condition out of the code for checks that do not take it', async () => {
    const strategy = {
      type: 'FIXED', baseBackoffSeconds: 60, maxRetries: 2, maxDurationSeconds: 600, sameRegion: true, onlyOn: 'NETWORK_ERROR',
    }
    const ignored = 'Checkly ignores onlyOn for this check type; the deploy clears it'
    await run('deploy', '--force')

    // The condition is all that changed in Checkly.
    await setRetryStrategy(strategy)
    const preview = await run('deploy', '--preview')
    expect(preview).toContain('onlyOn: \'NETWORK_ERROR\'')
    expect(preview.match(/\/retryStrategy\/onlyOn: .*changed in Checkly/g)).toHaveLength(2)
    const first = await run('pull', '--force')
    expect(first.split(ignored)).toHaveLength(3)
    expect(await strategies()).toEqual([
      'ApiCheck fixedStrategy({ onlyOn: \'NETWORK_ERROR\' })',
      'BrowserCheck fixedStrategy()',
      'TcpMonitor fixedStrategy()',
    ])
    await run('validate')

    // The rest of the strategy changed as well.
    await setRetryStrategy({ ...strategy, type: 'LINEAR', maxRetries: 3 })
    await run('pull', '--force')
    expect(await strategies()).toEqual([
      'ApiCheck linearStrategy({ maxRetries: 3, onlyOn: \'NETWORK_ERROR\' })',
      'BrowserCheck linearStrategy({ maxRetries: 3 })',
      'TcpMonitor linearStrategy({ maxRetries: 3 })',
    ])

    // The pulled code deploys, and clears the condition Checkly ignored.
    await run('deploy', '--force')
    const deployed = await checks()
    expect(deployed.get('API')?.retryStrategy).toMatchObject({ type: 'LINEAR', onlyOn: ['NETWORK_ERROR'] })
    for (const type of ['BROWSER', 'TCP']) {
      expect(deployed.get(type)?.retryStrategy.type).toBe('LINEAR')
      expect(deployed.get(type)?.retryStrategy.onlyOn ?? []).toEqual([])
    }
    expect(await run('pull', '--force')).toContain('Nothing was changed in Checkly since the last deploy')
  }, 240_000)

  it('should keep the Errors template of a webhook that was set outside the code', async () => {
    const errorTemplate = '{"title":"{{ALERT_TITLE}}","status":"{{ALERT_STATUS}}"}'
    await run('deploy', '--force')

    // Set in Checkly, as the web app does.
    const {
      id, type, config, sendRecovery, sendFailure, sendDegraded, sslExpiry, sslExpiryThreshold,
    } = await webhook()
    expect(config).not.toHaveProperty('errorTemplate')
    await api.put(`/v1/alert-channels/${id}`, {
      type,
      config: { ...config, errorTemplate },
      sendRecovery,
      sendFailure,
      sendDegraded,
      sslExpiry,
      sslExpiryThreshold,
    })
    expect((await webhook()).config.errorTemplate).toBe(errorTemplate)
    expect(await run('deploy', '--preview')).toContain('errorTemplate')

    // The pulled code holds the template, so the deploy keeps it.
    await run('pull', '--force')
    await run('deploy', '--force')
    expect((await webhook()).config.errorTemplate).toBe(errorTemplate)
    const source = await fs.readFile(fixt.abspath('webhook.check.ts'), 'utf8')
    expect(source).toContain(`errorTemplate: '${errorTemplate}'`)

    // The code decides: a deploy without the template removes it.
    const withoutTemplate = source.replace(/^\s*errorTemplate: .*\r?\n/m, '')
    expect(withoutTemplate).not.toContain('errorTemplate')
    await fs.writeFile(fixt.abspath('webhook.check.ts'), withoutTemplate)
    await run('deploy', '--force')
    expect((await webhook()).config).not.toHaveProperty('errorTemplate')
  }, 240_000)
})
