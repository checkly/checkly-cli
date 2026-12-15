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
} from '../index.js'
import { generateIntoProgram, type ImportChanges } from '../generate.js'
import type { ProjectDefaults } from '../../constructs/internal/codegen/index.js'
import type { ConstructExport } from '../../constructs/session.js'
import { ConstructCodegen, sortResources } from '../../constructs/construct-codegen.js'
import { Program } from '../../sourcegen/index.js'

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

    it('imports a named friend relative to the source file, without moving the generated file', () => {
      const { files, failures } = generateConstructFiles(withFriends(
        [{ type: 'check-group', logicalId: 'backend', physicalId: 42, variable: { name: 'backend', file: 'src/groups/index.ts', kind: 'named' } }],
        { 'api-check': 'src/checks/orders.check.ts' },
      ))
      expect(failures).toEqual([])
      const source = file(files, API_CHECK)
      expect(source).toContain('import { backend } from \'../groups/index\'\n')
      expect(source).toContain('  group: backend,\n')
      // Its own scripts are still imported relative to where they are written.
      expect(source).toContain('./setup-script')
      const paths = (generated: GeneratedConstructFile[]) => generated.map(({ path }) => path).sort()
      expect(paths(files)).toEqual(paths(generateConstructFiles(fixture()).files))
    })

    it('imports a friend exported by default under its variable', () => {
      const { files } = generateConstructFiles(withFriends(
        [{ type: 'alert-channel', logicalId: 'pager', physicalId: 8, variable: { name: 'pager', file: 'src/alerts.ts', kind: 'default' } }],
        { 'url-monitor': MONITOR_SOURCE },
      ))
      const source = file(files, URL_MONITOR)
      expect(source).toContain('import pager from \'../alerts\'\n')
      expect(source).toContain('    opsEmailAlert,\n    pager,\n')
    })

    it('refers to a friend declared in the source file itself by its variable, with no import', () => {
      for (const kind of ['local', 'named'] as const) {
        const { files } = generateConstructFiles(withFriends(
          [location('rack', MONITOR_SOURCE, kind)],
          { 'url-monitor': MONITOR_SOURCE },
        ))
        const source = file(files, URL_MONITOR)
        expect(source).toContain('    officeLocation,\n    rack,\n')
        expect(source).not.toMatch(/import .*rack/)
      }
    })

    it('aliases a generated construct\'s import that would take the name of a variable of the source file', () => {
      const { files } = generateConstructFiles(withFriends(
        [location('officeLocation', MONITOR_SOURCE, 'local')],
        { 'url-monitor': MONITOR_SOURCE },
      ))
      const source = file(files, URL_MONITOR)
      expect(source).toContain('  officeLocation as officeLocation2,\n')
      expect(source).toContain('    officeLocation2,\n    officeLocation,\n')
    })

    it('refers to a friend only another file can use by fromId(), named in a comment', () => {
      const { files } = generateConstructFiles(
        withFriends([location('rack', 'src/locations.ts', 'local')], { 'url-monitor': MONITOR_SOURCE }),
        { referencedNames: { 'private-location': { [OUTSIDE_LOCATION]: 'Rack 2' } } },
      )
      const source = file(files, URL_MONITOR)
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
      const withSource = file(generateConstructFiles(withFriends(friends, { 'outage-rule': 'src/rules/api.ts' })).files, RULE)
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
      expect(file(files, API_CHECK)).toContain('  group: backend,\n')
      expect(file(files, URL_MONITOR)).toContain('    pager,\n')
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
      const source = file(files, URL_MONITOR)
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
      const sameFile = file(generateConstructFiles(withFriends([backend('src/a.check.ts')], { 'api-check': 'src/a.check.ts' })).files, API_CHECK)
      expect(sameFile).toContain('  group: backendGroup,\n')
      expect(sameFile).not.toMatch(/import .*backend/)
      const otherFile = file(generateConstructFiles(withFriends([backend('src/groups.ts')], { 'api-check': 'src/a.check.ts' })).files, API_CHECK)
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
      const source = file(files, URL_MONITOR)
      expect(source).toContain('import { rack as rack2 } from \'../alerts\'\n')
      expect(source).toContain('    rack2,\n')
      expect(source).toContain('    officeLocation,\n    rack,\n')
    })

    it('generates the same files with source files but no friends', () => {
      const changes = withFriends([], { 'api-check': 'src/a.check.ts', 'url-monitor': MONITOR_SOURCE })
      expect(generateConstructFiles(changes)).toEqual(generateConstructFiles(fixture()))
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
