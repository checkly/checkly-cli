import fs from 'node:fs/promises'
import path from 'node:path'

import config from 'config'
import axios from 'axios'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { runCheckly } from '../run-checkly'

const api = axios.create({
  baseURL: config.get<string>('baseURL'),
  headers: {
    'x-checkly-account': config.get<string>('accountId'),
    'Authorization': `Bearer ${config.get<string>('apiKey')}`,
  },
})

describe('import', () => {
  let fixt: FixtureSandbox
  let checkId: string | undefined

  beforeAll(async () => {
    fixt = await FixtureSandbox.create({
      source: path.join(__dirname, 'fixtures', 'empty-project'),
    })
    // Deactivated, so it never runs.
    const { data } = await api.post('/v1/checks/tcp', {
      name: `E2E import onlyOn ${Date.now()}`,
      activated: false,
      frequency: 60,
      locations: ['eu-west-1'],
      request: { url: 'api.checklyhq.com', port: 443 },
      retryStrategy: {
        type: 'FIXED', baseBackoffSeconds: 30, maxRetries: 3, maxDurationSeconds: 600, sameRegion: true, onlyOn: 'NETWORK_ERROR',
      },
    }, { params: { autoAssignAlerts: false } })
    checkId = data.id
    // Checkly stores the condition on a check type whose construct rejects it.
    expect(data.retryStrategy.onlyOn).toEqual(['NETWORK_ERROR'])
  }, 180_000)

  afterAll(async () => {
    if (checkId !== undefined) {
      await api.delete(`/v1/checks/${checkId}`)
    }
    await fixt?.destroy()
  })

  it('should generate code that passes validation for a monitor that holds a retry onlyOn condition', async () => {
    const env = { PROJECT_LOGICAL_ID: `e2e-import-${Date.now()}` }
    // A preview creates no import plan, so there is nothing to cancel.
    await runCheckly(fixt, ['import', 'plan', '--preview', '--root', '__checks__', `check:${checkId}`], { env })

    const root = fixt.abspath('__checks__')
    const files = (await fs.readdir(root, { recursive: true })).filter(file => file.endsWith('.check.ts'))
    expect(files).toHaveLength(1)
    const source = await fs.readFile(path.join(root, files[0]), 'utf8')
    expect(source).toContain('new TcpMonitor(')
    expect(source).toContain('maxRetries: 3')
    expect(source).not.toContain('NETWORK_ERROR')

    await runCheckly(fixt, ['validate'], { env })
  }, 60_000)
})
