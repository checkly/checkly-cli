import { beforeEach, describe, expect, it } from 'vitest'

import { AlertChannel } from '../../../constructs/alert-channel.js'
import { ApiCheck } from '../../../constructs/api-check.js'
import { RetryStrategyBuilder } from '../../../constructs/retry-strategy.js'
import { CheckGroupV2 } from '../../../constructs/check-group-v2.js'
import { Dashboard } from '../../../constructs/dashboard.js'
import { EmailAlertChannel } from '../../../constructs/email-alert-channel.js'
import { PrivateLocation } from '../../../constructs/private-location.js'
import { IncidentioAlertChannel } from '../../../constructs/incidentio-alert-channel.js'
import { MaintenanceWindow } from '../../../constructs/maintenance-window.js'
import { MSTeamsAlertChannel } from '../../../constructs/msteams-alert-channel.js'
import { TelegramAlertChannel } from '../../../constructs/telegram-alert-channel.js'
import { TracerouteMonitor } from '../../../constructs/traceroute-monitor.js'
import { Project } from '../../../constructs/project.js'
import { Session } from '../../../constructs/session.js'
import { StatusPage } from '../../../constructs/status-page.js'
import { StatusPageService } from '../../../constructs/status-page-service.js'
import { StatusPageV3 } from '../../../constructs/status-page-v3.js'
import type { AuxiliaryResourceSync, DiffChange, DiffEntry, ResourceSync } from '../../../rest/projects.js'
import { idKey, physicalIdsFromPlan } from '../import-shape.js'
import { renderResourceDiff, type RenderedLine } from '../render.js'
import { isShapeChangePath } from '../shape-changes.js'

/**
 * The lines printed under an updated resource (`render.ts`): which of the
 * branches applies, and what each prints.
 */

let project: Project

beforeEach(() => {
  Session.reset()
  Session.project = new Project('proj', { name: 'Project' })
  project = Session.project
})

/** A project with one group, one channel and one check subscribed to it, as the deploy payload sends them. */
function scenario (checkOverrides: Record<string, unknown> = {}) {
  const group = new CheckGroupV2('grp', { name: 'Website Group' })
  const email = new EmailAlertChannel('email', { address: 'ops@example.com' })
  const check = new ApiCheck('api', {
    name: 'API',
    group,
    alertChannels: [email],
    request: { url: 'https://example.com/health', method: 'GET' },
    ...checkOverrides,
  })
  // What the deploy sends: the constructs' own payloads plus the subscription
  // the check declares.
  const local: ResourceSync[] = [
    { type: 'check-group', logicalId: 'grp', member: true, payload: group.synthesize() },
    { type: 'alert-channel', logicalId: 'email', member: true, payload: email.synthesize() },
    { type: 'check', logicalId: 'api', member: true, payload: check.synthesize() },
    {
      type: 'alert-channel-subscription',
      logicalId: 'sub',
      member: true,
      payload: { alertChannelId: { ref: 'email' }, checkId: { ref: 'api' }, activated: true },
    },
  ]
  return { group, email, check, local }
}

// A check deployed without a strategy before the CLI sent a default one holds
// null beside the backend's default `doubleCheck: true`, which the import
// format spells as the default single retry.
const doubleCheckRetry = { type: 'SINGLE_RETRY', baseBackoffSeconds: 0, sameRegion: false }

/**
 * The check as Checkly has it: the import format, the request at the deployed
 * URL, its subscription row, and the single retry a check deployed without a
 * strategy retries with.
 */
function deployed (overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'check-uuid',
    checkType: 'API',
    name: 'API',
    activated: true,
    muted: false,
    doubleCheck: true,
    retryStrategy: doubleCheckRetry,
    groupId: 42,
    locations: [],
    tags: [],
    degradedResponseTime: 5000,
    maxResponseTime: 20000,
    request: { url: 'https://example.com/health', method: 'GET', headers: [], queryParameters: [], assertions: [] },
    alertChannelSubscriptions: [{ id: 1, alertChannelId: 7, checkId: 'check-uuid', activated: true }],
    privateLocationAssignments: [],
    ...overrides,
  }
}

const plan = (entry: DiffEntry, ...rest: DiffEntry[]): DiffEntry[] => [
  { type: 'check-group', logicalId: 'grp', physicalId: 42, action: 'UNCHANGED' },
  { type: 'alert-channel', logicalId: 'email', physicalId: 7, action: 'UNCHANGED' },
  { type: 'alert-channel-subscription', logicalId: 'sub', physicalId: 1, action: 'UNCHANGED', foldedInto: { type: 'check', logicalId: 'api' } },
  entry,
  ...rest,
]

/**
 * The rendered lines as text with the marker a unified diff gives each one,
 * so the assertions below read like the diff they check.
 */
function plain (lines: RenderedLine[]): string[] {
  return lines.map(line => {
    switch (line.kind) {
      case 'add': return `+${line.text}`
      case 'remove': return `-${line.text}`
      case 'kept': return `!${line.text}`
      case 'context': return ` ${line.text}`
      case 'nested': return `  ${plain([line.line])[0]}`
      case 'hunk': return '@@'
      default: return line.text
    }
  })
}

function render (
  entry: DiffEntry,
  local: ResourceSync[],
  extra: DiffEntry[] = [],
  auxiliary?: AuxiliaryResourceSync[],
) {
  const diff = plan(entry, ...extra)
  return plain(renderResourceDiff({
    entry,
    local: local.find(resource => resource.logicalId === entry.logicalId && resource.type === entry.type),
    localResources: local,
    diff,
    project,
    ids: physicalIdsFromPlan(diff, local),
    auxiliary,
  }))
}

describe('renderResourceDiff', () => {
  it('prints the construct diff of the deployed and the local rendering, references as variables', () => {
    const { local } = scenario({ request: { url: 'https://example.com/v2/health', method: 'GET' } })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        physicalId: 'check-uuid',
        action: 'UPDATE',
        sourceFile: 'src/api.check.ts',
        changes: [{ path: '/request/url', origin: 'code', before: 'https://example.com/health', after: 'https://example.com/v2/health' }],
        before: deployed(),
        redactions: [],
      },
      local,
    )
    // The source file is the resource header's business, not the diff's.
    expect(lines[0]).toBe('@@')
    const text = lines.join('\n')
    expect(text).toContain('-    url: \'https://example.com/health\'')
    expect(text).toContain('+    url: \'https://example.com/v2/health\'')
    // Everything the two sides agree on cancels: the group and the channel
    // render as the same variables on both, so neither is a changed line —
    // and neither side had to fall back to `fromId`.
    const changed = lines.filter(line => /^[-+](?![-+]{2} )/.test(line))
    expect(changed, changed.join('\n')).toHaveLength(2)
    expect(text).not.toContain('fromId')
    expect(text).not.toContain('secret changed')
  })

  // Both sides render as the code would read in the loaded project: a prop
  // its `checks` defaults supply is left out, not spelled out.
  it('renders against the loaded project\'s check defaults', () => {
    Session.checkDefaults = { muted: true }
    const { local } = scenario()
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        physicalId: 'check-uuid',
        action: 'UPDATE',
        changes: [{ path: '/muted', origin: 'code', before: false, after: true }],
        before: deployed({ muted: false }),
        redactions: [],
      },
      local,
    )
    expect(lines).toContain('-  muted: false,')
    expect(lines.filter(line => /^\+.*muted/.test(line))).toEqual([])
    expect(lines.join('\n')).not.toMatch(/activated|locations: \[\]/)
  })

  it('prints one line for changes that carry only a cause', () => {
    const { local } = scenario()
    expect(render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [
          { path: '/codeBundle', origin: 'code', cause: 'code bundle' },
          { path: '/cacheHash', origin: 'code', cause: 'dependency cache' },
        ],
        before: deployed(),
        redactions: [],
      },
      local,
    )).toEqual(['changed: code bundle, dependency cache'])
  })

  it('names a CLI upgrade rather than diffing two spellings of the same thing', () => {
    // A pre-4.0.9 project sent `doubleCheck: true`, which the API stored as
    // a retry strategy beside it; the upgraded CLI sends the strategy itself
    // and no `doubleCheck`, so the flag is the only reported change and the
    // two constructs render alike.
    const options = { baseBackoffSeconds: 60, maxRetries: 2, maxDurationSeconds: 600, sameRegion: true }
    const retryStrategy = { type: 'LINEAR', ...options }
    const { local } = scenario({ retryStrategy: RetryStrategyBuilder.linearStrategy(options) })
    expect(render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{ path: '/doubleCheck', origin: 'code', before: true }],
        before: deployed({ doubleCheck: true, retryStrategy }),
        redactions: [],
      },
      local,
    )).toEqual(['payload format changed (CLI upgrade)'])
  })

  it('names the CLI upgrade that spells a doubleCheck retry as the default single retry', () => {
    // The previous CLI sent neither a strategy nor the flag; this one sends
    // the default strategy and turns the flag off.
    const { local } = scenario()
    expect(render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [
          { path: '/doubleCheck', origin: 'code', after: false },
          { path: '/retryStrategy/baseBackoffSeconds', origin: 'code', after: 0 },
          { path: '/retryStrategy/sameRegion', origin: 'code', after: false },
          { path: '/retryStrategy/type', origin: 'code', after: 'SINGLE_RETRY' },
        ],
        before: deployed({ doubleCheck: true, retryStrategy: doubleCheckRetry }),
        redactions: [],
      },
      local,
    )).toEqual(['payload format changed (CLI upgrade)'])
  })

  it('shows a stored strategy the code no longer sets giving way to the default single retry', () => {
    const { local } = scenario()
    const stored = { type: 'FIXED', baseBackoffSeconds: 30, maxRetries: 2, maxDurationSeconds: 600, sameRegion: true }
    const text = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{ path: '/retryStrategy', origin: 'code', after: null }],
        before: deployed({ doubleCheck: true, retryStrategy: stored }),
        redactions: [],
      },
      local,
    ).join('\n')
    expect(text).toContain('RetryStrategyBuilder.fixedStrategy(')
    expect(text).toContain('RetryStrategyBuilder.singleRetry(')
    expect(text).not.toContain('noRetries')
  })

  /**
   * The codegen leaves a retired location out of both renderings,
   * so the deployed one the code drops is named on a line of its own.
   */
  it('still shows a retired location the deploy removes', () => {
    const { local } = scenario({ locations: ['eu-central-1'] })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{ path: '/locations/k1', origin: 'code', before: 'me-south-1' }],
        before: deployed({ locations: ['me-south-1', 'eu-central-1'] }),
        redactions: [],
      },
      local,
    )
    expect(lines).toEqual(['/locations/k1: "me-south-1" -> (absent)'])
  })

  it('leaves a deployed snippet reference out of both sides', () => {
    const { local } = scenario({ request: { url: 'https://example.com/v2/health', method: 'GET' } })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{ path: '/request/url', origin: 'code', before: 'https://example.com/health', after: 'https://example.com/v2/health' }],
        // A setup snippet attached in the web app: the codegen would resolve
        // it through a file no preview registers, and a deploy clears it.
        before: deployed({ setupSnippetId: 42, tearDownSnippetId: 43 }),
        redactions: [],
      },
      local,
    )
    const text = lines.join('\n')
    expect(text).not.toContain('could not render')
    expect(text).not.toContain('snippet')
    expect(text).toContain('+    url: \'https://example.com/v2/health\'')
    // A group's codegen resolves a snippet reference the same way.
    const { local: withGroup } = scenario()
    const group = withGroup.find(resource => resource.type === 'check-group') as ResourceSync
    group.payload = { ...group.payload, name: 'Website Group v2' }
    const groupLines = render(
      {
        type: 'check-group',
        logicalId: 'grp',
        physicalId: 42,
        action: 'UPDATE',
        changes: [{ path: '/name', origin: 'code', before: 'Website Group', after: 'Website Group v2' }],
        before: { id: 42, name: 'Website Group', setupSnippetId: 42, alertChannelSubscriptions: [], privateLocationAssignments: [] },
        redactions: [],
      },
      withGroup,
    )
    expect(groupLines.join('\n')).not.toContain('could not render')
    expect(groupLines.join('\n')).toContain('+  name: \'Website Group v2\'')
  })

  it('leaves the status page versions of a maintenance window out of both sides', () => {
    const window = new MaintenanceWindow('mw', {
      name: 'MW v2',
      tags: ['prod'],
      startsAt: new Date('2026-01-01T00:00:00.000Z'),
      endsAt: new Date('2026-01-02T00:00:00.000Z'),
    })
    const local: ResourceSync[] = [{ type: 'maintenance-window', logicalId: 'mw', member: true, payload: window.synthesize() }]
    const lines = render(
      {
        type: 'maintenance-window',
        logicalId: 'mw',
        physicalId: 'mw-uuid',
        action: 'UPDATE',
        changes: [{ path: '/name', origin: 'code', before: 'MW', after: 'MW v2' }],
        // Versions a window's row carries when the request did not ask for
        // auxiliary status pages: no property of the construct, so neither
        // side prints them.
        before: {
          ...window.synthesize(),
          id: 'mw-uuid',
          name: 'MW',
          startsAt: '2026-01-01T00:00:00.000Z',
          endsAt: '2026-01-02T00:00:00.000Z',
          statusPageVersions: { 'page-uuid': 2 },
        },
        redactions: [],
      },
      local,
    )
    const text = lines.join('\n')
    expect(text).not.toContain('could not render')
    expect(text).not.toContain('statusPageVersions')
    expect(text).toContain('+  name: \'MW v2\'')
  })

  describe('the properties the code spells out', () => {
    const retry = { type: 'LINEAR', baseBackoffSeconds: 60, maxRetries: 2, maxDurationSeconds: 600, sameRegion: true }

    /** The account moved `baseBackoffSeconds` to the default, 60; the code still says 12. */
    const backoffMoved = (spelledOut?: ReadonlySet<string>) => {
      const { local } = scenario({ retryStrategy: RetryStrategyBuilder.linearStrategy({ baseBackoffSeconds: 12 }) })
      const entry: DiffEntry = {
        type: 'check',
        logicalId: 'api',
        physicalId: 'check-uuid',
        action: 'UPDATE',
        changes: [{ path: '/retryStrategy/baseBackoffSeconds', origin: 'remote', before: 12, after: 60 }],
        before: deployed({ retryStrategy: retry }),
        redactions: [],
      }
      const diff = plan(entry)
      return plain(renderResourceDiff({
        entry,
        local: local.find(resource => resource.type === 'check'),
        localResources: local,
        diff,
        project,
        ids: physicalIdsFromPlan(diff, local),
        spelledOut,
      }))
    }

    it('shows a value moved to a default as a change of the line the code has, not as an addition', () => {
      const changed = (lines: string[]) => lines.filter(line => line.startsWith('+') || line.startsWith('-'))
      // Without the set, the deployed side leaves the default out, and the
      // account's value is nowhere to be seen.
      expect(changed(backoffMoved())).toEqual(['+    baseBackoffSeconds: 12,'])
      expect(changed(backoffMoved(new Set(['retryStrategy', 'retryStrategy.baseBackoffSeconds'])))).toEqual([
        '-    baseBackoffSeconds: 60,',
        '+    baseBackoffSeconds: 12,',
      ])
    })

    it('renders a spelled-out check prop and keyed list flags on both sides, and nothing for the rest', () => {
      const { local } = scenario({
        muted: true,
        request: {
          url: 'https://example.com/health',
          method: 'GET',
          headers: [{ key: 'x-a', value: '1', locked: true }, { key: 'x-b', value: '2' }],
        },
      })
      const entry: DiffEntry = {
        type: 'check',
        logicalId: 'api',
        physicalId: 'check-uuid',
        action: 'UPDATE',
        changes: [{ path: '/muted', origin: 'remote', before: true, after: false }],
        before: deployed({
          muted: false,
          request: {
            url: 'https://example.com/health',
            method: 'GET',
            headers: [
              { key: 'x-a', value: '1', locked: true, secret: false },
              { key: 'x-b', value: '2', locked: false, secret: false },
            ],
            queryParameters: [],
            assertions: [],
          },
        }),
        redactions: [],
      }
      const diff = plan(entry)
      const lines = plain(renderResourceDiff({
        entry,
        local: local.find(resource => resource.type === 'check'),
        localResources: local,
        diff,
        project,
        ids: physicalIdsFromPlan(diff, local),
        spelledOut: new Set(['muted', 'request', 'request.headers', 'request.headers[x-a].locked']),
      }))
      expect(lines.filter(line => line.startsWith('+') || line.startsWith('-'))).toEqual([
        '-  muted: false,',
        '+  muted: true,',
      ])
      // The header the code spells `locked` on renders it alike on both
      // sides, and the other header's `locked: false`, which only the account
      // holds, is a line on neither: nothing but `muted` changed above.
      expect(lines.join('\n')).not.toContain('locked: false')
    })
  })

  describe('the variable a construct is referred to by', () => {
    /** A check moved from the group `old` (43) to the group `grp` (42). */
    const moved = () => {
      const { local } = scenario()
      const previous = new CheckGroupV2('old', { name: 'Old Group' })
      local.push({ type: 'check-group', logicalId: 'old', member: true, payload: previous.synthesize() })
      const entry: DiffEntry = {
        type: 'check',
        logicalId: 'api',
        physicalId: 'check-uuid',
        action: 'UPDATE',
        changes: [{ path: '/groupId', origin: 'code', before: 43, after: 42 }],
        before: deployed({ groupId: 43 }),
        redactions: [],
      }
      const diff = plan(entry, { type: 'check-group', logicalId: 'old', physicalId: 43, action: 'UNCHANGED' })
      return (variableNames?: ReadonlyMap<string, string>) => plain(renderResourceDiff({
        entry,
        local: local.find(resource => resource.type === 'check'),
        localResources: local,
        diff,
        project,
        ids: physicalIdsFromPlan(diff, local),
        variableNames,
      }))
    }

    it('is the name the construct has in the code, on both sides', () => {
      const lines = moved()(new Map([
        [idKey('check-group', 'grp'), 'websiteTeam'],
        [idKey('check-group', 'old'), 'previous'],
        [idKey('alert-channel', 'email'), 'onCall'],
      ]))
      expect(lines).toContain('-  group: previous,')
      expect(lines).toContain('+  group: websiteTeam,')
      expect(lines).toContain('     onCall,')
    })

    it('is a generated name for a construct the code gives none', () => {
      const lines = moved()(new Map([[idKey('check-group', 'grp'), 'websiteTeam']]))
      expect(lines).toContain('-  group: oldGroup,')
      expect(lines).toContain('+  group: websiteTeam,')
      expect(lines.join('\n')).toMatch(/^ {5}\w+Alert,$/m)
    })

    it('keeps the code\'s name for its construct when another construct\'s derived name is the same', () => {
      // `old` sorts after `grp` and is named in the code; `grp` has no name
      // there, and "Website Group" derives the very same identifier.
      const lines = moved()(new Map([[idKey('check-group', 'old'), 'websiteGroup']]))
      expect(lines).toContain('-  group: websiteGroup,')
      expect(lines).toContain('+  group: websiteGroup2,')
    })

    it('names the rendered construct itself, which keeps the name while its content changes', () => {
      const { local } = scenario()
      const group = local.find(resource => resource.type === 'check-group') as ResourceSync
      group.payload = { ...group.payload, name: 'Renamed' }
      const entry: DiffEntry = {
        type: 'check-group',
        logicalId: 'grp',
        physicalId: 42,
        action: 'UPDATE',
        changes: [{ path: '/name', origin: 'code', before: 'Website Group', after: 'Renamed' }],
        before: { id: 42, name: 'Website Group', alertChannelSubscriptions: [], privateLocationAssignments: [] },
        redactions: [],
      }
      const diff = plan(entry)
      const lines = plain(renderResourceDiff({
        entry,
        local: group,
        localResources: local,
        diff,
        project,
        ids: physicalIdsFromPlan(diff, local),
        variableNames: new Map([[idKey('check-group', 'grp'), 'websiteTeam']]),
      }))
      expect(lines).toContain(' export const websiteTeam = new CheckGroupV2(\'grp\', {')
      expect(lines.filter(line => line.startsWith('+') || line.startsWith('-'))).toEqual([
        '-  name: \'Website Group\',',
        '+  name: \'Renamed\',',
      ])
    })

    it.each([
      ['the code', new Map([[idKey('check-group', 'grp'), 'websiteGroup']]), 'websiteGroup'],
      // The logical id `website` and the name "Website" both make `websiteGroup`.
      ['the logical id', undefined, 'websiteGroup'],
    ])('names the rendered construct after %s even when the codegen derives the same name from its content', (
      _case, variableNames, expected,
    ) => {
      const group = new CheckGroupV2('website', { name: 'Website v2' })
      const local: ResourceSync[] = [
        { type: 'check-group', logicalId: 'website', member: true, payload: group.synthesize() },
      ]
      const entry: DiffEntry = {
        type: 'check-group',
        logicalId: 'website',
        physicalId: 42,
        action: 'UPDATE',
        changes: [{ path: '/name', origin: 'code', before: 'Website', after: 'Website v2' }],
        before: { id: 42, name: 'Website', alertChannelSubscriptions: [], privateLocationAssignments: [] },
        redactions: [],
      }
      const lines = plain(renderResourceDiff({
        entry,
        local: local[0],
        localResources: local,
        diff: [entry],
        project,
        ids: physicalIdsFromPlan([entry], local),
        variableNames: variableNames && new Map([[idKey('check-group', 'website'), 'websiteGroup']]),
      }))
      expect(lines).toContain(` export const ${expected} = new CheckGroupV2('website', {`)
      expect(lines.filter(line => line.startsWith('+') || line.startsWith('-'))).toEqual([
        '-  name: \'Website\',',
        '+  name: \'Website v2\',',
      ])
    })
  })

  it('shows a script change as a text diff of its own, beside the construct diff when there is one', () => {
    const script = (line: string) => `const { test } = require('@playwright/test')\n${line}\n`
    const browser = (overrides: Record<string, unknown>) => ({
      checkType: 'BROWSER',
      name: 'Browser',
      activated: true,
      muted: false,
      locations: [],
      tags: [],
      alertChannelSubscriptions: [],
      privateLocationAssignments: [],
      ...overrides,
    })
    const local: ResourceSync[] = [
      { type: 'check', logicalId: 'browser', member: true, payload: browser({ script: script('test("b", () => {})'), muted: true }) },
    ]
    const withMuted = render(
      {
        type: 'check',
        logicalId: 'browser',
        physicalId: 'browser-uuid',
        action: 'UPDATE',
        changes: [
          { path: '/script', origin: 'code', before: { $hash: 'a' }, after: { $hash: 'b' } },
          { path: '/muted', origin: 'code', before: false, after: true },
        ],
        before: browser({ id: 'browser-uuid', script: script('test("a", () => {})') }),
        redactions: [],
      },
      local,
    )
    const text = withMuted.join('\n')
    expect(text).toContain('+  muted: true')
    expect(text).toContain('/script:')
    expect(text).toContain('-test("a", () => {})')
    expect(text).toContain('+test("b", () => {})')
    // The script alone: the constructs agree, the text diff is all there is.
    const alone = render(
      {
        type: 'check',
        logicalId: 'browser',
        physicalId: 'browser-uuid',
        action: 'UPDATE',
        changes: [{ path: '/script', origin: 'code', before: { $hash: 'a' }, after: { $hash: 'b' } }],
        before: browser({ id: 'browser-uuid', script: script('test("a", () => {})'), muted: true }),
        redactions: [],
      },
      local,
    )
    expect(alone[0]).toBe('/script:')
    expect(alone.join('\n')).not.toContain('muted')
  })

  it('still names a cause beside the construct diff', () => {
    const { local } = scenario({ request: { url: 'https://example.com/v2/health', method: 'GET' } })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [
          { path: '/request/url', origin: 'code', before: 'https://example.com/health', after: 'https://example.com/v2/health' },
          { path: '/cacheHash', origin: 'code', cause: 'dependency cache' },
        ],
        before: deployed(),
        redactions: [],
      },
      local,
    )
    expect(lines.join('\n')).toContain('+    url: \'https://example.com/v2/health\'')
    expect(lines.at(-1)).toBe('/cacheHash: changed (dependency cache)')
  })

  it('takes what the payload leaves out and the plan does not report from the deployed side', () => {
    const { local } = scenario({ request: { url: 'https://example.com/v2/health', method: 'GET' } })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{ path: '/request/url', origin: 'code', before: 'https://example.com/health', after: 'https://example.com/v2/health' }],
        // The row carries the empty request lists the deploy filled in; the construct never said them.
        before: deployed(),
        redactions: [],
      },
      local,
    )
    const changed = lines.filter(line => /^[-+](?![-+]{2} )/.test(line))
    expect(changed, changed.join('\n')).toHaveLength(2)
    expect(lines.join('\n')).not.toMatch(/headers|queryParameters|assertions/)
  })

  it('shows a traceroute moving to the default limits as a change, not a removal', () => {
    const check = new TracerouteMonitor('trace', { name: 'Trace', request: { url: 'example.com' } })
    const local: ResourceSync[] = [{ type: 'check', logicalId: 'trace', member: true, payload: check.synthesize() }]
    const lines = render(
      {
        type: 'check',
        logicalId: 'trace',
        physicalId: 'trace-uuid',
        action: 'UPDATE',
        changes: [
          { path: '/degradedResponseTime', origin: 'code', before: 10000, after: 500 },
          { path: '/maxResponseTime', origin: 'code', before: 20000, after: 1000 },
        ],
        before: {
          id: 'trace-uuid',
          checkType: 'TRACEROUTE',
          name: 'Trace',
          activated: true,
          muted: false,
          locations: [],
          tags: [],
          degradedResponseTime: 10000,
          maxResponseTime: 20000,
          request: { url: 'example.com' },
          alertChannelSubscriptions: [],
          privateLocationAssignments: [],
        },
        redactions: [],
      },
      local,
    )
    const text = lines.join('\n')
    expect(text).toContain('-  degradedResponseTime: 10000,')
    expect(text).toContain('+  degradedResponseTime: 500,')
    expect(text).toContain('-  maxResponseTime: 20000,')
    expect(text).toContain('+  maxResponseTime: 1000,')
  })

  it('shows an edit to a shape-change property as the construct diff it is', () => {
    const { local } = scenario({ retryStrategy: RetryStrategyBuilder.linearStrategy({ maxRetries: 3 }) })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{ path: '/retryStrategy', origin: 'code', before: null, after: { type: 'LINEAR', maxRetries: 3 } }],
        before: deployed(),
        redactions: [],
      },
      local,
    )
    const text = lines.join('\n')
    expect(text).not.toContain('CLI upgrade')
    expect(text).toContain('+  retryStrategy')
    expect(text).toContain('maxRetries: 3')
  })

  const CHANGED = { $masked: 'changed' }
  const SAME = { $masked: 'same' }
  const RULES = [
    { path: '/environmentVariables/*/value', kind: 'value', when: 'lockedOrSecret' },
    { path: '/request/basicAuth/password', kind: 'value' },
  ]
  const deployedVars = () =>
    deployed({
      environmentVariables: [
        { key: 'TOKEN', value: '', locked: true, secret: false },
        { key: 'REGION', value: 'eu', locked: false, secret: false },
      ],
    })

  it('shows a rotated secret inline, masked and marked beside its key, never valued', () => {
    const { local } = scenario({
      environmentVariables: [
        { key: 'TOKEN', value: 'rotated-plaintext', locked: true },
        { key: 'REGION', value: 'eu', locked: false },
      ],
    })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{
          path: '/environmentVariables',
          origin: 'code',
          secret: true,
          before: [{ key: 'TOKEN', value: CHANGED, locked: true, secret: false }, { key: 'REGION', value: 'eu', locked: false }],
          after: [{ key: 'TOKEN', value: CHANGED, locked: true }, { key: 'REGION', value: 'eu', locked: false }],
        }],
        before: deployedVars(),
        redactions: RULES,
      },
      local,
    )
    const text = lines.join('\n')
    expect(text).not.toContain('rotated-plaintext')
    expect(text).not.toContain('\'\'')
    expect(text).toContain('-      value: \'********\',')
    expect(text).toContain('+      value: \'******** (changed)\',')
    expect(lines.filter(line => /^[-+](?![-+]{2} )/.test(line))).toHaveLength(2)
    expect(text).not.toContain('secret changed')
    expect(text).not.toContain('#')
  })

  it('never writes a mark or a mask into the plan or the deploy payload', () => {
    const { local } = scenario({
      environmentVariables: [{ key: 'TOKEN', value: 'rotated-plaintext', locked: true }],
    })
    const entry: DiffEntry = {
      type: 'check',
      logicalId: 'api',
      action: 'UPDATE',
      changes: [{
        path: '/environmentVariables',
        origin: 'code',
        secret: true,
        before: [{ key: 'TOKEN', value: CHANGED, locked: true }],
        after: [{ key: 'TOKEN', value: CHANGED, locked: true }],
      }],
      before: deployed({ environmentVariables: [{ key: 'TOKEN', value: '', locked: true, secret: false }] }),
      redactions: RULES,
    }
    const entrySnapshot = JSON.stringify(entry)
    const localSnapshot = JSON.stringify(local)
    render(entry, local)
    expect(JSON.stringify(entry)).toBe(entrySnapshot)
    expect(JSON.stringify(local)).toBe(localSnapshot)
  })

  it('shows a plain edit folded into a secret change beside the marked secret', () => {
    const { local } = scenario({
      environmentVariables: [
        { key: 'TOKEN', value: 'rotated-plaintext', locked: true },
        { key: 'REGION', value: 'us', locked: false },
      ],
    })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [
          { path: '/codeBundle', origin: 'code', cause: 'code bundle' },
          {
            path: '/environmentVariables',
            origin: 'code',
            secret: true,
            before: [{ key: 'TOKEN', value: CHANGED, locked: true }, { key: 'REGION', value: 'eu', locked: false }],
            after: [{ key: 'TOKEN', value: CHANGED, locked: true }, { key: 'REGION', value: 'us', locked: false }],
          },
        ],
        before: deployedVars(),
        redactions: RULES,
      },
      local,
    )
    const text = lines.join('\n')
    expect(text).toContain('+      value: \'******** (changed)\',')
    expect(text).toContain('-      value: \'eu\',')
    expect(text).toContain('+      value: \'us\',')
    expect(text).not.toContain('rotated-plaintext')
    expect(lines).toContain('/codeBundle: changed (code bundle)')
    expect(text).not.toContain('secret changed')
  })

  it('marks a secret rotated in Checkly on the deployed side, by key, whatever the row\'s order', () => {
    const { local } = scenario({
      environmentVariables: [
        { key: 'API_KEY', value: 'k', secret: true },
        { key: 'REGION', value: 'eu', locked: false },
      ],
    })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{
          path: '/environmentVariables',
          origin: 'remote',
          secret: true,
          before: [{ key: 'REGION', value: 'eu' }, { key: 'API_KEY', value: CHANGED, secret: true }],
          after: [{ key: 'REGION', value: 'eu' }, { key: 'API_KEY', value: CHANGED, secret: true }],
        }],
        before: deployed({
          environmentVariables: [
            { key: 'API_KEY', value: '', locked: false, secret: true },
            { key: 'REGION', value: 'eu', locked: false, secret: false },
          ],
        }),
        redactions: RULES,
      },
      local,
    )
    const text = lines.join('\n')
    expect(text).toContain('-      value: \'******** (changed in Checkly)\',')
    expect(text).toContain('+      value: \'********\',')
    // A `secret: true` variable prints its masked value beside the flag.
    expect(text).toContain('secret: true')
    expect(text).not.toContain('secret changed')
    // The deploy overwrites it, which the inline mark alone does not say.
    expect(lines.at(-1)).toBe('/environmentVariables: (changed in Checkly, overwritten by this deploy)')
  })

  it('marks a rotated scalar secret at its own path', () => {
    const { local } = scenario({
      request: { url: 'https://example.com/health', method: 'GET', basicAuth: { username: 'svc', password: 'rotated' } },
    })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{ path: '/request/basicAuth/password', origin: 'code', secret: true, before: CHANGED, after: CHANGED }],
        before: deployed({
          request: {
            url: 'https://example.com/health',
            method: 'GET',
            headers: [],
            queryParameters: [],
            assertions: [],
            basicAuth: { username: 'svc', password: '' },
          },
        }),
        redactions: RULES,
      },
      local,
    )
    const text = lines.join('\n')
    expect(text).not.toContain('rotated')
    expect(text).toContain('+      password: \'******** (changed)\',')
    expect(text).not.toContain('secret changed')
  })

  it('names a secret change after the block when no mark could be placed', () => {
    const { local } = scenario({
      environmentVariables: [{ key: 'NEW', value: 'rotated-plaintext', locked: true }],
    })
    // Renamed: the report matches nothing, the list shows the swap, masked.
    const renamed = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{
          path: '/environmentVariables',
          origin: 'code',
          secret: true,
          before: [{ key: 'OLD', value: SAME, locked: true }],
          after: [{ key: 'NEW', value: SAME, locked: true }],
        }],
        before: deployed({ environmentVariables: [{ key: 'OLD', value: '', locked: true, secret: false }] }),
        redactions: RULES,
      },
      local,
    )
    const text = renamed.join('\n')
    expect(text).not.toContain('rotated-plaintext')
    expect(text).toContain('-      key: \'OLD\',')
    expect(text).toContain('+      key: \'NEW\',')
    expect(text).not.toContain('\'\'')
    expect(renamed.at(-1)).toBe('secret changed: /environmentVariables')
    // An API that reports no markers at all: masked both sides, named after.
    const { local: same } = scenario({ environmentVariables: [{ key: 'TOKEN', value: 'plaintext-token', locked: true }] })
    const unmarked = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{ path: '/environmentVariables', origin: 'code', secret: true }],
        before: deployed({ environmentVariables: [{ key: 'TOKEN', value: '', locked: true, secret: false }] }),
        redactions: RULES,
      },
      same,
    )
    expect(unmarked).toEqual(['secret changed: /environmentVariables'])
  })

  it('does not render a secret change that no reported redaction rule reaches', () => {
    const { local } = scenario({
      environmentVariables: [
        { key: 'TOKEN', value: 'rotated-plaintext', locked: true },
        { key: 'REGION', value: 'us', locked: false },
      ],
    })
    const entry: DiffEntry = {
      type: 'check',
      logicalId: 'api',
      action: 'UPDATE',
      changes: [
        { path: '/request/url', origin: 'code', before: 'https://example.com/health', after: 'https://example.com/v2/health' },
        {
          path: '/environmentVariables',
          origin: 'code',
          secret: true,
          before: [{ key: 'TOKEN', value: CHANGED, locked: true }, { key: 'REGION', value: 'eu' }],
          after: [{ key: 'TOKEN', value: CHANGED, locked: true }, { key: 'REGION', value: 'us' }],
        },
      ],
      before: deployedVars(),
      redactions: [{ path: '/request/basicAuth/password', kind: 'value' }],
    }
    const lines = render(entry, local)
    expect(lines.join('\n')).not.toContain('rotated-plaintext')
    expect(lines).toEqual([
      '/request/url: "https://example.com/health" -> "https://example.com/v2/health"',
      'secret changed: /environmentVariables',
    ])
    // A reorder carries markers without the flag, and is guarded the same way.
    const reorder = render(
      {
        ...entry,
        changes: [{
          path: '/environmentVariables',
          origin: 'code',
          before: [{ key: 'TOKEN', value: SAME, locked: true }, { key: 'REGION', value: 'eu' }],
          after: [{ key: 'REGION', value: 'eu' }, { key: 'TOKEN', value: SAME, locked: true }],
        }],
      },
      local,
    )
    expect(reorder.join('\n')).not.toContain('rotated-plaintext')
    expect(reorder[0]).toContain('/environmentVariables: ')
    expect(reorder[0]).toContain('"********"')
    expect(reorder[0]).not.toContain('$masked')
    // A rule above the path reaches it as well as one below: an object rule
    // over basicAuth blanks the whole block on both sides, so the password's
    // mark has nowhere to land and the line carries it, but the entry renders.
    const { local: withAuth } = scenario({
      request: { url: 'https://example.com/v2/health', method: 'GET', basicAuth: { username: 'svc', password: 'rotated' } },
    })
    const above = render(
      {
        ...entry,
        changes: [
          entry.changes![0],
          { path: '/request/basicAuth/password', origin: 'code', secret: true, before: CHANGED, after: CHANGED },
        ],
        before: deployed({
          request: {
            url: 'https://example.com/health',
            method: 'GET',
            headers: [],
            queryParameters: [],
            assertions: [],
            basicAuth: { username: 'svc', password: '' },
          },
        }),
        redactions: [{ path: '/request/basicAuth', kind: 'object' }],
      },
      withAuth,
    )
    expect(above[0]).toBe('@@')
    expect(above.join('\n')).not.toContain('rotated')
    expect(above.at(-1)).toBe('secret changed: /request/basicAuth/password')
  })

  it('shows a variable flipped to locked as its plain value becoming a marked mask', () => {
    const { local } = scenario({
      environmentVariables: [{ key: 'REGION', value: 'now-locked', locked: true }],
    })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{
          path: '/environmentVariables',
          origin: 'code',
          secret: true,
          before: [{ key: 'REGION', value: CHANGED, locked: false }],
          after: [{ key: 'REGION', value: CHANGED, locked: true }],
        }],
        before: deployed({ environmentVariables: [{ key: 'REGION', value: 'eu', locked: false, secret: false }] }),
        redactions: RULES,
      },
      local,
    )
    const text = lines.join('\n')
    expect(text).not.toContain('now-locked')
    expect(text).toContain('-      value: \'eu\',')
    expect(text).toContain('+      value: \'******** (changed)\',')
    expect(text).not.toContain('secret changed')
  })

  // An object-kind rule blanks the Playwright credentials to null on both
  // sides, so no mark can be placed there and the line carries the movement.
  const CREDENTIALS_RULES = [...RULES, { path: '/playwrightConfig/use/httpCredentials', kind: 'object' }]
  const CREDENTIALS_CHANGE = {
    path: '/playwrightConfig/use/httpCredentials', origin: 'code', secret: true, before: CHANGED, after: CHANGED,
  } as const

  it('names a secret change after the block when its mark sits where nothing renders', () => {
    const { local } = scenario()
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [CREDENTIALS_CHANGE],
        before: deployed({ playwrightConfig: { use: { httpCredentials: { username: 'u', password: 'rotated' } } } }),
        redactions: CREDENTIALS_RULES,
      },
      local,
    )
    expect(lines.join('\n')).not.toContain('rotated')
    expect(lines).toEqual(['secret changed: /playwrightConfig/use/httpCredentials'])
  })

  it('names only the secret change whose mark did not reach the reader, when another did', () => {
    const { local } = scenario({
      environmentVariables: [{ key: 'TOKEN', value: 'rotated-plaintext', locked: true }],
    })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [
          {
            path: '/environmentVariables',
            origin: 'code',
            secret: true,
            before: [{ key: 'TOKEN', value: CHANGED, locked: true }],
            after: [{ key: 'TOKEN', value: CHANGED, locked: true }],
          },
          CREDENTIALS_CHANGE,
        ],
        before: deployed({
          environmentVariables: [{ key: 'TOKEN', value: '', locked: true, secret: false }],
          playwrightConfig: { use: { httpCredentials: { username: 'u', password: 'rotated' } } },
        }),
        redactions: CREDENTIALS_RULES,
      },
      local,
    )
    const text = lines.join('\n')
    expect(text).toContain('+      value: \'******** (changed)\',')
    expect(text).not.toContain('#')
    expect(lines.filter(line => line.startsWith('secret changed'))).toEqual(['secret changed: /playwrightConfig/use/httpCredentials'])
  })

  // A basic auth credential with an empty username used to vanish from both
  // sides; it now renders, so a rotated password is marked in place.
  it('marks a rotated basic auth password whose username is empty', () => {
    const { local } = scenario({
      request: { url: 'https://example.com/health', method: 'GET', basicAuth: { username: '', password: 'rotated' } },
    })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{ path: '/request/basicAuth/password', origin: 'code', secret: true, before: CHANGED, after: CHANGED }],
        before: deployed({
          request: {
            url: 'https://example.com/health',
            method: 'GET',
            headers: [],
            queryParameters: [],
            assertions: [],
            basicAuth: { username: '', password: '' },
          },
        }),
        redactions: RULES,
      },
      local,
    )
    const text = lines.join('\n')
    expect(text).not.toContain('rotated')
    expect(text).toContain('+      password: \'******** (changed)\',')
    expect(text).not.toContain('secret changed')
  })

  it('prints a secret: true header or query parameter only as its mask under the preview', () => {
    // Neither is covered by the API's rule table; the codegen itself never
    // prints such a value under the preview's flag.
    const { local } = scenario({
      request: {
        url: 'https://example.com/v2/health',
        method: 'GET',
        headers: [{ key: 'Authorization', value: '********-raw-header-secret', secret: true }],
        queryParameters: [{ key: 'token', value: 'raw-query-secret', secret: true }],
      },
    })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{
          path: '/request/url',
          origin: 'code',
          before: 'https://example.com/health',
          after: 'https://example.com/v2/health',
        }],
        before: deployed(),
        redactions: RULES,
      },
      local,
    )
    const text = lines.join('\n')
    // A plaintext that merely looks masked is not one the preview wrote.
    expect(text).not.toContain('raw-header-secret')
    expect(text).not.toContain('raw-query-secret')
    expect(text).toContain('value: \'********\'')
  })

  it('shows a content change as a text diff of the two texts when the constructs render alike', () => {
    const body = `{"payload":"${'a'.repeat(300)}"}`
    const edited = `{"payload":"${'b'.repeat(300)}"}`
    const { local } = scenario({ request: { url: 'https://example.com/health', method: 'POST', body: edited } })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{ path: '/request/body', origin: 'code', before: { $hash: 'x' }, after: { $hash: 'y' } }],
        before: deployed({ request: { url: 'https://example.com/health', method: 'POST', body, headers: [], queryParameters: [], assertions: [] } }),
        redactions: [],
      },
      local,
    )
    const text = lines.join('\n')
    // The construct itself renders the body, so this is the construct diff.
    expect(text).toContain('a'.repeat(300))
    expect(text).toContain('b'.repeat(300))
  })

  it('falls back to a listing, with the reason, when a side cannot be shaped', () => {
    const { local } = scenario()
    const check = local.find(resource => resource.logicalId === 'api') as ResourceSync
    check.payload = { ...check.payload, groupId: { ref: 'unknown-group' } }
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{ path: '/name', origin: 'remote', before: 'API', after: 'Renamed in the UI' }],
        before: deployed(),
        redactions: [],
      },
      local,
    )
    expect(lines[0]).toMatch(/^\('groupId' refers to check-group 'unknown-group'/)
    expect(lines[1]).toBe('/name: "API" -> "Renamed in the UI" (changed in Checkly, overwritten by this deploy)')
  })

  it('falls back to a listing when the codegen throws, and never throws itself', () => {
    const { local } = scenario()
    const check = local.find(resource => resource.logicalId === 'api') as ResourceSync
    check.payload = { ...check.payload, checkType: 'NOPE' }
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        action: 'UPDATE',
        changes: [{ path: '/name', origin: 'code', before: 'API', after: 'Suite' }],
        before: deployed({ checkType: 'NOPE' }),
        redactions: [],
      },
      local,
    )
    expect(lines[0]).toMatch(/^\(could not render this resource: /)
    expect(lines).toContain('/name: "API" -> "Suite"')
  })

  it('lists the changes when the entry carries no deployed state', () => {
    const { local } = scenario()
    expect(render(
      { type: 'check', logicalId: 'api', action: 'UPDATE', changes: [{ path: '/name', origin: 'code', before: 'API', after: 'New' }] },
      local,
    )).toEqual(['/name: "API" -> "New"'])
  })

  it('keeps an unmanaged private location on both sides, and removes it when the plan prunes it', () => {
    const { local } = scenario()
    const entry: DiffEntry = {
      type: 'check',
      logicalId: 'api',
      physicalId: 'check-uuid',
      action: 'UNCHANGED',
      changes: [{ path: '/privateLocations/x', origin: 'unmanaged', before: { privateLocation: { $id: 'pl-1' } } }],
      before: deployed({
        alertChannelSubscriptions: [{ id: 1, alertChannelId: 7, checkId: 'check-uuid', activated: true }],
        privateLocationAssignments: [{ id: 'pa1', privateLocationId: 'pl-1', checkId: 'check-uuid' }],
      }),
      redactions: [],
    }
    const sides = (lines: string[]) => lines.filter(line => line.startsWith('-') || line.startsWith('+'))
    const kept = render(entry, local)
    expect(sides(kept)).toEqual([])
    expect(kept).toContain('!    PrivateLocation.fromId(\'pl-1\'),')
    const pruned = render(entry, local, [{
      type: 'private-location-check-assignment',
      logicalId: 'unmanaged:pa1',
      physicalId: 'pa1',
      action: 'DELETE',
      origin: 'unmanaged',
      foldedInto: { type: 'check', logicalId: 'api' },
    }])
    expect(sides(pruned)).toEqual(['-  privateLocations: [', '-    PrivateLocation.fromId(\'pl-1\'),', '-  ],'])
  })

  it('spells a private location by the slug the preview names, as pull writes it', () => {
    const { local } = scenario()
    const entry: DiffEntry = {
      type: 'check',
      logicalId: 'api',
      physicalId: 'check-uuid',
      action: 'UNCHANGED',
      changes: [{ path: '/privateLocations/x', origin: 'unmanaged', before: { privateLocation: { $id: 'pl-1' } } }],
      before: deployed({
        alertChannelSubscriptions: [{ id: 1, alertChannelId: 7, checkId: 'check-uuid', activated: true }],
        privateLocationAssignments: [{ id: 'pa1', privateLocationId: 'pl-1', checkId: 'check-uuid' }],
      }),
      redactions: [],
    }
    const auxiliary: AuxiliaryResourceSync[] = [
      { type: 'private-location', physicalId: 'pl-1', payload: { id: 'pl-1', name: 'Basement', slugName: 'basement' } },
    ]
    expect(render(entry, local, [], auxiliary)).toContain('!    \'basement\',')
  })

  it('spells a private location the code holds as a fromId() variable by that variable, before its slug', () => {
    const { local } = scenario()
    const location = PrivateLocation.fromId('pl-1')
    local.push({ type: 'private-location', logicalId: location.logicalId, physicalId: 'pl-1', member: false, payload: null })
    const entry: DiffEntry = {
      type: 'check',
      logicalId: 'api',
      physicalId: 'check-uuid',
      action: 'UNCHANGED',
      changes: [{ path: '/privateLocations/x', origin: 'unmanaged', before: { privateLocation: { $id: 'pl-1' } } }],
      before: deployed({
        alertChannelSubscriptions: [{ id: 1, alertChannelId: 7, checkId: 'check-uuid', activated: true }],
        privateLocationAssignments: [{ id: 'pa1', privateLocationId: 'pl-1', checkId: 'check-uuid' }],
      }),
      redactions: [],
    }
    const diff = plan(entry)
    const lines = plain(renderResourceDiff({
      entry,
      local: local.find(resource => resource.logicalId === 'api'),
      localResources: local,
      diff,
      project,
      ids: physicalIdsFromPlan(diff, local),
      variableNames: new Map([[idKey('private-location', location.logicalId), 'atticLocation']]),
      auxiliary: [
        { type: 'private-location', physicalId: 'pl-1', payload: { id: 'pl-1', name: 'Attic', slugName: 'attic' } },
      ],
    }))
    expect(lines).toContain('!    atticLocation,')
    expect(lines.join('\n')).not.toContain('\'attic\'')
  })

  it('spells an alert channel the code holds as a fromId() variable by that variable', () => {
    const { local } = scenario()
    const channel = AlertChannel.fromId(99)
    local.push({ type: 'alert-channel', logicalId: channel.logicalId, physicalId: 99, member: false, payload: null })
    const entry: DiffEntry = {
      type: 'check',
      logicalId: 'api',
      physicalId: 'check-uuid',
      action: 'UNCHANGED',
      changes: [{ path: '/alertChannels/x', origin: 'unmanaged', before: { alertChannel: { $id: 99 } } }],
      before: deployed({
        alertChannelSubscriptions: [
          { id: 1, alertChannelId: 7, checkId: 'check-uuid', activated: true },
          { id: 2, alertChannelId: 99, checkId: 'check-uuid', activated: true },
        ],
      }),
      redactions: [],
    }
    const diff = plan(entry)
    const lines = plain(renderResourceDiff({
      entry,
      local: local.find(resource => resource.logicalId === 'api'),
      localResources: local,
      diff,
      project,
      ids: physicalIdsFromPlan(diff, local),
      variableNames: new Map([[idKey('alert-channel', channel.logicalId), 'onCall']]),
    }))
    expect(lines).toContain('!    onCall,')
    expect(lines.join('\n')).not.toContain('fromId(99)')
  })

  it('keeps an unmanaged subscription on both sides, and drops it when the plan prunes it', () => {
    const { local } = scenario()
    const entry: DiffEntry = {
      type: 'check',
      logicalId: 'api',
      physicalId: 'check-uuid',
      action: 'UNCHANGED',
      changes: [
        { path: '/name', origin: 'code', before: 'API', after: 'API' },
        { path: '/alertChannels/x', origin: 'unmanaged', before: { alertChannel: { $id: '99' }, activated: true } },
      ],
      before: deployed({
        alertChannelSubscriptions: [
          { id: 1, alertChannelId: 7, checkId: 'check-uuid', activated: true },
          { id: 2, alertChannelId: 99, checkId: 'check-uuid', activated: true },
        ],
      }),
      redactions: [],
    }
    // Kept: both sides carry it, so the renderings agree and nothing about
    // the channel is a changed line. It is pointed out, and the change the
    // renderings cannot show is still named after it.
    const kept = render(entry, local)
    expect(kept.filter(line => line.startsWith('-') || line.startsWith('+'))).toEqual([])
    expect(kept).toContain('!    AlertChannel.fromId(99),')
    expect(kept.at(-1)).toMatch(/^\/name: /)
    expect(kept.join('\n')).not.toContain('alertChannels/x')
    const pruned = render(entry, local, [
      { type: 'alert-channel-subscription', logicalId: 'unmanaged/check/api/2', physicalId: 2, action: 'DELETE', origin: 'unmanaged', foldedInto: { type: 'check', logicalId: 'api' } },
    ]).join('\n')
    expect(pruned).toContain('-    AlertChannel.fromId(99)')
  })

  it('shows a kept subscription after the code\'s own, as pull would write it, whatever its id', () => {
    const { local } = scenario()
    const entry: DiffEntry = {
      type: 'check',
      logicalId: 'api',
      physicalId: 'check-uuid',
      action: 'UNCHANGED',
      changes: [{ path: '/alertChannels/x', origin: 'unmanaged', before: { alertChannel: { $id: '5' }, activated: true } }],
      before: deployed({
        alertChannelSubscriptions: [
          { id: 2, alertChannelId: 5, checkId: 'check-uuid', activated: true },
          { id: 1, alertChannelId: 7, checkId: 'check-uuid', activated: true },
        ],
      }),
      redactions: [],
    }
    const lines = render(entry, local)
    // Channel 5 sorts before the code's channel 7, yet follows it, and
    // neither reads as moved.
    expect(lines.filter(line => line.startsWith('-') || line.startsWith('+'))).toEqual([])
    const list = lines.slice(lines.findIndex(line => line.includes('alertChannels: [')))
    expect(list.slice(0, 4)).toEqual([
      '   alertChannels: [',
      '     emailAlert,',
      '!    AlertChannel.fromId(5),',
      '   ],',
    ])
  })

  describe('the construct\'s first line, as the code declares it', () => {
    const checkEntry: DiffEntry = {
      type: 'check',
      logicalId: 'api',
      physicalId: 'check-uuid',
      action: 'UPDATE',
      changes: [{ path: '/muted', origin: 'code', before: false, after: true }],
      before: deployed({ muted: false }),
      redactions: [],
    }

    /** The check's diff, its construct opened with `declaredAs`. */
    function renderCheck (declaredAs: string | undefined) {
      const { local } = scenario({ muted: true })
      const diff = plan(checkEntry)
      return plain(renderResourceDiff({
        entry: checkEntry,
        local: local.find(resource => resource.type === 'check'),
        localResources: local,
        diff,
        project,
        ids: physicalIdsFromPlan(diff, local),
        declaredAs,
      }))
    }

    it.each([
      ['an exported variable', 'export const homepageApi = ', ' export const homepageApi = new ApiCheck(\'api\', {'],
      ['a variable the file does not export', 'const homepageApi = ', ' const homepageApi = new ApiCheck(\'api\', {'],
      ['a let', 'let homepageApi = ', ' let homepageApi = new ApiCheck(\'api\', {'],
      ['a typed variable', 'export const homepageApi: ApiCheck = ', ' export const homepageApi: ApiCheck = new ApiCheck(\'api\', {'],
      ['the default export', 'export default ', ' export default new ApiCheck(\'api\', {'],
      ['a bare call', '', ' new ApiCheck(\'api\', {'],
      // A declaration that cannot be found keeps the codegen's line.
      ['nothing known', undefined, ' new ApiCheck(\'api\', {'],
    ])('opens a check declared as %s with that declaration, on both sides alike', (_case, declaredAs, first) => {
      const lines = renderCheck(declaredAs)
      expect(lines.slice(0, 2)).toEqual(['@@', first])
      // The opening line is context: only the changed property differs.
      expect(lines.filter(line => line.startsWith('+') || line.startsWith('-'))).toEqual(['+  muted: true,'])
    })

    const channelEntry: DiffEntry = {
      type: 'alert-channel',
      logicalId: 'email',
      physicalId: 7,
      action: 'UPDATE',
      changes: [{ path: '/sendDegraded', origin: 'code', before: false, after: true }],
      before: {
        id: 7,
        type: 'EMAIL',
        config: { address: 'ops@example.com' },
        sendRecovery: true,
        sendFailure: true,
        sendDegraded: false,
        sslExpiry: false,
        sslExpiryThreshold: 30,
      },
      redactions: [],
    }

    function renderChannel (declaredAs: string | undefined, variableNames?: Map<string, string>) {
      const channel = new EmailAlertChannel('email', { address: 'ops@example.com', sendDegraded: true })
      const local: ResourceSync[] = [{ type: 'alert-channel', logicalId: 'email', member: true, payload: channel.synthesize() }]
      return plain(renderResourceDiff({
        entry: channelEntry,
        local: local[0],
        localResources: local,
        diff: [channelEntry],
        project,
        ids: physicalIdsFromPlan([channelEntry], local),
        variableNames,
        declaredAs,
      }))
    }

    it.each([
      ['a bare call', '', new Map([[idKey('alert-channel', 'email'), 'teamEmail']]), ' new EmailAlertChannel(\'email\', {'],
      [
        'an exported variable',
        'export const teamEmail = ',
        new Map([[idKey('alert-channel', 'email'), 'teamEmail']]),
        ' export const teamEmail = new EmailAlertChannel(\'email\', {',
      ],
      [
        'a variable the file exports separately, by another name',
        'const teamEmail = ',
        new Map([[idKey('alert-channel', 'email'), 'onCall']]),
        ' const teamEmail = new EmailAlertChannel(\'email\', {',
      ],
      // Without the declaration, the codegen's own line, exported under the name it derives.
      ['nothing known', undefined, undefined, ' export const emailAlert = new EmailAlertChannel(\'email\', {'],
    ])('opens an alert channel declared as %s with that declaration, on both sides alike', (
      _case, declaredAs, variableNames, first,
    ) => {
      const lines = renderChannel(declaredAs, variableNames)
      expect(lines.slice(0, 2)).toEqual(['@@', first])
      expect(lines.filter(line => line.startsWith('+') || line.startsWith('-'))).toEqual(['+  sendDegraded: true,'])
    })
  })

  describe('a relation changed in Checkly, folded onto its check', () => {
    const subscribed = { alertChannel: { $ref: 'email' }, activated: true }
    /** The check with one folded change of its own and the subscription rows Checkly holds. */
    const folded = (change: DiffChange, rows: unknown[]): DiffEntry => ({
      type: 'check',
      logicalId: 'api',
      physicalId: 'check-uuid',
      action: 'UPDATE',
      changes: [change],
      before: deployed({ alertChannelSubscriptions: rows }),
      redactions: [],
    })
    const changed = (lines: string[]) => lines.filter(line => line.startsWith('+') || line.startsWith('-'))
    const restored = ['+  alertChannels: [', '+    emailAlert,', '+  ],']

    it('shows a subscription removed in Checkly as the code adding it back', () => {
      const { local } = scenario()
      expect(changed(render(folded({ path: '/alertChannels/k1', origin: 'remote', before: subscribed }, []), local)))
        .toEqual(restored)
      expect(changed(render(folded({
        path: '/alertChannels/k1', origin: 'both', after: subscribed, remote: { before: subscribed },
      }, []), local))).toEqual(restored)
    })

    it('shows a subscription switched off in Checkly the same way, not as a listing', () => {
      const { local } = scenario()
      expect(changed(render(folded(
        { path: '/alertChannels/k1', origin: 'remote', before: subscribed, after: { ...subscribed, activated: false } },
        [{ id: 1, alertChannelId: 7, checkId: 'check-uuid', activated: false }],
      ), local))).toEqual(restored)
    })

    it('renders a subscription the code switches off as none', () => {
      const { local } = scenario()
      const switchedOff = local.map(resource => resource.type === 'alert-channel-subscription'
        ? { ...resource, payload: { ...resource.payload as object, activated: false } }
        : resource)
      expect(changed(render(folded({ path: '/activated', origin: 'code' }, [
        { id: 1, alertChannelId: 7, checkId: 'check-uuid', activated: true },
      ]), switchedOff))).toEqual(['-  alertChannels: [', '-    emailAlert,', '-  ],'])
    })

    it('shows the subscriptions --prune-unmanaged-relations deletes removed, named as Checkly names them', () => {
      const { local } = scenario()
      const unmanaged = (key: string, id: number): DiffChange =>
        ({ path: `/alertChannels/${key}`, origin: 'unmanaged', before: { alertChannel: { $id: id }, activated: true } })
      const entry: DiffEntry = {
        type: 'check',
        logicalId: 'api',
        physicalId: 'check-uuid',
        action: 'UNCHANGED',
        changes: [unmanaged('k5', 5), unmanaged('k6', 6)],
        before: deployed({
          alertChannelSubscriptions: [
            { id: 1, alertChannelId: 7, checkId: 'check-uuid', activated: true },
            { id: 50, alertChannelId: 5, checkId: 'check-uuid', activated: true },
            { id: 60, alertChannelId: 6, checkId: 'check-uuid', activated: true },
          ],
        }),
        redactions: [],
      }
      const pruned = (id: number): DiffEntry => ({
        type: 'alert-channel-subscription',
        logicalId: `unmanaged:${id}`,
        physicalId: id,
        action: 'DELETE',
        origin: 'unmanaged',
        foldedInto: { type: 'check', logicalId: 'api' },
      })
      const auxiliary: AuxiliaryResourceSync[] = [
        { type: 'alert-channel', physicalId: 5, payload: { id: 5, name: 'Email to on-call@example.com' } },
      ]
      const lines = render(entry, local, [pruned(50), pruned(60)], auxiliary)
      expect(changed(lines)).toEqual([
        '-    AlertChannel.fromId(5), // Email to on-call@example.com',
        '-    AlertChannel.fromId(6),',
      ])
      // The code's own channel stays, on both sides.
      expect(lines).toContain('     emailAlert,')
    })

    it('points out the subscriptions the deploy keeps that the code does not declare, named as Checkly names them', () => {
      const { local } = scenario()
      const unmanaged = (key: string, id: number): DiffChange =>
        ({ path: `/alertChannels/${key}`, origin: 'unmanaged', before: { alertChannel: { $id: id }, activated: true } })
      const entry: DiffEntry = {
        type: 'check',
        logicalId: 'api',
        physicalId: 'check-uuid',
        action: 'UNCHANGED',
        changes: [unmanaged('k5', 5), unmanaged('k6', 6)],
        before: deployed({
          alertChannelSubscriptions: [
            { id: 1, alertChannelId: 7, checkId: 'check-uuid', activated: true },
            { id: 50, alertChannelId: 5, checkId: 'check-uuid', activated: true },
            { id: 60, alertChannelId: 6, checkId: 'check-uuid', activated: true },
          ],
        }),
        redactions: [],
      }
      const auxiliary: AuxiliaryResourceSync[] = [
        { type: 'alert-channel', physicalId: 5, payload: { id: 5, name: 'Email to on-call@example.com' } },
      ]
      const lines = render(entry, local, [], auxiliary)
      expect(lines.filter(line => line.startsWith('!'))).toEqual([
        '!    AlertChannel.fromId(5), // Email to on-call@example.com',
        '!    AlertChannel.fromId(6),',
      ])
      expect(changed(lines)).toEqual([])
      // The code's own channel stays, on both sides.
      expect(lines).toContain('     emailAlert,')
    })

    it('points out a whole list the code does not have', () => {
      const { local } = scenario({ alertChannels: [] })
      const withoutSubscription = local.filter(resource => resource.type !== 'alert-channel-subscription')
      const entry: DiffEntry = {
        type: 'check',
        logicalId: 'api',
        physicalId: 'check-uuid',
        action: 'UNCHANGED',
        changes: [{ path: '/alertChannels/k7', origin: 'unmanaged', before: { alertChannel: { $id: 7 }, activated: true } }],
        before: deployed(),
        redactions: [],
      }
      const lines = render(entry, withoutSubscription)
      // Opened by the construct's first line, as `checkly pull` shows the code.
      expect(lines.slice(0, 2)).toEqual(['@@', ' new ApiCheck(\'api\', {'])
      expect(lines.filter(line => line.startsWith('!'))).toEqual([
        '!  alertChannels: [',
        '!    emailAlert,',
        '!  ],',
      ])
      expect(changed(lines)).toEqual([])
    })

    it('shows a private location removed in Checkly as the code assigning it again', () => {
      const { local } = scenario()
      const lines = render(folded(
        { path: '/privateLocations/k2', origin: 'remote', before: { privateLocation: { $id: 'pl-1' } } },
        [{ id: 1, alertChannelId: 7, checkId: 'check-uuid', activated: true }],
      ), [
        ...local,
        {
          type: 'private-location-check-assignment',
          logicalId: 'assignment',
          member: true,
          payload: { privateLocationId: 'pl-1', checkId: { ref: 'api' } },
        },
      ])
      expect(changed(lines)).toEqual(['+  privateLocations: [', '+    PrivateLocation.fromId(\'pl-1\'),', '+  ],'])
    })
  })

  // The `alertSettings` column defaults to `{}`, which every check deployed
  // on the global policy carries; the deployed row is rendered through the
  // same codegen as the local one, so the block must render, not fall back.
  it('renders a deployed row whose alert settings are the empty object', () => {
    const { local } = scenario({ request: { url: 'https://example.com/v2/health', method: 'GET' } })
    const lines = render(
      {
        type: 'check',
        logicalId: 'api',
        physicalId: 'check-uuid',
        action: 'UPDATE',
        changes: [{ path: '/request/url', origin: 'code', before: 'https://example.com/health', after: 'https://example.com/v2/health' }],
        before: deployed({ alertSettings: {}, useGlobalAlertSettings: true }),
        redactions: [],
      },
      local,
    )
    const text = lines.join('\n')
    expect(text).not.toContain('could not render')
    expect(text).toContain('+    url: \'https://example.com/v2/health\'')
    expect(text).not.toContain('alertEscalationPolicy')
  })

  // Alert channel codegens derive construct props from stored credentials
  // (an API key inside a header or a URL), which the preview masks on both
  // sides; the mask must land where the prop goes, with its change note.
  describe('alert channels with masked credentials', () => {
    const CHANGED = { $masked: 'changed' }
    const ALERT_RULES = [
      { path: '/config/apiKey', kind: 'value' },
      { path: '/config/webhookSecret', kind: 'value' },
      { path: '/config/url', kind: 'value' },
      { path: '/config/serviceKey', kind: 'value' },
      { path: '/config/headers/*/value', kind: 'value' },
      { path: '/config/queryParameters/*/value', kind: 'value' },
    ] as const
    const common = {
      sendRecovery: true, sendFailure: true, sendDegraded: false, sslExpiry: false, sslExpiryThreshold: 30,
    }
    const channelPlan = (entry: DiffEntry, local: ResourceSync[]) => plain(renderResourceDiff({
      entry,
      local: local[0],
      localResources: local,
      diff: [entry],
      project,
      ids: physicalIdsFromPlan([entry], local),
    }))

    it('renders a rotated incident.io API key as the masked key, marked', () => {
      const channel = new IncidentioAlertChannel('incidents', { name: 'Incidents', apiKey: 'rotated-key' })
      const local: ResourceSync[] = [{ type: 'alert-channel', logicalId: 'incidents', member: true, payload: channel.synthesize() }]
      const lines = channelPlan({
        type: 'alert-channel',
        logicalId: 'incidents',
        physicalId: 9,
        action: 'UPDATE',
        changes: [{
          path: '/config/headers',
          origin: 'code',
          secret: true,
          before: [{ key: 'authorization', value: CHANGED, locked: false }],
          after: [{ key: 'authorization', value: CHANGED, locked: false }],
        }],
        before: {
          id: 9,
          type: 'WEBHOOK',
          config: {
            name: 'Incidents',
            webhookType: 'WEBHOOK_INCIDENTIO',
            url: '',
            template: IncidentioAlertChannel.DEFAULT_PAYLOAD,
            method: 'POST',
            headers: [{ key: 'authorization', value: '', locked: false }],
            queryParameters: [],
            webhookSecret: null,
          },
          ...common,
        },
        redactions: [...ALERT_RULES],
      }, local)
      const text = lines.join('\n')
      expect(text).not.toContain('could not render')
      expect(text).not.toContain('rotated-key')
      expect(text).toContain('-  apiKey: \'********\',')
      expect(text).toContain('+  apiKey: \'******** (changed)\',')
      expect(lines.filter(line => /^[-+](?![-+]{2} )/.test(line))).toHaveLength(2)
    })

    it('renders a rotated Telegram bot token as the masked key, marked', () => {
      const channel = new TelegramAlertChannel('tg', { name: 'Ops', apiKey: 'rotated-token', chatId: '-1' })
      const local: ResourceSync[] = [{ type: 'alert-channel', logicalId: 'tg', member: true, payload: channel.synthesize() }]
      const lines = channelPlan({
        type: 'alert-channel',
        logicalId: 'tg',
        physicalId: 10,
        action: 'UPDATE',
        changes: [{ path: '/config/url', origin: 'code', secret: true, before: CHANGED, after: CHANGED }],
        before: {
          id: 10,
          type: 'WEBHOOK',
          config: {
            name: 'Ops',
            webhookType: 'WEBHOOK_TELEGRAM',
            url: '',
            template: channel.synthesize().config.template,
            method: 'POST',
            headers: [],
            queryParameters: [],
            webhookSecret: null,
          },
          ...common,
        },
        redactions: [...ALERT_RULES],
      }, local)
      const text = lines.join('\n')
      expect(text).not.toContain('could not render')
      expect(text).not.toContain('rotated-token')
      expect(text).toContain('-  apiKey: \'********\',')
      expect(text).toContain('+  apiKey: \'******** (changed)\',')
    })

    it('renders a webhook-derived channel whose stored webhook secret is null', () => {
      const channel = new MSTeamsAlertChannel('teams', { name: 'Teams', url: 'https://example.webhook.office.com/hook' })
      const local: ResourceSync[] = [{ type: 'alert-channel', logicalId: 'teams', member: true, payload: channel.synthesize() }]
      const lines = channelPlan({
        type: 'alert-channel',
        logicalId: 'teams',
        physicalId: 11,
        action: 'UPDATE',
        changes: [{ path: '/sslExpiry', origin: 'code', before: true, after: false }],
        before: {
          id: 11,
          type: 'WEBHOOK',
          config: {
            name: 'Teams',
            webhookType: 'WEBHOOK_MSTEAMS',
            url: '',
            template: MSTeamsAlertChannel.DEFAULT_PAYLOAD,
            method: 'POST',
            headers: [],
            queryParameters: [],
            webhookSecret: null,
          },
          ...common,
          sslExpiry: true,
        },
        redactions: [...ALERT_RULES],
      }, local)
      const text = lines.join('\n')
      expect(text).not.toContain('could not render')
      expect(text).toContain('-  sslExpiry: true,')
    })

    // The construct cannot hold an Errors template, and the codegen would
    // render a channel that stores one as another class.
    it('names an Errors template stored on a channel class without one, and keeps the class', () => {
      const channel = new MSTeamsAlertChannel('teams', { name: 'Teams', url: 'https://example.webhook.office.com/hook' })
      const local: ResourceSync[] = [{ type: 'alert-channel', logicalId: 'teams', member: true, payload: channel.synthesize() }]
      const plan = (sslExpiry: boolean) => channelPlan({
        type: 'alert-channel',
        logicalId: 'teams',
        physicalId: 11,
        action: 'UPDATE',
        changes: [
          { path: '/config/errorTemplate', origin: 'remote', after: '{}' },
          ...sslExpiry ? [{ path: '/sslExpiry', origin: 'code' as const, before: true, after: false }] : [],
        ],
        before: {
          id: 11,
          type: 'WEBHOOK',
          config: {
            name: 'Teams',
            webhookType: 'WEBHOOK_MSTEAMS',
            url: '',
            template: MSTeamsAlertChannel.DEFAULT_PAYLOAD,
            errorTemplate: '{}',
            method: 'POST',
            headers: [],
            queryParameters: [],
            webhookSecret: null,
          },
          ...common,
          sslExpiry,
        },
        redactions: [...ALERT_RULES],
      }, local)
      const named = '/config/errorTemplate: (absent) -> "{}" (changed in Checkly, overwritten by this deploy)'

      const alone = plan(false)
      expect(alone).toHaveLength(1)
      expect(alone[0]).toContain(named)

      const text = plan(true).join('\n')
      expect(text).toContain('new MSTeamsAlertChannel(')
      expect(text).not.toContain('WebhookAlertChannel')
      expect(text).toContain('-  sslExpiry: true,')
      expect(text).toContain(named)
    })
  })
})

describe('renderResourceDiff for a Playwright check suite', () => {
  /** The suite's deploy payload: the construct's props folded into the test command, plus the bundle keys. */
  const localSuite = (name: string): ResourceSync[] => [{
    type: 'check',
    logicalId: 'suite',
    member: true,
    payload: {
      checkType: 'PLAYWRIGHT',
      name,
      activated: true,
      muted: false,
      shouldFail: false,
      locations: ['us-east-1'],
      tags: [],
      frequency: 10,
      groupId: null,
      alertSettings: {},
      useGlobalAlertSettings: true,
      runParallel: false,
      doubleCheck: false,
      testCommand: 'npx playwright test --config playwright.config.ts --project chromium',
      installCommand: null,
      engine: 'node',
      engineVersion: '22',
      codeBundlePath: 'bundles/suite.tar.gz',
      codeBundleSha256: 'c'.repeat(64),
      cacheHash: 'abc123',
      playwrightVersion: '1.59.1',
      browsers: ['chromium'],
      workingDir: '.',
    },
  }]
  /** The suite as Checkly has it: the import format the API projects for a PLAYWRIGHT row. */
  const deployedSuite = (name: string): Record<string, unknown> => ({
    id: 'suite-uuid',
    checkType: 'PLAYWRIGHT',
    name,
    activated: true,
    muted: false,
    locations: ['us-east-1'],
    tags: [],
    frequency: 10,
    testCommand: 'npx playwright test --config playwright.config.ts --project chromium',
    installCommand: null,
    cacheHash: 'abc123',
    playwrightVersion: '1.59.1',
    browsers: ['chromium'],
    workingDir: '.',
    // Strings on both sides, as the API projects a suite's engine.
    engine: 'node',
    engineVersion: '22',
    alertChannelSubscriptions: [],
    privateLocationAssignments: [],
  })
  const renderSuite = (changes: DiffEntry['changes'], name = 'Suite') => {
    const local = localSuite(name)
    const entry: DiffEntry = {
      type: 'check',
      logicalId: 'suite',
      physicalId: 'suite-uuid',
      action: 'UPDATE',
      changes,
      before: deployedSuite('Suite'),
      redactions: [],
    }
    return plain(renderResourceDiff({
      entry,
      local: local[0],
      localResources: local,
      diff: [entry],
      project,
      ids: physicalIdsFromPlan([entry], local),
    }))
  }

  it('renders a renamed suite as a PlaywrightCheck construct diff', () => {
    const lines = renderSuite([{ path: '/name', origin: 'code', before: 'Suite', after: 'Renamed' }], 'Renamed')
    const text = lines.join('\n')
    expect(text).toContain('-  name: \'Suite\'')
    expect(text).toContain('+  name: \'Renamed\'')
    expect(text).toContain('   playwrightConfigPath: \'playwright.config.ts\'')
    expect(text).toContain('     \'chromium\'')
    // The engine is a string pair on both sides and never a changed line.
    expect(text).not.toMatch(/^[-+] +engine/m)
    expect(text).not.toContain('retryStrategy')
    expect(text).not.toContain('could not render')
    expect(lines.filter(line => /^[-+](?![-+]{2} )/.test(line))).toHaveLength(2)
  })

  it('prints a new code bundle as a line when nothing else changed', () => {
    expect(renderSuite([{ path: '/codeBundle', origin: 'code', cause: 'code bundle' }])).toEqual(['changed: code bundle'])
  })

  it('prints a new code bundle as a note beside the construct diff', () => {
    const lines = renderSuite([
      { path: '/name', origin: 'code', before: 'Suite', after: 'Renamed' },
      { path: '/codeBundle', origin: 'code', cause: 'code bundle' },
      { path: '/playwrightVersion', origin: 'code', cause: 'playwright version', before: '1.59.1', after: '1.60.0' },
    ], 'Renamed')
    expect(lines.join('\n')).toContain('+  name: \'Renamed\'')
    expect(lines.slice(-2)).toEqual(['/codeBundle: changed (code bundle)', '/playwrightVersion: changed (playwright version)'])
  })
})

// Keys a construct used to leave out of the payload when unset and now sends
// with a default or cleared value: the first plan after the upgrade reports
// each as a code-origin change from an absent leaf, and both renderings elide
// the value, so the resource prints the upgrade note rather than raw notes.
describe('properties the upgraded CLI started sending', () => {
  const UPGRADE = ['payload format changed (CLI upgrade)']

  it('names the CLI upgrade for an alert channel whose flags the code never set', () => {
    const channel = new EmailAlertChannel('email', { address: 'ops@example.com' })
    const local: ResourceSync[] = [{ type: 'alert-channel', logicalId: 'email', member: true, payload: channel.synthesize() }]
    expect(render(
      {
        type: 'alert-channel',
        logicalId: 'email',
        physicalId: 7,
        action: 'UPDATE',
        changes: [
          { path: '/sendRecovery', origin: 'code', after: true },
          { path: '/sendFailure', origin: 'code', after: true },
          { path: '/sendDegraded', origin: 'code', after: false },
          { path: '/sslExpiry', origin: 'code', after: false },
          { path: '/sslExpiryThreshold', origin: 'code', after: 30 },
        ],
        before: {
          id: 7,
          type: 'EMAIL',
          config: { address: 'ops@example.com' },
          sendRecovery: true,
          sendFailure: true,
          sendDegraded: false,
          sslExpiry: false,
          sslExpiryThreshold: 30,
        },
        redactions: [],
      },
      local,
    )).toEqual(UPGRADE)
  })

  it('still shows a flag the web app set differently from the default the code now sends', () => {
    const channel = new EmailAlertChannel('email', { address: 'ops@example.com' })
    const local: ResourceSync[] = [{ type: 'alert-channel', logicalId: 'email', member: true, payload: channel.synthesize() }]
    const lines = render(
      {
        type: 'alert-channel',
        logicalId: 'email',
        physicalId: 7,
        action: 'UPDATE',
        changes: [{ path: '/sendDegraded', origin: 'code', after: false }],
        before: {
          id: 7,
          type: 'EMAIL',
          config: { address: 'ops@example.com' },
          sendRecovery: true,
          sendFailure: true,
          sendDegraded: true,
          sslExpiry: false,
          sslExpiryThreshold: 30,
        },
        redactions: [],
      },
      local,
    )
    expect(lines).not.toEqual(UPGRADE)
    expect(lines.join('\n')).toContain('-  sendDegraded: true,')
  })

  describe('a private location whose proxy URL the code never set', () => {
    const location = () => {
      const construct = new PrivateLocation('loc', { name: 'Office', slugName: 'office' })
      const local: ResourceSync[] = [{ type: 'private-location', logicalId: 'loc', member: true, payload: construct.synthesize() }]
      return local
    }
    const before = { id: 'pl-uuid', name: 'Office', slugName: 'office', icon: 'location', proxyUrl: '' }
    const redactions = [{ path: '/proxyUrl', kind: 'value' as const }]

    it('names the CLI upgrade when the API reports the first null plainly, as it does for a row without a proxy', () => {
      expect(render(
        {
          type: 'private-location',
          logicalId: 'loc',
          physicalId: 'pl-uuid',
          action: 'UPDATE',
          changes: [{ path: '/proxyUrl', origin: 'code', after: null }],
          before,
          redactions,
        },
        location(),
      )).toEqual(UPGRADE)
    })

    it('shows the masked change the API reports for a proxy the deploy clears', () => {
      const lines = render(
        {
          type: 'private-location',
          logicalId: 'loc',
          physicalId: 'pl-uuid',
          action: 'UPDATE',
          changes: [{ path: '/proxyUrl', origin: 'code', after: { $masked: 'changed' }, secret: true }],
          before,
          redactions,
        },
        location(),
      )
      expect(lines).not.toEqual(UPGRADE)
      expect(lines.join('\n')).toContain('+  proxyUrl: \'******** (changed)\',')
    })
  })

  it('names the CLI upgrade for a dashboard whose empty text properties the code now clears', () => {
    const dashboard = new Dashboard('board', { customUrl: 'my-status' })
    const local: ResourceSync[] = [{ type: 'dashboard', logicalId: 'board', member: true, payload: dashboard.synthesize() }]
    expect(render(
      {
        type: 'dashboard',
        logicalId: 'board',
        physicalId: 'db-uuid',
        action: 'UPDATE',
        // The key was absent from the snapshot's code side, so no `before`.
        changes: [
          { path: '/favicon', origin: 'code', after: null },
          { path: '/link', origin: 'code', after: null },
          { path: '/description', origin: 'code', after: null },
        ],
        before: {
          id: 'db-uuid',
          dashboardId: 'abc',
          tags: [],
          customUrl: 'my-status',
          customDomain: null,
          logo: '',
          favicon: '',
          link: '',
          header: '',
          description: '',
        },
        redactions: [],
      },
      local,
    )).toEqual(UPGRADE)
  })

  it('treats a path as a shape change only for the resource type that started sending it', () => {
    expect(isShapeChangePath('/description', 'dashboard')).toBe(true)
    expect(isShapeChangePath('/description', 'check')).toBe(false)
    expect(isShapeChangePath('/retryStrategy/type', 'check')).toBe(true)
    expect(isShapeChangePath('/retryStrategy/type', 'dashboard')).toBe(true)
  })
})

describe('renderResourceDiff for a v2 status page', () => {
  // A v2 page exports a variable for a maintenance window to refer to. It
  // is registered under its logical id on both sides, as a v3 page is, so
  // renaming it changes the name line only, not the variable's name too.
  it('renders the construct diff of an updated v2 status page', () => {
    const page = new StatusPage('page', { name: 'Renamed', url: 'acme-status', cards: [{ name: 'Card', services: [] }] })
    const local: ResourceSync[] = [{ type: 'status-page', logicalId: 'page', member: true, payload: page.synthesize() }]
    expect(render(
      {
        type: 'status-page',
        logicalId: 'page',
        physicalId: 'page-uuid',
        action: 'UPDATE',
        changes: [{ path: '/name', origin: 'code', before: 'ACME', after: 'Renamed' }],
        before: {
          id: 'page-uuid',
          name: 'ACME',
          url: 'acme-status',
          cards: [{ id: 'card-uuid', name: 'Card', services: [] }],
        },
        redactions: [],
      },
      local,
    ).filter(line => /^[-+]/.test(line))).toEqual([
      '-  name: \'ACME\',',
      '+  name: \'Renamed\',',
    ])
  })
})

describe('renderResourceDiff for a maintenance window linked to a v2 status page', () => {
  const V2_PAGE_ID = '55555555-5555-4555-8555-555555555555'
  const SERVICE_ID = '44444444-4444-4444-8444-444444444444'
  const dates = { startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z') }
  const visibility = {
    enabled: true,
    severity: null,
    affectAllServices: false,
    notifyOnStart: false,
    notifyOnEnd: false,
    suppressAutoIncidents: false,
    reminderMinutesBefore: [],
    autoStart: true,
    autoEnd: true,
    showAffectedServices: true,
    statusPageIds: [V2_PAGE_ID],
    serviceIds: [SERVICE_ID],
    componentConfigs: [],
  }
  const deployedWindow = (overrides: Record<string, unknown> = {}) => ({
    id: 'mw-uuid',
    name: 'MW',
    tags: ['prod'],
    startsAt: '2026-01-01T00:00:00.000Z',
    endsAt: '2026-01-02T00:00:00.000Z',
    statusPageVisibility: visibility,
    ...overrides,
  })
  /** The window's payload and the references it makes, as the deploy sends them. */
  const sent = (window: MaintenanceWindow, references: Array<{ logicalId: string, physicalId: string | number }>) => [
    { type: 'maintenance-window', logicalId: 'mw', member: true, payload: window.synthesize() },
    ...references.map(({ logicalId, physicalId }) => ({
      type: logicalId.startsWith('status-page-service') ? 'status-page-service' : 'status-page',
      logicalId,
      physicalId,
      member: false,
      payload: null,
    })),
  ] as ResourceSync[]

  it('renders a page the code references by StatusPage.fromId() as that, on both sides', () => {
    const page = StatusPage.fromId(V2_PAGE_ID)
    const service = StatusPageService.fromId(SERVICE_ID)
    const window = new MaintenanceWindow('mw', {
      name: 'MW',
      tags: ['prod'],
      ...dates,
      statusPageVisibility: { enabled: true, severity: 'MAJOR', statusPages: [page], services: [service] },
    })
    const lines = render(
      {
        type: 'maintenance-window',
        logicalId: 'mw',
        physicalId: 'mw-uuid',
        action: 'UPDATE',
        changes: [{ path: '/statusPageVisibility/severity', origin: 'code', before: 'MINOR', after: 'MAJOR' }],
        before: deployedWindow({ statusPageVisibility: { ...visibility, severity: 'MINOR' } }),
        redactions: [],
      },
      sent(window, [page, service]),
    )
    const text = lines.join('\n')
    expect(text).not.toContain('could not render')
    expect(text).not.toContain('StatusPageV3')
    expect(lines.filter(line => /^[-+]/.test(line))).toEqual([
      '-    severity: \'MINOR\',',
      '+    severity: \'MAJOR\',',
    ])
    expect(lines).toContain(`       StatusPage.fromId('${V2_PAGE_ID}'),`)
  })

  // A page linked in Checkly only, which the code does not reference: the
  // preview's auxiliary entry for it gives its class and name. Known by its
  // ID alone it renders as a v3 page, whatever it is.
  const auxiliaryPage = (version: number): AuxiliaryResourceSync =>
    ({ type: 'status-page', physicalId: V2_PAGE_ID, payload: { id: V2_PAGE_ID, name: 'Legacy', version } })
  it.each<[string, AuxiliaryResourceSync[] | undefined, string]>([
    ['by the preview\'s auxiliary v2 page', [auxiliaryPage(2)], 'StatusPage.fromId(\'%s\'), // Legacy'],
    ['by the preview\'s auxiliary v3 page', [auxiliaryPage(3)], 'StatusPageV3.fromId(\'%s\'), // Legacy'],
    ['skipping an auxiliary page of an unknown version', [auxiliaryPage(4)], 'StatusPageV3.fromId(\'%s\'),'],
    ['as a v3 page when known by its ID alone', undefined, 'StatusPageV3.fromId(\'%s\'),'],
  ])('renders a page linked only in Checkly %s', (_, auxiliary, reference) => {
    const service = StatusPageService.fromId(SERVICE_ID)
    const window = new MaintenanceWindow('mw', {
      name: 'MW',
      tags: ['prod'],
      ...dates,
      statusPageVisibility: { enabled: true, services: [service] },
    })
    const lines = render(
      {
        type: 'maintenance-window',
        logicalId: 'mw',
        physicalId: 'mw-uuid',
        action: 'UPDATE',
        changes: [{ path: '/statusPageVisibility/statusPageIds/k1', origin: 'remote', after: { $id: V2_PAGE_ID } }],
        before: deployedWindow(),
        redactions: [],
      },
      sent(window, [service]),
      [],
      auxiliary,
    )
    expect(lines.join('\n')).not.toContain('could not render')
    expect(lines).toContain(`-      ${reference.replace('%s', V2_PAGE_ID)}`)
  })

  it('keeps the class of a page the code declares over a preview\'s auxiliary entry', () => {
    const page = StatusPage.fromId(V2_PAGE_ID)
    const service = StatusPageService.fromId(SERVICE_ID)
    const window = new MaintenanceWindow('mw', {
      name: 'MW',
      tags: ['prod'],
      ...dates,
      statusPageVisibility: { enabled: true, severity: 'MAJOR', statusPages: [page], services: [service] },
    })
    const lines = render(
      {
        type: 'maintenance-window',
        logicalId: 'mw',
        physicalId: 'mw-uuid',
        action: 'UPDATE',
        changes: [{ path: '/statusPageVisibility/severity', origin: 'code', before: 'MINOR', after: 'MAJOR' }],
        before: deployedWindow({ statusPageVisibility: { ...visibility, severity: 'MINOR' } }),
        redactions: [],
      },
      sent(window, [page, service]),
      [],
      [auxiliaryPage(3)],
    )
    expect(lines).toContain(`       StatusPage.fromId('${V2_PAGE_ID}'), // Legacy`)
  })
})

describe('renderResourceDiff for a v3 status page', () => {
  // A v3 page is a construct other code refers to: it is registered under
  // its logical id on both sides, so renaming it changes the name line only.
  it('renders a v3 status page\'s name change with the same variable on both sides', () => {
    const page = new StatusPageV3('acme-page', { name: 'Renamed', url: 'acme-status' })
    const local: ResourceSync[] = [{ type: 'status-page', logicalId: 'acme-page', member: true, payload: page.synthesize() }]
    const lines = render(
      {
        type: 'status-page',
        logicalId: 'acme-page',
        physicalId: 'page-uuid',
        action: 'UPDATE',
        changes: [{ path: '/name', origin: 'code', before: 'ACME', after: 'Renamed' }],
        before: { ...page.synthesize(), id: 'page-uuid', name: 'ACME' },
        redactions: [],
      },
      local,
    )
    expect(lines).toEqual([
      '@@',
      ' export const acmePage = new StatusPageV3(\'acme-page\', {',
      '-  name: \'ACME\',',
      '+  name: \'Renamed\',',
      '   url: \'acme-status\',',
      ' })',
    ])
  })
})
