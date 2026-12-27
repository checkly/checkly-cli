import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { TelegramAlertChannelCodegen, type TelegramAlertChannelResource } from '../telegram-alert-channel-codegen.js'
import { TelegramAlertChannel } from '../telegram-alert-channel.js'
import { WebhookAlertChannelCodegen } from '../webhook-alert-channel-codegen.js'
import { Context, MASKED_VALUE } from '../internal/codegen/index.js'
import { Program } from '../../sourcegen/index.js'

describe('TelegramAlertChannelCodegen', () => {
  let rootDirectory: string

  beforeEach(async () => {
    rootDirectory = await mkdtemp(path.join(tmpdir(), 'telegram-alert-channel-codegen-'))
  })

  afterEach(async () => {
    await rm(rootDirectory, { recursive: true, force: true })
  })

  it('preserves the message thread ID when exporting a Telegram alert channel', async () => {
    const program = new Program({
      rootDirectory,
      constructFileSuffix: '.check',
      specFileSuffix: '.spec',
      language: 'typescript',
    })
    const codegen = new TelegramAlertChannelCodegen(program)
    const context = new Context()
    const resource: TelegramAlertChannelResource = {
      id: 123,
      type: 'WEBHOOK',
      config: {
        name: 'Telegram topic',
        webhookType: 'WEBHOOK_TELEGRAM',
        url: 'https://api.telegram.org/bot123456:ABC/sendMessage',
        method: 'POST',
        headers: [],
        template: 'chat_id=-701234567&message_thread_id=42&parse_mode=HTML&text=test',
      },
      sendRecovery: true,
      sendFailure: true,
      sendDegraded: false,
      sslExpiry: false,
      sslExpiryThreshold: 30,
    }

    codegen.prepare('telegram-topic', resource, context)
    codegen.gencode('telegram-topic', resource, context)
    await program.realize()

    const [filePath] = program.paths
    if (filePath === undefined) {
      throw new Error('Codegen did not register a generated file')
    }
    const source = await readFile(filePath, 'utf8')

    expect(source).toContain(`messageThreadId: '42'`)
  })

  // The deploy preview masks the URL (which holds the bot token) and the
  // webhook secret before rendering; the mask prints where the key would go.
  it('prints a masked URL as the API key and accepts a masked webhook secret in a preview', async () => {
    const program = new Program({
      rootDirectory,
      constructFileSuffix: '.check',
      specFileSuffix: '.spec',
      language: 'typescript',
    })
    const codegen = new TelegramAlertChannelCodegen(program)
    const changed = `${MASKED_VALUE} (changed#nonce-0)`
    const context = new Context({ maskedValues: new Set([MASKED_VALUE, changed]) })
    const resource: TelegramAlertChannelResource = {
      id: 123,
      type: 'WEBHOOK',
      config: {
        name: 'Telegram topic',
        webhookType: 'WEBHOOK_TELEGRAM',
        url: changed,
        method: 'POST',
        headers: [],
        template: 'chat_id=-701234567&parse_mode=HTML&text=test',
        webhookSecret: MASKED_VALUE,
      },
      sendRecovery: true,
      sendFailure: true,
      sendDegraded: false,
      sslExpiry: false,
      sslExpiryThreshold: 30,
    }

    codegen.prepare('telegram-topic', resource, context)
    codegen.gencode('telegram-topic', resource, context)
    await program.realize()

    const [filePath] = program.paths
    if (filePath === undefined) {
      throw new Error('Codegen did not register a generated file')
    }
    const source = await readFile(filePath, 'utf8')

    expect(source).toContain(`apiKey: '${changed}'`)
  })

  // A Telegram webhook created through the public API can hold a shape the
  // construct cannot reproduce; those channels are generated as a plain
  // webhook alert channel that keeps the stored URL and template.
  describe('fallback to WebhookAlertChannel', () => {
    const DEFAULT_TEMPLATE = `chat_id=-701234567&parse_mode=HTML&text=${TelegramAlertChannel.DEFAULT_PAYLOAD}`

    const resource = (config: Partial<TelegramAlertChannelResource['config']> = {}): TelegramAlertChannelResource => ({
      id: 123,
      type: 'WEBHOOK',
      config: {
        name: 'Telegram',
        webhookType: 'WEBHOOK_TELEGRAM',
        url: 'https://api.telegram.org/bot123456:ABC/sendMessage',
        method: 'POST',
        headers: [],
        queryParameters: [],
        template: DEFAULT_TEMPLATE,
        webhookSecret: null,
        ...config,
      },
      sendRecovery: true,
      sendFailure: true,
      sendDegraded: false,
      sslExpiry: false,
      sslExpiryThreshold: 30,
    })

    async function render (channel: TelegramAlertChannelResource, context = new Context()) {
      const program = new Program({
        rootDirectory,
        constructFileSuffix: '.check',
        specFileSuffix: '.spec',
        language: 'typescript',
      })
      const codegen = new WebhookAlertChannelCodegen(program)
      const description = codegen.describe(channel)
      codegen.prepare('telegram', channel, context)
      codegen.gencode('telegram', channel, context)
      await program.realize()
      const [filePath] = program.paths
      if (filePath === undefined) {
        throw new Error('Codegen did not register a generated file')
      }
      return { description, source: await readFile(filePath, 'utf8') }
    }

    it.each([
      ['a URL on another host', { url: 'https://example.com/bot123456:ABC/sendMessage' }],
      ['a URL calling another method', { url: 'https://api.telegram.org/bot123456:ABC/sendPhoto' }],
      ['a URL with a query string', { url: 'https://api.telegram.org/bot123456:ABC/sendMessage?x=1' }],
      ['a template without chat_id', { template: 'parse_mode=HTML&text=hello' }],
      ['a template without text', { template: 'chat_id=-1&parse_mode=HTML' }],
      ['no template', { template: undefined }],
      ['another parse_mode', { template: 'chat_id=-1&parse_mode=MarkdownV2&text=hello' }],
      ['no parse_mode', { template: 'chat_id=-1&text=hello' }],
      ['an extra parameter', { template: 'chat_id=-1&parse_mode=HTML&disable_notification=true&text=hello' }],
      ['another parameter order', { template: 'parse_mode=HTML&chat_id=-1&text=hello' }],
      ['a repeated parameter', { template: 'chat_id=-1&chat_id=-2&parse_mode=HTML&text=hello' }],
      ['an empty message thread ID', { template: 'chat_id=-1&message_thread_id=&parse_mode=HTML&text=hello' }],
      ['a text holding &', { template: 'chat_id=-1&parse_mode=HTML&text=Tom &amp; Jerry' }],
      ['a text holding +', { template: 'chat_id=-1&parse_mode=HTML&text=1+1' }],
      ['a text holding %XX', { template: 'chat_id=-1&parse_mode=HTML&text=100%25 down' }],
    ])('falls back for %s', async (_, config) => {
      const channel = resource(config)
      const { description, source } = await render(channel)
      expect(description).toBe('Webhook Alert Channel: Telegram')
      expect(source).toContain('new WebhookAlertChannel(')
      expect(source).not.toContain('TelegramAlertChannel')
      expect(source).toContain(`webhookType: 'WEBHOOK_TELEGRAM'`)
      expect(source).toContain(channel.config.url)
    })

    it.each([
      ['the default payload', DEFAULT_TEMPLATE],
      ['a message thread ID', 'chat_id=-1&message_thread_id=42&parse_mode=HTML&text=hello'],
      ['a text holding = and HTML', 'chat_id=-1&parse_mode=HTML&text=<b>a=b</b> {{ALERT_TITLE}}'],
    ])('generates a TelegramAlertChannel for %s', async (_, template) => {
      const { description, source } = await render(resource({ template }))
      expect(description).toBe('Telegram Alert Channel: Telegram')
      expect(source).toContain('new TelegramAlertChannel(')
      expect(source).toContain(`apiKey: '123456:ABC'`)
    })

    it('generates a TelegramAlertChannel for a masked URL in a preview', async () => {
      const context = new Context({ maskedValues: new Set([MASKED_VALUE]) })
      const { source } = await render(resource({ url: MASKED_VALUE }), context)
      expect(source).toContain('new TelegramAlertChannel(')
      expect(source).toContain(`apiKey: '${MASKED_VALUE}'`)
    })
  })
})
