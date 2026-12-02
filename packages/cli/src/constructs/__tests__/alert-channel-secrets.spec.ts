import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  AlertChannel,
  IncidentioAlertChannel,
  MSTeamsAlertChannel,
  OpsgenieAlertChannel,
  PagerdutyAlertChannel,
  RootlyAlertChannel,
  SlackAlertChannel,
  TelegramAlertChannel,
  WebhookAlertChannel,
} from '../index.js'
import { InvalidPropertyValueDiagnostic, RequiredPropertyDiagnostic } from '../construct-diagnostics.js'
import { Diagnostics } from '../diagnostics.js'
import { Project } from '../project.js'
import { Session } from '../session.js'

// Each construct that takes a secret, the name of that property, and a
// factory that builds the construct with the given secret. The secret is
// typed `any` because the point is a value that bypassed the type, such as
// `process.env.SECRET!` for a variable that is not set.
const channels: Array<[string, string, (secret: any) => AlertChannel]> = [
  ['RootlyAlertChannel', 'secret', secret => new RootlyAlertChannel('rootly-1', {
    name: 'rootly', url: 'https://example.com/rootly', secret,
  })],
  ['IncidentioAlertChannel', 'apiKey', apiKey => new IncidentioAlertChannel('incidentio-1', {
    name: 'incidentio', url: 'https://example.com/incidentio', apiKey,
  })],
  ['TelegramAlertChannel', 'apiKey', apiKey => new TelegramAlertChannel('telegram-1', {
    name: 'telegram', chatId: '1', apiKey,
  })],
  ['OpsgenieAlertChannel', 'apiKey', apiKey => new OpsgenieAlertChannel('opsgenie-1', {
    name: 'opsgenie', apiKey, region: 'EU', priority: 'P1',
  })],
  ['PagerdutyAlertChannel', 'serviceKey', serviceKey => new PagerdutyAlertChannel('pagerduty-1', {
    serviceKey,
  })],
  // For Slack and MS Teams the webhook URL itself is the secret.
  ['SlackAlertChannel', 'url', url => new SlackAlertChannel('slack-1', {
    url,
  })],
  ['MSTeamsAlertChannel', 'url', url => new MSTeamsAlertChannel('msteams-1', {
    name: 'msteams', url,
  })],
  ['WebhookAlertChannel', 'url', url => new WebhookAlertChannel('webhook-1', {
    name: 'webhook', url,
  })],
]

const urlChannels = channels.filter(([, property]) => property === 'url')

const validate = async (channel: AlertChannel) => {
  const diagnostics = new Diagnostics()
  await channel.validate(diagnostics)
  return diagnostics
}

describe('alert channel secrets', () => {
  beforeEach(() => {
    Session.project = new Project('project-id', {
      name: 'Test Project',
      repoUrl: 'https://github.com/checkly/checkly-cli',
    })
    Session.account = undefined
    Session.checkAlertChannelSecrets = true
  })

  afterEach(() => {
    Session.checkAlertChannelSecrets = true
  })

  describe.each(channels)('%s', (_, property, build) => {
    it('accepts a secret', async () => {
      const diagnostics = await validate(build('s3cr3t'))

      expect(diagnostics.observations).toEqual([])
    })

    it.each([
      ['undefined', undefined, RequiredPropertyDiagnostic, 'is not set.', true],
      ['null', null, RequiredPropertyDiagnostic, 'is not set.', true],
      ['a number', 12345, InvalidPropertyValueDiagnostic, 'must be a string.', false],
      ['empty', '', InvalidPropertyValueDiagnostic, 'must not be empty.', true],
      ['blank', '   ', InvalidPropertyValueDiagnostic, 'must not be empty.', true],
    ])('refuses a secret that is %s', async (_, secret, diagnosticClass, reason, hasHint) => {
      const diagnostics = await validate(build(secret))

      expect(diagnostics.isFatal()).toBe(true)
      expect(diagnostics.observations).toEqual([
        expect.objectContaining({
          property,
          message: expect.stringContaining(`The value of "${property}" ${reason}`),
        }),
      ])
      expect(diagnostics.observations[0]).toBeInstanceOf(diagnosticClass)
      expect(diagnostics.observations[0].message.includes('environment variable')).toBe(hasHint)
    })

    // `checkly test` and `pw-test` never send alert channels, and their CI
    // job may not have the deploy secrets.
    it('says nothing when the command turned the check off', async () => {
      Session.checkAlertChannelSecrets = false

      const diagnostics = await validate(build(undefined))

      expect(diagnostics.observations).toEqual([])
    })
  })

  describe.each(urlChannels)('%s', (_, __, build) => {
    it('accepts a URL object', async () => {
      const diagnostics = await validate(build(new URL('https://example.com/hook')))

      expect(diagnostics.observations).toEqual([])
    })
  })
})
