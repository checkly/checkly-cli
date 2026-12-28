import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import AbstractCheckRunner, {
  DEFAULT_CHECK_RUN_TIMEOUT_SECONDS,
  DEFAULT_PLAYWRIGHT_CHECK_RUN_TIMEOUT_SECONDS,
  Events,
  MAX_SCHEDULING_DELAY_SECONDS,
  SequenceId,
} from '../abstract-check-runner.js'

// ---------------------------------------------------------------------------
// Module mocks — must be hoisted before any imports that pull these in
// ---------------------------------------------------------------------------

vi.mock('../../rest/api.js', () => ({
  testSessions: {
    run: vi.fn().mockResolvedValue({ data: { testSessionId: 'ts-123', sequenceIds: {} } }),
    getResultShortLinks: vi.fn().mockResolvedValue({ data: {} }),
    getResult: vi.fn().mockResolvedValue({ data: {} }),
    pollSchedulingUntilComplete: vi.fn(),
  },
  assets: {
    getLogs: vi.fn().mockResolvedValue([]),
    getCheckRunData: vi.fn().mockResolvedValue({}),
  },
  getDefaults: vi.fn().mockReturnValue({ baseURL: 'https://api.checkly.com', accountId: 'acc-1' }),
}))

vi.mock('../socket-client.js', () => ({
  SocketClient: {
    connect: vi.fn().mockResolvedValue({
      on: vi.fn(),
      subscribeAsync: vi.fn().mockResolvedValue(undefined),
      endAsync: vi.fn().mockResolvedValue(undefined),
    }),
  },
}))

vi.mock('../error-reporting/report.js', () => ({
  noteCliError: vi.fn(),
}))

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

import { SocketClient } from '../socket-client.js'
import { assets, testSessions } from '../../rest/api.js'
import { PlaywrightCheck } from '../../constructs/index.js'
import { TestSessionSchedulingFailedError } from '../../rest/test-sessions.js'
import { noteCliError } from '../error-reporting/report.js'

/** Minimal concrete subclass — scheduleChecks immediately returns with zero checks so the runner exits cleanly. */
class StubCheckRunner extends AbstractCheckRunner {
  constructor (accountId: string, timeout: number, verbose: boolean, detach: boolean = false) {
    super(accountId, timeout, verbose, detach)
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  scheduleChecks (_checkRunSuiteId: string): Promise<{
    testSessionId?: string
    checks: Array<{ check: any, sequenceId: SequenceId }>
  }> {
    return Promise.resolve({ testSessionId: 'ts-stub', checks: [] })
  }
}

function makeRunner (detach = false): StubCheckRunner {
  return new StubCheckRunner('acc-1', 60, false, detach)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('AbstractCheckRunner — SIGINT / cancellation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(SocketClient.connect).mockResolvedValue({
      on: vi.fn(),
      subscribeAsync: vi.fn().mockResolvedValue(undefined),
      endAsync: vi.fn().mockResolvedValue(undefined),
    } as any)
    vi.spyOn(process, 'rawListeners').mockReturnValue([])
    vi.spyOn(process, 'removeAllListeners').mockReturnValue(process)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('registers a SIGINT handler during run() when detach is false', async () => {
    const onSpy = vi.spyOn(process, 'on').mockReturnValue(process)
    vi.spyOn(process, 'off').mockReturnValue(process)

    const runner = makeRunner(false)
    await runner.run()

    const sigintCalls = onSpy.mock.calls.filter(([event]) => event === 'SIGINT')
    expect(sigintCalls).toHaveLength(1)
  })

  it('does not register a SIGINT handler when detach is true', async () => {
    const onSpy = vi.spyOn(process, 'on').mockReturnValue(process)
    vi.spyOn(process, 'off').mockReturnValue(process)

    const runner = makeRunner(true)
    await runner.run()

    const sigintCalls = onSpy.mock.calls.filter(([event]) => event === 'SIGINT')
    expect(sigintCalls).toHaveLength(0)
  })

  it('emits RUN_STARTED and DETACH immediately when detach is true', async () => {
    vi.spyOn(process, 'on').mockReturnValue(process)
    vi.spyOn(process, 'off').mockReturnValue(process)

    const runner = makeRunner(true)

    const runStartedEvents: unknown[] = []
    const detachEvents: unknown[] = []
    runner.on(Events.RUN_STARTED, (checks, testSessionId) => runStartedEvents.push({ checks, testSessionId }))
    runner.on(Events.DETACH, () => detachEvents.push(true))
    runner.on(Events.RUN_FINISHED, () => detachEvents.push('finished'))

    await runner.run()

    expect(runStartedEvents).toEqual([{ checks: [], testSessionId: 'ts-stub' }])
    expect(detachEvents).toHaveLength(1)
    expect(detachEvents[0]).toBe(true)
  })

  it('removes the SIGINT handler in the finally block after run() completes', async () => {
    const onSpy = vi.spyOn(process, 'on').mockReturnValue(process)
    const offSpy = vi.spyOn(process, 'off').mockReturnValue(process)

    const runner = makeRunner(false)
    await runner.run()

    const registeredHandler = onSpy.mock.calls.find(([e]) => e === 'SIGINT')?.[1] as (() => void) | undefined
    const removedHandlers = offSpy.mock.calls
      .filter(([event]) => event === 'SIGINT')
      .map(([, listener]) => listener)

    expect(registeredHandler).toBeDefined()
    expect(removedHandlers).toContain(registeredHandler)
  })

  it('emits Events.CANCEL with testSessionId on first SIGINT', async () => {
    let sigintHandler: (() => void) | undefined
    vi.spyOn(process, 'on').mockImplementation((event: string | symbol, listener: any) => {
      if (event === 'SIGINT') sigintHandler = listener
      return process
    })
    vi.spyOn(process, 'off').mockReturnValue(process)

    const runner = makeRunner(false)
    runner.scheduleChecks = vi.fn().mockResolvedValue({ testSessionId: 'ts-cancel', checks: [] })

    const cancelEvents: unknown[] = []
    runner.on(Events.CANCEL, id => cancelEvents.push(id))

    await runner.run()

    sigintHandler?.()

    expect(cancelEvents).toHaveLength(1)
    expect(cancelEvents[0]).toBe('ts-cancel')
  })

  it('re-raises SIGINT on the second one after cancellation', async () => {
    let sigintHandler: (() => void) | undefined
    vi.spyOn(process, 'on').mockImplementation((event: string | symbol, listener: any) => {
      if (event === 'SIGINT') sigintHandler = listener
      return process
    })
    vi.spyOn(process, 'off').mockReturnValue(process)
    const killSpy = vi.spyOn(process, 'kill').mockReturnValue(true)
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)

    const runner = makeRunner(false)
    await runner.run()

    sigintHandler?.()

    await new Promise(resolve => setTimeout(resolve, 110))

    sigintHandler?.()

    expect(killSpy).toHaveBeenCalledWith(process.pid, 'SIGINT')
    expect(exitSpy).not.toHaveBeenCalled()
  })

  it('debounces duplicate SIGINTs delivered within 100ms', async () => {
    let sigintHandler: (() => void) | undefined
    vi.spyOn(process, 'on').mockImplementation((event: string | symbol, listener: any) => {
      if (event === 'SIGINT') sigintHandler = listener
      return process
    })
    vi.spyOn(process, 'off').mockReturnValue(process)

    const runner = makeRunner(false)
    runner.scheduleChecks = vi.fn().mockResolvedValue({ testSessionId: 'ts-debounce', checks: [] })

    const cancelEvents: unknown[] = []
    runner.on(Events.CANCEL, id => cancelEvents.push(id))

    await runner.run()

    sigintHandler?.()
    sigintHandler?.()

    expect(cancelEvents).toHaveLength(1)
  })
})

describe('AbstractCheckRunner — SocketClient lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('connects SocketClient at the start of run()', async () => {
    vi.spyOn(process, 'on').mockReturnValue(process)
    vi.spyOn(process, 'off').mockReturnValue(process)

    const runner = makeRunner()
    await runner.run()

    expect(SocketClient.connect).toHaveBeenCalledTimes(1)
  })

  it('does not connect SocketClient when detach is true', async () => {
    vi.spyOn(process, 'on').mockReturnValue(process)
    vi.spyOn(process, 'off').mockReturnValue(process)

    const runner = makeRunner(true)
    await runner.run()

    expect(SocketClient.connect).not.toHaveBeenCalled()
  })

  it('calls endAsync on the socket client in the finally block', async () => {
    vi.spyOn(process, 'on').mockReturnValue(process)
    vi.spyOn(process, 'off').mockReturnValue(process)

    const mockClient = {
      on: vi.fn(),
      subscribeAsync: vi.fn().mockResolvedValue(undefined),
      endAsync: vi.fn().mockResolvedValue(undefined),
    }
    vi.mocked(SocketClient.connect).mockResolvedValueOnce(mockClient as any)

    const runner = makeRunner()
    await runner.run()

    expect(mockClient.endAsync).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// Scheduling watch
// ---------------------------------------------------------------------------

/** Returns a schedulingId and one pending check, so the run only settles via a
 * check result or a scheduling failure. */
class SchedulingStubRunner extends AbstractCheckRunner {
  checksToSchedule: Array<{ check: any, sequenceId: SequenceId }>

  constructor (checks: Array<{ check: any, sequenceId: SequenceId }>) {
    super('acc-1', 60, false, false)
    this.checksToSchedule = checks
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  scheduleChecks (_checkRunSuiteId: string): Promise<{
    testSessionId?: string
    schedulingId?: string
    checks: Array<{ check: any, sequenceId: SequenceId }>
  }> {
    return Promise.resolve({ testSessionId: 'ts-stub', schedulingId: 'op-1', checks: this.checksToSchedule })
  }
}

describe('AbstractCheckRunner — scheduling watch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(SocketClient.connect).mockResolvedValue({
      on: vi.fn(),
      subscribeAsync: vi.fn().mockResolvedValue(undefined),
      endAsync: vi.fn().mockResolvedValue(undefined),
    } as any)
    vi.spyOn(process, 'rawListeners').mockReturnValue([])
    vi.spyOn(process, 'removeAllListeners').mockReturnValue(process)
    vi.spyOn(process, 'on').mockReturnValue(process)
    vi.spyOn(process, 'off').mockReturnValue(process)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('fails the run immediately when the scheduling operation reports FAILED', async () => {
    vi.mocked(testSessions.pollSchedulingUntilComplete).mockResolvedValue({
      schedulingId: 'op-1',
      testSessionId: 'ts-stub',
      status: 'FAILED',
      checksTotal: 1,
      error: { code: 'SCHEDULING_ERROR', message: 'Unable to find private location' },
      createdAt: '2026-01-01T00:00:00.000Z',
      startedAt: null,
      endedAt: null,
    })

    const runner = new SchedulingStubRunner([{ check: {}, sequenceId: 'seq-1' }])
    const errors: Error[] = []
    runner.on(Events.ERROR, err => errors.push(err))

    await runner.run()

    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(TestSessionSchedulingFailedError)
    expect(errors[0].message).toEqual('Unable to find private location')
    expect(testSessions.pollSchedulingUntilComplete).toHaveBeenCalledWith('op-1', expect.objectContaining({
      signal: expect.any(AbortSignal),
    }))
  })

  it('does not settle the run when the scheduling operation succeeds', async () => {
    vi.mocked(testSessions.pollSchedulingUntilComplete).mockResolvedValue({
      schedulingId: 'op-1',
      testSessionId: 'ts-stub',
      status: 'SUCCEEDED',
      checksTotal: 1,
      error: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      startedAt: null,
      endedAt: null,
    })

    // One pending check: the run may only settle once that check finishes —
    // the SUCCEEDED watch must neither error nor resolve the race early.
    const runner = new SchedulingStubRunner([{ check: {}, sequenceId: 'seq-1' }])
    const errors: Error[] = []
    let finished = false
    runner.on(Events.ERROR, err => errors.push(err))
    runner.on(Events.RUN_FINISHED, () => {
      finished = true
    })

    const runPromise = runner.run()
    // Let the (mock-resolved) scheduling watch settle before the check does.
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(finished).toBe(false)
    runner.emit(Events.CHECK_FINISHED)
    await runPromise
    ;(runner as any).disableAllTimeouts()

    expect(errors).toHaveLength(0)
    expect(finished).toBe(true)
  })

  it('fails a detached run when dispatch fails', async () => {
    vi.mocked(testSessions.pollSchedulingUntilComplete).mockResolvedValue({
      schedulingId: 'op-1',
      testSessionId: 'ts-stub',
      status: 'FAILED',
      checksTotal: 1,
      error: { code: 'ABANDONED', message: 'the worker stopped reporting progress' },
      createdAt: '2026-01-01T00:00:00.000Z',
      startedAt: null,
      endedAt: null,
    })

    const runner = new SchedulingStubRunner([{ check: {}, sequenceId: 'seq-1' }])
    ;(runner as any).detach = true
    const errors: Array<Error & { code?: string }> = []
    let detached = false
    runner.on(Events.ERROR, err => errors.push(err))
    runner.on(Events.DETACH, () => {
      detached = true
    })

    await runner.run()

    expect(detached).toBe(false)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(TestSessionSchedulingFailedError)
    expect(errors[0].code).toEqual('ABANDONED')
  })
})

// ---------------------------------------------------------------------------
// Timeout racing an in-flight result.
//
// The timeout timer runs outside the serial message queue, so it can fire while
// `processMessage()` is suspended in an `await` (fetching logs for a failed or
// verbose result, pulling snapshots). Without claiming the check first, the
// check is then reported twice and RUN_FINISHED fires early.
// ---------------------------------------------------------------------------

describe('AbstractCheckRunner — timeout racing an in-flight result', () => {
  /** Two checks: an API check on the default timeout and a Playwright check, which gets the longer default. */
  class TwoCheckRunner extends AbstractCheckRunner {
    scheduleChecks (): Promise<{
      testSessionId?: string
      checks: Array<{ check: any, sequenceId: SequenceId }>
    }> {
      const playwrightCheck = Object.create(PlaywrightCheck.prototype)
      playwrightCheck.logicalId = 'pw'
      return Promise.resolve({
        testSessionId: 'ts-race',
        checks: [
          { check: { logicalId: 'api' }, sequenceId: 'seq-api' },
          { check: playwrightCheck, sequenceId: 'seq-pw' },
        ],
      })
    }
  }

  // The Playwright check never receives run-start in these tests, so its timer
  // keeps the 900s scheduling-delay headroom on top of the execution timeout.
  const PW_NOT_STARTED_TIMEOUT_MS = (DEFAULT_PLAYWRIGHT_CHECK_RUN_TIMEOUT_SECONDS + MAX_SCHEDULING_DELAY_SECONDS) * 1000

  const flush = async () => {
    for (let i = 0; i < 25; i++) await Promise.resolve()
  }

  const resultTopic = (sequenceId: string) =>
    `account/acc-1/ad-hoc-check-results/suite-1/${sequenceId}/run-1/result`

  const topic = (sequenceId: string, subtopic: string) =>
    `account/acc-1/ad-hoc-check-results/suite-1/${sequenceId}/run-1/${subtopic}`

  let messageHandler: ((topic: string, raw: string) => void) | undefined
  let events: string[]

  const record = (runner: AbstractCheckRunner) => {
    for (const event of [
      Events.CHECK_SUCCESSFUL, Events.CHECK_FAILED, Events.CHECK_ATTEMPT_RESULT,
      Events.CHECK_FINISHED, Events.RUN_FINISHED,
    ]) {
      runner.on(event, (arg: any) => {
        events.push(`${event}:${typeof arg === 'string' ? arg : arg?.logicalId ?? ''}`)
      })
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    events = []
    messageHandler = undefined
    vi.mocked(SocketClient.connect).mockResolvedValue({
      on: vi.fn((_event: string, handler: any) => {
        messageHandler = handler
      }),
      subscribeAsync: vi.fn().mockResolvedValue(undefined),
      endAsync: vi.fn().mockResolvedValue(undefined),
    } as any)
    vi.spyOn(process, 'rawListeners').mockReturnValue([])
    vi.spyOn(process, 'removeAllListeners').mockReturnValue(process)
    vi.spyOn(process, 'on').mockReturnValue(process)
    vi.spyOn(process, 'off').mockReturnValue(process)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('reports a check exactly once when its timeout fires while the FINAL result is fetching logs', async () => {
    const runner = new TwoCheckRunner('acc-1', DEFAULT_CHECK_RUN_TIMEOUT_SECONDS, false)
    record(runner)
    let resolveLogs!: (value: unknown) => void
    vi.mocked(assets.getLogs).mockReturnValue(new Promise(resolve => {
      resolveLogs = resolve
    }) as any)

    const run = runner.run()
    await flush()
    expect(messageHandler).toBeDefined()

    // The check is running, so its timer is the plain execution timeout.
    messageHandler!(topic('seq-api', 'run-start'), JSON.stringify({}))
    await flush()

    // FINAL result with failures -> processMessage awaits assets.getLogs()
    messageHandler!(resultTopic('seq-api'), JSON.stringify({
      result: { hasFailures: true, assets: { logs: 'logs.json' } },
      testResultId: 'tr-1',
      resultType: 'FINAL',
    }))
    await flush()
    expect(assets.getLogs).toHaveBeenCalledTimes(1)

    // The API check's timeout fires while the result is still in flight.
    await vi.advanceTimersByTimeAsync(DEFAULT_CHECK_RUN_TIMEOUT_SECONDS * 1000)
    resolveLogs([])
    await flush()

    // The result that arrived wins; the check is terminal exactly once.
    expect(events.filter(e => e === `${Events.CHECK_FINISHED}:api`)).toHaveLength(1)
    expect(events).toContain(`${Events.CHECK_SUCCESSFUL}:seq-api`)
    expect(events).not.toContain(`${Events.CHECK_FAILED}:seq-api`)
    // The Playwright check is still running, so the run must not be finished.
    expect(events.filter(e => e.startsWith(Events.RUN_FINISHED))).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(PW_NOT_STARTED_TIMEOUT_MS)
    await run
    expect(events.filter(e => e === `${Events.CHECK_FINISHED}:pw`)).toHaveLength(1)
    expect(events.filter(e => e.startsWith(Events.RUN_FINISHED))).toHaveLength(1)
  })

  it('does not report an ATTEMPT result after the check already timed out during the fetch', async () => {
    const runner = new TwoCheckRunner('acc-1', DEFAULT_CHECK_RUN_TIMEOUT_SECONDS, false)
    record(runner)
    let resolveLogs!: (value: unknown) => void
    vi.mocked(assets.getLogs).mockReturnValue(new Promise(resolve => {
      resolveLogs = resolve
    }) as any)

    const run = runner.run()
    await flush()

    messageHandler!(resultTopic('seq-api'), JSON.stringify({
      result: { hasFailures: true, assets: { logs: 'logs.json' } },
      testResultId: 'tr-1',
      resultType: 'ATTEMPT',
    }))
    await flush()
    expect(assets.getLogs).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(DEFAULT_CHECK_RUN_TIMEOUT_SECONDS * 1000)
    expect(events).toContain(`${Events.CHECK_FAILED}:seq-api`)
    resolveLogs([])
    await flush()

    const apiEvents = events.filter(e => e.endsWith(':seq-api') || e.endsWith(':api'))
    expect(apiEvents.indexOf(`${Events.CHECK_ATTEMPT_RESULT}:seq-api`)).toBe(-1)

    await vi.advanceTimersByTimeAsync(PW_NOT_STARTED_TIMEOUT_MS)
    await run
  })

  it('reports a check as failed exactly once when processing its FINAL result throws', async () => {
    const runner = new TwoCheckRunner('acc-1', DEFAULT_CHECK_RUN_TIMEOUT_SECONDS, false)
    record(runner)
    vi.mocked(assets.getLogs).mockRejectedValueOnce(new Error('asset download failed'))

    const run = runner.run()
    await flush()

    messageHandler!(resultTopic('seq-api'), JSON.stringify({
      result: { hasFailures: true, assets: { logs: 'logs.json' } },
      testResultId: 'tr-1',
      resultType: 'FINAL',
    }))
    await flush()

    expect(events).toContain(`${Events.CHECK_FAILED}:seq-api`)
    expect(events).not.toContain(`${Events.CHECK_SUCCESSFUL}:seq-api`)
    expect(events.filter(e => e === `${Events.CHECK_FINISHED}:api`)).toHaveLength(1)

    // The check's timeout was cleared, so it does not fire a second terminal event later.
    await vi.advanceTimersByTimeAsync(PW_NOT_STARTED_TIMEOUT_MS)
    await run
    expect(events.filter(e => e === `${Events.CHECK_FAILED}:seq-api`)).toHaveLength(1)
    expect(events.filter(e => e === `${Events.CHECK_FINISHED}:api`)).toHaveLength(1)
  })

  it('fails the run with an error a listener throws while a result is processed', async () => {
    const runner = new TwoCheckRunner('acc-1', DEFAULT_CHECK_RUN_TIMEOUT_SECONDS, false)
    const reporterBug = new TypeError('Cannot read properties of undefined')
    runner.on(Events.CHECK_SUCCESSFUL, () => {
      throw reporterBug
    })
    const errors: unknown[] = []
    runner.on(Events.ERROR, err => errors.push(err))

    const run = runner.run()
    await flush()
    messageHandler!(resultTopic('seq-api'), JSON.stringify({
      result: { hasFailures: false },
      testResultId: 'tr-1',
      resultType: 'FINAL',
    }))
    await flush()
    await run

    expect(errors).toEqual([reporterBug])
    // Commands print the error without throwing it, so it is noted for the report here.
    expect(noteCliError).toHaveBeenCalledWith(reporterBug)
  })

  it.each([
    // A reporter's onCheckEnd for a check that timed out runs in the timeout's timer.
    [Events.CHECK_FINISHED, (DEFAULT_CHECK_RUN_TIMEOUT_SECONDS + MAX_SCHEDULING_DELAY_SECONDS) * 1000],
    // The hint that checks are still being scheduled is emitted from a timer after 20 s.
    [Events.MAX_SCHEDULING_DELAY_EXCEEDED, 20_000],
  ])('fails the run with an error a listener to %s throws from a timer', async (event, delayMs) => {
    const runner = new TwoCheckRunner('acc-1', DEFAULT_CHECK_RUN_TIMEOUT_SECONDS, false)
    const reporterBug = new TypeError('Cannot read properties of undefined')
    runner.on(event, () => {
      throw reporterBug
    })
    const errors: unknown[] = []
    runner.on(Events.ERROR, err => errors.push(err))

    const run = runner.run()
    await flush()
    await vi.advanceTimersByTimeAsync(delayMs)
    await run

    expect(errors).toEqual([reporterBug])
    expect(noteCliError).toHaveBeenCalledWith(reporterBug)
  })

  it('fails the run when a result message cannot be read', async () => {
    const runner = new TwoCheckRunner('acc-1', DEFAULT_CHECK_RUN_TIMEOUT_SECONDS, false)
    const errors: unknown[] = []
    runner.on(Events.ERROR, err => errors.push(err))

    const run = runner.run()
    await flush()
    expect(() => messageHandler!(resultTopic('seq-api'), '{not json')).not.toThrow()
    await flush()
    await run

    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(SyntaxError)
  })

  it('stops the run when a listener throws, so a result being fetched is not reported after the error', async () => {
    const runner = new TwoCheckRunner('acc-1', DEFAULT_CHECK_RUN_TIMEOUT_SECONDS, false)
    record(runner)
    const reporterBug = new TypeError('Cannot read properties of undefined')
    runner.on(Events.CHECK_FAILED, () => {
      throw reporterBug
    })
    const errors: unknown[] = []
    runner.on(Events.ERROR, err => errors.push(err))
    let resolveLogs!: (value: unknown) => void
    vi.mocked(assets.getLogs).mockReturnValue(new Promise(resolve => {
      resolveLogs = resolve
    }) as any)

    const run = runner.run()
    await flush()
    messageHandler!(topic('seq-api', 'run-start'), JSON.stringify({}))
    // The Playwright check's result waits on its logs while the API check times out.
    messageHandler!(resultTopic('seq-pw'), JSON.stringify({
      result: { hasFailures: true, assets: { logs: 'logs.json' } },
      testResultId: 'tr-1',
      resultType: 'FINAL',
    }))
    await flush()
    expect(assets.getLogs).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(DEFAULT_CHECK_RUN_TIMEOUT_SECONDS * 1000)
    await run
    resolveLogs([])
    await flush()

    expect(errors).toEqual([reporterBug])
    expect(events).toEqual([`${Events.CHECK_FAILED}:seq-api`])
  })

  it('notes an error raised after the run ended, which nothing prints', async () => {
    const runner = new TwoCheckRunner('acc-1', DEFAULT_CHECK_RUN_TIMEOUT_SECONDS, false)
    const errors: unknown[] = []
    runner.on(Events.ERROR, err => errors.push(err))

    const run = runner.run()
    await flush()
    messageHandler!(topic('seq-api', 'error'), JSON.stringify({}))
    messageHandler!(topic('seq-pw', 'error'), JSON.stringify({}))
    await flush()
    await run
    expect(noteCliError).not.toHaveBeenCalled()

    messageHandler!(resultTopic('seq-api'), '{not json')
    await flush()

    expect(errors).toEqual([])
    expect(noteCliError).toHaveBeenCalledWith(expect.any(SyntaxError))
  })

  it('clears the scheduling-delay timer when the run finishes before every check started', async () => {
    const runner = new TwoCheckRunner('acc-1', DEFAULT_CHECK_RUN_TIMEOUT_SECONDS, false)
    let delayExceeded = 0
    runner.on(Events.MAX_SCHEDULING_DELAY_EXCEEDED, () => delayExceeded++)

    const run = runner.run()
    await flush()
    // Neither check sends run-start, so the scheduling-delay timer is still armed.
    messageHandler!(topic('seq-api', 'error'), JSON.stringify({}))
    messageHandler!(topic('seq-pw', 'error'), JSON.stringify({}))
    await flush()
    await run

    // A timer left armed would keep the process alive after the run.
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(delayExceeded).toBe(0)
  })

  it('restarts the timeout before fetching an ATTEMPT result, so a fetch near the deadline does not time out', async () => {
    const runner = new TwoCheckRunner('acc-1', DEFAULT_CHECK_RUN_TIMEOUT_SECONDS, false)
    record(runner)
    let resolveLogs!: (value: unknown) => void
    vi.mocked(assets.getLogs).mockReturnValue(new Promise(resolve => {
      resolveLogs = resolve
    }) as any)

    const run = runner.run()
    await flush()

    // The check is running, so its timer is the plain execution timeout.
    messageHandler!(topic('seq-api', 'run-start'), JSON.stringify({}))
    await flush()

    // The attempt arrives 1s before the original deadline and its log fetch takes 5s.
    await vi.advanceTimersByTimeAsync((DEFAULT_CHECK_RUN_TIMEOUT_SECONDS - 1) * 1000)
    messageHandler!(resultTopic('seq-api'), JSON.stringify({
      result: { hasFailures: true, assets: { logs: 'logs.json' } },
      resultType: 'ATTEMPT',
    }))
    await flush()
    await vi.advanceTimersByTimeAsync(5_000)
    resolveLogs([])
    await flush()

    expect(events).not.toContain(`${Events.CHECK_FAILED}:seq-api`)
    expect(events).toContain(`${Events.CHECK_ATTEMPT_RESULT}:seq-api`)

    await vi.advanceTimersByTimeAsync(PW_NOT_STARTED_TIMEOUT_MS)
    await run
  })

  it('reports an ATTEMPT result without logs when fetching them fails', async () => {
    const runner = new TwoCheckRunner('acc-1', DEFAULT_CHECK_RUN_TIMEOUT_SECONDS, false)
    record(runner)
    vi.mocked(assets.getLogs).mockRejectedValueOnce(new Error('asset download failed'))

    const run = runner.run()
    await flush()

    messageHandler!(resultTopic('seq-api'), JSON.stringify({
      result: { hasFailures: true, assets: { logs: 'logs.json' } },
      resultType: 'ATTEMPT',
    }))
    await flush()

    expect(events).toContain(`${Events.CHECK_ATTEMPT_RESULT}:seq-api`)
    expect(events).not.toContain(`${Events.CHECK_FAILED}:seq-api`)

    await vi.advanceTimersByTimeAsync(PW_NOT_STARTED_TIMEOUT_MS)
    await run
  })

  it('restarts the timeout when an ATTEMPT result arrives, so a retry sequence is not cut short', async () => {
    const runner = new TwoCheckRunner('acc-1', DEFAULT_CHECK_RUN_TIMEOUT_SECONDS, false)
    record(runner)
    const run = runner.run()
    await flush()

    // The check is running, so its timer is the plain execution timeout.
    messageHandler!(topic('seq-api', 'run-start'), JSON.stringify({}))
    await flush()

    // 500s in, the first attempt fails and the backend has queued a retry.
    await vi.advanceTimersByTimeAsync(500_000)
    messageHandler!(topic('seq-api', 'result'), JSON.stringify({
      result: { hasFailures: true },
      resultType: 'ATTEMPT',
    }))
    await flush()
    expect(events).toContain(`${Events.CHECK_ATTEMPT_RESULT}:seq-api`)

    // 1000s after the start (400s past the original timeout) the check is still alive.
    await vi.advanceTimersByTimeAsync(500_000)
    expect(events).not.toContain(`${Events.CHECK_FAILED}:seq-api`)

    messageHandler!(topic('seq-api', 'result'), JSON.stringify({
      result: { hasFailures: false },
      resultType: 'FINAL',
    }))
    await flush()
    expect(events).toContain(`${Events.CHECK_SUCCESSFUL}:seq-api`)
    expect(events.filter(e => e === `${Events.CHECK_FINISHED}:api`)).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(PW_NOT_STARTED_TIMEOUT_MS)
    await run
  })

  it('restarts the timeout on run-start and still times out a full window after it', async () => {
    const runner = new TwoCheckRunner('acc-1', DEFAULT_CHECK_RUN_TIMEOUT_SECONDS, false)
    record(runner)
    const run = runner.run()
    await flush()

    // The check waited 500s in the scheduling queue before it started running.
    await vi.advanceTimersByTimeAsync(500_000)
    messageHandler!(topic('seq-api', 'run-start'), JSON.stringify({}))
    await flush()

    // 599s after run-start: no timeout yet.
    await vi.advanceTimersByTimeAsync(599_000)
    expect(events).not.toContain(`${Events.CHECK_FAILED}:seq-api`)

    // 600s after run-start with no result: the timeout fires exactly once.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(events.filter(e => e === `${Events.CHECK_FAILED}:seq-api`)).toHaveLength(1)
    expect(events.filter(e => e === `${Events.CHECK_FINISHED}:api`)).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(PW_NOT_STARTED_TIMEOUT_MS)
    await run
  })
})

describe('AbstractCheckRunner — per-check timeouts vs scheduling delay', () => {
  const TIMEOUT_SECONDS = 60

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function makeArmedRunner () {
    const runner = new StubCheckRunner('acc-1', TIMEOUT_SECONDS, false)
    runner.checks = new Map([['seq-1', { check: {} }]])
    const failures: string[] = []
    runner.on(Events.CHECK_FAILED, (_sequenceId, _check, message) => failures.push(message))
    ;(runner as any).setAllTimeouts()
    return { runner, failures }
  }

  it('does not time out a not-yet-started check before the scheduling-delay headroom elapses', async () => {
    const { runner, failures } = makeArmedRunner()

    // The backend may hold a check in an SQS delay slot for up to 900s on
    // large staggered sessions: the plain execution timeout alone must not
    // fail a check that has not started yet.
    await vi.advanceTimersByTimeAsync((TIMEOUT_SECONDS + MAX_SCHEDULING_DELAY_SECONDS) * 1000 - 1000)
    expect(failures).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(2000)
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain('did not start')
    // The scheduling delay is not something --timeout can change.
    expect(failures[0]).not.toContain('--timeout')
    expect(failures[0]).toContain('is.checkly.online')
    ;(runner as any).disableAllTimeouts()
  })

  it('does not suggest --timeout for a Playwright check that never started', async () => {
    const runner = new StubCheckRunner('acc-1', DEFAULT_CHECK_RUN_TIMEOUT_SECONDS, false)
    runner.checks = new Map([['seq-pw', { check: Object.create(PlaywrightCheck.prototype) }]])
    const failures: string[] = []
    runner.on(Events.CHECK_FAILED, (_sequenceId, _check, message) => failures.push(message))
    ;(runner as any).setAllTimeouts()

    const notStartedTimeoutSeconds = DEFAULT_PLAYWRIGHT_CHECK_RUN_TIMEOUT_SECONDS + MAX_SCHEDULING_DELAY_SECONDS
    await vi.advanceTimersByTimeAsync(notStartedTimeoutSeconds * 1000)
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain('did not start')
    expect(failures[0]).not.toContain('--timeout')
    expect(failures[0]).toContain('is.checkly.online')
    ;(runner as any).disableAllTimeouts()
  })

  it('re-arms to the plain execution timeout once the check starts', async () => {
    const { runner, failures } = makeArmedRunner()

    await (runner as any).processMessage('seq-1', 'run-start', {})

    await vi.advanceTimersByTimeAsync(TIMEOUT_SECONDS * 1000 - 1000)
    expect(failures).toHaveLength(0)

    await vi.advanceTimersByTimeAsync(2000)
    expect(failures).toHaveLength(1)
    expect(failures[0]).toContain(`Reached timeout of ${TIMEOUT_SECONDS} seconds`)
    ;(runner as any).disableAllTimeouts()
  })

  it('flags a timeout as timed out, unlike other run errors', async () => {
    const runner = new StubCheckRunner('acc-1', TIMEOUT_SECONDS, false)
    runner.checks = new Map([['seq-1', { check: {} }], ['seq-2', { check: {} }]])
    const failures: Array<{ sequenceId: string, failure?: { timedOut?: boolean } }> = []
    runner.on(Events.CHECK_FAILED, (sequenceId, _check, _message, failure) => failures.push({ sequenceId, failure }))
    ;(runner as any).setAllTimeouts()

    await (runner as any).processMessage('seq-2', 'error', 'runner crashed')
    await vi.advanceTimersByTimeAsync((TIMEOUT_SECONDS + MAX_SCHEDULING_DELAY_SECONDS) * 1000)

    expect(failures).toEqual([
      { sequenceId: 'seq-2', failure: undefined },
      { sequenceId: 'seq-1', failure: { timedOut: true } },
    ])
    ;(runner as any).disableAllTimeouts()
  })

  it('a final result before the timeout produces no failure', async () => {
    const { runner, failures } = makeArmedRunner()
    const successes: string[] = []
    runner.on(Events.CHECK_SUCCESSFUL, sequenceId => successes.push(sequenceId))

    await (runner as any).processMessage('seq-1', 'run-start', {})
    await (runner as any).processMessage('seq-1', 'result', { result: {}, resultType: 'FINAL' })

    await vi.advanceTimersByTimeAsync((TIMEOUT_SECONDS + MAX_SCHEDULING_DELAY_SECONDS) * 1000)
    expect(failures).toHaveLength(0)
    expect(successes).toEqual(['seq-1'])
  })
})

describe('AbstractCheckRunner — max failures', () => {
  const TIMEOUT_SECONDS = 60

  class ApiChecksRunner extends AbstractCheckRunner {
    constructor (private sequenceIds: string[], maxFailures?: number) {
      super('acc-1', TIMEOUT_SECONDS, false, false, maxFailures)
    }

    scheduleChecks (): Promise<{
      testSessionId?: string
      checks: Array<{ check: any, sequenceId: SequenceId }>
    }> {
      return Promise.resolve({
        testSessionId: 'ts-max',
        checks: this.sequenceIds.map(sequenceId => ({ check: { logicalId: sequenceId }, sequenceId })),
      })
    }
  }

  const flush = async () => {
    for (let i = 0; i < 25; i++) await Promise.resolve()
  }

  const topic = (sequenceId: string, subtopic: string) =>
    `account/acc-1/ad-hoc-check-results/suite-1/${sequenceId}/run-1/${subtopic}`

  const final = (result: Record<string, unknown>) => JSON.stringify({ result, testResultId: 'tr-1', resultType: 'FINAL' })

  let messageHandler: ((topic: string, raw: string) => void) | undefined
  let events: string[]

  const record = (runner: AbstractCheckRunner) => {
    for (const event of [
      Events.CHECK_SUCCESSFUL, Events.CHECK_FAILED, Events.CHECK_ATTEMPT_RESULT,
      Events.MAX_FAILURES_REACHED, Events.RUN_FINISHED,
    ]) {
      runner.on(event, (arg: any) => {
        events.push(arg === undefined ? event : `${event}:${arg}`)
      })
    }
  }

  const start = async (runner: AbstractCheckRunner) => {
    record(runner)
    let settled = false
    const run = runner.run().then(() => {
      settled = true
    })
    await flush()
    expect(messageHandler).toBeDefined()
    return { run, isSettled: () => settled }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    events = []
    messageHandler = undefined
    vi.mocked(assets.getLogs).mockResolvedValue([] as any)
    vi.mocked(assets.getCheckRunData).mockResolvedValue({} as any)
    vi.mocked(SocketClient.connect).mockResolvedValue({
      on: vi.fn((_event: string, handler: any) => {
        messageHandler = handler
      }),
      subscribeAsync: vi.fn().mockResolvedValue(undefined),
      endAsync: vi.fn().mockResolvedValue(undefined),
    } as any)
    vi.spyOn(process, 'rawListeners').mockReturnValue([])
    vi.spyOn(process, 'removeAllListeners').mockReturnValue(process)
    vi.spyOn(process, 'on').mockReturnValue(process)
    vi.spyOn(process, 'off').mockReturnValue(process)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('stops waiting for the remaining checks once the limit of failed checks is reached', async () => {
    const runner = new ApiChecksRunner(['seq-a', 'seq-b', 'seq-c'], 2)
    const { run, isSettled } = await start(runner)

    messageHandler!(topic('seq-a', 'result'), final({ hasFailures: true }))
    await flush()
    expect(isSettled()).toBe(false)

    messageHandler!(topic('seq-b', 'result'), final({ hasFailures: true }))
    await run

    expect(runner.maxFailuresReached).toBe(true)
    expect(events).toEqual([
      `${Events.CHECK_SUCCESSFUL}:seq-a`,
      `${Events.CHECK_SUCCESSFUL}:seq-b`,
      `${Events.MAX_FAILURES_REACHED}:2`,
      `${Events.RUN_FINISHED}:ts-max`,
    ])

    // A result that arrives after the stop is not reported, and no timeout
    // fires for the check that was not waited for.
    messageHandler!(topic('seq-c', 'result'), final({ hasFailures: true }))
    await vi.advanceTimersByTimeAsync((TIMEOUT_SECONDS + MAX_SCHEDULING_DELAY_SECONDS) * 1000)
    expect(events).toHaveLength(4)
  })

  it('does not count failed attempts that are retried', async () => {
    const runner = new ApiChecksRunner(['seq-a', 'seq-b'], 1)
    const { run, isSettled } = await start(runner)

    messageHandler!(topic('seq-a', 'result'), JSON.stringify({
      result: { hasFailures: true }, testResultId: 'tr-1', resultType: 'ATTEMPT',
    }))
    messageHandler!(topic('seq-a', 'result'), final({ hasFailures: false }))
    await flush()
    expect(isSettled()).toBe(false)

    messageHandler!(topic('seq-b', 'result'), final({ hasFailures: false }))
    await run
    expect(runner.maxFailuresReached).toBe(false)
    expect(events).not.toContain(`${Events.MAX_FAILURES_REACHED}:1`)
  })

  it('does not count cancelled results', async () => {
    const runner = new ApiChecksRunner(['seq-a', 'seq-b'], 1)
    const { run, isSettled } = await start(runner)

    messageHandler!(topic('seq-a', 'result'), final({ hasFailures: true, isCancelled: true }))
    await flush()
    expect(isSettled()).toBe(false)

    messageHandler!(topic('seq-b', 'result'), final({ hasFailures: false }))
    await run
    expect(runner.maxFailuresReached).toBe(false)
  })

  it('does not count degraded checks', async () => {
    const runner = new ApiChecksRunner(['seq-a', 'seq-b'], 1)
    const { run, isSettled } = await start(runner)

    messageHandler!(topic('seq-a', 'result'), final({ hasFailures: false, isDegraded: true }))
    await flush()
    expect(isSettled()).toBe(false)

    messageHandler!(topic('seq-b', 'result'), final({ hasFailures: false }))
    await run
    expect(runner.maxFailuresReached).toBe(false)
  })

  it('counts run errors and timed-out checks as failed', async () => {
    const runner = new ApiChecksRunner(['seq-a', 'seq-b', 'seq-c'], 2)
    const { run } = await start(runner)

    messageHandler!(topic('seq-a', 'error'), JSON.stringify('runner crashed'))
    messageHandler!(topic('seq-b', 'run-start'), JSON.stringify({}))
    await flush()
    await vi.advanceTimersByTimeAsync(TIMEOUT_SECONDS * 1000)
    await run

    expect(runner.maxFailuresReached).toBe(true)
    expect(events).toEqual([
      `${Events.CHECK_FAILED}:seq-a`,
      `${Events.CHECK_FAILED}:seq-b`,
      `${Events.MAX_FAILURES_REACHED}:2`,
      `${Events.RUN_FINISHED}:ts-max`,
    ])
  })

  it('finishes normally when the failure that reaches the limit is the last check', async () => {
    const runner = new ApiChecksRunner(['seq-a', 'seq-b'], 1)
    const { run } = await start(runner)

    messageHandler!(topic('seq-a', 'result'), final({ hasFailures: false }))
    messageHandler!(topic('seq-b', 'result'), final({ hasFailures: true }))
    await run

    expect(runner.maxFailuresReached).toBe(false)
    expect(events).toEqual([
      `${Events.CHECK_SUCCESSFUL}:seq-a`,
      `${Events.CHECK_SUCCESSFUL}:seq-b`,
      `${Events.RUN_FINISHED}:ts-max`,
    ])
  })

  it('does not report a result that was being fetched when the run stopped', async () => {
    const runner = new ApiChecksRunner(['seq-a', 'seq-b', 'seq-c'], 1)
    let resolveLogs!: (value: unknown) => void
    vi.mocked(assets.getLogs).mockReturnValueOnce(new Promise(resolve => {
      resolveLogs = resolve
    }) as any)
    const { run } = await start(runner)

    messageHandler!(topic('seq-a', 'run-start'), JSON.stringify({}))
    await flush()
    // seq-b's failed result waits on its logs while seq-a times out.
    messageHandler!(topic('seq-b', 'result'), final({ hasFailures: true, assets: { logs: 'logs.json' } }))
    await flush()
    expect(assets.getLogs).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(TIMEOUT_SECONDS * 1000)
    await run
    resolveLogs([])
    await flush()

    expect(events).toEqual([
      `${Events.CHECK_FAILED}:seq-a`,
      `${Events.MAX_FAILURES_REACHED}:1`,
      `${Events.RUN_FINISHED}:ts-max`,
    ])
  })

  it('does not report results queued behind the failure that reached the limit', async () => {
    const runner = new ApiChecksRunner(['seq-a', 'seq-b', 'seq-c'], 1)
    const { run } = await start(runner)

    messageHandler!(topic('seq-a', 'error'), JSON.stringify('runner crashed'))
    messageHandler!(topic('seq-b', 'result'), final({ hasFailures: true }))
    messageHandler!(topic('seq-c', 'error'), JSON.stringify('runner crashed'))
    await run
    await flush()

    expect(events).toEqual([
      `${Events.CHECK_FAILED}:seq-a`,
      `${Events.MAX_FAILURES_REACHED}:1`,
      `${Events.RUN_FINISHED}:ts-max`,
    ])
  })

  it.each([0, -1])('treats a limit of %d as no limit', async maxFailures => {
    const runner = new ApiChecksRunner(['seq-a', 'seq-b'], maxFailures)
    const { run, isSettled } = await start(runner)

    messageHandler!(topic('seq-a', 'result'), final({ hasFailures: true }))
    await flush()
    expect(isSettled()).toBe(false)

    messageHandler!(topic('seq-b', 'result'), final({ hasFailures: false }))
    await run
    expect(runner.maxFailuresReached).toBe(false)
  })

  it('waits for every check when no limit is set', async () => {
    const runner = new ApiChecksRunner(['seq-a', 'seq-b'])
    const { run, isSettled } = await start(runner)

    messageHandler!(topic('seq-a', 'result'), final({ hasFailures: true }))
    await flush()
    expect(isSettled()).toBe(false)

    messageHandler!(topic('seq-b', 'result'), final({ hasFailures: true }))
    await run
    expect(runner.maxFailuresReached).toBe(false)
    expect(events).toEqual([
      `${Events.CHECK_SUCCESSFUL}:seq-a`,
      `${Events.CHECK_SUCCESSFUL}:seq-b`,
      `${Events.RUN_FINISHED}:ts-max`,
    ])
  })
})

describe('AbstractCheckRunner — errors of browser checks', () => {
  // Runs one check to its final result and returns the result the reporters get.
  async function finalResult (result: Record<string, unknown>, readScriptErrors = true) {
    const runner = makeRunner()
    runner.readScriptErrors = readScriptErrors
    runner.testSessionId = 'ts-1'
    runner.checks = new Map([['seq-1', { check: {} }]])
    ;(runner as any).setAllTimeouts()
    let reported: any
    runner.on(Events.CHECK_SUCCESSFUL, (_sequenceId, _check, result) => {
      reported = result
    })
    await (runner as any).processMessage('seq-1', 'result', { result, testResultId: 'tr-1', resultType: 'FINAL' })
    return reported
  }

  beforeEach(() => {
    vi.mocked(testSessions.getResult).mockReset().mockResolvedValue({ data: {} } as any)
  })

  it.each([
    ['BROWSER', 'browserCheckResult'],
    ['MULTI_STEP', 'multiStepCheckResult'],
    ['PLAYWRIGHT', 'playwrightCheckResult'],
  ])('reads them from the recorded result of a failed %s check', async (checkType, field) => {
    vi.mocked(testSessions.getResult).mockResolvedValue({ data: { [field]: { errors: ['failed'] } } } as any)
    expect((await finalResult({ checkType, hasFailures: true })).scriptErrors).toEqual(['failed'])
    expect(testSessions.getResult).toHaveBeenCalledWith('ts-1', 'tr-1')
  })

  it('makes no request when no reporter needs them, for other or passed checks, and without a session', async () => {
    await finalResult({ checkType: 'BROWSER', hasFailures: true }, false)
    await finalResult({ checkType: 'API', hasFailures: true })
    await finalResult({ checkType: 'BROWSER', hasFailures: false })
    const runner = makeRunner()
    runner.readScriptErrors = true
    expect(await (runner as any).getScriptErrors('tr-1', 'BROWSER')).toBeUndefined()
    expect(testSessions.getResult).not.toHaveBeenCalled()
  })

  it('reports the check without them when the request fails', async () => {
    vi.mocked(testSessions.getResult).mockRejectedValue(new Error('500'))
    const result = await finalResult({ checkType: 'BROWSER', hasFailures: true })
    expect(result).toMatchObject({ hasFailures: true })
    expect(result.scriptErrors).toBeUndefined()
  })
})
