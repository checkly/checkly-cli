import { Flags } from '@oclif/core'

import { AuthCommand } from '../authCommand.js'
import { CheckTypes } from '../../constants.js'
import { detectCliMode, isPersonAtTerminal } from '../../helpers/cli-mode.js'
import { forceFlag, outputFlag } from '../../helpers/flags.js'
import type { FlagMetadata } from '../../helpers/command-preview.js'
import * as api from '../../rest/api.js'
import type { PaginatedChecks } from '../../rest/checks.js'
import {
  CheckSessionWaitTimeoutError,
  NoMatchingChecksError,
  type CheckSession,
  type CompletedCheckSession,
  type TriggerCheckSessionsRequest,
} from '../../rest/check-sessions.js'
import { formatCheckSessionsRun } from '../../formatters/check-sessions.js'
import type { OutputFormat } from '../../formatters/render.js'

const DEFAULT_TIMEOUT_SECONDS = 600
const COMPLETION_CONCURRENCY = 10
const COUNT_PAGE_SIZE = 100
const COUNT_CONCURRENCY = 5
// Above this many checks, active or not, counting the active ones would take
// too many requests, so the question names the number of all checks instead.
const COUNT_LIMIT = 5_000
// Retired: Checkly still lists these checks, but as a rule no longer runs them.
const RETIRED_CHECK_TYPE = 'AGENTIC'

async function mapWithConcurrency<T, R> (
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIndex = 0

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++
      results[index] = await fn(items[index])
    }
  })

  await Promise.all(workers)
  return results
}

/**
 * How many checks a run without a selection starts, by the rules of the
 * trigger endpoint: every active check, except heartbeats, which wait for
 * pings. A deactivated group deactivates its checks, which the list only
 * reports with the group settings applied. Not `exact` for an account too
 * large to count, where it is the number of all checks.
 */
async function countRunnableChecks (): Promise<{ count: number, exact: boolean }> {
  const getPage = (page: number) => {
    return api.checks.getAllPaginated({ page, limit: COUNT_PAGE_SIZE, applyGroupSettings: true })
  }
  const countRunnable = ({ checks }: PaginatedChecks) => checks.filter(({ activated, checkType }) => {
    return activated && checkType !== CheckTypes.HEARTBEAT && checkType !== RETIRED_CHECK_TYPE
  }).length

  const first = await getPage(1)
  if (first.total > COUNT_LIMIT) {
    return { count: first.total, exact: false }
  }

  const otherPages = Array.from({ length: Math.ceil(first.total / COUNT_PAGE_SIZE) - 1 }, (_, i) => i + 2)
  const counts = await mapWithConcurrency(otherPages, COUNT_CONCURRENCY, async page => {
    return countRunnable(await getPage(page))
  })
  return { count: counts.reduce((sum, count) => sum + count, countRunnable(first)), exact: true }
}

/**
 * Whether to ask before running every check in the account: only when a person
 * or an agent can answer. CI and unattended scripts carry on, because a run
 * without a selection is documented to run everything, for example after a
 * `deploy --no-schedule-on-deploy`, and stopping would break those pipelines.
 */
function canAnswer (): boolean {
  const mode = detectCliMode()
  return mode === 'agent' || (mode === 'interactive' && isPersonAtTerminal())
}

function hasFailed (session: CompletedCheckSession): boolean {
  return ['FAILED', 'TIMED_OUT', 'CANCELLED'].includes(session.status)
}

export default class ChecksRun extends AuthCommand {
  static hidden = false
  static readOnly = false
  static destructive = false
  static idempotent = false
  static description = 'Run deployed checks now using their configured locations and alerting rules.'
    + ' Without --tags or --check-id, runs every active check in the account. Asks first'
    + ' in a terminal and when an agent runs it, but not in CI.'

  static flags = {
    'tags': Flags.string({
      char: 't',
      description: 'Select checks using a comma-separated list of tags.'
        + ' Checks must contain all tags in one --tags filter.'
        + ' Repeat --tags to match any of multiple filters.',
      multiple: true,
    }),
    'check-id': Flags.string({
      description: 'Run specific checks by ID. Accepts comma-separated values and can be repeated.',
      multiple: true,
      delimiter: ',',
    }),
    'refresh-cache': Flags.boolean({
      description: 'Refresh the selected checks cache before running.',
      default: false,
    }),
    'timeout': Flags.integer({
      description: 'A timeout (in seconds) to wait for all check sessions to complete.',
      default: DEFAULT_TIMEOUT_SECONDS,
    }),
    'detach': Flags.boolean({
      char: 'd',
      description: 'Start the check sessions and exit without waiting for results.',
      default: false,
    }),
    'fail-on-no-matching': Flags.boolean({
      description: 'Exit with a failing status code when there are no matching checks. Enabled by default.',
      default: true,
      allowNo: true,
    }),
    'force': forceFlag(),
    'output': outputFlag({ default: 'table' }),
  }

  async run (): Promise<void> {
    const { flags, metadata } = await this.parse(ChecksRun)
    this.style.outputFormat = flags.output

    if (flags.timeout < 1) {
      this.error('--timeout must be an integer greater than 0.')
    }

    const request: TriggerCheckSessionsRequest = {
      refreshCache: flags['refresh-cache'],
    }
    if (flags.tags || flags['check-id']) {
      request.target = {
        matchTags: flags.tags?.map(tags => tags.split(',')),
        checkId: flags['check-id'],
      }
    }

    if (request.target === undefined && !flags.force && canAnswer()) {
      await this.confirmRunningEverything(flags, metadata.flags)
    }

    let watching = false
    try {
      const response = await api.checkSessions.trigger(request)
      let sessions: CheckSession[] = response.sessions

      if (!flags.detach) {
        const deadlineAt = Date.now() + flags.timeout * 1_000
        const showAction = flags.output === 'table'
        let completedCount = 0

        if (showAction) {
          watching = true
          this.style.actionStart('Waiting for check sessions to complete...')
        }

        sessions = await mapWithConcurrency(response.sessions, COMPLETION_CONCURRENCY, async session => {
          const completed = await api.checkSessions.pollUntilComplete(session.checkSessionId, deadlineAt)
          completedCount++
          if (showAction) {
            this.style.actionStatus(`${completedCount}/${response.sessions.length}`)
          }
          return completed
        })

        if (showAction) {
          this.style.actionSuccess()
          watching = false
        }

        if ((sessions as CompletedCheckSession[]).some(hasFailed)) {
          process.exitCode = 1
        }
      }

      if (flags.output === 'json') {
        this.log(JSON.stringify({ sessions }, null, 2))
        return
      }

      const format: OutputFormat = flags.output === 'md' ? 'md' : 'terminal'
      this.log(formatCheckSessionsRun(sessions, format, { detached: flags.detach }))
    } catch (err: any) {
      if (watching) {
        this.style.actionFailure()
      }

      if (err instanceof NoMatchingChecksError) {
        if (flags.output === 'json') {
          this.log(JSON.stringify({ sessions: [] }, null, 2))
        } else {
          // A notice, not a result: nothing ran. The exit code says whether
          // it fails the command.
          this.logToStderr('No matching checks were found.')
        }
        if (flags['fail-on-no-matching']) {
          process.exitCode = 1
        }
        return
      }

      if (err instanceof CheckSessionWaitTimeoutError) {
        this.style.longError(
          'Timed out waiting for check sessions.',
          `The check sessions are still running in Checkly. Increase --timeout or use --detach to exit after scheduling.`,
        )
        process.exitCode = 1
        return
      }

      this.style.longError('Failed to run checks.', err)
      process.exitCode = 1
    }
  }

  private async confirmRunningEverything (
    flags: Record<string, unknown>,
    flagMetadata: FlagMetadata,
  ): Promise<void> {
    let counted: Awaited<ReturnType<typeof countRunnableChecks>>
    try {
      counted = await countRunnableChecks()
    } catch (err: any) {
      this.style.longError(
        'Could not count the checks to confirm the run. Nothing was started. Select checks with --tags or --check-id,'
        + ' or run all of them without a confirmation with --force.',
        err,
      )
      return this.exit(1)
    }

    // Nothing to approve. The trigger reports that no checks match.
    const { count, exact } = counted
    if (count === 0) {
      return
    }

    let checks = count === 1 ? '1 active check' : `all ${count} active checks`
    if (!exact) {
      checks = `every active check (out of ${count} checks)`
    }
    await this.confirmOrAbort({
      command: 'checks run',
      description: 'Run every active check in the account. To run only some, select them with --tags or --check-id',
      changes: [
        `Run ${checks} in account "${this.account.name}" now`,
        'Count towards your usage, update check health and send alerts, like scheduled runs',
      ],
      flags,
      flagMetadata,
      classification: {
        readOnly: ChecksRun.readOnly,
        destructive: ChecksRun.destructive,
        idempotent: ChecksRun.idempotent,
      },
      question: `Run ${checks}?`,
    }, { force: false })
  }
}
