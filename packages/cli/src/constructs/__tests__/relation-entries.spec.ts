import os from 'node:os'
import path from 'node:path'

import { beforeEach, describe, expect, it } from 'vitest'

import { ApiCheck } from '../api-check.js'
import { CheckGroupV2 } from '../check-group-v2.js'
import { Diagnostics } from '../diagnostics.js'
import { EmailAlertChannel } from '../email-alert-channel.js'
import { PlaywrightCheck } from '../playwright-check.js'
import { PrivateLocation } from '../private-location.js'
import { Project } from '../project.js'
import { Session } from '../session.js'

// A check file can hand these arrays an undefined entry: an import of a name the
// other file does not export, or an environment variable that is not set.
const missing = undefined as never

const privateLocationReason = 'Reason: Item 1 is undefined. Each item must be a PrivateLocation, '
  + 'a PrivateLocation.fromId() reference or a slug name. Check that the import or variable it comes from is set.'
const alertChannelReason = 'Reason: Item 0 is undefined. Each item must be an alert channel or an '
  + 'AlertChannel.fromId() reference. Check that the import or variable it comes from is set.'

function messages (diagnostics: Diagnostics) {
  return diagnostics.observations.map(o => o.message)
}

describe('undefined entries in alertChannels and privateLocations', () => {
  let project: Project

  beforeEach(() => {
    project = new Project('project-id', { name: 'Test Project', repoUrl: 'https://github.com/checkly/checkly-cli' })
    Session.project = project
    Session.checkDefaults = undefined
  })

  it('reports them on a check instead of throwing', async () => {
    const privateLocation = new PrivateLocation('office', { name: 'Office', slugName: 'office' })
    const check = new PlaywrightCheck('suite', {
      name: 'Suite',
      playwrightConfigPath: path.join(os.tmpdir(), 'playwright.config.ts'),
      privateLocations: [privateLocation, missing],
      alertChannels: [missing],
    })

    const diagnostics = new Diagnostics()
    await check.validate(diagnostics)

    expect(messages(diagnostics)).toEqual(expect.arrayContaining([
      `The value provided for property "privateLocations" is not valid.\n\n${privateLocationReason}`,
      `The value provided for property "alertChannels" is not valid.\n\n${alertChannelReason}`,
    ]))
  })

  it('reports them on a check group instead of throwing', async () => {
    const group = new CheckGroupV2('group', {
      name: 'Group',
      // The hole of a sparse array is read as undefined too.
      // eslint-disable-next-line no-sparse-arrays
      privateLocations: ['office', ,],
      alertChannels: [missing],
    })

    const diagnostics = new Diagnostics()
    await group.validate(diagnostics)

    expect(diagnostics.isFatal()).toBe(true)
    expect(messages(diagnostics)).toEqual(expect.arrayContaining([
      `The value provided for property "privateLocations" is not valid.\n\n${privateLocationReason}`,
      `The value provided for property "alertChannels" is not valid.\n\n${alertChannelReason}`,
    ]))
  })

  it('still links the entries that are set', () => {
    const channel = new EmailAlertChannel('email', { address: 'alerts@example.com' })
    new ApiCheck('api', {
      name: 'API',
      request: { url: 'https://example.com', method: 'GET' },
      alertChannels: [missing, channel],
    })

    expect(Object.keys(project.data['alert-channel-subscription'] ?? {}))
      .toEqual(['check-alert-channel-subscription#api#email'])
  })
})
