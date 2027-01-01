import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const runnerState = vi.hoisted(() => ({
  result: {} as Record<string, unknown>,
}))

vi.mock('../../services/trigger-runner', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    default: class extends EventEmitter {
      testSessionId = 'ts-1'
      maxFailuresReached = false

      run () {
        this.emit('CHECK_SUCCESSFUL', 'seq-1', {}, runnerState.result)
        this.emit('RUN_FINISHED', 'ts-1')
        return Promise.resolve()
      }
    },
  }
})

vi.mock('../../services/test-session-cancel', () => ({
  registerTestSessionCancelHandler: vi.fn(),
  cancelTestSessionBestEffort: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../../services/checkly-config-loader', async importOriginal => ({
  ...await importOriginal<typeof import('../../services/checkly-config-loader.js')>(),
  loadChecklyConfig: vi.fn(),
}))

vi.mock('../../services/util', () => ({
  splitConfigFilePath: vi.fn().mockReturnValue({ configDirectory: '.', configFilenames: ['checkly.config.ts'] }),
  getEnvs: vi.fn().mockResolvedValue({}),
  getGitInformation: vi.fn().mockReturnValue(null),
  getCiInformation: vi.fn().mockReturnValue({ environment: null }),
}))

vi.mock('../../services/config', async importOriginal => {
  const actual = await importOriginal<typeof import('../../services/config.js')>()
  actual.default.getAccountId = () => 'acc-1'
  return actual
})

vi.mock('../../reporters/reporter', () => ({
  createReporters: vi.fn().mockReturnValue([]),
}))

import { loadChecklyConfig } from '../../services/checkly-config-loader.js'
import { captureStderr } from '../../testing/capture-stderr.js'
import Trigger from '../trigger.js'
import { createCommandContext as createSharedCommandContext } from './helpers/command-context.js'

function createCommandContext (flags: Record<string, unknown> = {}) {
  return createSharedCommandContext({
    command: Trigger,
    parsed: {
      flags: {
        'config': undefined,
        'env': [],
        'env-file': undefined,
        'reporter': ['ci'],
        'retries': undefined,
        'detach': false,
        'max-failures': undefined,
        ...flags,
      },
    },
    members: {
      prepareRunLocation: vi.fn().mockResolvedValue({ type: 'PUBLIC', region: 'eu-west-1' }),
      prepareVerboseFlag: () => false,
      prepareTestRetryStrategy: () => null,
    },
  })
}

describe('trigger exit code', () => {
  let exitCode: typeof process.exitCode

  beforeEach(() => {
    exitCode = process.exitCode
    process.exitCode = undefined
    vi.mocked(loadChecklyConfig).mockResolvedValue({ config: {}, diagnostics: [] } as any)
  })

  afterEach(() => {
    process.exitCode = exitCode
  })

  const run = () => captureStderr(() => Trigger.prototype.run.call(createCommandContext() as any))

  it('is 1 when Checkly could not run a check, which it reports as cancelled', async () => {
    runnerState.result = { hasFailures: false, isCancelled: true, scheduleError: 'An internal error occurred.' }
    const stderr = (await run()).join('')
    expect(process.exitCode).toBe(1)
    expect(stderr).toContain('1 check was cancelled or could not run in Checkly.')
  })

  it('stays unset when the check passed', async () => {
    runnerState.result = { hasFailures: false, isCancelled: false }
    await run()
    expect(process.exitCode).toBeUndefined()
  })
})
