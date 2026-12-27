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

describe('import', () => {
  let fixt: FixtureSandbox
  let checkId: string | undefined
  // An import, a preview included, needs a project to exist. The prefix lets
  // the sweep in deploy.spec.ts remove one that a stopped run left behind.
  const projectLogicalId = `e2e-test-deploy-project-import-${randomUUID()}`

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
    await projects.create({ name: 'E2E Import', logicalId: projectLogicalId })
  }, 180_000)

  afterAll(async () => {
    try {
      if (checkId !== undefined) {
        await api.delete(`/v1/checks/${checkId}`)
      }
      await projects.deleteProject(projectLogicalId)
    } finally {
      await fixt?.destroy()
    }
  }, 60_000)

  it('should generate code that passes validation for a monitor that holds a retry onlyOn condition', async () => {
    const env = { PROJECT_LOGICAL_ID: projectLogicalId }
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

  it('should generate code that holds the Errors template of a webhook', async () => {
    const env = { PROJECT_LOGICAL_ID: projectLogicalId }
    const errorTemplate = '{"title":"{{ALERT_TITLE}}","status":"{{ALERT_STATUS}}"}'
    const channelIds: number[] = []
    try {
      // The Microsoft Teams construct has no such property, so its channel is
      // generated as a plain webhook that keeps the template.
      for (const webhookType of [undefined, 'WEBHOOK_MSTEAMS']) {
        // Without subscriptions, so it never sends anything.
        const { data } = await api.post('/v1/alert-channels', {
          type: 'WEBHOOK',
          config: {
            name: `E2E import errorTemplate ${webhookType ?? 'plain'} ${Date.now()}`,
            webhookType,
            url: 'https://example.com/hook',
            method: 'POST',
            errorTemplate,
          },
        })
        channelIds.push(data.id)
      }
      await runCheckly(fixt, [
        'import', 'plan', '--preview', '--root', '__channels__', ...channelIds.map(id => `alert-channel:${id}`),
      ], { env })

      const root = fixt.abspath('__channels__')
      const files = (await fs.readdir(root, { recursive: true })).filter(file => file.endsWith('.check.ts'))
      expect(files).toHaveLength(2)
      for (const file of files) {
        const source = await fs.readFile(path.join(root, file), 'utf8')
        expect(source).toContain('new WebhookAlertChannel(')
        expect(source).toContain(`errorTemplate: '${errorTemplate}'`)
      }
    } finally {
      for (const id of channelIds) {
        await api.delete(`/v1/alert-channels/${id}`)
      }
    }
  }, 60_000)
})
