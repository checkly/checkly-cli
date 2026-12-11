import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ApiCheckCodegen, ApiCheckResource } from '../api-check-codegen.js'
import { BrowserCheckCodegen, BrowserCheckResource } from '../browser-check-codegen.js'
import { CheckGroupCodegen, CheckGroupResource } from '../check-group-codegen.js'
import { Context } from '../internal/codegen/context.js'
import { withoutOnlyOn } from '../internal/retry-only-on.js'
import { Codegen } from '../internal/codegen/index.js'
import { TcpMonitorCodegen, TcpMonitorResource } from '../tcp-monitor-codegen.js'
import { UrlMonitorCodegen, UrlMonitorResource } from '../url-monitor-codegen.js'
import { Program } from '../../sourcegen/index.js'

/**
 * A stored retry strategy can hold `onlyOn` for a check of any type, but only
 * the types that support it (`supportsOnlyOnNetworkError`) accept it in
 * code; for the others the generated code leaves it out, so that it passes
 * validation. Groups keep it: a group's condition applies to its API checks.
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

describe('retryStrategy.onlyOn in generated code', () => {
  it('is kept for an API check and a URL monitor', async () => {
    const api: ApiCheckResource = {
      id: 'api',
      checkType: 'API',
      name: 'API',
      request: { url: 'https://example.com', method: 'GET' },
      retryStrategy: STRATEGY,
    }
    const url: UrlMonitorResource = {
      id: 'url',
      checkType: 'URL',
      name: 'URL',
      request: { url: 'https://example.com' },
      retryStrategy: STRATEGY,
    } as UrlMonitorResource
    expect(await render(program => new ApiCheckCodegen(program), 'api', api)).toContain('onlyOn: \'NETWORK_ERROR\'')
    expect(await render(program => new UrlMonitorCodegen(program), 'url', url)).toContain('onlyOn: \'NETWORK_ERROR\'')
  })

  it('is left out for a browser check and a TCP monitor, with the rest of the strategy', async () => {
    const browser: BrowserCheckResource = {
      id: 'browser',
      checkType: 'BROWSER',
      name: 'Browser',
      script: 'console.log(1)',
      retryStrategy: STRATEGY,
    }
    const tcp: TcpMonitorResource = {
      id: 'tcp',
      checkType: 'TCP',
      name: 'TCP',
      request: { hostname: 'example.com', port: 443 },
      retryStrategy: STRATEGY,
    } as TcpMonitorResource
    for (const source of [
      await render(program => new BrowserCheckCodegen(program), 'browser', browser),
      await render(program => new TcpMonitorCodegen(program), 'tcp', tcp),
    ]) {
      expect(source).toContain('RetryStrategyBuilder.fixedStrategy({')
      expect(source).toContain('baseBackoffSeconds: 30')
      expect(source).toContain('maxRetries: 3')
      expect(source).not.toContain('onlyOn')
    }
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
