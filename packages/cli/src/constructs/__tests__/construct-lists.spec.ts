import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  AlertChannel,
  ApiCheck,
  BrowserCheck,
  CheckGroupV1,
  CheckGroupV2,
  Diagnostics,
  EmailAlertChannel,
  HeartbeatMonitor,
  MultiStepCheck,
  PlaywrightCheck,
  PrivateLocation,
  StatusPage,
  StatusPageService,
  StatusPageV3,
  StatusPageV3AutomationRule,
  StatusPageV3Component,
  UrlMonitor,
} from '../index.js'
import { InvalidPropertyValueDiagnostic } from '../construct-diagnostics.js'
import type { Construct } from '../construct.js'
import { Project } from '../project.js'
import { Session } from '../session.js'
import { loadSnapshot } from '../../runtimes/index.js'

/** An entry that the types refuse, but a cast or plain JavaScript can pass. */
const bad = (value: unknown) => value as any

async function invalidEntries (construct: Construct): Promise<[string, string][]> {
  const diagnostics = new Diagnostics()
  await construct.validate(diagnostics)
  return diagnostics.observations
    .filter((observation): observation is InvalidPropertyValueDiagnostic =>
      observation instanceof InvalidPropertyValueDiagnostic
      && /\[|^(cards|components|privateLocations|alertChannels)$/.test(observation.property))
    .map(diagnostic => {
      expect(diagnostic.isFatal()).toBe(true)
      return [diagnostic.property, diagnostic.message]
    })
}

const properties = async (construct: Construct) => (await invalidEntries(construct)).map(([property]) => property)

const owners: [string, (extra: object) => Construct][] = [
  ['ApiCheck', extra => new ApiCheck('api', {
    name: 'API', request: { url: 'https://example.com', method: 'GET' }, ...extra,
  })],
  ['BrowserCheck', extra => new BrowserCheck('browser', {
    name: 'Browser', code: { content: 'console.log("browser")' }, ...extra,
  })],
  ['MultiStepCheck', extra => new MultiStepCheck('multi-step', {
    name: 'MultiStep', code: { content: 'console.log("multi-step")' }, ...extra,
  })],
  ['PlaywrightCheck', extra => new PlaywrightCheck('playwright', {
    name: 'Playwright', playwrightConfigPath: path.join(os.tmpdir(), 'playwright.config.ts'), ...extra,
  })],
  ['UrlMonitor', extra => new UrlMonitor('url', {
    name: 'URL', request: { url: 'https://example.com' }, ...extra,
  })],
  ['CheckGroupV1', extra => new CheckGroupV1('group-v1', { name: 'Group', ...extra })],
  ['CheckGroupV2', extra => new CheckGroupV2('group-v2', { name: 'Group', ...extra })],
]

describe('lists of constructs', () => {
  let project: Project

  beforeEach(async () => {
    project = new Project('construct-lists', { name: 'Construct lists' })
    Session.project = project
    Session.availableRuntimes = await loadSnapshot()
    Session.defaultRuntimeId = '2025.04'
  })

  afterEach(() => {
    Session.reset()
  })

  const relations = () => [
    ...Object.keys(project.data['alert-channel-subscription']),
    ...Object.keys(project.data['private-location-check-assignment']),
    ...Object.keys(project.data['private-location-group-assignment']),
  ]

  describe.each(owners)('%s', (_name, create) => {
    it.each([
      ['undefined', undefined],
      ['null', null],
      ['false', false],
      ['an object without a logical ID', {}],
      ['an object with a logical ID', { logicalId: 'not-a-construct' }],
    ])('reports %s', async (_label, value) => {
      const construct = create({ privateLocations: [bad(value)], alertChannels: [bad(value)] })
      expect(await properties(construct)).toEqual(['privateLocations[0]', 'alertChannels[0]'])
      expect(relations()).toEqual([])
    })

    it('links the valid entries and reports the others by index', async () => {
      const location = new PrivateLocation('location', { name: 'Location', slugName: 'location' })
      const channel = new EmailAlertChannel('channel', { address: 'test@example.com' })
      const construct = create({
        privateLocations: ['a-slug', bad(undefined), location],
        alertChannels: [channel, bad(undefined)],
      })
      expect(await properties(construct)).toEqual(['privateLocations[1]', 'alertChannels[1]'])
      expect(relations()).toHaveLength(2)
    })

    it('links references by ID', async () => {
      const construct = create({
        privateLocations: [PrivateLocation.fromId('2f1a3c52-7a0e-4a63-8f0c-0d7a5b1f6e11')],
        alertChannels: [AlertChannel.fromId(1234)],
      })
      expect(await properties(construct)).toEqual([])
      expect(relations()).toHaveLength(2)
    })

    it('reports constructs of the wrong kind', async () => {
      const location = new PrivateLocation('location', { name: 'Location', slugName: 'location' })
      const channel = new EmailAlertChannel('channel', { address: 'test@example.com' })
      const construct = create({ privateLocations: [bad(channel)], alertChannels: [bad(location)] })
      expect(await properties(construct)).toEqual(['privateLocations[0]', 'alertChannels[0]'])
      expect(relations()).toEqual([])
    })

    it.each([[false], [null], ['']])('takes %j as no list', async value => {
      const construct = create({ privateLocations: bad(value), alertChannels: bad(value) })
      expect(await properties(construct)).toEqual([])
      expect(relations()).toEqual([])
    })

    it('reports a construct that is not in a list', async () => {
      const construct = create({
        privateLocations: bad(new PrivateLocation('location', { name: 'Location', slugName: 'location' })),
        alertChannels: bad(new EmailAlertChannel('channel', { address: 'test@example.com' })),
      })
      expect(await properties(construct)).toEqual(['privateLocations', 'alertChannels'])
      expect(relations()).toEqual([])
    })
  })

  it('says what the entry is and where it may come from', async () => {
    const [[, location], [, channel]] = await invalidEntries(new CheckGroupV2('group', {
      name: 'Group', privateLocations: [bad(undefined)], alertChannels: [bad('channel')],
    }))
    expect(location).toBe(
      'The value provided for property "privateLocations[0]" is not valid.\n\n'
      + 'Reason: Value must be a PrivateLocation instance, a reference from PrivateLocation.fromId() '
      + 'or a slug name, got undefined.\n\n'
      + 'Hint: If the value comes from an environment variable or an import, make sure that it is set.',
    )
    expect(channel).toContain(
      'Value must be an AlertChannel instance (such as EmailAlertChannel or SlackAppAlertChannel) '
      + 'or a reference from AlertChannel.fromId(), got a value of type string.')
  })

  it('names a construct of the wrong kind, without a hint', async () => {
    const location = new PrivateLocation('location', { name: 'Location', slugName: 'location' })
    const [[, message]] = await invalidEntries(new CheckGroupV2('group', {
      name: 'Group', alertChannels: [bad(location)],
    }))
    expect(message).toContain(`got ${location.describe()}.`)
    expect(message).not.toContain('Hint')
  })

  it('says how to add an entry conditionally', async () => {
    const [[, message]] = await invalidEntries(new CheckGroupV2('group', { name: 'Group', alertChannels: [bad(false)] }))
    expect(message).toContain('got false.\n\nHint: To add an entry conditionally, use "...(condition ? [entry] : [])".')
  })

  it('reports an entry of the project defaults', async () => {
    Session.checkDefaults = { privateLocations: [bad(undefined)], alertChannels: [bad(undefined)] }
    const check = new UrlMonitor('url', { name: 'URL', request: { url: 'https://example.com' } })
    expect(await properties(check)).toEqual(['privateLocations[0]', 'alertChannels[0]'])
  })

  it('reports an alert channel of a HeartbeatMonitor', async () => {
    const monitor = new HeartbeatMonitor('heartbeat', {
      name: 'Heartbeat', period: 1, periodUnit: 'days', grace: 1, graceUnit: 'hours', alertChannels: [bad(undefined)],
    })
    expect(await properties(monitor)).toEqual(['alertChannels[0]'])
  })

  it('ignores the alert channels of a test-only check, which never uses them', async () => {
    const check = new UrlMonitor('url', {
      name: 'URL', request: { url: 'https://example.com' }, testOnly: true, alertChannels: [bad(undefined)],
    })
    expect(await properties(check)).toEqual([])
  })

  it.each(owners.filter(([name]) => !name.startsWith('CheckGroup')))(
    'does not relate a test-only %s, which is never deployed, to its channels and locations',
    (_name, create) => {
      create({
        testOnly: true,
        privateLocations: [new PrivateLocation('location', { name: 'Location', slugName: 'location' })],
        alertChannels: [new EmailAlertChannel('email', { address: 'test@example.com' })],
      })
      expect(relations()).toEqual([])
    },
  )

  it('reports a service of a StatusPage card', async () => {
    const service = new StatusPageService('service', { name: 'Service' })
    const otherPage = new StatusPageV3('other', { name: 'Other', url: 'other' })
    const page = new StatusPage('page', {
      name: 'Page',
      url: 'page',
      cards: [{ name: 'None' }, { name: 'Some', services: [service, bad(undefined), bad(otherPage)] }],
    })
    expect(await properties(page)).toEqual(['cards[1].services[1]', 'cards[1].services[2]'])
  })

  it('takes references by ID as services and components', async () => {
    const id = '2f1a3c52-7a0e-4a63-8f0c-0d7a5b1f6e11'
    expect(await properties(new StatusPage('page', {
      name: 'Page', url: 'page', cards: [{ name: 'Card', services: [StatusPageService.fromId(id)] }],
    }))).toEqual([])
    expect(await properties(new StatusPageV3AutomationRule('rule', {
      statusPage: new StatusPageV3('page-v3', { name: 'Page', url: 'page' }),
      name: 'Rule',
      firstUpdate: 'a',
      lastUpdate: 'b',
      tags: ['tag'],
      components: [{ component: StatusPageV3Component.fromId(id), targetImpact: 'MAJOR_OUTAGE' }],
    }))).toEqual([])
  })

  it('reports a StatusPage card that is not set, and takes falsy services as none', async () => {
    const page = new StatusPage('page', {
      name: 'Page', url: 'page', cards: [bad(undefined), bad(false), { name: 'Card', services: bad(false) }],
    })
    expect(await properties(page)).toEqual(['cards[0]', 'cards[1]'])

    const valid = new StatusPage('valid', { name: 'Page', url: 'page', cards: [{ name: 'Card', services: bad(false) }] })
    expect(await properties(valid)).toEqual([])
    expect(valid.synthesize().cards).toEqual([{ name: 'Card', services: undefined }])
  })

  it('reports required lists that are not set', async () => {
    expect(await properties(new StatusPage('page', { name: 'Page', url: 'page', cards: bad(undefined) })))
      .toEqual(['cards'])
    const statusPage = new StatusPageV3('page-v3', { name: 'Page', url: 'page' })
    expect(await properties(new StatusPageV3AutomationRule('rule', {
      statusPage, name: 'Rule', firstUpdate: 'a', lastUpdate: 'b', tags: ['tag'], components: bad(undefined),
    }))).toEqual(['components'])
  })

  it('reports a component of a StatusPageV3AutomationRule', async () => {
    const statusPage = new StatusPageV3('page', { name: 'Page', url: 'page' })
    const component = new StatusPageV3Component('component', { statusPage, name: 'Component', displayOrder: 1 })
    const rule = new StatusPageV3AutomationRule('rule', {
      statusPage,
      name: 'Rule',
      firstUpdate: 'a',
      lastUpdate: 'b',
      tags: ['tag'],
      components: [
        { component, targetImpact: 'MAJOR_OUTAGE' },
        { component: bad(undefined), targetImpact: 'MAJOR_OUTAGE' },
        bad(undefined),
        { component: bad(new StatusPageService('service', { name: 'Service' })), targetImpact: 'MAJOR_OUTAGE' },
      ],
    })
    expect(await properties(rule)).toEqual(['components[1]', 'components[2]', 'components[3]'])
  })
})
