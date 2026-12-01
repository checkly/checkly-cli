import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'

import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import * as constructs from '../index.js'
import { McpAssertionBuilder, McpCheck, McpCheckProps, McpRequest, Diagnostics } from '../index.js'
import { Project } from '../project.js'
import { Session } from '../session.js'
import { ConstructCodegen } from '../construct-codegen.js'
import { Context } from '../internal/codegen/index.js'
import { Program } from '../../sourcegen/index.js'
import { Bundler } from '../../services/check-parser/bundler.js'
import { loadSnapshot } from '../../runtimes/index.js'
import type { McpCheckResource } from '../mcp-check-codegen.js'

const omit = (value: Record<string, unknown>, key: string) =>
  Object.fromEntries(Object.entries(value).filter(([name]) => name !== key))

const fixtureDir = path.join(__dirname, 'fixtures', 'mcp-check-export')

async function newProject () {
  Session.project = new Project('project-id', {
    name: 'Test Project',
    repoUrl: 'https://github.com/checkly/checkly-cli',
  })
  Session.availableRuntimes = Object.fromEntries((await loadSnapshot()).map(runtime => [runtime.name, runtime]))
  Session.defaultRuntimeId = '2025.04'
}

// TECH_DESIGN §3.1, written with the assertion builders.
const designRequest: McpRequest = {
  url: 'https://mcp.example.com/mcp',
  headers: [{ key: 'Authorization', value: 'Bearer {{MCP_TOKEN}}', locked: false }],
  queryParameters: [],
  assertions: [
    McpAssertionBuilder.protocolVersion().equals('2025-11-25'),
    McpAssertionBuilder.responseTime().lessThan(3000),
    McpAssertionBuilder.conformance().equals('PASS'),
  ],
  mcpConfig: {
    protocolVersion: 'LATEST',
    downgradePolicy: 'FAIL',
    oauth: null,
    authEnforcement: false,
    drift: { mode: 'WARN' },
    stepTimeoutSeconds: 15,
    steps: [
      {
        key: 'catalogue',
        operation: 'LIST_TOOLS',
        assertions: [McpAssertionBuilder.toolList('$.names').contains('search')],
      },
      {
        key: 'search',
        operation: 'CALL_TOOL',
        toolName: 'search',
        arguments: { query: 'checkly' },
        assertions: [McpAssertionBuilder.resultText().contains('results')],
        extract: [{ variable: 'FIRST_ID', source: 'MCP_STRUCTURED_CONTENT', property: '$.items[0].id' }],
        allowSideEffects: false,
      },
      {
        key: 'fetch',
        operation: 'CALL_TOOL',
        toolName: 'fetch',
        arguments: { id: '{{FIRST_ID}}' },
        assertions: [McpAssertionBuilder.structuredContent('$.id').notEmpty()],
      },
    ],
  },
}

// §3.1 as the API takes it: every default written out, in the order of the public contract
// (ChecksV1McpRequest). A step without a tool sends `toolName: null` and an extraction without a
// regex `regex: null`, as the export to code writes them.
const designRequestJson = JSON.stringify({
  url: 'https://mcp.example.com/mcp',
  headers: [{ key: 'Authorization', value: 'Bearer {{MCP_TOKEN}}', locked: false }],
  queryParameters: [],
  assertions: [
    { source: 'MCP_PROTOCOL_VERSION', comparison: 'EQUALS', property: '', target: '2025-11-25', regex: null },
    { source: 'RESPONSE_TIME', comparison: 'LESS_THAN', property: '', target: '3000', regex: null },
    { source: 'MCP_CONFORMANCE', comparison: 'EQUALS', property: '', target: 'PASS', regex: null },
  ],
  mcpConfig: {
    protocolVersion: 'LATEST',
    downgradePolicy: 'FAIL',
    oauth: null,
    authEnforcement: false,
    drift: { mode: 'WARN' },
    stepTimeoutSeconds: 15,
    steps: [
      {
        key: 'catalogue',
        name: '',
        operation: 'LIST_TOOLS',
        toolName: null,
        arguments: {},
        assertions: [
          { source: 'MCP_TOOL_LIST', comparison: 'CONTAINS', property: '$.names', target: 'search', regex: null },
        ],
        extract: [],
        allowSideEffects: false,
      },
      {
        key: 'search',
        name: '',
        operation: 'CALL_TOOL',
        toolName: 'search',
        arguments: { query: 'checkly' },
        assertions: [
          { source: 'MCP_RESULT_TEXT', comparison: 'CONTAINS', property: '', target: 'results', regex: null },
        ],
        extract: [{ variable: 'FIRST_ID', source: 'MCP_STRUCTURED_CONTENT', property: '$.items[0].id', regex: null }],
        allowSideEffects: false,
      },
      {
        key: 'fetch',
        name: '',
        operation: 'CALL_TOOL',
        toolName: 'fetch',
        arguments: { id: '{{FIRST_ID}}' },
        assertions: [
          { source: 'MCP_STRUCTURED_CONTENT', comparison: 'NOT_EMPTY', property: '$.id', target: '', regex: null },
        ],
        extract: [],
        allowSideEffects: false,
      },
    ],
  },
})

function minimalProps (request: Partial<McpRequest> = {}, config: Partial<McpRequest['mcpConfig']> = {}): McpCheckProps {
  return {
    name: 'MCP check',
    locations: ['eu-central-1'],
    request: {
      url: 'https://mcp.example.com/mcp',
      ...request,
      mcpConfig: {
        steps: [{ key: 'catalogue', operation: 'LIST_TOOLS' }],
        ...config,
      },
    },
  }
}

async function diagnosticsOf (check: McpCheck) {
  const diagnostics = new Diagnostics()
  await check.validate(diagnostics)
  return diagnostics
}

const messages = (diagnostics: Diagnostics) => diagnostics.observations.map(observation => observation.message)

/** Runs construct source with `checkly/constructs` bound to this package's constructs; returns the checks it made. */
function runConstructSource (source: string): McpCheck[] {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const created: McpCheck[] = []
  const exports = { ...constructs }
  // Capture what the source constructs without changing the construct.
  exports.McpCheck = class extends McpCheck {
    constructor (logicalId: string, props: McpCheckProps) {
      super(logicalId, props)
      created.push(this)
    }
  }
  const require = (name: string) => {
    if (name !== 'checkly/constructs') {
      throw new Error(`unexpected import ${name}`)
    }
    return exports
  }
  vm.runInNewContext(outputText, { require, exports: {}, module: { exports: {} } })
  return created
}

describe('McpCheck', () => {
  beforeEach(newProject)
  afterEach(() => {
    Session.reset()
  })

  describe('synthesize', () => {
    it('sends the request of TECH_DESIGN §3.1 byte for byte', () => {
      const check = new McpCheck('docs-mcp-search', {
        name: 'Docs MCP: search',
        frequency: 5,
        locations: ['eu-central-1', 'us-east-1'],
        degradedResponseTime: 5000,
        maxResponseTime: 20000,
        request: designRequest,
      })
      const payload = check.synthesize()
      expect(JSON.stringify(payload.request)).toBe(designRequestJson)
      expect(payload).toMatchObject({
        checkType: 'MCP',
        name: 'Docs MCP: search',
        frequency: 5,
        locations: ['eu-central-1', 'us-east-1'],
        degradedResponseTime: 5000,
        maxResponseTime: 20000,
      })
    })

    it('writes out every default for a minimal check', async () => {
      const check = new McpCheck('minimal', minimalProps())
      const bundle = await check.bundle(await Bundler.create({ cacheHash: 'foo' }))
      const payload = bundle.synthesize()
      expect(payload).toMatchObject({
        checkType: 'MCP',
        degradedResponseTime: 5000,
        maxResponseTime: 20000,
        localSetupScript: null,
        localTearDownScript: null,
      })
      expect(payload.request).toEqual({
        url: 'https://mcp.example.com/mcp',
        headers: [],
        queryParameters: [],
        assertions: [],
        mcpConfig: {
          protocolVersion: 'LATEST',
          downgradePolicy: 'FAIL',
          oauth: null,
          authEnforcement: false,
          drift: { mode: 'WARN' },
          stepTimeoutSeconds: 15,
          steps: [{
            key: 'catalogue',
            name: '',
            operation: 'LIST_TOOLS',
            toolName: null,
            arguments: {},
            assertions: [],
            extract: [],
            allowSideEffects: false,
          }],
        },
      })
      expect(JSON.parse(JSON.stringify(payload))).not.toHaveProperty('shouldFail')
    })

    it('sends a redacted locked value as "keep the stored value", and an OAuth connection by name', () => {
      const check = new McpCheck('redacted', minimalProps({
        headers: [{ key: 'X-Api-Key', value: null, locked: true, redacted: true }],
      }, {
        oauth: { connection: 'linear-prod' },
        steps: [{
          key: 'whoami',
          operation: 'CALL_TOOL',
          toolName: 'whoami',
          assertions: [McpAssertionBuilder.resultText().contains('@')],
        }],
      }))
      const { request } = check.synthesize()
      expect(request.headers).toEqual([{ key: 'X-Api-Key', value: null, locked: true, redacted: true }])
      expect(request.mcpConfig.oauth).toEqual({ connection: 'linear-prod' })
    })

    it('synthesizes the group reference', async () => {
      const group = new constructs.CheckGroupV2('main-group', { name: 'Main Group' })
      const check = new McpCheck('grouped', { ...minimalProps(), group })
      const bundle = await check.bundle(await Bundler.create({ cacheHash: 'foo' }))
      expect(bundle.synthesize()).toMatchObject({ groupId: { ref: 'main-group' } })
    })
  })

  describe('validate', () => {
    it('accepts the design example without diagnostics', async () => {
      const check = new McpCheck('docs-mcp-search', {
        name: 'Docs MCP: search',
        locations: ['eu-central-1'],
        request: designRequest,
      })
      const diagnostics = await diagnosticsOf(check)
      expect(messages(diagnostics)).toEqual([])
    })

    it('requires a tool call when the check has credentials', async () => {
      for (const props of [
        minimalProps({ headers: [{ key: 'X-Api-Key', value: '{{KEY}}' }] }),
        minimalProps({ queryParameters: [{ key: 'token', value: '{{KEY}}' }] }),
        minimalProps({}, { oauth: { connection: 'linear-prod' } }),
        { ...minimalProps(), setupScript: { content: 'request.headers.Authorization = "x"' } },
      ]) {
        const diagnostics = await diagnosticsOf(new McpCheck('credentialed', props))
        expect(diagnostics.isFatal()).toBe(true)
        expect(messages(diagnostics).join('\n')).toContain('A check with credentials must call at least one tool')
      }
    })

    it('does not count the allowlisted headers as credentials', async () => {
      const check = new McpCheck('plain', minimalProps({
        headers: [
          { key: 'Accept', value: 'application/json' },
          { key: 'user-agent', value: 'checkly' },
          { key: 'Accept-Language', value: 'en' },
          { key: 'Cache-Control', value: 'no-cache' },
        ],
      }))
      const diagnostics = await diagnosticsOf(check)
      expect(diagnostics.isFatal()).toBe(false)
    })

    it('rejects an Authorization header beside an OAuth connection', async () => {
      const check = new McpCheck('oauth', minimalProps({
        headers: [{ key: 'authorization', value: 'Bearer x' }],
      }, {
        oauth: { connection: 'linear-prod' },
        steps: [{ key: 'call', operation: 'CALL_TOOL', toolName: 'whoami' }],
      }))
      expect(messages(await diagnosticsOf(check)).join('\n'))
        .toContain('cannot also set an Authorization header')
    })

    it('requires a credential and a tool call for auth enforcement', async () => {
      const check = new McpCheck('enforce', minimalProps({}, { authEnforcement: true }))
      expect(messages(await diagnosticsOf(check)).join('\n'))
        .toContain('An auth enforcement check needs a credential and at least one tool call.')
    })

    it('checks the steps: count, keys, tool names, assertion sources and extracted variables', async () => {
      const empty = new McpCheck('empty', minimalProps({}, { steps: [] }))
      expect(messages(await diagnosticsOf(empty)).join('\n')).toContain('A check has 1 to 20 steps')

      const tooMany = new McpCheck('many', minimalProps({}, {
        steps: Array.from({ length: 21 }, (_, index) => ({ key: `s${index}`, operation: 'LIST_TOOLS' as const })),
      }))
      expect(messages(await diagnosticsOf(tooMany)).join('\n')).toContain('this one has 21')

      const check = new McpCheck('steps', minimalProps({}, {
        steps: [
          { key: 'Bad Key', operation: 'LIST_TOOLS' },
          {
            key: 'dup',
            operation: 'CALL_TOOL',
            arguments: { id: '{{LATER}}' },
            assertions: [McpAssertionBuilder.toolList('$.names').contains('x')],
          },
          {
            key: 'dup',
            operation: 'LIST_TOOLS',
            extract: [{ variable: 'LATER', source: 'MCP_TOOL_LIST', property: '$.names[0]' },
              { variable: 'lower', source: 'MCP_TOOL_LIST' }],
          },
        ],
      }))
      const text = messages(await diagnosticsOf(check)).join('\n')
      expect(text).toContain('The step key "Bad Key" must match')
      expect(text).toContain('The step key "dup" is used twice')
      expect(text).toContain('The step "dup" calls a tool but names none.')
      expect(text).toContain('A CALL_TOOL step cannot assert on MCP_TOOL_LIST')
      expect(text).toContain('The step "dup" uses {{LATER}} before the step that extracts it.')
      expect(text).toContain('The variable "lower" must match')
    })

    it('leaves a {{VARIABLE}} no step extracts to the environment', async () => {
      const check = new McpCheck('env', minimalProps({}, {
        steps: [{
          key: 'call',
          operation: 'CALL_TOOL',
          toolName: 'search',
          arguments: { query: '{{SEARCH_TERM}}' },
          assertions: [McpAssertionBuilder.resultText().contains('results')],
        }],
      }))
      expect(messages(await diagnosticsOf(check))).toEqual([])
    })

    it('warns about a tool call without a content assertion', async () => {
      const check = new McpCheck('no-content', minimalProps({}, {
        steps: [{
          key: 'call',
          operation: 'CALL_TOOL',
          toolName: 'search',
          assertions: [McpAssertionBuilder.responseTime().lessThan(800)],
        }],
      }))
      const diagnostics = await diagnosticsOf(check)
      expect(diagnostics.isFatal()).toBe(false)
      expect(diagnostics.observations).toEqual([
        expect.objectContaining({ title: 'Tool call without a content assertion' }),
      ])
    })

    it('checks redacted values, the step timeout, response times and private locations', async () => {
      const check = new McpCheck('limits', {
        ...minimalProps({
          headers: [
            { key: 'A', value: null },
            { key: 'B', value: null, redacted: true },
            { key: 'C', value: 'x', locked: true, redacted: true },
          ],
        }, {
          stepTimeoutSeconds: 31,
          steps: [{
            key: 'call',
            operation: 'CALL_TOOL',
            toolName: 'whoami',
            assertions: [McpAssertionBuilder.resultText().contains('@')],
          }],
        }),
        maxResponseTime: 60_001,
        privateLocations: ['my-location'],
      })
      const text = messages(await diagnosticsOf(check)).join('\n')
      expect(text).toContain('"request.headers[0].value"')
      expect(text).toContain('Only a locked value can be redacted')
      expect(text).toContain('"request.headers[2].value"')
      expect(text).toContain('from 1 to 30')
      expect(text).toContain('"maxResponseTime" must be 60000 or lower')
      expect(text).toContain('MCP checks cannot run on private locations yet.')
    })

    it('does not take shouldFail', async () => {
      const check = new McpCheck('should-fail', {
        ...minimalProps(),
        // @ts-expect-error Not available in the type.
        shouldFail: true,
      })
      expect(messages(await diagnosticsOf(check)).join('\n')).toContain('Property "shouldFail" is not supported.')
    })
  })

  describe('export to code (backend mcp-check.ejs output)', () => {
    // The file is the backend's export snapshot verbatim (apps/backend/api/src/modules/exports/__tests__/
    // __snapshots__/exports-mcp.spec.ts.snap): a redacted locked header, an OAuth connection by name, a hostile tool
    // name and a `__proto__` argument key.
    async function exported (options: { withoutShouldFail?: boolean } = {}) {
      let source = await readFile(path.join(fixtureDir, 'backend-export.check.ts'), 'utf8')
      if (options.withoutShouldFail) {
        source = source.replace(/^ {2}shouldFail: false,\n/m, '')
      }
      Session.basePath = fixtureDir
      Session.checkFileAbsolutePath = path.join(fixtureDir, 'backend-export.check.ts')
      try {
        const [check, ...rest] = runConstructSource(source)
        expect(rest).toEqual([])
        return check
      } finally {
        Session.checkFileAbsolutePath = undefined
      }
    }

    it('is accepted once the template stops writing shouldFail', async () => {
      const check = await exported({ withoutShouldFail: true })
      expect(messages(await diagnosticsOf(check))).toEqual([])

      const bundle = await check.bundle(await Bundler.create({ cacheHash: 'foo' }))
      const payload = bundle.synthesize()
      expect(payload.localSetupScript).toBe('request.headers["X-Trace"] = "1"\n')
      expect(payload.request.headers).toEqual([
        { key: 'X-Api-Key', value: null, locked: true, redacted: true },
        { key: 'Accept', value: 'application/json', locked: false },
      ])
      expect(payload.request.mcpConfig.oauth).toEqual({ connection: 'docs-prod' })
      const [, search] = payload.request.mcpConfig.steps
      expect(search.toolName).toBe('it\'s `a` \\ tool\n\'); process.exit(1); (\'')
      expect(Object.hasOwn(search.arguments, '__proto__')).toBe(true)
      expect(search.arguments).toMatchObject({ query: 'checkly', limit: 3, nested: { 'odd key': [true, null] } })
    })

    it('reports the shouldFail the template writes today', async () => {
      const check = await exported()
      expect(messages(await diagnosticsOf(check))).toEqual([
        expect.stringContaining('Property "shouldFail" is not supported.'),
      ])
    })
  })

  describe('codegen', () => {
    let rootDirectory: string

    beforeEach(async () => {
      rootDirectory = await mkdtemp(path.join(tmpdir(), 'mcp-check-codegen-'))
    })

    afterEach(async () => {
      await rm(rootDirectory, { recursive: true, force: true })
    })

    async function generate (resource: McpCheckResource) {
      const program = new Program({
        rootDirectory,
        constructFileSuffix: '.check',
        specFileSuffix: '.spec',
        language: 'typescript',
      })
      const codegen = new ConstructCodegen(program)
      const context = new Context()
      const imported = { type: 'check', logicalId: 'docs-mcp', payload: resource }
      codegen.prepare(imported.logicalId, imported as any, context)
      codegen.gencode(imported.logicalId, imported as any, context)
      await program.realize()
      const [filePath] = program.paths.filter(p => p.endsWith('.check.ts'))
      return readFile(filePath, 'utf8')
    }

    // The import shape of an MCP check: server-assigned step ids, the connection id beside its name, a locked
    // header redacted, and text from the MCP server that must stay a literal.
    const hostileToolName = 'it\'s `a` \\ tool\n\'); process.exit(1); (\''
    const resource: McpCheckResource = {
      id: '0f1c4c1e-1b8f-4f4e-9c3a-000000000001',
      checkType: 'MCP',
      name: 'Docs MCP',
      activated: true,
      muted: false,
      locations: ['eu-central-1'],
      frequency: 10,
      degradedResponseTime: 4000,
      maxResponseTime: 30000,
      request: {
        url: 'https://mcp.example.com/mcp',
        headers: [
          { key: 'X-Api-Key', value: null, locked: true, redacted: true },
          { key: 'Accept', value: 'application/json', locked: false },
        ],
        queryParameters: [],
        assertions: [
          { source: 'MCP_PROTOCOL_VERSION', comparison: 'EQUALS', property: '', target: '2025-11-25', regex: null },
          { source: 'RESPONSE_TIME', comparison: 'LESS_THAN', property: '', target: '3000', regex: null },
        ],
        mcpConfig: {
          protocolVersion: '2025-11-25',
          downgradePolicy: 'WARN',
          oauth: { connection: 'docs-prod', connectionId: '7f9c1a52-55d4-4c5e-9a43-1f1c3c2b9d10' } as any,
          authEnforcement: false,
          drift: { mode: 'FAIL_BREAKING' },
          stepTimeoutSeconds: 20,
          steps: [
            {
              id: 'a1d4b3e0-0000-4000-8000-000000000001',
              key: 'catalogue',
              name: '',
              operation: 'LIST_TOOLS',
              toolName: null,
              arguments: {},
              assertions: [
                { source: 'MCP_TOOL_LIST', property: '$.names', comparison: 'CONTAINS', target: 'search', regex: null },
              ],
              extract: [],
              allowSideEffects: false,
            } as any,
            {
              id: 'a1d4b3e0-0000-4000-8000-000000000002',
              key: 'search',
              name: 'Search',
              operation: 'CALL_TOOL',
              toolName: hostileToolName,
              arguments: JSON.parse('{"query":"checkly","limit":3,"nested":{"odd key":[true,null]},"__proto__":"kept"}'),
              assertions: [
                { source: 'MCP_RESULT_TEXT', property: '', comparison: 'CONTAINS', target: 'results', regex: null },
                { source: 'MCP_RESULT_TEXT', property: '', comparison: 'CONTAINS', target: 'x', regex: '(\\d+)' },
              ],
              extract: [{ variable: 'FIRST_ID', source: 'MCP_STRUCTURED_CONTENT', property: '$.items[0].id' }],
              allowSideEffects: true,
            } as any,
          ],
        },
      },
    }

    it('generates an McpCheck that synthesizes back to the stored check', async () => {
      const source = await generate(resource)
      expect(source).toMatch(
        /^import \{ Frequency, McpAssertionBuilder, McpCheck, RetryStrategyBuilder \} from 'checkly\/constructs'$/m,
      )
      expect(source).toContain('McpAssertionBuilder.toolList(\'$.names\').contains(\'search\')')
      expect(source).not.toContain('connectionId')
      expect(source).not.toContain('a1d4b3e0')

      const [check] = runConstructSource(source)
      expect(messages(await diagnosticsOf(check))).toEqual([])
      const { request, degradedResponseTime, maxResponseTime } = check.synthesize()
      expect({ degradedResponseTime, maxResponseTime }).toEqual({ degradedResponseTime: 4000, maxResponseTime: 30000 })

      const stored = resource.request
      expect(request).toEqual({
        ...stored,
        mcpConfig: {
          ...stored.mcpConfig,
          oauth: { connection: 'docs-prod' },
          // Steps lose their server ids; an extraction gains its explicit `regex: null`.
          steps: stored.mcpConfig.steps.map(step => ({
            ...omit(step as any, 'id'),
            extract: (step.extract ?? []).map(item => ({ ...item, regex: item.regex ?? null })),
          })),
        },
      })
      const search = request.mcpConfig.steps[1]
      expect(search.toolName).toBe(hostileToolName)
      expect(Object.hasOwn(search.arguments, '__proto__')).toBe(true)
    })

    it('leaves defaults out', async () => {
      const source = await generate({
        ...resource,
        request: {
          url: 'https://mcp.example.com/mcp',
          headers: [],
          queryParameters: [],
          assertions: [],
          mcpConfig: {
            protocolVersion: 'LATEST',
            downgradePolicy: 'FAIL',
            oauth: null,
            authEnforcement: false,
            drift: { mode: 'WARN' },
            stepTimeoutSeconds: 15,
            steps: [{
              key: 'catalogue',
              name: '',
              operation: 'LIST_TOOLS',
              toolName: null,
              arguments: {},
              assertions: [],
              extract: [],
              allowSideEffects: false,
            }],
          },
        },
      })
      expect(source).toContain(`    mcpConfig: {
      steps: [
        {
          key: 'catalogue',
          operation: 'LIST_TOOLS',
        },
      ],
    },`)
    })
  })
})
