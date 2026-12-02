import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  AlertChannel,
  IncidentioAlertChannel,
  OpsgenieAlertChannel,
  PagerdutyAlertChannel,
  RootlyAlertChannel,
  TelegramAlertChannel,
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
]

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
    Session.checkAlertChannelSecrets = false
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

    // Channels in checkly.config.ts are constructed before parseProject
    // sets the flag.
    it('reports a channel constructed before the flag was set', async () => {
      Session.checkAlertChannelSecrets = false
      const channel = build(undefined)
      Session.checkAlertChannelSecrets = true

      const diagnostics = await validate(channel)

      expect(diagnostics.isFatal()).toBe(true)
    })

    // `checkly test` and `pw-test` never send alert channels, and their CI
    // job may not have the deploy secrets.
    it('says nothing when the project is not validated for a deploy', async () => {
      Session.checkAlertChannelSecrets = false

      const diagnostics = await validate(build(undefined))

      expect(diagnostics.observations).toEqual([])
    })
  })

  // A secret kept in a public property is checked as it will be deployed.
  it('judges a public secret property by its value at validation', async () => {
    const opsgenie = new OpsgenieAlertChannel('opsgenie-2', {
      name: 'opsgenie', apiKey: undefined as any, region: 'EU', priority: 'P1',
    })
    opsgenie.apiKey = 's3cr3t'
    const pagerduty = new PagerdutyAlertChannel('pagerduty-2', { serviceKey: 's3cr3t' })
    pagerduty.serviceKey = ''

    expect((await validate(opsgenie)).observations).toEqual([])
    expect((await validate(pagerduty)).observations).toEqual([
      expect.any(InvalidPropertyValueDiagnostic),
    ])
  })
})
