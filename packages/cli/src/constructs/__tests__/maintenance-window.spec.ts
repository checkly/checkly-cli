import { beforeEach, describe, expect, it } from 'vitest'

import {
  Diagnostics,
  KNOWN_TIME_ZONES,
  MaintenanceWindow,
  MaintenanceWindowProps,
  MaintenanceWindowStatusPageVisibility,
  StatusPage,
  StatusPageService,
  StatusPageV3,
  StatusPageV3Component,
} from '../index.js'
import { Project } from '../project.js'
import { Session } from '../session.js'

const baseProps: MaintenanceWindowProps = {
  name: 'Weekly database maintenance',
  tags: ['database'],
  startsAt: new Date('2030-01-01T09:00:00.000Z'),
  endsAt: new Date('2030-01-01T10:00:00.000Z'),
  repeatInterval: 1,
  repeatUnit: 'WEEK',
}

const cronProps: MaintenanceWindowProps = {
  name: 'Saturday night maintenance',
  tags: ['database'],
  startsAt: new Date('2030-01-05T22:00:00.000Z'),
  endsAt: new Date('2030-01-05T23:00:00.000Z'),
  repeatCron: '0 22 * * 6',
}

const FIVE_FIELDS = 'A cron expression has five fields: minute, hour, day of month, month and day of week.'
const SINGLE_MINUTE = 'A cron schedule starts at most once a day, so its minute must be a single number from 0 to 59.'
const SINGLE_HOUR = 'A cron schedule starts at most once a day, so its hour must be a single number from 0 to 23.'
const CRON_CONFLICTS_WITH = (property: string) =>
  `Property "repeatCron" cannot be set when "${property}" is set.`
  + '\n\nHint: A maintenance window repeats on a cron expression or on an interval, not both.'

// 100 characters, and 101 with one more digit in the day of month list.
const longestCron = `0 22 ${'1,'.repeat(45)}1 * *`
const tooLongCron = `0 22 ${'1,'.repeat(45)}11 * *`

function errorMessages (diagnostics: Diagnostics): string[] {
  return diagnostics.observations.map(observation => observation.message)
}

async function validate (props: MaintenanceWindowProps): Promise<Diagnostics> {
  const window = new MaintenanceWindow('maintenance-window', props)
  const diagnostics = new Diagnostics()
  await window.validate(diagnostics)
  return diagnostics
}

describe('MaintenanceWindow', () => {
  beforeEach(() => {
    Session.project = new Project('project-id', {
      name: 'Test Project',
      repoUrl: 'https://github.com/checkly/checkly-cli',
    })
  })

  describe('synthesize', () => {
    it('sends UTC when no timezone is set, so a removed timezone resets to UTC', () => {
      const window = new MaintenanceWindow('maintenance-window', baseProps)
      expect(window.synthesize()).toHaveProperty('timezone', 'UTC')
    })

    it('sends the configured timezone', () => {
      const window = new MaintenanceWindow('maintenance-window', { ...baseProps, timezone: 'Europe/Berlin' })
      expect(window.synthesize()).toHaveProperty('timezone', 'Europe/Berlin')
    })

    it('sends a null repeatEndsAt when none is set, so a removed end date is cleared', () => {
      const window = new MaintenanceWindow('maintenance-window', baseProps)
      expect(window.synthesize()).toHaveProperty('repeatEndsAt', null)
    })

    it('sends the description', () => {
      const window = new MaintenanceWindow('maintenance-window', { ...baseProps, description: 'Upgrade the database' })
      expect(window.synthesize()).toHaveProperty('description', 'Upgrade the database')
    })

    it('sends a null description when none is set, so a removed description is cleared', () => {
      const window = new MaintenanceWindow('maintenance-window', baseProps)
      expect(window.synthesize()).toHaveProperty('description', null)
    })

    it('sends the cron expression as written', () => {
      const window = new MaintenanceWindow('maintenance-window', { ...cronProps, repeatCron: ' 0  22 * * 6 ' })
      expect(window.synthesize()).toHaveProperty('repeatCron', ' 0  22 * * 6 ')
    })

    it('sends a null repeatCron when none is set, so a removed expression is cleared', () => {
      const window = new MaintenanceWindow('maintenance-window', baseProps)
      expect(window.synthesize()).toHaveProperty('repeatCron', null)
    })

    it('sends the pause and silence scope', () => {
      const window = new MaintenanceWindow('maintenance-window', {
        ...baseProps,
        tags: undefined,
        pauseAllChecks: true,
        silenceAlertsTags: ['api'],
        silenceAllAlerts: false,
      })
      expect(window.synthesize()).toMatchObject({
        pauseAllChecks: true,
        silenceAlertsTags: ['api'],
        silenceAllAlerts: false,
      })
    })
  })

  describe('validate', () => {
    it.each(['America/New_York', 'UTC', 'Europe/Kyiv', 'Asia/Calcutta', 'Etc/GMT+0', 'Etc/GMT-0'])('accepts %s', async timezone => {
      const diagnostics = await validate({ ...baseProps, timezone })
      expect(diagnostics.isFatal()).toBe(false)
    })

    it.each(['+05:00', '-0300', 'Etc/GMT+5', 'Etc/GMT-14', 'Not/AZone'])('rejects %s', async timezone => {
      const diagnostics = await validate({ ...baseProps, timezone })
      expect(diagnostics.isFatal()).toBe(true)
      expect(diagnostics.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('"timezone" must be a named IANA time zone'),
        }),
      ]))
    })

    it('does not require a timezone', async () => {
      const diagnostics = await validate(baseProps)
      expect(diagnostics.isFatal()).toBe(false)
    })

    it.each([
      '0 22 * * 6',
      '59 23 * * *',
      ' 0  22 *\t* 6 ',
      longestCron,
      ` ${longestCron} `,
    ])('accepts the cron expression "%s"', async repeatCron => {
      const diagnostics = await validate({ ...cronProps, repeatCron })
      expect(diagnostics.observations).toEqual([])
    })

    it.each([
      ['0 22 * *', FIVE_FIELDS],
      ['0 22 * * 6 2030', FIVE_FIELDS],
      ['   ', FIVE_FIELDS],
      ['60 22 * * 6', SINGLE_MINUTE],
      ['*/5 22 * * 6', SINGLE_MINUTE],
      ['0 24 * * 6', SINGLE_HOUR],
      ['0 8,20 * * 6', SINGLE_HOUR],
      // The minute is reported first when both are wrong.
      ['60 24 * * 6', SINGLE_MINUTE],
      [tooLongCron, 'A cron expression has at most 100 characters.'],
      [longestCron.replaceAll(' ', '  '), 'A cron expression has at most 100 characters.'],
    ])('rejects the cron expression "%s"', async (repeatCron, reason) => {
      const diagnostics = await validate({ ...cronProps, repeatCron })
      expect(diagnostics.isFatal()).toBe(true)
      expect(errorMessages(diagnostics)).toEqual([
        `The value provided for property "repeatCron" is not valid.\n\nReason: ${reason}`,
      ])
    })

    it.each<[Partial<MaintenanceWindowProps>, string[]]>([
      [{ repeatInterval: 1, repeatUnit: 'WEEK' }, ['repeatInterval', 'repeatUnit']],
      [{ repeatInterval: 1 }, ['repeatInterval']],
      [{ repeatUnit: 'WEEK' }, ['repeatUnit']],
    ])('rejects a cron expression together with %o', async (repeat, conflicting) => {
      const diagnostics = await validate({ ...cronProps, ...repeat })
      expect(diagnostics.isFatal()).toBe(true)
      expect(errorMessages(diagnostics)).toEqual(conflicting.map(CRON_CONFLICTS_WITH))
    })

    it('warns when the window neither pauses checks nor silences alerts', async () => {
      const diagnostics = await validate({ ...baseProps, tags: undefined })
      expect(diagnostics.isFatal()).toBe(false)
      expect(diagnostics.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({ title: 'Maintenance window affects no checks' }),
      ]))
    })

    it.each<Partial<MaintenanceWindowProps>>([
      { tags: ['database'] },
      { tags: undefined, pauseAllChecks: true },
      { tags: undefined, silenceAlertsTags: ['api'] },
      { tags: undefined, silenceAllAlerts: true },
    ])('does not warn when a scope is set: %o', async scope => {
      const diagnostics = await validate({ ...baseProps, ...scope })
      expect(diagnostics.observations).toEqual([])
    })
  })

  describe('statusPageVisibility', () => {
    const PAGE_ID = '11111111-1111-4111-8111-111111111111'
    const COMPONENT_ID = '22222222-2222-4222-8222-222222222222'

    const fixtures = () => {
      const page = new StatusPageV3('page', { name: 'Page', url: 'page' })
      const otherPage = new StatusPageV3('other-page', { name: 'Other', url: 'other' })
      const api = new StatusPageV3Component('api', { statusPage: page, name: 'API', displayOrder: 1 })
      const web = new StatusPageV3Component('web', { statusPage: otherPage, name: 'Web', displayOrder: 1 })
      const service = new StatusPageService('service', { name: 'Service' })
      return { page, otherPage, api, web, service }
    }

    const visibilityErrors = async (statusPageVisibility: MaintenanceWindowStatusPageVisibility) => {
      const diagnostics = await validate({ ...baseProps, statusPageVisibility })
      return errorMessages(diagnostics)
        .filter(message => message.includes('"statusPageVisibility"'))
        .map(message => message.split('Reason: ')[1])
    }

    const defaults = {
      enabled: false,
      severity: null,
      affectAllServices: false,
      notifyOnStart: false,
      notifyOnEnd: false,
      suppressAutoIncidents: false,
      reminderMinutesBefore: [],
      autoStart: true,
      autoEnd: true,
      showAffectedServices: true,
      statusPageIds: [],
      serviceIds: [],
      componentConfigs: [],
    }

    it('sends every default when the prop is left out, so a removed block hides and unlinks the window', () => {
      const window = new MaintenanceWindow('maintenance-window', baseProps)
      expect(window.synthesize().statusPageVisibility).toEqual(defaults)
    })

    it('fills the defaults of the settings left out', () => {
      const window = new MaintenanceWindow('maintenance-window', { ...baseProps, statusPageVisibility: { enabled: true } })
      expect(window.synthesize().statusPageVisibility).toEqual({ ...defaults, enabled: true })
    })

    it('sends the settings, and the pages, services and components as references', () => {
      const { page, api, service } = fixtures()
      const referenced = StatusPageV3.fromId(PAGE_ID)
      const window = new MaintenanceWindow('maintenance-window', {
        ...baseProps,
        statusPageVisibility: {
          enabled: true,
          severity: 'MAJOR',
          notifyOnStart: true,
          notifyOnEnd: true,
          suppressAutoIncidents: true,
          notifyBefore: [{ hours: 1 }, { days: 1 }, { hours: 1, minutes: 30 }],
          autoStart: false,
          autoEnd: false,
          showAffectedServices: false,
          statusPages: [page, referenced],
          services: [service, StatusPageService.fromId('33333333-3333-4333-8333-333333333333')],
          componentConfigs: [
            { statusPage: page, components: [{ component: api }, { component: StatusPageV3Component.fromId(COMPONENT_ID), status: 'MAJOR_OUTAGE' }] },
            { statusPage: referenced, affectAllComponents: true },
          ],
        },
      })
      expect(JSON.parse(JSON.stringify(window.synthesize().statusPageVisibility))).toEqual({
        enabled: true,
        severity: 'MAJOR',
        affectAllServices: false,
        notifyOnStart: true,
        notifyOnEnd: true,
        suppressAutoIncidents: true,
        reminderMinutesBefore: [60, 1440, 90],
        autoStart: false,
        autoEnd: false,
        showAffectedServices: false,
        statusPageIds: [{ ref: 'page' }, { ref: `status-page-${PAGE_ID}` }],
        serviceIds: [{ ref: 'service' }, { ref: 'status-page-service-33333333-3333-4333-8333-333333333333' }],
        componentConfigs: [
          {
            statusPageId: { ref: 'page' },
            affectAllComponents: false,
            components: [
              { componentId: { ref: 'api' }, status: 'UNDER_MAINTENANCE' },
              { componentId: { ref: `status-page-component-${COMPONENT_ID}` }, status: 'MAJOR_OUTAGE' },
            ],
          },
          { statusPageId: { ref: `status-page-${PAGE_ID}` }, affectAllComponents: true, components: [] },
        ],
      })
    })

    it('accepts a v3 page with its services and components, and every service of a page', async () => {
      const { page, api, service } = fixtures()
      expect(await visibilityErrors({
        enabled: true,
        statusPages: [page],
        services: [service],
        componentConfigs: [{ statusPage: page, components: [{ component: api }] }],
      })).toEqual([])
      expect(await visibilityErrors({ statusPages: [page], affectAllServices: true })).toEqual([])
    })

    it('rejects a page or a service listed twice, also when once by fromId', async () => {
      const { page, service } = fixtures()
      const PAGE = '77777777-7777-4777-8777-777777777777'
      const SERVICE = '88888888-8888-4888-8888-888888888888'
      expect(await visibilityErrors({
        statusPages: [page, page, StatusPageV3.fromId(PAGE), StatusPageV3.fromId(PAGE)],
        services: [service, StatusPageService.fromId(SERVICE), service, StatusPageService.fromId(SERVICE)],
      })).toEqual([
        '"statusPages" lists "page" more than once.',
        `"statusPages" lists "status-page-${PAGE}" more than once.`,
        '"services" lists "service" more than once.',
        `"services" lists "status-page-service-${SERVICE}" more than once.`,
      ])
    })

    it('accepts deprecated v2 pages affected through their services, next to v3 pages', async () => {
      const { page, api } = fixtures()
      const v2Service = new StatusPageService('v2-service', { name: 'V2 service' })
      const v2Page = new StatusPage('v2-page', { name: 'V2', url: 'v2', cards: [{ name: 'Card', services: [v2Service] }] })
      const v2Referenced = StatusPage.fromId(PAGE_ID)
      expect(await visibilityErrors({
        statusPages: [page, v2Page, v2Referenced],
        services: [v2Service],
        componentConfigs: [{ statusPage: page, components: [{ component: api }] }],
      })).toEqual([])
      expect(await visibilityErrors({ statusPages: [v2Page, v2Referenced], affectAllServices: true })).toEqual([])

      const window = new MaintenanceWindow('maintenance-window', {
        ...baseProps,
        statusPageVisibility: { statusPages: [v2Page, v2Referenced], services: [v2Service] },
      })
      expect(JSON.parse(JSON.stringify(window.synthesize().statusPageVisibility))).toEqual(expect.objectContaining({
        statusPageIds: [{ ref: 'v2-page' }, { ref: `status-page-${PAGE_ID}` }],
        serviceIds: [{ ref: 'v2-service' }],
        componentConfigs: [],
      }))
    })

    it('rejects a v2 page in componentConfigs', async () => {
      const v2Page = new StatusPage('v2-page', { name: 'V2', url: 'v2', cards: [] })
      const v2Referenced = StatusPage.fromId(PAGE_ID)
      expect(await visibilityErrors({
        statusPages: [v2Page, v2Referenced],
        componentConfigs: [
          { statusPage: v2Page as any, affectAllComponents: true },
          { statusPage: v2Referenced as any, affectAllComponents: true },
        ],
      })).toEqual([
        '"componentConfigs": "v2-page" is a v2 status page, which shows services, not components. '
        + 'Affect it through "services" or "affectAllServices".',
        `"componentConfigs": "status-page-${PAGE_ID}" is a v2 status page, which shows services, not components. `
        + 'Affect it through "services" or "affectAllServices".',
      ])
    })

    it('rejects values outside the allowed ones', async () => {
      const { page, api } = fixtures()
      expect(await visibilityErrors({
        severity: 'HUGE' as any,
        notifyBefore: [{ minutes: 59 }, { hours: 1 }, { days: 7 }, { days: 7, minutes: 1 }],
        statusPages: [page],
        componentConfigs: [{ statusPage: page, components: [{ component: api, status: 'BROKEN' as any }] }],
      })).toEqual([
        '"severity" must be one of MINOR, MEDIUM, MAJOR, CRITICAL.',
        '"notifyBefore" holds at most 3 reminders.',
        '"notifyBefore" reminder {"minutes":59} must add up to 1 hour to 7 days.',
        '"notifyBefore" reminder {"days":7,"minutes":1} must add up to 1 hour to 7 days.',
        'The status of component "api" must be one of OPERATIONAL, UNDER_MAINTENANCE, DEGRADED_PERFORMANCE, '
        + 'PARTIAL_OUTAGE, MAJOR_OUTAGE.',
      ])
    })

    it('rejects reminders that are not whole days, hours and minutes, or that repeat a time', async () => {
      expect(await visibilityErrors({
        notifyBefore: [60, {}, { weeks: 1 }, { hours: 1.5 }, { days: 1, hours: -1 }] as any,
      })).toEqual([
        '"notifyBefore" holds at most 3 reminders.',
        '"notifyBefore" reminder 60 must be an object such as { hours: 2 }.',
        '"notifyBefore" reminder {} must give days, hours or minutes as whole numbers.',
        '"notifyBefore" reminder {"weeks":1} has unknown keys weeks; use days, hours and minutes.',
        '"notifyBefore" reminder {"hours":1.5} must give days, hours or minutes as whole numbers.',
        '"notifyBefore" reminder {"days":1,"hours":-1} must give days, hours or minutes as whole numbers.',
      ])
      expect(await visibilityErrors({ notifyBefore: [{ hours: 2, minutes: undefined }] })).toEqual([])
      expect(await visibilityErrors({ notifyBefore: [{ days: 1 }, { hours: 24 }] })).toEqual([
        '"notifyBefore" lists the same time twice: {"hours":24}.',
      ])
    })

    it('rejects references of the wrong kind', async () => {
      const { page, api, service } = fixtures()
      expect(await visibilityErrors({
        statusPages: [service as any],
        services: [page as any],
        componentConfigs: [{ statusPage: api as any, affectAllComponents: true }],
      })).toEqual([
        '"statusPages" values must be StatusPageV3 constructs or StatusPageV3.fromId() '
        + '(or the deprecated StatusPage constructs or StatusPage.fromId()).',
        '"services" values must be StatusPageService constructs or StatusPageService.fromId().',
        '"componentConfigs" status pages must be StatusPageV3 constructs or StatusPageV3.fromId().',
      ])
    })

    it('rejects affectAllServices together with services', async () => {
      const { service } = fixtures()
      expect(await visibilityErrors({ affectAllServices: true, services: [service] })).toEqual([
        '"affectAllServices" and "services" cannot be combined. Use one or the other.',
      ])
    })

    it('rejects component configs that do not hold together', async () => {
      const { page, otherPage, api, web } = fixtures()
      expect(await visibilityErrors({
        statusPages: [page],
        componentConfigs: [
          { statusPage: page, affectAllComponents: true, components: [{ component: api }] },
          { statusPage: page, components: [{ component: api }, { component: api }, { component: web }] },
          { statusPage: otherPage },
        ],
      })).toEqual([
        '"affectAllComponents" and "components" cannot be combined (status page "page").',
        '"componentConfigs" has more than one config for status page "page".',
        'Component "api" is listed more than once for status page "page".',
        'Component "web" belongs to another status page than "page".',
        '"componentConfigs" status page "other-page" must also be listed in "statusPages".',
        'The config for status page "other-page" needs "components" or "affectAllComponents: true".',
      ])
    })

    it('leaves a referenced component to the backend', async () => {
      const { page } = fixtures()
      expect(await visibilityErrors({
        statusPages: [page],
        componentConfigs: [{
          statusPage: page,
          components: [{ component: StatusPageV3Component.fromId(COMPONENT_ID) }],
        }],
      })).toEqual([])
    })

    it('reports malformed values instead of throwing', async () => {
      const { page } = fixtures()
      expect(await visibilityErrors(null as any)).toEqual(['Value must be an object.'])
      expect(await visibilityErrors({
        statusPages: page as any,
        services: 'svc' as any,
      })).toEqual([
        '"statusPages" must be an array.',
        '"services" must be an array.',
      ])
      expect(await visibilityErrors({
        statusPages: [page],
        componentConfigs: [null as any, { statusPage: page, components: [null as any] }],
      })).toEqual([
        '"componentConfigs" values must be objects.',
        '"components" of status page "page" must hold objects.',
      ])
      expect(await visibilityErrors({
        statusPages: [page],
        componentConfigs: [{ statusPage: page, components: 'api' as any }],
      })).toEqual([
        '"components" of status page "page" must be an array.',
        'The config for status page "page" needs "components" or "affectAllComponents: true".',
      ])
    })

    it('rejects linked status pages that affect nothing', async () => {
      const { page } = fixtures()
      expect(await visibilityErrors({ enabled: true, statusPages: [page] })).toEqual([
        '"statusPages" needs "services", "componentConfigs" or "affectAllServices: true".',
      ])
    })
  })

  describe('KNOWN_TIME_ZONES', () => {
    // validate() trusts listed names without consulting Intl, so the list itself must be well formed.
    // Whether the running Node recognizes each name is not asserted: older Node releases bundle older
    // tzdata and legitimately lack recently added zones.
    it('is a sorted, duplicate-free list of named zones', () => {
      expect([...KNOWN_TIME_ZONES].sort()).toEqual(KNOWN_TIME_ZONES)
      expect(new Set(KNOWN_TIME_ZONES).size).toBe(KNOWN_TIME_ZONES.length)
      expect(KNOWN_TIME_ZONES).toContain('UTC')
      const malformed = KNOWN_TIME_ZONES.filter(timeZone =>
        timeZone !== 'UTC' && !/^[A-Z][A-Za-z]+(\/[A-Z][A-Za-z0-9_+-]*){1,2}$/.test(timeZone))
      expect(malformed).toEqual([])
    })

    it('contains no names that validate() would reject', async () => {
      const diagnostics = new Diagnostics()
      for (const timezone of KNOWN_TIME_ZONES) {
        await new MaintenanceWindow(`maintenance-window-${timezone}`, { ...baseProps, timezone }).validate(diagnostics)
      }
      expect(diagnostics.isFatal()).toBe(false)
    })
  })
})
