import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../rest/api', () => ({
  locations: { getAll: vi.fn() },
}))

import * as api from '../../rest/api.js'
import * as constructs from '../index.js'
import {
  ApiCheck, AssertionBuilder, BrowserCheck, CheckGroupV2, Dashboard, Diagnostics, EmailAlertChannel, Frequency,
  HeartbeatMonitor, MaintenanceWindow, Project, RetryStrategyBuilder, Session, UrlMonitor,
} from '../index.js'
import { Construct } from '../construct.js'
import { getKnownProperties } from '../internal/known-properties.js'
import { validateConfigProperties } from '../internal/property-validation.js'

const getLocations = vi.mocked(api.locations.getAll)

const request = { url: 'https://example.com', method: 'GET' } as const

/** What is reported about unknown properties and unexpected values, as `property: message`. */
async function reportsOf (validate: (diagnostics: Diagnostics) => Promise<void>): Promise<string[]> {
  const diagnostics = new Diagnostics()
  await validate(diagnostics)
  return diagnostics.observations
    .map(observation => (observation as any).underlying ?? observation)
    .filter(({ title }) => ['Unknown property', 'Unexpected property value'].includes(title))
    .map(({ property, message }) => `${property}: ${message}`)
}

const projectReports = () => reportsOf(diagnostics => Session.project!.validate(diagnostics))

beforeEach(() => {
  Session.reset()
  Session.project = new Project('project', { name: 'Project' })
  Session.failOnUnknownProperties = true
  getLocations.mockReset().mockResolvedValue({ data: [{ region: 'us-east-1' }, { region: 'mars-north-1' }] } as any)
})

afterEach(() => {
  Session.reset()
})

describe('unknown properties', () => {
  it('lists the properties of every construct', () => {
    // Written by the build: run `pnpm --filter checkly run prepare:dist` when it is missing.
    const known = getKnownProperties()

    const missing = Object.entries(constructs)
      .filter(([, value]) => typeof value === 'function' && value.prototype instanceof Construct)
      // References to resources outside the project take an ID instead of properties.
      .filter(([name]) => !name.endsWith('Ref'))
      .map(([, value]) => (value as { name: string }).name)
      .filter(name => known?.constructs[name] === undefined)

    expect(missing).toEqual([])
  })

  it('reports misspelled and invented properties with the closest real one', async () => {
    new ApiCheck('api', {
      name: 'API',
      maxResponseTimeMs: 2000,
      retries: 3,
      url: 'https://example.com',
      request: { ...request, header: [] },
    } as any)

    expect(await projectReports()).toEqual([
      `maxResponseTimeMs: Property "maxResponseTimeMs" does not exist in ApiCheck, so it may have no effect.`
      + `\n\nHint: Did you mean "maxResponseTime"?`,
      `retries: Property "retries" does not exist in ApiCheck, so it may have no effect.`,
      `url: Property "url" does not exist in ApiCheck, so it may have no effect.`
      + `\n\nHint: Did you mean "request.url"?`,
      `request.header: Property "request.header" does not exist in ApiCheck, so it may have no effect.`
      + `\n\nHint: Did you mean "request.headers"?`,
    ])
  })

  it('reports options that a retry strategy builder does not know', async () => {
    new ApiCheck('api', {
      name: 'API',
      request,
      retryStrategy: RetryStrategyBuilder.linearStrategy({ maxRetry: 3, onlyOn: 'NETWORK_ERROR' } as any),
    })

    expect(await projectReports()).toEqual([
      `retryStrategy.maxRetry: Property "retryStrategy.maxRetry" does not exist in `
      + `RetryStrategyBuilder.linearStrategy(), so it may have no effect.`
      + `\n\nHint: Did you mean "retryStrategy.maxRetries"?`,
    ])
  })

  // The CLI itself creates these, and the rest are abstract.
  const notCreatedByProjects =
    /^(Project|Check|RuntimeCheck|RepairableRuntimeCheck|Monitor|AlertChannel)$|Subscription$|Assignment$/

  const creatable = Object.entries(constructs)
    .filter(([, value]) => typeof value === 'function' && value.prototype instanceof Construct)
    .filter(([name]) => getKnownProperties()?.constructs[name] !== undefined && !notCreatedByProjects.test(name))

  it.each(creatable)(
    'looks at the properties of %s', async (_, construct) => {
      const props = {
        name: 'Name',
        bogusProperty: 1,
        // What the constructors of some cannot do without.
        request: {},
        statusPage: {},
        period: 1,
        periodUnit: 'days',
        grace: 1,
        graceUnit: 'hours',
        playwrightConfigPath: '/playwright.config.ts',
      }
      new (construct as any)('id', props)

      const diagnostics = new Diagnostics()
      for (const resources of Object.values(Session.project!.data)) {
        for (const resource of Object.values(resources) as Construct[]) {
          await resource.validateProperties(diagnostics)
        }
      }

      const reported = diagnostics.observations.map(observation => (observation as any).property)
      expect(reported).toContain('bogusProperty')
      // Not properties the construct's own constructor adds.
      expect(Object.keys(props)).toEqual(expect.arrayContaining(reported))
    })

  it('accepts what the constructs take', async () => {
    const email = new EmailAlertChannel('email', { address: 'team@example.com', sslExpiry: true })
    const group = new CheckGroupV2('group', {
      name: 'Group',
      alertEscalationPolicy: 'global',
      apiCheckDefaults: { url: 'https://example.com' },
    })
    new ApiCheck('api', {
      name: 'API',
      frequency: Frequency.EVERY_5M,
      locations: ['us-east-1'],
      tags: ['a', 2 as any],
      group,
      alertChannels: [email],
      description: null,
      retryStrategy: RetryStrategyBuilder.singleRetry(),
      environmentVariables: [{ key: 'A', value: 'b', locked: true }],
      setupScript: { content: 'x' },
      request: {
        ...request,
        method: 'get',
        assertions: [AssertionBuilder.statusCode().equals(200), AssertionBuilder.jsonBody('$.a').isNull()],
      },
    })
    new HeartbeatMonitor('heartbeat', { name: 'Heartbeat', period: 1, periodUnit: 'days', grace: 1, graceUnit: 'hours' })
    const window = { name: 'Window', repeatInterval: 1, repeatUnit: 'DAY', repeatEndsAt: new Date(), tags: [] } as const
    new MaintenanceWindow('window', { ...window, startsAt: new Date(), endsAt: '2027-01-01T00:00:00Z' as any })
    // Playwright takes more options than the types list.
    new BrowserCheck('browser', {
      name: 'Browser',
      code: { content: 'x' },
      playwrightConfig: { use: { trace: 'on' } } as any,
    })

    expect(await projectReports()).toEqual([])
    expect(getLocations).not.toHaveBeenCalled()
  })

  it('accepts unset properties and numbers from environment variables', async () => {
    new ApiCheck('api', {
      name: 'API',
      request,
      notThere: undefined,
      maxResponseTime: '2000',
      activated: 'false',
    } as any)

    new Dashboard('dashboard', { header: 'Dashboard', customUrl: 'x', refreshRate: '60' } as any)

    expect(await projectReports()).toEqual([])
  })

  it('leaves the own properties of a class that extends a construct alone', async () => {
    class TeamCheck extends ApiCheck {
      constructor (logicalId: string, props: any) {
        super(logicalId, props)
      }
    }
    new TeamCheck('api', { name: 'API', team: 'web', frequency: 'ten', request: { ...request, header: [] } })

    expect((await projectReports()).map(report => report.split(':')[0])).toEqual(['frequency', 'request.header'])

    const makeClass = () => class extends ApiCheck {}
    new (makeClass())('unnamed', { name: 'Unnamed', request: { ...request, header: [] } } as any)

    expect(await projectReports()).toHaveLength(3)
  })

  it('does not mistake a class for the construct of the same name', async () => {
    // Named like constructs of ours that take less, or nothing of the kind.
    const Check = class Check extends ApiCheck {}
    const Monitor = class Monitor extends UrlMonitor {}
    const Own = class ApiCheck extends UrlMonitor {
      constructor (logicalId: string, props: any) {
        super(logicalId, props)
      }
    }
    new Check('check', { name: 'Check', request, maxResponseTime: 1 })
    new Monitor('monitor', { name: 'Monitor', request: { url: request.url }, maxResponseTime: 1 })
    new Own('own', { name: 'Own', request: { url: request.url }, team: 'web' })

    expect(await projectReports()).toEqual([])
  })

  it('only warns about settings of other checks on a monitor', async () => {
    // Shared between a project's checks, and valid TypeScript.
    const shared = { frequency: 5, runtimeId: '2026.04', environmentVariables: [] }
    new UrlMonitor('url', { name: 'URL', request: { url: request.url }, ...shared })

    const diagnostics = new Diagnostics()
    await Session.project!.validate(diagnostics)

    expect(diagnostics.isFatal()).toBe(false)
    expect(await projectReports()).toEqual([
      `runtimeId: Property "runtimeId" does not exist in UrlMonitor, so it may have no effect.`,
      `environmentVariables: Property "environmentVariables" does not exist in UrlMonitor, so it may have no effect.`,
    ])
  })

  it('does not repeat what the construct reports itself', async () => {
    new ApiCheck('api', { name: 'API', request, groupId: 1, localSetupScript: 'x', locations: ['me-south-1'] } as any)

    expect(await projectReports()).toEqual([])
  })

  it('warns instead where the command does not fail on them', async () => {
    Session.failOnUnknownProperties = false
    new ApiCheck('api', { name: 'API', request: { ...request, method: 'GTE' }, retries: 3 } as any)

    const diagnostics = new Diagnostics()
    await Session.project!.validate(diagnostics)

    expect(diagnostics.isFatal()).toBe(false)
    expect(await projectReports()).toEqual([
      expect.stringMatching(/^request\.method: .*\n\nNote: "checkly validate" reports this as an error\.$/s),
      expect.stringMatching(/^retries: .*\n\nNote: "checkly validate" reports this as an error\.$/s),
    ])
  })
})

describe('unexpected values', () => {
  it.each([
    [{ frequency: 'ten' }, 'frequency', `Expected a number, but got "ten".`],
    [{ request: { ...request, method: 'GTE' } }, 'request.method',
      `Expected one of "GET", "POST", "PUT", "PATCH", "HEAD", "DELETE", "OPTIONS", but got "GTE".`],
    [{ request: { ...request, body: { a: 1 } } }, 'request.body', `Expected a string, but got an object.`],
    [{ request: { ...request, body: Object.assign(Object.create(null), { a: 1 }) } }, 'request.body',
      `Expected a string, but got an object.`],
    [{ request: { ...request, method: 'x'.repeat(100_000) } }, 'request.method',
      `Expected one of "GET", "POST", "PUT", "PATCH", "HEAD", "DELETE", "OPTIONS", but got "${'x'.repeat(56)}....`],
    [{ request: { ...request, basicAuth: 'user:pass' } }, 'request.basicAuth', `Expected an object, but got a string.`],
    [{ tags: 'web' }, 'tags', `Expected a list, but got a string.`],
    [{ activated: 'yes' }, 'activated', `Expected a boolean, but got "yes".`],
  ])('reports case %#', async (props, property, reason) => {
    new ApiCheck('api', { name: 'API', request, ...props } as any)

    expect(await projectReports()).toEqual([
      `${property}: The value provided for property "${property}" is not supported.\n\nReason: ${reason}`,
    ])
  })

  it('asks Checkly about locations it does not know', async () => {
    new ApiCheck('one', { name: 'One', request, locations: ['mars-north-1', 'us-east-9'] } as any)
    new ApiCheck('two', { name: 'Two', request, locations: ['mars-north-1'] } as any)

    expect(await projectReports()).toEqual([
      `locations[1]: The value provided for property "locations[1]" is not supported.`
      + `\n\nReason: Checkly has no location "us-east-9".`,
    ])
    expect(getLocations).toHaveBeenCalledTimes(1)
  })

  it('does not report a location when Checkly cannot be asked', async () => {
    getLocations.mockRejectedValue(new Error('offline'))
    new ApiCheck('api', { name: 'API', request, locations: ['us-east-9'] } as any)

    expect(await projectReports()).toEqual([])
  })
})

describe('checkly.config.ts', () => {
  const base = { projectName: 'Project', logicalId: 'project' }

  it('reports unknown properties and unexpected values', async () => {
    const config = {
      ...base,
      check: {},
      checks: { frequency: 'ten', tag: ['a'], browserChecks: { testMatches: '*.spec.ts' } },
      cli: { runLocation: 'us-east-9' },
    }

    expect(await reportsOf(diagnostics => validateConfigProperties(diagnostics, config))).toEqual([
      `check: Property "check" does not exist in the Checkly config, so it may have no effect.`
      + `\n\nHint: Did you mean "checks"?`,
      `checks.frequency: The value provided for property "checks.frequency" is not supported.`
      + `\n\nReason: Expected a number, but got "ten".`,
      `checks.tag: Property "checks.tag" does not exist in the Checkly config, so it may have no effect.`
      + `\n\nHint: Did you mean "checks.tags"?`,
      `checks.browserChecks.testMatches: Property "checks.browserChecks.testMatches" does not exist in the Checkly config, so it may have no effect.`
      + `\n\nHint: Did you mean "checks.browserChecks.testMatch"?`,
      `cli.runLocation: The value provided for property "cli.runLocation" is not supported.`
      + `\n\nReason: Checkly has no location "us-east-9".`,
    ])
  })

  it('accepts what the config takes', async () => {
    const config = {
      ...base,
      repoUrl: 'https://github.com/checkly/checkly-cli',
      checks: {
        frequency: Frequency.EVERY_5M,
        locations: ['us-east-1'],
        checkMatch: ['a', 'b'],
        playwrightConfig: { use: { trace: 'on' } },
        // Left to the PlaywrightCheck it becomes.
        playwrightChecks: [{ logicalId: 'suite', name: 'Suite', retries: 2 }],
      },
      bundle: { packages: { prune: { devDependencies: true }, embed: ['a'] } },
      runner: { registries: { upstreams: { npm: { url: 'https://example.com' } }, packages: [{ pattern: '**', upstreams: ['npm'] }] } },
      cli: { runLocation: 'eu-west-1', reporters: ['list'], retries: 0 },
    }

    expect(await reportsOf(diagnostics => validateConfigProperties(diagnostics, config))).toEqual([])
  })
})
