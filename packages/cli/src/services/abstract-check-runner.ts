import { assets, testSessions } from '../rest/api.js'
import { SocketClient } from './socket-client.js'
import PQueue from 'p-queue'
import * as uuid from 'uuid'
import { EventEmitter } from 'node:events'
import type { MqttClient } from 'mqtt'
import type { Region } from '../index.js'
import {
  TestResultsShortLinks,
  TestSessionSchedulingFailedError,
  TestSessionSchedulingOperation,
} from '../rest/test-sessions.js'
import type { CheckResult } from '../rest/check-results.js'
import { PlaywrightCheck } from '../constructs/index.js'
import { noteCliError } from './error-reporting/report.js'

// eslint-disable-next-line no-restricted-syntax
export enum Events {
  CHECK_REGISTERED = 'CHECK_REGISTERED',
  CHECK_INPROGRESS = 'CHECK_INPROGRESS',
  CHECK_ATTEMPT_RESULT = 'CHECK_ATTEMPT_RESULT',
  CHECK_FAILED = 'CHECK_FAILED',
  CHECK_SUCCESSFUL = 'CHECK_SUCCESSFUL',
  CHECK_FINISHED = 'CHECK_FINISHED',
  RUN_STARTED = 'RUN_STARTED',
  RUN_FINISHED = 'RUN_FINISHED',
  ERROR = 'ERROR',
  MAX_SCHEDULING_DELAY_EXCEEDED = 'MAX_SCHEDULING_DELAY_EXCEEDED',
  STREAM_LOGS = 'STREAM_LOGS',
  CANCEL = 'CANCEL',
  DETACH = 'DETACH',
  MAX_FAILURES_REACHED = 'MAX_FAILURES_REACHED',
}

export type PrivateRunLocation = {
  type: 'PRIVATE'
  id: string
  slugName: string
}
export type PublicRunLocation = {
  type: 'PUBLIC'
  region: keyof Region
}
export type RunLocation = PublicRunLocation | PrivateRunLocation

export type CheckRunId = string
export type SequenceId = string

// Optional details emitted with CHECK_FAILED alongside the error message.
export type CheckFailure = {
  // The CLI stopped waiting for a result; the check may still have passed in Checkly.
  timedOut?: boolean
}

/** Whether checks of this type run a script, and report its errors rather than assertions. */
export function isScriptedCheckType (checkType: string): boolean {
  return ['BROWSER', 'MULTI_STEP', 'PLAYWRIGHT'].includes(checkType)
}

export const DEFAULT_CHECK_RUN_TIMEOUT_SECONDS = 600
export const DEFAULT_PLAYWRIGHT_CHECK_RUN_TIMEOUT_SECONDS = 1200

const DEFAULT_SCHEDULING_DELAY_EXCEEDED_MS = 20000

// The backend staggers large sessions with SQS DelaySeconds and widens its
// batches so no check is ever delayed beyond SQS's 15-minute ceiling. Until a
// check's run-start message arrives, its timer must allow for that worst-case
// queue delay on top of the execution timeout — otherwise the timer expires
// for checks the server has not started yet. Once the check starts, the timer
// is re-armed to the plain execution timeout.
//
// The 900s ceiling is a backend contract (the dispatch stagger is capped at
// SQS's DelaySeconds maximum; RED-814 records where the backend enforces
// it). If the backend's stagger ceiling ever changes, this constant must
// follow.
export const MAX_SCHEDULING_DELAY_SECONDS = 900

function schedulingFailedError (operation: TestSessionSchedulingOperation): TestSessionSchedulingFailedError {
  return new TestSessionSchedulingFailedError(
    operation.error?.message ?? 'The test session could not be scheduled.',
    { code: operation.error?.code },
  )
}

export default abstract class AbstractCheckRunner extends EventEmitter {
  checks: Map<SequenceId, { check: any }>
  testSessionId?: string
  // If there's an error in the backend and no check result is sent, the check run could block indefinitely.
  // To avoid this case, we set a per-check timeout.
  timeouts: Map<SequenceId, NodeJS.Timeout>
  schedulingDelayExceededTimeout?: NodeJS.Timeout
  accountId: string
  timeout: number
  verbose: boolean
  protected detach: boolean
  queue: PQueue
  // Read the errors of failed browser checks for the reporters (`result.scriptErrors`).
  // Off by default: it takes a request for each of them, and only the json reporter needs it.
  readScriptErrors = false
  // Stop waiting for the remaining checks once this many checks have failed.
  readonly maxFailures?: number
  // Set when the run stopped at its max failures limit.
  private _maxFailuresReached = false
  // Set when the run stopped or ended; results that arrive afterwards are dropped.
  private stopped = false
  // Rejects the run with an error thrown while processing a result, e.g. by a
  // reporter. Nothing awaits the queued tasks, so without it such an error
  // would end the process as an unhandled rejection.
  private failProcessing?: (err: unknown) => void

  constructor (
    accountId: string,
    timeout: number,
    verbose: boolean,
    detach: boolean = false,
    maxFailures?: number,
  ) {
    super()
    this.checks = new Map()
    this.timeouts = new Map()
    this.queue = new PQueue({ autoStart: false, concurrency: 1 })
    this.timeout = timeout
    this.verbose = verbose
    this.accountId = accountId
    this.detach = detach
    this.maxFailures = maxFailures
  }

  get maxFailuresReached (): boolean {
    return this._maxFailuresReached
  }

  abstract scheduleChecks (checkRunSuiteId: string): Promise<{
    testSessionId?: string
    /** Present when the run was dispatched asynchronously (POST /v1/test-sessions/run). */
    schedulingId?: string
    checks: Array<{ check: any, sequenceId: SequenceId }>
  }>

  async run () {
    let socketClient = null
    let sigintHandler: (() => void) | null = null
    let previousSigintListeners: Array<(...args: any[]) => void> = []
    // Puts back the SIGINT listeners that were in place before the run.
    const restoreSigintListeners = () => {
      if (!sigintHandler) {
        return
      }
      process.off('SIGINT', sigintHandler)
      sigintHandler = null
      for (const listener of previousSigintListeners) {
        process.on('SIGINT', listener)
      }
      previousSigintListeners = []
    }
    const schedulingWatchAbort = new AbortController()
    try {
      const checkRunSuiteId = uuid.v4()

      if (this.detach) {
        const { testSessionId, schedulingId, checks } = await this.scheduleChecks(checkRunSuiteId)
        this.testSessionId = testSessionId
        this.checks = new Map(
          checks.map(({ check, sequenceId }) => [sequenceId, { check }]),
        )
        // Dispatch happens in the background after the 202: confirm it
        // succeeded (a matter of seconds) before detaching, so a dispatch
        // failure still exits non-zero like the old synchronous endpoint did.
        await this.assertSchedulingSucceeded(schedulingId)
        this.emit(Events.RUN_STARTED, checks, testSessionId)
        this.emit(Events.DETACH)
        return
      }

      const processingFailed = new Promise<never>((_, reject) => {
        this.failProcessing = err => {
          if (this.stopped) {
            // Nothing awaits the run any more, so the command never prints
            // this error; note it so a CLI bug in it is still reported.
            noteCliError(err)
            return
          }
          this.stop()
          reject(err)
        }
      })
      // Observed by the race below; keeps a failure before it from becoming an unhandled rejection.
      processingFailed.catch(() => {})

      socketClient = await SocketClient.connect()

      // Configure the socket listener and allChecksFinished listener before starting checks to avoid race conditions
      await this.configureResultListener(checkRunSuiteId, socketClient)

      const { testSessionId, schedulingId, checks } = await this.scheduleChecks(checkRunSuiteId)
      this.testSessionId = testSessionId
      this.checks = new Map(
        checks.map(({ check, sequenceId }) => [sequenceId, { check }]),
      )
      let lastSigintAt = 0
      let hasCancelled = false

      // Remove pre-existing SIGINT listeners (e.g. from `when-exit`, a transitive
      // dependency via conf → atomically) that would re-raise the signal and
      // terminate the process — especially on Windows where process.kill(pid, 'SIGINT')
      // is a hard kill. `restoreSigintListeners` puts them back.
      previousSigintListeners = process.rawListeners('SIGINT') as Array<(...args: any[]) => void>
      process.removeAllListeners('SIGINT')

      sigintHandler = () => {
        const now = Date.now()
        // Ignore duplicate SIGINTs within 100ms — some terminals/shells deliver
        // two signals for one Ctrl+C.
        if (now - lastSigintAt < 100) {
          return
        }
        lastSigintAt = now

        if (hasCancelled) {
          // Second Ctrl+C: re-raise SIGINT to the listeners from before the run
          // (or Node's default), so they get to clean up. On Windows this
          // terminates the process immediately, without running any handlers.
          restoreSigintListeners()
          process.kill(process.pid, 'SIGINT')
        } else {
          hasCancelled = true
          this.emit(Events.CANCEL, testSessionId)
        }
      }

      process.on('SIGINT', sigintHandler)

      // `processMessage()` assumes that `this.timeouts` always has an entry for non-timed-out checks.
      // To ensure that this is the case, we call `setAllTimeouts()` before `queue.start()`.
      // Otherwise, we risk a race condition where check results are received before the timeout is set.
      // This would cause `processMessage()` to mistakenly skip check results and consider the checks timed-out.
      this.setAllTimeouts()
      // Add timeout to fire an event after DEFAULT_SCHEDULING_DELAY_EXCEEDED_MS to let reporters know it's time
      // to display a hint messages if some checks are still being scheduled.
      this.startSchedulingDelayTimeout()
      // `allChecksFinished` should be started before processing check results in `queue.start()`.
      // Otherwise, there could be a race condition causing check results to be missed by `allChecksFinished()`.
      const allChecksFinished = this.allChecksFinished()
      const maxFailuresReached = this.maxFailuresReachedOrNever()
      // The server dispatches the check runs in the background after the 202;
      // watch the scheduling operation so a dispatch failure fails the run
      // immediately with the real error instead of waiting out the per-check
      // result timeouts. The promise only ever rejects (successful dispatch
      // means results keep arriving over MQTT), so the race stays decided by
      // allChecksFinished in the happy path.
      const schedulingFailed = this.watchScheduling(schedulingId, schedulingWatchAbort.signal)
      // Defensive: keep the promise permanently handled so its rejection can
      // never become a global unhandled rejection if a future refactor inserts
      // an await (or a throwing emit) before the race below observes it.
      schedulingFailed.catch(() => {})
      /// / Need to structure the checks depending on how it went
      this.emit(Events.RUN_STARTED, checks, testSessionId)
      // Start the queue after the test session run rest call is completed to avoid race conditions
      this.queue.start()

      await Promise.race([allChecksFinished, maxFailuresReached, schedulingFailed, processingFailed])
      if (this.maxFailuresReached) {
        this.emit(Events.MAX_FAILURES_REACHED, this.maxFailures)
      }
      this.emit(Events.RUN_FINISHED, testSessionId)
    } catch (err) {
      // Commands print this error and exit without throwing it, so a CLI bug
      // in it is noted here to be reported when the command ends.
      noteCliError(err)
      this.emit(Events.ERROR, err)
    } finally {
      // Also clears the scheduling-delay timer, which would otherwise keep
      // the process alive and fire after the run has finished.
      this.stop()
      // Stop any in-flight scheduling long-poll so it doesn't hold the
      // process open after the run has settled.
      schedulingWatchAbort.abort()
      restoreSigintListeners()
      if (socketClient) {
        await socketClient.endAsync()
      }
    }
  }

  /**
   * Watches the run's scheduling operation and rejects with
   * {@link TestSessionSchedulingFailedError} if the background dispatch fails.
   * Never resolves: on successful dispatch the results keep streaming over
   * MQTT and there is nothing to report. Watching is best-effort — polling
   * errors (abort, network issues) never fail the run.
   */
  private watchScheduling (schedulingId: string | undefined, signal: AbortSignal): Promise<never> {
    return new Promise<never>((_, reject) => {
      if (!schedulingId) {
        return
      }
      testSessions.pollSchedulingUntilComplete(schedulingId, { signal })
        .then(operation => {
          if (operation.status === 'FAILED') {
            reject(schedulingFailedError(operation))
          }
        })
        .catch(() => {
          // Best-effort: only a definitive FAILED operation may fail the run.
        })
    })
  }

  /**
   * Detach-mode counterpart of {@link watchScheduling}: waits for the
   * scheduling operation to finish and throws if dispatch failed. Polling
   * errors are swallowed (best-effort), matching the watch.
   */
  private async assertSchedulingSucceeded (schedulingId: string | undefined): Promise<void> {
    if (!schedulingId) {
      return
    }
    let operation
    try {
      operation = await testSessions.pollSchedulingUntilComplete(schedulingId)
    } catch {
      // Best-effort: only a definitive FAILED operation may fail the run.
      return
    }
    if (operation.status === 'FAILED') {
      throw schedulingFailedError(operation)
    }
  }

  private async configureResultListener (checkRunSuiteId: string, socketClient: MqttClient): Promise<void> {
    socketClient.on('message', (topic: string, rawMessage: string | Buffer) => {
      try {
        const message = JSON.parse(rawMessage.toString('utf8'))
        const topicComponents = topic.split('/')
        const sequenceId = topicComponents[4]
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const checkRunId = topicComponents[5]
        const subtopic = topicComponents[6]

        this.queue.add(() => this.processMessage(sequenceId, subtopic, message))
          .catch(err => this.failProcessing?.(err))
      } catch (err) {
        this.failProcessing?.(err)
      }
    })
    await socketClient.subscribeAsync(`account/${this.accountId}/ad-hoc-check-results/${checkRunSuiteId}/+/+/+`)
  }

  private async processMessage (sequenceId: SequenceId, subtopic: string, message: any) {
    if (!sequenceId) {
      // There should always be a sequenceId, but let's have an early return to make forwards-compatibility easier.
      return
    }

    if (!this.timeouts.has(sequenceId)) {
      // The check has already timed out (or the run stopped at its max failures limit, which clears every
      // timeout). We return early to avoid reporting a duplicate or late result.
      return
    }

    if (!this.checks.get(sequenceId)) {
      return
    }

    const { check } = this.checks.get(sequenceId)!
    if (subtopic === 'run-start') {
      // The check is executing now: drop the scheduling-delay headroom and
      // give this attempt a full execution timeout.
      this.resetTimeout(sequenceId, check)
      this.emit(Events.CHECK_INPROGRESS, check, sequenceId)
    } else if (subtopic === 'result') {
      const { result, testResultId, resultType } = message
      if (resultType === 'FINAL') {
        // Claim the check before awaiting. The timeout timer runs outside this
        // queue, so it could otherwise fire while we fetch logs or snapshots and
        // report the check a second time, which also lets `allChecksFinished()`
        // resolve while other checks are still running.
        this.disableTimeout(sequenceId)
        let links
        try {
          await this.processCheckResult(result)
          if (testResultId && result.hasFailures) {
            const [shortLinks, scriptErrors] = await Promise.all([
              this.getShortLinks(testResultId),
              this.getScriptErrors(testResultId, result.checkType),
            ])
            links = shortLinks
            result.scriptErrors = scriptErrors
          }
        } catch (err: any) {
          if (this.stopped) {
            // The run stopped while this result was being fetched.
            return
          }
          // Fail loudly, unlike for an ATTEMPT: for the final result this also
          // covers pulling snapshots with --update-snapshots, which must not be
          // skipped silently.
          this.emit(Events.CHECK_FAILED, sequenceId, check,
            `Failed to process the check result: ${err?.message ?? err}`)
          this.emit(Events.CHECK_FINISHED, check)
          return
        }
        if (this.stopped) {
          // The run stopped while this result was being fetched.
          return
        }
        // Emitted outside the try: an exception from a listener is a reporter
        // bug, not a failure of the check, and must not report it a second time.
        this.emit(Events.CHECK_SUCCESSFUL, sequenceId, check, result, testResultId, links)
        this.emit(Events.CHECK_FINISHED, check)
      } else if (resultType === 'ATTEMPT') {
        // The backend publishes ATTEMPT when it has decided to retry, so the
        // check is alive: restart its timeout instead of counting the whole
        // retry sequence against a single timeout. Restart it before awaiting,
        // so the old deadline cannot expire while we fetch this attempt's logs.
        // The retry is scheduled after the ATTEMPT is published and can still
        // fail to start; the restarted timeout is what ends the wait in that case.
        this.resetTimeout(sequenceId, check)
        try {
          await this.processCheckResult(result)
        } catch {
          // Logs are a nice-to-have for an intermediate attempt; the FINAL
          // result decides the outcome. Report the attempt without them.
        }
        const links = testResultId && result.hasFailures && await this.getShortLinks(testResultId)
        if (!this.timeouts.has(sequenceId)) {
          // The check timed out (or finished) while we were fetching; it has
          // already been reported as terminal, so don't report an attempt after it.
          return
        }
        this.emit(Events.CHECK_ATTEMPT_RESULT, sequenceId, check, result, links)
      }
    } else if (subtopic === 'error') {
      this.disableTimeout(sequenceId)
      this.emit(Events.CHECK_FAILED, sequenceId, check, message)
      this.emit(Events.CHECK_FINISHED, check)
    } else if (subtopic === 'stream-logs') {
      const { logs } = message
      this.emit(Events.STREAM_LOGS, check, sequenceId, logs)
    }
  }

  async processCheckResult (result: any) {
    if (result.assets && (this.verbose || result.hasFailures)) {
      result.logs = await assets.getLogs(result.assets)
      result.checkRunData = await assets.getCheckRunData(result.assets)
    }
  }

  private allChecksFinished (): Promise<void> {
    let finishedCheckCount = 0
    const numChecks = this.checks.size
    if (numChecks === 0) {
      return Promise.resolve()
    }
    return new Promise(resolve => {
      this.on(Events.CHECK_FINISHED, () => {
        finishedCheckCount++
        if (finishedCheckCount === numChecks) resolve()
      })
    })
  }

  /**
   * Resolves once `maxFailures` checks have failed while other checks are
   * still unfinished; never resolves otherwise (including when the failure
   * that reaches the limit is the last check, which finishes the run
   * normally). A failure is a check's final outcome: failed retry attempts
   * and cancelled results do not count, so a check that passes on retry never
   * stops the run.
   *
   * The stop happens synchronously in the CHECK_FINISHED listener, which every
   * terminal path emits right after the outcome event. Stopping before the
   * promise resolves keeps any result processed in the meantime from being
   * reported.
   */
  private maxFailuresReachedOrNever (): Promise<void> {
    const maxFailures = this.maxFailures
    if (!maxFailures || maxFailures < 1) {
      return new Promise(() => {})
    }
    const numChecks = this.checks.size
    let numFailed = 0
    let numFinished = 0
    return new Promise(resolve => {
      this.on(Events.CHECK_SUCCESSFUL, (_sequenceId: SequenceId, _check: any, result: any) => {
        // Matches how reporters classify results: a cancelled result is not a failure.
        if (result?.hasFailures && !result.isCancelled) numFailed++
      })
      this.on(Events.CHECK_FAILED, () => {
        numFailed++
      })
      this.on(Events.CHECK_FINISHED, () => {
        numFinished++
        if (this._maxFailuresReached || numFailed < maxFailures || numFinished === numChecks) {
          return
        }
        this._maxFailuresReached = true
        this.stop()
        resolve()
      })
    })
  }

  private setAllTimeouts () {
    // Pre-start timers carry scheduling-delay headroom: a check at the tail
    // of a large staggered session may legitimately sit in a delay slot for
    // up to MAX_SCHEDULING_DELAY_SECONDS before it runs. The timer is
    // re-armed to the plain execution timeout when run-start arrives (see
    // processMessage).
    Array.from(this.checks.entries()).forEach(([sequenceId, { check }]) =>
      this.armTimeout(sequenceId, check, { started: false }))
  }

  /**
   * Restart the result timeout for a check that is still running, without
   * the scheduling-delay headroom. Called when the run starts and on every
   * retry attempt. The timeout guards against a
   * result that never arrives, not against a long but progressing retry
   * sequence; the backend caps retries by count and cumulative time, so the
   * total wait stays bounded. Only call this while the check is not terminal.
   */
  private resetTimeout (sequenceId: SequenceId, check: any) {
    this.disableTimeout(sequenceId)
    this.armTimeout(sequenceId, check, { started: true })
  }

  private armTimeout (sequenceId: SequenceId, check: any, { started }: { started: boolean }) {
    const executionTimeout = (check instanceof PlaywrightCheck && this.timeout === DEFAULT_CHECK_RUN_TIMEOUT_SECONDS)
      ? DEFAULT_PLAYWRIGHT_CHECK_RUN_TIMEOUT_SECONDS
      : this.timeout
    const checkTimeout = started ? executionTimeout : executionTimeout + MAX_SCHEDULING_DELAY_SECONDS
    this.timeouts.set(sequenceId, setTimeout(this.failingRun(() => {
      this.timeouts.delete(sequenceId)
      let errorMessage = started
        ? `Reached timeout of ${checkTimeout} seconds waiting for check result.`
        : `Check did not start within ${checkTimeout} seconds (execution timeout plus the maximum scheduling delay).`
      // A running Playwright check can legitimately take longer, so point the
      // user to the --timeout flag. A check that never started is a
      // Checkly-side problem whatever its type or --timeout, and so is a
      // check that ran past the default timeout: Checkly should always report
      // a result within 240s of a check starting. Point the user to the
      // status page and support email in those cases.
      if (started && check instanceof PlaywrightCheck) {
        errorMessage += ' Use a custom timeout with --timeout'
      } else if (!started || this.timeout === DEFAULT_CHECK_RUN_TIMEOUT_SECONDS) {
        errorMessage += ' Checkly may be experiencing problems. Please check https://is.checkly.online or reach out to support@checklyhq.com.'
      }
      this.emit(Events.CHECK_FAILED, sequenceId, check, errorMessage, { timedOut: true })
      this.emit(Events.CHECK_FINISHED, check)
    }), checkTimeout * 1000))
  }

  /** Drops every pending timer and queued result: nothing more is reported. */
  private stop () {
    this.stopped = true
    this.disableAllTimeouts()
    this.queue.clear()
  }

  private disableAllTimeouts () {
    if (!this.checks) {
      return
    }
    Array.from(this.checks.entries()).forEach(([checkRunId]) => this.disableTimeout(checkRunId))

    if (this.schedulingDelayExceededTimeout) {
      clearTimeout(this.schedulingDelayExceededTimeout)
      this.schedulingDelayExceededTimeout = undefined
    }
  }

  private startSchedulingDelayTimeout () {
    let scheduledCheckCount = 0
    const numChecks = this.checks.size
    if (numChecks === 0) {
      return
    }
    this.schedulingDelayExceededTimeout = setTimeout(
      this.failingRun(() => {
        this.emit(Events.MAX_SCHEDULING_DELAY_EXCEEDED)
        this.schedulingDelayExceededTimeout = undefined
      }),
      DEFAULT_SCHEDULING_DELAY_EXCEEDED_MS,
    )
    this.on(Events.CHECK_INPROGRESS, () => {
      scheduledCheckCount++
      if (scheduledCheckCount === numChecks) clearTimeout(this.schedulingDelayExceededTimeout)
    })
  }

  /**
   * `fn` for a timer: an error it throws, e.g. from a reporter listening to
   * the events it emits, fails the run instead of ending the process as an
   * uncaught exception.
   */
  private failingRun (fn: () => void): () => void {
    return () => {
      try {
        fn()
      } catch (err) {
        this.failProcessing?.(err)
      }
    }
  }

  private disableTimeout (timeoutKey: string) {
    const timeout = this.timeouts.get(timeoutKey)
    clearTimeout(timeout)
    this.timeouts.delete(timeoutKey)
  }

  /**
   * The errors a browser, multistep or Playwright check failed with. Only the
   * recorded result holds them: the message this result arrived in leaves them
   * out because they can be too big for it.
   */
  private async getScriptErrors (testResultId: string, checkType: string): Promise<unknown[] | undefined> {
    if (!this.readScriptErrors || !this.testSessionId || !isScriptedCheckType(checkType)) {
      return
    }
    try {
      const { data } = await testSessions.getResult(this.testSessionId, testResultId)
      const { browserCheckResult, multiStepCheckResult, playwrightCheckResult } =
        data as CheckResult & { playwrightCheckResult?: { errors?: unknown } | null }
      const errors: unknown = (browserCheckResult ?? multiStepCheckResult ?? playwrightCheckResult)?.errors
      return Array.isArray(errors) ? errors : undefined
    } catch {
      // No-op: the report says that it has no reason.
    }
  }

  private async getShortLinks (testResultId: string): Promise<TestResultsShortLinks | undefined> {
    try {
      if (!this.testSessionId) {
        return
      }
      const { data: links } = await testSessions.getResultShortLinks(this.testSessionId, testResultId)
      return links
    } catch {
      // No-op
    }
  }
}
