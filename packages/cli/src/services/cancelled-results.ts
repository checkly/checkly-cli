import { printLnErr } from '../reporters/util.js'
import { Events } from './abstract-check-runner.js'

type CancelledResultEmitter = {
  on(event: Events, listener: (...args: any[]) => void): unknown
}

/**
 * Fails the command when a check ends cancelled without the user stopping the
 * run. Checkly reports a check it could not run that way, with `hasFailures`
 * false, and so does a session somebody cancelled in the web app: either way
 * the check has no result, and a pipeline must not take the run for a pass.
 *
 * After Ctrl+C the cancelled results are what the user asked for, so they leave
 * the exit code alone.
 *
 * Register it after the reporters, so its explanation follows their summary.
 */
export function registerCancelledResultHandler (runner: CancelledResultEmitter) {
  let stoppedByUser = false
  let numCancelled = 0
  const reasons = new Set<string>()

  runner.on(Events.CANCEL, () => {
    stoppedByUser = true
  })

  runner.on(Events.CHECK_SUCCESSFUL, (_sequenceId, _check, result) => {
    if (!result?.isCancelled || stoppedByUser) {
      return
    }
    process.exitCode = 1
    numCancelled++
    if (typeof result.scheduleError === 'string' && result.scheduleError.trim()) {
      reasons.add(result.scheduleError.trim())
    }
  })

  runner.on(Events.RUN_FINISHED, () => {
    if (numCancelled === 0) {
      return
    }
    printLnErr(
      `${numCancelled === 1 ? '1 check was' : `${numCancelled} checks were`} cancelled or could not run in Checkly.`
      + ' Without a result the run does not count as passed, so the exit code is 1.',
    )
    for (const reason of reasons) {
      printLnErr(`Reason: ${reason}`)
    }
  })
}
