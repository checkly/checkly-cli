import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiCheck } from '../../../constructs/api-check.js'
import { BrowserCheck } from '../../../constructs/browser-check.js'
import { MultiStepCheck } from '../../../constructs/multi-step-check.js'
import { DnsMonitor } from '../../../constructs/dns-monitor.js'
import { IcmpMonitor } from '../../../constructs/icmp-monitor.js'
import { SslMonitor } from '../../../constructs/ssl-monitor.js'
import { TracerouteMonitor } from '../../../constructs/traceroute-monitor.js'
import { CheckGroup, CheckGroupRef } from '../../../constructs/check-group.js'
import { EmailAlertChannel } from '../../../constructs/email-alert-channel.js'
import { HeartbeatMonitor } from '../../../constructs/heartbeat-monitor.js'
import { Project } from '../../../constructs/project.js'
import { Session } from '../../../constructs/session.js'
import { TcpMonitor } from '../../../constructs/tcp-monitor.js'
import { UrlMonitor } from '../../../constructs/url-monitor.js'
import type { AuxiliaryResourceSync, DiffChange, DiffEntry, DiffRedaction } from '../../../rest/projects.js'
import * as constructs from '../../../constructs/index.js'
import { Check, RuntimeCheck, RepairableRuntimeCheck } from '../../../constructs/check.js'
import { CheckGroupV1 } from '../../../constructs/check-group-v1.js'
import { GrpcMonitor } from '../../../constructs/grpc-monitor.js'
import { Monitor } from '../../../constructs/monitor.js'
import * as literalEdit from '../literal-edit.js'
import {
  applyWriteBack, type ConstructClass, hasWritableChanges, planWriteBack, RELATION_PROPERTIES, type Rule,
  RULES_BY_CLASS, setIdentityDigest, type WriteBackSkip, WRITTEN_BY_CLASS,
} from '../plan.js'

/** A skip as one line: the resource, the property if any, and the reason. */
const describeSkip = ({ type, logicalId, property, reason }: WriteBackSkip): string =>
  `${type} ${logicalId}${property === undefined ? '' : ` ${property}`}: ${reason}`
import { PLAYWRIGHT_CHECK_OMITTED_PROPS } from '../../../constructs/playwright-check-codegen.js'
import { CheckGroupV2 } from '../../../constructs/check-group-v2.js'
import { PlaywrightCheck } from '../../../constructs/playwright-check.js'
import { AlertChannel, AlertChannelRef } from '../../../constructs/alert-channel.js'
import { AlertChannelSubscription } from '../../../constructs/alert-channel-subscription.js'
import { Construct } from '../../../constructs/construct.js'
import { Dashboard } from '../../../constructs/dashboard.js'
import { IncidentioAlertChannel } from '../../../constructs/incidentio-alert-channel.js'
import { MaintenanceWindow } from '../../../constructs/maintenance-window.js'
import { MSTeamsAlertChannel } from '../../../constructs/msteams-alert-channel.js'
import { OpsgenieAlertChannel } from '../../../constructs/opsgenie-alert-channel.js'
import { PagerdutyAlertChannel } from '../../../constructs/pagerduty-alert-channel.js'
import { PhoneCallAlertChannel } from '../../../constructs/phone-call-alert-channel.js'
import { PrivateLocation, PrivateLocationRef } from '../../../constructs/private-location.js'
import { PrivateLocationCheckAssignment } from '../../../constructs/private-location-check-assignment.js'
import { PrivateLocationGroupAssignment } from '../../../constructs/private-location-group-assignment.js'
import { RootlyAlertChannel } from '../../../constructs/rootly-alert-channel.js'
import { SlackAlertChannel } from '../../../constructs/slack-alert-channel.js'
import { SlackAppAlertChannel } from '../../../constructs/slack-app-alert-channel.js'
import { SmsAlertChannel } from '../../../constructs/sms-alert-channel.js'
import { StatusPage, StatusPageRef } from '../../../constructs/status-page.js'
import { StatusPageService, StatusPageServiceRef } from '../../../constructs/status-page-service.js'
import { StatusPageV3, StatusPageV3Ref } from '../../../constructs/status-page-v3.js'
import { StatusPageV3AutomationRule } from '../../../constructs/status-page-v3-automation-rule.js'
import { StatusPageV3Component, StatusPageV3ComponentRef } from '../../../constructs/status-page-v3-component.js'
import { TelegramAlertChannel } from '../../../constructs/telegram-alert-channel.js'
import { WebhookAlertChannel } from '../../../constructs/webhook-alert-channel.js'

vi.mock('../literal-edit.js', async importOriginal => {
  const original = await importOriginal<typeof import('../literal-edit.js')>()
  return { ...original, evaluateLiteral: vi.fn(original.evaluateLiteral) }
})

/**
 * The planner (`plan.ts`): which remote changes of a plan become edits of
 * which file, what is refused and why, and that the files are written as
 * planned.
 */

let dir: string
let project: Project

/** Writes a source file into the temp project and declares the constructs it holds while `Session` points at it. */
async function declare<T> (name: string, source: string, build: () => T): Promise<T> {
  const file = path.join(dir, name)
  await fs.writeFile(file, source, 'utf8')
  Session.checkFileAbsolutePath = file
  try {
    return build()
  } finally {
    Session.checkFileAbsolutePath = undefined
  }
}

const read = (name: string) => fs.readFile(path.join(dir, name), 'utf8')

/** The rule table the API reports for an alert channel: every credential blanked, whatever the flags. */
const ALERT_CHANNEL_REDACTIONS: DiffRedaction[] = [
  '/config/apiKey', '/config/webhookSecret', '/config/url', '/config/serviceKey',
  '/config/headers/*/value', '/config/queryParameters/*/value',
].map(path => ({ path, kind: 'value' }))

/** The rule table the API reports for a check: env var values and header values blanked when locked. */
const CHECK_REDACTIONS: DiffRedaction[] = [
  { path: '/environmentVariables/*/value', kind: 'value', when: 'lockedOrSecret' },
  { path: '/request/headers/*/value', kind: 'value', when: 'locked' },
  { path: '/request/basicAuth/password', kind: 'value' },
]

const API_SOURCE = `import { ApiCheck, Frequency } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  activated: true,
  tags: ['a'],
  frequency: 10,
  request: {
    url: 'https://example.com',
    method: 'GET',
  },
})

new ApiCheck('other', {
  name: 'Other',
  frequency: Frequency.EVERY_5M,
  request: { url: 'https://example.com/other', method: 'GET' },
})
`

function apiEntry (overrides: Partial<DiffEntry> = {}): DiffEntry {
  return {
    type: 'check',
    logicalId: 'api',
    physicalId: 'a1',
    action: 'UPDATE',
    changes: [{ path: '/name', origin: 'remote', before: 'API', after: 'API renamed' }],
    before: {
      id: 'a1',
      checkType: 'API',
      name: 'API renamed',
      activated: true,
      tags: ['a', 'b'],
      frequency: 10,
      request: { url: 'https://example.com', method: 'GET', headers: [], basicAuth: { username: '', password: '' } },
      environmentVariables: [],
    },
    redactions: CHECK_REDACTIONS,
    ...overrides,
  }
}

/** A change the account made, with `secret` set the way the API sets it on a credential leaf. */
const remote = (path: string, before: unknown, after: unknown, secret?: true): DiffChange =>
  ({ path, origin: 'remote', before, after, ...(secret === undefined ? {} : { secret }) })

/** An updated resource of any type, as a full-detail preview reports it. */
const entry = (
  type: string, logicalId: string, before: Record<string, unknown>, changes: DiffChange[],
  redactions: DiffRedaction[] = [],
): DiffEntry => ({ type, logicalId, action: 'UPDATE', changes, before, redactions })

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'write-back-')))
  Session.reset()
  Session.project = new Project('proj', { name: 'Project' })
  project = Session.project
})

afterEach(async () => {
  Session.reset()
  await fs.rm(dir, { recursive: true, force: true })
})

describe('planWriteBack', () => {
  it('writes a remote change into the construct and reports it', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
      new ApiCheck('other', { name: 'Other', request: { url: 'https://example.com/other', method: 'GET' } })
    })
    const plan = await planWriteBack({ diff: [apiEntry()], project, cwd: dir })
    expect(plan.skipped.map(describeSkip)).toEqual([])
    expect(plan.applied).toEqual([{
      file: 'api.check.ts',
      type: 'check',
      logicalId: 'api',
      property: 'name',
      previous: '\'API\'',
      rendered: '\'API renamed\'',
      replacesLocalEdit: false,
    }])
    expect(plan.files).toEqual([{
      path: path.join(dir, 'api.check.ts'),
      text: API_SOURCE.replace('\'API\'', '\'API renamed\''),
      original: API_SOURCE,
    }])
    // Planning touches nothing.
    expect(await read('api.check.ts')).toBe(API_SOURCE)
    await applyWriteBack(plan)
    expect(await read('api.check.ts')).toBe(API_SOURCE.replace('\'API\'', '\'API renamed\''))
  })

  it('says nothing about a resource the deploy removes', async () => {
    const plan = await planWriteBack({
      diff: [{
        type: 'check',
        logicalId: 'gone',
        action: 'DELETE',
        changes: [{ path: '/name', origin: 'remote', before: 'a', after: 'b' }],
      }],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([])
  })

  it('ignores entries with no remote change and folded relations', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    const plan = await planWriteBack({
      diff: [
        apiEntry({ changes: [{ path: '/name', origin: 'code', before: 'API', after: 'API v2' }] }),
        apiEntry({ foldedInto: { type: 'check', logicalId: 'api' } }),
        { type: 'check', logicalId: 'api', action: 'UNCHANGED' },
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([])
    expect(plan.files).toEqual([])
  })

  it('marks a change the code made too, and writes the account value', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    const plan = await planWriteBack({
      diff: [apiEntry({
        changes: [{
          path: '/name', origin: 'both', before: 'API', after: 'API local', remote: { before: 'API', after: 'API renamed' },
        }],
      })],
      project,
      cwd: dir,
    })
    expect(plan.applied).toMatchObject([{ property: 'name', rendered: '\'API renamed\'', replacesLocalEdit: true }])
  })

  it('rewrites a whole set when elements were added and removed, and a plain list at its path', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    const plan = await planWriteBack({
      diff: [apiEntry({
        changes: [
          { path: '/tags/k1', origin: 'remote', after: 'b' },
          { path: '/tags/k2', origin: 'remote', before: 'c' },
          { path: '/request/headers', origin: 'remote', before: [], after: [{ key: 'x', value: '1', locked: false }] },
        ],
        before: { ...apiEntry().before, request: { url: 'https://example.com', method: 'GET', headers: [{ key: 'x', value: '1', locked: false }] } },
      })],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([])
    expect(plan.applied.map(line => [line.property, line.rendered])).toEqual([
      ['tags', '[\'a\', \'b\']'],
      ['request.headers', `[
      { key: 'x', value: '1', locked: false },
    ]`],
    ])
  })

  it('refuses a list the code also changed, and one whose changes disagree with the account', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    const local = await planWriteBack({
      diff: [apiEntry({
        changes: [
          { path: '/tags/k1', origin: 'remote', after: 'b' },
          { path: '/tags/k2', origin: 'code', after: 'z' },
        ],
      })],
      project,
      cwd: dir,
    })
    expect(local.applied).toEqual([])
    expect(local.skipped.map(describeSkip)).toEqual(['check api tags: your code also changed it since the last deploy; merge by hand'])

    const stale = await planWriteBack({
      diff: [
        apiEntry({ changes: [{ path: '/tags/k1', origin: 'remote', after: 'z' }] }),
        apiEntry({ logicalId: 'api', changes: [{ path: '/tags/k2', origin: 'remote', before: 'a' }] }),
      ],
      project,
      cwd: dir,
    })
    expect(stale.applied).toEqual([])
    expect(stale.skipped.map(describeSkip)).toEqual([
      'check api tags: Checkly reported two different current values',
      'check api tags: Checkly reported two different current values',
    ])

    // One change carrying both sides is checked both ways.
    const swapped = await planWriteBack({
      diff: [apiEntry({ changes: [{ path: '/tags/k1', origin: 'remote', before: 'a', after: 'b' }] })],
      project,
      cwd: dir,
    })
    expect(swapped.skipped.map(describeSkip)).toEqual(['check api tags: Checkly reported two different current values'])

    const noRemote = await planWriteBack({
      diff: [apiEntry({ changes: [{ path: '/name', origin: 'both', before: 'API', after: 'API local' }] })],
      project,
      cwd: dir,
    })
    expect(noRemote.skipped.map(describeSkip)).toEqual(['check api name: Checkly did not report the value it holds'])
  })

  it('writes the single retry a cleared strategy leaves to doubleCheck', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    // The stored row went from a strategy to null with the flag set; the
    // import format spells that as the flag's equivalent strategy.
    const plan = await planWriteBack({
      diff: [apiEntry({
        before: {
          ...apiEntry().before,
          doubleCheck: true,
          retryStrategy: { type: 'SINGLE_RETRY', baseBackoffSeconds: 0, sameRegion: false },
        },
        changes: [
          { path: '/retryStrategy', origin: 'remote', after: null },
          { path: '/retryStrategy/type', origin: 'remote', before: 'FIXED' },
          { path: '/retryStrategy/maxRetries', origin: 'remote', before: 2 },
        ],
      })],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([])
    expect(plan.applied.map(line => [line.property, line.rendered])).toEqual([
      ['retryStrategy', `RetryStrategyBuilder.singleRetry({
    baseBackoffSeconds: 0,
    sameRegion: false,
  })`],
    ])
  })

  it('refuses what the table, the redactions and the change reports rule out', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    const before = {
      ...apiEntry().before,
      description: 'x'.repeat(300),
      frequency: 0,
      frequencyOffset: 30,
      groupId: 7,
      retryStrategy: { type: 'FIXED' },
      script: 'console.log(1)',
      environmentVariables: [{ key: 'TOKEN', value: 'shh', locked: true }],
      request: {
        url: 'https://example.com',
        method: 'GET',
        headers: [{ key: 'auth', value: 'shh', locked: true }],
        basicAuth: { username: 'u', password: 'p' },
      },
    }
    const plan = await planWriteBack({
      diff: [apiEntry({
        before,
        changes: [
          { path: '/description', origin: 'remote', before: 'd', after: { $hash: 'abc' } },
          { path: '/frequency', origin: 'remote', before: 10, after: 0 },
          { path: '/frequencyOffset', origin: 'remote', after: 30 },
          // A group other than the one `before` holds.
          { path: '/groupId', origin: 'remote', after: { $id: '8' } },
          // A strategy where there was none: the leaf became a subtree.
          { path: '/retryStrategy', origin: 'remote', before: null },
          { path: '/retryStrategy/type', origin: 'remote', after: 'FIXED' },
          { path: '/script', origin: 'remote', before: 'a', after: 'console.log(1)' },
          { path: '/environmentVariables', origin: 'remote', before: [], after: [{ key: 'TOKEN', value: { $masked: 'changed' }, locked: true }], secret: true },
          { path: '/request/headers', origin: 'remote', before: [], after: [{ key: 'auth', value: '', locked: true }] },
          { path: '/request/basicAuth/password', origin: 'remote', before: '', after: 'p' },
          { path: '/codeBundle', origin: 'remote', cause: 'a new code bundle' },
          { path: '/alertChannels/k', origin: 'unmanaged', before: { alertChannelId: 1 } },
          { path: '/request/url', origin: 'remote', before: 'https://example.com', after: 'https://elsewhere.example.com' },
          { path: '/activated', origin: 'remote', before: true },
        ],
      })],
      project,
      cwd: dir,
    })
    // The long description came back in full in `before`; the sub-minute
    // schedule and the strategy are spelled with their helpers.
    expect(plan.applied.map(line => [line.property, line.rendered])).toEqual([
      ['frequency', 'Frequency.EVERY_30S'],
      ['description', `'${'x'.repeat(300)}'`],
      ['retryStrategy', 'RetryStrategyBuilder.fixedStrategy({})'],
    ])
    expect(plan.imports).toEqual([{
      file: 'api.check.ts',
      before: 'import { ApiCheck, Frequency } from \'checkly/constructs\'',
      after: 'import { ApiCheck, Frequency, RetryStrategyBuilder } from \'checkly/constructs\'',
    }])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check api /script: not a property this tool can update',
      'check api /environmentVariables: a secret changed; Checkly does not return its value',
      'check api /codeBundle: a new code bundle: content, not a property',
      'check api group: Checkly reported two different current values',
      'check api request.headers: contains a locked or secret value that Checkly does not return',
      'check api request.basicAuth: contains a locked or secret value that Checkly does not return',
      'check api request.url: Checkly reported two different current values',
      'check api activated: Checkly reported two different current values',
      'check api alertChannels: Checkly did not report which alert channel it is; edit alertChannels by hand',
    ])
  })

  it('writes a long value from `before` when the change only carries its hash', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    const long = 'x'.repeat(300)
    const plan = await planWriteBack({
      diff: [apiEntry({
        before: { ...apiEntry().before, description: long },
        changes: [{ path: '/description', origin: 'remote', before: 'd', after: { $hash: 'abc' } }],
      })],
      project,
      cwd: dir,
    })
    expect(plan.applied).toMatchObject([{ property: 'description', previous: undefined, rendered: `'${long}'` }])
  })

  it('refuses a resource with no state, no redaction table, or a class this module does not know', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    class Wrapped extends ApiCheck {}
    await declare('wrapped.check.ts', `import { ApiCheck } from 'checkly'\nnew Wrapped('wrapped', { name: 'w' })\n`, () => {
      new Wrapped('wrapped', { name: 'w', request: { url: 'https://example.com', method: 'GET' } })
    })
    // A reference to another project's channel is a class of checkly's with nothing to write.
    await declare('ref.ts', `import { AlertChannel } from 'checkly'\nAlertChannel.fromId(7)\n`, () => AlertChannel.fromId(7))
    const plan = await planWriteBack({
      diff: [
        apiEntry({ before: undefined, redactions: undefined }),
        apiEntry({ redactions: undefined }),
        apiEntry({ logicalId: 'wrapped' }),
        apiEntry({ logicalId: 'gone' }),
        apiEntry({
          type: 'alert-channel',
          logicalId: 'alert-channel-7',
          changes: [{ path: '/config/address', origin: 'remote', before: 'a@b.c', after: 'x@b.c' }],
        }),
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check api: Checkly did not report its current state',
      'check api: Checkly did not report which of its values are secret',
      'check wrapped: Wrapped is not a class from checkly/constructs',
      'check gone: not found in the project',
      'alert-channel alert-channel-7: AlertChannelRef has no properties this tool can update',
    ])
  })

  it('finds groups and monitors through their mapped paths', async () => {
    await declare('group.check.ts', `import { CheckGroup, HeartbeatMonitor, UrlMonitor, TcpMonitor } from 'checkly/constructs'

export const group = new CheckGroup('grp', {
  name: 'Group',
  concurrency: 2,
  apiCheckDefaults: { url: 'https://example.com' },
})

new HeartbeatMonitor('beat', { name: 'Beat', period: 1, periodUnit: 'hours', grace: 5, graceUnit: 'minutes' })

new UrlMonitor('url', { name: 'Url', request: { url: 'https://example.com' } })

new TcpMonitor('tcp', { name: 'Tcp', request: { hostname: 'example.com', port: 443 } })
`, () => {
      new CheckGroup('grp', { name: 'Group', concurrency: 2, apiCheckDefaults: { url: 'https://example.com' } })
      new HeartbeatMonitor('beat', { name: 'Beat', period: 1, periodUnit: 'hours', grace: 5, graceUnit: 'minutes' })
      new UrlMonitor('url', { name: 'Url', request: { url: 'https://example.com' } })
      new TcpMonitor('tcp', { name: 'Tcp', request: { hostname: 'example.com', port: 443 } })
    })
    const plan = await planWriteBack({
      diff: [
        {
          type: 'check-group',
          logicalId: 'grp',
          physicalId: 1,
          action: 'UPDATE',
          changes: [
            { path: '/concurrency', origin: 'remote', before: 2, after: 5 },
            { path: '/apiCheckDefaults/url', origin: 'remote', before: 'https://example.com', after: 'https://api.example.com' },
            { path: '/runParallel', origin: 'remote', before: false, after: true },
          ],
          before: { id: 1, name: 'Group', concurrency: 5, apiCheckDefaults: { url: 'https://api.example.com' }, runParallel: true },
          redactions: [],
        },
        {
          type: 'check',
          logicalId: 'beat',
          action: 'UPDATE',
          changes: [{ path: '/heartbeat/period', origin: 'remote', before: 1, after: 2 }],
          before: { checkType: 'HEARTBEAT', name: 'Beat', heartbeat: { period: 2, periodUnit: 'hours', grace: 5, graceUnit: 'minutes' } },
          redactions: [],
        },
        {
          type: 'check',
          logicalId: 'url',
          action: 'UPDATE',
          changes: [
            { path: '/request/url', origin: 'remote', before: 'https://example.com', after: 'https://www.example.com' },
            { path: '/maxResponseTime', origin: 'remote', before: 30000, after: 20000 },
          ],
          before: { checkType: 'URL', name: 'Url', request: { url: 'https://www.example.com' }, maxResponseTime: 20000 },
          redactions: [],
        },
        {
          type: 'check',
          logicalId: 'tcp',
          action: 'UPDATE',
          changes: [{ path: '/request/hostname', origin: 'remote', before: 'example.com', after: 'other.example.com' }],
          before: { checkType: 'TCP', name: 'Tcp', request: { hostname: 'other.example.com', port: 443 } },
          redactions: [],
        },
      ],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual(['check-group grp /runParallel: not a property this tool can update'])
    expect(plan.applied.map(line => [line.logicalId, line.property, line.rendered])).toEqual([
      ['grp', 'concurrency', '5'],
      ['grp', 'apiCheckDefaults.url', '\'https://api.example.com\''],
      ['beat', 'period', '2'],
      ['url', 'request.url', '\'https://www.example.com\''],
      ['url', 'maxResponseTime', '20000'],
      ['tcp', 'request.hostname', '\'other.example.com\''],
    ])
    expect(plan.files).toHaveLength(1)
    expect(plan.files[0].text).toBe(`import { CheckGroup, HeartbeatMonitor, UrlMonitor, TcpMonitor } from 'checkly/constructs'

export const group = new CheckGroup('grp', {
  name: 'Group',
  concurrency: 5,
  apiCheckDefaults: { url: 'https://api.example.com' },
})

new HeartbeatMonitor('beat', { name: 'Beat', period: 2, periodUnit: 'hours', grace: 5, graceUnit: 'minutes' })

new UrlMonitor('url', { name: 'Url', request: { url: 'https://www.example.com' }, maxResponseTime: 20000 })

new TcpMonitor('tcp', { name: 'Tcp', request: { hostname: 'other.example.com', port: 443 } })
`)
  })

  it('gives each class only the properties it takes', async () => {
    await declare('mixed.check.ts', `import { BrowserCheck, GrpcMonitor } from 'checkly/constructs'
new BrowserCheck('browser', { name: 'Browser', code: { content: '' } })
new GrpcMonitor('grpc', { name: 'Grpc', request: { host: 'example.com', port: 443, service: 'S', method: 'M' } })
`, () => {
      new BrowserCheck('browser', { name: 'Browser', code: { content: '' } })
      new GrpcMonitor('grpc', { name: 'Grpc', request: { host: 'example.com', port: 443, service: 'S', method: 'M' } } as any)
    })
    const plan = await planWriteBack({
      diff: [
        {
          type: 'check',
          logicalId: 'browser',
          action: 'UPDATE',
          changes: [
            { path: '/shouldFail', origin: 'remote', before: false, after: true },
            { path: '/muted', origin: 'remote', before: false, after: true },
          ],
          before: { checkType: 'BROWSER', name: 'Browser', shouldFail: true, muted: true },
          redactions: [],
        },
        {
          type: 'check',
          logicalId: 'grpc',
          action: 'UPDATE',
          changes: [{ path: '/maxResponseTime', origin: 'remote', before: 5000, after: 9000 }],
          before: { checkType: 'GRPC', name: 'Grpc', maxResponseTime: 9000 },
          redactions: [],
        },
      ],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual(['check browser /shouldFail: not a property this tool can update'])
    expect(plan.applied.map(line => [line.logicalId, line.property, line.rendered])).toEqual([
      ['browser', 'muted', 'true'],
      ['grpc', 'maxResponseTime', '9000'],
    ])
  })

  it('writes a period and its unit together or not at all', async () => {
    await declare('beat.check.ts', `import { HeartbeatMonitor } from 'checkly/constructs'
const unit = 'hours'
new HeartbeatMonitor('beat', { name: 'Beat', period: 1, periodUnit: unit, grace: 5, graceUnit: 'minutes' })
`, () => {
      new HeartbeatMonitor('beat', { name: 'Beat', period: 1, periodUnit: 'hours', grace: 5, graceUnit: 'minutes' })
    })
    const plan = await planWriteBack({
      diff: [{
        type: 'check',
        logicalId: 'beat',
        action: 'UPDATE',
        changes: [
          { path: '/heartbeat/period', origin: 'remote', before: 1, after: 30 },
          { path: '/heartbeat/periodUnit', origin: 'remote', before: 'hours', after: 'minutes' },
          { path: '/heartbeat/grace', origin: 'remote', before: 5, after: 10 },
        ],
        before: { checkType: 'HEARTBEAT', name: 'Beat', heartbeat: { period: 30, periodUnit: 'minutes', grace: 10, graceUnit: 'minutes' } },
        redactions: [],
      }],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check beat period: written together with periodUnit',
      'check beat periodUnit: periodUnit is the variable unit, not a plain literal',
    ])
    expect(plan.applied.map(line => [line.property, line.rendered])).toEqual([['grace', '10']])
  })

  it('writes a heartbeat\'s cron expression and timezone, but not a switch between a cron expression and a period', async () => {
    await declare('beat.check.ts', `import { HeartbeatMonitor } from 'checkly/constructs'
new HeartbeatMonitor('cron', { name: 'Cron', expression: '0 15 * * 1-5', grace: 5, graceUnit: 'minutes' })
new HeartbeatMonitor('period', { name: 'Period', period: 1, periodUnit: 'hours', grace: 5, graceUnit: 'minutes' })
`, () => {
      new HeartbeatMonitor('cron', { name: 'Cron', expression: '0 15 * * 1-5', grace: 5, graceUnit: 'minutes' })
      new HeartbeatMonitor('period', { name: 'Period', period: 1, periodUnit: 'hours', grace: 5, graceUnit: 'minutes' })
    })
    const heartbeat = (logicalId: string, changes: unknown[], after: Record<string, unknown>) => ({
      type: 'check',
      logicalId,
      action: 'UPDATE',
      changes,
      before: { checkType: 'HEARTBEAT', name: logicalId, heartbeat: { grace: 5, graceUnit: 'minutes', ...after } },
      redactions: [],
    })
    const plan = await planWriteBack({
      diff: [
        heartbeat('cron', [
          { path: '/heartbeat/expression', origin: 'remote', before: '0 15 * * 1-5', after: '0 9 * * *' },
          { path: '/heartbeat/timezone', origin: 'remote', before: 'UTC', after: 'Europe/Berlin' },
        ], { expression: '0 9 * * *', timezone: 'Europe/Berlin' }),
        heartbeat('period', [
          { path: '/heartbeat/period', origin: 'remote', before: 1, after: null },
          { path: '/heartbeat/periodUnit', origin: 'remote', before: 'hours', after: null },
          { path: '/heartbeat/expression', origin: 'remote', before: null, after: '0 15 * * 1-5' },
        ], { expression: '0 15 * * 1-5', timezone: 'UTC' }),
      ] as DiffEntry[],
      project,
      cwd: dir,
    })
    expect(plan.applied.map(line => [line.logicalId, line.property, line.previous, line.rendered])).toEqual([
      ['cron', 'expression', '\'0 15 * * 1-5\'', '\'0 9 * * *\''],
      ['cron', 'timezone', undefined, '\'Europe/Berlin\''],
    ])
    expect(plan.skipped.map(skip => skip.logicalId)).toEqual(['period', 'period', 'period'])
  })

  it('lists every construct class checkly/constructs exports, or excludes it on purpose', () => {
    // Every concrete resource class must be named so a new one cannot fall
    // back to a base's rules. Left out on purpose: the abstract bases, which
    // never appear in a project; the references to another project's
    // resources, which hold nothing to write; the relations, which the plan
    // reports on the check or group they belong to; and the project itself.
    const onPurpose = new Set<ConstructClass>([
      Check, RuntimeCheck, RepairableRuntimeCheck, Monitor, AlertChannel,
      CheckGroupRef, AlertChannelRef, PrivateLocationRef, StatusPageServiceRef, StatusPageRef, StatusPageV3Ref,
      StatusPageV3ComponentRef,
      AlertChannelSubscription, PrivateLocationCheckAssignment, PrivateLocationGroupAssignment,
      Project,
    ])
    const exported = Object.values(constructs).filter((value): value is ConstructClass =>
      typeof value === 'function' && value.prototype instanceof Construct && !onPurpose.has(value as ConstructClass))
    expect(exported.length).toBeGreaterThan(30)
    for (const cls of exported) {
      expect(RULES_BY_CLASS.has(cls), `${cls.name} has no rules`).toBe(true)
    }
    for (const cls of onPurpose) {
      expect(RULES_BY_CLASS.has(cls), `${cls.name} has rules`).toBe(false)
    }
  })

  it('refuses a value carrying a marker, and rewrites a property the code spells as a helper', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
      new ApiCheck('other', { name: 'Other', request: { url: 'https://example.com/other', method: 'GET' } })
    })
    const plan = await planWriteBack({
      diff: [
        apiEntry({
          changes: [{ path: '/request/headers', origin: 'remote', before: [], after: [{ key: 'a', value: { $masked: 'changed' } }] }],
          before: { ...apiEntry().before, request: { url: 'https://example.com', method: 'GET', headers: [{ key: 'a', value: { $masked: 'changed' } }] } },
        }),
        apiEntry({
          logicalId: 'other',
          changes: [{ path: '/frequency', origin: 'remote', before: 5, after: 10 }],
          before: { checkType: 'API', name: 'Other', frequency: 10 },
        }),
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied).toMatchObject([
      { logicalId: 'other', property: 'frequency', previous: 'Frequency.EVERY_5M', rendered: 'Frequency.EVERY_10M' },
    ])
    expect(plan.imports).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual(['check api request.headers: contains a value Checkly does not return in full'])
  })

  it('writes helper-spelled properties the way checkly import does, and imports their helpers once per file', async () => {
    await declare('helpers.check.ts', `import { ApiCheck, UrlMonitor } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  frequency: 10,
  request: {
    url: 'https://example.com',
    method: 'GET',
  },
})

new UrlMonitor('url', {
  name: 'Url',
  frequency: 10,
  request: { url: 'https://example.com', assertions: [] },
})
`, () => {
      new ApiCheck('api', { name: 'API', frequency: 10, request: { url: 'https://example.com', method: 'GET' } })
      new UrlMonitor('url', { name: 'Url', frequency: 10, request: { url: 'https://example.com' } })
    })
    const plan = await planWriteBack({
      diff: [
        apiEntry({
          changes: [
            { path: '/frequency', origin: 'remote', before: 10, after: 0 },
            { path: '/frequencyOffset', origin: 'remote', after: 30 },
            { path: '/retryStrategy', origin: 'remote', before: null },
            { path: '/retryStrategy/type', origin: 'remote', after: 'FIXED' },
            { path: '/retryStrategy/maxRetries', origin: 'remote', after: 3 },
            { path: '/alertSettings/runBasedEscalation/failedRunThreshold', origin: 'remote', before: 1, after: 3 },
            { path: '/useGlobalAlertSettings', origin: 'remote', before: true, after: false },
            { path: '/request/assertions/0/target', origin: 'remote', before: '200', after: '201' },
          ],
          before: {
            ...apiEntry().before,
            frequency: 0,
            frequencyOffset: 30,
            retryStrategy: { type: 'FIXED', maxRetries: 3, baseBackoffSeconds: 60, maxDurationSeconds: 600, sameRegion: true, onlyOn: null },
            alertSettings: {
              escalationType: 'RUN_BASED',
              runBasedEscalation: { failedRunThreshold: 3 },
              reminders: { amount: 0, interval: 5 },
              parallelRunFailureThreshold: { enabled: false, percentage: 10 },
            },
            useGlobalAlertSettings: false,
            request: {
              ...apiEntry().before!.request as object,
              assertions: [{ source: 'STATUS_CODE', property: '', comparison: 'EQUALS', target: '201', regex: null }],
            },
          },
        }),
        {
          type: 'check',
          logicalId: 'url',
          action: 'UPDATE',
          changes: [
            { path: '/frequency', origin: 'remote', before: 10, after: 5 },
            { path: '/request/assertions/0/source', origin: 'remote', after: 'STATUS_CODE' },
            { path: '/request/assertions/0/comparison', origin: 'remote', after: 'LESS_THAN' },
            { path: '/request/assertions/0/target', origin: 'remote', after: '500' },
          ],
          before: {
            checkType: 'URL',
            name: 'Url',
            frequency: 5,
            frequencyOffset: 17,
            request: { url: 'https://example.com', assertions: [{ source: 'STATUS_CODE', comparison: 'LESS_THAN', target: '500', property: '', regex: null }] },
          },
          redactions: [],
        },
      ],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([])
    expect(plan.applied.map(line => [line.logicalId, line.property, line.rendered])).toEqual([
      ['api', 'frequency', 'Frequency.EVERY_30S'],
      ['api', 'retryStrategy', 'RetryStrategyBuilder.fixedStrategy({ maxRetries: 3 })'],
      ['api', 'alertEscalationPolicy', `AlertEscalationBuilder.runBasedEscalation(3, {
    amount: 0,
    interval: 5,
  }, {
    enabled: false,
    percentage: 10,
  })`],
      ['api', 'request.assertions', `[
      AssertionBuilder.statusCode().equals(201),
    ]`],
      // A whole-minute schedule stays a number where the code spells one.
      ['url', 'frequency', '5'],
      ['url', 'request.assertions', '[UrlAssertionBuilder.statusCode().lessThan(500)]'],
    ])
    // Several constructs of the file needed helpers; the file's imports read once, after all of them.
    expect(plan.imports).toEqual([{
      file: 'helpers.check.ts',
      before: 'import { ApiCheck, UrlMonitor } from \'checkly/constructs\'',
      after: 'import { ApiCheck, UrlMonitor, Frequency, RetryStrategyBuilder, AlertEscalationBuilder, AssertionBuilder, UrlAssertionBuilder } from \'checkly/constructs\'',
    }])
  })

  it('inserts a missing whole-minute frequency as a constant, and refuses an offset on a whole-minute schedule', async () => {
    await declare('api.check.ts', `import { ApiCheck } from 'checkly/constructs'\nnew ApiCheck('api', { name: 'API' })\n`, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    const plan = await planWriteBack({
      diff: [apiEntry({
        changes: [
          { path: '/frequency', origin: 'remote', before: 5, after: 10 },
          { path: '/frequencyOffset', origin: 'remote', before: 3, after: 17 },
        ],
        before: { ...apiEntry().before, frequency: 10, frequencyOffset: 17 },
      })],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual(['check api /frequencyOffset: the offset of a whole-minute schedule is assigned by Checkly'])
    expect(plan.applied.map(line => [line.property, line.rendered])).toEqual([['frequency', 'Frequency.EVERY_10M']])
    expect(plan.files[0].text).toBe(`import { ApiCheck, Frequency } from 'checkly/constructs'\nnew ApiCheck('api', { name: 'API', frequency: Frequency.EVERY_10M })\n`)
  })

  it('keeps a retry option the code spells out, even when Checkly holds the builder default for it', async () => {
    const spelled = `import { ApiCheck, RetryStrategyBuilder } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  retryStrategy: RetryStrategyBuilder.linearStrategy({
    baseBackoffSeconds: 12,
    maxRetries: 3,
    maxDurationSeconds: 30,
  }),
})

new ApiCheck('other', {
  name: 'Other',
  retryStrategy: RetryStrategyBuilder.linearStrategy({ maxRetries: 3, maxDurationSeconds: 30 }),
})
`
    await declare('retries.check.ts', spelled, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
      new ApiCheck('other', { name: 'Other', request: { url: 'https://example.com', method: 'GET' } })
    })
    // 60 seconds is what the builder fills in for an unset backoff.
    const strategy = { type: 'LINEAR', baseBackoffSeconds: 60, maxRetries: 3, maxDurationSeconds: 200, sameRegion: true, onlyOn: null }
    const plan = await planWriteBack({
      diff: [
        apiEntry({
          changes: [
            { path: '/retryStrategy/baseBackoffSeconds', origin: 'remote', before: 12, after: 60 },
            { path: '/retryStrategy/maxDurationSeconds', origin: 'remote', before: 30, after: 200 },
          ],
          before: { checkType: 'API', name: 'API', retryStrategy: strategy },
        }),
        apiEntry({
          logicalId: 'other',
          changes: [{ path: '/retryStrategy/maxDurationSeconds', origin: 'remote', before: 30, after: 200 }],
          before: { checkType: 'API', name: 'Other', retryStrategy: strategy },
        }),
      ],
      project,
      cwd: dir,
    })
    expect(plan.skipped).toEqual([])
    await applyWriteBack(plan)
    // The option its author wrote down keeps its line and gets Checkly's
    // value; the construct that left it to the builder still does.
    expect(await read('retries.check.ts')).toBe(spelled
      .replace('baseBackoffSeconds: 12', 'baseBackoffSeconds: 60')
      .replace('maxDurationSeconds: 30,\n  }),', 'maxDurationSeconds: 200,\n  }),')
      .replace('{ maxRetries: 3, maxDurationSeconds: 30 }', '{ maxRetries: 3, maxDurationSeconds: 200 }'))
  })

  it('refuses a retry strategy beside doubleCheck, one the CLI respelled, and one built from a variable', async () => {
    await declare('retries.check.ts', `import { ApiCheck, RetryStrategyBuilder } from 'checkly/constructs'
const retries = 2
new ApiCheck('a', { name: 'A', doubleCheck: true })
new ApiCheck('b', { name: 'B', retryStrategy: RetryStrategyBuilder.fixedStrategy({ maxRetries: retries }) })
new ApiCheck('c', { name: 'C' })
`, () => {
      for (const id of ['a', 'b', 'c']) {
        new ApiCheck(id, { name: id.toUpperCase(), request: { url: 'https://example.com', method: 'GET' } })
      }
    })
    const strategy = { type: 'FIXED', maxRetries: 3 }
    const changes: DiffEntry['changes'] = [{ path: '/retryStrategy/maxRetries', origin: 'remote', before: 2, after: 3 }]
    const plan = await planWriteBack({
      diff: [
        apiEntry({ logicalId: 'a', changes, before: { checkType: 'API', name: 'A', retryStrategy: strategy } }),
        apiEntry({ logicalId: 'b', changes, before: { checkType: 'API', name: 'B', retryStrategy: strategy } }),
        apiEntry({
          logicalId: 'c',
          changes: [...changes, { path: '/doubleCheck', origin: 'code', before: true }],
          before: { checkType: 'API', name: 'C', retryStrategy: strategy },
        }),
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check c retryStrategy: your code also changed it since the last deploy; merge by hand',
      'check a retryStrategy: doubleCheck is set in the code; replace it with retryStrategy by hand',
      'check b retryStrategy: retryStrategy is a function call, not a literal or a RetryStrategyBuilder expression',
    ])
  })

  it('writes alert policies for checks and groups, and the word global for a v2 group only', async () => {
    await declare('alerts.check.ts', `import { ApiCheck, CheckGroupV1, CheckGroupV2, AlertEscalationBuilder } from 'checkly/constructs'
new ApiCheck('api', { name: 'API', alertEscalationPolicy: AlertEscalationBuilder.runBasedEscalation(1) })
new ApiCheck('gone', { name: 'Gone', alertEscalationPolicy: AlertEscalationBuilder.runBasedEscalation(1) })
new ApiCheck('none', { name: 'None' })
new CheckGroupV2('grp', { name: 'Group', alertEscalationPolicy: AlertEscalationBuilder.timeBasedEscalation(5) })
new CheckGroupV1('own', { name: 'Own', alertEscalationPolicy: AlertEscalationBuilder.timeBasedEscalation(5) })
`, () => {
      for (const id of ['api', 'gone', 'none']) {
        new ApiCheck(id, { name: id, request: { url: 'https://example.com', method: 'GET' } })
      }
      new CheckGroupV2('grp', { name: 'Group' })
      new CheckGroupV1('own', { name: 'Own' })
    })
    const policy = (escalationType: string, threshold: object) => ({
      escalationType,
      ...threshold,
      reminders: { amount: 2, interval: 10 },
      parallelRunFailureThreshold: { enabled: false, percentage: 10 },
    })
    const plan = await planWriteBack({
      diff: [
        apiEntry({
          changes: [
            { path: '/alertSettings/escalationType', origin: 'remote', before: 'RUN_BASED', after: 'TIME_BASED' },
            // The policy gained reminders: a null leaf became a subtree.
            { path: '/alertSettings/reminders', origin: 'remote', before: null },
            { path: '/alertSettings/reminders/amount', origin: 'remote', after: 2 },
            { path: '/alertSettings/reminders/interval', origin: 'remote', after: 10 },
          ],
          before: { checkType: 'API', name: 'API', alertSettings: policy('TIME_BASED', { timeBasedEscalation: { minutesFailingThreshold: 15 } }), useGlobalAlertSettings: false },
        }),
        apiEntry({
          logicalId: 'gone',
          changes: [{ path: '/useGlobalAlertSettings', origin: 'remote', before: false, after: true }],
          before: { checkType: 'API', name: 'Gone', alertSettings: {}, useGlobalAlertSettings: true },
        }),
        apiEntry({
          logicalId: 'none',
          changes: [{ path: '/useGlobalAlertSettings', origin: 'remote', before: true, after: false }],
          before: { checkType: 'API', name: 'None', alertSettings: {}, useGlobalAlertSettings: false },
        }),
        {
          type: 'check-group',
          logicalId: 'grp',
          physicalId: 1,
          action: 'UPDATE',
          changes: [{ path: '/useGlobalAlertSettings', origin: 'remote', before: false, after: true }],
          before: { id: 1, name: 'Group', alertSettings: {}, useGlobalAlertSettings: true },
          redactions: [],
        },
        {
          type: 'check-group',
          logicalId: 'own',
          physicalId: 2,
          action: 'UPDATE',
          changes: [{ path: '/alertSettings/escalationType', origin: 'remote', before: 'TIME_BASED' }],
          before: { id: 2, name: 'Own', alertSettings: {}, useGlobalAlertSettings: false },
          redactions: [],
        },
      ],
      project,
      cwd: dir,
    })
    // A check on the global policy is refused as soon as the change is seen; the write-back is not even offered for it.
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check gone /useGlobalAlertSettings: Checkly uses the global alert policy; remove alertEscalationPolicy from the code by hand',
      'check none alertEscalationPolicy: Checkly did not report an alert policy',
      'check-group own alertEscalationPolicy: the group has no alert policy of its own; remove alertEscalationPolicy from the code by hand',
    ])
    expect(plan.applied.map(line => [line.logicalId, line.rendered])).toEqual([
      ['api', 'AlertEscalationBuilder.timeBasedEscalation(15, { amount: 2, interval: 10 }, { enabled: false, percentage: 10 })'],
      ['grp', '\'global\''],
    ])
    expect(plan.imports).toEqual([])
  })

  it('refuses an assertion source this CLI cannot spell, and a list the code also changed', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
      new ApiCheck('other', { name: 'Other', request: { url: 'https://example.com/other', method: 'GET' } })
    })
    const assertion = (source: string) => ({ source, comparison: 'EQUALS', target: 'x', property: '', regex: null })
    const plan = await planWriteBack({
      diff: [
        apiEntry({
          changes: [{ path: '/request/assertions/0/source', origin: 'remote', before: 'STATUS_CODE', after: 'MOOD' }],
          before: { ...apiEntry().before, request: { url: 'https://example.com', method: 'GET', assertions: [assertion('MOOD')] } },
        }),
        apiEntry({
          logicalId: 'other',
          changes: [
            { path: '/request/assertions/0/target', origin: 'remote', before: 'y', after: 'x' },
            { path: '/request/assertions/1/target', origin: 'code', after: 'z' },
          ],
          before: { checkType: 'API', name: 'Other', request: { url: 'https://example.com/other', method: 'GET', assertions: [assertion('TEXT_BODY')] } },
        }),
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    // The list the code changed is refused while planning; the source the
    // codegen refuses only once the file is edited.
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check other request.assertions: your code also changed it since the last deploy; merge by hand',
      'check api request.assertions: Checkly reported a value this CLI cannot spell: Unsupported assertion source MOOD',
    ])
  })

  it('refuses a numeric assertion its builder cannot write exactly, rather than aborting', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    const plan = await planWriteBack({
      diff: [
        apiEntry({
          changes: [{ path: '/request/assertions/0/target', origin: 'remote', before: '200', after: '1500ms' }],
          before: {
            ...apiEntry().before,
            request: {
              url: 'https://example.com',
              method: 'GET',
              assertions: [{ source: 'RESPONSE_TIME', comparison: 'LESS_THAN', target: '1500ms', property: '', regex: null }],
            },
          },
        }),
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check api request.assertions: Checkly reported a value this CLI cannot spell: Unsupported assertion: '
      + 'RESPONSE_TIME LESS_THAN "1500ms" (AssertionBuilder.responseTime() needs a numeric target)',
    ])
  })

  it('gives each class the props its codegen does not omit, and frequency and a policy to every check', () => {
    const has = (rules: readonly Rule[], target: string) => rules.some(rule => rule.target.join('.') === target && rule.companion === undefined)
    const shouldFailClasses: readonly ConstructClass[] = [ApiCheck, UrlMonitor, TcpMonitor]
    for (const [cls, rules] of RULES_BY_CLASS) {
      const isGroup = cls === CheckGroupV1 || cls === CheckGroupV2
      if (!isGroup && !(cls.prototype instanceof Check)) {
        continue
      }
      const omitted: readonly string[] = cls === PlaywrightCheck ? PLAYWRIGHT_CHECK_OMITTED_PROPS : []
      for (const prop of omitted) {
        expect(has(rules, prop), `${cls.name} ${prop}`).toBe(false)
      }
      expect(has(rules, 'retryStrategy'), `${cls.name} retryStrategy`).toBe(!omitted.includes('retryStrategy'))
      expect(has(rules, 'shouldFail'), `${cls.name} shouldFail`).toBe(shouldFailClasses.includes(cls))
      expect(has(rules, 'alertEscalationPolicy'), `${cls.name} alertEscalationPolicy`).toBe(true)
      expect(has(rules, 'frequency'), `${cls.name} frequency`).toBe(!isGroup)
      expect(has(rules, 'runtimeId'), `${cls.name} runtimeId`).toBe(isGroup || cls.prototype instanceof RuntimeCheck)
      // Only the check types that support it take a retry strategy's
      // `onlyOn`; a group's applies to its API checks.
      const retry = rules.find(rule => rule.target.join('.') === 'retryStrategy' && rule.companion === undefined)
      if (retry !== undefined) {
        expect(retry.helper, `${cls.name} retryStrategy.onlyOn`)
          .toEqual({ kind: 'retryStrategy', onlyOn: isGroup || cls === ApiCheck || cls === UrlMonitor })
      }
    }
  })

  it('writes exactly the top-level keys each class declares', () => {
    // The build-time assertion in plan.ts holds every props type to its
    // class's written list; this holds the rule table to the same list.
    for (const [cls, rules] of RULES_BY_CLASS) {
      const targets = new Set(rules.filter(rule => rule.companion === undefined).map(rule => rule.target[0]))
      // The relation lists are edited from the relations, not by rules.
      const written = WRITTEN_BY_CLASS.get(cls)?.filter(key => !RELATION_PROPERTIES.includes(key))
      expect([...targets].sort(), cls.name).toEqual([...new Set(written)].sort())
    }
    expect(WRITTEN_BY_CLASS.size).toBe(RULES_BY_CLASS.size)
  })

  it('writes an intent set in Checkly as the construct spells it, and refuses it on a class that takes none', async () => {
    await declare('intent.check.ts', `import { ApiCheck, HeartbeatMonitor } from 'checkly/constructs'
new ApiCheck('api', { name: 'Api', request: { url: 'https://example.com', method: 'GET' } })
new ApiCheck('goal', {
  name: 'Goal',
  intent: { goal: 'Old goal', constraints: [{ type: 'REQUIRED_OUTCOME', statement: 'Stays' }] },
  request: { url: 'https://example.com', method: 'GET' },
})
new ApiCheck('bare', { name: 'Bare', request: { url: 'https://example.com', method: 'GET' } })
new HeartbeatMonitor('beat', { name: 'Beat', period: 1, periodUnit: 'hours', grace: 30, graceUnit: 'minutes' })
`, () => {
      new ApiCheck('api', { name: 'Api', request: { url: 'https://example.com', method: 'GET' } })
      new ApiCheck('goal', {
        name: 'Goal',
        intent: { goal: 'Old goal', constraints: [{ type: 'REQUIRED_OUTCOME', statement: 'Stays' }] },
        request: { url: 'https://example.com', method: 'GET' },
      })
      new ApiCheck('bare', { name: 'Bare', request: { url: 'https://example.com', method: 'GET' } })
      new HeartbeatMonitor('beat', { name: 'Beat', period: 1, periodUnit: 'hours', grace: 30, graceUnit: 'minutes' })
    })
    // The diff reports an intent as one value in the shape Checkly stores it
    // (two outcome lists); the deployed resource in the import format spells
    // the constraints as one list, grouped by type.
    const stored = { goal: 'Log in and reach the dashboard', requiredOutcomes: ['the dashboard renders'], mustPreserve: ['the login assertion'] }
    const imported = {
      goal: stored.goal,
      constraints: [
        { type: 'REQUIRED_OUTCOME', statement: 'the dashboard renders' },
        { type: 'MUST_PRESERVE', statement: 'the login assertion' },
      ],
    }
    const check = (logicalId: string, checkType: string, changes: DiffEntry['changes'], before: object): DiffEntry =>
      ({ type: 'check', logicalId, action: 'UPDATE', changes, before: { checkType, name: logicalId, ...before }, redactions: [] })
    const plan = await planWriteBack({
      diff: [
        check('api', 'API', [{ path: '/intent', origin: 'remote', before: null, after: stored }], { intent: imported }),
        // A goal edited in the web app arrives as the whole intent, and is written as the whole literal.
        check('goal', 'API', [{
          path: '/intent',
          origin: 'remote',
          before: { goal: 'Old goal', requiredOutcomes: ['Stays'], mustPreserve: [] },
          after: { goal: 'New goal', requiredOutcomes: ['Stays'], mustPreserve: [] },
        }], { intent: { goal: 'New goal', constraints: [{ type: 'REQUIRED_OUTCOME', statement: 'Stays' }] } }),
        // A goal alone: the empty constraints list is left out, as the import codegen writes it.
        check('bare', 'API', [{
          path: '/intent', origin: 'remote', before: null, after: { goal: 'Only a goal', requiredOutcomes: [], mustPreserve: [] },
        }], { intent: { goal: 'Only a goal', constraints: [] } }),
        check('beat', 'HEARTBEAT', [{ path: '/intent', origin: 'remote', before: null, after: stored }], { intent: imported }),
      ],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check beat /intent: this construct takes no intent; the deploy clears the one Checkly holds',
    ])
    expect(plan.applied.map(line => [line.logicalId, line.property])).toEqual([
      ['api', 'intent'], ['goal', 'intent'], ['bare', 'intent'],
    ])
    const [whole, goal, bare] = plan.applied.map(line => line.rendered)
    expect(whole).toContain('goal: \'Log in and reach the dashboard\'')
    expect(whole).toContain('type: \'REQUIRED_OUTCOME\'')
    expect(whole).toContain('statement: \'the dashboard renders\'')
    expect(whole).toContain('type: \'MUST_PRESERVE\'')
    expect(whole).not.toContain('requiredOutcomes')
    expect(goal).toContain('goal: \'New goal\'')
    expect(goal).toContain('statement: \'Stays\'')
    expect(bare).toContain('goal: \'Only a goal\'')
    expect(bare).not.toContain('constraints')
    await applyWriteBack(plan)
    const written = await fs.readFile(path.join(dir, 'intent.check.ts'), 'utf8')
    expect(written).toContain('the dashboard renders')
    expect(written).toContain('New goal')
    expect(written).not.toContain('Old goal')
    expect(written).toContain('Only a goal')
  })

  it('writes the literal props of browser and multistep checks, keeping a multi-line string a template', async () => {
    await declare('literal.check.ts', `import { BrowserCheck, MultiStepCheck } from 'checkly/constructs'
new BrowserCheck('browser', { name: 'Browser', sslCheckDomain: 'example.com', code: { content: '' } })
new MultiStepCheck('multi', { name: 'Multi', aiAutoRepairEnabled: false, code: { content: '' } })
new BrowserCheck('short', { name: 'Short', description: 'Check the login page', code: { content: '' } })
new BrowserCheck('long', {
  name: 'Long',
  description: \`Open the page.
Log in.\`,
  code: { content: '' },
})
new BrowserCheck('crlf', { name: 'CRLF', description: \`one
two\`, code: { content: '' } })
`, () => {
      new BrowserCheck('browser', { name: 'Browser', sslCheckDomain: 'example.com', code: { content: '' } })
      new MultiStepCheck('multi', { name: 'Multi', aiAutoRepairEnabled: false, code: { content: '' } })
      new BrowserCheck('short', { name: 'Short', description: 'Check the login page', code: { content: '' } })
      new BrowserCheck('long', { name: 'Long', description: 'Open the page.\nLog in.', code: { content: '' } })
      new BrowserCheck('crlf', { name: 'CRLF', description: 'one\ntwo', code: { content: '' } })
    })
    const check = (logicalId: string, checkType: string, changes: DiffEntry['changes'], before: object): DiffEntry =>
      ({ type: 'check', logicalId, action: 'UPDATE', changes, before: { checkType, name: logicalId, ...before }, redactions: [] })
    const plan = await planWriteBack({
      diff: [
        check('browser', 'BROWSER', [
          { path: '/sslCheckDomain', origin: 'remote', before: 'example.com', after: 'www.example.com' },
          { path: '/aiAutoRepairEnabled', origin: 'remote', before: null, after: true },
          { path: '/playwrightConfig/use/baseURL', origin: 'remote', before: null, after: 'https://example.com' },
          { path: '/triggerIncident', origin: 'remote', before: false, after: true },
        ], { sslCheckDomain: 'www.example.com', aiAutoRepairEnabled: true, playwrightConfig: { use: { baseURL: 'https://example.com' } }, triggerIncident: true }),
        check('multi', 'MULTI_STEP', [{ path: '/aiAutoRepairEnabled', origin: 'remote', before: false, after: true }],
          { aiAutoRepairEnabled: true }),
        check('short', 'BROWSER', [{ path: '/description', origin: 'remote', before: 'Check the login page', after: 'Check the signup page' }],
          { description: 'Check the signup page' }),
        check('long', 'BROWSER', [{ path: '/description', origin: 'remote', before: 'Open the page.\nLog in.', after: 'Open `the` ${page}.\nLog in \\ out.' }],
          { description: 'Open `the` ${page}.\nLog in \\ out.' }),
        check('crlf', 'BROWSER', [{ path: '/description', origin: 'remote', before: 'one\ntwo', after: 'one\r\ntwo' }],
          { description: 'one\r\ntwo' }),
      ],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([
      // A backend that predates the trigger's settings reports it as a boolean.
      'check browser triggerIncident: Checkly did not report the incident trigger\'s settings; edit it by hand',
      'check browser /playwrightConfig/use/baseURL: this tool does not update the Playwright config yet; '
      + 'set it in checkly.config.ts or on the check by hand',
    ])
    expect(plan.applied.map(line => [line.logicalId, line.property, line.rendered])).toEqual([
      ['browser', 'sslCheckDomain', '\'www.example.com\''],
      ['browser', 'aiAutoRepairEnabled', 'true'],
      ['multi', 'aiAutoRepairEnabled', 'true'],
      ['short', 'description', '\'Check the signup page\''],
      // A multi-line string over a template literal stays one, escaped; a
      // carriage return cannot survive a template, so that one is quoted.
      ['long', 'description', '`Open \\`the\\` \\${page}.\nLog in \\\\ out.`'],
      ['crlf', 'description', '\'one\\r\\ntwo\''],
    ])
    expect(plan.files[0].text).toContain(`new BrowserCheck('long', {
  name: 'Long',
  description: \`Open \\\`the\\\` \\\${page}.
Log in \\\\ out.\`,
  code: { content: '' },
})`)
  })

  it('maps every key of the SSL request onto the construct spelling', () => {
    // The one request whose wire shape differs from the construct's; the
    // other monitors' lists are checked exhaustively at compile time.
    const rules = RULES_BY_CLASS.get(SslMonitor) ?? []
    const targets = rules.filter(rule => rule.target[0] === 'request').map(rule => rule.target.join('.'))
    expect(targets.sort()).toEqual([
      'request.assertions', 'request.hostname', 'request.ipFamily', 'request.port', 'request.sslConfig.alertDaysBeforeExpiry',
      'request.sslConfig.clientCertificateMode', 'request.sslConfig.handshakeTimeout', 'request.sslConfig.securityBaseline',
      'request.sslConfig.serverName', 'request.sslConfig.skipChainValidation', 'request.sslConfig.sslClientCertificateId',
    ])
    expect(rules.find(rule => rule.target.join('.') === 'request.sslConfig.handshakeTimeout')?.pointer)
      .toEqual(['request', 'sslConfig', 'handshakeTimeoutMs'])
    expect(rules.find(rule => rule.target.join('.') === 'request.sslConfig.sslClientCertificateId')?.pointer)
      .toEqual(['request', 'sslClientCertificateId'])
  })

  it('writes the request of every monitor type', async () => {
    await declare('monitors.check.ts', `import { TcpMonitor, DnsMonitor, IcmpMonitor, GrpcMonitor, SslMonitor, TracerouteMonitor } from 'checkly/constructs'

new TcpMonitor('tcp', { name: 'Tcp', request: { hostname: 'example.com', port: 443 } })

new DnsMonitor('dns', { name: 'Dns', request: { recordType: 'A', query: 'example.com', nameServer: 'ns1.example.com', port: 53 } })

new IcmpMonitor('icmp', { name: 'Icmp', request: { hostname: 'example.com' } })

new GrpcMonitor('grpc', {
  name: 'Grpc',
  request: { url: 'grpc.example.com', port: 443, grpcConfig: { mode: 'HEALTH', method: 'Check' } },
})

new SslMonitor('ssl', {
  name: 'Ssl',
  request: {
    hostname: 'example.com',
    sslConfig: { alertDaysBeforeExpiry: 7, securityBaseline: { enabled: true, minTLSVersion: { severity: 'fail' } } },
  },
})

new TracerouteMonitor('trace', { name: 'Trace', request: { url: 'example.com', maxHops: 30 } })
`, () => {
      new TcpMonitor('tcp', { name: 'Tcp', request: { hostname: 'example.com', port: 443 } })
      new DnsMonitor('dns', { name: 'Dns', request: { recordType: 'A', query: 'example.com', nameServer: 'ns1.example.com', port: 53 } })
      new IcmpMonitor('icmp', { name: 'Icmp', request: { hostname: 'example.com' } })
      new GrpcMonitor('grpc', {
        name: 'Grpc',
        request: { url: 'grpc.example.com', port: 443, grpcConfig: { mode: 'HEALTH', method: 'Check' } },
      })
      new SslMonitor('ssl', {
        name: 'Ssl',
        request: {
          hostname: 'example.com',
          sslConfig: { alertDaysBeforeExpiry: 7, securityBaseline: { enabled: true, minTLSVersion: { severity: 'fail' } } },
        },
      })
      new TracerouteMonitor('trace', { name: 'Trace', request: { url: 'example.com', maxHops: 30 } })
    })
    const entry = (logicalId: string, checkType: string, changes: DiffEntry['changes'], request: unknown): DiffEntry =>
      ({ type: 'check', logicalId, action: 'UPDATE', changes, before: { checkType, name: logicalId, request }, redactions: [] })
    const plan = await planWriteBack({
      diff: [
        entry('tcp', 'TCP', [{ path: '/request/data', origin: 'remote', before: null, after: 'ping' }],
          { hostname: 'example.com', port: 443, data: 'ping' }),
        entry('dns', 'DNS', [
          { path: '/request/query', origin: 'remote', before: 'example.com', after: 'www.example.com' },
          { path: '/request/nameServer', origin: 'remote', before: 'ns1.example.com', after: 'ns2.example.com' },
          { path: '/request/port', origin: 'remote', before: 53, after: 5353 },
        ], { recordType: 'A', query: 'www.example.com', nameServer: 'ns2.example.com', port: 5353 }),
        entry('icmp', 'ICMP', [{ path: '/request/pingCount', origin: 'remote', before: null, after: 5 }],
          { hostname: 'example.com', pingCount: 5 }),
        entry('grpc', 'GRPC', [
          { path: '/request/grpcConfig/method', origin: 'remote', before: 'Check', after: 'Watch' },
          { path: '/request/timeout', origin: 'remote', before: null, after: 5000 },
        ], { url: 'grpc.example.com', port: 443, timeout: 5000, grpcConfig: { mode: 'HEALTH', method: 'Watch', metadata: [] } }),
        entry('ssl', 'SSL', [
          { path: '/request/sslConfig/hostname', origin: 'remote', before: 'example.com', after: 'ssl.example.com' },
          { path: '/request/sslConfig/handshakeTimeoutMs', origin: 'remote', before: null, after: 3000 },
          { path: '/request/sslClientCertificateId', origin: 'remote', before: null, after: 'cert-1' },
          { path: '/request/sslConfig/securityBaseline/minTLSVersion/severity', origin: 'remote', before: 'fail', after: 'degrade' },
        ], {
          sslConfig: {
            hostname: 'ssl.example.com',
            port: 443,
            alertDaysBeforeExpiry: 7,
            handshakeTimeoutMs: 3000,
            securityBaseline: { enabled: true, minTLSVersion: { severity: 'degrade' } },
          },
          sslClientCertificateId: 'cert-1',
        }),
        entry('trace', 'TRACEROUTE', [{ path: '/request/maxHops', origin: 'remote', before: 30, after: 20 }],
          { url: 'example.com', maxHops: 20 }),
      ],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([])
    expect(plan.applied.map(line => [line.logicalId, line.property, line.rendered])).toEqual([
      ['tcp', 'request.data', '\'ping\''],
      ['dns', 'request.query', '\'www.example.com\''],
      ['dns', 'request.nameServer', '\'ns2.example.com\''],
      ['dns', 'request.port', '5353'],
      ['icmp', 'request.pingCount', '5'],
      ['grpc', 'request.grpcConfig.method', '\'Watch\''],
      ['grpc', 'request.timeout', '5000'],
      // Lines follow the file: a replacement precedes the properties appended after it.
      ['ssl', 'request.hostname', '\'ssl.example.com\''],
      ['ssl', 'request.sslConfig.securityBaseline', '{ enabled: true, minTLSVersion: { severity: \'degrade\' } }'],
      ['ssl', 'request.sslConfig.handshakeTimeout', '3000'],
      ['ssl', 'request.sslConfig.sslClientCertificateId', '\'cert-1\''],
      ['trace', 'request.maxHops', '20'],
    ])
    expect(plan.files[0].text).toBe(`import { TcpMonitor, DnsMonitor, IcmpMonitor, GrpcMonitor, SslMonitor, TracerouteMonitor } from 'checkly/constructs'

new TcpMonitor('tcp', { name: 'Tcp', request: { hostname: 'example.com', port: 443, data: 'ping' } })

new DnsMonitor('dns', { name: 'Dns', request: { recordType: 'A', query: 'www.example.com', nameServer: 'ns2.example.com', port: 5353 } })

new IcmpMonitor('icmp', { name: 'Icmp', request: { hostname: 'example.com', pingCount: 5 } })

new GrpcMonitor('grpc', {
  name: 'Grpc',
  request: { url: 'grpc.example.com', port: 443, grpcConfig: { mode: 'HEALTH', method: 'Watch' }, timeout: 5000 },
})

new SslMonitor('ssl', {
  name: 'Ssl',
  request: {
    hostname: 'ssl.example.com',
    sslConfig: { alertDaysBeforeExpiry: 7, securityBaseline: { enabled: true, minTLSVersion: { severity: 'degrade' } }, handshakeTimeout: 3000, sslClientCertificateId: 'cert-1' },
  },
})

new TracerouteMonitor('trace', { name: 'Trace', request: { url: 'example.com', maxHops: 20 } })
`)
  })

  describe('gRPC streaming settings', () => {
    const json = (value: unknown) => ({ $json: JSON.stringify(value) })

    /** The plan for a monitor whose code holds `code` (spelled as `source`) while Checkly holds `held`. */
    const planFor = async (source: string, code: object, held: object, changes: object[]) => {
      await declare('stream.check.ts', `import { GrpcMonitor } from 'checkly/constructs'

new GrpcMonitor('grpc', {
  name: 'Grpc',
  request: { url: 'grpc.example.com', port: 443, grpcConfig: ${source} },
})
`, () => {
        new GrpcMonitor('grpc', { name: 'Grpc', request: { url: 'grpc.example.com', port: 443, grpcConfig: code } })
      })
      return await planWriteBack({
        diff: [{
          type: 'check',
          logicalId: 'grpc',
          action: 'UPDATE',
          changes: changes.map(change => ({ origin: 'remote', ...change })) as any,
          before: { checkType: 'GRPC', name: 'Grpc', request: { url: 'grpc.example.com', port: 443, grpcConfig: held } },
          redactions: [],
        }],
        project,
        cwd: dir,
      })
    }
    const applied = (plan: Awaited<ReturnType<typeof planWriteBack>>) =>
      plan.applied.map(line => [line.property, line.rendered])

    it('writes changed messages and limits', async () => {
      const messages = [{ name: 'first' }, { name: 'second' }]
      const streamTermination = { durationSeconds: 10, maxMessages: 5 }
      const plan = await planFor(
        `{ method: 'a.B/C', messages: [{ name: 'first' }], streamTermination: { maxMessages: 5 } }`,
        { method: 'a.B/C', messages: [{ name: 'first' }], streamTermination: { maxMessages: 5 } },
        { method: 'a.B/C', messages, streamTermination },
        [
          { path: '/request/grpcConfig/messages', before: json([{ name: 'first' }]), after: json(messages) },
          { path: '/request/grpcConfig/streamTermination', before: json({ maxMessages: 5 }), after: json(streamTermination) },
        ],
      )
      expect(plan.skipped.map(describeSkip)).toEqual([])
      expect(applied(plan)).toEqual([
        ['request.grpcConfig.messages', '[{ name: \'first\' }, { name: \'second\' }]'],
        ['request.grpcConfig.streamTermination', '{ durationSeconds: 10, maxMessages: 5 }'],
      ])
    })

    it('writes limits the code does not set', async () => {
      const plan = await planFor(
        `{ method: 'a.B/C', message: '{}' }`,
        { method: 'a.B/C', message: '{}' },
        { method: 'a.B/C', message: '{}', streamTermination: { maxMessages: 5 } },
        [{ path: '/request/grpcConfig/streamTermination', after: json({ maxMessages: 5 }) }],
      )
      expect(plan.skipped.map(describeSkip)).toEqual([])
      expect(applied(plan)).toEqual([['request.grpcConfig.streamTermination', '{ maxMessages: 5 }']])
    })

    it('writes a message whose keys look like the API\'s stand-ins', async () => {
      const messages = [{ $ref: 'a', $json: 'b', $hash: 'c' }]
      const plan = await planFor(
        `{ method: 'a.B/C', messages: [{}] }`,
        { method: 'a.B/C', messages: [{}] },
        { method: 'a.B/C', messages },
        [{ path: '/request/grpcConfig/messages', before: json([{}]), after: json(messages) }],
      )
      expect(plan.skipped.map(describeSkip)).toEqual([])
      expect(applied(plan)).toEqual([['request.grpcConfig.messages', '[{ $ref: \'a\', $json: \'b\', $hash: \'c\' }]']])
    })

    it('writes a switch to HEALTH mode, naming the streaming settings left in the code', async () => {
      const plan = await planFor(
        `{ mode: 'BEHAVIOR', method: 'a.B/C', messages: [{ n: 1 }] }`,
        { mode: 'BEHAVIOR', method: 'a.B/C', messages: [{ n: 1 }] },
        { mode: 'HEALTH', method: '', service: 'svc', message: '' },
        [
          { path: '/request/grpcConfig/mode', before: 'BEHAVIOR', after: 'HEALTH' },
          { path: '/request/grpcConfig/method', before: 'a.B/C', after: '' },
          { path: '/request/grpcConfig/service', before: '', after: 'svc' },
          { path: '/request/grpcConfig/messages', before: json([{ n: 1 }]) },
        ],
      )
      expect(applied(plan)).toEqual(expect.arrayContaining([
        ['request.grpcConfig.mode', '\'HEALTH\''],
        ['request.grpcConfig.method', '\'\''],
        ['request.grpcConfig.service', '\'svc\''],
      ]))
      expect(plan.applied).toHaveLength(3)
      expect(plan.skipped.map(describeSkip)).toEqual([expect.stringContaining('request.grpcConfig.messages')])
    })

    it('writes a changed message over an object message as the text Checkly holds', async () => {
      const plan = await planFor(
        `{ method: 'a.B/C', message: { n: 1 } }`,
        { method: 'a.B/C', message: { n: 1 } },
        { method: 'a.B/C', message: '{"n":2}' },
        [{ path: '/request/grpcConfig/message', before: '{"n":1}', after: '{"n":2}' }],
      )
      expect(plan.skipped.map(describeSkip)).toEqual([])
      expect(applied(plan)).toEqual([['request.grpcConfig.message', '\'{"n":2}\'']])
    })

    it('writes a switch from message to messages whole', async () => {
      const plan = await planFor(
        `{ method: 'a.B/C', message: '{}' }`,
        { method: 'a.B/C', message: '{}' },
        { method: 'a.B/C', message: '', messages: [{ n: 1 }] },
        [
          { path: '/request/grpcConfig/message', before: '{}', after: '' },
          { path: '/request/grpcConfig/messages', after: json([{ n: 1 }]) },
        ],
      )
      expect(plan.skipped.map(describeSkip)).toEqual([])
      expect(applied(plan).map(([property]) => property).sort()).toEqual([
        'request.grpcConfig.message', 'request.grpcConfig.messages',
      ])
    })

    it.each<[string, string, object, object, object[]]>([
      [
        'to message, as messages cannot be removed from the code',
        `{ method: 'a.B/C', messages: [{ n: 1 }] }`,
        { method: 'a.B/C', messages: [{ n: 1 }] },
        { method: 'a.B/C', message: '{"n":2}' },
        [
          { path: '/request/grpcConfig/message', before: '', after: '{"n":2}' },
          { path: '/request/grpcConfig/messages', before: json([{ n: 1 }]) },
        ],
      ],
      [
        'to messages, when the code computes message',
        `{ method: 'a.B/C', message: JSON.stringify({}) }`,
        { method: 'a.B/C', message: '{}' },
        { method: 'a.B/C', message: '', messages: [{ n: 1 }] },
        [
          { path: '/request/grpcConfig/message', before: '{}', after: '' },
          { path: '/request/grpcConfig/messages', after: json([{ n: 1 }]) },
        ],
      ],
    ])('writes neither side of a switch %s', async (_, source, code, held, changes) => {
      const plan = await planFor(source, code, held, changes)
      expect(plan.applied).toEqual([])
      expect(plan.skipped).toHaveLength(2)
    })
  })

  it('refuses what the monitor request rules do not cover', async () => {
    await declare('refused.check.ts', `import { GrpcMonitor, SslMonitor, DnsMonitor } from 'checkly/constructs'
const dnsPort = 53
new GrpcMonitor('grpc', { name: 'Grpc', request: { url: 'grpc.example.com', port: 443, grpcConfig: {} } })
new GrpcMonitor('grpc2', { name: 'Grpc2', request: { url: 'grpc.example.com', port: 443, grpcConfig: {} } })
new SslMonitor('ssl', { name: 'Ssl', request: { hostname: 'example.com', sslConfig: { securityBaseline: { enabled: true } } } })
new DnsMonitor('dns', { name: 'Dns', request: { recordType: 'A', query: 'example.com', nameServer: 'ns1.example.com', port: dnsPort } })
`, () => {
      new GrpcMonitor('grpc', { name: 'Grpc', request: { url: 'grpc.example.com', port: 443, grpcConfig: {} } })
      new GrpcMonitor('grpc2', { name: 'Grpc2', request: { url: 'grpc.example.com', port: 443, grpcConfig: {} } })
      new SslMonitor('ssl', { name: 'Ssl', request: { hostname: 'example.com', sslConfig: { securityBaseline: { enabled: true } } } })
      new DnsMonitor('dns', { name: 'Dns', request: { recordType: 'A', query: 'example.com', nameServer: 'ns1.example.com', port: 53 } })
    })
    // The account blanks every gRPC metadata value, as its redaction table says.
    const metadataRedactions: DiffRedaction[] = [{ path: '/request/grpcConfig/metadata/*/value', kind: 'value' }]
    const plan = await planWriteBack({
      diff: [
        {
          type: 'check',
          logicalId: 'grpc',
          action: 'UPDATE',
          changes: [{ path: '/request/grpcConfig/metadata', origin: 'remote', secret: true }],
          before: { checkType: 'GRPC', name: 'Grpc', request: { url: 'grpc.example.com', port: 443, grpcConfig: { metadata: [{ key: 'k', value: '' }] } } },
          redactions: metadataRedactions,
        },
        {
          type: 'check',
          logicalId: 'grpc2',
          action: 'UPDATE',
          changes: [{ path: '/request/grpcConfig/metadata', origin: 'remote', before: [], after: [{ key: 'k', value: '' }] }],
          before: { checkType: 'GRPC', name: 'Grpc2', request: { url: 'grpc.example.com', port: 443, grpcConfig: { metadata: [{ key: 'k', value: '' }] } } },
          redactions: metadataRedactions,
        },
        {
          type: 'check',
          logicalId: 'ssl',
          action: 'UPDATE',
          changes: [
            { path: '/request/sslConfig/serverName', origin: 'remote', before: 'example.com', after: null },
            { path: '/request/sslConfig/securityBaseline/minTLSVersion/severity', origin: 'remote', before: 'fail', after: null },
          ],
          // The import format leaves out a cleared optional key.
          before: { checkType: 'SSL', name: 'Ssl', request: { sslConfig: { hostname: 'example.com', securityBaseline: { enabled: true } } } },
          redactions: [],
        },
        {
          type: 'check',
          logicalId: 'dns',
          action: 'UPDATE',
          changes: [
            { path: '/request/nameServer', origin: 'remote', before: 'ns1.example.com', after: 'ns2.example.com' },
            { path: '/request/port', origin: 'remote', before: 53, after: 5353 },
          ],
          before: { checkType: 'DNS', name: 'Dns', request: { recordType: 'A', query: 'example.com', nameServer: 'ns2.example.com', port: 5353 } },
          redactions: [],
        },
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check grpc /request/grpcConfig/metadata: a secret changed; Checkly does not return its value',
      'check grpc2 request.grpcConfig.metadata: contains a locked or secret value that Checkly does not return',
      'check ssl request.sslConfig.securityBaseline: Checkly reported two different current values',
      'check ssl request.sslConfig.serverName: Checkly has no value for request.sslConfig.serverName; edit the property by hand',
      'check dns request.nameServer: written together with request.port',
      'check dns request.port: request.port is the variable dnsPort, not a plain literal',
    ])
  })

  it('writes runtimeId on runtime checks and groups', async () => {
    await declare('runtime.check.ts', `import { ApiCheck, BrowserCheck, CheckGroup, TcpMonitor } from 'checkly/constructs'
new ApiCheck('api', { name: 'API', runtimeId: '2024.02', request: { url: 'https://example.com', method: 'GET' } })
new BrowserCheck('browser', { name: 'Browser', runtimeId: '2024.02', code: { content: '' } })
new CheckGroup('grp', { name: 'Group' })
new TcpMonitor('tcp', { name: 'Tcp', request: { hostname: 'example.com', port: 443 } })
`, () => {
      new ApiCheck('api', { name: 'API', runtimeId: '2024.02', request: { url: 'https://example.com', method: 'GET' } })
      new BrowserCheck('browser', { name: 'Browser', runtimeId: '2024.02', code: { content: '' } })
      new CheckGroup('grp', { name: 'Group' })
      new TcpMonitor('tcp', { name: 'Tcp', request: { hostname: 'example.com', port: 443 } })
    })
    const check = (logicalId: string, checkType: string, before: unknown, after: unknown): DiffEntry => ({
      type: 'check',
      logicalId,
      action: 'UPDATE',
      changes: [{ path: '/runtimeId', origin: 'remote', before, after }],
      before: { checkType, name: logicalId, runtimeId: after },
      redactions: [],
    })
    const plan = await planWriteBack({
      diff: [
        check('api', 'API', '2024.02', '2025.04'),
        {
          type: 'check-group',
          logicalId: 'grp',
          action: 'UPDATE',
          changes: [{ path: '/runtimeId', origin: 'remote', before: null, after: '2025.04' }],
          before: { name: 'Group', runtimeId: '2025.04' },
          redactions: [],
        },
        // A cleared runtime is a null the import format keeps.
        check('browser', 'BROWSER', '2024.02', null),
        check('tcp', 'TCP', null, '2025.04'),
      ],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check tcp /runtimeId: not a property this tool can update',
      'check browser runtimeId: Checkly has no value for runtimeId; edit the property by hand',
    ])
    expect(plan.applied.map(line => [line.logicalId, line.property, line.previous, line.rendered])).toEqual([
      ['api', 'runtimeId', '\'2024.02\'', '\'2025.04\''],
      ['grp', 'runtimeId', undefined, '\'2025.04\''],
    ])
  })

  it('writes the props of every alert channel type onto the construct, flat', async () => {
    await declare('channels.ts', `import {
  EmailAlertChannel, SlackAlertChannel, SlackAppAlertChannel, WebhookAlertChannel, OpsgenieAlertChannel,
  PagerdutyAlertChannel, SmsAlertChannel, PhoneCallAlertChannel, MSTeamsAlertChannel, TelegramAlertChannel,
  IncidentioAlertChannel, RootlyAlertChannel,
} from 'checkly/constructs'

new EmailAlertChannel('email', { address: 'a@b.c' })
new SlackAlertChannel('slack', { url: 'https://hooks.slack.com/x', channel: '#ops' })
new SlackAppAlertChannel('slackapp', { slackChannels: ['C1'] })
new WebhookAlertChannel('webhook', { name: 'Hook', url: 'https://example.com/hook', method: 'POST', headers: [{ key: 'k', value: 'v' }] })
new WebhookAlertChannel('webhook2', { name: 'Hook2', url: 'https://example.com/hook2' })
new OpsgenieAlertChannel('opsgenie', { name: 'Ops', apiKey: 'k', region: 'EU', priority: 'P1' })
new PagerdutyAlertChannel('pagerduty', { serviceKey: 'k', account: 'acc' })
new SmsAlertChannel('sms', { phoneNumber: '+1', name: 'Sms' })
new PhoneCallAlertChannel('call', { phoneNumber: '+1' })
new MSTeamsAlertChannel('teams', { name: 'Teams', url: 'https://example.com/teams' })
new TelegramAlertChannel('telegram', { name: 'Tg', chatId: '1', apiKey: 'k' })
new IncidentioAlertChannel('incidentio', { name: 'Inc', url: 'https://example.com/inc', apiKey: 'k' })
new RootlyAlertChannel('rootly', { name: 'Root', url: 'https://example.com/rootly', secret: 's' })
`, () => {
      new EmailAlertChannel('email', { address: 'a@b.c' })
      new SlackAlertChannel('slack', { url: 'https://hooks.slack.com/x', channel: '#ops' })
      new SlackAppAlertChannel('slackapp', { slackChannels: ['C1'] })
      new WebhookAlertChannel('webhook', { name: 'Hook', url: 'https://example.com/hook', method: 'POST', headers: [{ key: 'k', value: 'v' }] })
      new WebhookAlertChannel('webhook2', { name: 'Hook2', url: 'https://example.com/hook2' })
      new OpsgenieAlertChannel('opsgenie', { name: 'Ops', apiKey: 'k', region: 'EU', priority: 'P1' })
      new PagerdutyAlertChannel('pagerduty', { serviceKey: 'k', account: 'acc' })
      new SmsAlertChannel('sms', { phoneNumber: '+1', name: 'Sms' })
      new PhoneCallAlertChannel('call', { phoneNumber: '+1' })
      new MSTeamsAlertChannel('teams', { name: 'Teams', url: 'https://example.com/teams' })
      new TelegramAlertChannel('telegram', { name: 'Tg', chatId: '1', apiKey: 'k' })
      new IncidentioAlertChannel('incidentio', { name: 'Inc', url: 'https://example.com/inc', apiKey: 'k' })
      new RootlyAlertChannel('rootly', { name: 'Root', url: 'https://example.com/rootly', secret: 's' })
    })
    const channel = (logicalId: string, config: Record<string, unknown>, changes: DiffChange[], top = {}) =>
      entry('alert-channel', logicalId, { config, ...top }, changes, ALERT_CHANNEL_REDACTIONS)
    const plan = await planWriteBack({
      diff: [
        channel('email', { address: 'x@b.c' }, [
          remote('/config/address', 'a@b.c', 'x@b.c'), remote('/sendRecovery', true, false), remote('/type', 'EMAIL', 'SLACK'),
          remote('/sendErrorGroupResolved', null, true),
        ], { sendRecovery: false, sendErrorGroupResolved: true }),
        // A change at a credential arrives as a secret; the value is never in `before`.
        channel('slack', { url: '', channel: '#alerts' }, [
          remote('/config/channel', '#ops', '#alerts'), remote('/config/url', { $masked: 'same' }, { $masked: 'changed' }, true),
        ]),
        channel('slackapp', { slackChannels: ['C1', 'C2'] }, [remote('/config/slackChannels', ['C1'], ['C1', 'C2'])]),
        // A header list whose values are all secret is reported as a secret; a
        // list change that somehow is not still cannot be written from the
        // blanked values.
        channel('webhook', { url: '', method: 'PUT', headers: [{ key: 'k', value: '', locked: false }] }, [
          remote('/config/method', 'POST', 'PUT'), remote('/config/headers', undefined, undefined, true),
        ]),
        channel('webhook2', {
          url: '', name: 'Hook 2', headers: [{ key: 'k', value: '', locked: false }], errorTemplate: '{{ALERT_STATUS}}',
        }, [
          remote('/config/name', 'Hook2', 'Hook 2'), remote('/config/headers', [], [{ key: 'k', value: '' }]),
          remote('/config/errorTemplate', null, '{{ALERT_STATUS}}'),
        ]),
        channel('opsgenie', { apiKey: '', region: 'US' }, [
          remote('/config/region', 'EU', 'US'), remote('/config/apiKey', { $masked: 'same' }, { $masked: 'changed' }, true),
        ]),
        // A credential change the API did not flag is still refused: the
        // blanked value can never pass for the account's.
        channel('pagerduty', { account: 'acc2', serviceKey: '' }, [
          remote('/config/account', 'acc', 'acc2'), remote('/config/serviceKey', 'a', 'b'),
        ]),
        channel('sms', { number: '+2' }, [remote('/config/number', '+1', '+2'), remote('/sendErrorGroupCreated', null, true)]),
        channel('call', { number: '+2', name: 'Call' }, [remote('/config/number', '+1', '+2'), remote('/config/name', null, 'Call')]),
        channel('teams', { url: '', template: '{"x":1}', method: 'GET', webhookType: 'WEBHOOK_MSTEAMS' }, [
          remote('/config/template', '{}', '{"x":1}'), remote('/config/method', 'POST', 'GET'),
          remote('/config/webhookType', 'WEBHOOK_MSTEAMS', 'WEBHOOK_TELEGRAM'),
          remote('/config/errorTemplate', null, '{}'),
        ]),
        channel('telegram', { url: '', name: 'Telegram', template: 'chat_id=2' }, [
          remote('/config/name', 'Tg', 'Telegram'), remote('/config/template', 'chat_id=1', 'chat_id=2'),
          remote('/config/errorTemplate', null, '{}'),
        ]),
        channel('incidentio', { url: '', template: '{"y":2}', headers: [{ key: 'authorization', value: '', locked: false }] }, [
          remote('/config/template', '{}', '{"y":2}'), remote('/config/headers', [], [{ key: 'authorization', value: '' }]),
          remote('/config/errorTemplate', null, '{}'),
        ]),
        channel('rootly', { url: '', template: '{"z":3}', headers: [{ key: 'secret', value: '', locked: false }] }, [
          remote('/config/template', '{}', '{"z":3}'), remote('/config/headers', [], [{ key: 'secret', value: '' }]),
          remote('/config/errorTemplate', null, '{}'),
        ]),
      ],
      project,
      cwd: dir,
    })
    // The typed webhook channels have no Errors template prop.
    const errorTemplateRefusal = 'Checkly never sends it for this integration; the deploy clears it.'
      + ' For resolved-error notifications, set sendErrorGroupResolved'
    expect(plan.skipped.map(describeSkip)).toEqual([
      'alert-channel email /type: the channel type is the construct\'s class; change the class by hand',
      'alert-channel slack /config/url: a secret changed; Checkly does not return its value',
      'alert-channel webhook /config/headers: a secret changed; Checkly does not return its value',
      'alert-channel webhook2 headers: contains a locked or secret value that Checkly does not return',
      'alert-channel opsgenie /config/apiKey: a secret changed; Checkly does not return its value',
      'alert-channel pagerduty serviceKey: contains a locked or secret value that Checkly does not return',
      'alert-channel sms /sendErrorGroupCreated: this alert channel type does not receive Errors notifications',
      'alert-channel teams /config/method: fixed by the construct; it cannot be changed in the code',
      'alert-channel teams /config/webhookType: fixed by the construct; it cannot be changed in the code',
      `alert-channel teams /config/errorTemplate: ${errorTemplateRefusal}`,
      'alert-channel telegram /config/template: built from chatId, messageThreadId and payload; edit them by hand',
      `alert-channel telegram /config/errorTemplate: ${errorTemplateRefusal}`,
      'alert-channel incidentio /config/headers: built from apiKey; edit it by hand',
      `alert-channel incidentio /config/errorTemplate: ${errorTemplateRefusal}`,
      'alert-channel rootly /config/headers: built from secret; edit it by hand',
      `alert-channel rootly /config/errorTemplate: ${errorTemplateRefusal}`,
    ])
    expect(plan.applied.map(line => [line.logicalId, line.property, line.previous, line.rendered])).toEqual([
      ['email', 'address', '\'a@b.c\'', '\'x@b.c\''],
      ['email', 'sendRecovery', undefined, 'false'],
      ['email', 'sendErrorResolved', undefined, 'true'],
      ['slack', 'channel', '\'#ops\'', '\'#alerts\''],
      ['slackapp', 'slackChannels', '[\'C1\']', '[\'C1\', \'C2\']'],
      ['webhook', 'method', '\'POST\'', '\'PUT\''],
      ['webhook2', 'name', '\'Hook2\'', '\'Hook 2\''],
      ['webhook2', 'errorTemplate', undefined, '\'{{ALERT_STATUS}}\''],
      ['opsgenie', 'region', '\'EU\'', '\'US\''],
      ['pagerduty', 'account', '\'acc\'', '\'acc2\''],
      ['sms', 'phoneNumber', '\'+1\'', '\'+2\''],
      ['call', 'phoneNumber', '\'+1\'', '\'+2\''],
      ['call', 'name', undefined, '\'Call\''],
      ['teams', 'payload', undefined, '\'{"x":1}\''],
      ['telegram', 'name', '\'Tg\'', '\'Telegram\''],
      ['incidentio', 'payload', undefined, '\'{"y":2}\''],
      ['rootly', 'payload', undefined, '\'{"z":3}\''],
    ])
    const text = plan.files[0].text
    expect(text).toContain('new SmsAlertChannel(\'sms\', { phoneNumber: \'+2\', name: \'Sms\' })')
    expect(text).toContain('new PhoneCallAlertChannel(\'call\', { phoneNumber: \'+2\', name: \'Call\' })')
    expect(text).toContain('new EmailAlertChannel(\'email\', { address: \'x@b.c\', sendRecovery: false, sendErrorResolved: true })')
  })

  it('writes an Errors flag under its new name, and under its first name where the code sets that one', async () => {
    await declare('errors-flags.ts', `import { EmailAlertChannel } from 'checkly/constructs'

new EmailAlertChannel('fresh', { address: 'a@b.c' })
new EmailAlertChannel('first', { address: 'a@b.c', sendErrorGroupCreated: true })
`, () => {
      new EmailAlertChannel('fresh', { address: 'a@b.c' })
      new EmailAlertChannel('first', { address: 'a@b.c', sendErrorGroupCreated: true })
    })
    const channel = (logicalId: string, changes: DiffChange[], top = {}) =>
      entry('alert-channel', logicalId, { config: { address: 'a@b.c' }, ...top }, changes, ALERT_CHANNEL_REDACTIONS)
    const plan = await planWriteBack({
      diff: [
        channel('fresh', [remote('/sendErrorGroupCreated', null, false)], { sendErrorGroupCreated: false }),
        channel('first', [remote('/sendErrorGroupCreated', true, false)], { sendErrorGroupCreated: false }),
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied.map(line => [line.logicalId, line.property, line.rendered])).toEqual([
      ['fresh', 'sendErrorCreated', 'false'],
      ['first', 'sendErrorGroupCreated', 'false'],
    ])
    expect(plan.skipped).toEqual([])
    expect(plan.files[0].text).toContain('new EmailAlertChannel(\'fresh\', { address: \'a@b.c\', sendErrorCreated: false })')
    expect(plan.files[0].text).toContain('new EmailAlertChannel(\'first\', { address: \'a@b.c\', sendErrorGroupCreated: false })')
  })

  it('writes private locations, dashboards, maintenance windows and status pages', async () => {
    await declare('resources.ts', `import { PrivateLocation, Dashboard, MaintenanceWindow } from 'checkly/constructs'

const unit = 'DAY'
new PrivateLocation('pl', { name: 'PL', slugName: 'pl' })
new Dashboard('dash', { customUrl: 'dash', tags: ['a'], refreshRate: 60, customCSS: { content: 'a {}' } })
new MaintenanceWindow('mw', { name: 'MW', tags: ['a'], startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z'), repeatInterval: 1, repeatUnit: 'DAY' })
new MaintenanceWindow('mw2', { name: 'MW2', tags: ['a'], startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z'), repeatInterval: 1, repeatUnit: unit })
new MaintenanceWindow('mw3', { name: 'MW3', tags: ['a'], startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z'), repeatInterval: 1, repeatUnit: 'WEEK' })
new MaintenanceWindow('mw4', { name: 'MW4', tags: ['a'], startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z'), repeatInterval: 1, repeatUnit: 'DAY' })
new MaintenanceWindow('mw5', { name: 'MW5', tags: ['a'], startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z'), repeatInterval: 1, repeatUnit: 'DAY', repeatEndsAt: new Date('2026-03-01T00:00:00.000Z') })
new PrivateLocation('pl2', { name: 'PL2', slugName: 'pl2', proxyUrl: 'http://proxy' })
`, () => {
      const dates = { startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z') }
      new PrivateLocation('pl', { name: 'PL', slugName: 'pl' })
      new Dashboard('dash', { customUrl: 'dash', tags: ['a'], refreshRate: 60, customCSS: { content: 'a {}' } })
      new MaintenanceWindow('mw', { name: 'MW', tags: ['a'], ...dates, repeatInterval: 1, repeatUnit: 'DAY' })
      new MaintenanceWindow('mw2', { name: 'MW2', tags: ['a'], ...dates, repeatInterval: 1, repeatUnit: 'DAY' })
      new MaintenanceWindow('mw3', { name: 'MW3', tags: ['a'], ...dates, repeatInterval: 1, repeatUnit: 'WEEK' })
      new MaintenanceWindow('mw4', { name: 'MW4', tags: ['a'], ...dates, repeatInterval: 1, repeatUnit: 'DAY' })
      new MaintenanceWindow('mw5', {
        name: 'MW5', tags: ['a'], ...dates, repeatInterval: 1, repeatUnit: 'DAY', repeatEndsAt: new Date('2026-03-01T00:00:00.000Z'),
      })
      new PrivateLocation('pl2', { name: 'PL2', slugName: 'pl2', proxyUrl: 'http://proxy' })
    })
    await declare('pages.ts', `import {
  StatusPage, StatusPageService, StatusPageV3, StatusPageV3Component, StatusPageV3AutomationRule,
} from 'checkly/constructs'

const service = new StatusPageService('svc', { name: 'Svc' })
new StatusPage('v2', { name: 'V2', url: 'v2', cards: [{ name: 'Card', services: [service] }] })
const page = new StatusPageV3('v3', { name: 'V3', url: 'v3', themeColors: { light: { bodyBackgroundColor: '#fff' } } })
const component = new StatusPageV3Component('comp', { statusPage: page, name: 'Comp', displayOrder: 1 })
new StatusPageV3AutomationRule('rule', {
  statusPage: page, name: 'Rule', firstUpdate: 'a', lastUpdate: 'b', tags: ['t'], coolDownMinutes: 5,
  components: [{ component, targetImpact: 'MAJOR_OUTAGE' }],
})
`, () => {
      const service = new StatusPageService('svc', { name: 'Svc' })
      new StatusPage('v2', { name: 'V2', url: 'v2', cards: [{ name: 'Card', services: [service] }] })
      const page = new StatusPageV3('v3', { name: 'V3', url: 'v3', themeColors: { light: { bodyBackgroundColor: '#fff' } } })
      const component = new StatusPageV3Component('comp', { statusPage: page, name: 'Comp', displayOrder: 1 })
      new StatusPageV3AutomationRule('rule', {
        statusPage: page, name: 'Rule', firstUpdate: 'a', lastUpdate: 'b', tags: ['t'], coolDownMinutes: 5,
        components: [{ component, targetImpact: 'MAJOR_OUTAGE' }],
      })
    })
    const plan = await planWriteBack({
      diff: [
        entry('private-location', 'pl', { name: 'PL 2', proxyUrl: '' }, [
          remote('/name', 'PL', 'PL 2'), remote('/proxyUrl', { $masked: 'same' }, { $masked: 'changed' }, true),
        ], [{ path: '/proxyUrl', kind: 'value' }]),
        entry('private-location', 'pl2', { proxyUrl: '' }, [remote('/proxyUrl', 'a', 'b')], [{ path: '/proxyUrl', kind: 'value' }]),
        // A repeat setting the code changed, or one the account holds no
        // value for, keeps the other from being written alone.
        entry('maintenance-window', 'mw3', { repeatInterval: 2, repeatUnit: 'WEEK' }, [
          remote('/repeatInterval', 1, 2), { path: '/repeatUnit', origin: 'code', before: 'DAY', after: 'WEEK' },
        ]),
        entry('maintenance-window', 'mw4', { repeatInterval: 2, repeatUnit: 'WEEK' }, [
          remote('/repeatInterval', 1, 2), remote('/repeatUnit', 'DAY', 'MONTH'),
        ]),
        // An end date the account cleared is a null the writer refuses, which takes the interval with it.
        entry('maintenance-window', 'mw5', { repeatInterval: 2, repeatEndsAt: null }, [
          remote('/repeatInterval', 1, 2), remote('/repeatEndsAt', '2026-03-01T00:00:00.000Z', null),
        ]),
        entry('dashboard', 'dash', { tags: ['a', 'b'], refreshRate: 300, customCSS: 'b {}' }, [
          { path: '/tags/x', origin: 'remote', after: 'b' }, remote('/refreshRate', 60, 300), remote('/customCSS', 'a {}', 'b {}'),
        ]),
        entry('maintenance-window', 'mw', {
          startsAt: '2026-02-01T00:00:00.000Z', repeatInterval: 2, repeatUnit: 'WEEK', repeatEndsAt: '2026-03-01T00:00:00.000Z',
        }, [
          remote('/startsAt', '2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z'),
          remote('/repeatInterval', 1, 2), remote('/repeatUnit', 'DAY', 'WEEK'),
          remote('/repeatEndsAt', null, '2026-03-01T00:00:00.000Z'),
        ]),
        entry('maintenance-window', 'mw2', { repeatInterval: 2, repeatUnit: 'WEEK' }, [
          remote('/repeatInterval', 1, 2), remote('/repeatUnit', 'DAY', 'WEEK'),
        ]),
        entry('status-page', 'v2', {
          name: 'V2 renamed', logoDark: 'https://example.com/dark.png', cards: [{ name: 'Card 2' }],
        }, [
          remote('/name', 'V2', 'V2 renamed'), remote('/logoDark', null, 'https://example.com/dark.png'),
          remote('/cards/0/name', 'Card', 'Card 2'),
        ]),
        entry('status-page', 'v3', {
          version: 3, themeColors: { light: { bodyBackgroundColor: '#000' }, dark: { bodyBackgroundColor: '#111' } },
        }, [
          remote('/themeColors/light/bodyBackgroundColor', '#fff', '#000'),
          remote('/themeColors/dark/bodyBackgroundColor', null, '#111'), remote('/version', 2, 3),
        ]),
        entry('status-page-service', 'svc', { name: 'Service' }, [remote('/name', 'Svc', 'Service')]),
        entry('status-page-component', 'comp', { configuration: { showHistoricalData: false } }, [
          remote('/configuration/showHistoricalData', true, false),
        ]),
        entry('status-page-automation-rule', 'rule', { coolDownWindowMinutes: 10, tags: ['t', 'u'] }, [
          remote('/coolDownWindowMinutes', 5, 10), { path: '/tags/x', origin: 'remote', after: 'u' },
        ]),
      ],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([
      'private-location pl /proxyUrl: a secret changed; Checkly does not return its value',
      'private-location pl2 proxyUrl: contains a locked or secret value that Checkly does not return',
      'maintenance-window mw3 repeatInterval: your code also changed it since the last deploy; merge by hand',
      'maintenance-window mw4 repeatUnit: Checkly reported two different current values',
      'maintenance-window mw4 repeatInterval: written together with repeatUnit',
      'dashboard dash /customCSS: a stylesheet, not a property; edit the file or the content by hand',
      'status-page v2 /cards/0/name: cards hold status page services; edit them by hand',
      'status-page v3 /version: fixed by the construct; it cannot be changed in the code',
      'maintenance-window mw5 repeatInterval: written together with repeatEndsAt',
      'maintenance-window mw5 repeatEndsAt: Checkly has no value for repeatEndsAt; edit the property by hand',
      'maintenance-window mw2 repeatInterval: written together with repeatUnit',
      'maintenance-window mw2 repeatUnit: repeatUnit is the variable unit, not a plain literal',
      'status-page v3 themeColors.dark.bodyBackgroundColor: themeColors.dark is not set in the code',
    ])
    expect(plan.applied.map(line => [line.logicalId, line.property, line.previous, line.rendered])).toEqual([
      ['pl', 'name', '\'PL\'', '\'PL 2\''],
      ['dash', 'tags', '[\'a\']', '[\'a\', \'b\']'],
      ['dash', 'refreshRate', '60', '300'],
      ['mw', 'startsAt', 'new Date(\'2026-01-01T00:00:00.000Z\')', 'new Date(\'2026-02-01T00:00:00.000Z\')'],
      ['mw', 'repeatInterval', '1', '2'],
      ['mw', 'repeatUnit', '\'DAY\'', '\'WEEK\''],
      ['mw', 'repeatEndsAt', undefined, 'new Date(\'2026-03-01T00:00:00.000Z\')'],
      ['v2', 'name', '\'V2\'', '\'V2 renamed\''],
      ['v2', 'logoDark', undefined, '\'https://example.com/dark.png\''],
      ['v3', 'themeColors.light.bodyBackgroundColor', '\'#fff\'', '\'#000\''],
      ['svc', 'name', '\'Svc\'', '\'Service\''],
      ['comp', 'showHistoricalData', undefined, 'false'],
      ['rule', 'coolDownMinutes', '5', '10'],
      ['rule', 'tags', '[\'t\']', '[\'t\', \'u\']'],
    ])
  })

  it('writes a maintenance window\'s timezone and its pause and silence scope', async () => {
    const dates = `startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z')`
    await declare('mw.ts', `import { MaintenanceWindow } from 'checkly/constructs'

new MaintenanceWindow('mw', { name: 'MW', tags: ['a'], ${dates} })
new MaintenanceWindow('reset', { name: 'Reset', tags: ['a'], timezone: 'Europe/Berlin', ${dates} })
`, () => {
      const dates = { startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z') }
      new MaintenanceWindow('mw', { name: 'MW', tags: ['a'], ...dates })
      new MaintenanceWindow('reset', { name: 'Reset', tags: ['a'], timezone: 'Europe/Berlin', ...dates })
    })
    const plan = await planWriteBack({
      diff: [
        entry('maintenance-window', 'mw', {
          tags: ['a'], timezone: 'America/New_York', pauseAllChecks: true, silenceAlertsTags: ['b'], silenceAllAlerts: true,
        }, [
          remote('/timezone', null, 'America/New_York'), remote('/pauseAllChecks', false, true),
          { path: '/silenceAlertsTags/x', origin: 'remote', after: 'b' }, remote('/silenceAllAlerts', false, true),
        ]),
        // A timezone reset in Checkly leaves no value to write.
        entry('maintenance-window', 'reset', { timezone: null }, [remote('/timezone', 'Europe/Berlin', null)]),
      ],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([
      'maintenance-window reset timezone: Checkly has no value for timezone; edit the property by hand',
    ])
    expect(plan.applied.map(line => [line.logicalId, line.property, line.previous, line.rendered])).toEqual([
      ['mw', 'timezone', undefined, '\'America/New_York\''],
      ['mw', 'pauseAllChecks', undefined, 'true'],
      ['mw', 'silenceAlertsTags', undefined, '[\'b\']'],
      ['mw', 'silenceAllAlerts', undefined, 'true'],
    ])
  })

  it('writes a maintenance window\'s description, but not one cleared in Checkly', async () => {
    const dates = `startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z')`
    await declare('mw.ts', `import { MaintenanceWindow } from 'checkly/constructs'

new MaintenanceWindow('mw', { name: 'MW', tags: ['a'], ${dates} })
new MaintenanceWindow('cleared', { name: 'Cleared', description: 'Old', tags: ['a'], ${dates} })
`, () => {
      const dates = { startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z') }
      new MaintenanceWindow('mw', { name: 'MW', tags: ['a'], ...dates })
      new MaintenanceWindow('cleared', { name: 'Cleared', description: 'Old', tags: ['a'], ...dates })
    })
    const plan = await planWriteBack({
      diff: [
        entry('maintenance-window', 'mw', { description: 'Upgrade the database' }, [
          remote('/description', null, 'Upgrade the database'),
        ]),
        entry('maintenance-window', 'cleared', { description: null }, [remote('/description', 'Old', null)]),
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied.map(line => [line.logicalId, line.property, line.previous, line.rendered])).toEqual([
      ['mw', 'description', undefined, '\'Upgrade the database\''],
    ])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'maintenance-window cleared description: Checkly has no value for description; edit the property by hand',
    ])
  })

  it('writes a maintenance window\'s cron expression, but not a switch between a cron expression and an interval', async () => {
    const dates = `startsAt: new Date('2026-01-03T22:00:00.000Z'), endsAt: new Date('2026-01-03T23:00:00.000Z')`
    await declare('mw.ts', `import { MaintenanceWindow } from 'checkly/constructs'

new MaintenanceWindow('cron', { name: 'Cron', tags: ['a'], ${dates}, repeatCron: '0 22 * * 6' })
new MaintenanceWindow('interval', { name: 'Interval', tags: ['a'], ${dates}, repeatInterval: 1, repeatUnit: 'WEEK' })
`, () => {
      const dates = { startsAt: new Date('2026-01-03T22:00:00.000Z'), endsAt: new Date('2026-01-03T23:00:00.000Z') }
      new MaintenanceWindow('cron', { name: 'Cron', tags: ['a'], ...dates, repeatCron: '0 22 * * 6' })
      new MaintenanceWindow('interval', { name: 'Interval', tags: ['a'], ...dates, repeatInterval: 1, repeatUnit: 'WEEK' })
    })
    const plan = await planWriteBack({
      diff: [
        entry('maintenance-window', 'cron', { repeatCron: '0 22 1 * *' }, [remote('/repeatCron', '0 22 * * 6', '0 22 1 * *')]),
        entry('maintenance-window', 'interval', { repeatInterval: null, repeatUnit: null, repeatCron: '0 22 * * 6' }, [
          remote('/repeatInterval', 1, null), remote('/repeatUnit', 'WEEK', null), remote('/repeatCron', null, '0 22 * * 6'),
        ]),
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied.map(line => [line.logicalId, line.property, line.previous, line.rendered])).toEqual([
      ['cron', 'repeatCron', '\'0 22 * * 6\'', '\'0 22 1 * *\''],
    ])
    expect(plan.skipped.map(skip => skip.logicalId)).toEqual(['interval', 'interval', 'interval'])
  })

  it('accepts a leaf that became a subtree, but not an object the account no longer holds', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    const header = { key: 'x', value: '1', locked: false }
    const plan = await planWriteBack({
      diff: [apiEntry({
        // The account says the header is gone, `before` still holds it: the two disagree.
        changes: [{ path: '/request/headers/0', origin: 'remote', before: header }],
        before: { ...apiEntry().before, request: { url: 'https://example.com', method: 'GET', headers: [header] } },
      })],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual(['check api request.headers: Checkly reported two different current values'])
  })

  it('reports nothing for a change the code already holds', async () => {
    // The code moved to the same value Checkly holds (origin 'both'): there
    // is nothing to write and nothing to edit by hand.
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    const plan = await planWriteBack({
      diff: [apiEntry({
        before: { ...apiEntry().before, name: 'API' },
        changes: [{ path: '/name', origin: 'both', before: 'Old', after: 'API', remote: { before: 'Old', after: 'API' } }],
      })],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([])
    expect(plan.files).toEqual([])
  })

  it('edits the constructs it can find in a file and skips the one it cannot', async () => {
    await declare('api.check.ts', `import { ApiCheck } from 'checkly/constructs'
const opts = { name: 'Other' }
new ApiCheck('api', { name: 'API' })
new ApiCheck('other', opts)
`, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
      new ApiCheck('other', { name: 'Other', request: { url: 'https://example.com', method: 'GET' } })
    })
    const plan = await planWriteBack({
      diff: [
        apiEntry(),
        apiEntry({ logicalId: 'other', before: { checkType: 'API', name: 'Other renamed' }, changes: [{ path: '/name', origin: 'remote', before: 'Other', after: 'Other renamed' }] }),
      ],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual(['check other: api.check.ts: its options are not a plain object literal'])
    expect(plan.applied.map(line => line.logicalId)).toEqual(['api'])
    expect(plan.files[0].text).toContain('new ApiCheck(\'api\', { name: \'API renamed\' })')
  })

  it('discards a whole file when an edit does not read back, even after another construct was edited', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
      new ApiCheck('other', { name: 'Other', request: { url: 'https://example.com/other', method: 'GET' } })
    })
    // The first construct reads back; the second's read-back is made to lie.
    vi.mocked(literalEdit.evaluateLiteral).mockImplementationOnce(node => literalEdit.evaluateLiteral(node))
      .mockImplementationOnce(() => 'something else')
    const plan = await planWriteBack({
      diff: [
        apiEntry(),
        apiEntry({ logicalId: 'other', before: { checkType: 'API', name: 'Other renamed' }, changes: [{ path: '/name', origin: 'remote', before: 'Other', after: 'Other renamed' }] }),
      ],
      project,
      cwd: dir,
    })
    expect(plan.files).toEqual([])
    expect(plan.applied).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check api: api.check.ts: the edited file did not read back as expected at name',
      'check other: api.check.ts: the edited file did not read back as expected at name',
    ])
  })

  it('reports a construct whose call it cannot find or edit, and leaves the file alone', async () => {
    await declare('api.check.ts', `import { ApiCheck } from 'checkly'\nconst opts = { name: 'API' }\nnew ApiCheck('api', opts)\n`, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    const plan = await planWriteBack({ diff: [apiEntry()], project, cwd: dir })
    expect(plan.files).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual(['check api: api.check.ts: its options are not a plain object literal'])
  })

  it('reports a file it cannot read', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    await fs.rm(path.join(dir, 'api.check.ts'))
    const plan = await planWriteBack({ diff: [apiEntry()], project, cwd: dir })
    expect(plan.skipped.map(describeSkip))
      .toEqual([expect.stringMatching(/^check api: could not read api\.check\.ts: ENOENT/)])
  })
})

describe('the incident trigger', () => {
  const TRIGGER_SOURCE = `import { ApiCheck, StatusPageService } from 'checkly/constructs'

const service = new StatusPageService('service', { name: 'Service' })
const trigger = {
  service,
  severity: 'MINOR',
  name: 'Shared',
  description: 'Shared trigger',
  notifySubscribers: false,
} as const

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },
  triggerIncident: {
    service,
    severity: 'MINOR',
    name: 'Login is down',
    description: 'The login check is failing',
    notifySubscribers: false,
  },
})

new ApiCheck('by-id', {
  name: 'By ID',
  request: { url: 'https://example.com', method: 'GET' },
  triggerIncident: {
    service: StatusPageService.fromId('svc-1'),
    severity: 'MINOR',
    name: 'Login is down',
    description: 'The login check is failing',
    notifySubscribers: false,
  },
})

new ApiCheck('shared', {
  name: 'Shared',
  request: { url: 'https://example.com', method: 'GET' },
  triggerIncident: trigger,
})

new ApiCheck('none', {
  name: 'None',
  request: { url: 'https://example.com', method: 'GET' },
})
`
  const deployed = {
    serviceId: 'svc-1',
    severity: 'MINOR',
    name: 'Login is down',
    description: 'The login check is failing',
    notifySubscribers: false,
  }
  const request = { url: 'https://example.com', method: 'GET' }

  beforeEach(async () => {
    await declare('trigger.check.ts', TRIGGER_SOURCE, () => {
      const service = new StatusPageService('service', { name: 'Service' })
      const trigger = { ...deployed, service, severity: 'MINOR' as const }
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' }, triggerIncident: trigger })
      new ApiCheck('by-id', {
        name: 'By ID',
        request: { url: 'https://example.com', method: 'GET' },
        triggerIncident: { ...trigger, service: StatusPageService.fromId('svc-1') },
      })
      new ApiCheck('shared', { name: 'Shared', request: { url: 'https://example.com', method: 'GET' }, triggerIncident: trigger })
      new ApiCheck('none', { name: 'None', request: { url: 'https://example.com', method: 'GET' } })
    })
  })

  const check = (logicalId: string, before: Record<string, unknown>, changes: DiffChange[]): DiffEntry =>
    entry('check', logicalId, { checkType: 'API', name: logicalId, request, ...before }, changes)

  it('writes each setting and the service, whatever spells it', async () => {
    const changed = {
      ...deployed, serviceId: 'svc-2', severity: 'CRITICAL', name: 'Login is broken', description: 'Nobody can log in',
      notifySubscribers: true,
    }
    const changes = [
      // A service of the account the project does not declare.
      remote('/triggerIncident/serviceId', { $ref: 'service' }, { $id: 'svc-2' }),
      remote('/triggerIncident/severity', 'MINOR', 'CRITICAL'),
      remote('/triggerIncident/name', 'Login is down', 'Login is broken'),
      remote('/triggerIncident/description', 'The login check is failing', 'Nobody can log in'),
      remote('/triggerIncident/notifySubscribers', false, true),
    ]
    const plan = await planWriteBack({
      diff: [check('api', { triggerIncident: changed }, changes), check('by-id', { triggerIncident: changed }, changes)],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([])
    const leaves = [
      ['triggerIncident.severity', '\'MINOR\'', '\'CRITICAL\''],
      ['triggerIncident.name', '\'Login is down\'', '\'Login is broken\''],
      ['triggerIncident.description', '\'The login check is failing\'', '\'Nobody can log in\''],
      ['triggerIncident.notifySubscribers', 'false', 'true'],
    ]
    expect(plan.applied.map(line => [line.logicalId, line.property, line.previous, line.rendered])).toEqual([
      ['api', 'triggerIncident.service', 'service', 'StatusPageService.fromId(\'svc-2\')'],
      ...leaves.map(leaf => ['api', ...leaf]),
      ['by-id', 'triggerIncident.service', 'StatusPageService.fromId(\'svc-1\')', 'StatusPageService.fromId(\'svc-2\')'],
      ...leaves.map(leaf => ['by-id', ...leaf]),
    ])
    const written = plan.files[0].text
    expect(written).toContain(`  triggerIncident: {
    service: StatusPageService.fromId('svc-2'),
    severity: 'CRITICAL',
    name: 'Login is broken',
    description: 'Nobody can log in',
    notifySubscribers: true,
  },`)
    expect(written).not.toContain('svc-1')
  })

  it('refuses a setting the code also changed, and writes one both sides changed', async () => {
    const plan = await planWriteBack({
      diff: [check('api', { triggerIncident: { ...deployed, severity: 'MAJOR', name: 'Login is broken' } }, [
        { path: '/triggerIncident/severity', origin: 'code', before: 'MEDIUM', after: 'MINOR' },
        remote('/triggerIncident/severity', 'MEDIUM', 'MAJOR'),
        {
          path: '/triggerIncident/name', origin: 'both', before: 'Old',
          remote: { before: 'Old', after: 'Login is broken' },
        },
      ])],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check api triggerIncident.severity: your code also changed it since the last deploy; merge by hand',
    ])
    expect(plan.applied.map(line => [line.property, line.rendered, line.replacesLocalEdit])).toEqual([
      ['triggerIncident.name', '\'Login is broken\'', true],
    ])
  })

  it('refuses a setting of a trigger the code does not spell as an object literal', async () => {
    const plan = await planWriteBack({
      diff: [check('shared', { triggerIncident: { ...deployed, severity: 'MAJOR' } }, [
        remote('/triggerIncident/severity', 'MINOR', 'MAJOR'),
      ])],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check shared triggerIncident.severity: triggerIncident is the variable trigger, not an object literal',
    ])
  })

  it('refuses a trigger added or removed in Checkly once, not per setting', async () => {
    const leaves = Object.entries(deployed).map(([key, value]) => key === 'serviceId' ? { $ref: 'service' } : value)
    const keys = Object.keys(deployed)
    const plan = await planWriteBack({
      diff: [
        check('none', { triggerIncident: deployed }, keys.map((key, i) =>
          ({ path: `/triggerIncident/${key}`, origin: 'remote', after: leaves[i] }))),
        check('api', {}, keys.map((key, i) => ({ path: `/triggerIncident/${key}`, origin: 'remote', before: leaves[i] }))),
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    expect(plan.files).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check none triggerIncident: the incident trigger was added in Checkly and needs a status page service; add it by hand',
      'check api triggerIncident: the incident trigger was removed in Checkly; remove triggerIncident from the code by hand',
    ])
  })

  it('refuses a trigger added from null, and a boolean trigger, as a whole', async () => {
    const plan = await planWriteBack({
      diff: [
        // A root reported as null on one side is the trigger appearing, not the legacy boolean.
        check('none', { triggerIncident: deployed }, [
          { path: '/triggerIncident', origin: 'remote', before: null },
          { path: '/triggerIncident/severity', origin: 'remote', after: 'MINOR' },
          { path: '/triggerIncident/name', origin: 'remote', after: 'Login is down' },
        ]),
        check('api', { triggerIncident: true }, [remote('/triggerIncident/severity', 'MINOR', 'MAJOR')]),
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check none triggerIncident: the incident trigger was added in Checkly and needs a status page service; add it by hand',
      'check api triggerIncident: Checkly did not report the incident trigger\'s settings; edit it by hand',
    ])
  })

  it('handles each setting on its own when the code added the trigger too', async () => {
    // Both sides added a trigger since the last deploy: not one Checkly alone
    // added, so the settings are written like any change both sides made.
    const plan = await planWriteBack({
      diff: [check('api', { triggerIncident: { ...deployed, severity: 'MAJOR' } }, [
        // The root, null before, is only the trigger appearing.
        { path: '/triggerIncident', origin: 'both', before: null, remote: { before: null } },
        { path: '/triggerIncident/serviceId', origin: 'both', after: { $ref: 'service' }, remote: { after: { $ref: 'service' } } },
        { path: '/triggerIncident/severity', origin: 'both', after: 'MINOR', remote: { after: 'MAJOR' } },
      ]), { ...entry('status-page-service', 'service', {}, []), physicalId: 'svc-1' }],
      project,
      cwd: dir,
    })
    // The service is the one the code names already.
    expect(plan.skipped.map(describeSkip)).toEqual([])
    expect(plan.applied.map(line => [line.property, line.rendered, line.replacesLocalEdit])).toEqual([
      ['triggerIncident.severity', '\'MAJOR\'', true],
    ])
  })

  it('refuses a trigger removed in Checkly once, even when the code edited one of its settings', async () => {
    const plan = await planWriteBack({
      diff: [check('api', {}, [
        ...Object.entries(deployed).filter(([key]) => key !== 'severity').map(([key, value]): DiffChange =>
          ({ path: `/triggerIncident/${key}`, origin: 'remote', before: key === 'serviceId' ? { $ref: 'service' } : value })),
        { path: '/triggerIncident/severity', origin: 'both', before: 'MEDIUM', after: 'MINOR', remote: { before: 'MEDIUM' } },
      ])],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check api triggerIncident: the incident trigger was removed in Checkly; remove triggerIncident from the code by hand',
    ])
  })

  it('refuses a setting both sides changed when Checkly did not report its own value', async () => {
    const plan = await planWriteBack({
      diff: [check('api', { triggerIncident: { ...deployed, severity: 'MAJOR' } }, [
        { path: '/triggerIncident/severity', origin: 'both', before: 'MINOR', after: 'MEDIUM' },
      ])],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check api triggerIncident.severity: Checkly did not report the value it holds',
    ])
  })
})

describe('applyWriteBack', () => {
  it('keeps the file mode and writes through a symlink to its target', async () => {
    const real = path.join(dir, 'real.ts')
    // Group-writable: a bit the usual umask would clear on a fresh file. What
    // the platform actually stored is what must survive; on Windows, which
    // keeps no group bits, this only checks the mode is unchanged.
    await fs.writeFile(real, 'old')
    await fs.chmod(real, 0o664)
    const mode = (await fs.stat(real)).mode & 0o777
    const link = path.join(dir, 'link.ts')
    await fs.symlink(real, link)
    await applyWriteBack({ files: [{ path: link, text: 'new', original: 'old' }], applied: [], skipped: [] })
    expect(await fs.readFile(real, 'utf8')).toBe('new')
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true)
    expect((await fs.stat(real)).mode & 0o777).toBe(mode)
    expect(await fs.readdir(dir)).toEqual(['link.ts', 'real.ts'])
  })

  it('refuses a file that changed since the plan was made', async () => {
    const file = path.join(dir, 'a.ts')
    await fs.writeFile(file, 'edited meanwhile', 'utf8')
    await expect(applyWriteBack({ files: [{ path: file, text: 'new', original: 'old' }], applied: [], skipped: [] }))
      .rejects.toThrow(/the file changed since the plan was made/)
    expect(await fs.readFile(file, 'utf8')).toBe('edited meanwhile')
  })

  it('says no file changed when the first write fails', async () => {
    const bad = path.join(dir, 'missing', 'bad.ts')
    await expect(applyWriteBack({ files: [{ path: bad, text: 'x', original: '' }], applied: [], skipped: [] }))
      .rejects.toThrow(/No file was changed\.$/)
  })

  it('names the files already written when a later one fails', async () => {
    const good = path.join(dir, 'good.ts')
    await fs.writeFile(good, 'old', 'utf8')
    const bad = path.join(dir, 'missing', 'bad.ts')
    // Paths are matched as text: a Windows path has backslashes a RegExp would read as escapes.
    const run = applyWriteBack({
      files: [{ path: good, text: 'new', original: 'old' }, { path: bad, text: 'x', original: '' }],
      applied: [],
      skipped: [],
    })
    await expect(run).rejects.toThrow('Could not write ')
    const failure = await run.catch((err: Error) => err.message)
    expect(failure).toContain(`Could not write ${bad}: `)
    expect(failure).toContain(`Already updated: ${good}.`)
    expect(await fs.readFile(good, 'utf8')).toBe('new')
    expect(await fs.readdir(dir)).toEqual(['good.ts'])
  })
})

describe('the source of each edited construct', () => {
  it('is its own lines before and after, for every construct edited in a file', async () => {
    await declare('api.check.ts', API_SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
      new ApiCheck('other', { name: 'Other', request: { url: 'https://example.com/other', method: 'GET' } })
    })
    const other = entry(
      'check', 'other',
      { id: 'o1', checkType: 'API', name: 'Other renamed', request: { url: 'https://example.com/other', method: 'GET' } },
      [remote('/name', 'Other', 'Other renamed')],
      CHECK_REDACTIONS,
    )
    const plan = await planWriteBack({ diff: [apiEntry(), other], project, cwd: dir })
    expect(plan.skipped).toEqual([])
    const api = [
      'new ApiCheck(\'api\', {',
      '  name: \'API\',',
      '  activated: true,',
      '  tags: [\'a\'],',
      '  frequency: 10,',
      '  request: {',
      '    url: \'https://example.com\',',
      '    method: \'GET\',',
      '  },',
      '})',
    ].join('\n')
    const second = [
      'new ApiCheck(\'other\', {',
      '  name: \'Other\',',
      '  frequency: Frequency.EVERY_5M,',
      '  request: { url: \'https://example.com/other\', method: \'GET\' },',
      '})',
    ].join('\n')
    expect(plan.constructs).toEqual([
      { file: 'api.check.ts', type: 'check', logicalId: 'api', before: api, after: api.replace('\'API\'', '\'API renamed\'') },
      // The second construct is read from the text the first one's edit
      // produced, and holds nothing of it.
      { file: 'api.check.ts', type: 'check', logicalId: 'other', before: second, after: second.replace('\'Other\'', '\'Other renamed\'') },
    ])
  })

  it('reaches the end of a file that has no final newline', async () => {
    const construct = 'new ApiCheck(\'api\', { name: \'API\', request: { url: \'https://example.com\', method: \'GET\' } })'
    await declare('api.check.ts', `import { ApiCheck } from 'checkly/constructs'\n\n${construct}`, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    const plan = await planWriteBack({ diff: [apiEntry()], project, cwd: dir })
    expect(plan.constructs).toEqual([{
      file: 'api.check.ts',
      type: 'check',
      logicalId: 'api',
      before: construct,
      after: construct.replace('\'API\'', '\'API renamed\''),
    }])
  })

  it('holds nothing for a file that is left alone', async () => {
    await declare('api.check.ts', API_SOURCE.replace('name: \'API\'', 'name: title'), () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    const plan = await planWriteBack({ diff: [apiEntry()], project, cwd: dir })
    expect(plan.files).toEqual([])
    expect(plan.constructs).toEqual([])
  })
})

describe('the legacy doubleCheck flag', () => {
  const SOURCE = `import { ApiCheck, RetryStrategyBuilder } from 'checkly/constructs'
const retries = 2
new ApiCheck('api', { name: 'API', retryStrategy: RetryStrategyBuilder.fixedStrategy({ maxRetries: 2 }) })
new ApiCheck('variable', { name: 'Variable', retryStrategy: RetryStrategyBuilder.fixedStrategy({ maxRetries: retries }) })
new ApiCheck('flag', { name: 'Flag' })
`
  // Saving a retry strategy in Checkly moves the flag it replaced as well.
  const flag: DiffChange = { path: '/doubleCheck', origin: 'remote', before: true, after: false }
  const retries: DiffChange = { path: '/retryStrategy/maxRetries', origin: 'remote', before: 2, after: 3 }
  const strategy = { type: 'FIXED', maxRetries: 3 }

  it('is not reported once the retry strategy it belongs to is written, and is otherwise', async () => {
    await declare('retries.check.ts', SOURCE, () => {
      for (const id of ['api', 'variable', 'flag']) {
        new ApiCheck(id, { name: id, request: { url: 'https://example.com', method: 'GET' } })
      }
    })
    const plan = await planWriteBack({
      diff: [
        apiEntry({ changes: [retries, flag], before: { checkType: 'API', name: 'API', retryStrategy: strategy } }),
        apiEntry({
          logicalId: 'variable',
          changes: [retries, flag],
          before: { checkType: 'API', name: 'Variable', retryStrategy: strategy },
        }),
        apiEntry({ logicalId: 'flag', changes: [flag], before: { checkType: 'API', name: 'Flag', retryStrategy: null } }),
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied.map(line => `${line.logicalId} ${line.property}`)).toEqual(['api retryStrategy'])
    expect(plan.skipped.map(describeSkip)).toEqual([
      // The strategy could not be written, so the advice to set it by hand stands.
      'check variable /doubleCheck: replaced by retryStrategy; set the retry strategy in the code by hand',
      'check flag /doubleCheck: replaced by retryStrategy; set the retry strategy in the code by hand',
      'check variable retryStrategy: retryStrategy is a function call, not a literal or a RetryStrategyBuilder expression',
    ])
  })
})

describe('a retry strategy\'s onlyOn condition', () => {
  const SOURCE = `import { ApiCheck, BrowserCheck, RetryStrategyBuilder } from 'checkly/constructs'
new ApiCheck('api', { name: 'API', retryStrategy: RetryStrategyBuilder.fixedStrategy({ maxRetries: 2 }) })
new BrowserCheck('browser', { name: 'Browser', retryStrategy: RetryStrategyBuilder.fixedStrategy({ maxRetries: 2 }) })
`
  const deployed = { type: 'FIXED', maxRetries: 2, onlyOn: null }

  async function declareChecks () {
    await declare('retries.check.ts', SOURCE, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
      new BrowserCheck('browser', { name: 'Browser', code: { content: '' } })
    })
  }

  const browserEntry = (changes: DiffChange[], retryStrategy: unknown): DiffEntry =>
    entry('check', 'browser', { checkType: 'BROWSER', name: 'Browser', retryStrategy }, changes)

  it('is written for an API check and left out for a browser check, with the rest of a real change', async () => {
    await declareChecks()
    const current = { type: 'LINEAR', maxRetries: 3, onlyOn: 'NETWORK_ERROR' }
    const change = remote('/retryStrategy', deployed, current)
    const plan = await planWriteBack({
      diff: [
        apiEntry({ changes: [change], before: { checkType: 'API', name: 'API', retryStrategy: current } }),
        browserEntry([change], current),
      ],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([])
    await applyWriteBack(plan)
    expect(await read('retries.check.ts')).toBe(`import { ApiCheck, BrowserCheck, RetryStrategyBuilder } from 'checkly/constructs'
new ApiCheck('api', { name: 'API', retryStrategy: RetryStrategyBuilder.linearStrategy({ maxRetries: 3, onlyOn: 'NETWORK_ERROR' }) })
new BrowserCheck('browser', { name: 'Browser', retryStrategy: RetryStrategyBuilder.linearStrategy({ maxRetries: 3 }) })
`)
  })

  it('is refused with a reason on a browser check, and does not get in the way of the rest', async () => {
    await declareChecks()
    const refusal = 'check browser /retryStrategy/onlyOn: Checkly ignores onlyOn for this check type; the deploy clears it'
    // The API stores the condition as a list and reports it as one, a leaf
    // below the strategy.
    const condition: DiffChange = { path: '/retryStrategy/onlyOn', origin: 'remote', after: ['NETWORK_ERROR'] }
    const onlyCondition = [browserEntry([condition], { ...deployed, onlyOn: ['NETWORK_ERROR'] })]
    // With nothing to write, a deploy has no code update to offer.
    expect(hasWritableChanges(onlyCondition, project)).toBe(false)
    const refused = await planWriteBack({ diff: onlyCondition, project, cwd: dir })
    expect(refused.applied).toEqual([])
    expect(refused.files).toEqual([])
    expect(refused.skipped.map(describeSkip)).toEqual([refusal])

    // An edit of the code to the rest of the strategy is no conflict with it.
    const local: DiffChange = { path: '/retryStrategy/maxRetries', origin: 'code', before: 2, after: 4 }
    const edited = await planWriteBack({
      diff: [browserEntry([condition, local], { ...deployed, onlyOn: ['NETWORK_ERROR'] })], project, cwd: dir,
    })
    expect(edited.applied).toEqual([])
    expect(edited.skipped.map(describeSkip)).toEqual([refusal])

    // What else Checkly changed in the strategy is written.
    const plan = await planWriteBack({
      diff: [browserEntry(
        [condition, remote('/retryStrategy/type', 'FIXED', 'LINEAR')],
        { type: 'LINEAR', maxRetries: 2, onlyOn: ['NETWORK_ERROR'] },
      )],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([refusal])
    await applyWriteBack(plan)
    // `maxRetries` holds the builder's default, but the code spells it out.
    expect(await read('retries.check.ts')).toContain(
      'new BrowserCheck(\'browser\', { name: \'Browser\', retryStrategy: RetryStrategyBuilder.linearStrategy({ maxRetries: 2 }) })',
    )
  })

  it('is written on an API check when it is all Checkly changed', async () => {
    await declareChecks()
    const change: DiffChange = { path: '/retryStrategy/onlyOn', origin: 'remote', after: ['NETWORK_ERROR'] }
    const plan = await planWriteBack({
      diff: [apiEntry({
        changes: [change],
        before: { checkType: 'API', name: 'API', retryStrategy: { ...deployed, onlyOn: ['NETWORK_ERROR'] } },
      })],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([])
    await applyWriteBack(plan)
    expect(await read('retries.check.ts')).toContain(
      'retryStrategy: RetryStrategyBuilder.fixedStrategy({ maxRetries: 2, onlyOn: \'NETWORK_ERROR\' })',
    )
  })
})

describe('a maintenance window\'s status page visibility', () => {
  const PAGES = `import { StatusPageService, StatusPageV3, StatusPageV3Component } from 'checkly/constructs'

export const page = new StatusPageV3('page', { name: 'Page', url: 'page' })
export const api = new StatusPageV3Component('api', { statusPage: page, name: 'API' })
export const service = new StatusPageService('service', { name: 'Service' })
const hidden = new StatusPageService('hidden', { name: 'Hidden' })
`
  const SOURCE = `import { MaintenanceWindow } from 'checkly/constructs'

new MaintenanceWindow('with', {
  name: 'With',
  tags: ['a'],
  startsAt: new Date('2026-01-01T00:00:00.000Z'),
  endsAt: new Date('2026-01-02T00:00:00.000Z'),
  statusPageVisibility: {
    enabled: false,
    notifyBefore: [{ hours: 1 }],
  },
})

new MaintenanceWindow('without', {
  name: 'Without',
  tags: ['a'],
  startsAt: new Date('2026-01-01T00:00:00.000Z'),
  endsAt: new Date('2026-01-02T00:00:00.000Z'),
})
`
  const dates = { startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z') }
  const key = (identity: { $ref: string } | { $id: string }) => setIdentityDigest(identity).slice(0, 6)
  const known = (type: string, logicalId: string, physicalId: string): DiffEntry =>
    ({ ...entry(type, logicalId, {}, []), physicalId })
  const KNOWN = [
    known('status-page', 'page', 'p1'), known('status-page-component', 'api', 'c-api'),
    known('status-page-service', 'service', 's1'), known('status-page-service', 'hidden', 's-hidden'),
  ]

  type Pages = Record<'page' | 'api' | 'service' | 'hidden', any>
  /** Declares the pages and the windows, `with` linked as `links` says (what `source` spells, if anything). */
  async function declareWindows (source = SOURCE, links: (pages: Pages) => object = () => ({})) {
    // A construct declared again under its logical id would be ignored.
    for (const type of ['maintenance-window', 'status-page', 'status-page-component', 'status-page-service'] as const) {
      const declared = project.data[type] as Record<string, unknown>
      Object.keys(declared).forEach(logicalId => delete declared[logicalId])
    }
    const pages = await declare('pages.ts', PAGES, () => {
      const page = new StatusPageV3('page', { name: 'Page', url: 'page' })
      return {
        page,
        api: new StatusPageV3Component('api', { statusPage: page, name: 'API' }),
        service: new StatusPageService('service', { name: 'Service' }),
        hidden: new StatusPageService('hidden', { name: 'Hidden' }),
      }
    })
    await declare('windows.check.ts', source, () => {
      new MaintenanceWindow('with', {
        name: 'With', tags: ['a'], ...dates,
        statusPageVisibility: { enabled: false, notifyBefore: [{ hours: 1 }], ...links(pages) },
      })
      new MaintenanceWindow('without', { name: 'Without', tags: ['a'], ...dates })
    })
  }
  beforeEach(() => declareWindows())

  /** What the account holds: linked to `page` and another v3 page, `service`, and `api` on `page`. */
  const visibility = {
    enabled: true,
    severity: 'MAJOR',
    affectAllServices: false,
    notifyOnStart: true,
    notifyOnEnd: false,
    suppressAutoIncidents: false,
    reminderMinutesBefore: [60, 1440],
    autoStart: true,
    autoEnd: false,
    showAffectedServices: true,
    statusPageIds: ['p1', 'p-other'],
    serviceIds: ['s1'],
    componentConfigs: [{
      statusPageId: 'p1', affectAllComponents: false, components: [{ componentId: 'c-api', status: 'DEGRADED_PERFORMANCE' }],
    }],
  }
  const window = (logicalId: string, changes: DiffChange[], held: Record<string, unknown> = {}) =>
    entry('maintenance-window', logicalId, {
      id: `${logicalId}-uuid`,
      name: logicalId === 'with' ? 'With' : 'Without',
      tags: ['a'],
      startsAt: '2026-01-01T00:00:00.000Z',
      endsAt: '2026-01-02T00:00:00.000Z',
      statusPageVisibility: { ...visibility, ...held },
      statusPageVersions: { 'p1': 3, 'p-other': 3 },
    }, changes)
  const PAGE = key({ $ref: 'page' })
  const API = key({ $ref: 'api' })
  /** Checkly linked the pages, the service and the component config. */
  const linked = (): DiffChange[] => [
    { path: `/statusPageVisibility/statusPageIds/${PAGE}`, origin: 'remote', after: { $ref: 'page' } },
    { path: `/statusPageVisibility/statusPageIds/${key({ $id: 'p-other' })}`, origin: 'remote', after: { $id: 'p-other' } },
    { path: `/statusPageVisibility/serviceIds/${key({ $ref: 'service' })}`, origin: 'remote', after: { $ref: 'service' } },
    { path: `/statusPageVisibility/componentConfigs/${PAGE}/statusPageId`, origin: 'remote', after: { $ref: 'page' } },
    { path: `/statusPageVisibility/componentConfigs/${PAGE}/affectAllComponents`, origin: 'remote', after: false },
    {
      path: `/statusPageVisibility/componentConfigs/${PAGE}/components/${API}/componentId`,
      origin: 'remote', after: { $ref: 'api' },
    },
    {
      path: `/statusPageVisibility/componentConfigs/${PAGE}/components/${API}/status`,
      origin: 'remote', after: 'DEGRADED_PERFORMANCE',
    },
  ]
  const settings = (): DiffChange[] => [
    remote('/statusPageVisibility/enabled', false, true),
    remote('/statusPageVisibility/severity', null, 'MAJOR'),
    remote('/statusPageVisibility/notifyOnStart', false, true),
    remote('/statusPageVisibility/autoEnd', true, false),
    { path: '/statusPageVisibility/reminderMinutesBefore/k1', origin: 'remote', after: 1440 },
  ]
  /** The preview's auxiliary entry for the linked page the project does not declare. */
  const otherPage = (version: number) =>
    ({ type: 'status-page', physicalId: 'p-other', payload: { id: 'p-other', name: 'Other', version } })
  const planWith = (auxiliary: AuxiliaryResourceSync[] | undefined, ...entries: DiffEntry[]) =>
    planWriteBack({ diff: [...KNOWN, ...entries], project, cwd: dir, auxiliary })
  const plan = (...entries: DiffEntry[]) => planWith([otherPage(3)], ...entries)

  it('writes the whole block into a window whose code has none', async () => {
    const result = await plan(window('without', [
      ...settings(), { path: '/statusPageVisibility/reminderMinutesBefore/k0', origin: 'remote', after: 60 }, ...linked(),
    ]))
    expect(result.skipped.map(describeSkip)).toEqual([])
    const text = result.files[0].text
    expect(text.slice(text.indexOf('new MaintenanceWindow(\'without\''))).toBe(`new MaintenanceWindow('without', {
  name: 'Without',
  tags: ['a'],
  startsAt: new Date('2026-01-01T00:00:00.000Z'),
  endsAt: new Date('2026-01-02T00:00:00.000Z'),
  statusPageVisibility: {
    enabled: true,
    severity: 'MAJOR',
    notifyOnStart: true,
    notifyBefore: [
      { hours: 1 },
      { days: 1 },
    ],
    autoEnd: false,
    statusPages: [
      page,
      StatusPageV3.fromId('p-other'),
    ],
    services: [
      service,
    ],
    componentConfigs: [
      {
        statusPage: page,
        components: [
          { component: api, status: 'DEGRADED_PERFORMANCE' },
        ],
      },
    ],
  },
})
`)
    expect(text.split('\n').slice(0, 2)).toEqual([
      'import { MaintenanceWindow, StatusPageV3 } from \'checkly/constructs\'',
      'import { page, service, api } from \'./pages\'',
    ])
    expect(result.applied.map(line => line.property)).toEqual(['statusPageVisibility'])
    expect(hasWritableChanges([window('without', settings())], project)).toBe(true)
  })

  it('writes the linked pages, services and component configs into the block the code has, with the settings', async () => {
    const result = await plan(window('with', [...settings(), ...linked()]))
    expect(result.skipped.map(describeSkip)).toEqual([])
    // `affectAllServices` is at its default, which the code leaves out too.
    expect(result.applied.map(line => [line.property, line.previous, line.rendered.replace(/\s+/g, ' ')])).toEqual([
      ['statusPageVisibility.enabled', 'false', 'true'],
      ['statusPageVisibility.notifyBefore', '[{ hours: 1 }]', '[{ hours: 1 }, { days: 1 }]'],
      ['statusPageVisibility.severity', undefined, '\'MAJOR\''],
      ['statusPageVisibility.notifyOnStart', undefined, 'true'],
      ['statusPageVisibility.autoEnd', undefined, 'false'],
      ['statusPageVisibility.statusPages', undefined, '[ page, StatusPageV3.fromId(\'p-other\'), ]'],
      ['statusPageVisibility.services', undefined, '[ service, ]'],
      ['statusPageVisibility.componentConfigs', undefined,
        '[ { statusPage: page, components: [ { component: api, status: \'DEGRADED_PERFORMANCE\' }, ], }, ]'],
    ])
    expect(result.imports).toEqual([{
      file: 'windows.check.ts',
      before: 'import { MaintenanceWindow } from \'checkly/constructs\'',
      after: 'import { MaintenanceWindow, StatusPageV3 } from \'checkly/constructs\'\nimport { page, service, api } from \'./pages\'',
    }])
  })

  it('leaves the services out beside affectAllServices, as checkly import does', async () => {
    await declareWindows(SOURCE.replace(`    enabled: false,
    notifyBefore: [{ hours: 1 }],`, `    enabled: true,
    statusPages: [page],
    componentConfigs: [{ statusPage: page, affectAllComponents: true }],`).replace(
      'import { MaintenanceWindow } from \'checkly/constructs\'',
      'import { MaintenanceWindow } from \'checkly/constructs\'\nimport { page } from \'./pages\''))
    const result = await plan(window('with', [remote('/statusPageVisibility/affectAllServices', false, true)], {
      // Every service of the linked pages, which the account lists when all are affected.
      affectAllServices: true, statusPageIds: ['p1'], serviceIds: ['s1'],
      componentConfigs: [{ statusPageId: 'p1', affectAllComponents: true, components: [] }],
    }))
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(result.applied.map(line => [line.property, line.previous, line.rendered])).toEqual([
      ['statusPageVisibility.affectAllServices', undefined, 'true'],
    ])
  })

  it('writes a link to a v2 page the preview reports as StatusPage.fromId()', async () => {
    const result = await planWith([otherPage(2)], window('with', [...settings(), ...linked()]))
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(result.applied.find(line => line.property === 'statusPageVisibility.statusPages')?.rendered
      .replace(/\s+/g, ' ')).toBe('[ page, StatusPage.fromId(\'p-other\'), ]')
    expect(result.imports[0].after).toContain('import { MaintenanceWindow, StatusPage } from \'checkly/constructs\'')
  })

  it('refuses the links once, and writes the settings, when no source tells a linked page\'s generation', async () => {
    // An older preview, without auxiliary status pages: the window's own
    // `statusPageVersions` is not read, and `StatusPageV3.fromId()` would be
    // a guess.
    const entry = window('with', [...settings(), ...linked()])
    const result = await planWith(undefined, { ...entry, before: { ...entry.before as object, statusPageVersions: { 'p1': 3, 'p-other': 2 } } })
    expect(result.skipped.map(describeSkip)).toEqual([
      'maintenance-window with statusPageVisibility: Checkly did not report whether the linked status page p-other is '
      + 'a v2 or a v3 page; edit statusPageVisibility by hand',
    ])
    expect(result.applied.map(line => line.property)).toEqual([
      'statusPageVisibility.enabled', 'statusPageVisibility.notifyBefore', 'statusPageVisibility.severity',
      'statusPageVisibility.notifyOnStart', 'statusPageVisibility.autoEnd',
    ])
  })

  it('refuses the whole block when Checkly\'s links affect nothing on their pages', async () => {
    const result = await plan(window('without', [linked()[0]], {
      statusPageIds: ['p1'], serviceIds: [], componentConfigs: [], affectAllServices: false,
    }))
    expect(result.skipped.map(describeSkip)).toEqual([
      'maintenance-window without statusPageVisibility: the window is linked to status pages without affecting any of '
      + 'their services or components, which the code cannot express; edit statusPageVisibility by hand',
    ])
    expect(result.files).toEqual([])
  })

  it('writes no block, and offers nothing, when Checkly holds every visibility default', async () => {
    const defaults = window('without', [remote('/statusPageVisibility/enabled', true, false)], {
      enabled: false, severity: null, affectAllServices: false, notifyOnStart: false, notifyOnEnd: false,
      suppressAutoIncidents: false, reminderMinutesBefore: [], autoStart: true, autoEnd: true,
      showAffectedServices: true, statusPageIds: [], serviceIds: [], componentConfigs: [],
    })
    const result = await plan(defaults)
    expect(result.skipped).toEqual([])
    expect(result.files).toEqual([])
    expect(hasWritableChanges([...KNOWN, defaults], project)).toBe(false)
  })

  it('refuses the whole block when the code removed the one it deployed', async () => {
    const result = await plan(window('without', [
      remote('/statusPageVisibility/severity', null, 'MAJOR'),
      { path: '/statusPageVisibility/enabled', origin: 'code', before: true },
    ]))
    expect(result.skipped.map(describeSkip)).toEqual([
      'maintenance-window without statusPageVisibility: your code also changed it since the last deploy; merge by hand',
    ])
    expect(result.files).toEqual([])
  })

  describe('unlinked in Checkly', () => {
    const LINKED = SOURCE
      .replace('import { MaintenanceWindow } from \'checkly/constructs\'',
        'import { MaintenanceWindow, StatusPageV3 } from \'checkly/constructs\'\nimport { page, service, api } from \'./pages\'')
      .replace(`    notifyBefore: [{ hours: 1 }],
  },`, `    notifyBefore: [{ hours: 1 }],
    statusPages: [page, StatusPageV3.fromId('p-other')],
    services: [service],
    componentConfigs: [{ statusPage: page, components: [{ component: api, status: 'DEGRADED_PERFORMANCE' }] }],
  },`)
    beforeEach(() => declareWindows(LINKED, ({ page, api, service }) => ({
      statusPages: [page, StatusPageV3.fromId('p-other')],
      services: [service],
      componentConfigs: [{ statusPage: page, components: [{ component: api, status: 'DEGRADED_PERFORMANCE' }] }],
    })))
    const links = async (held: Record<string, unknown>, changes: DiffChange[]) => {
      const result = await plan(window('with', changes, held))
      expect(result.skipped.map(describeSkip)).toEqual([])
      return result.applied.map(line => [line.property, line.previous, line.rendered.replace(/\s+/g, ' ')])
    }

    it('offers nothing for a link Checkly reports that the code already holds', () => {
      const change: DiffChange = { path: `/statusPageVisibility/statusPageIds/${PAGE}`, origin: 'remote', after: { $ref: 'page' } }
      expect(hasWritableChanges([...KNOWN, window('with', [change])], project)).toBe(false)
    })

    it('refuses a page Checkly reports linked that it does not hold', async () => {
      const change: DiffChange = { path: `/statusPageVisibility/statusPageIds/${PAGE}`, origin: 'remote', after: { $ref: 'page' } }
      const result = await plan(window('with', [change], { statusPageIds: ['p-other'] }))
      expect(result.skipped.map(describeSkip)).toEqual([
        'maintenance-window with statusPageVisibility.statusPages: Checkly reported two different current values',
      ])
      expect(result.files).toEqual([])
    })

    it('writes a page removed from the links', async () => {
      expect(await links({ statusPageIds: ['p1'] }, [{
        path: `/statusPageVisibility/statusPageIds/${key({ $id: 'p-other' })}`, origin: 'remote', before: { $id: 'p-other' },
      }])).toEqual([['statusPageVisibility.statusPages', '[page, StatusPageV3.fromId(\'p-other\')]', '[page]']])
    })

    it('writes a component removed from a page\'s component config', async () => {
      expect(await links({
        serviceIds: ['s1'], componentConfigs: [{ statusPageId: 'p1', affectAllComponents: true, components: [] }],
      }, [
        remote(`/statusPageVisibility/componentConfigs/${PAGE}/affectAllComponents`, false, true),
        { path: `/statusPageVisibility/componentConfigs/${PAGE}/components/${API}/componentId`, origin: 'remote', before: { $ref: 'api' } },
        {
          path: `/statusPageVisibility/componentConfigs/${PAGE}/components/${API}/status`,
          origin: 'remote', before: 'DEGRADED_PERFORMANCE',
        },
      ])).toEqual([[
        'statusPageVisibility.componentConfigs',
        '[{ statusPage: page, components: [{ component: api, status: \'DEGRADED_PERFORMANCE\' }] }]',
        '[{ statusPage: page, affectAllComponents: true }]',
      ]])
    })

    it('writes empty lists where the code spells out links Checkly removed', async () => {
      expect(await links({ statusPageIds: [], serviceIds: [], componentConfigs: [] }, [
        { path: `/statusPageVisibility/statusPageIds/${PAGE}`, origin: 'remote', before: { $ref: 'page' } },
        { path: `/statusPageVisibility/statusPageIds/${key({ $id: 'p-other' })}`, origin: 'remote', before: { $id: 'p-other' } },
        { path: `/statusPageVisibility/serviceIds/${key({ $ref: 'service' })}`, origin: 'remote', before: { $ref: 'service' } },
        { path: `/statusPageVisibility/componentConfigs/${PAGE}/statusPageId`, origin: 'remote', before: { $ref: 'page' } },
        { path: `/statusPageVisibility/componentConfigs/${PAGE}/affectAllComponents`, origin: 'remote', before: false },
        { path: `/statusPageVisibility/componentConfigs/${PAGE}/components/${API}/componentId`, origin: 'remote', before: { $ref: 'api' } },
        {
          path: `/statusPageVisibility/componentConfigs/${PAGE}/components/${API}/status`,
          origin: 'remote', before: 'DEGRADED_PERFORMANCE',
        },
      ])).toEqual([
        ['statusPageVisibility.statusPages', '[page, StatusPageV3.fromId(\'p-other\')]', '[]'],
        ['statusPageVisibility.services', '[service]', '[]'],
        ['statusPageVisibility.componentConfigs',
          '[{ statusPage: page, components: [{ component: api, status: \'DEGRADED_PERFORMANCE\' }] }]', '[]'],
      ])
    })
  })

  describe('written together', () => {
    const declareLinked = (links: string, declared: (pages: Pages) => object) => declareWindows(SOURCE
      .replace('import { MaintenanceWindow } from \'checkly/constructs\'',
        'import { MaintenanceWindow, StatusPageV3 } from \'checkly/constructs\'\nimport { page, service, api } from \'./pages\'')
      .replace(`    notifyBefore: [{ hours: 1 }],\n  },`, `    notifyBefore: [{ hours: 1 }],\n${links}  },`), declared)
    const links = async (held: Record<string, unknown>, changes: DiffChange[]) => {
      const result = await plan(window('with', changes, held))
      expect(result.skipped.map(describeSkip)).toEqual([])
      return result.applied.map(line => [line.property, line.previous, line.rendered.replace(/\s+/g, ' ')])
    }

    it('leaves the links the code means the same way alone, explicit defaults and order included', async () => {
      await declareLinked(`    statusPages: [StatusPageV3.fromId('p-other'), page],
    componentConfigs: [{ statusPage: page, affectAllComponents: false, components: [{ component: api, status: 'UNDER_MAINTENANCE' }] }],
`, ({ page, api }) => ({
        statusPages: [StatusPageV3.fromId('p-other'), page],
        componentConfigs: [{ statusPage: page, affectAllComponents: false, components: [{ component: api, status: 'UNDER_MAINTENANCE' }] }],
      }))
      expect(await links({
        affectAllServices: true, serviceIds: ['s1'],
        componentConfigs: [{ statusPageId: 'p1', affectAllComponents: false, components: [{ componentId: 'c-api' }] }],
      }, [remote('/statusPageVisibility/affectAllServices', false, true)]))
        .toEqual([['statusPageVisibility.affectAllServices', undefined, 'true']])
    })

    it('leaves a link the code spells its own way alone when it means the same', async () => {
      await declareLinked(`    statusPages: [page, StatusPageV3.fromId('p-other')],
    services: myServices,
    componentConfigs: [{ statusPage: page, components: [{ component: api, status: 'DEGRADED_PERFORMANCE' }] }],
`, ({ page, api, service }) => ({
        statusPages: [page, StatusPageV3.fromId('p-other')],
        services: [service],
        componentConfigs: [{ statusPage: page, components: [{ component: api, status: 'DEGRADED_PERFORMANCE' }] }],
      }))
      expect(await links({
        componentConfigs: [{ statusPageId: 'p1', affectAllComponents: false, components: [{ componentId: 'c-api', status: 'MAJOR_OUTAGE' }] }],
      }, [remote(`/statusPageVisibility/componentConfigs/${PAGE}/components/${API}/status`, 'DEGRADED_PERFORMANCE', 'MAJOR_OUTAGE')]))
        .toEqual([[
          'statusPageVisibility.componentConfigs',
          '[{ statusPage: page, components: [{ component: api, status: \'DEGRADED_PERFORMANCE\' }] }]',
          '[{ statusPage: page, components: [{ component: api, status: \'MAJOR_OUTAGE\' }] }]',
        ]])
    })

    it('writes nothing for a link Checkly changed to what the code already means', async () => {
      await declareLinked(`    statusPages: [page],
    affectAllServices: true,
`, ({ page }) => ({ statusPages: [page], affectAllServices: true }))
      // The code linked the page since the last deploy; Checkly lists the
      // services of the pages it affects all of.
      expect(await links({ affectAllServices: true, statusPageIds: [], serviceIds: ['s1'], componentConfigs: [] }, [
        { path: `/statusPageVisibility/statusPageIds/${PAGE}`, origin: 'code', after: { $ref: 'page' } },
        { path: `/statusPageVisibility/serviceIds/${key({ $ref: 'service' })}`, origin: 'remote', after: { $ref: 'service' } },
      ])).toEqual([])
    })

    it('keeps the layout its own component configs were written in', async () => {
      await declareLinked(`    statusPages: [page, StatusPageV3.fromId('p-other')],
    services: [service],
    componentConfigs: [
      {
        statusPage: page,
        components: [
          { component: api, status: 'DEGRADED_PERFORMANCE' },
        ],
      },
    ],
`, ({ page, api, service }) => ({
        statusPages: [page, StatusPageV3.fromId('p-other')],
        services: [service],
        componentConfigs: [{ statusPage: page, components: [{ component: api, status: 'DEGRADED_PERFORMANCE' }] }],
      }))
      const OTHER = key({ $id: 'c-other' })
      const result = await plan(window('with', [
        { path: `/statusPageVisibility/componentConfigs/${PAGE}/components/${OTHER}/componentId`, origin: 'remote', after: { $id: 'c-other' } },
        { path: `/statusPageVisibility/componentConfigs/${PAGE}/components/${OTHER}/status`, origin: 'remote', after: 'MAJOR_OUTAGE' },
      ], {
        componentConfigs: [{
          statusPageId: 'p1',
          affectAllComponents: false,
          components: [{ componentId: 'c-api', status: 'DEGRADED_PERFORMANCE' }, { componentId: 'c-other', status: 'MAJOR_OUTAGE' }],
        }],
      }))
      expect(result.skipped.map(describeSkip)).toEqual([])
      expect(result.files[0].text).toContain(`    componentConfigs: [
      {
        statusPage: page,
        components: [
          { component: api, status: 'DEGRADED_PERFORMANCE' },
          { component: StatusPageV3Component.fromId('c-other'), status: 'MAJOR_OUTAGE' },
        ],
      },
    ],`)
    })

    it('copies an inline object with a null member, even past the line it fits', async () => {
      await declareLinked(`    statusPages: [page, StatusPageV3.fromId('p-other')],
    services: [service],
    componentConfigs: [
      {
        statusPage: page,
        components: [
          { component: api, status: null },
        ],
      },
    ],
`, ({ page, api, service }) => ({
        statusPages: [page, StatusPageV3.fromId('p-other')],
        services: [service],
        componentConfigs: [{ statusPage: page, components: [{ component: api }] }],
      }))
      const long = `c-${'x'.repeat(40)}`
      const LONG = key({ $id: long })
      const result = await plan(window('with', [
        { path: `/statusPageVisibility/componentConfigs/${PAGE}/components/${LONG}/componentId`, origin: 'remote', after: { $id: long } },
        { path: `/statusPageVisibility/componentConfigs/${PAGE}/components/${LONG}/status`, origin: 'remote', after: 'MAJOR_OUTAGE' },
      ], {
        componentConfigs: [{
          statusPageId: 'p1',
          affectAllComponents: false,
          components: [{ componentId: 'c-api', status: 'UNDER_MAINTENANCE' }, { componentId: long, status: 'MAJOR_OUTAGE' }],
        }],
      }))
      expect(result.skipped.map(describeSkip)).toEqual([])
      expect(result.files[0].text).toContain(`          { component: StatusPageV3Component.fromId('${long}'), status: 'MAJOR_OUTAGE' },`)
    })

    it('empties the services the code spells out when Checkly affects every service', async () => {
      await declareLinked(`    statusPages: [page, StatusPageV3.fromId('p-other')],
    services: [service],
`, ({ page, service }) => ({ statusPages: [page, StatusPageV3.fromId('p-other')], services: [service] }))
      expect(await links({ affectAllServices: true, serviceIds: ['s1'], componentConfigs: [] }, [
        remote('/statusPageVisibility/affectAllServices', false, true),
      ])).toEqual([
        ['statusPageVisibility.services', '[service]', '[]'],
        ['statusPageVisibility.affectAllServices', undefined, 'true'],
      ])
    })
  })

  it('refuses links that affect nothing on their pages, which the construct rejects', async () => {
    const result = await plan(window('with', [...settings(), ...linked()], {
      statusPageIds: ['p1'], serviceIds: [], componentConfigs: [], affectAllServices: false,
    }))
    expect(result.skipped.map(describeSkip)).toEqual([
      'maintenance-window with statusPageVisibility: the window is linked to status pages without affecting any of '
      + 'their services or components, which the code cannot express; edit statusPageVisibility by hand',
    ])
    expect(result.applied.map(line => line.property)).not.toContain('statusPageVisibility.statusPages')
  })

  it('refuses a link to a construct the project does not export, and the whole block when the code has none', async () => {
    const HIDDEN = 'the StatusPageService \'hidden\' in pages.ts is not exported; '
      + 'export it (`export const hidden = new StatusPageService(...)`) and deploy again to write this change'
    const hidden = { path: `/statusPageVisibility/serviceIds/${key({ $ref: 'hidden' })}`, origin: 'remote', after: { $ref: 'hidden' } } as DiffChange
    const result = await plan(window('with', [...settings(), ...linked(), hidden], { serviceIds: ['s1', 's-hidden'] }))
    // Each link is built from the whole visibility, so the service refuses them all, once.
    expect(result.skipped.map(describeSkip)).toEqual([`maintenance-window with statusPageVisibility: ${HIDDEN}`])
    expect(result.applied.map(line => line.property)).toEqual([
      'statusPageVisibility.enabled', 'statusPageVisibility.notifyBefore', 'statusPageVisibility.severity',
      'statusPageVisibility.notifyOnStart', 'statusPageVisibility.autoEnd',
    ])
    const whole = await plan(window('without', [...settings(), ...linked(), hidden], { serviceIds: ['s1', 's-hidden'] }))
    expect(whole.skipped.map(describeSkip)).toEqual([`maintenance-window without statusPageVisibility: ${HIDDEN}`])
    expect(whole.files).toEqual([])
  })

  it('refuses the links the code changed too, or that Checkly reports two ways', async () => {
    const local = await plan(window('with', [
      ...linked(),
      { path: `/statusPageVisibility/serviceIds/${key({ $ref: 'other' })}`, origin: 'code', after: { $ref: 'other' } },
    ]))
    expect(local.skipped.map(describeSkip)).toEqual([
      'maintenance-window with statusPageVisibility: your code also changed statusPageVisibility.services since the '
      + 'last deploy; merge by hand',
    ])
    expect(local.applied).toEqual([])
    const mismatch = await plan(window('with', linked().map(change =>
      change.path.endsWith('/status') ? { ...change, after: 'MAJOR_OUTAGE' } : change)))
    // affectAllServices stays at its default, so it is not written either way.
    const members = ['statusPages', 'services', 'componentConfigs']
    expect(mismatch.skipped.map(describeSkip)).toEqual([
      'maintenance-window with statusPageVisibility.componentConfigs: Checkly reported two different current values',
      ...members.filter(member => member !== 'componentConfigs').map(member =>
        `maintenance-window with statusPageVisibility.${member}: written together with `
        + members.filter(other => other !== member).map(other => `statusPageVisibility.${other}`).join(', ')),
    ])
    expect(mismatch.applied).toEqual([])
  })
})

describe('a refusal every refused member of a group shares', () => {
  it('is reported per member outside a window\'s links', async () => {
    const dates = { startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z') }
    await declare('shared.check.ts', `import { DnsMonitor, MaintenanceWindow } from 'checkly/constructs'
const key = 'name'
const dnsRequest = { recordType: 'A', query: 'example.com', nameServer: 'ns1.example.com', port: 53 }
new DnsMonitor('dns', { name: 'Dns', request: dnsRequest })
new MaintenanceWindow('mw', { [key]: 'MW', tags: ['a'], startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z') })
`, () => {
      new DnsMonitor('dns', { name: 'Dns', request: { recordType: 'A', query: 'example.com', nameServer: 'ns1.example.com', port: 53 } })
      new MaintenanceWindow('mw', { name: 'MW', tags: ['a'], ...dates })
    })
    const plan = await planWriteBack({
      diff: [
        entry('check', 'dns', {
          checkType: 'DNS', name: 'Dns',
          request: { recordType: 'A', query: 'example.com', nameServer: 'ns2.example.com', port: 5353 },
        }, [remote('/request/nameServer', 'ns1.example.com', 'ns2.example.com'), remote('/request/port', 53, 5353)]),
        entry('maintenance-window', 'mw', { repeatInterval: 2, repeatUnit: 'WEEK' }, [
          remote('/repeatInterval', null, 2), remote('/repeatUnit', null, 'WEEK'),
        ]),
      ],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check dns request.nameServer: request is the variable dnsRequest, not an object literal',
      'check dns request.port: request is the variable dnsRequest, not an object literal',
      'maintenance-window mw repeatInterval: the options has members this tool cannot read',
      'maintenance-window mw repeatUnit: the options has members this tool cannot read',
    ])
    expect(plan.files).toEqual([])
  })
})

describe('references', () => {
  const API_CHECK = (group: string) => `import { ApiCheck, CheckGroupV2 } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },${group}
})
`
  const request = { url: 'https://example.com', method: 'GET' }
  /** The check `api` with Checkly's group `groupId`, reported as `reported`. */
  const checkEntry = (groupId: unknown, reported: unknown, previous: unknown = { $id: '1' }): DiffEntry =>
    entry('check', 'api', { checkType: 'API', name: 'API', request, groupId }, [remote('/groupId', previous, reported)])
  /** The plan entry that gives a construct its physical id, without changes of its own. */
  const known = (type: string, logicalId: string, physicalId: string | number): DiffEntry =>
    ({ ...entry(type, logicalId, {}, []), physicalId })
  const declareCheck = (group: string) => declare('api.check.ts', API_CHECK(group), () => {
    new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
  })

  it('writes a group another file exports, importing it', async () => {
    await declare('groups.ts', `import { CheckGroupV2 } from 'checkly/constructs'

export const backendGroup = new CheckGroupV2('backend', { name: 'Backend' })
`, () => new CheckGroupV2('backend', { name: 'Backend' }))
    await declareCheck(`\n  group: CheckGroupV2.fromId(1),`)
    const plan = await planWriteBack({
      diff: [checkEntry(42, { $ref: 'backend' }), known('check-group', 'backend', 42)],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([])
    expect(plan.applied.map(line => [line.property, line.previous, line.rendered]))
      .toEqual([['group', 'CheckGroupV2.fromId(1)', 'backendGroup']])
    expect(plan.imports).toEqual([{
      file: 'api.check.ts',
      before: 'import { ApiCheck, CheckGroupV2 } from \'checkly/constructs\'',
      after: 'import { ApiCheck, CheckGroupV2 } from \'checkly/constructs\'\nimport { backendGroup } from \'./groups\'',
    }])
    expect(plan.files[0].text).toBe(`import { ApiCheck, CheckGroupV2 } from 'checkly/constructs'
import { backendGroup } from './groups'

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },
  group: backendGroup,
})
`)
  })

  it('writes a group a CommonJS file exports, requiring it', async () => {
    await declare('groups.js', `const { CheckGroupV2 } = require('checkly/constructs')

const backendGroup = new CheckGroupV2('backend', { name: 'Backend' })
module.exports = { backendGroup }
`, () => new CheckGroupV2('backend', { name: 'Backend' }))
    await declare('api.check.js', `const { ApiCheck } = require('checkly/constructs')

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },
})
`, () => {
      new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    })
    const plan = await planWriteBack({
      diff: [checkEntry(42, { $ref: 'backend' }, null), known('check-group', 'backend', 42)],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([])
    expect(plan.files[0].text).toBe(`const { ApiCheck } = require('checkly/constructs')
const { backendGroup } = require('./groups')

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },
  group: backendGroup,
})
`)
  })

  it('writes a group another file exports only as its default export, importing it', async () => {
    const groups = path.join(dir, 'groups.ts')
    await declare('groups.ts', `import { CheckGroupV2 } from 'checkly/constructs'

export default new CheckGroupV2('backend', { name: 'Backend' })
`, () => new CheckGroupV2('backend', { name: 'Backend' }))
    Session.constructExports.push({ type: 'check-group', logicalId: 'backend', filePath: groups, exportName: 'default' })
    await declareCheck(`\n  group: CheckGroupV2.fromId(1),`)
    const plan = await planWriteBack({
      diff: [checkEntry(42, { $ref: 'backend' }), known('check-group', 'backend', 42)],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([])
    expect(plan.files[0].text).toBe(`import { ApiCheck, CheckGroupV2 } from 'checkly/constructs'
import backendGroup from './groups'

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },
  group: backendGroup,
})
`)
  })

  it('writes a group declared above in the same file, and refuses one declared below', async () => {
    const source = `import { ApiCheck, CheckGroupV2 } from 'checkly/constructs'

const above = new CheckGroupV2('above', { name: 'Above' })

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },
  group: above,
})

new ApiCheck('other', {
  name: 'Other',
  request: { url: 'https://example.com', method: 'GET' },
})

const below = new CheckGroupV2('below', { name: 'Below' })
`
    await declare('api.check.ts', source, () => {
      new CheckGroupV2('above', { name: 'Above' })
      new ApiCheck('api', { name: 'API', request })
      new ApiCheck('other', { name: 'Other', request })
      new CheckGroupV2('below', { name: 'Below' })
    })
    const plan = await planWriteBack({
      diff: [
        checkEntry(41, { $ref: 'above' }, null),
        { ...checkEntry(42, { $ref: 'below' }, null), logicalId: 'other' },
        known('check-group', 'above', 41), known('check-group', 'below', 42),
      ],
      project,
      cwd: dir,
    })
    // The check that names `above` already does.
    expect(plan.applied).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check other group: CheckGroupV2 \'below\' is declared after this construct in api.check.ts; move it above to write this change',
    ])
  })

  it('refuses a group another file declares without exporting it, saying how to export it', async () => {
    await declare('groups.ts', `import { CheckGroupV2 } from 'checkly/constructs'

const hidden = new CheckGroupV2('hidden', { name: 'Hidden' })
`, () => new CheckGroupV2('hidden', { name: 'Hidden' }))
    await declareCheck('')
    const plan = await planWriteBack({
      diff: [checkEntry(42, { $ref: 'hidden' }, null), known('check-group', 'hidden', 42)],
      project,
      cwd: dir,
    })
    expect(plan.files).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check api group: the CheckGroupV2 \'hidden\' in groups.ts is not exported; '
      + 'export it (`export const hidden = new CheckGroupV2(...)`) and deploy again to write this change',
    ])
  })

  it('writes a group the project holds as an exported fromId() variable by it, importing it', async () => {
    await declare('refs.ts', `import { CheckGroupV2 } from 'checkly/constructs'

export const shared = CheckGroupV2.fromId(42)
`, () => CheckGroupV2.fromId(42))
    await declareCheck(`\n  group: CheckGroupV2.fromId(1),`)
    const byRef = await planWriteBack({
      diff: [checkEntry(42, { $ref: 'check-group-42' }), known('check-group', 'check-group-42', 42)],
      project,
      cwd: dir,
    })
    expect(byRef.skipped.map(describeSkip)).toEqual([])
    expect(byRef.applied.map(line => line.rendered)).toEqual(['shared'])
    expect(byRef.files[0].text).toContain('import { shared } from \'./refs\'\n')
    // Reported by its physical id, it is the same resource.
    const byPhysicalId = await planWriteBack({ diff: [checkEntry(42, { $id: '42' })], project, cwd: dir })
    expect(byPhysicalId.applied.map(line => line.rendered)).toEqual(['shared'])
  })

  it('spells a group the project references by id without a variable it can import, or does not declare, with fromId', async () => {
    await declare('refs.ts', `import { CheckGroupV2 } from 'checkly/constructs'

const shared = CheckGroupV2.fromId(42)
`, () => CheckGroupV2.fromId(42))
    await declareCheck(`\n  group: CheckGroupV2.fromId(1),`)
    const byRef = await planWriteBack({
      diff: [checkEntry(42, { $ref: 'check-group-42' }), known('check-group', 'check-group-42', 42)],
      project,
      cwd: dir,
    })
    // Not exported: written as the reference it is, never refused.
    expect(byRef.skipped.map(describeSkip)).toEqual([])
    expect(byRef.applied.map(line => line.rendered)).toEqual(['CheckGroupV2.fromId(42)'])
    // A numeric id arrives as a string.
    const byId = await planWriteBack({ diff: [checkEntry(43, { $id: '43' })], project, cwd: dir })
    expect(byId.skipped.map(describeSkip)).toEqual([])
    expect(byId.applied.map(line => line.rendered)).toEqual(['CheckGroupV2.fromId(43)'])
  })

  it('writes a status page by its uuid, and a parent and a rule\'s page by variable', async () => {
    const source = `import { StatusPageV3, StatusPageV3Component, StatusPageV3AutomationRule } from 'checkly/constructs'

const page = new StatusPageV3('page', { name: 'Page', url: 'page' })
const parent = new StatusPageV3Component('parent', { statusPage: page, name: 'Parent', type: 'GROUP' })
new StatusPageV3Component('child', { statusPage: page, name: 'Child' })
new StatusPageV3AutomationRule('rule', { statusPage: StatusPageV3.fromId('p0'), name: 'Rule', firstUpdate: 'a', lastUpdate: 'b' })
`
    await declare('pages.ts', source, () => {
      const page = new StatusPageV3('page', { name: 'Page', url: 'page' })
      new StatusPageV3Component('parent', { statusPage: page, name: 'Parent', type: 'GROUP' })
      new StatusPageV3Component('child', { statusPage: page, name: 'Child' })
      new StatusPageV3AutomationRule('rule', { statusPage: StatusPageV3.fromId('p0'), name: 'Rule', firstUpdate: 'a', lastUpdate: 'b' })
    })
    const uuid = '3f1b2c4d-0000-4000-8000-000000000001'
    const plan = await planWriteBack({
      diff: [
        known('status-page', 'page', 'p1'), known('status-page-component', 'parent', 'c1'),
        entry('status-page-component', 'child', { statusPageId: uuid, parentId: 'c1' }, [
          remote('/statusPageId', { $ref: 'page' }, { $id: uuid }), remote('/parentId', null, { $ref: 'parent' }),
        ]),
        entry('status-page-automation-rule', 'rule', { statusPageId: 'p1' }, [
          remote('/statusPageId', { $id: 'p0' }, { $ref: 'page' }),
        ]),
      ],
      project,
      cwd: dir,
    })
    expect(plan.skipped.map(describeSkip)).toEqual([])
    expect(plan.applied.map(line => [line.logicalId, line.property, line.previous, line.rendered])).toEqual([
      ['child', 'statusPage', 'page', `StatusPageV3.fromId('${uuid}')`],
      ['child', 'parent', undefined, 'parent'],
      ['rule', 'statusPage', 'StatusPageV3.fromId(\'p0\')', 'page'],
    ])
  })

  it('refuses an expression it cannot replace, a removed group or parent, and a $ref whose id disagrees', async () => {
    const source = `import { ApiCheck, CheckGroupV2, StatusPageV3, StatusPageV3Component } from 'checkly/constructs'

const groups = [CheckGroupV2.fromId(1)]
new ApiCheck('computed', { name: 'Computed', request: { url: 'https://example.com', method: 'GET' }, group: groups[0] })
new ApiCheck('removed', { name: 'Removed', request: { url: 'https://example.com', method: 'GET' }, group: groups[0] })
new ApiCheck('moved', { name: 'Moved', request: { url: 'https://example.com', method: 'GET' }, group: CheckGroupV2.fromId(1) })
new ApiCheck('unknown', { name: 'Unknown', request: { url: 'https://example.com', method: 'GET' }, group: CheckGroupV2.fromId(1) })
new StatusPageV3Component('child', { statusPage: StatusPageV3.fromId('p'), name: 'Child', parent: StatusPageV3Component.fromId('c') })
`
    await declare('api.check.ts', source, () => {
      for (const logicalId of ['computed', 'removed', 'moved', 'unknown']) {
        new ApiCheck(logicalId, { name: logicalId, request })
      }
      new CheckGroupV2('backend', { name: 'Backend' })
      new StatusPageV3Component('child', { statusPage: StatusPageV3.fromId('p'), name: 'Child' })
    })
    const check = (logicalId: string, groupId: unknown, reported: unknown): DiffEntry =>
      ({ ...checkEntry(groupId, reported), logicalId })
    const plan = await planWriteBack({
      diff: [
        check('computed', 42, { $id: '42' }),
        check('removed', null, null),
        // The plan reports `backend` under another id than `before` holds.
        check('moved', 42, { $ref: 'backend' }),
        // No entry for `elsewhere`.
        check('unknown', 42, { $ref: 'elsewhere' }),
        known('check-group', 'backend', 43),
        entry('status-page-component', 'child', { statusPageId: 'p', parentId: null }, [remote('/parentId', { $id: 'c' }, null)]),
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    // Planning refuses first; the splicer, which reads the code, after.
    expect(plan.skipped.map(describeSkip)).toEqual([
      'check removed group: the group was removed in Checkly; remove group from the code by hand',
      'check moved group: Checkly reported two different current values',
      'check unknown group: Checkly reported two different current values',
      'status-page-component child parent: the parent was removed in Checkly; remove parent from the code by hand',
      'check computed group: group is spelled with an expression this tool cannot replace',
    ])
  })

  it('refuses a status page removed in Checkly, and a page id that disagrees', async () => {
    const source = `import { StatusPageV3, StatusPageV3Component, StatusPageV3AutomationRule } from 'checkly/constructs'

new StatusPageV3Component('orphan', { statusPage: StatusPageV3.fromId('p'), name: 'Orphan' })
new StatusPageV3Component('moved', { statusPage: StatusPageV3.fromId('p'), name: 'Moved' })
new StatusPageV3AutomationRule('rule', { statusPage: StatusPageV3.fromId('p'), name: 'Rule', firstUpdate: 'a', lastUpdate: 'b' })
`
    await declare('pages.ts', source, () => {
      new StatusPageV3Component('orphan', { statusPage: StatusPageV3.fromId('p'), name: 'Orphan' })
      new StatusPageV3Component('moved', { statusPage: StatusPageV3.fromId('p'), name: 'Moved' })
      new StatusPageV3AutomationRule('rule', { statusPage: StatusPageV3.fromId('p'), name: 'Rule', firstUpdate: 'a', lastUpdate: 'b' })
    })
    const plan = await planWriteBack({
      diff: [
        entry('status-page-component', 'orphan', { statusPageId: null }, [remote('/statusPageId', { $id: 'p' }, null)]),
        // `before` holds another page than the change reports.
        entry('status-page-component', 'moved', { statusPageId: 'p2' }, [remote('/statusPageId', { $id: 'p' }, { $id: 'p3' })]),
        entry('status-page-automation-rule', 'rule', { statusPageId: null }, [remote('/statusPageId', { $id: 'p' }, null)]),
      ],
      project,
      cwd: dir,
    })
    expect(plan.applied).toEqual([])
    expect(plan.skipped.map(describeSkip)).toEqual([
      'status-page-component orphan statusPage: the status page was removed in Checkly; remove statusPage from the code by hand',
      'status-page-component moved statusPage: Checkly reported two different current values',
      'status-page-automation-rule rule statusPage: the status page was removed in Checkly; remove statusPage from the code by hand',
    ])
  })
})

describe('an automation rule\'s components', () => {
  /**
   * The key the backend gives a set element: the shortest prefix, six
   * characters here, of the digest of its identity reference.
   */
  const setKey = (identity: { $ref: string } | { $id: string }) => setIdentityDigest(identity).slice(0, 6)
  const PAGES = `import { StatusPageV3, StatusPageV3Component } from 'checkly/constructs'

export const page = new StatusPageV3('page', { name: 'Page', url: 'page' })
export const api = new StatusPageV3Component('api', { statusPage: page, name: 'API' })
export const web = new StatusPageV3Component('web', { statusPage: page, name: 'Web' })
const hidden = new StatusPageV3Component('hidden', { statusPage: page, name: 'Hidden' })
`
  const RULE = (components: string, imported = 'page, api') => `import { StatusPageV3AutomationRule, StatusPageV3Component } from 'checkly/constructs'
import { ${imported} } from './pages'

new StatusPageV3AutomationRule('rule', {
  statusPage: page,
  name: 'Rule',
  firstUpdate: 'a',
  lastUpdate: 'b',
  components: ${components},
})
`
  const known = (type: string, logicalId: string, physicalId: string): DiffEntry =>
    ({ ...entry(type, logicalId, {}, []), physicalId })
  const KNOWN = [
    known('status-page', 'page', 'p1'), known('status-page-component', 'api', 'c-api'),
    known('status-page-component', 'web', 'c-web'), known('status-page-component', 'hidden', 'c-hidden'),
  ]
  const ruleEntry = (components: unknown[], changes: DiffChange[]): DiffEntry =>
    entry('status-page-automation-rule', 'rule', { statusPageId: 'p1', components }, changes)
  const API = setKey({ $ref: 'api' })
  const WEB = setKey({ $ref: 'web' })

  async function declareRule (components: string, imported?: string) {
    await declare('pages.ts', PAGES, () => {
      const page = new StatusPageV3('page', { name: 'Page', url: 'page' })
      new StatusPageV3Component('api', { statusPage: page, name: 'API' })
      new StatusPageV3Component('web', { statusPage: page, name: 'Web' })
      new StatusPageV3Component('hidden', { statusPage: page, name: 'Hidden' })
    })
    await declare('rule.ts', RULE(components, imported), () => {
      new StatusPageV3AutomationRule('rule', {
        statusPage: StatusPageV3.fromId('p1'), name: 'Rule', firstUpdate: 'a', lastUpdate: 'b',
      })
    })
  }
  const plan = (rule: DiffEntry) => planWriteBack({ diff: [...KNOWN, rule], project, cwd: dir })

  it('writes an impact changed in Checkly over a shorthand member, under the name the file imports it by', async () => {
    await declareRule('[{ component, targetImpact: \'MAJOR_OUTAGE\' }]', 'page, api as component')
    // The key the backend gives `{ "$ref": "api" }`, as a literal: computed
    // once with node by the algorithm of `setIdentityDigest` and
    // `setIdentityKeys` in the monorepo's
    // apps/backend/api/src/modules/project-diff/hashing.ts, so a change to
    // either side's derivation fails here.
    const result = await plan(ruleEntry([{ componentId: 'c-api', targetImpact: 'PARTIAL_OUTAGE' }], [
      remote('/components/lbr90K/targetImpact', 'MAJOR_OUTAGE', 'PARTIAL_OUTAGE'),
    ]))
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(result.applied.map(line => [line.property, line.previous, line.rendered])).toEqual([[
      'components', '[{ component, targetImpact: \'MAJOR_OUTAGE\' }]',
      '[{ component, targetImpact: \'PARTIAL_OUTAGE\' }]',
    ]])
  })

  it('writes a component added in Checkly, importing it, and a resource the project does not declare by id', async () => {
    await declareRule('[{ component: api, targetImpact: \'MAJOR_OUTAGE\' }, { component: StatusPageV3Component.fromId(\'c-old\'), targetImpact: \'MAJOR_OUTAGE\' }]')
    const other = setKey({ $id: 'c-other' })
    const result = await plan(ruleEntry([
      { componentId: 'c-api', targetImpact: 'MAJOR_OUTAGE' },
      { componentId: 'c-web', targetImpact: 'DEGRADED_PERFORMANCE' },
      { componentId: 'c-other', targetImpact: 'MAJOR_OUTAGE' },
    ], [
      { path: `/components/${WEB}/componentId`, origin: 'remote', after: { $ref: 'web' } },
      { path: `/components/${WEB}/targetImpact`, origin: 'remote', after: 'DEGRADED_PERFORMANCE' },
      { path: `/components/${other}/componentId`, origin: 'remote', after: { $id: 'c-other' } },
      { path: `/components/${other}/targetImpact`, origin: 'remote', after: 'MAJOR_OUTAGE' },
      { path: `/components/${setKey({ $id: 'c-old' })}/componentId`, origin: 'remote', before: { $id: 'c-old' } },
      { path: `/components/${setKey({ $id: 'c-old' })}/targetImpact`, origin: 'remote', before: 'MAJOR_OUTAGE' },
    ]))
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(result.applied.map(line => line.rendered)).toEqual([
      '[{ component: api, targetImpact: \'MAJOR_OUTAGE\' }, { component: web, targetImpact: \'DEGRADED_PERFORMANCE\' }, '
      + '{ component: StatusPageV3Component.fromId(\'c-other\'), targetImpact: \'MAJOR_OUTAGE\' }]',
    ])
    // The file imports from `./pages` already; the new name joins that import.
    expect(result.files[0].text).toContain('import { page, api, web } from \'./pages\'\n')
  })

  it('keys a component the project refers to by id under the logical id its fromId gives it', async () => {
    await declare('pages.ts', PAGES, () => {})
    await declare('rule.ts', RULE('[{ component: StatusPageV3Component.fromId(\'c-old\'), targetImpact: \'MAJOR_OUTAGE\' }]'), () => {
      StatusPageV3Component.fromId('c-old')
      new StatusPageV3AutomationRule('rule', {
        statusPage: StatusPageV3.fromId('p1'), name: 'Rule', firstUpdate: 'a', lastUpdate: 'b',
      })
    })
    // No plan entry names `c-old`; only the project's `fromId` construct does.
    const result = await plan(ruleEntry([{ componentId: 'c-old', targetImpact: 'PARTIAL_OUTAGE' }], [
      remote(`/components/${setKey({ $ref: 'status-page-component-c-old' })}/targetImpact`, 'MAJOR_OUTAGE', 'PARTIAL_OUTAGE'),
    ]))
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(result.applied.map(line => line.rendered))
      .toEqual(['[{ component: StatusPageV3Component.fromId(\'c-old\'), targetImpact: \'PARTIAL_OUTAGE\' }]'])
  })

  it('digests a set identity the way the backend does', () => {
    // Computed once with node by `setIdentityDigest` in the monorepo's
    // apps/backend/api/src/modules/project-diff/hashing.ts.
    expect(setIdentityDigest({ $ref: 'api' })).toBe('lbr90KDEZ6d3TqR5a52AMmiF0UJ1sk6Fi5SfKiYrYfQ')
    expect(setIdentityDigest({ $id: 'c-other' })).toBe('lOQ-Mdu3wtRst0ZKL-yffCyAPimcCzWmy_oOBLvhDlM')
  })

  it('writes a component removed in Checkly', async () => {
    await declareRule('[{ component: api, targetImpact: \'MAJOR_OUTAGE\' }]')
    const result = await plan(ruleEntry([], [
      { path: '/components', origin: 'remote', after: [] },
      { path: `/components/${API}/componentId`, origin: 'remote', before: { $ref: 'api' } },
      { path: `/components/${API}/targetImpact`, origin: 'remote', before: 'MAJOR_OUTAGE' },
    ]))
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(result.applied.map(line => [line.previous, line.rendered]))
      .toEqual([['[{ component: api, targetImpact: \'MAJOR_OUTAGE\' }]', '[]']])
  })

  it('refuses a component the project declares without exporting it', async () => {
    await declareRule('[]')
    const result = await plan(ruleEntry([{ componentId: 'c-hidden', targetImpact: 'MAJOR_OUTAGE' }], [
      { path: `/components/${setKey({ $ref: 'hidden' })}/componentId`, origin: 'remote', after: { $ref: 'hidden' } },
      { path: `/components/${setKey({ $ref: 'hidden' })}/targetImpact`, origin: 'remote', after: 'MAJOR_OUTAGE' },
    ]))
    expect(result.files).toEqual([])
    expect(result.skipped.map(describeSkip)).toEqual([
      'status-page-automation-rule rule components: the StatusPageV3Component \'hidden\' in pages.ts is not exported; '
      + 'export it (`export const hidden = new StatusPageV3Component(...)`) and deploy again to write this change',
    ])
  })

  it('refuses a list the code changed too, a change that disagrees, and a list it cannot replace', async () => {
    await declareRule('[{ component: api, targetImpact: \'MAJOR_OUTAGE\' }]')
    const local = await plan(ruleEntry([{ componentId: 'c-api', targetImpact: 'PARTIAL_OUTAGE' }], [
      remote(`/components/${API}/targetImpact`, 'MAJOR_OUTAGE', 'PARTIAL_OUTAGE'),
      { path: `/components/${WEB}/componentId`, origin: 'code', after: { $ref: 'web' } },
    ]))
    expect(local.skipped.map(describeSkip)).toEqual([
      'status-page-automation-rule rule components: your code also changed it since the last deploy; merge by hand',
    ])
    // `before` holds another impact than the change reports, and a key that names no held component.
    for (const changes of [
      [remote(`/components/${API}/targetImpact`, 'MAJOR_OUTAGE', 'DEGRADED_PERFORMANCE')],
      [{ path: `/components/${WEB}/targetImpact`, origin: 'remote', after: 'MAJOR_OUTAGE' } as DiffChange],
    ]) {
      const disagreeing = await plan(ruleEntry([{ componentId: 'c-api', targetImpact: 'PARTIAL_OUTAGE' }], changes))
      expect(disagreeing.skipped.map(describeSkip)).toEqual([
        'status-page-automation-rule rule components: Checkly reported two different current values',
      ])
    }
    await declare('rule.ts', RULE('[api, web].map(component => ({ component, targetImpact: \'MAJOR_OUTAGE\' }))'), () => {})
    const computed = await plan(ruleEntry([{ componentId: 'c-api', targetImpact: 'PARTIAL_OUTAGE' }], [
      remote(`/components/${API}/targetImpact`, 'MAJOR_OUTAGE', 'PARTIAL_OUTAGE'),
    ]))
    expect(computed.skipped.map(describeSkip)).toEqual([
      'status-page-automation-rule rule components: components is spelled with an expression this tool cannot replace',
    ])
  })
})

describe('a maintenance window linked to a v2 status page', () => {
  const V2_PAGE_ID = '55555555-5555-4555-8555-555555555555'
  const SERVICE_ID = '44444444-4444-4444-8444-444444444444'
  const dates = { startsAt: new Date('2026-01-01T00:00:00.000Z'), endsAt: new Date('2026-01-02T00:00:00.000Z') }
  const HEAD = `import { MaintenanceWindow, StatusPage, StatusPageService, StatusPageV3 } from 'checkly/constructs'`
  const windowSource = (links: string) => `
new MaintenanceWindow('mw', {
  name: 'MW',
  tags: ['a'],
  startsAt: new Date('2026-01-01T00:00:00.000Z'),
  endsAt: new Date('2026-01-02T00:00:00.000Z'),
  statusPageVisibility: {
    enabled: true,
    severity: 'MINOR',
    ${links}
  },
})
`
  /** Declares the window `mw` in `window.check.ts`, linked as `links` builds it and `spelled` spells it. */
  const declareWindow = (preamble: string, spelled: string, links: () => object) =>
    declare('window.check.ts', `${HEAD}\n${preamble}\n${windowSource(spelled)}`, () => {
      new MaintenanceWindow('mw', {
        name: 'MW', tags: ['a'], ...dates,
        statusPageVisibility: { enabled: true, severity: 'MINOR', ...links() },
      })
    })
  const known = (type: string, logicalId: string, physicalId: string): DiffEntry =>
    ({ ...entry(type, logicalId, {}, []), physicalId })
  const v2Auxiliary = [{ type: 'status-page', physicalId: V2_PAGE_ID, payload: { id: V2_PAGE_ID, name: 'Legacy', version: 2 } }]
  /** The window as Checkly has it, linked to `statusPageIds`. */
  const window = (changes: DiffChange[], statusPageIds: string[], held: Record<string, unknown> = {}) =>
    entry('maintenance-window', 'mw', {
      id: 'mw-uuid',
      name: 'MW',
      tags: ['a'],
      startsAt: '2026-01-01T00:00:00.000Z',
      endsAt: '2026-01-02T00:00:00.000Z',
      statusPageVisibility: {
        enabled: true,
        severity: 'MAJOR',
        affectAllServices: false,
        statusPageIds,
        serviceIds: [SERVICE_ID],
        componentConfigs: [],
        ...held,
      },
    }, changes)
  const severity = () => remote('/statusPageVisibility/severity', 'MINOR', 'MAJOR')
  const key = (identity: { $ref: string } | { $id: string }) => setIdentityDigest(identity).slice(0, 6)
  const V2_KEY = key({ $id: V2_PAGE_ID })
  const linkedV2 = (): DiffChange =>
    ({ path: `/statusPageVisibility/statusPageIds/${V2_KEY}`, origin: 'remote', after: { $id: V2_PAGE_ID } })
  const unlinkedV2 = (): DiffChange =>
    ({ path: `/statusPageVisibility/statusPageIds/${V2_KEY}`, origin: 'remote', before: { $id: V2_PAGE_ID } })
  /** The `statusPages` written, without layout: `[a,b]`. */
  const statusPagesLine = (result: Awaited<ReturnType<typeof planWriteBack>>) =>
    result.applied.find(line => line.property === 'statusPageVisibility.statusPages')?.rendered
      .replace(/\s+/g, '').replace(/,]$/, ']')

  describe('held in the code as StatusPage.fromId()', () => {
    beforeEach(() => declareWindow(
      'const page = new StatusPageV3(\'acme\', { name: \'ACME\', url: \'acme\' })\nconst legacy = StatusPage.fromId(\''
      + V2_PAGE_ID + '\')',
      `statusPages: [page, legacy],\n    services: [StatusPageService.fromId('${SERVICE_ID}')],`,
      () => {
        const page = new StatusPageV3('acme', { name: 'ACME', url: 'acme' })
        return { statusPages: [page, StatusPage.fromId(V2_PAGE_ID)], services: [StatusPageService.fromId(SERVICE_ID)] }
      },
    ))
    const ACME = known('status-page', 'acme', 'acme-uuid')

    it('writes a setting changed in Checkly and leaves the links the code holds alone', async () => {
      const result = await planWriteBack({
        diff: [ACME, window([severity()], ['acme-uuid', V2_PAGE_ID])], project, cwd: dir, auxiliary: v2Auxiliary,
      })
      expect(result.skipped).toEqual([])
      expect(result.applied.map(line => [line.property, line.previous, line.rendered])).toEqual([
        ['statusPageVisibility.severity', '\'MINOR\'', '\'MAJOR\''],
      ])
      expect(result.files[0].text).toContain('    severity: \'MAJOR\',\n    statusPages: [page, legacy],')
    })

    it('offers nothing for a link to the page Checkly reports that the code already holds', () => {
      expect(hasWritableChanges([ACME, window([linkedV2()], ['acme-uuid', V2_PAGE_ID])], project)).toBe(false)
    })

    it('replaces the links when Checkly unlinked the page, dropping the StatusPage.fromId() variable', async () => {
      const result = await planWriteBack({
        diff: [ACME, window([unlinkedV2()], ['acme-uuid'])], project, cwd: dir, auxiliary: v2Auxiliary,
      })
      expect(result.skipped).toEqual([])
      expect(statusPagesLine(result)).toBe('[page]')
    })

    it('writes a page the project holds as a StatusPage.fromId() variable above the window by that variable', async () => {
      const unlinkedAcme: DiffChange = {
        path: `/statusPageVisibility/statusPageIds/${key({ $ref: 'acme' })}`, origin: 'remote', before: { $ref: 'acme' },
      }
      const result = await planWriteBack({ diff: [ACME, window([unlinkedAcme], [V2_PAGE_ID])], project, cwd: dir })
      expect(result.skipped).toEqual([])
      expect(statusPagesLine(result)).toBe('[legacy]')
    })
  })

  describe('held in the code as an inline StatusPage.fromId()', () => {
    beforeEach(() => declareWindow(
      'const page = new StatusPageV3(\'acme\', { name: \'ACME\', url: \'acme\' })',
      `statusPages: [page, StatusPage.fromId('${V2_PAGE_ID}')],\n    services: [StatusPageService.fromId('${SERVICE_ID}')],`,
      () => {
        const page = new StatusPageV3('acme', { name: 'ACME', url: 'acme' })
        return { statusPages: [page, StatusPage.fromId(V2_PAGE_ID)], services: [StatusPageService.fromId(SERVICE_ID)] }
      },
    ))
    const ACME = known('status-page', 'acme', 'acme-uuid')

    it('writes a page the project references by StatusPage.fromId() by that class, without an auxiliary entry', async () => {
      const unlinkedAcme: DiffChange = {
        path: `/statusPageVisibility/statusPageIds/${key({ $ref: 'acme' })}`, origin: 'remote', before: { $ref: 'acme' },
      }
      const result = await planWriteBack({ diff: [ACME, window([unlinkedAcme], [V2_PAGE_ID])], project, cwd: dir })
      expect(result.skipped).toEqual([])
      expect(statusPagesLine(result)).toBe(`[StatusPage.fromId('${V2_PAGE_ID}')]`)
    })
  })

  describe('not referenced by the project', () => {
    beforeEach(() => declareWindow(
      'const page = new StatusPageV3(\'acme\', { name: \'ACME\', url: \'acme\' })',
      `statusPages: [page],\n    services: [StatusPageService.fromId('${SERVICE_ID}')],`,
      () => {
        const page = new StatusPageV3('acme', { name: 'ACME', url: 'acme' })
        return { statusPages: [page], services: [StatusPageService.fromId(SERVICE_ID)] }
      },
    ))
    const ACME = known('status-page', 'acme', 'acme-uuid')

    it('writes a page Checkly linked as StatusPage.fromId(), as the preview\'s auxiliary entry says', async () => {
      const result = await planWriteBack({
        diff: [ACME, window([linkedV2()], ['acme-uuid', V2_PAGE_ID])], project, cwd: dir, auxiliary: v2Auxiliary,
      })
      expect(result.skipped).toEqual([])
      expect(statusPagesLine(result)).toBe(`[page,StatusPage.fromId('${V2_PAGE_ID}')]`)
    })

    it('refuses the links when nothing tells the linked page\'s generation, whatever statusPageVersions says', async () => {
      const held = window([linkedV2()], ['acme-uuid', V2_PAGE_ID])
      const result = await planWriteBack({
        diff: [ACME, { ...held, before: { ...held.before as object, statusPageVersions: { [V2_PAGE_ID]: 2 } } }],
        project,
        cwd: dir,
      })
      expect(result.skipped.map(describeSkip)).toEqual([
        `maintenance-window mw statusPageVisibility.statusPages: Checkly did not report whether the linked status page ${V2_PAGE_ID} `
        + 'is a v2 or a v3 page; edit statusPageVisibility by hand',
      ])
      expect(result.files).toEqual([])
    })

    it('refuses a component config Checkly holds for a v2 page, which the construct rejects', async () => {
      const result = await planWriteBack({
        diff: [ACME, window([{
          path: `/statusPageVisibility/componentConfigs/${V2_KEY}`, origin: 'remote',
          after: { statusPageId: { $id: V2_PAGE_ID }, affectAllComponents: true },
        }], ['acme-uuid', V2_PAGE_ID], {
          componentConfigs: [{ statusPageId: V2_PAGE_ID, affectAllComponents: true, components: [] }],
        })],
        project,
        cwd: dir,
        auxiliary: v2Auxiliary,
      })
      expect(result.skipped.map(describeSkip)).toContainEqual(
        expect.stringContaining(`component config for the v2 status page ${V2_PAGE_ID}, which shows services, not components`),
      )
      expect(result.files).toEqual([])
    })
  })

  describe('declared in the project as a StatusPage', () => {
    const PAGE = 'new StatusPage(\'legacy\', { name: \'Legacy\', url: \'legacy\', cards: [] })'
    const LEGACY = known('status-page', 'legacy', V2_PAGE_ID)
    const declarePage = (exported: boolean) =>
      declare('pages.ts', `import { StatusPage } from 'checkly/constructs'\n\n${exported ? 'export ' : ''}const legacy = ${PAGE}\n`,
        () => new StatusPage('legacy', { name: 'Legacy', url: 'legacy', cards: [] }))
    const withoutLinks = () => declareWindow('', `services: [StatusPageService.fromId('${SERVICE_ID}')],`,
      () => ({ services: [StatusPageService.fromId(SERVICE_ID)] }))

    it('writes it by the variable declared above the window in the same file', async () => {
      await declare('window.check.ts', `${HEAD}\n\nconst legacy = ${PAGE}\n${windowSource(
        `services: [StatusPageService.fromId('${SERVICE_ID}')],`)}`, () => {
        new StatusPage('legacy', { name: 'Legacy', url: 'legacy', cards: [] })
        new MaintenanceWindow('mw', {
          name: 'MW', tags: ['a'], ...dates,
          statusPageVisibility: { enabled: true, severity: 'MINOR', services: [StatusPageService.fromId(SERVICE_ID)] },
        })
      })
      const result = await planWriteBack({ diff: [LEGACY, window([linkedV2()], [V2_PAGE_ID])], project, cwd: dir })
      expect(result.skipped).toEqual([])
      expect(statusPagesLine(result)).toBe('[legacy]')
    })

    it('imports it from the file that exports it', async () => {
      await declarePage(true)
      await withoutLinks()
      const result = await planWriteBack({ diff: [LEGACY, window([linkedV2()], [V2_PAGE_ID])], project, cwd: dir })
      expect(result.skipped).toEqual([])
      expect(statusPagesLine(result)).toBe('[legacy]')
      expect(result.imports[0].after).toContain('import { legacy } from \'./pages\'')
    })

    it('refuses it when its file does not export it, rather than writing StatusPage.fromId()', async () => {
      await declarePage(false)
      await withoutLinks()
      const result = await planWriteBack({ diff: [LEGACY, window([linkedV2()], [V2_PAGE_ID])], project, cwd: dir })
      expect(result.skipped.map(describeSkip)).toEqual([
        expect.stringContaining('the StatusPage \'legacy\' in pages.ts is not exported'),
      ])
      expect(result.files).toEqual([])
    })
  })
})
