import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { RootlyAlertChannel } from '../rootly-alert-channel.js'
import { RootlyAlertChannelCodegen, type RootlyAlertChannelResource } from '../rootly-alert-channel-codegen.js'
import { WebhookAlertChannelCodegen } from '../webhook-alert-channel-codegen.js'
import { Context, ImportSafetyViolation, MASKED_VALUE } from '../internal/codegen/index.js'
import { Program } from '../../sourcegen/index.js'

/**
 * The Rootly codegen derives `secret` from the stored `secret` header. The
 * deploy preview masks that header (and the URL and the webhook secret)
 * before rendering, so a masked value must print in the secret's place.
 */
describe('RootlyAlertChannelCodegen', () => {
  let rootDirectory: string

  beforeEach(async () => {
    rootDirectory = await mkdtemp(path.join(tmpdir(), 'rootly-alert-channel-codegen-'))
  })

  afterEach(async () => {
    await rm(rootDirectory, { recursive: true, force: true })
  })

  const program = () => new Program({
    rootDirectory,
    constructFileSuffix: '.check',
    specFileSuffix: '.spec',
    language: 'typescript',
  })

  const resource = (config: Partial<RootlyAlertChannelResource['config']> = {}): RootlyAlertChannelResource => ({
    id: 123,
    type: 'WEBHOOK',
    config: {
      name: 'Rootly',
      webhookType: 'WEBHOOK_ROOTLY',
      url: 'https://webhooks.rootly.com/webhooks/incoming/checkly_webhooks/notify/Service/abc',
      method: 'POST',
      headers: [{ key: 'secret', value: 'real-secret', locked: false }],
      template: RootlyAlertChannel.DEFAULT_PAYLOAD,
      queryParameters: [],
      webhookSecret: null,
      ...config,
    },
    sendRecovery: true,
    sendFailure: true,
    sendDegraded: false,
    sslExpiry: false,
    sslExpiryThreshold: 30,
  })

  async function render (context: Context, channel: RootlyAlertChannelResource): Promise<string> {
    const p = program()
    const codegen = new RootlyAlertChannelCodegen(p)
    codegen.prepare('rootly', channel, context)
    codegen.gencode('rootly', channel, context)
    await p.realize()
    const [filePath] = p.paths
    if (filePath === undefined) {
      throw new Error('Codegen did not register a generated file')
    }
    return readFile(filePath, 'utf8')
  }

  it('imports the secret from the header and leaves out the default payload', async () => {
    const source = await render(new Context(), resource())
    expect(source).toContain('new RootlyAlertChannel(\'rootly\', {')
    expect(source).toContain('secret: \'real-secret\'')
    expect(source).not.toContain('payload:')
  })

  it('imports a custom template as the payload', async () => {
    const source = await render(new Context(), resource({ template: '{"x":1}' }))
    expect(source).toContain('payload: \'{"x":1}\'')
  })

  it('refuses a channel that is not a plain Rootly webhook', () => {
    const codegen = new RootlyAlertChannelCodegen(program())
    for (const config of [
      { webhookSecret: 'set' },
      { method: 'PUT' },
      { headers: [] },
      { headers: [{ key: 'authorization', value: 'x', locked: false }] },
      { queryParameters: [{ key: 'q', value: '1', locked: false }] },
    ]) {
      expect(() => codegen.prepare('rootly', resource(config), new Context())).toThrow(ImportSafetyViolation)
    }
  })

  it('prints a masked header as the secret and accepts a masked webhook secret in a preview', async () => {
    const changed = `${MASKED_VALUE} (changed#nonce-0)`
    const context = new Context({ maskedValues: new Set([MASKED_VALUE, changed]) })
    const source = await render(context, resource({
      url: MASKED_VALUE,
      headers: [{ key: 'secret', value: changed, locked: false }],
      webhookSecret: MASKED_VALUE,
    }))
    expect(source).toContain(`secret: '${changed}'`)
    expect(source).toContain(`url: '${MASKED_VALUE}'`)
  })

  it('is picked by the webhook codegen for WEBHOOK_ROOTLY and falls back to a webhook otherwise', () => {
    const codegen = new WebhookAlertChannelCodegen(program())
    expect(codegen.describe(resource())).toBe('Rootly Alert Channel: Rootly')
    expect(codegen.describe(resource({ method: 'PUT' }))).toBe('Webhook Alert Channel: Rootly')
  })
})
