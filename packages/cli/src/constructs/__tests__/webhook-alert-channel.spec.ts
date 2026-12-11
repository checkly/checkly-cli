import { beforeEach, describe, expect, it } from 'vitest'

import { Project } from '../project.js'
import { Session } from '../session.js'
import { WebhookAlertChannel } from '../webhook-alert-channel.js'

describe('WebhookAlertChannel', () => {
  beforeEach(() => {
    Session.project = new Project('project-id', {
      name: 'Test Project',
      repoUrl: 'https://github.com/checkly/checkly-cli',
    })
  })

  it('sends the Errors template', () => {
    const channel = new WebhookAlertChannel('webhook-1', {
      name: 'Hook',
      url: 'https://example.com/hook',
      errorTemplate: '{"status":"{{ALERT_STATUS}}"}',
    })

    expect(channel.synthesize().config.errorTemplate).toBe('{"status":"{{ALERT_STATUS}}"}')
  })

  // The code is authoritative: a deploy removes an Errors template set in
  // the web app when the code sets none.
  it('sends null for an unset Errors template', () => {
    const channel = new WebhookAlertChannel('webhook-2', { name: 'Hook', url: 'https://example.com/hook' })

    const { config } = channel.synthesize()
    expect(config).toHaveProperty('errorTemplate')
    expect(config.errorTemplate).toBeNull()
  })
})
