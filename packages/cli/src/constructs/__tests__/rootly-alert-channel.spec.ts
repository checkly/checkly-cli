import { beforeEach, describe, expect, it } from 'vitest'

import { Project } from '../project.js'
import { RootlyAlertChannel } from '../rootly-alert-channel.js'
import { Session } from '../session.js'

const url = 'https://webhooks.rootly.com/webhooks/incoming/checkly_webhooks/notify/Service/abc'

describe('RootlyAlertChannel', () => {
  beforeEach(() => {
    Session.project = new Project('project-id', {
      name: 'Test Project',
      repoUrl: 'https://github.com/checkly/checkly-cli',
    })
  })

  it('sends the secret in a secret header with the default payload', () => {
    const channel = new RootlyAlertChannel('rootly-1', { name: 'Rootly', url, secret: 'rootly-secret' })

    expect(channel.describe()).toBe('RootlyAlertChannel:rootly-1')
    const synthesized = channel.synthesize()
    expect(synthesized.type).toBe('WEBHOOK')
    // toStrictEqual: a key left out or sent as undefined must fail.
    expect(synthesized.config).toStrictEqual({
      name: 'Rootly',
      webhookType: 'WEBHOOK_ROOTLY',
      url,
      method: 'POST',
      headers: [{ key: 'secret', value: 'rootly-secret', locked: false }],
      template: RootlyAlertChannel.DEFAULT_PAYLOAD,
      queryParameters: [],
      webhookSecret: null,
    })
  })

  it('uses a custom payload when one is given', () => {
    const channel = new RootlyAlertChannel('rootly-2', { name: 'Rootly', url, secret: 's', payload: '{"x":1}' })

    expect(channel.synthesize()).toMatchObject({ config: { template: '{"x":1}' } })
  })
})
