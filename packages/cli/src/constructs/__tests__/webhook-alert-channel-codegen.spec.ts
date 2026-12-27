import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  WebhookAlertChannelCodegen,
  type WebhookAlertChannelResource,
  type WebhookAlertChannelResourceConfig,
} from '../webhook-alert-channel-codegen.js'
import { Context } from '../internal/codegen/index.js'
import { Program } from '../../sourcegen/index.js'

const ERROR_TEMPLATE = '{"status":"{{ALERT_STATUS}}"}'

describe('WebhookAlertChannelCodegen', () => {
  let rootDirectory: string

  beforeEach(async () => {
    rootDirectory = await mkdtemp(path.join(tmpdir(), 'webhook-alert-channel-codegen-'))
  })

  afterEach(async () => {
    await rm(rootDirectory, { recursive: true, force: true })
  })

  const resource = (config: WebhookAlertChannelResourceConfig): WebhookAlertChannelResource => ({
    id: 123,
    type: 'WEBHOOK',
    config,
    sendRecovery: true,
    sendFailure: true,
    sendDegraded: false,
    sslExpiry: false,
    sslExpiryThreshold: 30,
  })

  async function render (channel: WebhookAlertChannelResource) {
    const program = new Program({
      rootDirectory,
      constructFileSuffix: '.check',
      specFileSuffix: '.spec',
      language: 'typescript',
    })
    const codegen = new WebhookAlertChannelCodegen(program)
    const context = new Context()
    const description = codegen.describe(channel)
    codegen.prepare('channel', channel, context)
    codegen.gencode('channel', channel, context)
    await program.realize()
    const [filePath] = program.paths
    if (filePath === undefined) {
      throw new Error('Codegen did not register a generated file')
    }
    return { description, source: await readFile(filePath, 'utf8') }
  }

  describe('a plain webhook', () => {
    const config = (errorTemplate?: string | null): WebhookAlertChannelResourceConfig => ({
      name: 'Hook',
      url: 'https://example.com/hook',
      method: 'POST',
      template: '{}',
      errorTemplate,
    })

    it('generates the Errors template', async () => {
      const { source } = await render(resource(config(ERROR_TEMPLATE)))
      expect(source).toContain(`errorTemplate: '${ERROR_TEMPLATE}'`)
    })

    it.each([
      ['null', null],
      ['an empty string', ''],
      ['a blank string', '  '],
      ['no value', undefined],
    ])('leaves out an Errors template of %s', async (_, errorTemplate) => {
      const { source } = await render(resource(config(errorTemplate)))
      expect(source).not.toContain('errorTemplate')
    })
  })

  // The typed webhook channels have no Errors template prop, so a channel
  // that stores one is generated as a plain webhook that keeps it.
  describe.each([
    ['MSTeamsAlertChannel', {
      name: 'Channel',
      webhookType: 'WEBHOOK_MSTEAMS',
      url: 'https://example.webhook.office.com/webhookb2/abc',
      method: 'POST',
      headers: [],
    }],
    ['TelegramAlertChannel', {
      name: 'Channel',
      webhookType: 'WEBHOOK_TELEGRAM',
      url: 'https://api.telegram.org/bot123456:ABC/sendMessage',
      method: 'POST',
      headers: [],
      template: 'chat_id=-1&parse_mode=HTML&text=hello',
    }],
    ['IncidentioAlertChannel', {
      name: 'Channel',
      webhookType: 'WEBHOOK_INCIDENTIO',
      url: 'https://api.incident.io/v2/alert_events/http/abc',
      method: 'POST',
      headers: [{ key: 'Authorization', value: 'Bearer key' }],
    }],
    ['RootlyAlertChannel', {
      name: 'Channel',
      webhookType: 'WEBHOOK_ROOTLY',
      url: 'https://webhooks.rootly.com/webhooks/incoming/checkly_webhooks/notify/Service/abc',
      method: 'POST',
      headers: [{ key: 'secret', value: 's' }],
    }],
  ] as [string, WebhookAlertChannelResourceConfig][])('%s', (construct, config) => {
    it('falls back to WebhookAlertChannel for an Errors template', async () => {
      const { description, source } = await render(resource({ ...config, errorTemplate: ERROR_TEMPLATE }))
      expect(description).toBe('Webhook Alert Channel: Channel')
      expect(source).toContain('new WebhookAlertChannel(')
      expect(source).not.toContain(construct)
      expect(source).toContain(`webhookType: '${config.webhookType}'`)
      expect(source).toContain(`errorTemplate: '${ERROR_TEMPLATE}'`)
    })

    it.each([
      ['null', null],
      ['a blank string', '  '],
    ])('generates the typed construct for an Errors template of %s', async (_, errorTemplate) => {
      const { source } = await render(resource({ ...config, errorTemplate }))
      expect(source).toContain(`new ${construct}(`)
      expect(source).not.toContain('errorTemplate')
    })
  })
})
