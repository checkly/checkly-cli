import { beforeEach, describe, expect, it } from 'vitest'

import { AlertChannel } from '../../../constructs/alert-channel.js'
import { EmailAlertChannel } from '../../../constructs/email-alert-channel.js'
import { PrivateLocation } from '../../../constructs/private-location.js'
import { Project } from '../../../constructs/project.js'
import { Session } from '../../../constructs/session.js'
import type { DiffEntry } from '../../../rest/projects.js'
import { idKey } from '../import-shape.js'
import { unmanagedRelations } from '../relation-spelling.js'

let project: Project

beforeEach(() => {
  Session.reset()
  Session.project = new Project('proj', { name: 'Project' })
  project = Session.project
})

/** A check whose only changes are relations Checkly holds and the project does not manage. */
const checkWith = (...values: Array<[string, unknown]>): DiffEntry => ({
  type: 'check',
  logicalId: 'api',
  physicalId: 'a1',
  action: 'UNCHANGED',
  changes: values.map(([list, before], index) => ({ path: `/${list}/k${index}`, origin: 'unmanaged', before })),
})

describe('unmanagedRelations', () => {
  it('names an alert channel whose id is not a number by its noun and id', () => {
    const entry = checkWith(['alertChannels', { alertChannel: { $id: 'abc' }, activated: true }])
    expect(unmanagedRelations(entry, { project, diff: [entry] }))
      .toEqual([{ list: 'alertChannels', spelling: 'alert channel abc', switchedOff: false }])
  })

  it('escapes a quote and a backslash in a private location id', () => {
    const entry = checkWith(['privateLocations', { privateLocation: { $id: 'it\'s\\here' } }])
    expect(unmanagedRelations(entry, { project, diff: [entry] }).map(({ spelling }) => spelling))
      .toEqual(['PrivateLocation.fromId(\'it\\\'s\\\\here\')'])
  })

  it('leaves out changes the project manages and paths that are no relation list', () => {
    const entry: DiffEntry = {
      ...checkWith(['alertChannels', { alertChannel: { $id: 5 }, activated: true }]),
      changes: [
        { path: '/alertChannels/k0', origin: 'remote', before: { alertChannel: { $id: 6 } } },
        { path: '/tags/0', origin: 'unmanaged', before: 'x' },
        { path: '/alertChannels/k1', origin: 'unmanaged', before: { alertChannel: { $id: 5 }, activated: true } },
      ],
    }
    expect(unmanagedRelations(entry, { project, diff: [entry] }).map(({ spelling }) => spelling))
      .toEqual(['AlertChannel.fromId(5)'])
  })

  it('names a reference construct by the variable the code holds it in, and one in none by its fromId()', () => {
    const named = PrivateLocation.fromId('pl-uuid')
    AlertChannel.fromId(6)
    const entry = checkWith(
      ['privateLocations', { privateLocation: { $id: 'pl-uuid' } }],
      ['alertChannels', { alertChannel: { $ref: 'alert-channel-6' }, activated: true }],
    )
    const variableNames = new Map([[idKey('private-location', named.logicalId), 'atticLocation']])
    expect(unmanagedRelations(entry, { project, diff: [entry], variableNames }).map(({ spelling }) => spelling))
      .toEqual(['atticLocation', 'AlertChannel.fromId(6)'])
  })

  it('names a resource the project declares and also references by id by its construct', () => {
    new EmailAlertChannel('email', { address: 'ops@example.com' })
    const reference = AlertChannel.fromId(5)
    const entry = checkWith(['alertChannels', { alertChannel: { $id: 5 }, activated: true }])
    const variableNames = new Map([
      [idKey('alert-channel', 'email'), 'opsEmail'],
      [idKey('alert-channel', reference.logicalId), 'onCall'],
    ])
    const diff: DiffEntry[] = [
      entry,
      { type: 'alert-channel', logicalId: 'email', physicalId: 5, action: 'UNCHANGED' },
      { type: 'alert-channel', logicalId: reference.logicalId, physicalId: 5, action: 'UNCHANGED', member: false },
    ]
    expect(unmanagedRelations(entry, { project, diff, variableNames }).map(({ spelling }) => spelling))
      .toEqual(['opsEmail'])
  })
})
