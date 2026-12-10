import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  desiredPropsFor,
  fieldFor,
  fieldsCarryingSecrets,
  patchConstructSource,
  type PatchConstructEntry,
  type PatchConstructResult,
  readConstructStringProp,
  unsupportedResourceReason,
  writableFields,
} from '../index.js'
import * as constructs from '../../constructs/index.js'
import { Project } from '../../constructs/project.js'
import { Session } from '../../constructs/session.js'
import type { DiffChange, DiffEntry, DiffRedaction } from '../../rest/projects.js'
import { planWriteBack, RULES_BY_CLASS } from '../../services/write-back/plan.js'
import { classesOfType, nameOf, namesOf, WRITABLE_RESOURCE_TYPES } from '../../services/write-back/patch-source.js'

const require = createRequire(import.meta.url)

/**
 * `patchConstructSource` and its companions: the deploy write-back for one
 * construct's source text, as Checkly's own services edit constructs kept in
 * a repository.
 */

/**
 * Construct files as Checkly's earlier export templates wrote them into
 * customer repositories, one per template branch, rendered from the
 * canonical resources those templates were tested with. They stay
 * patchable: a construct exported once is synced for as long as it exists.
 */
const EJS: Record<string, string> = require('./fixtures/ejs-constructs.json')

const CHECK_REDACTIONS: DiffRedaction[] = [
  { path: '/environmentVariables/*/value', kind: 'value', when: 'lockedOrSecret' },
  { path: '/request/headers/*/value', kind: 'value', when: 'locked' },
  { path: '/request/basicAuth/password', kind: 'value' },
  { path: '/request/grpcConfig/metadata/*/value', kind: 'value' },
]
const GROUP_REDACTIONS: DiffRedaction[] = [
  { path: '/environmentVariables/*/value', kind: 'value', when: 'lockedOrSecret' },
  { path: '/apiCheckDefaults/headers/*/value', kind: 'value', when: 'locked' },
  { path: '/apiCheckDefaults/basicAuth/password', kind: 'value' },
]
const ALERT_CHANNEL_REDACTIONS: DiffRedaction[] = [
  '/config/apiKey', '/config/webhookSecret', '/config/url', '/config/serviceKey',
  '/config/headers/*/value', '/config/queryParameters/*/value',
].map(path => ({ path, kind: 'value' }))

const RETRY = { type: 'FIXED', baseBackoffSeconds: 60, maxRetries: 2, maxDurationSeconds: 600, sameRegion: true }
const NOTIFICATIONS = { sendRecovery: true, sendFailure: true, sendDegraded: false, sslExpiry: false }
const NO_POLICY = { useGlobalAlertSettings: true, alertSettings: null }

interface CorpusCase {
  fixture: string
  resourceType: string
  logicalId: string
  before: Record<string, unknown>
  redactions?: DiffRedaction[]
}

/**
 * The resource each fixture was exported from, as Checkly holds it in the
 * import format, with its credentials blanked the way a deploy preview
 * blanks them.
 */
const CORPUS: CorpusCase[] = [
  {
    fixture: 'api-check',
    resourceType: 'check',
    logicalId: 'canonical-api-check',
    redactions: CHECK_REDACTIONS,
    before: {
      checkType: 'API', name: 'Team\'s API check', description: 'Canonical fixture', activated: true, muted: false,
      shouldFail: false, runParallel: true, runtimeId: '2025.04', locations: ['us-east-1', 'eu-west-1'],
      tags: ['prod', 'api'], frequency: 10, frequencyOffset: 3, ...NO_POLICY, retryStrategy: RETRY,
      environmentVariables: [
        { key: 'STAGE', value: 'prod', locked: false, secret: false },
        { key: 'API_KEY', value: '', locked: true, secret: false },
        { key: 'TOKEN', value: '', locked: true, secret: true },
      ],
      maxResponseTime: 20000, degradedResponseTime: 5000,
      request: {
        url: 'https://api.example.com/v1/status', method: 'POST', followRedirects: true, skipSSL: false,
        assertions: [
          { source: 'STATUS_CODE', comparison: 'EQUALS', target: '200', property: '', regex: null },
          { source: 'JSON_BODY', comparison: 'EQUALS', target: 'ok', property: '$.status', regex: null },
        ],
        body: '{"ping":true}', bodyType: 'JSON', headers: [{ key: 'X-Custom', value: 'yes' }], queryParameters: [],
        basicAuth: { username: 'user', password: '' },
      },
    },
  },
  {
    fixture: 'browser-check',
    resourceType: 'check',
    logicalId: 'canonical-browser-check',
    redactions: CHECK_REDACTIONS,
    before: {
      checkType: 'BROWSER', name: 'Home page e2e', description: 'Canonical browser fixture', activated: true, muted: true,
      runParallel: false, aiAutoRepairEnabled: true, runtimeId: '2025.04', locations: ['us-east-1'], tags: [],
      sslCheckDomain: 'example.com', frequency: 0, frequencyOffset: 30, ...NO_POLICY,
      environmentVariables: [{ key: 'BASE_URL', value: 'https://example.com', locked: false, secret: false }],
      retryStrategy: { type: 'LINEAR', baseBackoffSeconds: 30, maxRetries: 3, maxDurationSeconds: 900, sameRegion: false },
      script: 'await page.goto(\'/\')',
    },
  },
  {
    fixture: 'multi-step-check',
    resourceType: 'check',
    logicalId: 'canonical-multi-step-check',
    redactions: CHECK_REDACTIONS,
    before: {
      checkType: 'MULTI_STEP', name: 'API flow', description: 'Canonical multi-step fixture', activated: true, muted: false,
      runParallel: true, runtimeId: '2025.04', locations: ['us-east-1', 'eu-west-1'], tags: ['flow'], frequency: 10,
      ...NO_POLICY, retryStrategy: null,
      environmentVariables: [{ key: 'BASE_URL', value: 'https://api.example.com', locked: false, secret: false }],
    },
  },
  {
    fixture: 'heartbeat-check',
    resourceType: 'check',
    logicalId: 'canonical-heartbeat-check',
    redactions: CHECK_REDACTIONS,
    before: {
      checkType: 'HEARTBEAT', name: 'Nightly backup', description: 'Pings after the backup job', activated: true,
      muted: false, tags: ['backup'], ...NO_POLICY,
      heartbeat: { period: 30, periodUnit: 'minutes', grace: 5, graceUnit: 'minutes' },
    },
  },
  {
    fixture: 'tcp-check',
    resourceType: 'check',
    logicalId: 'canonical-tcp-check',
    redactions: CHECK_REDACTIONS,
    before: {
      checkType: 'TCP', name: 'SMTP reachable', description: 'Canonical TCP fixture', activated: true, muted: false,
      shouldFail: false, runParallel: true, locations: ['us-east-1'], tags: ['tcp'], frequency: 5, ...NO_POLICY,
      retryStrategy: RETRY, maxResponseTime: 5000, degradedResponseTime: 4000,
      request: {
        hostname: 'smtp.example.com', port: 587, ipFamily: 'IPv4', data: 'EHLO example.com',
        assertions: [{ source: 'RESPONSE_TIME', comparison: 'LESS_THAN', target: '2000', property: '', regex: null }],
      },
    },
  },
  {
    fixture: 'grpc-check',
    resourceType: 'check',
    logicalId: 'canonical-grpc-check',
    redactions: CHECK_REDACTIONS,
    before: {
      checkType: 'GRPC', name: 'Team\'s gRPC health', description: 'Canonical gRPC fixture', activated: true,
      muted: false, runParallel: false, locations: ['us-east-1'], tags: ['grpc'], frequency: 5, ...NO_POLICY,
      retryStrategy: RETRY, maxResponseTime: 3000, degradedResponseTime: 1500,
      request: {
        url: 'grpc.example.com', port: 443, ipFamily: 'IPv4', skipSSL: false, timeout: 10,
        grpcConfig: {
          mode: 'BEHAVIOR', tls: true, serviceDefinition: 'REFLECTION', method: 'Check',
          protoContent: 'syntax = "proto3";', message: '{"service":"api"}', service: 'grpc.health.v1.Health',
          metadata: [{ key: 'x-env', value: '' }],
        },
        assertions: [{ source: 'RESPONSE_TIME', comparison: 'LESS_THAN', target: '2000', property: '', regex: null }],
      },
    },
  },
  {
    fixture: 'ssl-check',
    resourceType: 'check',
    logicalId: 'canonical-ssl-check',
    redactions: CHECK_REDACTIONS,
    before: {
      checkType: 'SSL', name: 'Certificate expiry', description: 'Canonical SSL fixture', activated: true, muted: true,
      runParallel: true, locations: ['eu-west-1'], tags: ['ssl'], frequency: 60, ...NO_POLICY, retryStrategy: RETRY,
      maxResponseTime: 5000, degradedResponseTime: 3000,
      request: {
        sslConfig: {
          hostname: 'example.com', port: 443, ipFamily: 'IPv6', serverName: 'www.example.com',
          skipChainValidation: false, handshakeTimeoutMs: 5000, alertDaysBeforeExpiry: 14,
        },
        assertions: [],
      },
    },
  },
  {
    fixture: 'traceroute-check',
    resourceType: 'check',
    logicalId: 'canonical-traceroute-check',
    redactions: CHECK_REDACTIONS,
    before: {
      checkType: 'TRACEROUTE', name: 'Edge path', description: 'Canonical traceroute fixture', activated: false,
      muted: false, runParallel: false, locations: ['us-east-1', 'ap-south-1'], tags: [], frequency: 0,
      frequencyOffset: 20, ...NO_POLICY, retryStrategy: RETRY, maxResponseTime: 10000, degradedResponseTime: 8000,
      request: {
        url: 'example.com', protocol: 'TCP', port: 443, ipFamily: 'IPv4', maxHops: 30, maxUnknownHops: 5,
        ptrLookup: true, timeout: 20, assertions: [],
      },
    },
  },
  {
    fixture: 'check-group',
    resourceType: 'check-group',
    logicalId: 'canonical-check-group',
    redactions: GROUP_REDACTIONS,
    before: {
      name: 'Team\'s group', activated: true, muted: false, runParallel: true, runtimeId: '2025.04',
      locations: ['us-east-1', 'eu-west-1'], tags: ['team-a'], concurrency: 3, ...NO_POLICY, retryStrategy: RETRY,
      environmentVariables: [
        { key: 'STAGE', value: 'prod', locked: false, secret: false },
        { key: 'TOKEN', value: '', locked: true, secret: true },
      ],
      apiCheckDefaults: {
        url: 'https://api.example.com', headers: [{ key: 'X-Team', value: 'a' }], queryParameters: [],
        assertions: [{ source: 'STATUS_CODE', comparison: 'EQUALS', target: '200', property: '', regex: null }],
      },
    },
  },
  ...([
    ['email', 'EMAIL', { address: 'oncall@example.com' }],
    ['slack', 'SLACK', { url: '', channel: '#team\'s-alerts' }],
    ['slack_app', 'SLACK_APP', { slackChannels: ['#ops', '#alerts'] }],
    ['sms', 'SMS', { name: 'On-call phone', number: '+15555550100' }],
    ['call', 'CALL', { name: 'Escalation', number: '+15555550101' }],
    ['opsgenie', 'OPSGENIE', { name: 'Opsgenie EU', region: 'EU', priority: 'P2', apiKey: '' }],
    ['pagerduty', 'PAGERDUTY', { account: 'example', serviceName: 'API', serviceKey: '' }],
    ['webhook', 'WEBHOOK', {
      name: 'Ops webhook', webhookType: 'WEBHOOK', method: 'POST', url: '', template: '{"title":"{{ALERT_TITLE}}"}',
      headers: [], queryParameters: [],
    }],
  ] as const).map(([name, type, config]): CorpusCase => ({
    fixture: `alert-channel-${name}`,
    resourceType: 'alert-channel',
    logicalId: `canonical-${name}-channel`,
    redactions: ALERT_CHANNEL_REDACTIONS,
    before: { type, config, ...NOTIFICATIONS, sslExpiryThreshold: 30 },
  })),
  {
    fixture: 'dashboard',
    resourceType: 'dashboard',
    logicalId: 'canonical-dashboard',
    before: {
      tags: ['prod'], customUrl: 'example-status', customDomain: 'status.example.com', logo: 'https://example.com/logo.png',
      favicon: 'https://example.com/favicon.ico', link: 'https://example.com', header: 'Team\'s dashboard',
      description: 'Everything we run', width: 'FULL', refreshRate: 60, paginate: true, paginationRate: 30,
      sortByStatus: false, checksPerPage: 15, useTagsAndOperator: false, hideTags: true, enableIncidents: false,
      expandChecks: false, isPrivate: false, showP95: true, showP99: false, showHeader: true,
      customCSS: '.header { color: red; }',
    },
  },
  {
    fixture: 'maintenance-window',
    resourceType: 'maintenance-window',
    logicalId: 'canonical-maintenance-window',
    before: {
      name: 'Weekly deploy', tags: ['deploy'], startsAt: '2026-09-01T10:00:00.000Z', endsAt: '2026-09-01T11:30:00.000Z',
      repeatInterval: 1, repeatUnit: 'WEEK', repeatCron: null, repeatEndsAt: '2026-12-31T15:45:00.000Z',
    },
  },
  {
    fixture: 'maintenance-window-cron',
    resourceType: 'maintenance-window',
    logicalId: 'canonical-cron-maintenance-window',
    before: {
      name: 'Weekend deploy', tags: [], startsAt: '2026-09-05T20:00:00.000Z', endsAt: '2026-09-05T22:00:00.000Z',
      repeatInterval: null, repeatUnit: null, repeatCron: '0 22 * * 6', repeatEndsAt: null, timezone: 'Europe/Berlin',
    },
  },
  {
    fixture: 'private-location',
    resourceType: 'private-location',
    logicalId: 'canonical-private-location',
    redactions: [{ path: '/proxyUrl', kind: 'value' }],
    before: { name: 'Data center', slugName: 'data-center', icon: 'location', proxyUrl: '' },
  },
  {
    fixture: 'status-page',
    resourceType: 'status-page',
    logicalId: 'canonical-status-page',
    before: {
      name: 'Team\'s status', url: 'example-status', customDomain: 'status.example.com',
      logo: 'https://example.com/logo.png', redirectTo: 'https://example.com', favicon: 'https://example.com/favicon.ico',
      defaultTheme: 'AUTO', cards: [{ name: 'API', services: [{ id: 'svc-1' }] }],
    },
  },
  {
    fixture: 'status-page-v3',
    resourceType: 'status-page',
    logicalId: 'canonical-status-page-v3',
    before: {
      version: 3, name: 'Example status', url: 'example-v3', customDomain: 'status.example.com', description: 'Live status',
      logo: 'https://example.com/logo.png', logoDark: 'https://example.com/logo-dark.png', redirectTo: 'https://example.com',
      favicon: 'https://example.com/favicon.ico', defaultTheme: 'DARK', privacyPolicyLink: 'https://example.com/privacy',
      termsOfServiceLink: 'https://example.com/terms', supportLink: null, footerText: 'Example footer',
      googleAnalyticsTag: 'G-123', allowIndexing: false, themeColors: null,
    },
  },
  {
    fixture: 'status-page-service',
    resourceType: 'status-page-service',
    logicalId: 'canonical-service',
    before: { name: 'Team\'s API' },
  },
]

function patch (
  corpus: CorpusCase, entry: Partial<PatchConstructEntry> = {}, text = EJS[corpus.fixture],
): PatchConstructResult {
  return patchConstructSource(`${corpus.fixture}.ts`, text, {
    resourceType: corpus.resourceType,
    logicalId: corpus.logicalId,
  }, { before: corpus.before, redactions: corpus.redactions ?? [], ...entry })
}

const remote = (path: string, before: unknown, after: unknown, extra: Partial<DiffChange> = {}): DiffChange =>
  ({ path, origin: 'remote', before, after, ...extra })

/**
 * What writing every property changes in each fixture: values the template
 * spelled differently from the construct (a port as a string, the API
 * assertion builder for another check type), and properties Checkly holds
 * that the template left out. Every other property already agrees.
 */
const EVERY_PROPERTY_WRITES: Record<string, string[]> = {
  'tcp-check': ['request.port', 'request.assertions'],
  'grpc-check': ['request.port', 'request.assertions'],
  'check-group': ['alertEscalationPolicy'],
  'alert-channel-email': ['sslExpiryThreshold'],
  'alert-channel-slack': ['sslExpiryThreshold'],
  'alert-channel-slack_app': ['sslExpiryThreshold'],
  'alert-channel-sms': ['sslExpiryThreshold'],
  'alert-channel-call': ['sslExpiryThreshold'],
  'alert-channel-opsgenie': ['sslExpiryThreshold'],
  'alert-channel-pagerduty': ['sslExpiryThreshold'],
  'alert-channel-webhook': ['sslExpiryThreshold', 'webhookType', 'headers', 'queryParameters'],
}

/** A remote change per fixture, to a property every one of them spells. */
interface Rename {
  change: DiffChange
  before: Record<string, unknown>
  property: string
  rendered: string
}

function renameOf (corpus: CorpusCase): Rename {
  const { before } = corpus
  if (corpus.resourceType === 'alert-channel') {
    return {
      change: remote('/sendDegraded', false, true),
      before: { ...before, sendDegraded: true },
      property: 'sendDegraded',
      rendered: 'true',
    }
  }
  if (corpus.resourceType === 'dashboard') {
    return {
      change: remote('/header', before.header, 'Renamed'),
      before: { ...before, header: 'Renamed' },
      property: 'header',
      rendered: '\'Renamed\'',
    }
  }
  return {
    change: remote('/name', before.name, 'Renamed'),
    before: { ...before, name: 'Renamed' },
    property: 'name',
    rendered: '\'Renamed\'',
  }
}

describe('the constructs the earlier export templates wrote', () => {
  it('has a resource for every fixture', () => {
    expect(CORPUS.map(corpus => corpus.fixture).sort()).toEqual(Object.keys(EJS).sort())
  })

  it.each(CORPUS.map(corpus => [corpus.fixture, corpus] as const))('%s: writes every property, with notes only', (_fixture, corpus) => {
    const result = patch(corpus)
    expect(result.skipped.filter(skip => skip.kind !== 'note')).toEqual([])
    expect(result.applied.map(line => line.property)).toEqual(EVERY_PROPERTY_WRITES[corpus.fixture] ?? [])
    expect(result.className).toBeDefined()
    // What was written reads back as what Checkly holds: a second pass has nothing to do.
    const again = patch(corpus, {}, result.text)
    expect(again.applied).toEqual([])
    expect(again.text).toBe(result.text)
  })

  it.each(CORPUS.map(corpus => [corpus.fixture, corpus] as const))('%s: writes a change made in Checkly', (_fixture, corpus) => {
    const { change, before, property, rendered } = renameOf(corpus)
    const result = patch({ ...corpus, before }, { changes: [change] })
    expect(result.skipped).toEqual([])
    expect(result.applied).toMatchObject([{ property, rendered }])
    expect(result.text).not.toBe(EJS[corpus.fixture])
  })

  it('keeps the credentials the code holds where Checkly blanks them', () => {
    const corpus = CORPUS.find(c => c.fixture === 'api-check')!
    const before = structuredClone(corpus.before) as any
    before.environmentVariables[0].value = 'staging'
    before.request.basicAuth.username = 'admin'
    const result = patch({ ...corpus, before })
    expect(result.skipped.filter(skip => skip.kind !== 'note')).toEqual([])
    expect(result.applied.map(line => line.property)).toEqual(['environmentVariables', 'request.basicAuth'])
    // The list is written whole, laid out the way the write-back lays out a list of objects.
    expect(result.text).toMatch(/key: 'STAGE',\s+value: 'staging',/)
    expect(result.text).toMatch(/key: 'API_KEY',\s+value: 'kept-in-code',/)
    expect(result.text).toMatch(/key: 'TOKEN',\s+value: '',/)
    expect(result.text).toMatch(/username: 'admin',\s+password: 'kept-in-code'/)
  })

  it('keeps a URL the code reads from the environment as it is spelled', () => {
    const corpus = CORPUS.find(c => c.fixture === 'alert-channel-slack')!
    const result = patch(corpus)
    expect(result.skipped).toEqual([])
    expect(result.text).toContain('url: new URL(process.env.CHECKLY_ALERT_CHANNEL_1234_URL!),')
  })
})

describe('a credential the code reads from the environment', () => {
  const SLACK = `import { SlackAlertChannel } from 'checkly/constructs'

export const slack = new SlackAlertChannel('slack', {
  url: process.env.SLACK_URL ?? '',
  channel: '#ops',
  sendRecovery: true,
  sendFailure: true,
  sendDegraded: false,
  sslExpiry: false,
  sslExpiryThreshold: 30,
})
`
  const WEBHOOK = `import { WebhookAlertChannel } from 'checkly/constructs'

export const hook = new WebhookAlertChannel('hook', {
  name: 'Hook',
  webhookType: 'WEBHOOK',
  method: 'POST',
  url: process.env.HOOK_URL ?? '',
  template: '{}',
  headers: [{ key: 'Authorization', value: process.env.HOOK_TOKEN ?? '' }],
  queryParameters: [],
  sendRecovery: true,
  sendFailure: true,
  sendDegraded: false,
  sslExpiry: false,
  sslExpiryThreshold: 30,
})
`
  const flags = { sendRecovery: true, sendFailure: true, sendDegraded: false, sslExpiry: false, sslExpiryThreshold: 30 }

  it.each([
    ['Slack', SLACK, 'slack', { type: 'SLACK', config: { url: '', channel: '#ops' }, ...flags }],
    ['webhook', WEBHOOK, 'hook', {
      type: 'WEBHOOK',
      config: {
        name: 'Hook', webhookType: 'WEBHOOK', method: 'POST', url: '', template: '{}',
        headers: [{ key: 'Authorization', value: '' }], queryParameters: [],
      },
      ...flags,
    }],
  ] as const)('on a %s channel is kept as written when every property is written', (_label, source, logicalId, before) => {
    const result = patchConstructSource('channel.ts', source, { resourceType: 'alert-channel', logicalId }, {
      before, redactions: ALERT_CHANNEL_REDACTIONS,
    })
    expect(result).toEqual({ text: source, applied: [], skipped: [], className: expect.any(String) })
  })

  it('keeps the code\'s spelling of a credential in a list it writes', () => {
    // A header removed in Checkly: the list is written without it, the
    // remaining one as the code spells it.
    const source = WEBHOOK.replace(
      'headers: [{ key: \'Authorization\', value: process.env.HOOK_TOKEN ?? \'\' }],',
      'headers: [{ key: \'Authorization\', value: process.env.HOOK_TOKEN ?? \'\' }, { key: \'X-Old\', value: \'x\' }],',
    )
    const result = patchConstructSource('channel.ts', source, { resourceType: 'alert-channel', logicalId: 'hook' }, {
      before: { type: 'WEBHOOK', config: { name: 'Hook', url: '', headers: [{ key: 'Authorization', value: '' }] } },
      redactions: ALERT_CHANNEL_REDACTIONS,
      changes: [remote('/config/headers',
        [{ key: 'Authorization', value: { $masked: 'same' } }, { key: 'X-Old', value: { $masked: 'same' } }],
        [{ key: 'Authorization', value: { $masked: 'same' } }])],
    })
    expect(result.skipped).toEqual([])
    expect(result.applied).toMatchObject([{ property: 'headers' }])
    expect(result.text).toBe(WEBHOOK)
  })

  it('refuses a credential the code reaches through something it cannot read, apart from one it does not hold', () => {
    const base = `import { ApiCheck } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  environmentVariables: ENV,
  request: { url: 'https://example.com', method: 'GET' },
})
`
    const entry: PatchConstructEntry = {
      before: { checkType: 'API', environmentVariables: [{ key: 'A', value: 'b' }, { key: 'T', value: '', locked: true }] },
      redactions: CHECK_REDACTIONS,
      changes: [remote('/environmentVariables',
        [{ key: 'A', value: 'a' }, { key: 'T', value: { $masked: 'same' }, locked: true }],
        [{ key: 'A', value: 'b' }, { key: 'T', value: { $masked: 'same' }, locked: true }])],
    }
    const run = (env: string) => patchConstructSource('api.ts', base.replace('ENV', env), {
      resourceType: 'check', logicalId: 'api',
    }, entry).skipped
    const skip = (reason: string, kind: string) => [{ property: 'environmentVariables', field: 'environmentVariables', reason, kind }]
    expect(run('vars')).toEqual(skip('environmentVariables is the variable vars, not a list literal', 'refused'))
    expect(run('[...base, { key: \'A\', value: \'a\' }]')).toEqual(skip('environmentVariables spreads another list', 'refused'))
    expect(run('[{ key: \'T\', value: \'x\', locked: true }, { key: \'T\', value: \'y\', locked: true }]'))
      .toEqual(skip('environmentVariables[T] is set twice in the code', 'refused'))
    expect(run('[{ key: \'T\', value: TOKEN }]')).toEqual([])
    expect(run('[{ key: \'A\', value: \'a\' }]'))
      .toEqual(skip('contains a locked or secret value that Checkly does not return', 'secret'))
  })

  it('keeps a credential of the code whatever redaction table it is given', () => {
    const source = `import { SlackAlertChannel } from 'checkly/constructs'

new SlackAlertChannel('slack', { url: 'https://hooks.example.com/in-code', channel: '#ops' })
`
    const before = { type: 'SLACK', config: { url: '', channel: '#alerts' } }
    const changes = [remote('/config/channel', '#ops', '#alerts')]
    // An empty table: the write-back's own credential table still applies.
    const empty = patchConstructSource('slack.ts', source, { resourceType: 'alert-channel', logicalId: 'slack' }, {
      before, redactions: [],
    })
    expect(empty.skipped).toEqual([])
    expect(empty.text).toBe(source.replace('\'#ops\'', '\'#alerts\''))
    // No table at all, as a JavaScript caller may pass: nothing is written.
    const none = patchConstructSource('slack.ts', source, { resourceType: 'alert-channel', logicalId: 'slack' }, {
      before, changes,
    } as unknown as PatchConstructEntry)
    expect(none).toEqual({
      text: source,
      applied: [],
      skipped: [{ reason: 'Checkly did not report which of its values are secret', kind: 'refused' }],
      className: 'SlackAlertChannel',
    })
    const nullTable = patchConstructSource('slack.ts', source, { resourceType: 'alert-channel', logicalId: 'slack' }, {
      before, changes, redactions: null,
    } as unknown as PatchConstructEntry)
    expect(nullTable).toEqual(none)
  })

  it('has nothing to keep for an empty credential the code leaves out', () => {
    const check = patchConstructSource('a.ts',
      'import { ApiCheck } from \'checkly/constructs\'\nnew ApiCheck(\'a\', { name: \'A\', request: { url: \'https://x\', method: \'GET\' } })\n',
      { resourceType: 'check', logicalId: 'a' }, {
        before: { checkType: 'API', name: 'A', request: { url: 'https://x', method: 'GET', basicAuth: { username: '', password: '' } } },
        redactions: [],
      })
    expect(check.skipped.filter(skip => skip.kind !== 'note')).toEqual([])
    expect(check.applied.map(line => line.property)).not.toContain('request.basicAuth')
    const location = patchConstructSource('pl.ts',
      'import { PrivateLocation } from \'checkly/constructs\'\nnew PrivateLocation(\'pl\', { name: \'PL\', slugName: \'pl\' })\n',
      { resourceType: 'private-location', logicalId: 'pl' }, {
        before: { name: 'PL', slugName: 'pl', icon: 'location', proxyUrl: '' }, redactions: [],
      })
    // A whole value that is the credential: the API blanks a real one to '', so it is not known to be empty.
    expect(location.skipped).toEqual([{
      property: 'proxyUrl', field: 'proxyUrl', reason: 'contains a locked or secret value that Checkly does not return', kind: 'secret',
    }])
    expect(location.applied.map(line => line.property)).toEqual(['icon'])
    const none = patchConstructSource('pl.ts',
      'import { PrivateLocation } from \'checkly/constructs\'\nnew PrivateLocation(\'pl\', { name: \'PL\', slugName: \'pl\' })\n',
      { resourceType: 'private-location', logicalId: 'pl' }, {
        before: { name: 'PL', slugName: 'pl', proxyUrl: null }, redactions: [],
      })
    expect(none.skipped).toEqual([])
    // A proxy Checkly holds none of, which the code sets, is the account's
    // state: not a credential to keep, and nothing is removed from the code.
    const withProxy = 'import { PrivateLocation } from \'checkly/constructs\'\n'
      + 'new PrivateLocation(\'pl\', { name: \'PL\', slugName: \'pl\', proxyUrl: process.env.PROXY })\n'
    const removed = patchConstructSource('pl.ts', withProxy, { resourceType: 'private-location', logicalId: 'pl' }, {
      before: { name: 'PL', slugName: 'pl', proxyUrl: null }, redactions: [],
    })
    expect(removed.skipped).toEqual([{
      property: 'proxyUrl', field: 'proxyUrl', reason: 'Checkly holds none; remove proxyUrl from the code by hand', kind: 'note',
    }])
    expect(removed.text).toBe(withProxy)
    // Blanked to '', a real proxy the code holds is kept as it is spelled.
    const kept = patchConstructSource('pl.ts', withProxy, { resourceType: 'private-location', logicalId: 'pl' }, {
      before: { name: 'PL', slugName: 'pl', proxyUrl: '' }, redactions: [],
    })
    expect(kept.skipped).toEqual([])
    expect(kept.text).toBe(withProxy)
    // A username of its own is something to write, which the password left out of the code is missing for.
    const named = patchConstructSource('a.ts',
      'import { ApiCheck } from \'checkly/constructs\'\nnew ApiCheck(\'a\', { name: \'A\', request: { url: \'https://x\', method: \'GET\' } })\n',
      { resourceType: 'check', logicalId: 'a' }, {
        before: { checkType: 'API', name: 'A', request: { url: 'https://x', method: 'GET', basicAuth: { username: 'u', password: '' } } },
        redactions: [],
      })
    expect(named.skipped).toContainEqual({
      property: 'request.basicAuth', field: 'request',
      reason: 'contains a locked or secret value that Checkly does not return', kind: 'secret',
    })
  })

  it('refuses a basic auth a change reports a masked password for, which the code leaves out', () => {
    const source = 'import { ApiCheck } from \'checkly/constructs\'\n'
      + 'new ApiCheck(\'a\', { name: \'A\', request: { url: \'https://x\', method: \'GET\' } })\n'
    const patch = (password: unknown, reported: unknown) => patchConstructSource('a.ts', source,
      { resourceType: 'check', logicalId: 'a' }, {
        before: { checkType: 'API', name: 'A', request: { url: 'https://x', method: 'GET', basicAuth: { username: '', password } } },
        redactions: CHECK_REDACTIONS,
        changes: [remote('/request/basicAuth', null, { username: '', password: reported })],
      })
    const masked = patch('', { $masked: 'changed' })
    expect(masked.skipped).toEqual([{
      property: 'request.basicAuth', field: 'request',
      reason: 'contains a locked or secret value that Checkly does not return', kind: 'secret',
    }])
    expect(masked.text).toBe(source)
    // Without a password Checkly holds nothing the code lacks.
    const none = patch(null, null)
    expect(none.skipped).toEqual([])
    expect(none.text).toBe(source)
  })

  it('keeps a shorthand credential, and finds none in a container the code spells as null', () => {
    const shorthand = `import { SlackAlertChannel } from 'checkly/constructs'
const url = process.env.SLACK_URL ?? ''
new SlackAlertChannel('slack', { url, channel: '#ops' })
`
    const kept = patchConstructSource('slack.ts', shorthand, { resourceType: 'alert-channel', logicalId: 'slack' }, {
      before: { type: 'SLACK', config: { url: '', channel: '#ops' } }, redactions: [],
    })
    expect(kept.skipped).toEqual([])
    expect(kept.text).toBe(shorthand)
    const nulled = patchConstructSource('a.ts',
      'import { ApiCheck } from \'checkly/constructs\'\nnew ApiCheck(\'a\', { name: \'A\', request: { url: \'https://x\', method: \'GET\', basicAuth: null } })\n',
      { resourceType: 'check', logicalId: 'a' }, {
        before: { checkType: 'API', request: { url: 'https://x', method: 'GET', basicAuth: { username: 'u', password: '' } } },
        redactions: [],
      })
    expect(nulled.skipped).toEqual([{
      property: 'request.basicAuth', field: 'request',
      reason: 'contains a locked or secret value that Checkly does not return', kind: 'secret',
    }])
  })

  it('keeps a check\'s and a group\'s credentials with an empty table from the caller', () => {
    const check = `import { ApiCheck, GrpcMonitor } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  environmentVariables: [{ key: 'TOKEN', value: 'env-in-code', secret: true }],
  request: { url: 'https://example.com', method: 'GET', headers: [{ key: 'Authorization', value: 'header-in-code', locked: true }] },
})
new GrpcMonitor('grpc', {
  name: 'gRPC',
  request: { url: 'grpc.example.com', port: 443, grpcConfig: { metadata: [{ key: 'token', value: 'metadata-in-code' }] } },
})
`
    const api = patchConstructSource('c.ts', check, { resourceType: 'check', logicalId: 'api' }, {
      before: {
        checkType: 'API', name: 'API 2',
        environmentVariables: [{ key: 'TOKEN', value: '', locked: false, secret: true }, { key: 'STAGE', value: 'prod', locked: false, secret: false }],
        request: { url: 'https://example.com', method: 'GET', headers: [{ key: 'Authorization', value: '', locked: true }, { key: 'X', value: 'y', locked: false }] },
      },
      redactions: [],
    })
    expect(api.skipped.filter(skip => skip.kind !== 'note')).toEqual([])
    expect(api.text).toContain('env-in-code')
    expect(api.text).toContain('header-in-code')
    expect(api.text).toMatch(/key: 'STAGE',\s+value: 'prod',/)
    expect(api.text).toMatch(/key: 'X',\s+value: 'y',/)
    const grpc = patchConstructSource('c.ts', check, { resourceType: 'check', logicalId: 'grpc' }, {
      before: {
        checkType: 'GRPC', name: 'gRPC',
        request: { url: 'grpc.example.com', port: 443, grpcConfig: { metadata: [{ key: 'token', value: '' }, { key: 'env', value: '' }] } },
      },
      redactions: [],
    })
    // The new metadata entry has no value in the code to keep; the existing one stays.
    expect(grpc.skipped).toContainEqual(expect.objectContaining({ property: 'request.grpcConfig.metadata', kind: 'secret' }))
    expect(grpc.text).toContain('metadata-in-code')
    const groupSource = `import { CheckGroupV2 } from 'checkly/constructs'

new CheckGroupV2('grp', {
  name: 'Group',
  environmentVariables: [{ key: 'TOKEN', value: 'group-env-in-code', locked: true }],
  apiCheckDefaults: { url: 'https://example.com', headers: [{ key: 'Authorization', value: 'group-header-in-code', locked: true }] },
})
`
    const group = patchConstructSource('g.ts', groupSource, { resourceType: 'check-group', logicalId: 'grp' }, {
      before: {
        name: 'Group 2',
        environmentVariables: [{ key: 'TOKEN', value: '', locked: true }, { key: 'STAGE', value: 'prod', locked: false }],
        apiCheckDefaults: {
          url: 'https://example.com', headers: [{ key: 'Authorization', value: '', locked: true }, { key: 'X', value: 'y', locked: false }],
        },
      },
      redactions: [],
    })
    expect(group.skipped.filter(skip => skip.kind !== 'note')).toEqual([])
    expect(group.text).toContain('group-env-in-code')
    expect(group.text).toContain('group-header-in-code')
    expect(group.text).toMatch(/key: 'STAGE',\s+value: 'prod',/)
  })

  it('keeps a nested shorthand credential, and shares no code credential between duplicate keys', () => {
    const source = `import { ApiCheck } from 'checkly/constructs'
const value = process.env.TOKEN ?? ''
new ApiCheck('api', {
  name: 'API',
  environmentVariables: [{ key: 'STAGE', value: 'prod' }, { key: 'TOKEN', value, locked: true }],
  request: { url: 'https://example.com', method: 'GET' },
})
`
    const masked = { $masked: 'same' }
    type Variable = { key: string, value: string, locked: boolean }
    const entry = (environmentVariables: Variable[]): PatchConstructEntry => ({
      before: { checkType: 'API', environmentVariables }, redactions: CHECK_REDACTIONS,
      changes: [remote('/environmentVariables', [], environmentVariables.map(variable =>
        ({ ...variable, value: variable.locked ? masked : variable.value })))],
    })
    const kept = patchConstructSource('api.ts', source, { resourceType: 'check', logicalId: 'api' },
      entry([{ key: 'STAGE', value: 'staging', locked: false }, { key: 'TOKEN', value: '', locked: true }]))
    expect(kept.skipped).toEqual([])
    expect(kept.applied).toMatchObject([{
      property: 'environmentVariables',
      rendered: '[{ key: \'STAGE\', value: \'staging\', locked: false }, { key: \'TOKEN\', value: value, locked: true }]',
    }])
    // Checkly holding the key twice: the code's one value cannot stand for both.
    const twice = patchConstructSource('api.ts', source, { resourceType: 'check', logicalId: 'api' },
      entry([{ key: 'TOKEN', value: '', locked: true }, { key: 'TOKEN', value: '', locked: true }]))
    expect(twice.skipped).toEqual([{
      property: 'environmentVariables', field: 'environmentVariables',
      reason: 'contains a locked or secret value that Checkly does not return', kind: 'secret',
    }])
  })

  it('kept as secret(), beside a plain edit in an environment variable list', () => {
    const source = `import { ApiCheck } from 'checkly/constructs'
import { secret } from 'checkly/util'

new ApiCheck('api', {
  name: 'API',
  environmentVariables: [{ key: 'STAGE', value: 'prod' }, { key: 'TOKEN', value: secret('TOKEN'), secret: true }],
  request: { url: 'https://example.com', method: 'GET' },
})
`
    const masked = { $masked: 'same' }
    const result = patchConstructSource('api.ts', source, { resourceType: 'check', logicalId: 'api' }, {
      before: { checkType: 'API', environmentVariables: [{ key: 'STAGE', value: 'staging' }, { key: 'TOKEN', value: '', secret: true }] },
      redactions: CHECK_REDACTIONS,
      changes: [remote('/environmentVariables',
        [{ key: 'STAGE', value: 'prod' }, { key: 'TOKEN', value: masked, secret: true }],
        [{ key: 'STAGE', value: 'staging' }, { key: 'TOKEN', value: masked, secret: true }])],
    })
    expect(result.skipped).toEqual([])
    expect(result.applied).toEqual([{
      property: 'environmentVariables',
      field: 'environmentVariables',
      previous: '[{ key: \'STAGE\', value: \'prod\' }, { key: \'TOKEN\', value: secret(\'TOKEN\'), secret: true }]',
      rendered: '[{ key: \'STAGE\', value: \'staging\' }, { key: \'TOKEN\', value: secret(\'TOKEN\'), secret: true }]',
    }])
  })
})

let dir: string

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'patch-source-')))
  Session.reset()
  Session.project = new Project('proj', { name: 'Project' })
})

afterEach(async () => {
  Session.reset()
  await fs.rm(dir, { recursive: true, force: true })
})

interface ParityCase {
  name: string
  source: string
  build: () => void
  entry: DiffEntry
}

const update = (
  type: string, logicalId: string, before: Record<string, unknown>, changes: DiffChange[],
  redactions: DiffRedaction[] = [],
): DiffEntry => ({ type, logicalId, action: 'UPDATE', before, changes, redactions })

const PARITY: ParityCase[] = [
  {
    name: 'an API check',
    source: `import { ApiCheck } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  frequency: 10,
  environmentVariables: [{ key: 'A', value: 'a' }, { key: 'T', value: 'kept', locked: true }],
  request: { url: 'https://example.com', method: 'GET' },
})
`,
    build: () => new constructs.ApiCheck('api', {
      name: 'API',
      frequency: 10,
      environmentVariables: [{ key: 'A', value: 'a' }, { key: 'T', value: 'kept', locked: true }],
      request: { url: 'https://example.com', method: 'GET' },
    }),
    entry: update('check', 'api', {
      checkType: 'API', name: 'API 2', frequency: 0, frequencyOffset: 10,
      environmentVariables: [{ key: 'A', value: 'b', locked: false }, { key: 'T', value: '', locked: true }],
      request: { url: 'https://example.com/v2', method: 'GET' },
    }, [
      remote('/name', 'API', 'API 2'), remote('/frequency', 10, 0), remote('/frequencyOffset', undefined, 10),
      remote('/environmentVariables', [{ key: 'A', value: 'a', locked: false }, { key: 'T', value: { $masked: 'same' }, locked: true }],
        [{ key: 'A', value: 'b', locked: false }, { key: 'T', value: { $masked: 'same' }, locked: true }]),
      remote('/request/url', 'https://example.com', 'https://example.com/v2'),
    ], CHECK_REDACTIONS),
  },
  {
    name: 'a TCP monitor',
    source: `import { TcpMonitor } from 'checkly/constructs'

new TcpMonitor('tcp', { name: 'Tcp', request: { hostname: 'example.com', port: 443 } })
`,
    build: () => new constructs.TcpMonitor('tcp', { name: 'Tcp', request: { hostname: 'example.com', port: 443 } }),
    entry: update('check', 'tcp', {
      checkType: 'TCP', name: 'Tcp', request: { hostname: 'other.example.com', port: 443 },
      useGlobalAlertSettings: true,
    }, [remote('/request/hostname', 'example.com', 'other.example.com'), remote('/useGlobalAlertSettings', false, true)]),
  },
  {
    name: 'a check group',
    source: `import { CheckGroupV2 } from 'checkly/constructs'

new CheckGroupV2('grp', { name: 'Group', concurrency: 2, apiCheckDefaults: { url: 'https://example.com' } })
`,
    build: () => new constructs.CheckGroupV2('grp', { name: 'Group', concurrency: 2, apiCheckDefaults: { url: 'https://example.com' } }),
    entry: update('check-group', 'grp', { name: 'Group', concurrency: 5, apiCheckDefaults: { url: 'https://api.example.com' } }, [
      remote('/concurrency', 2, 5), remote('/apiCheckDefaults/url', 'https://example.com', 'https://api.example.com'),
      remote('/runParallel', false, true),
    ], GROUP_REDACTIONS),
  },
  {
    name: 'a webhook channel',
    source: `import { WebhookAlertChannel } from 'checkly/constructs'

new WebhookAlertChannel('hook', {
  name: 'Hook',
  url: 'https://example.com/hook',
  headers: [{ key: 'Authorization', value: 'Bearer kept' }, { key: 'X-Env', value: 'prod' }],
})
`,
    build: () => new constructs.WebhookAlertChannel('hook', {
      name: 'Hook',
      url: 'https://example.com/hook',
      headers: [{ key: 'Authorization', value: 'Bearer kept' }, { key: 'X-Env', value: 'prod' }],
    }),
    entry: update('alert-channel', 'hook', {
      type: 'WEBHOOK',
      config: {
        name: 'Hook 2', url: '',
        headers: [{ key: 'Authorization', value: '' }, { key: 'X-Env', value: '' }, { key: 'X-New', value: '' }],
      },
    }, [
      remote('/config/name', 'Hook', 'Hook 2'),
      remote('/config/headers', [], [{ key: 'X-New', value: { $masked: 'changed' } }]),
      remote('/config/url', 'a', 'b'),
    ], ALERT_CHANNEL_REDACTIONS),
  },
  {
    name: 'a maintenance window',
    source: `import { MaintenanceWindow } from 'checkly/constructs'

new MaintenanceWindow('mw', {
  name: 'Window',
  startsAt: new Date('2026-01-01T00:00:00.000Z'),
  endsAt: new Date('2026-01-01T01:00:00.000Z'),
  repeatInterval: 1,
  repeatUnit: 'DAY',
})
`,
    build: () => new constructs.MaintenanceWindow('mw', {
      name: 'Window',
      startsAt: new Date('2026-01-01T00:00:00.000Z'),
      endsAt: new Date('2026-01-01T01:00:00.000Z'),
      repeatInterval: 1,
      repeatUnit: 'DAY',
    }),
    entry: update('maintenance-window', 'mw', {
      name: 'Window', startsAt: '2026-01-02T00:00:00.000Z', endsAt: '2026-01-01T01:00:00.000Z', repeatInterval: 2, repeatUnit: 'WEEK',
    }, [
      remote('/startsAt', '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z'),
      remote('/repeatInterval', 1, 2), remote('/repeatUnit', 'DAY', 'WEEK'),
    ]),
  },
  {
    name: 'a v3 status page',
    source: `import { StatusPageV3 } from 'checkly/constructs'

new StatusPageV3('page', { name: 'Page', url: 'page' })
`,
    build: () => new constructs.StatusPageV3('page', { name: 'Page', url: 'page' }),
    entry: update('status-page', 'page', { version: 3, name: 'Page 2', url: 'page' }, [
      remote('/name', 'Page', 'Page 2'), remote('/version', 2, 3),
    ]),
  },
]

describe('patchConstructSource', () => {
  it.each(PARITY.map(c => [c.name, c] as const))('writes %s as checkly deploy writes it back', async (_name, { source, build, entry }) => {
    const file = path.join(dir, 'construct.check.ts')
    await fs.writeFile(file, source, 'utf8')
    Session.checkFileAbsolutePath = file
    try {
      build()
    } finally {
      Session.checkFileAbsolutePath = undefined
    }
    const plan = await planWriteBack({ diff: [entry], project: Session.project!, cwd: dir })
    const result = patchConstructSource('construct.check.ts', source, {
      resourceType: entry.type, logicalId: entry.logicalId,
    }, { before: entry.before!, redactions: entry.redactions, changes: entry.changes })
    expect(result.text).toBe(plan.files[0]?.text ?? source)
    expect(result.applied.map(({ property, previous, rendered }) => ({ property, previous, rendered })))
      .toEqual(plan.applied.map(({ property, previous, rendered }) => ({ property, previous, rendered })))
    expect(result.skipped).toEqual(plan.skipped.map(({ property, field, reason, kind }) => ({
      ...(property === undefined ? {} : { property }), ...(field === undefined ? {} : { field }), reason, kind,
    })))
    expect(result.applied.length).toBeGreaterThan(0)
  })

  it('keeps the code\'s credentials in a list it writes, and refuses a new element it holds none for', () => {
    const source = `import { WebhookAlertChannel } from 'checkly/constructs'

new WebhookAlertChannel('hook', {
  name: 'Hook',
  url: 'https://example.com/hook',
  headers: [{ key: 'Authorization', value: 'Bearer kept' }, { key: 'X-Env', value: 'prod' }],
})
`
    const parity = PARITY.find(c => c.name === 'a webhook channel')!
    const result = patchConstructSource('hook.ts', source, { resourceType: 'alert-channel', logicalId: 'hook' }, {
      before: parity.entry.before!, redactions: ALERT_CHANNEL_REDACTIONS, changes: parity.entry.changes,
    })
    expect(result.applied.map(line => line.property)).toEqual(['name'])
    expect(result.skipped).toEqual([
      // In the order of the changes, as planning meets them.
      { property: 'headers', field: 'config', reason: 'contains a locked or secret value that Checkly does not return', kind: 'secret' },
      { property: 'url', field: 'config', reason: 'contains a locked or secret value that Checkly does not return', kind: 'secret' },
    ])

    // Without the new element, the list is written with the code's values kept.
    const before = { type: 'WEBHOOK', config: { name: 'Hook', url: '', headers: [{ key: 'X-Env', value: '' }, { key: 'Authorization', value: '' }] } }
    const reordered = patchConstructSource('hook.ts', source, { resourceType: 'alert-channel', logicalId: 'hook' }, {
      before, redactions: ALERT_CHANNEL_REDACTIONS,
      changes: [remote('/config/headers', [], [{ key: 'X-Env', value: { $masked: 'same' } }])],
    })
    expect(reordered.skipped).toEqual([])
    expect(reordered.text).toContain('headers: [{ key: \'X-Env\', value: \'prod\' }, { key: \'Authorization\', value: \'Bearer kept\' }]')
  })

  it('writes a plain edit in a list beside a locked and a secret variable, keeping their values', () => {
    const source = `import { ApiCheck } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  environmentVariables: [
    { key: 'STAGE', value: 'prod' },
    { key: 'API_KEY', value: 'locked-value', locked: true },
    { key: 'TOKEN', value: 'secret-value', secret: true },
  ],
  request: { url: 'https://example.com', method: 'GET' },
})
`
    const masked = { $masked: 'same' }
    const result = patchConstructSource('api.ts', source, { resourceType: 'check', logicalId: 'api' }, {
      before: {
        checkType: 'API',
        environmentVariables: [
          { key: 'STAGE', value: 'staging', locked: false, secret: false },
          { key: 'API_KEY', value: '', locked: true, secret: false },
          { key: 'TOKEN', value: '', locked: false, secret: true },
        ],
      },
      redactions: CHECK_REDACTIONS,
      changes: [remote('/environmentVariables', [
        { key: 'STAGE', value: 'prod', locked: false, secret: false },
        { key: 'API_KEY', value: masked, locked: true, secret: false },
        { key: 'TOKEN', value: masked, locked: false, secret: true },
      ], [
        { key: 'STAGE', value: 'staging', locked: false, secret: false },
        { key: 'API_KEY', value: masked, locked: true, secret: false },
        { key: 'TOKEN', value: masked, locked: false, secret: true },
      ])],
    })
    expect(result.skipped).toEqual([])
    expect(result.applied).toMatchObject([{ property: 'environmentVariables', field: 'environmentVariables' }])
    expect(result.text).toContain('value: \'staging\'')
    expect(result.text).toContain('value: \'locked-value\'')
    expect(result.text).toContain('value: \'secret-value\'')
  })

  it('refuses a new variable whose value Checkly blanks', () => {
    const source = `import { ApiCheck } from 'checkly/constructs'

new ApiCheck('api', { name: 'API', environmentVariables: [], request: { url: 'https://example.com', method: 'GET' } })
`
    const result = patchConstructSource('api.ts', source, { resourceType: 'check', logicalId: 'api' }, {
      before: { checkType: 'API', environmentVariables: [{ key: 'API_KEY', value: '', locked: true, secret: false }] },
      redactions: CHECK_REDACTIONS,
      changes: [remote('/environmentVariables', [], [{ key: 'API_KEY', value: { $masked: 'changed' }, locked: true, secret: false }])],
    })
    expect(result.text).toBe(source)
    expect(result.skipped).toEqual([{
      property: 'environmentVariables', field: 'environmentVariables',
      reason: 'contains a locked or secret value that Checkly does not return', kind: 'secret',
    }])
  })

  describe('without changes, reads an optional key the import format leaves out when cleared as null', () => {
    const SOURCE = `import { DnsMonitor } from 'checkly/constructs'

new DnsMonitor('dns', { name: 'Dns', request: { recordType: 'A', query: 'example.com' } })
`
    const target = { resourceType: 'check', logicalId: 'dns' }
    // Checkly reports the request without a name server: it holds none.
    const BEFORE = { checkType: 'DNS', name: 'Dns', request: { recordType: 'A', query: 'example.com' } }

    it('leaving code without it as it is', () => {
      const result = patchConstructSource('dns.ts', SOURCE, target, { before: BEFORE, redactions: [] })
      expect(result.skipped).toEqual([])
      expect(result.text).toBe(SOURCE)
    })

    it('refusing to clear it in code that sets it', () => {
      const source = SOURCE.replace('query: \'example.com\' }', 'query: \'example.com\', nameServer: \'1.1.1.1\' }')
      const result = patchConstructSource('dns.ts', source, target, { before: BEFORE, redactions: [] })
      expect(result.skipped).toContainEqual({
        property: 'request.nameServer', field: 'request',
        reason: 'Checkly has no value for request.nameServer; edit the property by hand', kind: 'refused',
      })
      expect(result.text).toBe(source)
    })
  })

  describe('writes no reference to another resource', () => {
    const REFERENCE = 'references another resource, which this tool cannot write without the project; edit it by hand'
    const SOURCE = `import { ApiCheck, CheckGroupV2 } from 'checkly/constructs'

const group = new CheckGroupV2('grp', { name: 'G' })
new ApiCheck('api', { name: 'API', group, request: { url: 'https://example.com', method: 'GET' } })
`
    const BEFORE = {
      checkType: 'API', name: 'API', groupId: 7, useGlobalAlertSettings: false,
      request: { url: 'https://example.com', method: 'GET' },
    }

    interface ReferenceCase {
      name: string
      target: { resourceType: string, logicalId: string, checkType?: string }
      source: string
      /** What Checkly holds, agreeing with the source everywhere. */
      before: Record<string, unknown>
      /** Changes to the reference; several leaves of one are refused once. */
      changes: DiffChange[]
      property: string
      field: string
      /** Whether the field is written by references alone, so the field vocabulary leaves it out. */
      referenceOnly: boolean
    }
    const MW_DATES = `
  startsAt: new Date('2026-01-01T00:00:00.000Z'),
  endsAt: new Date('2026-01-01T01:00:00.000Z'),`
    const TRIGGER_BEFORE = { serviceId: 'svc-1', severity: 'MAJOR', name: 'Down', description: 'Down', notifySubscribers: false }
    const REFERENCES: ReferenceCase[] = [
      {
        name: 'a check\'s group',
        target: { resourceType: 'check', logicalId: 'api', checkType: 'API' },
        source: `import { ApiCheck, CheckGroupV2 } from 'checkly/constructs'

new ApiCheck('api', { name: 'API', group: CheckGroupV2.fromId(7), request: { url: 'https://example.com', method: 'GET' } })
`,
        before: { checkType: 'API', name: 'API', groupId: 7, request: { url: 'https://example.com', method: 'GET' } },
        changes: [remote('/groupId', 3, 7)],
        property: 'group',
        field: 'groupId',
        referenceOnly: true,
      },
      {
        name: 'a component\'s status page',
        target: { resourceType: 'status-page-component', logicalId: 'comp' },
        source: `import { StatusPageV3, StatusPageV3Component } from 'checkly/constructs'

new StatusPageV3Component('comp', { name: 'C', statusPage: StatusPageV3.fromId('p1') })
`,
        before: { name: 'C', statusPageId: 'p1' },
        changes: [remote('/statusPageId', 'p0', 'p1')],
        property: 'statusPage',
        field: 'statusPageId',
        referenceOnly: true,
      },
      {
        name: 'a component\'s parent',
        target: { resourceType: 'status-page-component', logicalId: 'comp' },
        source: `import { StatusPageV3Component } from 'checkly/constructs'

new StatusPageV3Component('comp', { name: 'C', parent: StatusPageV3Component.fromId('g1') })
`,
        before: { name: 'C', parentId: 'g1' },
        changes: [remote('/parentId', 'g0', 'g1')],
        property: 'parent',
        field: 'parentId',
        referenceOnly: true,
      },
      {
        name: 'an automation rule\'s components',
        target: { resourceType: 'status-page-automation-rule', logicalId: 'rule' },
        source: `import { StatusPageV3AutomationRule, StatusPageV3Component } from 'checkly/constructs'

new StatusPageV3AutomationRule('rule', {
  name: 'R',
  components: [{ component: StatusPageV3Component.fromId('c1'), targetImpact: 'MAJOR' }],
})
`,
        before: { name: 'R', components: [{ componentId: 'c1', targetImpact: 'MAJOR' }] },
        changes: [
          remote('/components/abcdef/targetImpact', 'MINOR', 'MAJOR'), remote('/components/ghijkl/componentId', 'c0', 'c1'),
        ],
        property: 'components',
        field: 'components',
        referenceOnly: true,
      },
      {
        name: 'the service of an incident trigger the code has',
        target: { resourceType: 'check', logicalId: 'api', checkType: 'API' },
        source: `import { ApiCheck, StatusPageService } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  triggerIncident: {
    service: StatusPageService.fromId('svc-1'), severity: 'MAJOR', name: 'Down', description: 'Down', notifySubscribers: false,
  },
  request: { url: 'https://example.com', method: 'GET' },
})
`,
        before: {
          checkType: 'API', name: 'API', triggerIncident: TRIGGER_BEFORE, request: { url: 'https://example.com', method: 'GET' },
        },
        changes: [remote('/triggerIncident/serviceId', 'svc-0', 'svc-1')],
        property: 'triggerIncident.service',
        field: 'triggerIncident',
        referenceOnly: false,
      },
      {
        name: 'a maintenance window\'s linked pages',
        target: { resourceType: 'maintenance-window', logicalId: 'mw' },
        source: `import { MaintenanceWindow, StatusPageV3 } from 'checkly/constructs'

new MaintenanceWindow('mw', {
  name: 'Window',${MW_DATES}
  statusPageVisibility: { enabled: true, statusPages: [StatusPageV3.fromId('p1')], affectAllServices: true },
})
`,
        before: {
          name: 'Window', startsAt: '2026-01-01T00:00:00.000Z', endsAt: '2026-01-01T01:00:00.000Z',
          statusPageVisibility: { enabled: true, statusPageIds: ['p1'], affectAllServices: true },
        },
        changes: [
          remote('/statusPageVisibility/statusPageIds/abcdef', undefined, 'p1'),
          remote('/statusPageVisibility/statusPageIds/ghijkl', 'p0', undefined),
        ],
        // The links are written together, so they are refused together.
        property: 'statusPageVisibility',
        field: 'statusPageVisibility',
        referenceOnly: false,
      },
    ]

    it.each(REFERENCES.map(c => [c.name, c] as const))('refusing a change to %s once', (_name, c) => {
      const result = patchConstructSource('construct.ts', c.source, c.target, {
        before: c.before, redactions: [], changes: c.changes,
      })
      expect(result.skipped).toEqual([{ property: c.property, field: c.field, reason: REFERENCE, kind: 'refused' }])
      expect(result.text).toBe(c.source)
    })

    it('refusing a window\'s changed links once, under statusPageVisibility', () => {
      const linked = REFERENCES.find(c => c.target.resourceType === 'maintenance-window')!
      const result = patchConstructSource('construct.ts', linked.source, linked.target, {
        before: linked.before, redactions: [],
        changes: [
          remote('/statusPageVisibility/statusPageIds/abcdef', undefined, 'p1'),
          remote('/statusPageVisibility/serviceIds/ghijkl', 's0', undefined),
        ],
      })
      expect(result.skipped).toEqual([
        { property: 'statusPageVisibility', field: 'statusPageVisibility', reason: REFERENCE, kind: 'refused' },
      ])
      expect(result.text).toBe(linked.source)
    })

    it.each(REFERENCES.map(c => [c.name, c] as const))('leaving %s as the code spells it when writing every property', (_name, c) => {
      const result = patchConstructSource('construct.ts', c.source, c.target, { before: c.before, redactions: [] })
      expect(result.skipped).toEqual([])
      expect(result.text).toBe(c.source)
    })

    it.each(REFERENCES.filter(c => c.referenceOnly).map(c => [c.name, c] as const))('leaving %s out of the field vocabulary', (_name, c) => {
      expect(writableFields(c.target.resourceType, c.target.checkType)?.has(c.field)).toBe(false)
      expect(fieldFor(c.target.resourceType, c.field, c.target.checkType)).toBeUndefined()
    })

    it('writing an incident trigger the code has leaf by leaf, keeping its service', () => {
      const source = `import { ApiCheck, StatusPageService } from 'checkly/constructs'

const service = new StatusPageService('svc', { name: 'Svc' })
new ApiCheck('api', {
  name: 'API',
  triggerIncident: { service, severity: 'MINOR', name: 'Down', description: 'API is down', notifySubscribers: false },
  request: { url: 'https://example.com', method: 'GET' },
})
`
      const trigger = { serviceId: 'svc-1', severity: 'MAJOR', name: 'Down', description: 'API is down', notifySubscribers: false }
      const result = patchConstructSource('api.ts', source, { resourceType: 'check', logicalId: 'api' }, {
        before: { ...BEFORE, groupId: null, triggerIncident: trigger }, redactions: CHECK_REDACTIONS,
      })
      expect(result.skipped.filter(skip => skip.field === 'triggerIncident')).toEqual([])
      expect(result.applied.map(line => [line.property, line.rendered]))
        .toContainEqual(['triggerIncident.severity', '\'MAJOR\''])
      expect(result.text).toContain('triggerIncident: { service, severity: \'MAJOR\',')
    })

    it('refusing an incident trigger only one side has, once', () => {
      const trigger = { serviceId: 'svc-1', severity: 'MAJOR', name: 'Down', description: 'API is down', notifySubscribers: false }
      const added = patchConstructSource('api.ts', SOURCE, { resourceType: 'check', logicalId: 'api' }, {
        before: { ...BEFORE, triggerIncident: trigger }, redactions: CHECK_REDACTIONS,
      })
      expect(added.skipped.filter(skip => skip.field === 'triggerIncident')).toEqual([{
        property: 'triggerIncident', field: 'triggerIncident', kind: 'refused',
        reason: 'Checkly holds an incident trigger the code does not have, which needs a status page service; add it by hand',
      }])
      const leaf = patchConstructSource('api.ts', SOURCE, { resourceType: 'check', logicalId: 'api' }, {
        before: { ...BEFORE, triggerIncident: trigger }, redactions: CHECK_REDACTIONS,
        changes: [remote('/triggerIncident/severity', 'MINOR', 'MAJOR', { origin: 'both' })],
      })
      expect(leaf.skipped).toEqual([{
        property: 'triggerIncident', field: 'triggerIncident', kind: 'refused',
        reason: 'Checkly holds an incident trigger the code does not have, which needs a status page service; add it by hand',
      }])
      const removed = patchConstructSource('api.ts', SOURCE.replace('group,', 'group, triggerIncident: trigger,'), {
        resourceType: 'check', logicalId: 'api',
      }, { before: { ...BEFORE, triggerIncident: null }, redactions: CHECK_REDACTIONS })
      // The account's own state: a note when writing every property.
      expect(removed.skipped.filter(skip => skip.field === 'triggerIncident')).toEqual([{
        property: 'triggerIncident', field: 'triggerIncident', kind: 'note',
        reason: 'Checkly holds no incident trigger; remove triggerIncident from the code by hand',
      }])
      // A payload without the key reports nothing about the trigger.
      const unreported = patchConstructSource('api.ts', SOURCE.replace('group,', 'group, triggerIncident: trigger,'), {
        resourceType: 'check', logicalId: 'api',
      }, { before: BEFORE, redactions: CHECK_REDACTIONS })
      expect(unreported.skipped.filter(skip => skip.field === 'triggerIncident')).toEqual([])
    })

    it('refusing an object the code lacks once, without a refusal for each reference in it', () => {
      const window = `import { MaintenanceWindow } from 'checkly/constructs'

new MaintenanceWindow('mw', {
  name: 'Window',
  startsAt: new Date('2026-01-01T00:00:00.000Z'),
  endsAt: new Date('2026-01-01T01:00:00.000Z'),
})
`
      const visibility = patchConstructSource('mw.ts', window, { resourceType: 'maintenance-window', logicalId: 'mw' }, {
        before: {
          name: 'Window', startsAt: '2026-01-01T00:00:00.000Z', endsAt: '2026-01-01T01:00:00.000Z',
          statusPageVisibility: { enabled: true, statusPageIds: ['p1'], affectAllServices: true },
        },
        redactions: [],
        changes: [
          remote('/statusPageVisibility/enabled', false, true), remote('/statusPageVisibility/statusPageIds/0', undefined, 'p1'),
          remote('/statusPageVisibility/affectAllServices', false, true),
        ],
      })
      expect(visibility.skipped).toEqual([{
        property: 'statusPageVisibility', field: 'statusPageVisibility', kind: 'refused',
        reason: 'the code has no statusPageVisibility, and one is written only together with the status page '
          + 'resources it links, which needs the project; add it by hand',
      }])
      expect(visibility.text).toBe(window)
      // A trigger both sides changed is not refused as added in Checkly; its
      // service alone changing still refuses the trigger the code lacks once.
      const trigger = { serviceId: 'svc-1', severity: 'MAJOR', name: 'Down', description: 'API is down', notifySubscribers: false }
      const service = patchConstructSource('api.ts', SOURCE, { resourceType: 'check', logicalId: 'api' }, {
        before: { ...BEFORE, triggerIncident: trigger }, redactions: CHECK_REDACTIONS,
        changes: [remote('/triggerIncident/serviceId', 'svc-0', 'svc-1', { origin: 'both' })],
      })
      expect(service.skipped).toEqual([{
        property: 'triggerIncident', field: 'triggerIncident', kind: 'refused',
        reason: 'Checkly holds an incident trigger the code does not have, which needs a status page service; add it by hand',
      }])
      expect(service.text).toBe(SOURCE)
    })

    it('refusing a status page visibility the code lacks, unless Checkly holds the defaults', () => {
      const source = `import { MaintenanceWindow } from 'checkly/constructs'

new MaintenanceWindow('mw', {
  name: 'Window',
  startsAt: new Date('2026-01-01T00:00:00.000Z'),
  endsAt: new Date('2026-01-01T01:00:00.000Z'),
})
`
      const before = {
        name: 'Window', startsAt: '2026-01-01T00:00:00.000Z', endsAt: '2026-01-01T01:00:00.000Z',
        statusPageVisibility: { enabled: true, severity: 'MAJOR', statusPageIds: ['page-1'], affectAllServices: true },
      }
      const target = { resourceType: 'maintenance-window', logicalId: 'mw' }
      const linked = patchConstructSource('mw.ts', source, target, { before, redactions: [] })
      expect(linked.skipped).toEqual([{
        property: 'statusPageVisibility', field: 'statusPageVisibility', kind: 'refused',
        reason: 'the code has no statusPageVisibility, and one is written only together with the status page '
          + 'resources it links, which needs the project; add it by hand',
      }])
      expect(linked.text).toBe(source)
      const defaults = patchConstructSource('mw.ts', source, target, {
        before: { ...before, statusPageVisibility: { enabled: false } }, redactions: [],
      })
      expect(defaults.skipped).toEqual([])
      // A change to one of its leaves is refused the same way, once.
      const leaf = patchConstructSource('mw.ts', source, target, {
        before, redactions: [],
        changes: [remote('/statusPageVisibility/enabled', false, true), remote('/statusPageVisibility/severity', null, 'MAJOR')],
      })
      expect(leaf.skipped).toEqual(linked.skipped)
      expect(leaf.text).toBe(source)
    })
  })

  describe('without changes, writes every property', () => {
    const SOURCE = `import { ApiCheck, AlertEscalationBuilder } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  frequency: 10,
  environmentVariables: [{ key: 'API_KEY', value: 'locked-value', locked: true, secret: false }],
  request: { url: 'https://example.com', method: 'GET' },
})
`
    const BEFORE = {
      checkType: 'API', name: 'API', activated: true, muted: false, description: null,
      // A whole-minute schedule has an offset Checkly assigns.
      frequency: 10, frequencyOffset: 7,
      // The check uses the global alert policy, which the code spells by having none.
      useGlobalAlertSettings: true, alertSettings: { escalationType: 'RUN_BASED' },
      environmentVariables: [{ key: 'API_KEY', value: '', locked: true, secret: false }],
      request: { url: 'https://example.com', method: 'GET' },
    }

    it('leaving code that agrees as it is, with notes only', () => {
      const result = patchConstructSource('api.ts', SOURCE, { resourceType: 'check', logicalId: 'api' }, {
        before: BEFORE, redactions: CHECK_REDACTIONS,
      })
      expect(result.skipped.map(skip => skip.kind)).toEqual(['note'])
      expect(result.skipped[0]).toMatchObject({ field: 'alertSettings' })
      // `activated` and `muted` are spelled out with what Checkly holds; the
      // locked value is the code's.
      expect(result.applied.map(line => line.property)).toEqual(['activated', 'muted'])
      expect(result.text).toContain('locked-value')
      expect(result.text).toContain('frequency: 10,')
    })

    it('writing what differs', () => {
      const result = patchConstructSource('api.ts', SOURCE, { resourceType: 'check', logicalId: 'api' }, {
        before: { ...BEFORE, name: 'Renamed', frequency: 5, request: { url: 'https://example.com/v2', method: 'GET' } },
        redactions: CHECK_REDACTIONS,
      })
      // Replacements are listed before insertions.
      expect(result.applied.map(line => [line.property, line.rendered])).toEqual([
        ['name', '\'Renamed\''], ['frequency', '5'], ['request.url', '\'https://example.com/v2\''],
        ['activated', 'true'], ['muted', 'false'],
      ])
      expect(result.skipped.map(skip => skip.kind)).toEqual(['note'])
    })

    it('refusing a property the code spells with a variable, unless it already agrees', () => {
      const source = SOURCE.replace('name: \'API\',', 'name: NAME,')
      const all = patchConstructSource('api.ts', source, { resourceType: 'check', logicalId: 'api' }, {
        before: { ...BEFORE, name: 'Renamed' }, redactions: CHECK_REDACTIONS,
      })
      expect(all.skipped).toContainEqual({
        property: 'name', field: 'name', reason: 'name is the variable NAME, not a plain literal', kind: 'refused',
      })
      // Code that evaluates to what Checkly holds is left as it is, without a skip.
      const agrees = patchConstructSource('api.ts', SOURCE.replace('frequency: 10,', 'frequency: 10,\n  tags: [\'a\', `b`],'), {
        resourceType: 'check', logicalId: 'api',
      }, { before: { ...BEFORE, tags: ['a', 'b'] }, redactions: CHECK_REDACTIONS })
      expect(agrees.skipped.map(skip => skip.kind)).toEqual(['note'])
      expect(agrees.applied.map(line => line.property)).not.toContain('tags')
      // A set holds the same elements in any order.
      const reordered = patchConstructSource('api.ts', SOURCE.replace('frequency: 10,', 'frequency: 10,\n  tags: [\'b\', \'a\'],'), {
        resourceType: 'check', logicalId: 'api',
      }, { before: { ...BEFORE, tags: ['a', 'b'] }, redactions: CHECK_REDACTIONS })
      expect(reordered.applied.map(line => line.property)).not.toContain('tags')
      expect(reordered.text).toContain('tags: [\'b\', \'a\'],')
      // One element more is not the same set.
      const grown = patchConstructSource('api.ts', SOURCE.replace('frequency: 10,', 'frequency: 10,\n  tags: [\'b\', \'a\', \'a\'],'), {
        resourceType: 'check', logicalId: 'api',
      }, { before: { ...BEFORE, tags: ['a', 'b'] }, redactions: CHECK_REDACTIONS })
      expect(grown.applied.map(line => line.property)).toContain('tags')
      const asked = patchConstructSource('api.ts', source, { resourceType: 'check', logicalId: 'api' }, {
        before: { ...BEFORE, name: 'Renamed' }, redactions: CHECK_REDACTIONS, changes: [remote('/name', 'API', 'Renamed')],
      })
      expect(asked.skipped).toEqual([{
        property: 'name', field: 'name', reason: 'name is the variable NAME, not a plain literal', kind: 'refused',
      }])
    })

    it('refusing to clear a property the code sets and Checkly holds none of', () => {
      const result = patchConstructSource('api.ts', SOURCE.replace('name: \'API\',', 'name: \'API\',\n  description: \'Old\','), {
        resourceType: 'check', logicalId: 'api',
      }, { before: BEFORE, redactions: CHECK_REDACTIONS })
      expect(result.skipped).toContainEqual({
        property: 'description', field: 'description',
        reason: 'Checkly has no value for description; edit the property by hand', kind: 'refused',
      })
    })
  })

  describe('finds the construct statically', () => {
    it('by any name checkly exports its class under, an alias, a require or a former name', () => {
      const sources = [
        'import { CheckGroup } from \'checkly/constructs\'\nnew CheckGroup(\'grp\', { name: \'G\' })\n',
        'import { CheckGroupV1 as Group } from \'checkly\'\nnew Group(\'grp\', { name: \'G\' })\n',
        'const { CheckGroupV2 } = require(\'checkly/constructs\')\nnew CheckGroupV2(\'grp\', { name: \'G\' })\n',
      ]
      for (const source of sources) {
        const result = patchConstructSource('group.js', source, { resourceType: 'check-group', logicalId: 'grp' }, {
          before: { name: 'H' }, redactions: [], changes: [remote('/name', 'G', 'H')],
        })
        expect(result.applied).toMatchObject([{ property: 'name', rendered: '\'H\'' }])
      }
      const former = patchConstructSource('tcp.ts', 'import { TcpCheck } from \'checkly/constructs\'\nnew TcpCheck(\'tcp\', { name: \'T\' })\n', {
        resourceType: 'check', logicalId: 'tcp',
      }, { before: { checkType: 'TCP', name: 'U' }, redactions: [], changes: [remote('/name', 'T', 'U')] })
      expect(former).toMatchObject({ className: 'TcpMonitor', applied: [{ property: 'name' }] })
    })

    it('among the classes of the resource type, past a construct of another type with the same logical id', () => {
      const source = `import { ApiCheck, CheckGroupV2 } from 'checkly/constructs'

const group = new CheckGroupV2('shop', { name: 'Shop' })
new ApiCheck('shop', { name: 'Shop', group, request: { url: 'https://example.com', method: 'GET' } })
`
      const result = patchConstructSource('shop.ts', source, { resourceType: 'check', logicalId: 'shop' }, {
        before: { checkType: 'API', name: 'Shop API' }, redactions: [], changes: [remote('/name', 'Shop', 'Shop API')],
      })
      expect(result.className).toBe('ApiCheck')
      expect(result.text).toContain('new ApiCheck(\'shop\', { name: \'Shop API\'')
      expect(result.text).toContain('new CheckGroupV2(\'shop\', { name: \'Shop\' })')
    })

    it('as the class the check type, channel type or page version names', () => {
      const webhook = 'import { WebhookAlertChannel } from \'checkly/constructs\'\nnew WebhookAlertChannel(\'ch\', { name: \'A\', url: \'https://example.com\' })\n'
      const teams = { type: 'WEBHOOK', config: { name: 'B', webhookType: 'WEBHOOK_MSTEAMS', url: '' } }
      // A Teams channel may be declared as a plain webhook.
      expect(patchConstructSource('ch.ts', webhook, { resourceType: 'alert-channel', logicalId: 'ch' }, {
        before: teams, redactions: ALERT_CHANNEL_REDACTIONS, changes: [remote('/config/name', 'A', 'B')],
      }).applied).toMatchObject([{ property: 'name' }])
      // A channel whose type changed is not its old class's.
      expect(patchConstructSource('ch.ts', webhook, { resourceType: 'alert-channel', logicalId: 'ch' }, {
        before: { type: 'EMAIL', config: { address: 'a@example.com' } }, redactions: ALERT_CHANNEL_REDACTIONS,
        changes: [remote('/config/address', 'b@example.com', 'a@example.com')],
      })).toEqual({
        text: webhook,
        applied: [],
        skipped: [{ reason: 'the construct is a WebhookAlertChannel, but this alert-channel is now a EmailAlertChannel', kind: 'refused' }],
        className: 'WebhookAlertChannel',
      })
      const check = 'import { ApiCheck } from \'checkly/constructs\'\nnew ApiCheck(\'c\', { name: \'C\', request: { url: \'https://example.com\', method: \'GET\' } })\n'
      expect(patchConstructSource('c.ts', check, { resourceType: 'check', checkType: 'BROWSER', logicalId: 'c' }, {
        before: { name: 'D' }, redactions: [], changes: [remote('/name', 'C', 'D')],
      }).skipped).toEqual([{ reason: 'the construct is a ApiCheck, but this check is now a BrowserCheck', kind: 'refused' }])
      const page = 'import { StatusPage } from \'checkly/constructs\'\nnew StatusPage(\'p\', { name: \'P\', url: \'p\', cards: [] })\n'
      expect(patchConstructSource('p.ts', page, { resourceType: 'status-page', logicalId: 'p' }, {
        before: { version: 3, name: 'Q' }, redactions: [], changes: [remote('/name', 'P', 'Q')],
      }).skipped).toMatchObject([{ kind: 'refused', reason: expect.stringContaining('now a StatusPageV3') }])
    })
  })

  describe('skips the whole construct, leaving the text as it was,', () => {
    const SOURCE = 'import { ApiCheck } from \'checkly/constructs\'\nnew ApiCheck(\'api\', { name: \'A\', request: { url: \'https://example.com\', method: \'GET\' } })\n'
    const entry: PatchConstructEntry = { before: { checkType: 'API', name: 'B' }, redactions: [], changes: [remote('/name', 'A', 'B')] }
    const run = (text: string, target: Partial<{ resourceType: string, checkType: string, logicalId: string }> = {}, filePath = 'api.ts') =>
      patchConstructSource(filePath, text, { resourceType: 'check', logicalId: 'api', ...target }, entry)

    it.each([
      ['no construct has the logical id', SOURCE, { logicalId: 'other' }, 'api.ts', undefined],
      ['several constructs have it', SOURCE + SOURCE.split('\n')[1] + '\n', {}, 'api.ts', undefined],
      ['the class is not imported from checkly', SOURCE.replace('\'checkly/constructs\'', '\'./my-constructs\''), {}, 'api.ts', undefined],
      ['its options are a variable', SOURCE.replace(/\{ name.*\} \}\)/, 'options)'), {}, 'api.ts', 'ApiCheck'],
      ['the file does not parse', `${SOURCE}new (`, {}, 'api.ts', undefined],
      ['the file is not JavaScript', SOURCE, {}, 'api.json', undefined],
      ['the check type has no construct', SOURCE, { checkType: 'AGENTIC' }, 'api.ts', 'ApiCheck'],
      ['the resource type has no construct', SOURCE, { resourceType: 'alert-channel-subscription' }, 'api.ts', undefined],
    ] as const)('when %s', (_label, text, target, filePath, className) => {
      const result = run(text, target, filePath)
      expect(result.text).toBe(text)
      expect(result.applied).toEqual([])
      expect(result.skipped).toHaveLength(1)
      expect(result.skipped[0]).toMatchObject({ kind: 'refused' })
      expect(result.skipped[0].property).toBeUndefined()
      expect(result.className).toBe(className)
    })
  })
})

describe('readConstructStringProp', () => {
  const SOURCE = `import { BrowserCheck, CheckGroupV2 } from 'checkly/constructs'

new CheckGroupV2('home', { name: 'Group' })
new BrowserCheck('home', {
  name: 'Home',
  code: {
    entrypoint: './home.spec.ts',
  },
})
`
  const read = (text: string, path: string[], resource: { resourceType: string } | null = { resourceType: 'check' }) =>
    readConstructStringProp('home.ts', text, 'home', path, resource ?? undefined)

  it('reads a string literal at a path', () => {
    expect(read(SOURCE, ['code', 'entrypoint'])).toEqual({ ok: true, value: './home.spec.ts' })
    expect(read(SOURCE.replace('\'./home.spec.ts\'', '`./home.spec.ts`'), ['code', 'entrypoint'])).toEqual({ ok: true, value: './home.spec.ts' })
    expect(read(SOURCE, ['name'], { resourceType: 'check-group' })).toEqual({ ok: true, value: 'Group' })
  })

  it('refuses what the code does not state as a literal', () => {
    expect(read(SOURCE.replace('entrypoint: \'./home.spec.ts\'', 'content: \'x\''), ['code', 'entrypoint']))
      .toMatchObject({ ok: false, reason: 'inline_content' })
    expect(read(SOURCE.replace('\'./home.spec.ts\'', '`./${name}.spec.ts`'), ['code', 'entrypoint']))
      .toMatchObject({ ok: false, reason: 'not_literal' })
    expect(read(SOURCE.replace(/code: \{[^}]*\}/, 'code: build()'), ['code', 'entrypoint']))
      .toMatchObject({ ok: false, reason: 'not_literal' })
    expect(read(SOURCE, ['code', 'missing'])).toMatchObject({ ok: false, reason: 'missing' })
    expect(read(SOURCE.replace('name: \'Home\',', '...base,'), ['description'])).toMatchObject({ ok: false, reason: 'ambiguous' })
    // Without a resource type, the group and the check share the logical id.
    expect(read(SOURCE, ['name'], null)).toMatchObject({ ok: false, reason: 'ambiguous' })
    expect(read(SOURCE, [])).toMatchObject({ ok: false, reason: 'missing' })
    // A spread or a computed member after the property may override it, at any depth.
    expect(read(SOURCE.replace('entrypoint: \'./home.spec.ts\',', 'entrypoint: \'./home.spec.ts\',\n    ...other,'),
      ['code', 'entrypoint'])).toMatchObject({ ok: false, reason: 'ambiguous' })
    expect(read(SOURCE.replace('name: \'Home\',', 'name: \'Home\',\n  [key]: 1,'), ['name']))
      .toMatchObject({ ok: false, reason: 'ambiguous' })
    expect(read(SOURCE.replace('  code: {', '  ...base,\n  code: {'), ['code', 'entrypoint']))
      .toEqual({ ok: true, value: './home.spec.ts' })
  })
})

describe('the field vocabulary', () => {
  it('names every class the write-back knows under a resource type', () => {
    for (const constructClass of RULES_BY_CLASS.keys()) {
      const name = nameOf(constructClass)
      expect(namesOf(constructClass).has(name), name).toBe(true)
      expect(WRITABLE_RESOURCE_TYPES.some(type => classesOfType(type).includes(constructClass)), name).toBe(true)
    }
  })

  it('answers in the resource\'s field names, companions through their primaries', () => {
    const api = writableFields('check', 'API')!
    // Companion keys are listed too, so a diff's top-level keys can be asked about as they come.
    expect([...api]).toEqual(expect.arrayContaining([
      'name', 'frequency', 'retryStrategy', 'alertSettings', 'environmentVariables', 'request', 'intent',
      'frequencyOffset', 'useGlobalAlertSettings', 'doubleCheck',
    ]))
    for (const unwritten of ['groupId', 'runParallel', 'script', 'type']) {
      expect(api.has(unwritten), unwritten).toBe(false)
    }
    // The check type comes from the argument or the payload.
    expect(writableFields('check', undefined, { checkType: 'API' })).toEqual(api)
    // A Playwright check takes no retry strategy, so neither its companion.
    expect(writableFields('check', 'PLAYWRIGHT')!.has('doubleCheck')).toBe(false)
    expect(writableFields('check', 'AGENTIC')).toBeNull()
    expect(writableFields('alert-channel-subscription')).toBeNull()
    expect([...writableFields('check', 'HEARTBEAT')!]).toContain('heartbeat')
    expect(writableFields('alert-channel', undefined, { type: 'EMAIL' })).toEqual(new Set([
      'sendRecovery', 'sendFailure', 'sendDegraded', 'sslExpiry', 'sslExpiryThreshold', 'config',
    ]))
    expect(writableFields('alert-channel', undefined, { type: 'CARRIER_PIGEON' })).toBeNull()
  })

  it('answers for the class the prepared payload names', () => {
    const v2 = writableFields('status-page', undefined, { version: 2, name: 'Page' })!
    const v3 = writableFields('status-page', undefined, { version: 3, name: 'Page' })!
    const either = writableFields('status-page')!
    for (const v3Only of ['logoDark', 'footerText', 'themeColors', 'allowIndexing']) {
      expect(v2.has(v3Only), v3Only).toBe(false)
      expect(v3.has(v3Only), v3Only).toBe(true)
      expect(either.has(v3Only), v3Only).toBe(true)
    }
    expect(fieldFor('status-page', 'footerText', undefined, { version: 2 })).toBeUndefined()
    expect(fieldFor('status-page', 'footerText', undefined, { version: 3 })).toBe('footerText')
    // A webhook channel of a subtype may be declared as either class.
    const teams = writableFields('alert-channel', undefined, { type: 'WEBHOOK', config: { webhookType: 'WEBHOOK_MSTEAMS' } })!
    expect(teams.has('config')).toBe(true)
    expect(fieldsCarryingSecrets('alert-channel', undefined, { type: 'EMAIL' })).toEqual(new Set())
    expect(fieldsCarryingSecrets('alert-channel', undefined, { type: 'SLACK' })).toEqual(new Set(['config']))
  })

  it('says which field a top-level key is written through', () => {
    expect(fieldFor('check', 'frequencyOffset', 'API')).toBe('frequency')
    expect(fieldFor('check', 'useGlobalAlertSettings', 'API')).toBe('alertSettings')
    expect(fieldFor('check', 'doubleCheck', 'API')).toBe('retryStrategy')
    expect(fieldFor('check', 'request', 'API')).toBe('request')
    expect(fieldFor('check', 'name')).toBe('name')
    expect(fieldFor('check', 'doubleCheck', 'PLAYWRIGHT')).toBeUndefined()
    expect(fieldFor('check', 'runParallel', 'API')).toBeUndefined()
    expect(fieldFor('check', 'groupId', 'API')).toBeUndefined()
    expect(fieldFor('check', 'frequencyOffset', 'AGENTIC')).toBeUndefined()
    expect(fieldFor('check-group', 'useGlobalAlertSettings')).toBe('alertSettings')
    expect(fieldFor('alert-channel', 'config', undefined, { type: 'SLACK' })).toBe('config')
    // A key a rule only refuses is not written.
    expect(fieldFor('alert-channel', 'type', undefined, { type: 'SLACK' })).toBeUndefined()
    expect(fieldFor('dashboard', 'customCSS')).toBeUndefined()
  })

  it('names the fields that can hold a credential', () => {
    expect(fieldsCarryingSecrets('check', 'API')).toEqual(new Set(['environmentVariables', 'request']))
    expect(fieldsCarryingSecrets('check', 'GRPC')).toEqual(new Set(['request']))
    expect(fieldsCarryingSecrets('check', 'URL')).toEqual(new Set())
    expect(fieldsCarryingSecrets('check-group')).toEqual(new Set(['environmentVariables', 'apiCheckDefaults']))
    expect(fieldsCarryingSecrets('private-location')).toEqual(new Set(['proxyUrl']))
    expect(fieldsCarryingSecrets('dashboard')).toEqual(new Set())
  })

  it('lists the values a check\'s write takes from the prepared payload', () => {
    const prepared = {
      name: 'A', frequency: 0, frequencyOffset: 10, groupId: 3, runParallel: true, script: 'x',
      request: { url: 'https://example.com' },
    }
    expect(desiredPropsFor('API', prepared)).toEqual({
      name: 'A', frequency: { frequency: 0, frequencyOffset: 10 }, request: { url: 'https://example.com' },
    })
    expect(desiredPropsFor('API', prepared, ['frequency'])).toEqual({ frequency: { frequency: 0, frequencyOffset: 10 } })
    expect(desiredPropsFor('API', { frequency: 5 })).toEqual({ frequency: { frequency: 5, frequencyOffset: null } })
    expect(desiredPropsFor('AGENTIC', { name: 'A' })).toBeNull()
  })

  it('treats a name every object inherits as unknown', () => {
    expect(writableFields('constructor')).toBeNull()
    expect(writableFields('check', 'toString')).toBeNull()
    expect(unsupportedResourceReason('constructor', undefined)).toBe('constructor resources have no construct this tool can update')
    expect(desiredPropsFor('constructor', {})).toBeNull()
    expect(fieldsCarryingSecrets('toString')).toEqual(new Set())
    expect(patchConstructSource('a.ts', 'new X()\n', { resourceType: 'constructor', logicalId: 'a' }, {
      before: {}, redactions: [],
    }).skipped).toEqual([{ reason: 'constructor resources have no construct this tool can update', kind: 'refused' }])
  })

  it('says why a resource has no construct', () => {
    expect(unsupportedResourceReason('check', { checkType: 'API' })).toBeUndefined()
    expect(unsupportedResourceReason('check', { checkType: 'AGENTIC' })).toBe('AGENTIC checks have no construct this tool can update')
    expect(unsupportedResourceReason('alert-channel', { type: 'CARRIER_PIGEON' }))
      .toBe('CARRIER_PIGEON alert channels have no construct this tool can update')
    expect(unsupportedResourceReason('status-page', { version: 3 })).toBeUndefined()
  })
})
