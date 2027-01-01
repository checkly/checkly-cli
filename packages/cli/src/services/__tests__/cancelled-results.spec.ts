import { EventEmitter } from 'node:events'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { captureStderr } from '../../testing/capture-stderr.js'
import { Events } from '../abstract-check-runner.js'
import { registerCancelledResultHandler } from '../cancelled-results.js'

const couldNotRun = { hasFailures: false, isCancelled: true, scheduleError: 'An internal error occurred.' }

async function stderrOf (fn: () => void): Promise<string> {
  const written = await captureStderr(() => {
    fn()
    return Promise.resolve()
  })
  return written.join('')
}

describe('registerCancelledResultHandler', () => {
  let runner: EventEmitter
  let exitCode: typeof process.exitCode

  beforeEach(() => {
    exitCode = process.exitCode
    process.exitCode = undefined
    runner = new EventEmitter()
    registerCancelledResultHandler(runner)
  })

  afterEach(() => {
    process.exitCode = exitCode
  })

  const finish = (result: object) => runner.emit(Events.CHECK_SUCCESSFUL, 'seq', {}, result)

  it('exits 1 and says why when Checkly could not run a check', async () => {
    const stderr = await stderrOf(() => {
      finish({ hasFailures: false, isCancelled: false })
      finish(couldNotRun)
      runner.emit(Events.RUN_FINISHED)
    })

    expect(process.exitCode).toBe(1)
    expect(stderr).toContain('1 check was cancelled or could not run in Checkly.')
    expect(stderr).toContain('Reason: An internal error occurred.')
  })

  it('names a reason that several checks share once', async () => {
    const stderr = await stderrOf(() => {
      finish(couldNotRun)
      finish(couldNotRun)
      runner.emit(Events.RUN_FINISHED)
    })

    expect(stderr).toContain('2 checks were cancelled or could not run in Checkly.')
    expect(stderr.match(/Reason:/g)).toHaveLength(1)
  })

  it('exits 1 for a cancelled check without a reason', async () => {
    const stderr = await stderrOf(() => {
      finish({ hasFailures: false, isCancelled: true })
      runner.emit(Events.RUN_FINISHED)
    })

    expect(process.exitCode).toBe(1)
    expect(stderr).not.toContain('Reason:')
  })

  it('leaves the exit code alone for the checks that Ctrl+C cancelled', async () => {
    const stderr = await stderrOf(() => {
      runner.emit(Events.CANCEL, 'ts-1')
      finish({ hasFailures: false, isCancelled: true })
      runner.emit(Events.RUN_FINISHED)
    })

    expect(process.exitCode).toBeUndefined()
    expect(stderr).toBe('')
  })

  it('still exits 1 when a check could not run before Ctrl+C', async () => {
    await stderrOf(() => {
      finish(couldNotRun)
      runner.emit(Events.CANCEL, 'ts-1')
      runner.emit(Events.RUN_FINISHED)
    })

    expect(process.exitCode).toBe(1)
  })

  it('says nothing and leaves the exit code alone when every check has a result', async () => {
    const stderr = await stderrOf(() => {
      finish({ hasFailures: false, isCancelled: false })
      finish({ hasFailures: false, isCancelled: false, isDegraded: true })
      runner.emit(Events.RUN_FINISHED)
    })

    expect(process.exitCode).toBeUndefined()
    expect(stderr).toBe('')
  })
})
