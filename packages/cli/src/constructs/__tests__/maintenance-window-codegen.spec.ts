import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { generateIntoProgram } from '../../codegen/generate.js'
import { ConstructCodegen } from '../construct-codegen.js'
import {
  MaintenanceWindowCodegen,
  type MaintenanceWindowResource,
  type MaintenanceWindowStatusPageVisibilityResource,
} from '../maintenance-window-codegen.js'
import { Context } from '../internal/codegen/index.js'
import { Program } from '../../sourcegen/index.js'

describe('MaintenanceWindowCodegen', () => {
  let rootDirectory: string

  beforeEach(async () => {
    rootDirectory = await mkdtemp(path.join(tmpdir(), 'maintenance-window-codegen-'))
  })

  afterEach(async () => {
    await rm(rootDirectory, { recursive: true, force: true })
  })

  async function generate (resource: MaintenanceWindowResource): Promise<string> {
    const program = new Program({
      rootDirectory,
      constructFileSuffix: '.check',
      specFileSuffix: '.spec',
      language: 'typescript',
    })
    const codegen = new MaintenanceWindowCodegen(program)
    const context = new Context()

    codegen.prepare('maintenance-window', resource, context)
    codegen.gencode('maintenance-window', resource, context)
    await program.realize()

    const [filePath] = program.paths
    if (filePath === undefined) {
      throw new Error('Codegen did not register a generated file')
    }
    return readFile(filePath, 'utf8')
  }

  const baseResource: MaintenanceWindowResource = {
    name: 'Weekly database maintenance',
    tags: ['database'],
    startsAt: '2030-01-01T09:00:00.000Z',
    endsAt: '2030-01-01T10:00:00.000Z',
  }

  it('emits the timezone and the pause and silence scope', async () => {
    const source = await generate({
      ...baseResource,
      timezone: 'Europe/Berlin',
      pauseAllChecks: true,
      silenceAlertsTags: ['api'],
      silenceAllAlerts: true,
    })

    expect(source).toContain(`timezone: 'Europe/Berlin'`)
    expect(source).toContain(`pauseAllChecks: true`)
    expect(source).toContain(`silenceAlertsTags: [`)
    expect(source).toContain(`silenceAllAlerts: true`)
  })

  it('emits the cron expression between the repeat unit and the repeat end', async () => {
    const source = await generate({
      ...baseResource,
      repeatCron: '0 22 * * 6',
      repeatEndsAt: '2030-06-01T00:00:00.000Z',
      timezone: 'Europe/Berlin',
    })

    expect(source).toContain(`repeatCron: '0 22 * * 6'`)
    const order = ['endsAt', 'repeatCron', 'repeatEndsAt', 'timezone'].map(key => source.indexOf(`  ${key}: `))
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(order).not.toContain(-1)
  })

  it.each([undefined, null, ''])('omits a repeatCron of %o', async repeatCron => {
    const source = await generate({ ...baseResource, repeatInterval: 1, repeatUnit: 'WEEK', repeatCron })

    expect(source).toContain(`repeatUnit: 'WEEK'`)
    expect(source).not.toContain('repeatCron')
  })

  it('emits the description right after the name', async () => {
    const source = await generate({ ...baseResource, description: 'Upgrade the database' })

    expect(source).toContain(`description: 'Upgrade the database'`)
    const order = ['name', 'description', 'tags'].map(key => source.indexOf(`  ${key}: `))
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(order).not.toContain(-1)
  })

  it.each([undefined, null, ''])('omits a description of %o', async description => {
    const source = await generate({ ...baseResource, description })

    expect(source).not.toContain('description')
  })

  it('omits unset and default values', async () => {
    const source = await generate({
      ...baseResource,
      timezone: null,
      pauseAllChecks: false,
      silenceAlertsTags: [],
      silenceAllAlerts: false,
    })

    expect(source).toContain(`tags: [`)
    expect(source).not.toContain('timezone')
    expect(source).not.toContain('pauseAllChecks')
    expect(source).not.toContain('silenceAlertsTags')
    expect(source).not.toContain('silenceAllAlerts')
  })

  it('omits the UTC timezone, which is what an omitted timezone means', async () => {
    const source = await generate({ ...baseResource, timezone: 'UTC' })

    expect(source).not.toContain('timezone')
  })

  it('omits an empty tag list', async () => {
    const source = await generate({ ...baseResource, tags: [], pauseAllChecks: true })

    expect(source).not.toContain('tags')
    expect(source).toContain(`pauseAllChecks: true`)
  })
})

describe('MaintenanceWindowCodegen statusPageVisibility', () => {
  const PAGE_ID = '11111111-1111-4111-8111-111111111111'
  const API_ID = '22222222-2222-4222-8222-222222222222'
  const WEB_ID = '33333333-3333-4333-8333-333333333333'
  const SERVICE_ID = '44444444-4444-4444-8444-444444444444'
  const V2_PAGE_ID = '55555555-5555-4555-8555-555555555555'
  const WINDOW_FILE = 'resources/maintenance-windows/database-upgrade.check.ts'

  const defaults: MaintenanceWindowStatusPageVisibilityResource = {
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

  const window = (statusPageVisibility: Partial<MaintenanceWindowStatusPageVisibilityResource> | undefined) => ({
    type: 'maintenance-window' as const,
    logicalId: 'database-upgrade',
    payload: {
      id: 'mw-uuid',
      name: 'Database upgrade',
      tags: ['database'],
      startsAt: '2030-01-01T09:00:00.000Z',
      endsAt: '2030-01-01T10:00:00.000Z',
      statusPageVisibility: statusPageVisibility === undefined ? undefined : { ...defaults, ...statusPageVisibility },
    },
  })

  const v3Page = {
    type: 'status-page' as const,
    logicalId: 'acme',
    payload: { id: PAGE_ID, version: 3, name: 'ACME Status', url: 'acme-status' },
  }
  const component = (id: string, name: string, displayOrder: number) => ({
    type: 'status-page-component' as const,
    logicalId: name.toLowerCase(),
    payload: { id, statusPageId: PAGE_ID, parentId: null, type: 'SERVICE', name, displayOrder },
  })
  const statusPageService = {
    type: 'status-page-service' as const,
    logicalId: 'website',
    payload: { id: SERVICE_ID, name: 'Website' },
  }

  function generate (resources: any[], auxiliary?: any[]): { files: Record<string, string>, failures: string[] } {
    const program = new Program({
      rootDirectory: '.',
      constructFileSuffix: '.check',
      specFileSuffix: '.spec',
      language: 'typescript',
    })
    const failures = generateIntoProgram({ resources, auxiliary }, program, new ConstructCodegen(program))
    const files = Object.fromEntries(program.render().map(file => [file.path.replace(/\\/g, '/'), file.content.toString()]))
    return { files, failures: failures.map(failure => `${failure.resource.logicalId}: ${failure.cause.message}`) }
  }

  it.each([
    ['absent', undefined],
    ['all defaults', {}],
  ])('writes no statusPageVisibility when it is %s', (_, visibility) => {
    const { files, failures } = generate([window(visibility)])
    expect(failures).toEqual([])
    expect(files[WINDOW_FILE]).not.toContain('statusPageVisibility')
  })

  it('writes the defaults the code being compared spells out', () => {
    const program = new Program({ rootDirectory: '.', constructFileSuffix: '.check', specFileSuffix: '.spec', language: 'typescript' })
    const context = new Context({
      spelledOut: new Set(['statusPageVisibility', 'statusPageVisibility.enabled', 'statusPageVisibility.statusPageIds']),
    })
    const codegen = new MaintenanceWindowCodegen(program)
    const resource = window({}).payload
    codegen.gencode('database-upgrade', resource, context)
    const [file] = program.render()
    expect(file.content.toString()).toContain([
      '  statusPageVisibility: {',
      '    enabled: false,',
      '    statusPages: [],',
      '  },',
    ].join('\n'))
  })

  it('also takes a spelled-out list by the construct\'s name', () => {
    const program = new Program({ rootDirectory: '.', constructFileSuffix: '.check', specFileSuffix: '.spec', language: 'typescript' })
    const context = new Context({
      spelledOut: new Set(['statusPageVisibility', 'statusPageVisibility.statusPages', 'statusPageVisibility.services']),
    })
    new MaintenanceWindowCodegen(program).gencode('database-upgrade', window({}).payload, context)
    const [file] = program.render()
    expect(file.content.toString()).toContain([
      '  statusPageVisibility: {',
      '    statusPages: [],',
      '    services: [],',
      '  },',
    ].join('\n'))
  })

  it('fails a window linked to status pages it affects nothing on', () => {
    const { files, failures } = generate([window({ enabled: true, statusPageIds: [PAGE_ID] })])
    expect(failures).toEqual([
      `database-upgrade: The maintenance window is linked to the status pages ${PAGE_ID} without affecting any of `
      + 'their services or components. Select the affected services or components, or unlink the pages, in the '
      + 'Checkly app, and import again.',
    ])
    expect(files[WINDOW_FILE]).toBeUndefined()
  })

  it('writes the settings that differ from the defaults, in the construct\'s order', () => {
    const { files } = generate([window({
      enabled: true,
      severity: 'MAJOR',
      notifyOnStart: true,
      reminderMinutesBefore: [90, 120, 1440],
      autoEnd: false,
      showAffectedServices: false,
    })])
    expect(files[WINDOW_FILE]).toContain([
      '  statusPageVisibility: {',
      '    enabled: true,',
      '    severity: \'MAJOR\',',
      '    notifyOnStart: true,',
      '    notifyBefore: [',
      '      {',
      '        minutes: 90,',
      '      },',
      '      {',
      '        hours: 2,',
      '      },',
      '      {',
      '        days: 1,',
      '      },',
      '    ],',
      '    autoEnd: false,',
      '    showAffectedServices: false,',
      '  },',
    ].join('\n'))
  })

  it('writes affectAllServices without the services the account expands it to', () => {
    const { files } = generate([window({
      enabled: true,
      affectAllServices: true,
      statusPageIds: [PAGE_ID],
      serviceIds: [SERVICE_ID],
    })])
    const source = files[WINDOW_FILE]
    expect(source).toContain([
      '  statusPageVisibility: {',
      '    enabled: true,',
      '    affectAllServices: true,',
      '    statusPages: [',
      `      StatusPageV3.fromId('${PAGE_ID}'),`,
      '    ],',
      '  },',
    ].join('\n'))
    expect(source).not.toContain('services:')
  })

  it('writes the links of a hidden window', () => {
    const { files } = generate([v3Page, window({
      statusPageIds: [PAGE_ID],
      componentConfigs: [{ statusPageId: PAGE_ID, affectAllComponents: true, components: [] }],
    })])
    const source = files[WINDOW_FILE]
    expect(source).not.toContain('enabled')
    expect(source).toContain([
      '  statusPageVisibility: {',
      '    statusPages: [',
      '      acmeStatusPage,',
      '    ],',
      '    componentConfigs: [',
      '      {',
      '        statusPage: acmeStatusPage,',
      '        affectAllComponents: true,',
      '      },',
      '    ],',
      '  },',
    ].join('\n'))
  })

  it('writes a migrated page with its services and component configs as variables', () => {
    const { files, failures } = generate([
      v3Page,
      component(API_ID, 'API', 0),
      component(WEB_ID, 'Web', 1),
      statusPageService,
      window({
        enabled: true,
        severity: 'MINOR',
        statusPageIds: [PAGE_ID],
        serviceIds: [SERVICE_ID],
        componentConfigs: [{
          statusPageId: PAGE_ID,
          affectAllComponents: false,
          components: [
            { componentId: API_ID, status: 'UNDER_MAINTENANCE' },
            { componentId: WEB_ID, status: 'DEGRADED_PERFORMANCE' },
          ],
        }],
      }),
    ])
    expect(failures).toEqual([])
    const source = files[WINDOW_FILE]
    expect(source).toContain('import { acmeStatusPage } from \'../status-pages/acme-status.check\'')
    expect(source).toContain('import { websiteService } from \'../status-pages/services/website.check\'')
    expect(source).toContain([
      '  statusPageVisibility: {',
      '    enabled: true,',
      '    severity: \'MINOR\',',
      '    statusPages: [',
      '      acmeStatusPage,',
      '    ],',
      '    services: [',
      '      websiteService,',
      '    ],',
      '    componentConfigs: [',
      '      {',
      '        statusPage: acmeStatusPage,',
      '        components: [',
      '          {',
      '            component: apiComponent,',
      '          },',
      '          {',
      '            component: webComponent,',
      '            status: \'DEGRADED_PERFORMANCE\',',
      '          },',
      '        ],',
      '      },',
      '    ],',
      '  },',
    ].join('\n'))
  })

  it('refers to pages, services and components outside the import by ID', () => {
    const { files } = generate([window({
      enabled: true,
      statusPageIds: [PAGE_ID],
      serviceIds: [SERVICE_ID],
      componentConfigs: [{ statusPageId: PAGE_ID, components: [{ componentId: API_ID, status: 'MAJOR_OUTAGE' }] }],
    })])
    const source = files[WINDOW_FILE]
    expect(source).toContain(`StatusPageV3.fromId('${PAGE_ID}')`)
    expect(source).toContain(`StatusPageService.fromId('${SERVICE_ID}')`)
    expect(source).toContain(`component: StatusPageV3Component.fromId('${API_ID}'),`)
    expect(source).toContain('status: \'MAJOR_OUTAGE\',')
  })

  const v2Page = {
    type: 'status-page' as const,
    logicalId: 'legacy',
    payload: { id: V2_PAGE_ID, version: 2, name: 'Legacy', url: 'legacy', cards: [] },
  }
  /** A linked page the import does not generate, as an import plan lists it among `auxiliary`. */
  const auxiliaryPage = (id: string, name: string, version: number) =>
    ({ type: 'status-page', physicalId: id, payload: { id, name, version } })
  const linkedV2 = () => window({ enabled: true, statusPageIds: [V2_PAGE_ID], affectAllServices: true })

  it('refers to an auxiliary v2 page by StatusPage.fromId(), with its name', () => {
    const { files, failures } = generate([linkedV2()], [auxiliaryPage(V2_PAGE_ID, 'Legacy', 2)])
    expect(failures).toEqual([])
    const source = files[WINDOW_FILE]
    expect(source).toContain('import { MaintenanceWindow, StatusPage } from \'checkly/constructs\'')
    expect(source).toContain([
      '    statusPages: [',
      `      StatusPage.fromId('${V2_PAGE_ID}'), // Legacy`,
      '    ],',
    ].join('\n'))
    expect(source).not.toContain('StatusPageV3')
  })

  it('keeps a name referencedNames gives over an auxiliary page\'s', () => {
    const program = new Program({
      rootDirectory: '.',
      constructFileSuffix: '.check',
      specFileSuffix: '.spec',
      language: 'typescript',
    })
    const failures = generateIntoProgram(
      { resources: [linkedV2()], auxiliary: [auxiliaryPage(V2_PAGE_ID, 'Legacy', 2)] },
      program,
      new ConstructCodegen(program),
      { referencedNames: { 'status-page': { [V2_PAGE_ID]: 'Given' } } },
    )
    expect(failures).toEqual([])
    const source = program.render().find(file => file.path.replace(/\\/g, '/') === WINDOW_FILE)!.content.toString()
    expect(source).toContain(`      StatusPage.fromId('${V2_PAGE_ID}'), // Given`)
  })

  it.each([
    ['without a name', { id: V2_PAGE_ID, version: 2 }],
    ['without a version', { id: V2_PAGE_ID, name: 'Legacy' }],
    ['without an ID', { name: 'Legacy', version: 2 }],
  ])('refuses an auxiliary status page %s, as it refuses an invalid private location', (_, payload) => {
    expect(() => generate([linkedV2()], [{ type: 'status-page', payload }])).toThrow(
      /Failed to process auxiliary resource 'status-page:undefined': Error: Invalid auxiliary status page/,
    )
  })

  it('refuses an auxiliary status page of a later version, naming the version', () => {
    expect(() => generate([linkedV2()], [{ type: 'status-page', payload: { id: V2_PAGE_ID, name: 'Next', version: 4 } }]))
      .toThrow(/Error: This version of checkly does not support v4 status pages\./)
  })

  it('takes no page version from an older plan\'s statusPageVersions: a page no source knows is a v3 page', () => {
    const linked = linkedV2()
    const { files, failures } = generate([
      { ...linked, payload: { ...linked.payload, statusPageVersions: { [V2_PAGE_ID]: 2 } } },
    ])
    expect(failures).toEqual([])
    expect(files[WINDOW_FILE]).toContain(`      StatusPageV3.fromId('${V2_PAGE_ID}'),`)
    expect(files[WINDOW_FILE]).not.toContain('statusPageVersions')
  })

  it('refers to a v2 page imported in the same run by its variable', () => {
    const { files, failures } = generate([v2Page, linkedV2()])
    expect(failures).toEqual([])
    const source = files[WINDOW_FILE]
    expect(source).toContain('import { legacyPage } from \'../status-pages/legacy.check\'')
    expect(source).toContain([
      '    statusPages: [',
      '      legacyPage,',
      '    ],',
    ].join('\n'))
    expect(source).not.toContain('fromId')
  })

  it('refers to a v2 page the project already exports by its export', () => {
    const program = new Program({
      rootDirectory: '.',
      constructFileSuffix: '.check',
      specFileSuffix: '.spec',
      language: 'typescript',
    })
    const failures = generateIntoProgram(
      { resources: [linkedV2()], friends: [{ type: 'status-page', logicalId: 'legacy', physicalId: V2_PAGE_ID }] },
      program,
      new ConstructCodegen(program),
      {
        friendExport: (type, logicalId) => ({
          type,
          logicalId,
          filePath: 'pages/legacy.check.ts',
          exportName: 'legacyPage',
        }),
      },
    )
    expect(failures).toEqual([])
    const source = program.render().find(file => file.path.replace(/\\/g, '/') === WINDOW_FILE)!.content.toString()
    expect(source).toContain('import { legacyPage } from \'../../pages/legacy.check\'')
    expect(source).toContain([
      '    statusPages: [',
      '      legacyPage,',
      '    ],',
    ].join('\n'))
    expect(source).not.toContain('fromId')
  })

  it('links v2 and v3 pages side by side, each by its own class', () => {
    const { files, failures } = generate([window({
      enabled: true,
      statusPageIds: [PAGE_ID, V2_PAGE_ID],
      serviceIds: [SERVICE_ID],
      componentConfigs: [{ statusPageId: PAGE_ID, affectAllComponents: true }],
    })], [auxiliaryPage(PAGE_ID, 'ACME Status', 3), auxiliaryPage(V2_PAGE_ID, 'Legacy', 2)])
    expect(failures).toEqual([])
    const source = files[WINDOW_FILE]
    expect(source).toContain([
      '    statusPages: [',
      `      StatusPageV3.fromId('${PAGE_ID}'), // ACME Status`,
      `      StatusPage.fromId('${V2_PAGE_ID}'), // Legacy`,
      '    ],',
      '    services: [',
      `      StatusPageService.fromId('${SERVICE_ID}'),`,
      '    ],',
      '    componentConfigs: [',
      '      {',
      `        statusPage: StatusPageV3.fromId('${PAGE_ID}'), // ACME Status`,
      '        affectAllComponents: true,',
      '      },',
      '    ],',
    ].join('\n'))
  })
})
