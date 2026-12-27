import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import {
  generateConstructDiff,
  generateConstructFiles,
  type GenerateDiffChange,
  type GenerateDiffInput,
  type GenerateDiffLine,
  type GenerateDiffOptions,
  type GenerateDiffRedaction,
} from '../index.js'
import { DECLARABLE_RESOURCES } from './helpers/declarable-resources.js'

/**
 * `generateConstructDiff`: a resource's drift as a construct diff, the
 * construct its last deploy left (`-`) against the construct Checkly has now
 * (`+`). The fixtures are the import format, as the resource is stored now,
 * and the deployed resource and changes in a deploy plan's vocabulary.
 */

const CHANGED = { $masked: 'changed' }
const SAME = { $masked: 'same' }

const CHECK_RULES: GenerateDiffRedaction[] = [
  { path: '/environmentVariables/*/value', kind: 'value', when: 'lockedOrSecret' },
  { path: '/request/headers/*/value', kind: 'value', when: 'lockedOrSecret' },
  { path: '/request/basicAuth/password', kind: 'value' },
]

/** An API check as Checkly has it now, in the import format. */
function apiCheck (overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'chk-uuid',
    checkType: 'API',
    name: 'Orders API',
    frequency: 10,
    activated: true,
    muted: false,
    shouldFail: false,
    locations: ['eu-west-1', 'us-east-1'],
    tags: ['api'],
    groupId: null,
    runtimeId: '2025.04',
    retryStrategy: null,
    doubleCheck: false,
    runParallel: false,
    useGlobalAlertSettings: true,
    environmentVariables: [
      { key: 'REGION', value: 'eu', locked: false, secret: false },
    ],
    request: {
      method: 'GET',
      url: 'https://api.example.com/orders',
      body: '',
      bodyType: 'NONE',
      headers: [],
      queryParameters: [],
      assertions: [],
      basicAuth: { username: '', password: '' },
      followRedirects: true,
      skipSSL: false,
      ipFamily: 'IPv4',
    },
    alertChannelSubscriptions: [],
    privateLocationAssignments: [],
    ...overrides,
  }
}

/**
 * The drift of an API check. Unless a test passes its own `deployed`, the
 * deployed resource is the current payload: every change in such a test is
 * reported at the path whose value it names, which the change alone decides.
 */
function drift (
  payload: Record<string, unknown>,
  changes: GenerateDiffChange[],
  extra: Partial<GenerateDiffInput> = {},
  options?: GenerateDiffOptions,
): GenerateDiffLine[] {
  return generateConstructDiff({
    resource: { type: 'check', logicalId: 'orders-api', payload },
    deployed: structuredClone(payload),
    changes,
    redactions: CHECK_RULES,
    ...extra,
  }, options)
}

/** The lines with the marker a unified diff gives each one, so the assertions read like the diff. */
function plain (lines: GenerateDiffLine[]): string[] {
  return lines.map(line => {
    switch (line.kind) {
      case 'add': return `+${line.text}`
      case 'remove': return `-${line.text}`
      case 'context': return ` ${line.text}`
      case 'hunk': return '@@'
      case 'nested': return `  ${plain([line.line])[0]}`
      case 'reason': return `reason: ${line.text}`
      default: return `note: ${line.text}`
    }
  })
}

const changedLines = (lines: string[]) => lines.filter(line => /^[-+]/.test(line))

describe('generateConstructDiff', () => {
  it('shows the deployed construct removed and the current one added', () => {
    const lines = plain(drift(apiCheck({ name: 'New', frequency: 10 }), [
      { path: '/name', before: 'Old', after: 'New' },
      { path: '/frequency', before: 5, after: 10 },
    ]))
    expect(lines[0]).toBe('@@')
    expect(changedLines(lines)).toEqual([
      '-  name: \'Old\',',
      '+  name: \'New\',',
      '-  frequency: Frequency.EVERY_5M,',
      '+  frequency: Frequency.EVERY_10M,',
    ])
    const text = lines.join('\n')
    expect(text).not.toContain('changed in Checkly')
    expect(text).not.toContain('overwritten')
  })

  it('pairs a value moved to its default with the value it had', () => {
    const lines = plain(drift(apiCheck({ muted: false }), [{ path: '/muted', before: true, after: false }]))
    expect(changedLines(lines)).toEqual(['-  muted: true,', '+  muted: false,'])
  })

  it('pairs a value moved away from its default with the default', () => {
    const payload = apiCheck({ activated: false })
    ;(payload.request as Record<string, unknown>).followRedirects = false
    const lines = plain(drift(payload, [
      { path: '/activated', before: true, after: false },
      { path: '/request/followRedirects', before: true, after: false },
    ]))
    expect(changedLines(lines)).toEqual([
      '-  activated: true,',
      '+  activated: false,',
      '-    followRedirects: true,',
      '+    followRedirects: false,',
    ])
  })

  it('writes an unchanged default without project defaults, leaves it out with defaults that agree', () => {
    const changes = [{ path: '/name', before: 'Old', after: 'Orders API' }]
    // Unknown defaults: every property, as the code generated for the resource reads.
    const bare = plain(drift(apiCheck(), changes, {}, { context: Infinity }))
    expect(bare).toContain('   muted: false,')
    const none = plain(drift(apiCheck(), changes, {}, { context: Infinity, projectDefaults: {} }))
    expect(none.join('\n')).not.toContain('muted')
    const withDefaults = plain(drift(apiCheck(), changes, {}, {
      context: Infinity,
      projectDefaults: { checks: { muted: true } },
    }))
    expect(withDefaults).toContain('   muted: false,')
  })

  it('marks a rotated locked variable on the current side, masked on both, never valued', () => {
    const payload = apiCheck({
      environmentVariables: [
        { key: 'API_KEY', value: 'current-plaintext', locked: true, secret: false },
        { key: 'REGION', value: 'eu', locked: false, secret: false },
      ],
    })
    const lines = plain(drift(payload, [{
      path: '/environmentVariables',
      secret: true,
      before: [{ key: 'API_KEY', value: SAME, locked: true, secret: false }, { key: 'REGION', value: 'eu', locked: false, secret: false }],
      after: [{ key: 'API_KEY', value: CHANGED, locked: true, secret: false }, { key: 'REGION', value: 'eu', locked: false, secret: false }],
    }]))
    expect(changedLines(lines)).toEqual([
      '-      value: \'********\',',
      '+      value: \'******** (changed)\',',
    ])
    const text = lines.join('\n')
    expect(text).not.toContain('current-plaintext')
    expect(text).not.toContain('secret changed')
    expect(text).not.toContain('#')
  })

  it('spells out a variable\'s lock flag when it was flipped, without printing either value', () => {
    const payload = apiCheck({
      environmentVariables: [{ key: 'API_KEY', value: 'current-plaintext', locked: true, secret: false }],
    })
    const lines = plain(drift(payload, [{
      path: '/environmentVariables',
      secret: true,
      before: [{ key: 'API_KEY', value: SAME, locked: false, secret: false }],
      after: [{ key: 'API_KEY', value: SAME, locked: true, secret: false }],
    }]))
    expect(changedLines(lines)).toEqual(['-      locked: false,', '+      locked: true,'])
    expect(lines.join('\n')).not.toContain('current-plaintext')
    expect(lines.at(-1)).toBe('note: secret changed: /environmentVariables')
  })

  it('renders a locked variable whose value the payload holds as null', () => {
    const payload = apiCheck({
      name: 'New',
      environmentVariables: [{ key: 'API_KEY', value: null, locked: true, secret: false }],
    })
    const lines = plain(drift(payload, [{ path: '/name', before: 'Old', after: 'New' }], {}, { context: Infinity }))
    expect(lines.some(line => line.startsWith('reason:'))).toBe(false)
    expect(lines).toContain('       value: \'********\',')
  })

  it('lists the changes when no redaction rule reaches a secret change', () => {
    const lines = plain(drift(apiCheck({ name: 'New' }), [
      { path: '/name', before: 'Old', after: 'New' },
      { path: '/environmentVariables', secret: true, before: [{ key: 'API_KEY', value: SAME }], after: [] },
    ], { redactions: [] }))
    expect(lines).toEqual([
      'note: /name: "Old" -> "New"',
      'note: secret changed: /environmentVariables',
    ])
  })

  it('masks a moved scalar secret on both sides and marks it on the current one', () => {
    const payload = apiCheck()
    ;(payload.request as Record<string, unknown>).basicAuth = { username: 'admin', password: 'current-password' }
    const lines = plain(drift(payload, [{
      path: '/request/basicAuth/password',
      secret: true,
      before: CHANGED,
      after: CHANGED,
    }]))
    expect(changedLines(lines)).toEqual([
      '-      password: \'********\',',
      '+      password: \'******** (changed)\',',
    ])
    expect(lines.join('\n')).not.toContain('current-password')
  })

  describe('references', () => {
    const references = [
      { type: 'check-group', logicalId: 'grp-a', physicalId: 41, name: 'Backend' },
      { type: 'check-group', logicalId: 'grp-b', physicalId: 42, name: 'Frontend' },
    ]

    it('renders a changed reference as fromId() on both sides, with the names', () => {
      const lines = plain(drift(apiCheck({ groupId: 42 }), [
        { path: '/groupId', before: { $ref: 'grp-a' }, after: { $ref: 'grp-b' } },
      ], { references }))
      expect(changedLines(lines)).toEqual([
        '-  group: CheckGroupV2.fromId(41), // Backend',
        '+  group: CheckGroupV2.fromId(42), // Frontend',
      ])
    })

    it('notes a reference it cannot resolve and renders the rest', () => {
      const lines = plain(drift(apiCheck({ groupId: 42, name: 'New' }), [
        { path: '/name', before: 'Old', after: 'New' },
        { path: '/groupId', before: { $ref: 'grp-unknown' }, after: { $ref: 'grp-b' } },
      ], { references }))
      expect(changedLines(lines)).toEqual(['-  name: \'Old\',', '+  name: \'New\','])
      expect(lines.at(-1)).toBe('note: /groupId: {"$ref":"grp-unknown"} -> {"$ref":"grp-b"}')
    })
  })

  describe('friends', () => {
    const SOURCE = 'src/checks/orders.check.ts'
    const references = [
      { type: 'check-group', logicalId: 'grp-a', physicalId: 41, name: 'Backend' },
      { type: 'check-group', logicalId: 'grp-b', physicalId: 42, name: 'Frontend' },
    ]
    const group = (physicalId: number, name: string, file: string, kind: 'named' | 'default' | 'local') => ({
      type: 'check-group' as const, logicalId: name, physicalId, variable: { name, file, kind },
    })
    const groupChange = (friends: GenerateDiffInput['friends'], sourceFile?: string) => plain(drift(
      apiCheck({ groupId: 42 }),
      [{ path: '/groupId', before: { $ref: 'grp-a' }, after: { $ref: 'grp-b' } }],
      {
        references,
        friends,
        resource: { type: 'check', logicalId: 'orders-api', payload: apiCheck({ groupId: 42 }), sourceFile },
      },
    ))

    it('renders a changed reference by the variables of the friends on both sides', () => {
      expect(changedLines(groupChange([
        group(41, 'backend', 'src/groups.ts', 'named'),
        group(42, 'frontend', 'src/groups.ts', 'default'),
      ], SOURCE))).toEqual(['-  group: backend,', '+  group: frontend,'])
    })

    it('uses a variable only its own file can use where the source file is that file, fromId() elsewhere', () => {
      expect(changedLines(groupChange([
        group(41, 'backend', 'src/groups.ts', 'local'),
        group(42, 'frontend', SOURCE, 'local'),
      ], SOURCE))).toEqual(['-  group: CheckGroupV2.fromId(41), // Backend', '+  group: frontend,'])
    })

    it('renders a same-file aliased export by its own variable, and another file\'s by its export name', () => {
      expect(changedLines(groupChange([
        { ...group(41, 'backend', 'src/groups.ts', 'named'), variable: { name: 'backend', file: 'src/groups.ts', kind: 'named', local: 'backendGroup' } },
        { ...group(42, 'frontend', SOURCE, 'named'), variable: { name: 'frontend', file: SOURCE, kind: 'named', local: 'frontendGroup' } },
      ], SOURCE))).toEqual(['-  group: backend,', '+  group: frontendGroup,'])
    })

    it('renders fromId() for a friend without a valid variable, and without friends as before', () => {
      const unchanged = ['-  group: CheckGroupV2.fromId(41), // Backend', '+  group: CheckGroupV2.fromId(42), // Frontend']
      expect(changedLines(groupChange([{ ...group(42, 'frontend', SOURCE, 'named'), variable: undefined as any }], SOURCE)))
        .toEqual(unchanged)
      expect(changedLines(groupChange(undefined, SOURCE))).toEqual(unchanged)
    })

    it('matches a group whose physical ID is given as a string, and reports a skipped friend once', () => {
      const skipped: unknown[] = []
      const invalid = { ...group(41, 'backend', 'src/groups.ts', 'named'), physicalId: 'forty-one' as any }
      const lines = plain(drift(
        apiCheck({ groupId: 42 }),
        [{ path: '/groupId', before: { $ref: 'grp-a' }, after: { $ref: 'grp-b' } }],
        {
          references,
          friends: [invalid, { ...group(42, 'frontend', 'src/groups.ts', 'named'), physicalId: '42' as any }],
          resource: { type: 'check', logicalId: 'orders-api', payload: apiCheck({ groupId: 42 }), sourceFile: SOURCE },
        },
        { onSkippedFriend: friend => skipped.push(friend) },
      ))
      expect(changedLines(lines)).toEqual(['-  group: CheckGroupV2.fromId(41), // Backend', '+  group: frontend,'])
      expect(skipped).toEqual([invalid])
    })

    it('renders an alert channel and a private location by their friends\' variables on both sides alike', () => {
      const RACK = 'bbbbbbbb-0000-4000-8000-000000000002'
      const payload = apiCheck({
        name: 'New',
        alertChannelSubscriptions: [{ id: 1, alertChannelId: 7, checkId: 'chk-uuid', activated: true }],
        privateLocationAssignments: [{ id: 5, privateLocationId: RACK, checkId: 'chk-uuid' }],
      })
      const lines = plain(drift(payload, [{ path: '/name', before: 'Old', after: 'New' }], {
        resource: { type: 'check', logicalId: 'orders-api', payload, sourceFile: SOURCE },
        // A friend wins over the slug the auxiliary location would render as.
        auxiliary: [{ type: 'private-location', physicalId: RACK, payload: { id: RACK, name: 'Rack 2', slugName: 'rack-2' } }],
        friends: [
          { type: 'alert-channel', logicalId: 'ops', physicalId: 7, variable: { name: 'ops', file: 'src/alerts.ts', kind: 'default' } },
          { type: 'private-location', logicalId: 'rack', physicalId: RACK, variable: { name: 'rack', file: SOURCE, kind: 'local' } },
        ],
      }, { context: Infinity }))
      expect(lines).toContain('     ops,')
      expect(lines).toContain('     rack,')
      expect(changedLines(lines)).toEqual(['-  name: \'Old\',', '+  name: \'New\','])
    })
  })

  it('shows a set\'s deployed elements, those still there in the current order', () => {
    const payload = apiCheck({ tags: ['new-tag', 'api'], locations: ['eu-west-1'] })
    const lines = plain(drift(payload, [
      { path: '/tags/1a2b3c', after: 'new-tag' },
      { path: '/tags/4d5e6f', before: 'old-tag' },
      { path: '/locations/3c4d5e', before: 'us-east-1' },
    ], { deployed: apiCheck({ tags: ['api', 'old-tag'], locations: ['us-east-1', 'eu-west-1'] }) }))
    expect(changedLines(lines)).toEqual([
      '-    \'us-east-1\',',
      '+    \'new-tag\',',
      '-    \'old-tag\',',
    ])
    expect(lines.filter(line => line.startsWith('note:'))).toEqual([])
  })

  it('renders the current alert channel subscriptions on both sides alike', () => {
    const lines = plain(drift(apiCheck({
      name: 'New',
      alertChannelSubscriptions: [{ id: 1, alertChannelId: 7, checkId: 'chk-uuid', activated: true }],
    }), [{ path: '/name', before: 'Old', after: 'New' }], {
      references: [],
    }, { referencedNames: { 'alert-channel': { 7: 'Ops email' } }, context: Infinity }))
    expect(lines).toContain('     AlertChannel.fromId(7), // Ops email')
    expect(changedLines(lines)).toEqual(['-  name: \'Old\',', '+  name: \'New\','])
  })

  describe('alert channel subscriptions changed since the deploy', () => {
    const SOURCE = 'src/checks/orders.check.ts'
    const subscribed = (...channels: number[]) => channels.map((alertChannelId, index) =>
      ({ id: index + 1, alertChannelId, checkId: 'chk-uuid', activated: true }))
    const names = { 'alert-channel': { 7: 'Ops email', 8: 'On-call SMS' } }

    it('draws a channel subscribed since the deploy without any other change', () => {
      const lines = plain(drift(apiCheck({ alertChannelSubscriptions: subscribed(7, 8) }), [], {
        deployedAlertChannelSubscriptions: [{ alertChannelId: 7 }],
      }, { referencedNames: names }))
      expect(changedLines(lines)).toEqual(['+    AlertChannel.fromId(8), // On-call SMS'])
      expect(lines.filter(line => line.startsWith('note:'))).toEqual([])
    })

    it('draws a channel unsubscribed since the deploy by its friend\'s variable', () => {
      const payload = apiCheck({ alertChannelSubscriptions: subscribed(7) })
      const lines = plain(drift(payload, [], {
        resource: { type: 'check', logicalId: 'orders-api', payload, sourceFile: SOURCE },
        friends: [
          { type: 'alert-channel', logicalId: 'ops', physicalId: 7, variable: { name: 'ops', file: 'src/alerts.ts', kind: 'named' } },
          { type: 'alert-channel', logicalId: 'sms', physicalId: 8, variable: { name: 'sms', file: 'src/alerts.ts', kind: 'named' } },
        ],
        deployedAlertChannelSubscriptions: [{ alertChannelId: 7 }, { alertChannelId: 8 }],
      }))
      expect(changedLines(lines)).toEqual(['-    sms,'])
    })

    it('draws a channel unsubscribed since the deploy as fromId(), named from the references', () => {
      const lines = plain(drift(apiCheck({ alertChannelSubscriptions: subscribed(7) }), [], {
        references: [{ type: 'alert-channel', logicalId: 'sms', physicalId: 8, name: 'On-call SMS' }],
        deployedAlertChannelSubscriptions: [{ alertChannelId: '8' }, { alertChannelId: 7 }],
      }))
      expect(changedLines(lines)).toEqual(['-    AlertChannel.fromId(8), // On-call SMS'])
    })

    it('draws a check group\'s channels as the deploy left them against those it has now', () => {
      const group = {
        id: 41,
        name: 'Backend',
        activated: true,
        muted: false,
        concurrency: 3,
        locations: ['eu-west-1'],
        tags: [],
        doubleCheck: false,
        retryStrategy: null,
        alertChannelSubscriptions: [{ id: 1, alertChannelId: 8, groupId: 41, activated: true }],
      }
      const lines = plain(generateConstructDiff({
        resource: { type: 'check-group', logicalId: 'grp-1', payload: group },
        deployed: structuredClone(group),
        changes: [],
        redactions: [],
        deployedAlertChannelSubscriptions: [{ alertChannelId: 7 }],
      }, { referencedNames: names }))
      expect(changedLines(lines)).toEqual([
        '-    AlertChannel.fromId(7), // Ops email',
        '+    AlertChannel.fromId(8), // On-call SMS',
      ])
    })

    it('draws the subscriptions beside a changed property', () => {
      const lines = plain(drift(apiCheck({ name: 'New', alertChannelSubscriptions: subscribed(8) }), [
        { path: '/name', before: 'Old', after: 'New' },
      ], {
        deployedAlertChannelSubscriptions: [{ alertChannelId: 7 }],
      }, { referencedNames: names }))
      expect(changedLines(lines)).toEqual([
        '-  name: \'Old\',',
        '+  name: \'New\',',
        '-    AlertChannel.fromId(7), // Ops email',
        '+    AlertChannel.fromId(8), // On-call SMS',
      ])
    })

    it('draws the subscriptions beside a change named only by its cause, which follows as a note', () => {
      const lines = plain(drift(apiCheck({ alertChannelSubscriptions: subscribed(8) }), [
        { path: '/codeBundle', cause: 'code bundle' },
      ], {
        deployedAlertChannelSubscriptions: [{ alertChannelId: 7 }],
      }, { referencedNames: names }))
      expect(changedLines(lines)).toEqual([
        '-    AlertChannel.fromId(7), // Ops email',
        '+    AlertChannel.fromId(8), // On-call SMS',
      ])
      expect(lines.at(-1)).toBe('note: /codeBundle: changed (code bundle)')
    })

    it('returns nothing when the channels are the same, in any order and spelling', () => {
      expect(drift(apiCheck({ alertChannelSubscriptions: subscribed(7, 8) }), [], {
        deployedAlertChannelSubscriptions: [{ alertChannelId: '8' }, { alertChannelId: 7 }],
      })).toEqual([])
    })

    it('counts a subscription switched off as none', () => {
      const lines = plain(drift(apiCheck({
        alertChannelSubscriptions: [{ id: 1, alertChannelId: 7, checkId: 'chk-uuid', activated: false }],
      }), [], {
        deployedAlertChannelSubscriptions: [{ alertChannelId: 7 }],
      }, { referencedNames: names }))
      expect(changedLines(lines)).toContain('-    AlertChannel.fromId(7), // Ops email')
    })

    it('renders the current channels on both sides without the deployed ones, as before', () => {
      const payload = apiCheck({ name: 'New', alertChannelSubscriptions: subscribed(8) })
      const changes = [{ path: '/name', before: 'Old', after: 'New' }]
      expect(drift(payload, [])).toEqual([])
      expect(changedLines(plain(drift(payload, changes)))).toEqual(['-  name: \'Old\',', '+  name: \'New\','])
    })

    it('ignores the deployed channels for a resource that has no subscriptions', () => {
      const channel = generateConstructDiff({
        resource: { type: 'alert-channel', logicalId: 'ops', payload: { id: 7, type: 'EMAIL', config: { address: 'ops@example.com' } } },
        deployed: { type: 'EMAIL', config: { address: 'ops@example.com' } },
        changes: [],
        redactions: [],
        deployedAlertChannelSubscriptions: [{ alertChannelId: 7 }],
      })
      expect(channel).toEqual([])
    })

    it('ignores an entry without a usable id, and a channel listed twice counts once', () => {
      const lines = plain(drift(apiCheck({ alertChannelSubscriptions: subscribed(7) }), [], {
        deployedAlertChannelSubscriptions: [
          { alertChannelId: 7 },
          { alertChannelId: '7' },
          { alertChannelId: 'ops' },
          { alertChannelId: Number.NaN },
          null as any,
          {} as any,
        ],
      }))
      expect(lines).toEqual([])
      expect(plain(drift(apiCheck({ alertChannelSubscriptions: subscribed(7) }), [], {
        deployedAlertChannelSubscriptions: 'nope' as any,
      }))).toEqual([])
    })

    it('notes the moved subscriptions when the resource cannot be rendered', () => {
      const lines = plain(drift(apiCheck({ alertChannelSubscriptions: subscribed(8) }), [], {
        deployed: null as any,
        deployedAlertChannelSubscriptions: [{ alertChannelId: 7 }],
      }))
      expect(lines).toEqual([
        'reason: (the resource as deployed is not available)',
        'note: /alertChannels: changed',
      ])
    })

    it('notes the moved subscriptions when the construct diff is too large', () => {
      const lines = plain(drift(apiCheck({ alertChannelSubscriptions: subscribed(8) }), [], {
        deployedAlertChannelSubscriptions: [{ alertChannelId: 7 }],
      }, { maxLines: 3 }))
      expect(lines).toEqual(['note: /alertChannels: changed'])
    })
  })

  it('notes a script whose deployed text is reported only by its hash, with no text diff', () => {
    const lines = plain(drift(apiCheck({ localSetupScript: 'console.log("now")' }), [
      { path: '/localSetupScript', before: { $hash: 'aaa' }, after: { $hash: 'bbb' } },
    ]))
    expect(lines).toEqual(['note: /localSetupScript: changed in Checkly (the deployed text is not available)'])
  })

  it('shows the text diff of a script whose deployed text is reported', () => {
    const lines = plain(drift(apiCheck({ localSetupScript: 'console.log("now")\n' }), [
      { path: '/localSetupScript', before: 'console.log("then")\n', after: 'console.log("now")\n' },
    ]))
    expect(lines).toEqual([
      'note: /localSetupScript:',
      '  @@',
      '  -console.log("then")',
      '  +console.log("now")',
    ])
  })

  it('keeps a hashed value inside the construct as it is now, with a note', () => {
    const payload = apiCheck({ name: 'New' })
    ;(payload.request as Record<string, unknown>).body = 'x'.repeat(300)
    const lines = plain(drift(payload, [
      { path: '/name', before: 'Old', after: 'New' },
      { path: '/request/body', before: { $hash: 'aaa' }, after: { $hash: 'bbb' } },
    ]))
    expect(changedLines(lines)).toEqual(['-  name: \'Old\',', '+  name: \'New\','])
    expect(lines.at(-1)).toBe('note: /request/body: changed in Checkly (the deployed text is not available)')
  })

  it('leaves a list with a changed hashed value inside as it is now, with a note', () => {
    const payload = apiCheck()
    ;(payload.request as Record<string, unknown>).headers = [{ key: 'X-Trace', value: 'now', locked: false }]
    const lines = plain(drift(payload, [{
      path: '/request/headers',
      before: [{ key: 'X-Trace', value: { $hash: 'aaa' }, locked: false }],
      after: [{ key: 'X-Trace', value: 'now', locked: false }],
    }]))
    expect(lines).toEqual(['note: /request/headers: changed in Checkly (the deployed text is not available)'])
  })

  it('shows a list whose unchanged hashed value is known from the current one', () => {
    const long = `Bearer ${'x'.repeat(300)}`
    const payload = apiCheck()
    ;(payload.request as Record<string, unknown>).headers = [
      { key: 'Authorization', value: long, locked: false },
      { key: 'X-Trace', value: 'off', locked: false },
    ]
    const lines = plain(drift(payload, [{
      path: '/request/headers',
      before: [{ key: 'Authorization', value: { $hash: 'aaa' }, locked: false }, { key: 'X-Trace', value: 'on', locked: false }],
      after: [{ key: 'Authorization', value: { $hash: 'aaa' }, locked: false }, { key: 'X-Trace', value: 'off', locked: false }],
    }]))
    expect(changedLines(lines)).toEqual(['-        value: \'on\',', '+        value: \'off\','])
    expect(lines.filter(line => line.startsWith('note:'))).toEqual([])
  })

  it('says what changed in one line when every change is a cause', () => {
    const lines = plain(drift(apiCheck(), [
      { path: '/codeBundle', cause: 'code bundle' },
      { path: '/dependencies', cause: 'dependencies' },
    ]))
    expect(lines).toEqual(['note: changed: code bundle, dependencies'])
  })

  it('returns nothing without changes, and only notes for a change the construct does not show', () => {
    expect(drift(apiCheck(), [], {}, { context: Infinity })).toEqual([])
    const lines = plain(drift(apiCheck({ useGlobalAlertSettings: false }), [
      { path: '/useGlobalAlertSettings', before: true, after: false },
    ]))
    expect(lines).toEqual(['note: /useGlobalAlertSettings: true -> false'])
  })

  it('shows the whole construct in one hunk with an infinite context', () => {
    // An empty password stays empty, as the code generated on its own has it.
    const payload = apiCheck({ name: 'New', muted: true })
    const lines = plain(drift(payload, [
      { path: '/name', before: 'Old', after: 'New' },
      { path: '/muted', before: false, after: true },
    ], {}, { context: Infinity }))
    expect(lines.filter(line => line === '@@')).toHaveLength(1)
    // Every line of the current construct, as the codegen writes it alone.
    const current = lines.filter(line => line.startsWith(' ') || line.startsWith('+')).map(line => line.slice(1))
    const { files } = generateConstructFiles(
      { resources: [{ type: 'check', logicalId: 'orders-api', payload: { ...payload, groupId: undefined } }] },
    )
    const content = files.find(file => file.path.endsWith('.check.ts'))?.content ?? ''
    expect(content).toContain(current.join('\n'))
    expect(current[0]).toBe('new ApiCheck(\'orders-api\', {')
  })

  it('leaves an empty password as it is, and masks a set one and every locked variable', () => {
    const changes = [{ path: '/name', before: 'Old', after: 'New' }]
    const empty = plain(drift(apiCheck({ name: 'New' }), changes, {}, { context: Infinity }))
    expect(empty.join('\n')).not.toContain('basicAuth')
    const set = apiCheck({
      name: 'New',
      environmentVariables: [{ key: 'EMPTY', value: '', locked: true, secret: false }],
    })
    ;(set.request as Record<string, unknown>).basicAuth = { username: 'admin', password: '********' }
    const lines = plain(drift(set, changes, {}, { context: Infinity }))
    expect(lines).toContain('       password: \'********\',')
    // A locked value is masked even empty: read without decrypting, it is null whatever it holds.
    expect(lines).toContain('       value: \'********\',')
  })

  it('lists the changes when the construct diff is too large', () => {
    const lines = plain(drift(apiCheck({ name: 'New' }), [{ path: '/name', before: 'Old', after: 'New' }], {}, { maxLines: 5 }))
    expect(lines).toEqual([
      'reason: (the construct diff is too large to show)',
      'note: /name: "Old" -> "New"',
    ])
  })

  it('lists the changes, with the reason, for a resource it cannot render', () => {
    const unsupported = generateConstructDiff({
      resource: { type: 'not-a-type', logicalId: 'x', payload: { id: 'x', name: 'New' } },
      deployed: { name: 'Old' },
      changes: [{ path: '/name', before: 'Old', after: 'New' }],
      redactions: [],
    })
    expect(plain(unsupported)[0]).toMatch(/^reason: \(could not render this resource: /)
    expect(plain(unsupported).at(-1)).toBe('note: /name: "Old" -> "New"')

    const malformed = generateConstructDiff({
      resource: { type: 'check', logicalId: 'x', payload: null },
      deployed: {},
      changes: [{ path: '/name', before: 'Old', after: 'New' }],
      redactions: CHECK_RULES,
    })
    expect(plain(malformed)).toEqual([
      'reason: (the resource has no payload to render)',
      'note: /name: "Old" -> "New"',
    ])
  })

  it('lists the changes, with the reason, without the resource as deployed', () => {
    for (const deployed of [undefined, null, 'x', []]) {
      const lines = plain(generateConstructDiff({
        resource: { type: 'check', logicalId: 'orders-api', payload: apiCheck({ name: 'New' }) },
        deployed,
        changes: [{ path: '/name', before: 'Old', after: 'New' }],
        redactions: CHECK_RULES,
      } as unknown as GenerateDiffInput))
      expect(lines).toEqual([
        'reason: (the resource as deployed is not available)',
        'note: /name: "Old" -> "New"',
      ])
    }
  })

  it('notes a set element under a list that is null now, and renders the rest', () => {
    const payload = apiCheck({ name: 'New' })
    ;(payload.request as Record<string, unknown>).headers = null
    const lines = plain(drift(payload, [
      { path: '/name', before: 'Old', after: 'New' },
      { path: '/request/headers/9a8b', before: { key: 'X-Trace', value: '1', locked: false } },
    ]))
    expect(lines.some(line => line.startsWith('reason:'))).toBe(false)
    expect(changedLines(lines)).toEqual(['-  name: \'Old\',', '+  name: \'New\','])
    expect(lines.at(-1)).toBe('note: /request/headers/9a8b: {"key":"X-Trace","value":"1","locked":false} -> (absent)')
  })

  it('renders an object removed in Checkly under one that stays, as the backend reports it by its leaves', () => {
    const alertSettings = { escalationType: 'RUN_BASED', runBasedEscalation: { failedRunThreshold: 1 } }
    const deployed = apiCheck({
      useGlobalAlertSettings: false,
      alertSettings: { ...alertSettings, reminders: { amount: 2, interval: 10 } },
    })
    const lines = plain(drift(apiCheck({ useGlobalAlertSettings: false, alertSettings }), [
      { path: '/alertSettings/reminders/amount', before: 2 },
      { path: '/alertSettings/reminders/interval', before: 10 },
    ], { deployed }))
    expect(lines.filter(line => line.startsWith('note:') || line.startsWith('reason:'))).toEqual([])
    expect(changedLines(lines)).toEqual([
      '-  alertEscalationPolicy: AlertEscalationBuilder.runBasedEscalation(1, {',
      '-    amount: 2,',
      '-    interval: 10,',
      '-  }),',
      '+  alertEscalationPolicy: AlertEscalationBuilder.runBasedEscalation(1),',
    ])
  })

  it('renders a list removed in Checkly, reported by its elements\' leaves, from the deployed value', () => {
    const intent = (constraints: unknown[]) => ({ goal: 'Orders load', constraints })
    const outcome = { type: 'REQUIRED_OUTCOME', statement: 'Lists an order' }
    const lines = plain(drift(apiCheck({ intent: intent([outcome]) }), [
      { path: '/intent/mustPreserve/0', before: 'Read only' },
      { path: '/intent/mustPreserve/1', before: 'No writes' },
    ], {
      deployed: apiCheck({
        intent: { goal: 'Orders load', requiredOutcomes: ['Lists an order'], mustPreserve: ['Read only', 'No writes'] },
      }),
    }))
    expect(lines.filter(line => line.startsWith('note:') || line.startsWith('reason:'))).toEqual([])
    expect(changedLines(lines)).toEqual([
      '-      {',
      '-        type: \'MUST_PRESERVE\',',
      '-        statement: \'Read only\',',
      '-      },',
      '-      {',
      '-        type: \'MUST_PRESERVE\',',
      '-        statement: \'No writes\',',
      '-      },',
    ])
  })

  it('renders a retry strategy removed in Checkly as the backend reports it, the parent beside its leaves', () => {
    const deployed = apiCheck({
      retryStrategy: { type: 'FIXED', baseBackoffSeconds: 60, maxRetries: 2, maxDurationSeconds: 600, sameRegion: true },
    })
    const lines = plain(drift(apiCheck({ retryStrategy: null }), [
      { path: '/retryStrategy', after: null },
      { path: '/retryStrategy/type', before: 'FIXED' },
      { path: '/retryStrategy/baseBackoffSeconds', before: 60 },
      { path: '/retryStrategy/maxRetries', before: 2 },
      { path: '/retryStrategy/maxDurationSeconds', before: 600 },
      { path: '/retryStrategy/sameRegion', before: true },
    ], { deployed }))
    expect(lines.filter(line => line.startsWith('note:') || line.startsWith('reason:'))).toEqual([])
    expect(changedLines(lines)).toEqual([
      '-  retryStrategy: RetryStrategyBuilder.fixedStrategy({',
      '-    baseBackoffSeconds: 60,',
      '-    maxRetries: 2,',
      '-    maxDurationSeconds: 600,',
      '-    sameRegion: true,',
      '-  }),',
      '+  retryStrategy: RetryStrategyBuilder.noRetries(),',
    ])
  })

  it('renders a retry strategy added in Checkly as the backend reports it, the parent beside its leaves', () => {
    const strategy = { type: 'FIXED', baseBackoffSeconds: 60, maxRetries: 2, maxDurationSeconds: 600, sameRegion: true }
    const lines = plain(drift(apiCheck({ retryStrategy: strategy }), [
      { path: '/retryStrategy', before: null },
      { path: '/retryStrategy/type', after: 'FIXED' },
      { path: '/retryStrategy/baseBackoffSeconds', after: 60 },
      { path: '/retryStrategy/maxRetries', after: 2 },
      { path: '/retryStrategy/maxDurationSeconds', after: 600 },
      { path: '/retryStrategy/sameRegion', after: true },
    ]))
    expect(lines.filter(line => line.startsWith('note:') || line.startsWith('reason:'))).toEqual([])
    expect(changedLines(lines)).toEqual([
      '-  retryStrategy: RetryStrategyBuilder.noRetries(),',
      '+  retryStrategy: RetryStrategyBuilder.fixedStrategy({',
      '+    baseBackoffSeconds: 60,',
      '+    maxRetries: 2,',
      '+    maxDurationSeconds: 600,',
      '+    sameRegion: true,',
      '+  }),',
    ])
  })

  it('renders the strategy the legacy retry flag implies when the flag alone moved', () => {
    const single = { type: 'SINGLE_RETRY', baseBackoffSeconds: 0, sameRegion: false }
    const turnedOn = plain(drift(apiCheck({ doubleCheck: true, retryStrategy: single }), [
      { path: '/doubleCheck', before: false, after: true },
    ], { deployed: apiCheck({ doubleCheck: false, retryStrategy: null }) }))
    expect(changedLines(turnedOn)).toEqual([
      '-  retryStrategy: RetryStrategyBuilder.noRetries(),',
      '+  retryStrategy: RetryStrategyBuilder.singleRetry({',
      '+    baseBackoffSeconds: 0,',
      '+    sameRegion: false,',
      '+  }),',
    ])
    const turnedOff = plain(drift(apiCheck({ doubleCheck: false, retryStrategy: null }), [
      { path: '/doubleCheck', before: true, after: false },
    ], { deployed: apiCheck({ doubleCheck: true, retryStrategy: null }) }))
    expect(changedLines(turnedOff)).toEqual([
      '-  retryStrategy: RetryStrategyBuilder.singleRetry({',
      '-    baseBackoffSeconds: 0,',
      '-    sameRegion: false,',
      '-  }),',
      '+  retryStrategy: RetryStrategyBuilder.noRetries(),',
    ])
  })

  it('renders an edited intent outcome beside a long goal that stayed as it was', () => {
    const goal = `Orders load ${'quickly '.repeat(40)}`
    const lines = plain(drift(apiCheck({
      intent: { goal, constraints: [{ type: 'REQUIRED_OUTCOME', statement: 'Lists every order' }] },
    }), [
      { path: '/intent/requiredOutcomes', before: ['Lists an order'], after: ['Lists every order'] },
    ], { deployed: apiCheck({ intent: { goal: { $hash: 'h1' }, requiredOutcomes: ['Lists an order'], mustPreserve: [] } }) }))
    expect(lines.filter(line => line.startsWith('note:') || line.startsWith('reason:'))).toEqual([])
    expect(changedLines(lines)).toEqual([
      '-        statement: \'Lists an order\',',
      '+        statement: \'Lists every order\',',
    ])
  })

  it('masks a deployed password no change names, in credentials removed in Checkly', () => {
    const payload = apiCheck()
    ;(payload.request as Record<string, unknown>).basicAuth = null
    const deployed = apiCheck()
    ;(deployed.request as Record<string, unknown>).basicAuth = { username: 'svc', password: 'p@ss-plain' }
    const lines = plain(drift(payload, [
      { path: '/request/basicAuth', after: null },
      { path: '/request/basicAuth/username', before: 'svc' },
    ], { deployed }))
    const text = lines.join('\n')
    expect(text).toContain('\'********\'')
    expect(text).not.toContain('p@ss-plain')
  })

  it('renders a strategy stored as the legacy flag\'s single retry against the deployed one', () => {
    const lines = plain(drift(apiCheck({
      doubleCheck: true,
      retryStrategy: { type: 'SINGLE_RETRY', baseBackoffSeconds: 0, sameRegion: false },
    }), [
      { path: '/retryStrategy/type', before: 'FIXED', after: 'SINGLE_RETRY' },
      { path: '/retryStrategy/maxRetries', before: 2 },
      { path: '/retryStrategy/baseBackoffSeconds', before: 60, after: 0 },
    ]))
    expect(lines.filter(line => line.startsWith('note:') || line.startsWith('reason:'))).toEqual([])
    expect(changedLines(lines)[0]).toBe('-  retryStrategy: RetryStrategyBuilder.fixedStrategy({')
    expect(changedLines(lines)).toContain('+  retryStrategy: RetryStrategyBuilder.singleRetry({')
  })

  it('notes a change whose path names a prototype, and leaves Object.prototype alone', () => {
    const lines = plain(drift(apiCheck({ name: 'New' }), [
      { path: '/name', before: 'Old', after: 'New' },
      { path: '/__proto__/polluted', before: 'yes' },
    ]))
    expect(changedLines(lines)).toEqual(['-  name: \'Old\',', '+  name: \'New\','])
    expect(lines.at(-1)).toBe('note: /__proto__/polluted: "yes" -> (absent)')
    expect(Object.prototype).not.toHaveProperty('polluted')
  })

  it('takes malformed references, redactions and values without throwing', () => {
    const input = {
      resource: { type: 'check', logicalId: 'orders-api', payload: apiCheck({ name: 'New' }) },
      deployed: apiCheck(),
      changes: [
        { path: '/name', before: 'Old', after: 'New' },
        // No JSON spells a bigint, so its note names the path alone.
        { path: '/description', before: 10n, after: 20n },
      ],
      redactions: [null, 'x', ...CHECK_RULES],
      references: [null, 'x', { type: 'check-group', logicalId: 'grp', physicalId: 41 }],
    } as unknown as GenerateDiffInput
    const lines = plain(generateConstructDiff(input))
    expect(changedLines(lines)).toEqual(['-  name: \'Old\',', '+  name: \'New\','])
    expect(lines.at(-1)).toBe('note: /description: changed')

    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    const unlistable = generateConstructDiff({
      resource: { type: 'check', logicalId: 'orders-api', payload: apiCheck() },
      deployed: apiCheck(),
      changes: [{ path: '/name', before: cyclic, after: 'Orders API' }],
      redactions: CHECK_RULES,
    })
    expect(plain(unlistable)[0]).toMatch(/^reason: /)
    expect(plain(unlistable).at(-1)).toBe('note: /name: changed')
  })

  describe('a header added in Checkly', () => {
    const webhook = (headers: unknown[]) => ({
      id: 7,
      type: 'WEBHOOK',
      config: {
        name: 'Ops hook',
        webhookType: 'WEBHOOK_GENERIC',
        url: 'https://hooks.example.com/ops',
        method: 'POST',
        headers,
        queryParameters: [],
      },
      sendRecovery: true,
      sendFailure: true,
      sendDegraded: false,
      sslExpiry: false,
      sslExpiryThreshold: 30,
    })
    const added = (header: Record<string, unknown>) => plain(generateConstructDiff({
      resource: { type: 'alert-channel', logicalId: 'ops-hook', payload: webhook([header]) },
      deployed: webhook([]),
      changes: [{ path: '/config/headers', before: [], after: [header] }],
      redactions: [{ path: '/config/headers/*/value', kind: 'value', when: 'locked' }],
    }))

    it('prints no lock flag that is not set', () => {
      const lines = added({ key: 'X-Plain', value: 'a', locked: false })
      expect(lines.some(line => line.startsWith('reason:'))).toBe(false)
      expect(changedLines(lines).join('\n')).toContain('X-Plain')
      expect(changedLines(lines).join('\n')).not.toContain('locked')
    })

    it('prints a lock flag that is set', () => {
      const lines = added({ key: 'X-Locked', value: 'secret-value', locked: true })
      expect(changedLines(lines).join('\n')).toContain('locked: true')
      expect(lines.join('\n')).not.toContain('secret-value')
    })
  })

  it('notes a set whose deployed elements refer to a resource it cannot resolve, and renders the rest', () => {
    const lines = plain(generateConstructDiff({
      deployed: {
        statusPageId: { ref: 'page' },
        name: 'Old',
        components: [{ componentId: { ref: 'old-component' }, targetImpact: 'MAJOR_OUTAGE' }],
      },
      resource: {
        type: 'status-page-automation-rule',
        logicalId: 'outage-rule',
        payload: {
          id: 'rule-uuid',
          statusPageId: 'page-uuid',
          name: 'New',
          enabled: true,
          firstUpdate: 'Investigating',
          lastUpdate: 'Resolved',
          notifySubscribers: true,
          tags: ['api'],
          coolDownWindowMinutes: 10,
          components: [{ componentId: 'component-uuid', targetImpact: 'MAJOR_OUTAGE' }],
        },
      },
      changes: [
        { path: '/name', before: 'Old', after: 'New' },
        { path: '/components/9f8e/componentId', before: { $ref: 'old-component' }, after: { $ref: 'component' } },
      ],
      redactions: [],
    }))
    expect(changedLines(lines)).toEqual(['-  name: \'Old\',', '+  name: \'New\','])
    expect(lines.at(-1)).toBe('note: /components/9f8e/componentId: {"$ref":"old-component"} -> {"$ref":"component"}')
  })

  describe('a private location outside the code', () => {
    const RACK = 'bbbbbbbb-0000-4000-8000-000000000002'
    const auxiliary = [{ type: 'private-location', physicalId: RACK, payload: { id: RACK, name: 'Rack 2', slugName: 'rack-2' } }]
    const assigned = () => apiCheck({
      privateLocationAssignments: [{ id: 5, privateLocationId: RACK, checkId: 'chk-uuid' }],
    })
    // The assignment is reported on the deploy-only list, and the codegen
    // renders the current assignments on both sides.
    const assignmentChanges: GenerateDiffChange[] = [
      { path: '/name', before: 'Old', after: 'Orders API' },
      { path: '/privateLocations/7a7a', after: { $id: RACK } },
    ]
    const privateLocations = (lines: string[]) => {
      const start = lines.findIndex(line => line.endsWith('privateLocations: ['))
      return lines.slice(start, start + 3)
    }

    it('renders an assigned private location as its slug on both sides, as generateConstructFiles does', () => {
      const lines = plain(drift(assigned(), assignmentChanges, { auxiliary }, { context: Infinity }))
      expect(privateLocations(lines)).toEqual(['   privateLocations: [', '     \'rack-2\',', '   ],'])
      expect(changedLines(lines)).toEqual(['-  name: \'Old\',', '+  name: \'Orders API\','])
      // An import plan carries the assignment as a resource of its own.
      const { files } = generateConstructFiles({
        resources: [
          { type: 'check', logicalId: 'orders-api', payload: assigned() },
          {
            type: 'private-location-check-assignment',
            logicalId: 'assignment',
            payload: { privateLocationId: RACK, checkId: 'chk-uuid' },
          },
        ],
        auxiliary,
      })
      expect(files[0].content).toContain('  privateLocations: [\n    \'rack-2\',\n  ],\n')
    })

    it('renders it as fromId() when the project declares its slug', () => {
      const lines = plain(drift(assigned(), assignmentChanges, { auxiliary }, {
        context: Infinity,
        declaredPrivateLocationSlugs: new Set(['rack-2']),
      }))
      expect(privateLocations(lines)).toEqual([
        '   privateLocations: [',
        `     PrivateLocation.fromId('${RACK}'),`,
        '   ],',
      ])
    })

    it('renders it as fromId() without the auxiliary private locations, as before', () => {
      const lines = plain(drift(assigned(), assignmentChanges, {}, { context: Infinity }))
      expect(privateLocations(lines)).toEqual([
        '   privateLocations: [',
        `     PrivateLocation.fromId('${RACK}'),`,
        '   ],',
      ])
    })
  })

  describe('private location assignments changed since the deploy', () => {
    const SOURCE = 'src/checks/orders.check.ts'
    const RACK = 'bbbbbbbb-0000-4000-8000-000000000002'
    const OFFICE = 'cccccccc-0000-4000-8000-000000000003'
    const assigned = (...locations: string[]) => locations.map((privateLocationId, index) =>
      ({ id: `a${index + 1}`, privateLocationId, checkId: 'chk-uuid' }))
    const names = { 'private-location': { [RACK]: 'Rack 2', [OFFICE]: 'Office' } }
    const auxiliary = [
      { type: 'private-location', physicalId: RACK, payload: { id: RACK, name: 'Rack 2', slugName: 'rack-2' } },
      { type: 'private-location', physicalId: OFFICE, payload: { id: OFFICE, name: 'Office', slugName: 'office' } },
    ]

    it('draws a private location assigned since the deploy without any other change', () => {
      const lines = plain(drift(apiCheck({ privateLocationAssignments: assigned(RACK, OFFICE) }), [], {
        deployedPrivateLocationAssignments: [{ privateLocationId: RACK }],
      }, { referencedNames: names }))
      expect(changedLines(lines)).toEqual([`+    PrivateLocation.fromId('${OFFICE}'), // Office`])
      expect(lines.filter(line => line.startsWith('note:'))).toEqual([])
    })

    it('draws a private location the check had none of before as a new list', () => {
      const lines = plain(drift(apiCheck({ privateLocationAssignments: assigned(RACK) }), [], {
        auxiliary,
        deployedPrivateLocationAssignments: [],
      }))
      expect(changedLines(lines)).toEqual([
        '-  privateLocations: [],',
        '+  privateLocations: [',
        '+    \'rack-2\',',
        '+  ],',
      ])
    })

    it('draws a private location unassigned since the deploy by its friend\'s variable', () => {
      const payload = apiCheck({ privateLocationAssignments: assigned(RACK) })
      const lines = plain(drift(payload, [], {
        resource: { type: 'check', logicalId: 'orders-api', payload, sourceFile: SOURCE },
        friends: [
          { type: 'private-location', logicalId: 'rack', physicalId: RACK, variable: { name: 'rack', file: 'src/locations.ts', kind: 'named' } },
          { type: 'private-location', logicalId: 'office', physicalId: OFFICE, variable: { name: 'office', file: 'src/locations.ts', kind: 'named' } },
        ],
        deployedPrivateLocationAssignments: [{ privateLocationId: RACK }, { privateLocationId: OFFICE }],
      }))
      expect(changedLines(lines)).toEqual(['-    office,'])
    })

    it('draws a private location unassigned since the deploy by its slug name', () => {
      const lines = plain(drift(apiCheck({ privateLocationAssignments: assigned(RACK) }), [], {
        auxiliary,
        deployedPrivateLocationAssignments: [{ privateLocationId: OFFICE }, { privateLocationId: RACK }],
      }))
      expect(changedLines(lines)).toEqual(['-    \'office\','])
    })

    it('draws it as fromId() when the project declares its slug', () => {
      const lines = plain(drift(apiCheck({ privateLocationAssignments: assigned(RACK) }), [], {
        auxiliary,
        deployedPrivateLocationAssignments: [{ privateLocationId: OFFICE }, { privateLocationId: RACK }],
      }, { declaredPrivateLocationSlugs: new Set(['office']), referencedNames: names }))
      expect(changedLines(lines)).toEqual([`-    PrivateLocation.fromId('${OFFICE}'), // Office`])
    })

    it('draws a private location unassigned since the deploy as fromId(), named from the references', () => {
      const lines = plain(drift(apiCheck({ privateLocationAssignments: assigned(RACK) }), [], {
        references: [{ type: 'private-location', logicalId: 'office', physicalId: OFFICE, name: 'Office' }],
        deployedPrivateLocationAssignments: [{ privateLocationId: OFFICE }, { privateLocationId: RACK }],
      }))
      expect(changedLines(lines)).toEqual([`-    PrivateLocation.fromId('${OFFICE}'), // Office`])
    })

    it('draws a private location replaced since the deploy', () => {
      const lines = plain(drift(apiCheck({ privateLocationAssignments: assigned(RACK) }), [], {
        deployedPrivateLocationAssignments: [{ privateLocationId: OFFICE }],
      }, { referencedNames: names }))
      expect(changedLines(lines)).toEqual([
        `-    PrivateLocation.fromId('${OFFICE}'), // Office`,
        `+    PrivateLocation.fromId('${RACK}'), // Rack 2`,
      ])
    })

    it('draws a check group\'s private locations as the deploy left them against those it has now', () => {
      const group = {
        id: 41,
        name: 'Backend',
        activated: true,
        muted: false,
        concurrency: 3,
        locations: ['eu-west-1'],
        tags: [],
        doubleCheck: false,
        retryStrategy: null,
        alertChannelSubscriptions: [],
        privateLocationAssignments: [{ id: 'g1', privateLocationId: RACK, groupId: 41 }],
      }
      const lines = plain(generateConstructDiff({
        resource: { type: 'check-group', logicalId: 'grp-1', payload: group },
        deployed: structuredClone(group),
        changes: [],
        redactions: [],
        auxiliary,
        deployedPrivateLocationAssignments: [{ privateLocationId: OFFICE }],
      }))
      expect(changedLines(lines)).toEqual(['-    \'office\',', '+    \'rack-2\','])
    })

    it('draws the private locations beside a changed property', () => {
      const lines = plain(drift(apiCheck({ name: 'New', privateLocationAssignments: assigned(RACK) }), [
        { path: '/name', before: 'Old', after: 'New' },
      ], {
        auxiliary,
        deployedPrivateLocationAssignments: [{ privateLocationId: OFFICE }],
      }))
      expect(changedLines(lines)).toEqual([
        '-  name: \'Old\',',
        '+  name: \'New\',',
        '-    \'office\',',
        '+    \'rack-2\',',
      ])
    })

    it('draws the private locations beside a change named only by its cause, which follows as a note', () => {
      const lines = plain(drift(apiCheck({ privateLocationAssignments: assigned(RACK) }), [
        { path: '/codeBundle', cause: 'code bundle' },
      ], {
        auxiliary,
        deployedPrivateLocationAssignments: [{ privateLocationId: OFFICE }],
      }))
      expect(changedLines(lines)).toEqual(['-    \'office\',', '+    \'rack-2\','])
      expect(lines.at(-1)).toBe('note: /codeBundle: changed (code bundle)')
    })

    it('draws moved alert channels and private locations together', () => {
      const lines = plain(drift(apiCheck({
        alertChannelSubscriptions: [{ id: 1, alertChannelId: 8, checkId: 'chk-uuid', activated: true }],
        privateLocationAssignments: assigned(RACK),
      }), [], {
        auxiliary,
        deployedAlertChannelSubscriptions: [{ alertChannelId: 7 }],
        deployedPrivateLocationAssignments: [{ privateLocationId: OFFICE }],
      }))
      expect(changedLines(lines)).toEqual([
        '-    \'office\',',
        '+    \'rack-2\',',
        '-    AlertChannel.fromId(7),',
        '+    AlertChannel.fromId(8),',
      ])
    })

    it('returns nothing when the private locations are the same, in any order', () => {
      expect(drift(apiCheck({ privateLocationAssignments: assigned(RACK, OFFICE) }), [], {
        deployedPrivateLocationAssignments: [{ privateLocationId: OFFICE }, { privateLocationId: RACK }],
      })).toEqual([])
      expect(drift(apiCheck(), [], { deployedPrivateLocationAssignments: [] })).toEqual([])
    })

    it('renders the current private locations on both sides without the deployed ones, as before', () => {
      const payload = apiCheck({ name: 'New', privateLocationAssignments: assigned(RACK) })
      const changes = [{ path: '/name', before: 'Old', after: 'New' }]
      expect(drift(payload, [])).toEqual([])
      expect(changedLines(plain(drift(payload, changes)))).toEqual(['-  name: \'Old\',', '+  name: \'New\','])
    })

    it('ignores the deployed private locations for a resource that has no assignments', () => {
      const channel = generateConstructDiff({
        resource: { type: 'alert-channel', logicalId: 'ops', payload: { id: 7, type: 'EMAIL', config: { address: 'ops@example.com' } } },
        deployed: { type: 'EMAIL', config: { address: 'ops@example.com' } },
        changes: [],
        redactions: [],
        deployedPrivateLocationAssignments: [{ privateLocationId: RACK }],
      })
      expect(channel).toEqual([])
    })

    it('keeps each id as given, matching the payload\'s rows and the names exactly', () => {
      const UPPER = RACK.toUpperCase()
      expect(drift(apiCheck({ privateLocationAssignments: assigned(UPPER) }), [], {
        deployedPrivateLocationAssignments: [{ privateLocationId: UPPER }],
      })).toEqual([])
      const lines = plain(drift(apiCheck({ privateLocationAssignments: assigned(OFFICE) }), [], {
        deployedPrivateLocationAssignments: [{ privateLocationId: UPPER }],
      }, { referencedNames: { 'private-location': { [UPPER]: 'Rack 2', [OFFICE]: 'Office' } } }))
      expect(changedLines(lines)).toEqual([
        `-    PrivateLocation.fromId('${UPPER}'), // Rack 2`,
        `+    PrivateLocation.fromId('${OFFICE}'), // Office`,
      ])
    })

    it('draws the deployed private locations beside a current row that is not an object, which stands for none', () => {
      const lines = plain(drift(apiCheck({ privateLocationAssignments: [null] }), [], {
        deployedPrivateLocationAssignments: [{ privateLocationId: RACK }],
      }, { referencedNames: names }))
      expect(changedLines(lines)).toEqual([
        '-  privateLocations: [',
        `-    PrivateLocation.fromId('${RACK}'), // Rack 2`,
        '-  ],',
        '+  privateLocations: [],',
      ])
      expect(plain(drift(apiCheck({ alertChannelSubscriptions: [null] }), [], {
        deployedAlertChannelSubscriptions: [],
      }))).toEqual([])
    })

    it('ignores an entry whose id is not a UUID, and a private location listed twice counts once', () => {
      const lines = plain(drift(apiCheck({ privateLocationAssignments: assigned(RACK) }), [], {
        deployedPrivateLocationAssignments: [
          { privateLocationId: RACK },
          { privateLocationId: RACK },
          { privateLocationId: 'rack-2' },
          { privateLocationId: 7 as any },
          null as any,
          {} as any,
        ],
      }))
      expect(lines).toEqual([])
      expect(plain(drift(apiCheck({ privateLocationAssignments: assigned(RACK) }), [], {
        deployedPrivateLocationAssignments: 'nope' as any,
      }))).toEqual([])
    })

    it('notes the moved private locations when the resource cannot be rendered', () => {
      const lines = plain(drift(apiCheck({ privateLocationAssignments: assigned(RACK) }), [], {
        deployed: null as any,
        deployedPrivateLocationAssignments: [{ privateLocationId: OFFICE }],
      }))
      expect(lines).toEqual([
        'reason: (the resource as deployed is not available)',
        'note: /privateLocations: changed',
      ])
    })

    it('notes the moved private locations when the construct diff is too large', () => {
      const lines = plain(drift(apiCheck({ privateLocationAssignments: assigned(RACK) }), [], {
        deployedPrivateLocationAssignments: [{ privateLocationId: OFFICE }],
      }, { maxLines: 3 }))
      expect(lines).toEqual(['note: /privateLocations: changed'])
    })

    it('notes each kind that moved when the construct diff is too large', () => {
      const lines = plain(drift(apiCheck({
        alertChannelSubscriptions: [{ id: 1, alertChannelId: 8, checkId: 'chk-uuid', activated: true }],
        privateLocationAssignments: assigned(RACK),
      }), [], {
        deployedAlertChannelSubscriptions: [{ alertChannelId: 7 }],
        deployedPrivateLocationAssignments: [{ privateLocationId: OFFICE }],
      }, { maxLines: 3 }))
      expect(lines).toEqual(['note: /alertChannels: changed', 'note: /privateLocations: changed'])
    })
  })

  it('notes a change to the deploy-only private location list', () => {
    const lines = plain(drift(apiCheck({ name: 'New' }), [
      { path: '/name', before: 'Old', after: 'New' },
      { path: '/privateLocations/7a7a', before: { $ref: 'office' } },
    ]))
    expect(changedLines(lines)).toEqual(['-  name: \'Old\',', '+  name: \'New\','])
    expect(lines.at(-1)).toBe('note: /privateLocations/7a7a: {"$ref":"office"} -> (absent)')
  })

  describe('elements of a list reached by index', () => {
    const references = [
      { type: 'status-page-service', logicalId: 'svc-a', physicalId: 'svc-a-uuid', name: 'API' },
      { type: 'status-page-service', logicalId: 'svc-b', physicalId: 'svc-b-uuid', name: 'Web' },
      { type: 'status-page-service', logicalId: 'svc-c', physicalId: 'svc-c-uuid', name: 'Queue' },
    ]

    it('places a card\'s services and a restored card as the import format does', () => {
      const lines = plain(generateConstructDiff({
        resource: {
          type: 'status-page',
          logicalId: 'acme',
          payload: {
            id: 'page-uuid',
            name: 'ACME',
            url: 'acme-status',
            cards: [{ id: 'card-uuid', name: 'Card', services: [{ id: 'svc-a-uuid' }, { id: 'svc-b-uuid' }] }],
          },
        },
        deployed: {
          name: 'ACME',
          url: 'acme-status',
          cards: [
            { name: 'Card', services: [{ ref: 'svc-a' }, { ref: 'svc-x' }, { ref: 'svc-c' }] },
            // A card the deploy left without services; the import format always lists them.
            { name: 'Old card' },
          ],
        },
        changes: [
          { path: '/cards/0/services/1', before: { $id: 'svc-x-uuid' }, after: { $ref: 'svc-b' } },
          { path: '/cards/0/services/2', before: { $ref: 'svc-c' } },
          { path: '/cards/1/name', before: 'Old card' },
        ],
        redactions: [],
        references,
      }, { referencedNames: { 'status-page-service': { 'svc-x-uuid': 'Database' } } }))
      expect(lines.filter(line => line.startsWith('note:') || line.startsWith('reason:'))).toEqual([])
      expect(changedLines(lines)).toEqual([
        '-        StatusPageService.fromId(\'svc-x-uuid\'), // Database',
        '-        StatusPageService.fromId(\'svc-c-uuid\'), // Queue',
        '+        StatusPageService.fromId(\'svc-b-uuid\'), // Web',
        '-    },',
        '-    {',
        '-      name: \'Old card\',',
        '-      services: [],',
      ])
    })
  })

  describe('a set whose unchanged deployed elements hold references', () => {
    const rule = (references: GenerateDiffInput['references']) => plain(generateConstructDiff({
      resource: {
        type: 'status-page-automation-rule',
        logicalId: 'outage-rule',
        payload: {
          id: 'rule-uuid',
          statusPageId: 'page-uuid',
          name: 'Outage',
          enabled: true,
          firstUpdate: 'Investigating',
          lastUpdate: 'Resolved',
          notifySubscribers: true,
          tags: ['api'],
          coolDownWindowMinutes: 10,
          components: [
            { componentId: 'comp-a-uuid', targetImpact: 'MAJOR_OUTAGE' },
            { componentId: 'comp-b-uuid', targetImpact: 'DEGRADED_PERFORMANCE' },
          ],
        },
      },
      deployed: {
        statusPageId: { ref: 'page' },
        name: 'Outage',
        components: [{ componentId: { ref: 'comp-a' }, targetImpact: 'MAJOR_OUTAGE' }],
      },
      changes: [{ path: '/components/Xy12Ab', after: { componentId: { $ref: 'comp-b' }, targetImpact: 'DEGRADED_PERFORMANCE' } }],
      redactions: [],
      references,
    }))
    const added = { type: 'status-page-component', logicalId: 'comp-b', physicalId: 'comp-b-uuid', name: 'Web' }

    it('shows the added element when every reference is given', () => {
      const lines = rule([{ type: 'status-page-component', logicalId: 'comp-a', physicalId: 'comp-a-uuid', name: 'API' }, added])
      expect(changedLines(lines)).toEqual([
        '+    {',
        '+      component: StatusPageV3Component.fromId(\'comp-b-uuid\'), // Web',
        '+      targetImpact: \'DEGRADED_PERFORMANCE\',',
        '+    },',
      ])
    })

    it('notes the change when an unchanged element\'s reference is not given', () => {
      expect(rule([added])).toEqual([
        'note: /components/Xy12Ab: (absent) -> {"componentId":{"$ref":"comp-b"},"targetImpact":"DEGRADED_PERFORMANCE"}',
      ])
    })
  })

  it('masks a locked value of an object removed in Checkly that no change names', () => {
    const group = (extra: Record<string, unknown>) => ({
      id: 41,
      name: 'Backend',
      activated: true,
      muted: false,
      concurrency: 3,
      locations: ['eu-west-1'],
      tags: [],
      doubleCheck: false,
      retryStrategy: null,
      ...extra,
    })
    const lines = plain(generateConstructDiff({
      resource: { type: 'check-group', logicalId: 'backend', payload: group({}) },
      deployed: group({
        apiCheckDefaults: {
          url: 'https://api.example.com',
          headers: [{ key: 'X-Key', value: 'plain-at-deploy', locked: true }],
          queryParameters: [],
          assertions: [],
        },
      }),
      changes: [{ path: '/apiCheckDefaults/url', before: 'https://api.example.com' }],
      redactions: [{ path: '/apiCheckDefaults/headers/*/value', kind: 'value', when: 'locked' }],
    }))
    expect(changedLines(lines)).toContain('-        value: \'********\',')
    expect(lines.join('\n')).not.toContain('plain-at-deploy')
  })

  it('leaves the deployed resource and the changes as they were', () => {
    const deployed = apiCheck({ intent: { goal: 'Orders load', requiredOutcomes: ['Lists an order', 'Pages'], mustPreserve: [] } })
    const changes: GenerateDiffChange[] = [
      { path: '/intent/requiredOutcomes', before: ['Lists an order', 'Pages'], after: ['Lists every order'] },
      { path: '/intent/requiredOutcomes/1', before: undefined, after: 'Pages' },
      { path: '/intent/goal', before: 'Orders load', after: 'Orders load quickly' },
    ]
    const copies = structuredClone({ deployed, changes })
    drift(apiCheck({
      intent: { goal: 'Orders load quickly', constraints: [{ type: 'REQUIRED_OUTCOME', statement: 'Lists every order' }] },
    }), changes, { deployed })
    expect({ deployed, changes }).toEqual(copies)
  })

  it('renders a status page card\'s services by reference and by id on the deployed side', () => {
    const lines = plain(generateConstructDiff({
      resource: {
        type: 'status-page',
        logicalId: 'acme',
        payload: {
          id: 'page-uuid',
          name: 'ACME',
          url: 'acme-status',
          cards: [{ id: 'card-uuid', name: 'Card', services: [{ id: 'svc-b-uuid' }] }],
        },
      },
      deployed: { name: 'ACME', url: 'acme-status', cards: [{ name: 'Card', services: [{ ref: 'svc-a' }, { $id: 'svc-x-uuid' }] }] },
      changes: [{
        path: '/cards',
        before: [{ name: 'Card', services: [{ $ref: 'svc-a' }, { $id: 'svc-x-uuid' }] }],
        after: [{ name: 'Card', services: [{ $ref: 'svc-b' }] }],
      }],
      redactions: [],
      references: [
        { type: 'status-page-service', logicalId: 'svc-a', physicalId: 'svc-a-uuid', name: 'API' },
        { type: 'status-page-service', logicalId: 'svc-b', physicalId: 'svc-b-uuid', name: 'Web' },
      ],
    }, { referencedNames: { 'status-page-service': { 'svc-x-uuid': 'Database' } } }))
    expect(changedLines(lines)).toEqual([
      '-        StatusPageService.fromId(\'svc-a-uuid\'), // API',
      '-        StatusPageService.fromId(\'svc-x-uuid\'), // Database',
      '+        StatusPageService.fromId(\'svc-b-uuid\'), // Web',
    ])
  })

  describe('a status page link of a maintenance window', () => {
    const V2_PAGE_ID = '55555555-5555-4555-8555-555555555555'
    const V3_PAGE_ID = '11111111-1111-4111-8111-111111111111'
    const visibility = {
      enabled: true,
      severity: 'MAJOR',
      affectAllServices: true,
      statusPageIds: [V3_PAGE_ID, V2_PAGE_ID],
      serviceIds: [],
      componentConfigs: [],
    }
    const window = {
      id: 'mw-uuid',
      name: 'MW',
      tags: ['prod'],
      startsAt: '2026-01-01T00:00:00.000Z',
      endsAt: '2026-01-02T00:00:00.000Z',
      statusPageVisibility: visibility,
    }

    const drift = (payload: Record<string, unknown>, auxiliary?: GenerateDiffInput['auxiliary']) =>
      plain(generateConstructDiff({
        resource: { type: 'maintenance-window', logicalId: 'mw', payload },
        deployed: {
          ...window,
          statusPageVisibility: { ...visibility, severity: 'MINOR', statusPageIds: [{ ref: 'acme' }, { ref: 'legacy' }] },
        },
        changes: [{ path: '/statusPageVisibility/severity', before: 'MINOR', after: 'MAJOR' }],
        redactions: [],
        references: [
          { type: 'status-page', logicalId: 'acme', physicalId: V3_PAGE_ID },
          { type: 'status-page', logicalId: 'legacy', physicalId: V2_PAGE_ID },
        ],
        auxiliary,
      }, { context: Infinity }))

    it('renders each linked page by the class and name its auxiliary entry gives', () => {
      const lines = drift(window, [
        { type: 'status-page', physicalId: V3_PAGE_ID, payload: { id: V3_PAGE_ID, name: 'ACME', version: 3 } },
        { type: 'status-page', physicalId: V2_PAGE_ID, payload: { id: V2_PAGE_ID, name: 'Legacy', version: 2 } },
        // Not a status page this codegen takes: ignored, as an invalid private location is.
        { type: 'status-page', physicalId: 'other', payload: { id: 'other', version: 2 } },
      ])
      expect(changedLines(lines)).toEqual([
        '-    severity: \'MINOR\',',
        '+    severity: \'MAJOR\',',
      ])
      expect(lines).toContain(`       StatusPageV3.fromId('${V3_PAGE_ID}'), // ACME`)
      expect(lines).toContain(`       StatusPage.fromId('${V2_PAGE_ID}'), // Legacy`)
    })

    it('takes no class from the window\'s statusPageVersions: without an auxiliary entry a page is a v3 page', () => {
      const lines = drift({ ...window, statusPageVersions: { [V3_PAGE_ID]: 3, [V2_PAGE_ID]: 2 } })
      expect(lines).toContain(`       StatusPageV3.fromId('${V2_PAGE_ID}'),`)
      expect(lines.join('\n')).not.toContain('statusPageVersions')
    })

    it('keeps a renamed v2 page\'s variable on both sides', () => {
      const page = { id: V2_PAGE_ID, version: 2, name: 'Legacy status', url: 'legacy', cards: [] }
      const lines = plain(generateConstructDiff({
        resource: { type: 'status-page', logicalId: 'legacy', payload: page },
        deployed: { ...page, name: 'Legacy' },
        changes: [{ path: '/name', before: 'Legacy', after: 'Legacy status' }],
        redactions: [],
      }))
      expect(changedLines(lines)).toEqual([
        '-  name: \'Legacy\',',
        '+  name: \'Legacy status\',',
      ])
      expect(lines).toContain(' export const legacyStatusPage = new StatusPage(\'legacy\', {')
    })
  })

  describe('a drift captured from Checkly', () => {
    // Two checks of one project, deployed and then edited in the web app: an
    // intent's goal and an outcome, a plain header edited beside a locked
    // one and a locked one added, a variable unlocked at the deploy and
    // locked since, the legacy retry flag set with the strategy cleared, a
    // long setup script and a browser script edited, the group changed,
    // reminders removed, a location added and a tag replaced.
    const fixture = JSON.parse(readFileSync(new URL('./fixtures/drift.json', import.meta.url), 'utf8')) as GenerateDiffInput[]
    const [apiInput, browserInput] = fixture

    it('renders every change of the API check as a construct diff', () => {
      const lines = plain(generateConstructDiff(apiInput))
      expect(changedLines(lines)).toEqual([
        '-    goal: \'The orders list loads\',',
        '+    goal: \'The orders list loads quickly\',',
        '-        statement: \'Lists at least one order\',',
        '+        statement: \'Lists every open order\',',
        '+    \'eu-west-1\',',
        '-    \'drift\',',
        '+    \'critical\',',
        '-  group: CheckGroupV2.fromId(2408), // Group A',
        '+  group: CheckGroupV2.fromId(2409), // Group B',
        '-  alertEscalationPolicy: AlertEscalationBuilder.runBasedEscalation(1, {',
        '-    amount: 2,',
        '-    interval: 10,',
        '-  }, {',
        '+  alertEscalationPolicy: AlertEscalationBuilder.runBasedEscalation(1, undefined, {',
        '-  retryStrategy: RetryStrategyBuilder.linearStrategy({',
        '-    baseBackoffSeconds: 30,',
        '-    maxRetries: 3,',
        '-    maxDurationSeconds: 600,',
        '+  retryStrategy: RetryStrategyBuilder.singleRetry({',
        '+    baseBackoffSeconds: 0,',
        '-      value: \'********\',',
        '+      value: \'******** (changed)\',',
        '-      locked: false,',
        '+      locked: true,',
        '-        value: \'on\',',
        '+        value: \'off\',',
        '+        value: \'********\',',
        '+        locked: true,',
        '+      },',
        '+      {',
        '+        key: \'X-Added\',',
      ])
      expect(lines.filter(line => line.startsWith('note:') || line.startsWith('reason:'))).toEqual([
        'note: /localSetupScript: changed in Checkly (the deployed text is not available)',
        'note: secret changed: /request/headers',
      ])
    })

    it('notes a browser script whose deployed text is reported only by its hash', () => {
      expect(plain(generateConstructDiff(browserInput))).toEqual([
        'note: /script: changed in Checkly (the deployed text is not available)',
      ])
    })
    it('shows an incident trigger both sides carry alike as unchanged', () => {
      const serviceId = 'dddddddd-0000-4000-8000-000000000001'
      const trigger = { severity: 'MAJOR', name: 'Orders down', description: 'Orders do not load', notifySubscribers: true }
      const input = structuredClone(apiInput)
      input.resource.payload = { ...input.resource.payload, triggerIncident: { serviceId, ...trigger } }
      input.deployed = { ...input.deployed, triggerIncident: { serviceId: { $id: serviceId }, ...trigger } }
      const options = { context: Infinity, referencedNames: { 'status-page-service': { [serviceId]: 'Orders' } } }

      const lines = plain(generateConstructDiff(input, options))
      expect(changedLines(lines)).toEqual(changedLines(plain(generateConstructDiff(apiInput, options))))
      expect(lines.join('\n')).toContain([
        '   triggerIncident: {',
        `     service: StatusPageService.fromId('${serviceId}'), // Orders`,
        '     severity: \'MAJOR\',',
        '     name: \'Orders down\',',
        '     description: \'Orders do not load\',',
        '     notifySubscribers: true,',
        '   },',
      ].join('\n'))
    })
  })

  describe('the construct\'s variable', () => {
    // The opener the diff shows must be the one the generated file has, so a
    // consumer can draw the diff in place of the file.
    const OPENER = /^export const \w+ = new \w+\(/

    function fileOpener (resource: GenerateDiffInput['resource']): string {
      const { files, failures } = generateConstructFiles({ resources: [resource] })
      expect(failures).toEqual([])
      const openers = files.flatMap(file => file.content.split('\n')).filter(line => OPENER.test(line))
      expect(openers).toHaveLength(1)
      return openers[0]
    }

    /** The opener on each side of the diff, with the whole construct shown. */
    function diffOpeners (input: Omit<GenerateDiffInput, 'redactions'>): string[] {
      const lines = generateConstructDiff({ redactions: [], ...input }, { context: Infinity })
      const shown = (line: GenerateDiffLine) =>
        (line.kind === 'context' || line.kind === 'add' || line.kind === 'remove') && OPENER.test(line.text)
      return lines.filter(shown).map(line => `${line.kind} ${'text' in line ? line.text : ''}`)
    }

    const group = (name: string) => ({
      id: 41,
      name,
      activated: true,
      muted: false,
      concurrency: 3,
      locations: ['eu-west-1'],
      tags: [],
      doubleCheck: false,
      retryStrategy: null,
    })

    it('names a group after its name, not after a logical id that does not match it', () => {
      const resource = { type: 'check-group', logicalId: 'grp-1', payload: group('Backend') }
      const opener = fileOpener(resource)
      expect(opener).toBe('export const backendGroup = new CheckGroupV2(\'grp-1\', {')
      expect(diffOpeners({
        resource,
        deployed: { ...group('Backend'), concurrency: 1 },
        changes: [{ path: '/concurrency', before: 1, after: 3 }],
      })).toEqual([`context ${opener}`])
    })

    it('names a group after its current name on both sides when the name changed', () => {
      const resource = { type: 'check-group', logicalId: 'grp-1', payload: group('Backend') }
      const opener = fileOpener(resource)
      const lines = plain(generateConstructDiff({
        resource,
        deployed: group('Legacy'),
        changes: [{ path: '/name', before: 'Legacy', after: 'Backend' }],
        redactions: [],
      }, { context: Infinity }))
      expect(lines).toContain(` ${opener}`)
      expect(changedLines(lines)).toEqual(['-  name: \'Legacy\',', '+  name: \'Backend\','])
    })

    it('names an email alert channel after its address', () => {
      const channel = (sendDegraded: boolean) => ({
        id: 7,
        type: 'EMAIL',
        config: { address: 'ops@example.com' },
        sendRecovery: true,
        sendFailure: true,
        sendDegraded,
        sslExpiry: false,
        sslExpiryThreshold: 30,
      })
      const resource = { type: 'alert-channel', logicalId: 'ac-7', payload: channel(true) }
      const opener = fileOpener(resource)
      expect(opener).toBe('export const opsEmailAlert = new EmailAlertChannel(\'ac-7\', {')
      expect(diffOpeners({
        resource,
        deployed: channel(false),
        changes: [{ path: '/sendDegraded', before: false, after: true }],
      })).toEqual([`context ${opener}`])
    })

    it('names a private location after its name', () => {
      const location = (icon: string) => ({ id: 'pl-uuid', name: 'Office Rack', slugName: 'office-rack', icon })
      const resource = { type: 'private-location', logicalId: 'pl-1', payload: location('location') }
      const opener = fileOpener(resource)
      expect(opener).toMatch(/^export const officeRack\w* = new PrivateLocation\('pl-1', \{$/)
      expect(diffOpeners({
        resource,
        deployed: location('pin'),
        changes: [{ path: '/icon', before: 'pin', after: 'location' }],
      })).toEqual([`context ${opener}`])
    })

    it('names a v3 status page after its name', () => {
      const page = (description: string) => ({ id: 'page-uuid', name: 'ACME Status', url: 'acme', version: 3, description })
      const resource = { type: 'status-page', logicalId: 'sp-1', payload: page('Now') }
      const opener = fileOpener(resource)
      expect(opener).toMatch(/^export const acmeStatus\w* = new \w+\('sp-1', \{$/)
      expect(diffOpeners({
        resource,
        deployed: page('Then'),
        changes: [{ path: '/description', before: 'Then', after: 'Now' }],
      })).toEqual([`context ${opener}`])
    })
  })

  describe('a construct its project declares', () => {
    const group = (concurrency: number) => ({
      id: 41,
      name: 'Backend',
      activated: true,
      muted: false,
      concurrency,
      locations: ['eu-west-1'],
      tags: [],
      doubleCheck: false,
      retryStrategy: null,
    })

    /** The construct lines of the file `generateConstructFiles` writes for `resource` at `filePath`. */
    function fileLines (resource: GenerateDiffInput['resource'], filePath: string, auxiliary?: GenerateDiffInput['auxiliary']): string[] {
      const { files, failures } = generateConstructFiles({ resources: [resource], auxiliary })
      expect(failures).toEqual([])
      const match = files.find(file => file.path === filePath)
      expect(match?.kind).toBe('construct')
      return match!.content.trimEnd().split('\n')
    }

    /** The lines of the whole construct on the current side. */
    const currentSide = (lines: string[]) => lines.filter(line => /^[ +]/.test(line)).map(line => line.slice(1))

    it('declares each construct a project can declare as each kind of variable does, on both sides, as the file does', () => {
      const alertChannel = (sendDegraded: boolean) => ({
        id: 7,
        type: 'EMAIL',
        config: { address: 'ops@example.com' },
        sendRecovery: true,
        sendFailure: true,
        sendDegraded,
        sslExpiry: false,
        sslExpiryThreshold: 30,
      })
      type Payload = Record<string, unknown>
      const cases: [type: string, logicalId: string, before: Payload, after: Payload, GenerateDiffChange][] = [
        ['check-group', 'backend-group', group(1), group(3), { path: '/concurrency', before: 1, after: 3 }],
        ['alert-channel', 'ops', alertChannel(false), alertChannel(true), { path: '/sendDegraded', before: false, after: true }],
        [
          'private-location', 'rack',
          { id: 'pl-uuid', name: 'Rack', slugName: 'office-rack' }, { id: 'pl-uuid', name: 'Office Rack', slugName: 'office-rack' },
          { path: '/name', before: 'Rack', after: 'Office Rack' },
        ],
        [
          'status-page', 'page',
          { id: 'page-uuid', name: 'Status', url: 'acme', version: 3 }, { id: 'page-uuid', name: 'ACME Status', url: 'acme', version: 3 },
          { path: '/name', before: 'Status', after: 'ACME Status' },
        ],
        [
          'status-page-service', 'api-service',
          { id: 'svc-uuid', name: 'Api' }, { id: 'svc-uuid', name: 'API' },
          { path: '/name', before: 'Api', after: 'API' },
        ],
        ...DECLARABLE_RESOURCES.map(({ type, logicalId, payload, changed }): typeof cases[number] => [
          type, logicalId, payload(1), payload(2), { path: changed, before: 1, after: 2 },
        ]),
      ]
      const variables: NonNullable<GenerateDiffInput['resource']['variable']>[] = [
        { name: 'declared', file: 'src/declared.ts', kind: 'named' },
        { name: 'declared', file: 'src/declared.ts', kind: 'named', local: 'declaredLocally' },
        { name: 'declared', file: 'src/declared.ts', kind: 'default' },
        { name: 'declared', file: 'src/declared.ts', kind: 'local' },
      ]
      for (const [type, logicalId, deployed, payload, change] of cases) {
        for (const variable of variables) {
          const resource = { type, logicalId, payload, sourceFile: 'src/declared.ts', variable }
          const input = { resource, deployed, changes: [change], redactions: [] }
          const lines = plain(generateConstructDiff(input, { context: Infinity }))
          expect(changedLines(lines), `${type} as ${JSON.stringify(variable)}`).toHaveLength(2)
          // The construct as the file holds it, below its imports.
          const constructLines = fileLines(resource, 'src/declared.ts')
          const opener = constructLines.findIndex(line => / = new [A-Z]\w*\(/.test(line))
          expect(constructLines[opener]).toContain(`${variable.local ?? variable.name} = new `)
          expect(currentSide(lines.slice(1)), `${type} as ${JSON.stringify(variable)}`).toEqual(constructLines.slice(opener))
        }
      }
    })

    /** The lines naming a file, on the current side of a diff with the whole construct shown. */
    const pathLines = (lines: string[]) => lines.filter(line => /entrypoint:|playwrightConfigPath:/.test(line))

    const browserCheck = (frequency: number) => ({
      id: 'home-uuid',
      checkType: 'BROWSER',
      name: 'Home',
      frequency,
      activated: true,
      muted: false,
      locations: ['eu-west-1'],
      tags: [],
      script: 'test()',
      scriptPath: 'tests/home.spec.ts',
    })

    it('shows a script and stylesheet at the paths the files are written to', () => {
      const api = (frequency: number) => apiCheck({
        frequency,
        localSetupScript: 'setup()',
        setupScriptPath: 'scripts/setup.ts',
        localTearDownScript: 'teardown()',
      })
      const dashboard = (refreshRate: number) => ({ id: 'board-uuid', header: 'Board', customCSS: 'body {}', refreshRate })
      const cases: [GenerateDiffInput['resource'], Record<string, unknown>, GenerateDiffChange, string[]][] = [
        [
          { type: 'check', logicalId: 'home', payload: browserCheck(10), sourceFile: 'src/checks/home.check.ts' },
          browserCheck(5), { path: '/frequency', before: 5, after: 10 },
          ['    entrypoint: \'../../tests/home.spec.ts\','],
        ],
        [
          { type: 'check', logicalId: 'orders-api', payload: api(10), sourceFile: 'src/checks/orders.check.ts' },
          api(5), { path: '/frequency', before: 5, after: 10 },
          ['    entrypoint: \'../../scripts/setup.ts\',', '    entrypoint: \'./orders-api-teardown.ts\','],
        ],
        [
          { type: 'dashboard', logicalId: 'board', payload: dashboard(60), sourceFile: 'src/board.ts' },
          dashboard(30), { path: '/refreshRate', before: 30, after: 60 },
          ['    entrypoint: \'./board.css\','],
        ],
      ]
      for (const [resource, deployed, change, expected] of cases) {
        const input = { resource, deployed, changes: [change], redactions: [] }
        const lines = plain(generateConstructDiff(input, { context: Infinity }))
        expect(changedLines(lines)).toHaveLength(2)
        const shown = pathLines(currentSide(lines))
        expect(shown).toEqual(expected)
        expect(pathLines(fileLines(resource, resource.sourceFile!))).toEqual(shown)
      }
    })

    it('shows a check declared in its own spec file with the paths of the construct beside it', () => {
      const resource = { type: 'check', logicalId: 'home', payload: browserCheck(10), sourceFile: 'packages/web/tests/home.spec.ts' }
      const lines = plain(generateConstructDiff({
        resource,
        deployed: browserCheck(5),
        changes: [{ path: '/frequency', before: 5, after: 10 }],
        redactions: [],
      }, { context: Infinity }))
      const shown = pathLines(currentSide(lines))
      expect(shown).toEqual(['    entrypoint: \'./home.spec.ts\','])
      expect(pathLines(fileLines(resource, 'packages/web/tests/home.check.ts'))).toEqual(shown)
    })

    it('shows no path change for a renamed check whose source file is its own spec', () => {
      const named = (name: string) => ({ ...browserCheck(10), name, scriptPath: 'tests/home.check.ts' })
      const lines = plain(generateConstructDiff({
        resource: { type: 'check', logicalId: 'home', payload: named('Home'), sourceFile: 'tests/home.check.ts' },
        deployed: named('Old'),
        changes: [{ path: '/name', before: 'Old', after: 'Home' }],
        redactions: [],
      }, { context: Infinity }))
      expect(changedLines(lines)).toEqual(['-  name: \'Old\',', '+  name: \'Home\','])
    })

    it('shows the paths below the project\'s base path when it is given, as the files are written', () => {
      const api = (frequency: number) => apiCheck({ frequency, localSetupScript: 'setup()', setupScriptPath: 'scripts/setup.ts' })
      const suite = (frequency: number) => ({
        id: 'suite-uuid',
        checkType: 'PLAYWRIGHT',
        name: 'Web',
        frequency,
        activated: true,
        muted: false,
        locations: ['eu-west-1'],
        tags: [],
        testCommand: 'npx playwright test --config playwright.config.ts',
        workingDir: 'packages/web',
      })
      const cases: [GenerateDiffInput['resource'], Record<string, unknown>, string, string[]][] = [
        [
          { type: 'check', logicalId: 'home', payload: browserCheck(10), sourceFile: 'packages/web/src/home.check.ts', basePath: 'packages/web' },
          browserCheck(5), 'packages/web/src/home.check.ts',
          ['    entrypoint: \'../tests/home.spec.ts\','],
        ],
        [
          { type: 'check', logicalId: 'orders-api', payload: api(10), sourceFile: 'packages/web/src/orders.check.ts', basePath: 'packages/web' },
          api(5), 'packages/web/src/orders.check.ts',
          ['    entrypoint: \'../scripts/setup.ts\','],
        ],
        [
          // Declared in its own spec below the base path: the construct is written beside the spec.
          { type: 'check', logicalId: 'home', payload: browserCheck(10), sourceFile: 'packages/web/tests/home.spec.ts', basePath: 'packages/web' },
          browserCheck(5), 'packages/web/tests/home.check.ts',
          ['    entrypoint: \'./home.spec.ts\','],
        ],
        [
          // A workspace member's suite: the base path is the root, its working directory the member.
          { type: 'check', logicalId: 'web', payload: suite(10), sourceFile: 'src/suites.ts', basePath: '' },
          suite(5), 'src/suites.ts',
          ['  playwrightConfigPath: \'../packages/web/playwright.config.ts\','],
        ],
      ]
      for (const [resource, deployed, filePath, expected] of cases) {
        const input = { resource, deployed, changes: [{ path: '/frequency', before: 5, after: 10 }], redactions: [] }
        const lines = plain(generateConstructDiff(input, { context: Infinity }))
        expect(changedLines(lines), resource.sourceFile).toHaveLength(2)
        const shown = pathLines(currentSide(lines))
        expect(shown, resource.sourceFile).toEqual(expected)
        expect(pathLines(fileLines(resource, filePath)), resource.sourceFile).toEqual(shown)
      }
    })

    it('lists the changes rather than throwing for a resource whose logical ID is not a string', () => {
      const resource = { type: 'check', logicalId: 42, payload: browserCheck(10), sourceFile: 'src/home.check.ts' }
      const lines = plain(generateConstructDiff({
        resource: resource as unknown as GenerateDiffInput['resource'],
        deployed: browserCheck(5),
        changes: [{ path: '/frequency', before: 5, after: 10 }],
        redactions: [],
      }))
      expect(lines.length).toBeGreaterThan(0)
    })

    it('refers to the friends of a check declared in its own spec as the file beside it does', () => {
      const payload = { ...browserCheck(10), alertChannelSubscriptions: [{ id: 1, alertChannelId: 8, checkId: 'home-uuid', activated: true }] }
      const resource = { type: 'check', logicalId: 'home', payload, sourceFile: 'tests/home.spec.ts' }
      // A variable only the spec could use is not one the generated construct file can.
      const friends: GenerateDiffInput['friends'] = [
        { type: 'alert-channel', logicalId: 'ops', physicalId: 8, variable: { name: 'ops', file: 'tests/home.spec.ts', kind: 'local' } },
      ]
      const lines = plain(generateConstructDiff({
        resource,
        deployed: { ...payload, frequency: 5 },
        changes: [{ path: '/frequency', before: 5, after: 10 }],
        redactions: [],
        friends,
      }, { context: Infinity }))
      const reference = (text: string[]) => text.filter(line => line.includes('AlertChannel.fromId') || /^\s*ops,$/.test(line))
      const shown = reference(currentSide(lines))
      expect(shown).toEqual(['    AlertChannel.fromId(8),'])
      const { files, failures } = generateConstructFiles({
        resources: [resource, { type: 'alert-channel-subscription', logicalId: 'sub', payload: { alertChannelId: 8, checkId: 'home-uuid' } }],
        friends,
      })
      expect(failures).toEqual([])
      const construct = files.find(file => file.path === 'tests/home.check.ts')!
      expect(reference(construct.content.split('\n'))).toEqual(shown)
    })

    it('shows a Playwright check suite\'s config path relative to its source file, as the file does', () => {
      const suite = (frequency: number) => ({
        id: 'suite-uuid',
        checkType: 'PLAYWRIGHT',
        name: 'Smoke',
        frequency,
        activated: true,
        muted: false,
        locations: ['eu-west-1'],
        tags: [],
        testCommand: 'npx playwright test --config e2e/playwright.config.ts',
      })
      const resource = { type: 'check', logicalId: 'smoke', payload: suite(10), sourceFile: 'src/suites/smoke.ts' }
      const lines = plain(generateConstructDiff({
        resource,
        deployed: suite(5),
        changes: [{ path: '/frequency', before: 5, after: 10 }],
        redactions: [],
      }, { context: Infinity }))
      const shown = pathLines(currentSide(lines))
      expect(shown).toEqual(['  playwrightConfigPath: \'../../e2e/playwright.config.ts\','])
      expect(pathLines(fileLines(resource, 'src/suites/smoke.ts'))).toEqual(shown)
    })

    it('shows the config path of a Playwright check suite declared in its config, relative to the construct beside it, as the file does', () => {
      const suite = (frequency: number) => ({
        id: 'suite-uuid',
        checkType: 'PLAYWRIGHT',
        name: 'Web',
        frequency,
        activated: true,
        muted: false,
        locations: ['eu-west-1'],
        tags: [],
        testCommand: 'npx playwright test --config playwright.config.ts',
      })
      const resource = { type: 'check', logicalId: 'web', payload: suite(10), sourceFile: 'apps/web/playwright.config.ts' }
      const lines = plain(generateConstructDiff({
        resource,
        deployed: suite(5),
        changes: [{ path: '/frequency', before: 5, after: 10 }],
        redactions: [],
      }, { context: Infinity }))
      const shown = pathLines(currentSide(lines))
      expect(shown).toEqual(['  playwrightConfigPath: \'playwright.config.ts\','])
      expect(pathLines(fileLines(resource, 'apps/web/web.check.ts'))).toEqual(shown)
    })
  })

  describe('a Playwright check suite', () => {
    const SUITE_TEST_COMMAND = 'npx playwright test --config playwright.config.ts --project chromium mobile --grep \'@smoke|@critical\''

    const suite = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
      id: 'suite-uuid',
      checkType: 'PLAYWRIGHT',
      name: 'Storefront smoke suite',
      frequency: 10,
      activated: true,
      muted: false,
      locations: ['eu-west-1'],
      tags: [],
      groupId: null,
      testCommand: SUITE_TEST_COMMAND,
      installCommand: 'npm ci',
      useGlobalAlertSettings: true,
      environmentVariables: [],
      alertChannelSubscriptions: [],
      privateLocationAssignments: [],
      ...overrides,
    })

    const suiteDrift = (
      payload: Record<string, unknown>,
      deployed: Record<string, unknown>,
      changes: GenerateDiffChange[],
    ) =>
      plain(generateConstructDiff({
        resource: { type: 'check', logicalId: 'storefront-smoke', payload },
        deployed,
        changes,
        redactions: CHECK_RULES,
      }, { context: Infinity }))

    it('draws a frequency change with the config path generateConstructFiles writes', () => {
      const lines = suiteDrift(suite(), suite({ frequency: 5 }), [{ path: '/frequency', before: 5, after: 10 }])
      expect(changedLines(lines)).toEqual([
        '-  frequency: Frequency.EVERY_5M,',
        '+  frequency: Frequency.EVERY_10M,',
      ])
      const configLine = '  playwrightConfigPath: \'../../../playwright.config.ts\','
      expect(lines).toContain(` ${configLine}`)
      const { files } = generateConstructFiles({ resources: [{ type: 'check', logicalId: 'storefront-smoke', payload: suite() }] })
      expect(files[0].content).toContain(`${configLine}\n`)
    })

    it('keeps the config path on both sides when the file the construct is written to changed', () => {
      // The tag names the file, two directories deeper than the default one.
      const tagged = suite({ tags: ['checkly-import-filename:team/smoke'] })
      const lines = suiteDrift(suite(), tagged, [{ path: '/tags', before: tagged.tags, after: [] }])
      expect(lines).toContain('   playwrightConfigPath: \'../../../playwright.config.ts\',')
      expect(changedLines(lines).filter(line => line.includes('playwrightConfigPath'))).toEqual([])
    })

    it('draws only the test command when a command without a config replaced the default one', () => {
      const payload = suite({ testCommand: 'yarn playwright test' })
      const lines = suiteDrift(payload, { ...payload, testCommand: 'npx playwright test' }, [
        { path: '/testCommand', before: 'npx playwright test', after: 'yarn playwright test' },
      ])
      // The changed property is spelled out on both sides, the default included.
      expect(changedLines(lines)).toEqual([
        '-  testCommand: \'npx playwright test\',',
        '+  testCommand: \'yarn playwright test\',',
      ])
    })

    it('lists a deleted suite\'s changes, as for any resource without a current payload, without an import refusal', () => {
      const lines = plain(generateConstructDiff({
        deployed: suite({ frequency: 5 }),
        changes: [{ path: '/frequency', before: 5 }],
        redactions: CHECK_RULES,
      } as unknown as GenerateDiffInput))
      expect(lines).toEqual(['reason: (the resource has no payload to render)', 'note: /frequency: 5 -> (absent)'])
    })

    it('writes the placeholder config path on both sides for a test command that names none', () => {
      const payload = suite({ testCommand: 'npx playwright test' })
      const lines = suiteDrift(payload, { ...payload, frequency: 5 }, [{ path: '/frequency', before: 5, after: 10 }])
      expect(changedLines(lines)).toEqual([
        '-  frequency: Frequency.EVERY_5M,',
        '+  frequency: Frequency.EVERY_10M,',
      ])
      expect(lines).toContain(
        '   playwrightConfigPath: \'../../../playwright.config.ts\', // Placeholder: point this at the project\'s Playwright config.',
      )
    })
  })
})
