import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  generateConstructFiles,
  ImportSafetyViolation,
  UnsupportedResourceTypeError,
  UnsupportedScriptError,
  type GenerateChanges,
  type GeneratedConstructFile,
  type GenerateFriend,
  type GenerateResource,
} from '../index.js'
import { generateIntoProgram, type ImportChanges } from '../generate.js'
import type { ProjectDefaults } from '../../constructs/internal/codegen/index.js'
import type { ConstructExport } from '../../constructs/session.js'
import { ConstructCodegen, sortResources } from '../../constructs/construct-codegen.js'
import { Program } from '../../sourcegen/index.js'
import { DECLARABLE_RESOURCES } from './helpers/declarable-resources.js'

const require = createRequire(import.meta.url)

// An API check with setup and teardown snippets (one requiring the other
// through `./snippets/`), a URL monitor subscribed to an alert channel and
// assigned to a private location (one of each inside the changes, one
// outside), a v3 status page with components and an automation rule, and a
// Playwright check suite.
const fixture = (): GenerateChanges => structuredClone(require('./fixtures/changes.json'))

const without = (changes: GenerateChanges, logicalId: string): GenerateChanges => ({
  ...changes,
  resources: changes.resources.filter(resource => resource.logicalId !== logicalId),
})

// The first error along the `cause` chain, the error itself included, that is an instance of `type`.
function causeOfType<T> (error: unknown, type: new (...args: any[]) => T): T | undefined {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (current instanceof type) {
      return current
    }
  }
  return undefined
}

function file (files: GeneratedConstructFile[], filePath: string): string {
  const match = files.find(file => file.path === filePath)
  if (match === undefined) {
    throw new Error(`No file '${filePath}' among ${files.map(file => file.path).join(', ')}`)
  }
  return match.content
}

const API_CHECK = 'resources/api-checks/orders-api/orders-api.check.ts'
const URL_MONITOR = 'resources/url-monitors/homepage.check.ts'
const RULE = 'resources/status-pages/automation-rules/api-outage.check.ts'
const PLAYWRIGHT_SUITE = 'resources/playwright-check-suites/storefront-smoke-suite/storefront-smoke-suite.check.ts'

describe('generateConstructFiles', () => {
  it('generates every file of the changes, with paths relative to the root', () => {
    const { files } = generateConstructFiles(fixture())
    expect(files.map(file => file.path).sort()).toEqual([
      'resources/alert-channels/email/ops.check.ts',
      'resources/api-checks/orders-api/orders-api.check.ts',
      'resources/api-checks/orders-api/setup-script.ts',
      'resources/api-checks/orders-api/snippets/auth-helper.ts',
      'resources/api-checks/orders-api/teardown-script.ts',
      'resources/playwright-check-suites/e2-e-suite/e2-e-suite.check.ts',
      'resources/private-locations/office.check.ts',
      'resources/status-pages/acme-status.check.ts',
      'resources/status-pages/automation-rules/api-outage.check.ts',
      'resources/status-pages/components/platform.check.ts',
      'resources/status-pages/components/public-api.check.ts',
      'resources/url-monitors/homepage.check.ts',
      'snippets/auth-helper.ts',
      'snippets/setup-login.ts',
      'snippets/snippets/auth-helper.ts',
    ])
  })

  it('writes snippets, the scripts that use them and the aliases for cross-snippet requires', () => {
    const { files } = generateConstructFiles(fixture())
    expect(file(files, 'snippets/auth-helper.ts')).toEqual('module.exports = { cleanup () {} }\n')
    expect(file(files, 'snippets/setup-login.ts'))
      .toEqual('const helper = require(\'./snippets/auth-helper\')\nhelper.cleanup()\n')
    // `setup-login` requires `./snippets/auth-helper`, which resolves through the alias.
    expect(file(files, 'snippets/snippets/auth-helper.ts'))
      .toContain('This file has been generated to help resolve cross-snippet imports.')
    expect(file(files, 'snippets/snippets/auth-helper.ts')).toContain('import \'../auth-helper\'\n')
    expect(file(files, 'resources/api-checks/orders-api/setup-script.ts'))
      .toEqual('import \'../../../snippets/setup-login\'\n')
    expect(file(files, 'resources/api-checks/orders-api/teardown-script.ts'))
      .toEqual('const helper = require(\'./snippets/auth-helper\')\nhelper.cleanup()')
    expect(file(files, 'resources/api-checks/orders-api/snippets/auth-helper.ts'))
      .toEqual('import \'../../../../snippets/auth-helper\'\n')
    expect(file(files, API_CHECK)).toContain([
      '  setupScript: {',
      '    entrypoint: \'./setup-script.ts\',',
      '  },',
      '  tearDownScript: {',
      '    entrypoint: \'./teardown-script.ts\',',
      '  },',
    ].join('\n'))
  })

  it('generates a v3 status page with its components and automation rules', () => {
    const { files } = generateConstructFiles(fixture())
    expect(file(files, 'resources/status-pages/acme-status.check.ts'))
      .toContain('export const acmeStatusPage = new StatusPageV3(\'status-page\', {')
    expect(file(files, 'resources/status-pages/components/public-api.check.ts')).toContain([
      'export const publicApiComponent = new StatusPageV3Component(\'api-component\', {',
      '  statusPage: acmeStatusPage,',
    ].join('\n'))
    expect(file(files, 'resources/status-pages/components/public-api.check.ts'))
      .toContain('  parent: platformComponent,\n')
    expect(file(files, RULE)).toContain('      component: publicApiComponent,\n')
    expect(file(files, RULE))
      .toContain('      component: StatusPageV3Component.fromId(\'cccccccc-0000-4000-8000-000000000099\'),\n')
  })

  it('refers to subscribed channels and assigned locations by variable, or by ID outside the changes', () => {
    const { files } = generateConstructFiles(fixture())
    const source = file(files, URL_MONITOR)
    expect(source).toContain('import { opsEmailAlert } from \'../alert-channels/email/ops.check\'\n')
    expect(source).toContain('import { officeLocation } from \'../private-locations/office.check\'\n')
    expect(source).toContain([
      '  privateLocations: [',
      '    officeLocation,',
      '    PrivateLocation.fromId(\'bbbbbbbb-0000-4000-8000-000000000002\'),',
      '  ],',
    ].join('\n'))
    expect(source).toContain([
      '  alertChannels: [',
      '    opsEmailAlert,',
      '    AlertChannel.fromId(8),',
      '  ],',
    ].join('\n'))
  })

  it('refers to a group outside the changes by ID', () => {
    const { files } = generateConstructFiles(fixture())
    expect(file(files, API_CHECK)).toContain('  group: CheckGroupV2.fromId(42),\n')
  })

  it('generates a Playwright check suite\'s construct with its config path rebased onto the file\'s directory', () => {
    const { files, failures } = generateConstructFiles({
      resources: [{
        type: 'check',
        logicalId: 'storefront-smoke',
        physicalId: 'eeeeeeee-0000-4000-8000-000000000001',
        payload: {
          id: 'eeeeeeee-0000-4000-8000-000000000001',
          checkType: 'PLAYWRIGHT',
          name: 'Storefront smoke suite',
          frequency: 10,
          activated: true,
          muted: false,
          locations: ['eu-west-1', 'us-east-1'],
          tags: ['storefront'],
          testCommand: 'npx playwright test --config playwright.config.ts --project chromium mobile --grep \'@smoke|@critical\'',
          installCommand: 'npm ci',
          useGlobalAlertSettings: true,
          codeBundlePath: 'bundles/storefront.tar.gz',
          codeBundleSha256: 'abc123',
        },
      }],
    }, { projectDefaults: {} })
    expect(failures).toEqual([])
    expect(files.map(file => file.path)).toEqual([PLAYWRIGHT_SUITE])
    expect(file(files, PLAYWRIGHT_SUITE)).toEqual([
      'import { Frequency, PlaywrightCheck } from \'checkly/constructs\'',
      '',
      'new PlaywrightCheck(\'storefront-smoke\', {',
      '  name: \'Storefront smoke suite\',',
      '  playwrightConfigPath: \'../../../playwright.config.ts\',',
      '  pwProjects: [',
      '    \'chromium\',',
      '    \'mobile\',',
      '  ],',
      '  pwTags: [',
      '    \'@smoke\',',
      '    \'@critical\',',
      '  ],',
      '  installCommand: \'npm ci\',',
      '  locations: [',
      '    \'eu-west-1\',',
      '    \'us-east-1\',',
      '  ],',
      '  tags: [',
      '    \'storefront\',',
      '  ],',
      '  frequency: Frequency.EVERY_10M,',
      '})',
      '',
    ].join('\n'))
  })

  it('rebases the config path onto a file named by the suite\'s tag', () => {
    const { files } = generateConstructFiles({
      resources: [{
        type: 'check',
        logicalId: 'suite',
        payload: {
          id: 'suite',
          checkType: 'PLAYWRIGHT',
          name: 'Suite',
          tags: ['checkly-import-filename:team/checkout'],
          testCommand: 'npx playwright test --config e2e/playwright.config.ts',
        },
      }],
    })
    const [suite] = files
    expect(suite.path).toEqual('resources/playwright-check-suites/team/checkout/team/checkout.check.ts')
    expect(suite.content).toContain('  playwrightConfigPath: \'../../../../../e2e/playwright.config.ts\',\n')
  })

  it('writes a placeholder config path for a suite whose test command names none', () => {
    const { files, failures } = generateConstructFiles(fixture())
    expect(failures).toEqual([])
    const source = file(files, 'resources/playwright-check-suites/e2-e-suite/e2-e-suite.check.ts')
    expect(source).toContain('  playwrightConfigPath: \'../../../playwright.config.ts\', // Placeholder: point this at the project\'s Playwright config.\n')
    expect(source).not.toContain('codeBundle')
  })

  it('refuses a Playwright check suite on `checkly import`\'s path and still generates the rest', async () => {
    const rootDirectory = await mkdtemp(path.join(tmpdir(), 'generate-into-program-'))
    try {
      const program = new Program({
        rootDirectory,
        constructFileSuffix: '.check',
        specFileSuffix: '.spec',
        language: 'typescript',
      })
      // As `checkly import` calls it.
      const failures = generateIntoProgram(fixture(), program, new ConstructCodegen(program), { projectDefaults: {} })
      expect(failures).toHaveLength(1)
      expect(failures[0].resource.logicalId).toEqual('playwright-suite')
      expect(failures[0].cause.message)
        .toEqual('Playwright check suites cannot be imported: their code bundle cannot be unpacked as source.')
      await program.realize()
      expect(program.paths.some(filePath => filePath.includes('playwright-check-suites'))).toBe(false)
      expect(program.paths).toHaveLength(14)
    } finally {
      await rm(rootDirectory, { recursive: true, force: true })
    }
  })

  it('tells the codegens\' failures apart by class', () => {
    const changes = fixture()
    changes.resources = [
      { type: 'not-a-resource', logicalId: 'unknown', payload: {} },
      {
        type: 'check-group',
        logicalId: 'group-with-snippet',
        payload: { id: 9, name: 'Group', setupSnippetId: 1 },
      },
      {
        type: 'check',
        logicalId: 'handlebars-check',
        payload: {
          id: 'h',
          checkType: 'API',
          name: 'Handlebars',
          localSetupScript: '{{> legacy }}',
          request: { url: 'https://example.com', method: 'GET' },
        },
      },
    ]
    const { failures } = generateConstructFiles(changes)
    const causes = Object.fromEntries(failures.map(({ resource, cause }) => [resource.logicalId, cause]))
    expect(causes.unknown).toBeInstanceOf(UnsupportedResourceTypeError)
    expect((causes.unknown as UnsupportedResourceTypeError).resourceType).toEqual('not-a-resource')
    expect(causes['group-with-snippet']).toBeInstanceOf(ImportSafetyViolation)
    // Raised inside the construct's expression, so wrapped once.
    expect(causes['handlebars-check']).not.toBeInstanceOf(UnsupportedScriptError)
    expect(causeOfType(causes['handlebars-check'], UnsupportedScriptError)?.message)
      .toEqual('Conversion from legacy handlebars syntax is not supported.')
    expect(causeOfType(causes.unknown, ImportSafetyViolation)).toBeUndefined()
  })

  // The builders take only a number for a numeric source; a stored assertion they cannot
  // write exactly fails its resource with an ImportSafetyViolation on the cause chain.
  it('refuses a check whose numeric assertion its builder cannot write exactly', () => {
    const changes = fixture()
    changes.resources = [
      {
        type: 'check',
        logicalId: 'unit-latency',
        payload: {
          id: 'u',
          checkType: 'API',
          name: 'Unit latency',
          request: {
            url: 'https://example.com',
            method: 'GET',
            assertions: [{ source: 'RESPONSE_TIME', comparison: 'LESS_THAN', target: '1500ms', property: '', regex: null }],
          },
        },
      },
    ]
    const { failures } = generateConstructFiles(changes)
    expect(failures.map(({ resource }) => resource.logicalId)).toEqual(['unit-latency'])
    expect(causeOfType(failures[0].cause, ImportSafetyViolation)?.message).toEqual(
      'Unsupported assertion: RESPONSE_TIME LESS_THAN "1500ms" (AssertionBuilder.responseTime() needs a numeric target)',
    )
  })

  it('leaves the caller\'s list of resources in its order', () => {
    const changes = fixture()
    const before = changes.resources.map(resource => resource.logicalId)
    generateConstructFiles(changes)
    expect(changes.resources.map(resource => resource.logicalId)).toEqual(before)
  })

  it('ignores a friend without the variable it is bound to', () => {
    const changes = { ...fixture(), friends: [{ type: 'check-group', logicalId: 'backend', physicalId: 42 }] }
    const { files } = generateConstructFiles(changes)
    expect(file(files, API_CHECK)).toContain('  group: CheckGroupV2.fromId(42),\n')
  })

  it('returns nothing of a resource that failed part-way', () => {
    const changes: GenerateChanges = {
      resources: [{
        type: 'check',
        logicalId: 'b1',
        payload: { id: 'b1', checkType: 'BROWSER', name: 'B1', script: '{{> foo}}' },
      }],
    }
    const { files, failures } = generateConstructFiles(changes)
    expect(failures.map(failure => failure.resource.logicalId)).toEqual(['b1'])
    expect(files).toEqual([])
  })

  it('keeps what the other resources generate when one fails part-way', () => {
    const changes = fixture()
    changes.resources.push({
      type: 'check',
      logicalId: 'b1',
      physicalId: 'b1',
      payload: { id: 'b1', checkType: 'BROWSER', name: 'B1', script: '{{> foo}}' },
    })
    const { files, failures } = generateConstructFiles(changes)
    expect(failures.map(failure => failure.resource.logicalId)).toEqual(['b1'])
    expect(files.some(file => file.path.includes('browser-checks'))).toBe(false)
    expect(files).toHaveLength(15)
  })

  it('names a file after a resource\'s tag only while the name stays inside the root', () => {
    const names = [
      '../../escape', 'team/../../escape', '/abs', 'C:/abs', '\\\\server\\share', '..', '', 'a//b', 'a\0b',
      'team/orders', 'team\\billing',
    ]
    const changes: GenerateChanges = {
      resources: names.map((name, index) => ({
        type: 'check',
        logicalId: `url-${index}`,
        payload: {
          id: `url-${index}`,
          checkType: 'URL',
          name: `Monitor ${index}`,
          tags: [`checkly-import-filename:${name}`],
          request: { url: 'https://www.example.com' },
        },
      })),
    }
    const { files, failures } = generateConstructFiles(changes)
    expect(failures).toEqual([])
    expect(files.map(file => file.path).sort()).toEqual([
      'resources/url-monitors/monitor-0.check.ts',
      'resources/url-monitors/monitor-1.check.ts',
      'resources/url-monitors/monitor-2.check.ts',
      'resources/url-monitors/monitor-3.check.ts',
      'resources/url-monitors/monitor-4.check.ts',
      'resources/url-monitors/monitor-5.check.ts',
      'resources/url-monitors/monitor-6.check.ts',
      'resources/url-monitors/monitor-7.check.ts',
      'resources/url-monitors/monitor-8.check.ts',
      'resources/url-monitors/team/billing.check.ts',
      'resources/url-monitors/team/orders.check.ts',
    ])
  })

  it('treats a type named after an Object.prototype member as unsupported', () => {
    const types = ['constructor', 'toString', '__proto__', 'hasOwnProperty']
    const changes: GenerateChanges = {
      resources: [
        ...types.map(type => ({ type, logicalId: type, payload: {} })),
        ...fixture().resources.filter(resource => resource.logicalId === 'url-monitor'),
      ],
    }
    const { files, failures } = generateConstructFiles(changes)
    expect(failures.map(failure => failure.resource.logicalId).sort()).toEqual([...types].sort())
    for (const { cause } of failures) {
      expect(cause).toBeInstanceOf(UnsupportedResourceTypeError)
    }
    expect(files.map(file => file.path)).toEqual(['resources/url-monitors/homepage.check.ts'])
  })

  it('sorts a type named after an Object.prototype member like any unknown type', () => {
    const resources = [
      { type: 'constructor', logicalId: 'a', payload: {} },
      { type: 'check', logicalId: 'b', payload: {} },
      { type: 'toString', logicalId: 'c', payload: {} },
    ] as any[]
    expect(sortResources(resources).map(resource => resource.logicalId)).toEqual(['b', 'a', 'c'])
  })

  it('names a file after a plain file name from a resource\'s tags', () => {
    const changes: GenerateChanges = {
      resources: [{
        type: 'check',
        logicalId: 'url',
        payload: {
          id: 'url',
          checkType: 'URL',
          name: 'Homepage',
          tags: ['checkly-import-filename:front-page'],
          request: { url: 'https://www.example.com' },
        },
      }],
    }
    const { files } = generateConstructFiles(changes)
    expect(files.map(file => file.path)).toEqual(['resources/url-monitors/front-page.check.ts'])
  })

  describe('project defaults', () => {
    it('writes every prop a project default could fill in when none are given', () => {
      const { files } = generateConstructFiles(fixture())
      const source = file(files, URL_MONITOR)
      expect(source).toContain('  activated: true,\n')
      expect(source).toContain('  muted: false,\n')
      expect(source).toContain('  shouldFail: false,\n')
      expect(source).toContain('  locations: [],\n')
      expect(source).toContain('  tags: [],\n')
      const apiCheck = file(files, API_CHECK)
      expect(apiCheck).toContain('  privateLocations: [],\n')
      expect(apiCheck).toContain('  alertChannels: [],\n')
      expect(apiCheck).toContain('  environmentVariables: [],\n')
      expect(apiCheck).toContain('  runtimeId: \'2025.04\',\n')
    })

    it('leaves out what a project without defaults fills in by itself', () => {
      const { files } = generateConstructFiles(fixture(), { projectDefaults: {} })
      const source = file(files, URL_MONITOR)
      expect(source).not.toMatch(/activated|muted|shouldFail|locations: |tags/)
      const apiCheck = file(files, API_CHECK)
      expect(apiCheck).not.toMatch(/privateLocations|alertChannels|environmentVariables/)
      expect(apiCheck).toContain('  runtimeId: \'2025.04\',\n')
    })

    it('writes what differs from the given project defaults', () => {
      const { files } = generateConstructFiles(fixture(), {
        projectDefaults: { checks: { muted: true, tags: ['prod'] } },
      })
      const source = file(files, URL_MONITOR)
      expect(source).toContain('  muted: false,\n')
      expect(source).toContain('  tags: [],\n')
      expect(source).not.toMatch(/activated|shouldFail|locations: /)
    })
  })

  describe('referenced names', () => {
    const referencedNames = {
      'check-group': { 42: 'Backend' },
      'alert-channel': { 8: 'Pager\nduty' },
      'private-location': { 'bbbbbbbb-0000-4000-8000-000000000002': 'Rack 2' },
      'status-page-component': { 'cccccccc-0000-4000-8000-000000000099': 'Legacy API' },
    }

    it('names a resource referenced by ID in a trailing comment', () => {
      const { files } = generateConstructFiles(fixture(), { referencedNames })
      expect(file(files, API_CHECK)).toContain('  group: CheckGroupV2.fromId(42), // Backend\n')
      expect(file(files, URL_MONITOR)).toContain([
        '  privateLocations: [',
        '    officeLocation,',
        '    PrivateLocation.fromId(\'bbbbbbbb-0000-4000-8000-000000000002\'), // Rack 2',
        '  ],',
      ].join('\n'))
      expect(file(files, RULE)).toContain([
        '      component: StatusPageV3Component.fromId(\'cccccccc-0000-4000-8000-000000000099\'), // Legacy API',
        '      targetImpact: \'DEGRADED_PERFORMANCE\',',
      ].join('\n'))
    })

    it('keeps a name with a line break on the comment\'s line', () => {
      const { files } = generateConstructFiles(fixture(), { referencedNames })
      expect(file(files, URL_MONITOR)).toContain([
        '  alertChannels: [',
        '    opsEmailAlert,',
        '    AlertChannel.fromId(8), // Pager duty',
        '  ],',
      ].join('\n'))
    })

    it('adds no comment to a reference by variable, or to an ID without a name', () => {
      const { files } = generateConstructFiles(fixture(), {
        referencedNames: { 'alert-channel': { 7: 'Ops email' }, 'check-group': { 43: 'Other' } },
      })
      expect(file(files, URL_MONITOR)).toContain('    opsEmailAlert,\n')
      expect(file(files, URL_MONITOR)).toContain('    AlertChannel.fromId(8),\n')
      expect(file(files, API_CHECK)).toContain('  group: CheckGroupV2.fromId(42),\n')
    })
  })

  describe('friends', () => {
    const OUTSIDE_LOCATION = 'bbbbbbbb-0000-4000-8000-000000000002'
    const OUTSIDE_COMPONENT = 'cccccccc-0000-4000-8000-000000000099'
    const MONITOR_SOURCE = 'src/monitors/homepage.check.ts'

    /** The fixture with `sourceFile` set on the resources named in `sourceFiles`, and `friends`. */
    const withFriends = (friends: GenerateFriend[], sourceFiles: Record<string, string> = {}): GenerateChanges => {
      const changes = fixture()
      for (const resource of changes.resources) {
        if (Object.hasOwn(sourceFiles, resource.logicalId)) {
          resource.sourceFile = sourceFiles[resource.logicalId]
        }
      }
      return { ...changes, friends }
    }

    const location = (name: string, file: string, kind: GenerateFriend['variable']['kind']): GenerateFriend => ({
      type: 'private-location', logicalId: 'rack', physicalId: OUTSIDE_LOCATION, variable: { name, file, kind },
    })

    it('imports a named friend relative to the source file, where the construct is generated', () => {
      const { files, failures } = generateConstructFiles(withFriends(
        [{ type: 'check-group', logicalId: 'backend', physicalId: 42, variable: { name: 'backend', file: 'src/groups/index.ts', kind: 'named' } }],
        { 'api-check': 'src/checks/orders.check.ts' },
      ))
      expect(failures).toEqual([])
      const source = file(files, 'src/checks/orders.check.ts')
      expect(source).toContain('import { backend } from \'../groups/index\'\n')
      expect(source).toContain('  group: backend,\n')
      // Its own scripts are written beside it, and imported relative to it.
      expect(source).toContain('    entrypoint: \'./api-check-setup.ts\',\n')
      expect(files.map(({ path }) => path)).not.toContain(API_CHECK)
    })

    it('imports a friend exported by default under its variable', () => {
      const { files } = generateConstructFiles(withFriends(
        [{ type: 'alert-channel', logicalId: 'pager', physicalId: 8, variable: { name: 'pager', file: 'src/alerts.ts', kind: 'default' } }],
        { 'url-monitor': MONITOR_SOURCE },
      ))
      const source = file(files, MONITOR_SOURCE)
      expect(source).toContain('import pager from \'../alerts\'\n')
      expect(source).toContain('    opsEmailAlert,\n    pager,\n')
    })

    it('refers to a friend declared in the source file itself by its variable, with no import', () => {
      for (const kind of ['local', 'named'] as const) {
        const { files } = generateConstructFiles(withFriends(
          [location('rack', MONITOR_SOURCE, kind)],
          { 'url-monitor': MONITOR_SOURCE },
        ))
        const source = file(files, MONITOR_SOURCE)
        expect(source).toContain('    officeLocation,\n    rack,\n')
        expect(source).not.toMatch(/import .*rack/)
      }
    })

    it('aliases a generated construct\'s import that would take the name of a variable of the source file', () => {
      const { files } = generateConstructFiles(withFriends(
        [location('officeLocation', MONITOR_SOURCE, 'local')],
        { 'url-monitor': MONITOR_SOURCE },
      ))
      const source = file(files, MONITOR_SOURCE)
      expect(source).toContain('  officeLocation as officeLocation2,\n')
      expect(source).toContain('    officeLocation2,\n    officeLocation,\n')
    })

    it('refers to a friend only another file can use by fromId(), named in a comment', () => {
      const { files } = generateConstructFiles(
        withFriends([location('rack', 'src/locations.ts', 'local')], { 'url-monitor': MONITOR_SOURCE }),
        { referencedNames: { 'private-location': { [OUTSIDE_LOCATION]: 'Rack 2' } } },
      )
      const source = file(files, MONITOR_SOURCE)
      expect(source).toContain(`    PrivateLocation.fromId('${OUTSIDE_LOCATION}'), // Rack 2\n`)
      expect(source).not.toContain('rack,')
    })

    it('uses friends only for a resource with a source file, whose root the generated path does not share', () => {
      const friends: GenerateFriend[] = [{
        type: 'status-page-component',
        logicalId: 'legacy-api',
        physicalId: OUTSIDE_COMPONENT,
        variable: { name: 'legacyApi', file: 'src/status.ts', kind: 'named' },
      }]
      const without = file(generateConstructFiles(withFriends(friends)).files, RULE)
      expect(without).toContain(`StatusPageV3Component.fromId('${OUTSIDE_COMPONENT}')`)
      expect(without).not.toContain('legacyApi')
      const withSource = file(generateConstructFiles(withFriends(friends, { 'outage-rule': 'src/rules/api.ts' })).files, 'src/rules/api.ts')
      expect(withSource).toContain('import { legacyApi } from \'../status\'\n')
      expect(withSource).toContain('      component: legacyApi,\n')
    })

    it('skips a friend without a valid variable', () => {
      const invalid = [
        { type: 'check-group', logicalId: 'backend', physicalId: 42 },
        { type: 'check-group', logicalId: 'backend', physicalId: 42, variable: { name: 'back end', file: 'src/g.ts', kind: 'named' } },
        { type: 'check-group', logicalId: 'backend', physicalId: 42, variable: { name: 'backend', file: 'src/g.ts', kind: 'other' } },
        { type: 'check-group', logicalId: 'backend', physicalId: 42, variable: { name: 'backend', file: '', kind: 'named' } },
        { type: 'check', logicalId: 'backend', physicalId: 42, variable: { name: 'backend', file: 'src/g.ts', kind: 'named' } },
      ]
      for (const friend of invalid) {
        const skipped: [unknown, string][] = []
        const { files, failures } = generateConstructFiles(
          { ...fixture(), friends: [friend as any] },
          { onSkippedFriend: (skippedFriend, reason) => skipped.push([skippedFriend, reason]) },
        )
        expect(failures).toEqual([])
        expect(file(files, API_CHECK)).toContain('  group: CheckGroupV2.fromId(42),\n')
        expect(skipped).toEqual([[friend, expect.any(String)]])
      }
    })

    it('reports each skipped friend once with why, and none of the valid ones', () => {
      const skipped: [unknown, string][] = []
      const valid = location('rack', 'src/locations.ts', 'named')
      const friends = [
        null,
        { ...valid, physicalId: undefined },
        { type: 'check-group', logicalId: 'backend', physicalId: 'forty-two', variable: valid.variable },
        { ...valid, variable: { ...valid.variable, name: 'back end' } },
        valid,
      ]
      generateConstructFiles(
        { ...fixture(), friends: friends as any },
        { onSkippedFriend: (friend, reason) => skipped.push([friend, reason]) },
      )
      expect(skipped).toEqual([
        [null, 'not an object'],
        [friends[1], 'invalid physical ID undefined'],
        [friends[2], 'invalid physical ID "forty-two"'],
        [friends[3], 'variable name "back end" is not an identifier'],
      ])
    })

    it('matches a group or an alert channel whose physical ID is given as a string', () => {
      const { files } = generateConstructFiles(withFriends([
        { type: 'check-group', logicalId: 'backend', physicalId: '42' as any, variable: { name: 'backend', file: 'src/groups.ts', kind: 'named' } },
        { type: 'alert-channel', logicalId: 'pager', physicalId: '8' as any, variable: { name: 'pager', file: 'src/alerts.ts', kind: 'named' } },
      ], { 'api-check': 'src/a.check.ts', 'url-monitor': MONITOR_SOURCE }))
      expect(file(files, 'src/a.check.ts')).toContain('  group: backend,\n')
      expect(file(files, MONITOR_SOURCE)).toContain('    pager,\n')
    })

    it('skips a friend whose file is not a root-relative path generated code can import, quotes included', () => {
      const files = ['src/it\'s.ts', 'src/"x".ts', 'src/`x`.ts', '/abs/g.ts', 'C:/g.ts', 'src/../g.ts', './g.ts',
        'src//g.ts', 'src\\g.ts', 'src/g\n.ts']
      for (const groupFile of files) {
        const skipped: string[] = []
        const { files: generated } = generateConstructFiles(
          { ...fixture(), friends: [{ type: 'check-group', logicalId: 'backend', physicalId: 42, variable: { name: 'backend', file: groupFile, kind: 'named' } }] },
          { onSkippedFriend: (_, reason) => skipped.push(reason) },
        )
        expect(file(generated, API_CHECK)).toContain('  group: CheckGroupV2.fromId(42),\n')
        expect(skipped).toEqual([`variable file ${JSON.stringify(groupFile)} is not a relative path generated code can import`])
      }
    })

    it('uses no friend when the source file is not a root-relative path', () => {
      const friends: GenerateFriend[] = [
        { type: 'check-group', logicalId: 'backend', physicalId: 42, variable: { name: 'backend', file: 'src/groups.ts', kind: 'named' } },
      ]
      const expected = file(generateConstructFiles(withFriends(friends)).files, API_CHECK)
      for (const sourceFile of ['src/it\'s.check.ts', '/abs/a.check.ts', 'src/../a.check.ts', 'src\\a.check.ts']) {
        expect(file(generateConstructFiles(withFriends(friends, { 'api-check': sourceFile })).files, API_CHECK))
          .toEqual(expected)
      }
    })

    it('refers to one of two friends the source file declares under one variable by it, the other by fromId()', () => {
      const { files } = generateConstructFiles(
        withFriends([
          { type: 'alert-channel', logicalId: 'pager', physicalId: 8, variable: { name: 'rack', file: MONITOR_SOURCE, kind: 'local' } },
          location('rack', MONITOR_SOURCE, 'local'),
        ], { 'url-monitor': MONITOR_SOURCE }),
        { referencedNames: { 'private-location': { [OUTSIDE_LOCATION]: 'Rack 2' } } },
      )
      const source = file(files, MONITOR_SOURCE)
      expect(source).toContain(`    PrivateLocation.fromId('${OUTSIDE_LOCATION}'), // Rack 2\n`)
      expect(source).toContain('    opsEmailAlert,\n    rack,\n')
      expect(source).not.toMatch(/import .*rack/)
    })

    it('refers to an aliased export by the variable its own file binds, and imports it by the export name elsewhere', () => {
      const backend = (groupFile: string): GenerateFriend => ({
        type: 'check-group',
        logicalId: 'backend',
        physicalId: 42,
        variable: { name: 'backend', file: groupFile, kind: 'named', local: 'backendGroup' },
      })
      const sameFile = file(generateConstructFiles(withFriends([backend('src/a.check.ts')], { 'api-check': 'src/a.check.ts' })).files, 'src/a.check.ts')
      expect(sameFile).toContain('  group: backendGroup,\n')
      expect(sameFile).not.toMatch(/import .*backend/)
      const otherFile = file(generateConstructFiles(withFriends([backend('src/groups.ts')], { 'api-check': 'src/a.check.ts' })).files, 'src/a.check.ts')
      expect(otherFile).toContain('import { backend } from \'./groups\'\n')
      expect(otherFile).toContain('  group: backend,\n')
    })

    it('skips a friend whose local is not an identifier, or not of a named export', () => {
      for (const variable of [
        { name: 'backend', file: 'src/g.ts', kind: 'named', local: 'back end' },
        { name: 'backend', file: 'src/g.ts', kind: 'default', local: 'backendGroup' },
      ]) {
        const skipped: unknown[] = []
        generateConstructFiles(
          { ...fixture(), friends: [{ type: 'check-group', logicalId: 'backend', physicalId: 42, variable } as any] },
          { onSkippedFriend: friend => skipped.push(friend) },
        )
        expect(skipped).toHaveLength(1)
      }
    })

    it('keeps the names of the source file\'s own friends, aliasing an import that would take one', () => {
      const { files } = generateConstructFiles(withFriends(
        [
          { type: 'alert-channel', logicalId: 'pager', physicalId: 8, variable: { name: 'rack', file: 'src/alerts.ts', kind: 'named' } },
          location('rack', MONITOR_SOURCE, 'local'),
        ],
        { 'url-monitor': MONITOR_SOURCE },
      ))
      const source = file(files, MONITOR_SOURCE)
      expect(source).toContain('import { rack as rack2 } from \'../alerts\'\n')
      expect(source).toContain('    rack2,\n')
      expect(source).toContain('    officeLocation,\n    rack,\n')
    })

    it('generates the same constructs with source files but no friends, in the source files', () => {
      const changes = withFriends([], { 'url-monitor': MONITOR_SOURCE })
      const moved = generateConstructFiles(changes).files
      const generated = generateConstructFiles(fixture()).files
      // Its imports of constructs generated alongside it are relative to its own directory.
      expect(file(moved, MONITOR_SOURCE)).toEqual(file(generated, URL_MONITOR)
        .replaceAll('from \'../', 'from \'../../resources/'))
      expect(moved.map(({ path }) => path).sort())
        .toEqual(generated.map(({ path }) => path === URL_MONITOR ? MONITOR_SOURCE : path).sort())
    })
  })

  describe('a resource its project declares', () => {
    const group = (overrides: Partial<GenerateResource> = {}): GenerateResource => ({
      type: 'check-group',
      logicalId: 'backend-group',
      physicalId: 41,
      payload: {
        id: 41,
        name: 'Backend',
        activated: true,
        muted: false,
        concurrency: 3,
        locations: ['eu-west-1'],
        tags: [],
        doubleCheck: false,
        retryStrategy: null,
      },
      sourceFile: 'src/groups.ts',
      ...overrides,
    })

    const check = (logicalId: string, payload: Record<string, unknown>, sourceFile?: string): GenerateResource => ({
      type: 'check',
      logicalId,
      physicalId: logicalId,
      payload: { id: logicalId, name: logicalId, frequency: 10, ...payload },
      ...(sourceFile !== undefined ? { sourceFile } : {}),
    })

    const generate = (resources: GenerateResource[], changes: Partial<GenerateChanges> = {}) => {
      const result = generateConstructFiles({ ...changes, resources })
      expect(result.failures).toEqual([])
      return result.files
    }

    const paths = (files: GeneratedConstructFile[]) => files.map(({ path }) => path).sort()

    it('declares the construct in its source file as each kind of variable declares it', () => {
      const cases: [GenerateFriend['variable'], string, string | undefined][] = [
        [{ name: 'backend', file: 'src/groups.ts', kind: 'named' }, 'export const backend = new CheckGroupV2(', undefined],
        [{ name: 'backend', file: 'src/groups.ts', kind: 'named', local: 'backendGroup' }, 'const backendGroup = new CheckGroupV2(', 'export { backendGroup as backend }'],
        [{ name: 'backend', file: 'src/groups.ts', kind: 'default' }, 'const backend = new CheckGroupV2(', 'export default backend'],
        [{ name: 'backend', file: 'src/groups.ts', kind: 'local' }, 'const backend = new CheckGroupV2(', undefined],
      ]
      for (const [variable, opener, tail] of cases) {
        const files = generate([group({ variable })])
        expect(paths(files)).toEqual(['src/groups.ts'])
        const source = file(files, 'src/groups.ts')
        const lines = source.trimEnd().split('\n')
        expect(lines).toContain(`${opener}'backend-group', {`)
        expect(lines.filter(line => line.startsWith('export ')))
          .toEqual(tail === undefined ? (variable.kind === 'named' ? [`${opener}'backend-group', {`] : []) : [tail])
        if (tail !== undefined) {
          // The export follows the declaration after a blank line.
          expect(source.endsWith(`})\n\n${tail}\n`)).toBe(true)
        }
      }
    })

    it('declares an alert channel, a private location, a status page and a service as their variables', () => {
      const resources: GenerateResource[] = [
        {
          type: 'alert-channel',
          logicalId: 'ops',
          physicalId: 7,
          payload: { id: 7, type: 'EMAIL', config: { address: 'ops@example.com' }, sendRecovery: true, sendFailure: true, sendDegraded: false, sslExpiry: false, sslExpiryThreshold: 30 },
          sourceFile: 'src/alerts.ts',
          variable: { name: 'ops', file: 'src/alerts.ts', kind: 'default' },
        },
        {
          type: 'private-location',
          logicalId: 'rack',
          physicalId: 'pl-uuid',
          payload: { id: 'pl-uuid', name: 'Office Rack', slugName: 'office-rack' },
          sourceFile: 'src/locations.ts',
          variable: { name: 'rack', file: 'src/locations.ts', kind: 'named' },
        },
        {
          type: 'status-page',
          logicalId: 'page',
          physicalId: 'page-uuid',
          payload: { id: 'page-uuid', name: 'ACME Status', url: 'acme', version: 3 },
          sourceFile: 'src/status.ts',
          variable: { name: 'statusPage', file: 'src/status.ts', kind: 'local' },
        },
        {
          type: 'status-page-service',
          logicalId: 'api-service',
          physicalId: 'svc-uuid',
          payload: { id: 'svc-uuid', name: 'API' },
          sourceFile: 'src/services.ts',
          variable: { name: 'api', file: 'src/services.ts', kind: 'named', local: 'apiService' },
        },
      ]
      const files = generate(resources)
      expect(file(files, 'src/alerts.ts')).toContain('const ops = new EmailAlertChannel(\'ops\', {')
      expect(file(files, 'src/alerts.ts')).toMatch(/\n\nexport default ops\n$/)
      expect(file(files, 'src/locations.ts')).toContain('export const rack = new PrivateLocation(\'rack\', {')
      expect(file(files, 'src/status.ts')).toMatch(/\nconst statusPage = new StatusPageV3\('page', \{/)
      expect(file(files, 'src/status.ts')).not.toMatch(/^export /m)
      expect(file(files, 'src/services.ts')).toMatch(/\nconst apiService = new StatusPageService\('api-service', \{[^]*\n\nexport \{ apiService as api \}\n$/)
    })

    it('ignores a variable of another file, or one a friend could not have', () => {
      const derived = file(generate([group({ sourceFile: 'src/groups.ts' })]), 'src/groups.ts')
      expect(derived).toContain('export const backendGroup = new CheckGroupV2(')
      for (const variable of [
        { name: 'backend', file: 'src/other.ts', kind: 'named' },
        { name: 'back end', file: 'src/groups.ts', kind: 'named' },
        { name: 'backend', file: 'src/groups.ts', kind: 'default', local: 'backendGroup' },
        { name: 'backend', file: 'src/groups.ts', kind: 'other' },
      ]) {
        expect(file(generate([group({ variable: variable as any })]), 'src/groups.ts')).toEqual(derived)
      }
      const monitor = fixture().resources.find(resource => resource.logicalId === 'url-monitor')!
      const files = generate([{
        ...monitor,
        sourceFile: 'src/monitor.ts',
        variable: { name: 'homepage', file: 'src/other.ts', kind: 'named' },
      }])
      expect(file(files, 'src/monitor.ts')).toContain('\nnew UrlMonitor(\'url-monitor\', {')
      expect(file(files, 'src/monitor.ts')).not.toContain('homepage')
    })

    it('declares every check type, a dashboard, a maintenance window and an automation rule as each kind of variable does', () => {
      const cases: [GenerateFriend['variable'], string, string | undefined][] = [
        [{ name: 'declared', file: 'src/declared.ts', kind: 'named' }, 'export const declared = ', undefined],
        [{ name: 'declared', file: 'src/declared.ts', kind: 'named', local: 'declaredLocally' }, 'const declaredLocally = ', 'export { declaredLocally as declared }'],
        [{ name: 'declared', file: 'src/declared.ts', kind: 'default' }, 'const declared = ', 'export default declared'],
        [{ name: 'declared', file: 'src/declared.ts', kind: 'local' }, 'const declared = ', undefined],
      ]
      for (const { family, type, logicalId, construct, payload } of DECLARABLE_RESOURCES) {
        const resource = { type, logicalId, physicalId: `${logicalId}-uuid`, payload: payload(1), sourceFile: 'src/declared.ts' }
        // Without a variable, the construct is a bare statement.
        const bare = file(generate([resource]), 'src/declared.ts')
        expect(bare, family).toContain(`\nnew ${construct}('${logicalId}', {`)
        expect(bare, family).not.toMatch(/^(export )?const /m)
        for (const [variable, opener, tail] of cases) {
          const source = file(generate([{ ...resource, variable }]), 'src/declared.ts')
          const label = `${family} as ${JSON.stringify(variable)}`
          const lines = source.trimEnd().split('\n')
          expect(lines, label).toContain(`${opener}new ${construct}('${logicalId}', {`)
          expect(lines.filter(line => line.startsWith('export ')), label)
            .toEqual(tail === undefined ? (variable.kind === 'named' ? [`${opener}new ${construct}('${logicalId}', {`] : []) : [tail])
          if (tail !== undefined) {
            expect(source.endsWith(`})\n\n${tail}\n`), label).toBe(true)
          }
        }
      }
    })

    it('declares a check under its variable, aliasing an import of another resource that would take its name', () => {
      const channel = fixture().resources.find(resource => resource.logicalId === 'email-channel')!
      const files = generate([
        { ...channel, sourceFile: 'src/alerts.ts', variable: { name: 'orders', file: 'src/alerts.ts', kind: 'named' } },
        {
          ...check('orders', { checkType: 'API', request: { url: 'https://example.com', method: 'GET' } }, 'src/orders.ts'),
          variable: { name: 'orders', file: 'src/orders.ts', kind: 'named' },
        },
        { type: 'alert-channel-subscription', logicalId: 'subscription', payload: { alertChannelId: 7, checkId: 'orders' } },
      ])
      const source = file(files, 'src/orders.ts')
      expect(source).toContain('import { orders as orders2 } from \'./alerts\'\n')
      expect(source).toContain('export const orders = new ApiCheck(\'orders\', {')
      expect(source).toContain('    orders2,\n')
    })

    it('keeps a check\'s variable against an import another resource in its file generates first', () => {
      const result = generateConstructFiles({
        resources: [
          group({ sourceFile: 'src/checks.ts', variable: { name: 'backend', file: 'src/checks.ts', kind: 'named' } }),
          { type: 'private-location-group-assignment', logicalId: 'assignment', payload: { privateLocationId: 'pl-uuid', groupId: 41 } },
          {
            ...check('orders', { checkType: 'API', request: { url: 'https://example.com', method: 'GET' } }, 'src/checks.ts'),
            variable: { name: 'api', file: 'src/checks.ts', kind: 'named' },
          },
        ],
        friends: [{ type: 'private-location', logicalId: 'rack', physicalId: 'pl-uuid', variable: { name: 'api', file: 'src/locations.ts', kind: 'named' } }],
      })
      expect(result.failures).toEqual([])
      const source = file(result.files, 'src/checks.ts')
      // The group is generated first and imports the location, which takes an alias.
      expect(source.indexOf('new CheckGroupV2(')).toBeLessThan(source.indexOf('new ApiCheck('))
      expect(source).toContain('import { api as api2 } from \'./locations\'\n')
      expect(source).toContain('    api2,\n')
      expect(source).toContain('export const api = new ApiCheck(\'orders\', {')
    })

    it('leaves the variable of a check `checkly import` refuses to the next construct bound to it', () => {
      const target = new Program({ rootDirectory: '.', constructFileSuffix: '.check', specFileSuffix: '.spec', language: 'typescript' })
      const bound = { name: 'api', file: 'src/checks.ts', kind: 'named' as const }
      const changes: ImportChanges = {
        resources: [
          { ...check('suite', { checkType: 'PLAYWRIGHT', testCommand: 'npx playwright test' }, 'src/checks.ts'), variable: bound },
          { ...check('orders', { checkType: 'API', request: { url: 'https://example.com', method: 'GET' } }, 'src/checks.ts'), variable: bound },
        ],
      }
      const failures = generateIntoProgram(changes, target, new ConstructCodegen(target), { asDeclared: true })
      expect(failures.map(({ resource }) => resource.logicalId)).toEqual(['suite'])
      const source = target.render().find(({ path }) => path === 'src/checks.ts')!.content
      expect(source).toContain('export const api = new ApiCheck(\'orders\', {')
      expect(source).not.toContain('PlaywrightCheck')
    })

    it('declares a check under a numbered name when one of the file\'s imports binds its variable', () => {
      const api = (variable: string, fields: Record<string, unknown> = {}) => ({
        ...check('orders', { checkType: 'API', request: { url: 'https://example.com', method: 'GET' }, ...fields }, 'src/orders.ts'),
        variable: { name: variable, file: 'src/orders.ts', kind: 'named' as const },
      })
      // The frequency is written with `Frequency` from `checkly/constructs`.
      const helper = file(generate([api('Frequency')]), 'src/orders.ts')
      expect(helper).toContain('import { ApiCheck, Frequency, RetryStrategyBuilder } from \'checkly/constructs\'\n')
      expect(helper).toContain('export const Frequency2 = new ApiCheck(\'orders\', {')
      expect(helper).toContain('  frequency: Frequency.EVERY_10M,\n')
      expect(helper.match(/^export const Frequency\b/m)).toBeNull()
      // The class itself, imported before the construct is built.
      expect(file(generate([api('ApiCheck')]), 'src/orders.ts')).toContain('export const ApiCheck2 = new ApiCheck(\'orders\', {')
      // A secret, imported from the secrets file.
      const secret = file(generate([api('API_KEY', {
        environmentVariables: [{ key: 'API_KEY', value: 'hidden', locked: true, secret: true }],
      })]), 'src/orders.ts')
      expect(secret).toMatch(/^import \{ API_KEY \} from /m)
      expect(secret).toContain('export const API_KEY2 = new ApiCheck(\'orders\', {')
    })

    it('declares no variable for a check whose source file is its own spec', () => {
      const generatedPath = 'tests/home.check.ts'
      const files = generate([{
        ...check('home', { checkType: 'BROWSER', script: 'test()', scriptPath: 'tests/home.spec.ts' }, 'tests/home.spec.ts'),
        variable: { name: 'home', file: 'tests/home.spec.ts', kind: 'named' },
      }])
      expect(file(files, generatedPath)).toContain('\nnew BrowserCheck(\'home\', {')
      expect(file(files, generatedPath)).not.toMatch(/^(export )?const /m)
    })

    it('renames a friend import that would take the construct\'s own name, never the construct', () => {
      const withLocation = generateConstructFiles({
        resources: [
          group({ variable: { name: 'backend', file: 'src/groups.ts', kind: 'named' } }),
          { type: 'private-location-group-assignment', logicalId: 'assignment', payload: { privateLocationId: 'pl-uuid', groupId: 41 } },
        ],
        friends: [{ type: 'private-location', logicalId: 'rack', physicalId: 'pl-uuid', variable: { name: 'backend', file: 'src/locations.ts', kind: 'named' } }],
      })
      expect(withLocation.failures).toEqual([])
      const source = file(withLocation.files, 'src/groups.ts')
      expect(source).toContain('import { backend as backend2 } from \'./locations\'\n')
      expect(source).toContain('export const backend = new CheckGroupV2(')
      expect(source).toContain('    backend2,\n')
    })

    it('imports a status page from its children as its variable is exported, or refers to it by ID', () => {
      const PAGE = 'cccccccc-0000-4000-8000-000000000001'
      const COMPONENT = 'resources/status-pages/components/platform.check.ts'
      const cases: [GenerateFriend['variable'], string | undefined, string][] = [
        [{ name: 'status', file: 'src/status.ts', kind: 'named' }, 'import { status } from \'../../../src/status\'\n', 'status'],
        [{ name: 'status', file: 'src/status.ts', kind: 'named', local: 'statusPage' }, 'import { status } from \'../../../src/status\'\n', 'status'],
        [{ name: 'statusPage', file: 'src/status.ts', kind: 'default' }, 'import statusPage from \'../../../src/status\'\n', 'statusPage'],
        [{ name: 'statusPage', file: 'src/status.ts', kind: 'local' }, undefined, `StatusPageV3.fromId('${PAGE}')`],
      ]
      for (const [variable, imported, reference] of cases) {
        const changes = fixture()
        const resources = changes.resources.filter(resource => resource.type.startsWith('status-page'))
        resources.find(resource => resource.type === 'status-page')!.sourceFile = 'src/status.ts'
        resources.find(resource => resource.type === 'status-page')!.variable = variable
        const files = generate(resources)
        for (const child of [COMPONENT, RULE]) {
          const source = file(files, child)
          if (imported !== undefined) {
            expect(source).toContain(imported)
          } else {
            expect(source).not.toMatch(/src\/status/)
          }
          expect(source).toContain(`  statusPage: ${reference},`)
        }
      }
    })

    it('refers to a group from its checks as its variable is exported, or by ID, and by name in its own file', () => {
      const cases: [GenerateFriend['variable'], string | undefined, string][] = [
        [{ name: 'backend', file: 'src/groups.ts', kind: 'named', local: 'backendGroup' }, 'import { backend } from \'../../../src/groups\'\n', 'backend'],
        [{ name: 'backend', file: 'src/groups.ts', kind: 'default' }, 'import backend from \'../../../src/groups\'\n', 'backend'],
        [{ name: 'backend', file: 'src/groups.ts', kind: 'local' }, undefined, 'CheckGroupV2.fromId(42)'],
      ]
      for (const [variable, imported, reference] of cases) {
        const changes = fixture()
        const api = changes.resources.find(resource => resource.logicalId === 'api-check')!
        const sameFile = { ...structuredClone(api), logicalId: 'same-file-check', sourceFile: 'src/groups.ts' }
        sameFile.payload.id = 'same-file-check'
        sameFile.payload.name = 'Same file'
        const backend = group({ physicalId: 42, payload: { ...group().payload, id: 42 }, variable })
        const files = generate([backend, api, sameFile], { auxiliary: changes.auxiliary })
        const check = file(files, API_CHECK)
        if (imported !== undefined) {
          expect(check).toContain(imported)
        } else {
          expect(check).not.toMatch(/src\/groups/)
        }
        expect(check).toContain(`  group: ${reference},\n`)
        // A check declared in the group's file refers to it by the name that file binds, without an import.
        const groups = file(files, 'src/groups.ts')
        expect(groups).toContain(`  group: ${variable.local ?? variable.name},\n`)
        expect(groups).not.toMatch(/from '\.\/groups'/)
      }
    })

    it('shares a stored script two checks hold alike, and writes a differing one beside its construct', () => {
      const api = (logicalId: string, setup: string) => check(logicalId, {
        checkType: 'API',
        localSetupScript: setup,
        setupScriptPath: 'utils/setup.ts',
        request: fixture().resources[0].payload.request,
      }, `src/${logicalId}.check.ts`)
      const same = generate([api('first', 'setup()'), api('second', 'setup()')])
      expect(paths(same)).toEqual(['src/first.check.ts', 'src/second.check.ts', 'utils/setup.ts'])
      expect(file(same, 'src/second.check.ts')).toContain('    entrypoint: \'../utils/setup.ts\',\n')

      const differing = generate([api('first', 'setup()'), api('second', 'edited()')])
      expect(paths(differing)).toEqual(['src/first.check.ts', 'src/second-setup.ts', 'src/second.check.ts', 'utils/setup.ts'])
      expect(file(differing, 'utils/setup.ts')).toEqual('setup()')
      expect(file(differing, 'src/second-setup.ts')).toEqual('edited()')
      expect(file(differing, 'src/second.check.ts')).toContain('    entrypoint: \'./second-setup.ts\',\n')

      const browser = (logicalId: string, script: string) =>
        check(logicalId, { checkType: 'BROWSER', script, scriptPath: 'tests/home.spec.ts' }, `src/${logicalId}.check.ts`)
      const specs = generate([browser('first', 'one()'), browser('second', 'two()')])
      expect(file(specs, 'tests/home.spec.ts')).toEqual('one()')
      expect(file(specs, 'src/second.spec.ts')).toEqual('two()')
    })

    it('marks a file two properties share with neither, and one two checks hold as the same property with it', () => {
      const request = fixture().resources[0].payload.request
      const api = (logicalId: string) => check(logicalId, {
        checkType: 'API', localSetupScript: 'shared()', setupScriptPath: 'utils/shared.ts', request,
      }, `src/${logicalId}.check.ts`)
      const property = (files: GeneratedConstructFile[]) => files.find(({ path }) => path === 'utils/shared.ts')?.property

      const sameProperty = generate([api('first'), api('second')])
      expect(paths(sameProperty)).toEqual(['src/first.check.ts', 'src/second.check.ts', 'utils/shared.ts'])
      expect(property(sameProperty)).toBe('/localSetupScript')

      const browser = check('home', { checkType: 'BROWSER', script: 'shared()', scriptPath: 'utils/shared.ts' }, 'src/home.check.ts')
      const twoProperties = generate([browser, api('first')])
      expect(paths(twoProperties)).toEqual(['src/first.check.ts', 'src/home.check.ts', 'utils/shared.ts'])
      expect(file(twoProperties, 'utils/shared.ts')).toEqual('shared()')
      expect(property(twoProperties)).toBeUndefined()
    })

    it('writes no alias for a script at the root, whose `./snippets/` folder holds the snippets', () => {
      const changes = fixture()
      const requiring = 'require(\'./snippets/auth-helper\')'
      const files = generate([
        check('home', { checkType: 'BROWSER', script: requiring, scriptPath: 'home.spec.ts' }, 'src/home.check.ts'),
        check('api', { checkType: 'API', localSetupScript: requiring, request: changes.resources[0].payload.request }, 'api.check.ts'),
      ], { auxiliary: changes.auxiliary })
      expect(paths(files)).toEqual(['api-setup.ts', 'api.check.ts', 'home.spec.ts', 'snippets/auth-helper.ts', 'src/home.check.ts'])
      expect(file(files, 'snippets/auth-helper.ts')).toEqual('module.exports = { cleanup () {} }\n')
    })

    it('numbers a fallback name only against files of the same name and extension', () => {
      const files = generate([
        check('home', { checkType: 'BROWSER', script: 'test()' }, 'src/home.check.ts'),
        { type: 'dashboard', logicalId: 'home', payload: { id: 'home', header: 'Home', customCSS: 'body {}' }, sourceFile: 'src/board.ts' },
      ])
      expect(paths(files)).toEqual(['src/board.ts', 'src/home.check.ts', 'src/home.css', 'src/home.spec.ts'])
    })

    it('never names a script after another check\'s stored script', () => {
      const files = generate([
        check('stored', { checkType: 'BROWSER', script: 'stored()', scriptPath: 'src/home.spec.ts' }, 'src/stored.check.ts'),
        check('home', { checkType: 'BROWSER', script: 'home()' }, 'src/home.check.ts'),
      ])
      expect(file(files, 'src/home.spec.ts')).toEqual('stored()')
      expect(file(files, 'src/home-2.spec.ts')).toEqual('home()')
      expect(file(files, 'src/home.check.ts')).toContain('    entrypoint: \'./home-2.spec.ts\',\n')
    })

    it('marks each file as a construct or a support file, and a support file holding a property with it', () => {
      const { files } = generateConstructFiles(fixture())
      for (const generated of files) {
        expect(generated.kind).toBe(generated.path.endsWith('.check.ts') ? 'construct' : 'support')
      }
      const properties = Object.fromEntries(files.filter(({ property }) => property !== undefined)
        .map(({ path, property }) => [path, property]))
      // The setup script imports a snippet: it holds no property of its own.
      expect(properties).toEqual({ 'resources/api-checks/orders-api/teardown-script.ts': '/localTearDownScript' })

      const declared = generate([
        check('home', { checkType: 'BROWSER', script: 'test()' }, 'src/home.check.ts'),
        check('flow', { checkType: 'MULTI_STEP', script: 'steps()' }, 'src/flow.check.ts'),
        check('api', { checkType: 'API', localSetupScript: 'setup()', localTearDownScript: 'teardown()', request: fixture().resources[0].payload.request }, 'src/api.check.ts'),
        { type: 'dashboard', logicalId: 'board', payload: { id: 'board', header: 'Board', customCSS: 'body {}' }, sourceFile: 'src/board.ts' },
      ])
      expect(declared.map(({ path, kind, property }) => [path, kind, property]).sort()).toEqual([
        ['src/api-setup.ts', 'support', '/localSetupScript'],
        ['src/api-teardown.ts', 'support', '/localTearDownScript'],
        ['src/api.check.ts', 'construct', undefined],
        ['src/board.css', 'support', '/customCSS'],
        ['src/board.ts', 'construct', undefined],
        ['src/flow.check.ts', 'construct', undefined],
        ['src/flow.spec.ts', 'support', '/script'],
        ['src/home.check.ts', 'construct', undefined],
        ['src/home.spec.ts', 'support', '/script'],
      ])
      expect(file(declared, 'src/board.ts')).toContain('    entrypoint: \'./board.css\',\n')
    })

    it('writes a check\'s scripts at their stored paths, relative to the construct in its source file', () => {
      const files = generate([
        check('home', { checkType: 'BROWSER', script: 'require(\'./snippets/auth-helper\')', scriptPath: 'tests/e2e/home.spec.ts' }, 'src/checks/home.check.ts'),
        check('flow', { checkType: 'MULTI_STEP', script: 'steps()', scriptPath: 'tests/flow.spec.ts' }, 'src/checks/flow.check.ts'),
        check('api', {
          checkType: 'API',
          localSetupScript: 'setup()',
          setupScriptPath: 'scripts/setup.ts',
          localTearDownScript: 'require(\'./snippets/auth-helper\')',
          tearDownScriptPath: 'scripts/teardown/teardown.ts',
          request: fixture().resources[0].payload.request,
        }, 'src/checks/api.check.ts'),
      ], { auxiliary: fixture().auxiliary })
      expect(file(files, 'tests/e2e/home.spec.ts')).toEqual('require(\'./snippets/auth-helper\')')
      expect(file(files, 'src/checks/home.check.ts')).toContain('    entrypoint: \'../../tests/e2e/home.spec.ts\',\n')
      expect(file(files, 'tests/flow.spec.ts')).toEqual('steps()')
      expect(file(files, 'src/checks/flow.check.ts')).toContain('    entrypoint: \'../../tests/flow.spec.ts\',\n')
      expect(file(files, 'scripts/setup.ts')).toEqual('setup()')
      expect(file(files, 'scripts/teardown/teardown.ts')).toEqual('require(\'./snippets/auth-helper\')')
      const api = file(files, 'src/checks/api.check.ts')
      expect(api).toContain('    entrypoint: \'../../scripts/setup.ts\',\n')
      expect(api).toContain('    entrypoint: \'../../scripts/teardown/teardown.ts\',\n')
      // The `./snippets/` folder a script requires from is next to that script; global snippets stay where they were.
      expect(file(files, 'tests/e2e/snippets/auth-helper.ts')).toEqual('import \'../../../snippets/auth-helper\'\n')
      expect(file(files, 'scripts/teardown/snippets/auth-helper.ts')).toEqual('import \'../../../snippets/auth-helper\'\n')
      expect(file(files, 'snippets/auth-helper.ts')).toEqual('module.exports = { cleanup () {} }\n')
    })

    it('writes a check\'s scripts without a usable stored path next to its source file, named after its logical ID', () => {
      const api = fixture().resources.find(resource => resource.logicalId === 'api-check')!
      const files = generate([
        { ...api, sourceFile: 'src/checks/orders.check.ts', payload: { ...api.payload, setupScriptPath: 'scripts/setup.ts' } },
        check('home', { checkType: 'BROWSER', script: 'test()', scriptPath: '../outside/home.spec.ts' }, 'src/checks/home.check.ts'),
      ], { auxiliary: fixture().auxiliary })
      // A setup script taken from a snippet has no stored path of its own, whatever the payload holds.
      expect(file(files, 'src/checks/api-check-setup.ts')).toEqual('import \'../../snippets/setup-login\'\n')
      expect(file(files, 'src/checks/api-check-teardown.ts')).toEqual('const helper = require(\'./snippets/auth-helper\')\nhelper.cleanup()')
      expect(file(files, 'src/checks/snippets/auth-helper.ts')).toEqual('import \'../../../snippets/auth-helper\'\n')
      const orders = file(files, 'src/checks/orders.check.ts')
      expect(orders).toContain('    entrypoint: \'./api-check-setup.ts\',\n')
      expect(orders).toContain('    entrypoint: \'./api-check-teardown.ts\',\n')
      expect(file(files, 'src/checks/home.spec.ts')).toEqual('test()')
      expect(file(files, 'src/checks/home.check.ts')).toContain('    entrypoint: \'./home.spec.ts\',\n')
    })

    it('gives two checks declared in one file scripts of their own', () => {
      const files = generate([
        check('home', { checkType: 'BROWSER', name: 'Smoke', script: 'home()' }, 'src/checks.ts'),
        check('cart', { checkType: 'BROWSER', name: 'Smoke', script: 'cart()' }, 'src/checks.ts'),
      ])
      expect(paths(files)).toEqual(['src/cart.spec.ts', 'src/checks.ts', 'src/home.spec.ts'])
      const source = file(files, 'src/checks.ts')
      expect(source).toContain('new BrowserCheck(\'home\', {')
      expect(source).toContain('new BrowserCheck(\'cart\', {')
      expect(source).toContain('    entrypoint: \'./home.spec.ts\',\n')
      expect(source).toContain('    entrypoint: \'./cart.spec.ts\',\n')
      expect(file(files, 'src/home.spec.ts')).toEqual('home()')
      expect(file(files, 'src/cart.spec.ts')).toEqual('cart()')
    })

    it('never names a script after the source file itself', () => {
      const files = generate([check('home', { checkType: 'API', localSetupScript: 'setup()', request: fixture().resources[0].payload.request }, 'src/home-setup.ts')])
      expect(paths(files)).toEqual(['src/home-setup-2.ts', 'src/home-setup.ts'])
      expect(file(files, 'src/home-setup.ts')).toContain('    entrypoint: \'./home-setup-2.ts\',\n')
    })

    it('writes the construct of a check whose source file is its own spec beside that spec, its scripts at their stored paths', () => {
      // The stored path leaves out the folder the deploying project sits in, which the source file names.
      for (const [sourceFile, generatedPath] of [
        ['tests/home.spec.ts', 'tests/home.check.ts'],
        ['packages/web/tests/home.spec.ts', 'packages/web/tests/home.check.ts'],
      ]) {
        const files = generate([check('home', { checkType: 'BROWSER', script: 'test()', scriptPath: 'tests/home.spec.ts' }, sourceFile)])
        expect(paths(files)).toEqual([generatedPath, sourceFile].sort())
        expect(file(files, generatedPath)).toContain('    entrypoint: \'./home.spec.ts\',\n')
      }
      // A path that only ends in the same characters is another file.
      const other = generate([check('home', { checkType: 'BROWSER', script: 'test()', scriptPath: 'home.spec.ts' }, 'tests/my-home.spec.ts')])
      expect(paths(other)).toEqual(['home.spec.ts', 'tests/my-home.spec.ts'])
    })

    it('names the construct beside a check\'s own file as `checkly import` would name it', () => {
      // A check built from `testMatch` has its spec's path as its logical ID.
      const spec = 'src/__checks__/home.spec.ts'
      const own = (payload: Record<string, unknown>) =>
        paths(generate([check(spec, { checkType: 'BROWSER', name: 'home.spec.ts', script: 'test()', scriptPath: spec, ...payload }, spec)]))
      expect(own({})).toEqual(['src/__checks__/home-spec-ts.check.ts', spec])
      expect(own({ tags: ['checkly-import-filename:team/smoke'] })).toEqual([spec, 'src/__checks__/smoke.check.ts'])
      // With the extension a tag gives, for a project whose `checkMatch` matches it.
      for (const name of ['smoke.check.ts', 'smoke.monitor.ts', 'smoke.ts', 'smoke.check.js']) {
        expect(own({ tags: [`checkly-import-filename:${name}`] })).toEqual([spec, `src/__checks__/${name}`])
      }
      // But not a spec's, which the project's `testMatch` could match.
      expect(own({ tags: ['checkly-import-filename:smoke.spec.ts'] })).toEqual([spec, 'src/__checks__/smoke.spec.check.ts'])
      expect(own({ tags: ['checkly-import-filename:smoke.monitor'] })).toEqual([spec, 'src/__checks__/smoke.monitor.check.ts'])
      // Without a usable name, after the logical ID.
      for (const payload of [{ name: '' }, { name: '決済' }, { tags: ['checkly-import-filename:.check.ts'] }]) {
        expect(own(payload)).toEqual([spec, 'src/__checks__/src-checks-home-spec-ts.check.ts'])
      }
      // Without a usable logical ID either, after the type.
      expect(paths(generate([check('_', { checkType: 'PLAYWRIGHT', name: '決済', testCommand: 'npx playwright test --config playwright.config.ts' }, 'e2e/playwright.config.ts')])))
        .toEqual(['e2e/check.check.ts'])
    })

    it('lists a check with a malformed tag as a failure, and still generates the others', () => {
      const suite = (id: string, tags: unknown[]) =>
        check(id, { checkType: 'PLAYWRIGHT', name: id, tags, testCommand: 'npx playwright test --config playwright.config.ts' }, 'e2e/playwright.config.ts')
      const { files, failures } = generateConstructFiles({ resources: [suite('broken', [null]), suite('smoke', [])] })
      expect(paths(files)).toEqual(['e2e/smoke.check.ts'])
      expect(failures.map(failure => failure.resource.logicalId)).toEqual(['broken'])
    })

    it('never writes the construct beside a check\'s own file over that file, a friend\'s or another resource\'s', () => {
      for (const spec of ['tests/home.check.ts', 'tests/Home.check.ts']) {
        const files = generate([check('home', { checkType: 'BROWSER', name: 'Home', script: 'test()', scriptPath: spec }, spec)])
        expect(paths(files)).toEqual([spec, 'tests/home-2.check.ts'].sort())
        expect(file(files, spec)).toEqual('test()')
        expect(file(files, 'tests/home-2.check.ts')).toContain(`    entrypoint: './${path.basename(spec)}',\n`)
      }
      const files = generate([
        check('smoke', { checkType: 'PLAYWRIGHT', name: 'Smoke', testCommand: 'npx playwright test --config playwright.config.ts' }, 'e2e/playwright.config.ts'),
        { type: 'alert-channel-subscription', logicalId: 'subscription', payload: { alertChannelId: 8, checkId: 'smoke' } },
      ], {
        friends: [{ type: 'alert-channel', logicalId: 'ops', physicalId: 8, variable: { name: 'ops', file: 'e2e/smoke.check.ts', kind: 'named' } }],
      })
      expect(paths(files)).toEqual(['e2e/smoke-2.check.ts'])
      expect(file(files, 'e2e/smoke-2.check.ts')).toContain('import { ops } from \'./smoke.check\'\n')
      // Nor over one a filename tag names outright, the check's scripts included.
      const scripts = { localSetupScript: 'setup()', setupScriptPath: 'tests/setup.ts' }
      for (const [name, numbered] of [['home.spec.ts', 'home.spec.check.ts'], ['setup.ts', 'setup-2.ts']]) {
        const payload = { checkType: 'BROWSER', name: 'Home', script: 'test()', scriptPath: 'tests/home.spec.ts', ...scripts, tags: [`checkly-import-filename:${name}`] }
        const tagged = generate([check('home', payload, 'tests/home.spec.ts')])
        expect(paths(tagged)).toContain(`tests/${numbered}`)
        expect(file(tagged, 'tests/home.spec.ts')).toEqual('test()')
      }
      const several = generate([
        check('suite', { checkType: 'PLAYWRIGHT', name: 'Smoke', testCommand: 'npx playwright test --config playwright.config.ts' }, 'e2e/playwright.config.ts'),
        check('other', { checkType: 'BROWSER', name: 'Other', script: 'other()', scriptPath: 'e2e/smoke.check.ts' }, 'e2e/smoke.check.ts'),
      ])
      expect(paths(several)).toEqual(['e2e/other.check.ts', 'e2e/smoke-2.check.ts', 'e2e/smoke.check.ts'])
      expect(file(several, 'e2e/smoke.check.ts')).toEqual('other()')
      const named = generate([
        check('a', { checkType: 'BROWSER', name: 'A', script: 'a()', scriptPath: 'tests/a.spec.ts', tags: ['checkly-import-filename:login.ts'] }, 'tests/a.spec.ts'),
        check('b', { checkType: 'BROWSER', name: 'B', script: 'b()', scriptPath: 'tests/login.ts' }, 'tests/b.check.ts'),
      ])
      expect(paths(named)).toEqual(['tests/a.spec.ts', 'tests/b.check.ts', 'tests/login-2.ts', 'tests/login.ts'])
      expect(file(named, 'tests/login.ts')).toEqual('b()')
      // A resource that fails still has its file in the project.
      const { files: beside, failures } = generateConstructFiles({
        resources: [
          check('suite', { checkType: 'PLAYWRIGHT', name: 'Smoke', testCommand: 'npx playwright test --config playwright.config.ts' }, 'e2e/playwright.config.ts'),
          check('broken', { checkType: 'UNKNOWN', name: 'Broken' }, 'e2e/smoke.check.ts'),
        ],
      })
      expect(failures.map(failure => failure.resource.logicalId)).toEqual(['broken'])
      expect(paths(beside)).toEqual(['e2e/smoke-2.check.ts'])
    })

    it('imports the friends of a check declared in its own spec relative to the construct beside it', () => {
      const generatedPath = 'tests/home.check.ts'
      const files = generate([
        check('home', { checkType: 'BROWSER', script: 'test()', scriptPath: 'tests/home.spec.ts' }, 'tests/home.spec.ts'),
        { type: 'alert-channel-subscription', logicalId: 'subscription', payload: { alertChannelId: 8, checkId: 'home' } },
      ], {
        friends: [
          { type: 'alert-channel', logicalId: 'ops', physicalId: 8, variable: { name: 'ops', file: 'src/alerts.ts', kind: 'named' } },
        ],
      })
      expect(paths(files)).toEqual([generatedPath, 'tests/home.spec.ts'])
      const source = file(files, generatedPath)
      expect(source).toContain('import { ops } from \'../src/alerts\'\n')
      expect(source).toContain('    ops,\n')
    })

    it('writes the construct of a Playwright check suite declared in its config beside that config, its paths relative to it', () => {
      const suite = (testCommand: string, sourceFile: string) => check('smoke', { checkType: 'PLAYWRIGHT', name: 'Smoke', testCommand }, sourceFile)
      for (const [testCommand, sourceFile, generatedPath, configPath] of [
        ['npx playwright test --config e2e/playwright.config.ts', 'e2e/playwright.config.ts', 'e2e/smoke.check.ts', 'playwright.config.ts'],
        // The config path leaves out the folder the deploying project sits in, which the source file names.
        ['npx playwright test --config playwright.config.ts', 'apps/web/playwright.config.ts', 'apps/web/smoke.check.ts', 'playwright.config.ts'],
        ['npx playwright test', 'e2e/playwright.config.mts', 'e2e/smoke.check.ts', '../playwright.config.ts'],
      ]) {
        const files = generate([suite(testCommand, sourceFile), {
          type: 'alert-channel-subscription',
          logicalId: 'subscription',
          payload: { alertChannelId: 8, checkId: 'smoke' },
        }], {
          friends: [{
            type: 'alert-channel',
            logicalId: 'ops',
            physicalId: 8,
            variable: { name: 'ops', file: path.posix.join(path.posix.dirname(sourceFile), '__checks__/alerts.ts'), kind: 'named' },
          }],
        })
        expect(paths(files)).toEqual([generatedPath])
        expect(file(files, generatedPath)).toContain(`  playwrightConfigPath: '${configPath}',`)
        expect(file(files, generatedPath)).toContain('import { ops } from \'./__checks__/alerts\'\n')
      }
      const declared = generate([suite('npx playwright test --config e2e/playwright.config.ts', 'src/suites.ts')])
      expect(paths(declared)).toEqual(['src/suites.ts'])
      expect(file(declared, 'src/suites.ts')).toContain('  playwrightConfigPath: \'../e2e/playwright.config.ts\',\n')
    })

    it('writes a check\'s scripts below the project\'s base path, relative to the construct in its source file', () => {
      const withBase = (resource: GenerateResource, basePath: string) => ({ ...resource, basePath })
      const api = check('orders', {
        checkType: 'API',
        request: { url: 'https://example.com', method: 'GET' },
        localSetupScript: 'setup()',
        setupScriptPath: 'scripts/setup.ts',
      }, 'packages/web/src/orders.check.ts')
      const browser = check('home', { checkType: 'BROWSER', script: 'test()', scriptPath: 'tests/home.spec.ts' }, 'packages/web/src/home.check.ts')
      const files = generate([withBase(api, 'packages/web/'), withBase(browser, 'packages/web')])
      expect(paths(files)).toEqual([
        'packages/web/scripts/setup.ts',
        'packages/web/src/home.check.ts',
        'packages/web/src/orders.check.ts',
        'packages/web/tests/home.spec.ts',
      ])
      expect(file(files, 'packages/web/src/orders.check.ts')).toContain('    entrypoint: \'../scripts/setup.ts\',\n')
      expect(file(files, 'packages/web/src/home.check.ts')).toContain('    entrypoint: \'../tests/home.spec.ts\',\n')
    })

    it('joins a stored script path that climbs out of the base path with it, and places one leaving the root beside the construct', () => {
      const browser = (scriptPath: string) => ({
        ...check('home', { checkType: 'BROWSER', script: 'test()', scriptPath }, 'packages/app/src/home.check.ts'),
        basePath: 'packages/app',
      })
      const shared = generate([browser('../shared/home.spec.ts')])
      expect(paths(shared)).toEqual(['packages/app/src/home.check.ts', 'packages/shared/home.spec.ts'])
      expect(file(shared, 'packages/app/src/home.check.ts')).toContain('    entrypoint: \'../../shared/home.spec.ts\',\n')
      // Leaving the root, the script gets the fallback name next to the construct.
      const outside = generate([browser('../../../home.spec.ts')])
      expect(paths(outside)).toEqual(['packages/app/src/home.check.ts', 'packages/app/src/home.spec.ts'])
    })

    it('places an absolute stored script path beside the construct whether or not a base path is given', () => {
      const browser = (scriptPath: string, basePath?: string) => ({
        ...check('home', { checkType: 'BROWSER', script: 'test()', scriptPath }, 'packages/app/src/home.check.ts'),
        ...(basePath === undefined ? {} : { basePath }),
      })
      for (const scriptPath of ['D:/tests/home.spec.ts', 'D:\\tests\\home.spec.ts', '/abs/home.spec.ts']) {
        const files = generate([browser(scriptPath, 'packages/app')])
        expect(paths(files), scriptPath).toEqual(['packages/app/src/home.check.ts', 'packages/app/src/home.spec.ts'])
        expect(files, scriptPath).toEqual(generate([browser(scriptPath)]))
      }
    })

    it('tells a check declared in its own spec by the path below the base path, not by inference', () => {
      const generatedPath = 'packages/web/tests/home.check.ts'
      const home = (basePath: string) => ({
        ...check('home', { checkType: 'BROWSER', script: 'test()', scriptPath: 'tests/home.spec.ts' }, 'packages/web/tests/home.spec.ts'),
        basePath,
        variable: { name: 'home', file: 'packages/web/tests/home.spec.ts', kind: 'named' as const },
      })
      const own = generate([home('packages/web')])
      expect(paths(own)).toEqual([generatedPath, 'packages/web/tests/home.spec.ts'])
      expect(file(own, generatedPath)).toContain('    entrypoint: \'./home.spec.ts\',\n')
      expect(file(own, generatedPath)).not.toMatch(/^(export )?const /m)
      // With the root as the base path, the spec is another file: the construct is declared in it.
      const declared = generate([home('')])
      expect(paths(declared)).toEqual(['packages/web/tests/home.spec.ts', 'tests/home.spec.ts'])
      expect(file(declared, 'packages/web/tests/home.spec.ts')).toContain('export const home = new BrowserCheck(\'home\', {')
    })

    it('places a workspace member\'s Playwright check suite config below the base path joined with its working directory', () => {
      const suite = (sourceFile: string, basePath: string, workingDir: string | null) => ({
        ...check('smoke', { checkType: 'PLAYWRIGHT', name: 'Smoke', testCommand: 'npx playwright test --config playwright.config.ts', workingDir }, sourceFile),
        basePath,
      })
      const generatedPath = 'packages/web/smoke.check.ts'
      // Declared in the member's config: the construct is written beside it.
      const own = generate([suite('packages/web/playwright.config.ts', '', 'packages/web')])
      expect(paths(own)).toEqual([generatedPath])
      expect(file(own, generatedPath)).toContain('  playwrightConfigPath: \'playwright.config.ts\',')
      const declared = generate([suite('src/suites.ts', '', 'packages/web')])
      expect(file(declared, 'src/suites.ts')).toContain('  playwrightConfigPath: \'../packages/web/playwright.config.ts\',\n')
      // Without a working directory, with one of '.', or with an absolute one
      // (as on another drive), the config is at the base path.
      for (const workingDir of [null, '.', 'D:/web', 'D:\\web', '/web']) {
        expect(file(generate([suite('src/suites.ts', 'apps', workingDir)]), 'src/suites.ts'))
          .toContain('  playwrightConfigPath: \'../apps/playwright.config.ts\',\n')
      }
    })

    it('ignores a base path that is not a path below the root, as when none is given', () => {
      const browser = check('home', { checkType: 'BROWSER', script: 'test()', scriptPath: 'tests/home.spec.ts' }, 'packages/web/src/home.check.ts')
      const without = generate([browser])
      expect(file(without, 'packages/web/src/home.check.ts')).toContain('    entrypoint: \'../../../tests/home.spec.ts\',\n')
      for (const basePath of ['../web', '/abs', '/', '//', 'C:/web', './web']) {
        expect(generate([{ ...browser, basePath }]), basePath).toEqual(without)
      }
    })

    it('generates the same files as `checkly import` would without the export\'s declarations', () => {
      const changes = fixture()
      for (const resource of changes.resources) {
        resource.sourceFile = `src/${resource.logicalId}.ts`
        resource.variable = { name: 'declared', file: resource.sourceFile, kind: 'default' }
      }
      const program = (): Program => new Program({ rootDirectory: '.', constructFileSuffix: '.check', specFileSuffix: '.spec', language: 'typescript' })
      const render = (changes: ImportChanges) => {
        const target = program()
        const options = { generateImportRefusedCheckTypes: true }
        expect(generateIntoProgram(changes, target, new ConstructCodegen(target), options)).toEqual([])
        return target.render()
      }
      expect(render(changes)).toEqual(render(fixture()))
    })
  })

  describe('auxiliary private locations', () => {
    const OUTSIDE = 'bbbbbbbb-0000-4000-8000-000000000002'
    const auxiliaryLocation = (id: string, payload: Record<string, unknown>) => ({
      type: 'private-location',
      physicalId: id,
      payload: { id, ...payload },
    })
    const withRack = (): GenerateChanges => ({
      ...fixture(),
      auxiliary: [
        ...fixture().auxiliary ?? [],
        auxiliaryLocation(OUTSIDE, { name: 'Rack 2', slugName: 'rack-2' }),
      ],
    })

    it('refers to one outside the changes by slug name alone, though its name is known', () => {
      const { files, failures } = generateConstructFiles(withRack(), {
        referencedNames: { 'private-location': { [OUTSIDE]: 'Rack 2' } },
      })
      expect(failures).toEqual([])
      const source = file(files, URL_MONITOR)
      expect(source).toContain([
        '  privateLocations: [',
        '    officeLocation,',
        '    \'rack-2\',',
        '  ],',
      ].join('\n'))
      expect(source).not.toContain('PrivateLocation')
    })

    it('refers to one assigned to a Playwright check suite by slug name', () => {
      const changes = withRack()
      changes.resources.push({
        type: 'private-location-check-assignment',
        logicalId: 'assignment-suite-outside-plan',
        physicalId: 'assignment-suite-outside-plan',
        payload: { privateLocationId: OUTSIDE, checkId: 'dddddddd-0000-4000-8000-000000000001' },
      })
      const { files, failures } = generateConstructFiles(changes)
      expect(failures).toEqual([])
      expect(file(files, 'resources/playwright-check-suites/e2-e-suite/e2-e-suite.check.ts')).toContain([
        '  privateLocations: [',
        '    \'rack-2\',',
        '  ],',
      ].join('\n'))
    })

    it('takes the physical ID of the resource when the payload has none', () => {
      const changes = fixture()
      changes.auxiliary = [{ type: 'private-location', physicalId: OUTSIDE, payload: { slugName: 'rack-2' } }]
      const { files } = generateConstructFiles(changes)
      expect(file(files, URL_MONITOR)).toContain('    \'rack-2\',\n  ],\n')
    })

    it('still refers to one generated in the same run by its variable', () => {
      const changes = withRack()
      changes.auxiliary!.push(auxiliaryLocation('bbbbbbbb-0000-4000-8000-000000000001', {
        name: 'Office',
        slugName: 'office',
      }))
      const { files } = generateConstructFiles(changes)
      expect(file(files, URL_MONITOR)).toContain('    officeLocation,\n    \'rack-2\',\n')
    })

    it('refers to one whose slug the project declares by ID', () => {
      const { files } = generateConstructFiles(withRack(), {
        referencedNames: { 'private-location': { [OUTSIDE]: 'Rack 2' } },
        declaredPrivateLocationSlugs: new Set(['rack-2']),
      })
      expect(file(files, URL_MONITOR)).toContain(`    PrivateLocation.fromId('${OUTSIDE}'), // Rack 2\n`)
    })

    it('refers to a friend by its export rather than by slug name', () => {
      const changes: ImportChanges = {
        ...without(withRack(), 'playwright-suite'),
        friends: [{ type: 'private-location', logicalId: 'rack', physicalId: OUTSIDE }],
      }
      const program = new Program({
        rootDirectory: '.',
        constructFileSuffix: '.check',
        specFileSuffix: '.spec',
        language: 'typescript',
      })
      const failures = generateIntoProgram(changes, program, new ConstructCodegen(program), {
        friendExport: (type, logicalId) => type === 'private-location' && logicalId === 'rack'
          ? { type, logicalId, filePath: 'shared/locations.check.ts', exportName: 'rackLocation' }
          : undefined,
      })
      expect(failures).toEqual([])
      const source = program.render().find(({ path }) => path.replace(/\\/g, '/') === URL_MONITOR)
      expect(source?.content.toString()).toContain('    officeLocation,\n    rackLocation,\n')
    })

    it('refers to a friend exported by default by its default import', () => {
      const changes: ImportChanges = {
        ...without(withRack(), 'playwright-suite'),
        friends: [{ type: 'private-location', logicalId: 'rack', physicalId: OUTSIDE }],
      }
      const program = new Program({
        rootDirectory: '.',
        constructFileSuffix: '.check',
        specFileSuffix: '.spec',
        language: 'typescript',
      })
      const failures = generateIntoProgram(changes, program, new ConstructCodegen(program), {
        friendExport: (type, logicalId) => type === 'private-location' && logicalId === 'rack'
          ? { type, logicalId, filePath: 'shared/locations.check.ts', exportName: 'default', local: 'rack2Location' }
          : undefined,
      })
      expect(failures).toEqual([])
      const content = program.render().find(({ path }) => path.replace(/\\/g, '/') === URL_MONITOR)?.content.toString()
      expect(content).toContain(`import rack2Location from '../../shared/locations.check'\n`)
      expect(content).toContain('    officeLocation,\n    rack2Location,\n')
    })

    it('refers to one assigned to a group by slug name', () => {
      const { files, failures } = generateConstructFiles({
        resources: [
          { type: 'check-group', logicalId: 'backend', physicalId: 42, payload: { id: 42, name: 'Backend' } },
          {
            type: 'private-location-group-assignment',
            logicalId: 'assignment',
            physicalId: 'assignment',
            payload: { privateLocationId: OUTSIDE, groupId: 42 },
          },
        ],
        auxiliary: [auxiliaryLocation(OUTSIDE, { name: 'Rack 2', slugName: 'rack-2' })],
      })
      expect(failures).toEqual([])
      expect(files.map(({ content }) => content).join('\n')).toContain([
        '  privateLocations: [',
        '    \'rack-2\',',
        '  ],',
      ].join('\n'))
    })

    it.each([
      ['without a slug name', { id: OUTSIDE, name: 'Rack 2' }],
      ['with a slug name that is not a string', { id: OUTSIDE, slugName: 2 }],
      ['without an ID', { slugName: 'rack-2' }],
      ['without a payload', undefined],
    ])('refuses one %s', (_, payload) => {
      const changes = fixture()
      changes.auxiliary = [{ type: 'private-location', payload }]
      expect(() => generateConstructFiles(changes)).toThrow(new RegExp(
        '^Failed to process auxiliary resource \'private-location:[^\']*\': Error: Invalid auxiliary private location$',
      ))
    })
  })

  describe('compared with writing the program to disk', () => {
    let rootDirectory: string

    beforeEach(async () => {
      rootDirectory = await mkdtemp(path.join(tmpdir(), 'generate-construct-files-'))
    })

    afterEach(async () => {
      await rm(rootDirectory, { recursive: true, force: true })
    })

    it('renders what `checkly import` writes for the same changes', async () => {
      const changes = without(fixture(), 'playwright-suite')
      const program = new Program({
        rootDirectory,
        constructFileSuffix: '.check',
        specFileSuffix: '.spec',
        language: 'typescript',
      })
      const failures = generateIntoProgram(changes, program, new ConstructCodegen(program), { projectDefaults: {} })
      expect(failures).toEqual([])
      await program.realize()

      const { files } = generateConstructFiles(changes, { projectDefaults: {} })
      for (const { path: filePath, content } of files) {
        expect(await readFile(path.join(rootDirectory, filePath), 'utf8')).toEqual(content)
      }
      expect(program.paths).toHaveLength(files.length)
    })

    // `import-golden.json` holds what the generation step of `checkly import`
    // wrote for `import-input.json` before it moved into `generateIntoProgram`:
    // friends from the loaded project, and project defaults for checks and
    // browser checks.
    it('writes what `checkly import` wrote for friends and project defaults', async () => {
      const input = structuredClone(require('./fixtures/import-input.json')) as {
        changes: ImportChanges
        projectDefaults: ProjectDefaults
        friendExports: Record<string, Record<string, ConstructExport>>
      }
      const golden: Record<string, string> = require('./fixtures/import-golden.json')

      const program = new Program({
        rootDirectory,
        constructFileSuffix: '.check',
        specFileSuffix: '.spec',
        language: 'typescript',
      })
      // As `checkly import` calls it.
      const failures = generateIntoProgram(input.changes, program, new ConstructCodegen(program), {
        projectDefaults: input.projectDefaults,
        friendExport: (type, logicalId) => input.friendExports[type]?.[logicalId],
      })
      expect(failures).toEqual([])
      await program.realize()

      const written: Record<string, string> = {}
      for (const filePath of program.paths) {
        written[path.relative(rootDirectory, filePath).split(path.sep).join('/')] = await readFile(filePath, 'utf8')
      }
      expect(written).toEqual(golden)
    })

    it('reports a friend it was given no export for', () => {
      const changes: ImportChanges = {
        ...fixture(),
        friends: [{ type: 'check-group', logicalId: 'backend', physicalId: 42 }],
      }
      const program = new Program({
        rootDirectory,
        constructFileSuffix: '.check',
        specFileSuffix: '.spec',
        language: 'typescript',
      })
      expect(() => generateIntoProgram(changes, program, new ConstructCodegen(program)))
        .toThrow('Received friend resource \'backend\' that was not requested for.')
    })

    it('reports a friend of a type it does not support before looking up its export', () => {
      const changes = {
        ...fixture(),
        friends: [{ type: 'dashboard', logicalId: 'board', physicalId: 1 }],
      } as unknown as ImportChanges
      const program = new Program({
        rootDirectory,
        constructFileSuffix: '.check',
        specFileSuffix: '.spec',
        language: 'typescript',
      })
      expect(() => generateIntoProgram(changes, program, new ConstructCodegen(program)))
        .toThrow('Unable to process unsupported friend resource type \'dashboard\'.')
    })
  })
})

// Payloads shaped like rows as the API stores and returns them, which leave
// out or null fields the codegens otherwise always see set.
describe('generateConstructFiles on stored rows', () => {
  const check = (logicalId: string, payload: Record<string, unknown>) => ({
    type: 'check',
    logicalId,
    physicalId: logicalId,
    payload: { id: logicalId, name: logicalId, frequency: 10, ...payload },
  })

  it('writes a spec file saying so for a browser or multi-step check stored without a script', () => {
    const { files, failures } = generateConstructFiles({
      resources: [
        check('browser', { checkType: 'BROWSER', script: null }),
        check('multi-step', { checkType: 'MULTI_STEP', script: null }),
        check('empty', { checkType: 'BROWSER', script: '' }),
      ],
    })
    expect(failures).toEqual([])
    const missing = '// This check had no script stored in Checkly.\n'
    expect(file(files, 'resources/browser-checks/browser/browser.spec.ts')).toEqual(missing)
    expect(file(files, 'resources/multi-step-checks/multi-step/multi-step.spec.ts')).toEqual(missing)
    // A stored empty script is written as it is.
    expect(file(files, 'resources/browser-checks/empty/empty.spec.ts')).toEqual('')
    expect(file(files, 'resources/browser-checks/browser/browser.check.ts'))
      .toContain('    entrypoint: \'./browser.spec.ts\',\n')
  })

  it('reads a locked value the reader may not see from the environment, keeping it locked', () => {
    const request = { url: 'https://api.example.com', method: 'GET' }
    const { files, failures } = generateConstructFiles({
      resources: [
        check('locked', {
          checkType: 'API',
          request,
          environmentVariables: [
            { key: 'API_TOKEN', value: null, locked: true, secret: false },
            { key: 'REGION', value: 'eu', locked: true, secret: false },
          ],
        }),
        check('secret', {
          checkType: 'API',
          request,
          environmentVariables: [{ key: 'API_TOKEN', value: null, locked: false, secret: true }],
        }),
      ],
    })
    expect(failures).toEqual([])

    const locked = file(files, 'resources/api-checks/locked/locked.check.ts')
    expect(locked).toContain('import { API_TOKEN } from \'../../../secrets\'\n')
    expect(locked).toContain([
      '    {',
      '      key: \'API_TOKEN\',',
      '      value: API_TOKEN,',
      '      locked: true,',
      '    },',
      '    {',
      '      key: \'REGION\',',
      '      value: \'eu\',',
      '      locked: true,',
      '    },',
    ].join('\n'))
    expect(locked).not.toContain('secret: true')

    expect(file(files, 'resources/api-checks/secret/secret.check.ts')).toContain([
      '      value: API_TOKEN,',
      '      secret: true,',
    ].join('\n'))

    // One declaration for both.
    const secrets = file(files, 'secrets.ts')
    expect(secrets.match(/export const API_TOKEN = secret\('API_TOKEN'\)/g)).toHaveLength(1)
    expect(secrets).toContain('import { secret } from \'checkly/util\'\n')
  })

  it('reads an assertion stored without a regex or property as having none', () => {
    const { files, failures } = generateConstructFiles({
      resources: [check('api', {
        checkType: 'API',
        request: {
          url: 'https://api.example.com',
          method: 'GET',
          assertions: [
            { source: 'STATUS_CODE', comparison: 'EQUALS', target: '200' },
            { source: 'JSON_BODY', comparison: 'EQUALS', property: '$.ok', target: 'true' },
            { source: 'TEXT_BODY', comparison: 'CONTAINS', target: 'ok' },
          ],
        },
      })],
    })
    expect(failures).toEqual([])
    const source = file(files, 'resources/api-checks/api/api.check.ts')
    expect(source).toContain('AssertionBuilder.statusCode().equals(200),\n')
    expect(source).toContain('AssertionBuilder.jsonBody(\'$.ok\').equals(\'true\'),\n')
    expect(source).toContain('AssertionBuilder.textBody().contains(\'ok\'),\n')
  })

  it('reads a gRPC health status assertion stored without a regex or property as having none', () => {
    const { files, failures } = generateConstructFiles({
      resources: [check('grpc', {
        checkType: 'GRPC',
        request: {
          url: 'grpc.example.com',
          port: 50051,
          grpcConfig: { mode: 'HEALTH', tls: true },
          // 9 is no health status, so the assertion is written as a plain object.
          assertions: [{ source: 'GRPC_HEALTHCHECK_STATUS', comparison: 'EQUALS', target: '9' }],
        },
      })],
    })
    expect(failures).toEqual([])
    expect(file(files, 'resources/grpc-monitors/grpc.check.ts')).toContain([
      '      {',
      '        source: \'GRPC_HEALTHCHECK_STATUS\',',
      '        comparison: \'EQUALS\',',
      '        target: \'9\',',
      '        property: \'\',',
      '        regex: null,',
      '      },',
    ].join('\n'))
  })

  it('reads an SSL certificate assertion stored without a property as having none', () => {
    const { files, failures } = generateConstructFiles({
      resources: [check('ssl', {
        checkType: 'SSL',
        request: {
          sslConfig: { hostname: 'example.com', port: 443 },
          assertions: [{ source: 'CERTIFICATE', comparison: 'EQUALS', target: 'x' }],
        },
      })],
    })
    expect(failures).toEqual([])
    expect(file(files, 'resources/ssl-monitors/ssl.check.ts'))
      .toContain('SslAssertionBuilder.certificate().equals(\'x\'),\n')
  })

  it('returns only the snippets the generated code reaches', () => {
    const snippet = (id: number, name: string, script: string) => ({
      type: 'snippet',
      physicalId: id,
      payload: { id, name, script },
    })
    const request = { url: 'https://api.example.com', method: 'GET' }
    const { files, failures } = generateConstructFiles({
      resources: [check('exported', { checkType: 'API', request, setupSnippetId: 1 })],
      auxiliary: [
        // The exported check's setup, which requires two more snippets.
        snippet(1, 'login', 'require(\'./snippets/token\')\nrequire(\'./headers\')\n'),
        snippet(2, 'token', 'module.exports = {}\n'),
        snippet(3, 'headers', 'module.exports = {}\n'),
        // Another check's setup and what it requires.
        snippet(4, 'cleanup', 'require(\'./snippets/teardown-helper\')\n'),
        snippet(5, 'teardown-helper', 'module.exports = {}\n'),
      ],
    })
    expect(failures).toEqual([])
    expect(files.map(file => file.path).filter(filePath => filePath.startsWith('snippets/')).sort()).toEqual([
      'snippets/headers.ts',
      'snippets/login.ts',
      'snippets/snippets/token.ts',
      'snippets/token.ts',
    ])
  })
})

// Callers pass every snippet of the account, including ones the codegen
// cannot convert; only a resource that uses one fails for it.
describe('generateConstructFiles with snippets it cannot convert', () => {
  const snippet = (id: number, name: string, script: string | null) => ({
    type: 'snippet',
    physicalId: id,
    payload: { id, name, script },
  })
  const auxiliary = [
    snippet(1, 'login', 'module.exports = {}\n'),
    snippet(2, 'legacy', '{{> partial }}\n'),
    snippet(3, 'blank', null),
  ]
  const apiCheck = (logicalId: string, payload: Record<string, unknown>) => ({
    type: 'check',
    logicalId,
    physicalId: logicalId,
    payload: {
      id: logicalId,
      checkType: 'API',
      name: logicalId,
      request: { url: 'https://api.example.com', method: 'GET' },
      ...payload,
    },
  })

  it('generates a check that uses none of them, with only the snippet it uses', () => {
    const { files, failures } = generateConstructFiles({
      resources: [apiCheck('uses-login', { setupSnippetId: 1 })],
      auxiliary,
    })
    expect(failures).toEqual([])
    expect(files.map(file => file.path).filter(filePath => filePath.startsWith('snippets/'))).toEqual([
      'snippets/login.ts',
    ])
  })

  it('fails a check whose setup snippet is one, with the reason on the cause chain', () => {
    const { files, failures } = generateConstructFiles({
      resources: [apiCheck('uses-legacy', { setupSnippetId: 2 }), apiCheck('uses-login', { setupSnippetId: 1 })],
      auxiliary,
    })
    expect(failures.map(failure => failure.resource.logicalId)).toEqual(['uses-legacy'])
    expect(causeOfType(failures[0].cause, UnsupportedScriptError)?.message)
      .toEqual('Conversion from legacy handlebars syntax is not supported.')
    expect(files.some(file => file.path.includes('uses-legacy'))).toBe(false)
  })

  it('fails only a check that uses a snippet whose script does not parse', () => {
    const broken = snippet(5, 'broken', 'module.exports = {\n')
    const unused = generateConstructFiles({
      resources: [apiCheck('a', {})],
      auxiliary: [broken],
    })
    expect(unused.failures).toEqual([])
    expect(unused.files.map(file => file.path)).toEqual(['resources/api-checks/a/a.check.ts'])

    const { files, failures } = generateConstructFiles({
      resources: [apiCheck('uses-broken', { setupSnippetId: 5 }), apiCheck('a', {})],
      auxiliary: [broken],
    })
    expect(failures.map(failure => failure.resource.logicalId)).toEqual(['uses-broken'])
    expect(failures[0].cause.message).toContain('Snippet #5 cannot be converted: Failed to parse')
    expect(files.map(file => file.path)).toEqual(['resources/api-checks/a/a.check.ts'])
  })

  it('fails a check whose script requires one, directly or through another snippet', () => {
    const { failures } = generateConstructFiles({
      resources: [
        apiCheck('requires-legacy', { localSetupScript: 'require(\'./snippets/legacy\')\n' }),
        apiCheck('reaches-blank', { setupSnippetId: 4 }),
      ],
      auxiliary: [...auxiliary, snippet(4, 'wrapper', 'require(\'./blank\')\n')],
    })
    const causes = Object.fromEntries(failures.map(({ resource, cause }) => [resource.logicalId, cause]))
    expect(causeOfType(causes['requires-legacy'], UnsupportedScriptError)).toBeDefined()
    expect(causes['reaches-blank']?.message).toContain('Snippet #3 cannot be converted')
  })
})
