import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ApiCheck } from '../api-check.js'
import { BrowserCheck } from '../browser-check.js'
import { Check } from '../check.js'
import { CheckCodegen, CheckResource } from '../check-codegen.js'
import { CheckGroupCodegen, CheckGroupResource } from '../check-group-codegen.js'
import { DnsMonitor } from '../dns-monitor.js'
import { GrpcMonitor } from '../grpc-monitor.js'
import { HeartbeatMonitor } from '../heartbeat-monitor.js'
import { IcmpMonitor } from '../icmp-monitor.js'
import { Context } from '../internal/codegen/context.js'
import { Codegen } from '../internal/codegen/index.js'
import { MultiStepCheck } from '../multi-step-check.js'
import { PlaywrightCheck } from '../playwright-check.js'
import { withoutOnlyOn } from '../retry-strategy-codegen.js'
import { SslMonitor } from '../ssl-monitor.js'
import { TcpMonitor } from '../tcp-monitor.js'
import { TracerouteMonitor } from '../traceroute-monitor.js'
import { UrlMonitor } from '../url-monitor.js'
import { Program } from '../../sourcegen/index.js'
import { allCheckTypes } from '../../constants.js'

/**
 * A stored retry strategy can hold `onlyOn` for a check of any type, but only
 * the constructs that support it (`Check.supportsOnlyOnNetworkError()`)
 * accept it in code; for the others the generated code leaves it out, so
 * that it passes validation. Groups keep it: a group's condition applies to
 * its API checks.
 */

const STRATEGY = {
  type: 'FIXED' as const, baseBackoffSeconds: 30, maxRetries: 3, sameRegion: true, onlyOn: 'NETWORK_ERROR' as const,
}

let rootDirectory: string

beforeEach(async () => {
  rootDirectory = await mkdtemp(path.join(tmpdir(), 'retry-only-on-codegen-'))
})

afterEach(async () => {
  await rm(rootDirectory, { recursive: true, force: true })
})

async function render<T> (
  makeCodegen: (program: Program) => Codegen<T>,
  logicalId: string,
  resource: T,
): Promise<string> {
  const program = new Program({
    rootDirectory,
    constructFileSuffix: '.check',
    specFileSuffix: '.spec',
    language: 'typescript',
  })
  const codegen = makeCodegen(program)
  const context = new Context()
  codegen.prepare(logicalId, resource, context)
  codegen.gencode(logicalId, resource, context)
  await program.realize()
  const [filePath] = program.paths
  if (filePath === undefined) {
    throw new Error('Codegen did not register any generated files')
  }
  return readFile(filePath, 'utf8')
}

/**
 * Every check type, the construct class its codegen writes, and the
 * type-specific part of a row for it. Codegen does not import the construct
 * classes, so this table is what holds the two to the same answer.
 */
const CHECK_TYPES: [checkType: string, construct: typeof Check, row: object][] = [
  ['API', ApiCheck, { request: { url: 'https://example.com', method: 'GET' } }],
  ['BROWSER', BrowserCheck, { script: 'console.log(1)' }],
  ['MULTI_STEP', MultiStepCheck, { script: 'console.log(1)' }],
  ['PLAYWRIGHT', PlaywrightCheck, { testCommand: 'npx playwright test' }],
  ['URL', UrlMonitor, { request: { url: 'https://example.com' } }],
  ['TCP', TcpMonitor, { request: { hostname: 'example.com', port: 443 } }],
  ['DNS', DnsMonitor, { request: { query: 'example.com', recordType: 'A' } }],
  ['ICMP', IcmpMonitor, { request: { hostname: 'example.com' } }],
  ['GRPC', GrpcMonitor, {
    request: { url: 'grpc.example.com', port: 50051, grpcConfig: { mode: 'BEHAVIOR', method: '/grpc.health.v1.Health/Check' } },
  }],
  ['SSL', SslMonitor, { request: { sslConfig: { hostname: 'example.com', port: 443 } } }],
  ['TRACEROUTE', TracerouteMonitor, { request: { url: 'example.com' } }],
  ['HEARTBEAT', HeartbeatMonitor, { heartbeat: { period: 1, periodUnit: 'hours', grace: 1, graceUnit: 'hours' } }],
]

describe('retryStrategy.onlyOn in generated code', () => {
  it('covers every check type', () => {
    expect(CHECK_TYPES.map(([type]) => type).sort()).toEqual([...allCheckTypes].sort())
  })

  it.each(CHECK_TYPES)('is kept for a %s check exactly when its construct supports it', async (checkType, construct, row) => {
    const resource: CheckResource = {
      id: checkType.toLowerCase(), checkType, name: checkType, retryStrategy: STRATEGY, ...row,
    }
    const source = await render(program => new CheckCodegen(program), resource.id, resource)
    expect(source).toContain(`new ${construct.name}(`)
    expect(source.includes('onlyOn: \'NETWORK_ERROR\'')).toBe(construct.supportsOnlyOnNetworkError())
  })

  it('is supported by ApiCheck and UrlMonitor only', () => {
    expect(CHECK_TYPES.filter(([, construct]) => construct.supportsOnlyOnNetworkError()).map(([type]) => type))
      .toEqual(['API', 'URL'])
  })

  it('leaves the rest of the strategy in place where it is left out', async () => {
    const resource: CheckResource = { id: 'tcp', checkType: 'TCP', name: 'TCP', retryStrategy: STRATEGY, ...CHECK_TYPES[5][2] }
    const source = await render(program => new CheckCodegen(program), 'tcp', resource)
    expect(source).toContain('RetryStrategyBuilder.fixedStrategy({')
    expect(source).toContain('baseBackoffSeconds: 30')
    expect(source).toContain('maxRetries: 3')
    expect(source).not.toContain('onlyOn')
  })

  it('is kept for a group', async () => {
    const group: CheckGroupResource = { id: 7, name: 'Group', retryStrategy: STRATEGY }
    expect(await render(program => new CheckGroupCodegen(program), 'group-7', group)).toContain('onlyOn: \'NETWORK_ERROR\'')
  })
})

describe('withoutOnlyOn', () => {
  it('removes only the condition, and keeps no retries as it is', () => {
    expect(withoutOnlyOn(STRATEGY)).toEqual({ type: 'FIXED', baseBackoffSeconds: 30, maxRetries: 3, sameRegion: true })
    expect(withoutOnlyOn(null)).toBeNull()
    expect(withoutOnlyOn(undefined)).toBeUndefined()
  })
})
