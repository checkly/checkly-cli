import { describe, expect, it } from 'vitest'

import type { DiffChange, DiffEntry } from '../../../rest/projects.js'
import {
  driftLines,
  findDeployDrift,
  findDrift,
  planChangeLines,
  planHasNoChanges,
  prunedOn,
  reducePlanForAgent,
  unbaselinedResources,
} from '../plan-summary.js'

const options = { prettyTypes: { check: 'Check' }, foldedTypes: ['alert-channel-subscription'] }

/**
 * Whether a plan gives the deploy anything to write, which decides whether
 * anybody is asked to confirm it.
 */
describe('planHasNoChanges', () => {
  const unchanged: DiffEntry = { type: 'check', logicalId: 'api', physicalId: 1, action: 'UNCHANGED' }

  it('holds for a plan of unchanged resources and the relations folded into them', () => {
    expect(planHasNoChanges([
      unchanged,
      { type: 'alert-channel-subscription', logicalId: 'api#ops', physicalId: 2, action: 'UNCHANGED' },
    ], options)).toBe(true)
  })

  it('holds when the only thing reported is a relation the project does not manage and leaves alone', () => {
    expect(planHasNoChanges([{
      ...unchanged,
      changes: [{ path: '/alertChannels/7', origin: 'unmanaged', before: { ref: 'ops' } }],
    }], options)).toBe(true)
  })

  it.each<[string, DiffEntry]>([
    ['a create', { type: 'check', logicalId: 'new', action: 'CREATE' }],
    ['an update', { type: 'check', logicalId: 'api', physicalId: 1, action: 'UPDATE' }],
    ['a resource updated to set the baseline, in which nothing differs', {
      type: 'check', logicalId: 'api', physicalId: 1, action: 'UPDATE', basis: 'live',
    }],
    ['such a resource whose only reported change is a relation the project does not manage', {
      type: 'check',
      logicalId: 'api',
      physicalId: 1,
      action: 'UPDATE',
      basis: 'live',
      changes: [{ path: '/alertChannels/7', origin: 'unmanaged', before: { ref: 'ops' } }],
    }],
    ['a delete', { type: 'check', logicalId: 'gone', physicalId: 3, action: 'DELETE' }],
    ['a detachment', { type: 'check', logicalId: 'kept', physicalId: 4, action: 'DETACH' }],
    ['a managed relation that changed, reported on its unchanged owner', {
      ...unchanged,
      changes: [{ path: '/alertChannels/ops', origin: 'code', after: { ref: 'ops' } }],
    }],
    ['a pruned relation', {
      type: 'alert-channel-subscription',
      logicalId: 'unmanaged:7',
      physicalId: 7,
      action: 'DELETE',
      origin: 'unmanaged',
      foldedInto: { type: 'check', logicalId: 'api' },
    }],
    ['a pruned private location', {
      type: 'private-location-check-assignment',
      logicalId: 'unmanaged:pa1',
      physicalId: 'pa1',
      action: 'DELETE',
      origin: 'unmanaged',
      foldedInto: { type: 'check', logicalId: 'api' },
    }],
  ])('does not hold for %s', (_, entry) => {
    expect(planHasNoChanges([unchanged, entry], options)).toBe(false)
  })
})

/**
 * The lines the confirmation lists. A resource Checkly compared with what is
 * live is written whatever was found, to set the baseline for later plans, so
 * it is listed; as a baseline when nothing differs, as an update otherwise.
 */
describe('planChangeLines', () => {
  it('names a resource written to set the baseline as such, and one with a difference as an update', () => {
    const setsBaseline = (logicalId: string): DiffEntry =>
      ({ type: 'check', logicalId, physicalId: logicalId, action: 'UPDATE', basis: 'live' })
    expect(planChangeLines([
      setsBaseline('a'),
      {
        ...setsBaseline('relation-only'),
        changes: [{ path: '/alertChannels/7', origin: 'unmanaged', before: { ref: 'ops' } }],
      },
      {
        ...setsBaseline('renamed'),
        changes: [{ path: '/name', origin: 'code', before: 'Old', after: 'New' }],
      },
      { type: 'check', logicalId: 'new', action: 'CREATE' },
    ], options)).toEqual([
      'Update Check: renamed',
      'Create Check: new',
      'Set a baseline for Check: a',
      'Set a baseline for Check: relation-only',
    ])
  })

  it('names a resource written to set the baseline that loses pruned relations by those relations alone', () => {
    const owner: DiffEntry = {
      type: 'check', logicalId: 'signup', physicalId: 's1', action: 'UPDATE', basis: 'live',
      changes: [{ path: '/alertChannels/7', origin: 'unmanaged', before: { ref: 'ops' } }],
    }
    const relation: DiffEntry = {
      type: 'alert-channel-subscription', logicalId: 'signup#ops', physicalId: 7, action: 'DELETE',
      origin: 'unmanaged', foldedInto: { type: 'check', logicalId: 'signup' },
    }
    const lines = planChangeLines([owner, relation], options)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^Delete the .+ on Check: signup, which this project does not manage$/)
  })

  it('lists what the deploy changes before what it baselines, and sums up each kind it leaves out', () => {
    // A first plan of a large project: the two real edits must not be pushed
    // past the window by the resources that only set a baseline.
    const baselines = Array.from({ length: 25 }, (_, index): DiffEntry =>
      ({ type: 'check', logicalId: `b${index}`, physicalId: index, action: 'UPDATE', basis: 'live' }))
    const lines = planChangeLines([
      ...baselines.slice(0, 10),
      { type: 'check', logicalId: 'edited', physicalId: 'e', action: 'UPDATE', basis: 'live', changes: [{ path: '/name', origin: 'code', before: 'Old', after: 'New' }] },
      ...baselines.slice(10),
      { type: 'check', logicalId: 'new', action: 'CREATE' },
    ], options)
    expect(lines.slice(0, 3)).toEqual(['Update Check: edited', 'Create Check: new', 'Set a baseline for Check: b0'])
    expect(lines).toHaveLength(21)
    expect(lines[20]).toBe('Set a baseline for 7 more resource(s); run with --preview to see them all')

    const creates = Array.from({ length: 22 }, (_, index): DiffEntry => ({ type: 'check', logicalId: `c${index}`, action: 'CREATE' }))
    expect(planChangeLines([...baselines.slice(0, 3), ...creates], options)[20])
      .toBe('Create or update 2 more resource(s) and Set a baseline for 3 more resource(s); run with --preview to see them all')
  })
})

/**
 * References (`fromId()`, sent with `member: false`): adding one adds the
 * project's reference, removing one drops it, and the resource stays in
 * Checkly whatever the deploy does.
 */
describe('planChangeLines of references', () => {
  const LOCATION = '7f1c0c1e-5c4d-4b0a-9f2e-0123456789ab'
  const withTypes = {
    ...options,
    prettyTypes: {
      'check': 'Check', 'alert-channel': 'AlertChannel', 'private-location': 'PrivateLocation', 'check-group': 'CheckGroup',
    },
  }
  const auxiliary = [
    { type: 'alert-channel', physicalId: 5, payload: { id: 5, name: 'Email to on-call@example.com' } },
    { type: 'alert-channel', physicalId: 4625, payload: { id: 4625, name: 'Email to throwaway@example.com' } },
    { type: 'private-location', physicalId: LOCATION, payload: { id: LOCATION, name: 'Basement', slugName: 'basement' } },
  ]

  it('names an added and a removed alert channel reference by fromId() and the channel\'s name', () => {
    expect(planChangeLines([
      { type: 'alert-channel', logicalId: 'alert-channel-4625', physicalId: 4625, action: 'CREATE', member: false },
      { type: 'alert-channel', logicalId: 'alert-channel-5', physicalId: 5, action: 'DELETE', member: false },
      { type: 'alert-channel', logicalId: 'pager', physicalId: 8, action: 'DELETE' },
    ], withTypes, { auxiliary })).toEqual([
      'Permanently delete AlertChannel: pager, losing its run history',
      'Remove AlertChannel.fromId(5) (Email to on-call@example.com). The alert channel stays in Checkly',
      'Create AlertChannel.fromId(4625) (Email to throwaway@example.com)',
    ])
  })

  it('names a reference without a name when Checkly gives none', () => {
    expect(planChangeLines([
      { type: 'alert-channel', logicalId: 'alert-channel-5', physicalId: 5, action: 'DELETE', member: false },
    ], withTypes)).toEqual(['Remove AlertChannel.fromId(5). The alert channel stays in Checkly'])
  })

  it('recognises an added reference from the payload when the API does not flag it', () => {
    const entry: DiffEntry = { type: 'alert-channel', logicalId: 'alert-channel-4625', physicalId: 4625, action: 'CREATE' }
    expect(planChangeLines([entry], withTypes, { auxiliary, references: new Set(['alert-channel:alert-channel-4625']) }))
      .toEqual(['Create AlertChannel.fromId(4625) (Email to throwaway@example.com)'])
    expect(planChangeLines([entry], withTypes, { auxiliary })).toEqual(['Create AlertChannel: alert-channel-4625'])
  })

  it('names a reference with a logical id of its own by that id', () => {
    expect(planChangeLines([
      { type: 'alert-channel', logicalId: 'primary', physicalId: 4625, action: 'CREATE', member: false },
      { type: 'alert-channel', logicalId: 'secondary', physicalId: 5, action: 'DELETE', member: false },
    ], withTypes, { auxiliary })).toEqual([
      'Remove AlertChannel reference: secondary (Email to on-call@example.com). The alert channel stays in Checkly',
      'Create AlertChannel reference: primary (Email to throwaway@example.com)',
    ])
  })

  it('names a private location reference by its slug and name, as a pruned location is named', () => {
    expect(planChangeLines([
      {
        type: 'private-location', logicalId: `private-location-${LOCATION}`, physicalId: LOCATION, action: 'DETACH',
        member: false,
      },
      {
        type: 'private-location', logicalId: `private-location-${LOCATION}`, physicalId: LOCATION, action: 'CREATE',
        member: false,
      },
    ], withTypes, { auxiliary })).toEqual([
      'Remove PrivateLocationRef \'basement\' (Basement). The private location stays in Checkly',
      'Create PrivateLocationRef \'basement\' (Basement)',
    ])
  })

  it('spells a private location reference without a slug with its whole id, quoted', () => {
    const unslugged = [{ type: 'private-location', physicalId: LOCATION, payload: { id: LOCATION, name: 'Basement' } }]
    expect(planChangeLines([
      {
        type: 'private-location', logicalId: `private-location-${LOCATION}`, physicalId: LOCATION, action: 'DETACH',
        member: false,
      },
    ], withTypes, { auxiliary: unslugged })).toEqual([
      `Remove PrivateLocation.fromId('${LOCATION}') (Basement). The private location stays in Checkly`,
    ])
  })

  it('names a private location reference with a logical id of its own by that id, the name and the slug', () => {
    expect(planChangeLines([
      { type: 'private-location', logicalId: 'basement-ref', physicalId: LOCATION, action: 'CREATE', member: false },
    ], withTypes, { auxiliary })).toEqual(['Create PrivateLocation reference: basement-ref (Basement (basement))'])
  })

  it('names a reference of another type by its logical id', () => {
    expect(planChangeLines([
      { type: 'check-group', logicalId: 'shared-group', physicalId: 12, action: 'DELETE', member: false },
      { type: 'check-group', logicalId: 'other-group', physicalId: 13, action: 'CREATE', member: false },
    ], withTypes)).toEqual([
      'Remove CheckGroup reference: shared-group. The check group stays in Checkly',
      'Create CheckGroup reference: other-group',
    ])
  })

  it('names an alert channel reference whose id fromId() cannot take by its logical id', () => {
    expect(planChangeLines([
      { type: 'alert-channel', logicalId: 'alert-channel-abc', physicalId: 'abc', action: 'DELETE', member: false },
    ], withTypes)).toEqual(['Remove AlertChannel reference: alert-channel-abc. The alert channel stays in Checkly'])
  })

  it('finds no name for an id that is also an Object property', () => {
    expect(planChangeLines([
      {
        type: 'private-location', logicalId: 'private-location-constructor', physicalId: 'constructor',
        action: 'DELETE', member: false,
      },
    ], withTypes, { auxiliary })).toEqual([
      'Remove PrivateLocation.fromId(\'constructor\'). The private location stays in Checkly',
    ])
  })

  it('counts a removed reference as a change', () => {
    expect(planHasNoChanges([
      { type: 'alert-channel', logicalId: 'alert-channel-5', physicalId: 5, action: 'DELETE', member: false },
    ], withTypes)).toBe(false)
  })
})

/**
 * The plan as the agent envelope carries it: every entry and every changed
 * property, without the state the terminal rendering needs.
 */
describe('reducePlanForAgent', () => {
  it('drops the deployed state and the redaction table that applies to it', () => {
    const [reduced] = reducePlanForAgent([
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{ path: '/name', origin: 'code', before: 'a', after: 'b' }],
        before: { id: 'x' },
        redactions: [{ path: '/request/basicAuth/password', kind: 'value' }],
      },
    ])
    expect(reduced).toEqual({
      type: 'check',
      logicalId: 'api',
      action: 'UPDATE',
      changes: [{ path: '/name', origin: 'code', before: 'a', after: 'b' }],
    })
  })
})

/**
 * What `--fail-on-drift` refuses to overwrite: properties changed in Checkly
 * and resources deleted there since the last planned deploy.
 */
describe('findDrift', () => {
  it('finds nothing in a plan of code changes only', () => {
    expect(findDrift([{
      type: 'check',
      logicalId: 'api',
      action: 'UPDATE',
      changes: [{ path: '/name', origin: 'code', before: 'a', after: 'b' }],
    }], options)).toEqual([])
  })

  it('reports the properties changed in Checkly, also those the code changed too', () => {
    expect(findDrift([{
      type: 'check',
      logicalId: 'api',
      action: 'UPDATE',
      changes: [
        { path: '/name', origin: 'code', before: 'a', after: 'b' },
        { path: '/frequency', origin: 'remote', before: 10, after: 5 },
        { path: '/muted', origin: 'both', before: false, after: true, remote: { before: false, after: false } },
      ],
    }], options)).toEqual([{ type: 'check', logicalId: 'api', deleted: false, paths: ['/frequency', '/muted'] }])
  })

  it('leaves a path both sides moved to the same value, but not a secret or a cause', () => {
    expect(findDrift([{
      type: 'check',
      logicalId: 'api',
      action: 'UPDATE',
      changes: [
        { path: '/name', origin: 'both', before: 'a', after: 'b', remote: { before: 'a', after: 'b' } },
        { path: '/script', origin: 'both', cause: 'bundle' },
        {
          path: '/environmentVariables',
          origin: 'both',
          before: [{ $masked: 'same' }],
          after: [{ $masked: 'changed' }],
          remote: { before: [{ $masked: 'same' }], after: [{ $masked: 'changed' }] },
          secret: true,
        },
      ],
    }], options)).toEqual([{
      type: 'check',
      logicalId: 'api',
      deleted: false,
      paths: ['/script', '/environmentVariables'],
    }])
  })

  it('reports a resource deleted in Checkly, which the deploy creates again', () => {
    expect(findDrift([
      { type: 'check', logicalId: 'gone', action: 'CREATE', origin: 'remote' },
      { type: 'check', logicalId: 'new', action: 'CREATE', origin: 'code' },
    ], options)).toEqual([{ type: 'check', logicalId: 'gone', deleted: true, paths: [] }])
  })

  it('reports a relation\'s drift on the resource it is folded into, once, by the list', () => {
    const owner = { type: 'check', logicalId: 'api' }
    expect(findDrift([
      {
        ...owner,
        action: 'UPDATE',
        changes: [
          { path: '/name', origin: 'remote', before: 'API', after: 'Renamed' },
          { path: '/alertChannels/a1b2c3', origin: 'remote', before: { alertChannel: { $ref: 'ops' }, activated: true } },
          { path: '/alertChannels/d4e5f6', origin: 'remote', before: { alertChannel: { $id: '7' }, activated: true } },
          { path: '/privateLocations/0a1b2c', origin: 'remote', before: { privateLocation: { $ref: 'dc' } } },
        ],
      },
      { type: 'alert-channel-subscription', logicalId: 'api#ops', action: 'CREATE', origin: 'remote', foldedInto: owner },
      {
        type: 'private-location-check-assignment',
        logicalId: 'api#dc',
        action: 'CREATE',
        origin: 'remote',
        foldedInto: owner,
      },
    ], options)).toEqual([{ ...owner, deleted: false, paths: ['/name', '/alertChannels', '/privateLocations'] }])
  })

  it('names a subscription switched off in Checkly by the list, from either entry', () => {
    const owner = { type: 'check-group', logicalId: 'group' }
    const switchedOff: DiffChange = {
      path: '/alertChannels/a1b2c3',
      origin: 'remote',
      before: { alertChannel: { $ref: 'ops' }, activated: true },
      after: { alertChannel: { $ref: 'ops' }, activated: false },
    }
    const subscription: DiffEntry = {
      type: 'alert-channel-subscription',
      logicalId: 'group#ops',
      action: 'UPDATE',
      changes: [{ path: '/activated', origin: 'remote', before: true, after: false }],
      foldedInto: owner,
    }
    const expected = [{ ...owner, deleted: false, paths: ['/alertChannels'] }]
    expect(findDrift([{ ...owner, action: 'UPDATE', changes: [switchedOff] }, subscription], options)).toEqual(expected)
    // An older Checkly reports the switch-off on the subscription alone.
    expect(findDrift([{ ...owner, action: 'UNCHANGED' }, subscription], options)).toEqual(expected)
  })

  it('says once in the --fail-on-drift lines which lists were changed in Checkly', () => {
    const owner = { type: 'check', logicalId: 'api' }
    expect(driftLines(findDrift([
      { ...owner, action: 'UPDATE', changes: [{ path: '/alertChannels/a1b2c3', origin: 'remote', before: {} }] },
      { type: 'alert-channel-subscription', logicalId: 'api#ops', action: 'CREATE', origin: 'remote', foldedInto: owner },
    ], options), options)).toEqual(['Check: api was changed in Checkly (/alertChannels); this deploy would overwrite it'])
  })

  it('leaves relations the project does not manage alone, pruned or not', () => {
    const owner = { type: 'check', logicalId: 'api' }
    expect(findDrift([
      {
        ...owner,
        action: 'UNCHANGED',
        changes: [{ path: '/alertChannels/7', origin: 'unmanaged', before: { ref: 'ops' } }],
      },
      { type: 'alert-channel-subscription', logicalId: 'api#ops', action: 'DELETE', origin: 'unmanaged', foldedInto: owner },
    ], options)).toEqual([])
  })
})

describe('unbaselinedResources', () => {
  it('counts the declared resources compared with what is live, not the relations folded into them', () => {
    const owner = { type: 'check', logicalId: 'api' }
    expect(unbaselinedResources([
      { ...owner, action: 'UPDATE', basis: 'live' },
      { type: 'check', logicalId: 'other', action: 'UPDATE' },
      { type: 'alert-channel-subscription', logicalId: 'api#ops', action: 'UPDATE', basis: 'live', foldedInto: owner },
    ], options)).toBe(1)
  })
})

describe('driftLines', () => {
  it('says what changed in Checkly and what the deploy would do about it', () => {
    expect(driftLines([
      { type: 'check', logicalId: 'api', deleted: false, paths: ['/frequency', '/muted'] },
      { type: 'check', logicalId: 'gone', deleted: true, paths: [] },
    ], options)).toEqual([
      'Check: api was changed in Checkly (/frequency, /muted); this deploy would overwrite it',
      'Check: gone was deleted in Checkly; this deploy would create it again',
    ])
  })
})

/**
 * What the deploy prunes is read off the plan's pruned entries, per check or
 * group, never off --prune-unmanaged-relations: Checkly removes the private
 * locations the code does not declare without the flag.
 */
describe('pruned private locations', () => {
  const pruned = (type: string, id: string, logicalId = 'api'): DiffEntry => ({
    type,
    logicalId: `unmanaged:${id}`,
    physicalId: id,
    action: 'DELETE',
    origin: 'unmanaged',
    foldedInto: { type: 'check', logicalId },
  })
  const owner: DiffEntry = {
    type: 'check',
    logicalId: 'api',
    physicalId: 'a1',
    action: 'UNCHANGED',
    changes: [
      { path: '/alertChannels/k1', origin: 'unmanaged', before: { alertChannel: { $id: 99 }, activated: true } },
      { path: '/privateLocations/k2', origin: 'unmanaged', before: { privateLocation: { $id: 'pl-1' } } },
    ],
    before: {
      privateLocationAssignments: [{ id: 'pa1', privateLocationId: 'pl-1', checkId: 'a1' }],
    },
  }

  it('names the lists of an owner whose elements the plan prunes, and no other owner\'s', () => {
    const diff = [owner, pruned('private-location-check-assignment', 'pa1'), pruned('alert-channel-subscription', '5', 'other')]
    expect([...prunedOn(owner, diff)]).toEqual(['privateLocations'])
    expect([...prunedOn({ type: 'check', logicalId: 'other' }, diff)]).toEqual(['alertChannels'])
    expect(prunedOn({ type: 'check', logicalId: 'third' }, diff).size).toBe(0)
  })

  it('names a removed private location by its slug and name, and the check it is removed from', () => {
    const diff = [owner, pruned('private-location-check-assignment', 'pa1')]
    const auxiliary = [{ type: 'private-location', physicalId: 'pl-1', payload: { id: 'pl-1', name: 'Basement', slugName: 'basement' } }]
    expect(planChangeLines(diff, options, { auxiliary })).toEqual([
      'Remove the private location \'basement\' (Basement), which is not in the code, from Check: api',
    ])
    // By its id without names, and without the deployed rows as "a private location".
    expect(planChangeLines(diff, options)).toEqual([
      'Remove the private location pl-1, which is not in the code, from Check: api',
    ])
    expect(planChangeLines([{ ...owner, before: undefined }, diff[1]], options)).toEqual([
      'Remove a private location, which is not in the code, from Check: api',
    ])
  })

  it('counts a check\'s private location the deploy prunes as drift, whatever the flags, for the deploy only', () => {
    const remote: DiffEntry = {
      type: 'check', logicalId: 'b', physicalId: 'b1', action: 'UPDATE',
      changes: [{ path: '/name', origin: 'remote', before: 'B', after: 'B2' }],
    }
    const diff = [owner, pruned('private-location-check-assignment', 'pa1'), pruned('alert-channel-subscription', '5'),
      remote, pruned('private-location-check-assignment', 'pb1', 'b')]
    expect(findDeployDrift(diff, options)).toEqual([
      { type: 'check', logicalId: 'api', deleted: false, paths: ['/privateLocations'] },
      { type: 'check', logicalId: 'b', deleted: false, paths: ['/name', '/privateLocations'] },
    ])
    // The drift `checkly pull` shares leaves them out: a pull writes them into the code.
    expect(findDrift(diff, options)).toEqual([
      { type: 'check', logicalId: 'b', deleted: false, paths: ['/name'] },
    ])
  })

  describe('of a check group', () => {
    const group: DiffEntry = {
      type: 'check-group',
      logicalId: 'grp',
      physicalId: 42,
      action: 'UNCHANGED',
      changes: [{ path: '/privateLocations/k1', origin: 'unmanaged', before: { privateLocation: { $id: 'pl-1' } } }],
      before: { privateLocationAssignments: [{ id: 'ga1', privateLocationId: 'pl-1', groupId: 42 }] },
    }
    const assignment: DiffEntry = {
      type: 'private-location-group-assignment',
      logicalId: 'unmanaged:ga1',
      physicalId: 'ga1',
      action: 'DELETE',
      origin: 'unmanaged',
      foldedInto: { type: 'check-group', logicalId: 'grp' },
    }
    const groupOptions = { prettyTypes: { 'check-group': 'CheckGroup' }, foldedTypes: [] }

    it('names the location removed from the group, and the group', () => {
      const auxiliary = [{ type: 'private-location', physicalId: 'pl-1', payload: { id: 'pl-1', name: 'Basement', slugName: 'basement' } }]
      expect(planChangeLines([group, assignment], groupOptions, { auxiliary })).toEqual([
        'Remove the private location \'basement\' (Basement), which is not in the code, from CheckGroup: grp',
      ])
      expect([...prunedOn(group, [group, assignment])]).toEqual(['privateLocations'])
    })

    it('counts it as drift of the group', () => {
      expect(findDeployDrift([group, assignment], groupOptions)).toEqual([
        { type: 'check-group', logicalId: 'grp', deleted: false, paths: ['/privateLocations'] },
      ])
    })
  })
})
