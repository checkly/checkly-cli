import { Flags } from '@oclif/core'

import * as api from '../rest/api.js'
import { AuthCommand } from './authCommand.js'
import { loadChecklyConfig } from '../services/checkly-config-loader.js'
import { InvalidConfigError } from '../services/config-diagnostics.js'
import { splitConfigFilePath, getEnvs, getGitInformation, getCiInformation } from '../services/util.js'
import type { Region } from '../index.js'
import TriggerRunner from '../services/trigger-runner.js'
import {
  RunLocation,
  Events,
  PrivateRunLocation,
  SequenceId,
  CheckFailure,
  DEFAULT_CHECK_RUN_TIMEOUT_SECONDS,
  MAX_SCHEDULING_DELAY_SECONDS,
} from '../services/abstract-check-runner.js'
import config from '../services/config.js'
import { createReporters, ReporterType } from '../reporters/reporter.js'
import { printLnErr } from '../reporters/util.js'
import { NoMatchingChecksError, TestResultsShortLinks } from '../rest/test-sessions.js'
import { Session, RetryStrategyBuilder } from '../constructs/index.js'
import { DEFAULT_REGION } from '../helpers/constants.js'
import {
  prepareMaxFailures, prepareReportersTypes, rejectRetiredRunLocation, validateDetachReporterTypes,
} from '../helpers/test-helper.js'
import { registerCancelledResultHandler } from '../services/cancelled-results.js'
import { cancelTestSessionBestEffort, registerTestSessionCancelHandler } from '../services/test-session-cancel.js'

const MAX_RETRIES = 3

export default class Trigger extends AuthCommand {
  static coreCommand = true
  static hidden = false
  static idempotent = true
  static description = 'Trigger your existing checks on Checkly.'
  static flags = {
    'location': Flags.string({
      char: 'l',
      description: 'The location to run the checks at.',
    }),
    'private-location': Flags.string({
      description: 'The private location to run checks at.',
      exclusive: ['location'],
    }),
    'tags': Flags.string({
      char: 't',
      description: 'Filter the checks to be run using a comma separated list of tags.'
        + ' Checks will only be run if they contain all of the specified tags.'
        + ' Multiple --tags flags can be passed, in which case checks will be run if they match any of the --tags filters.'
        + ' F.ex. `--tags production,webapp --tags production,backend` will run checks with tags (production AND webapp) OR (production AND backend).',
      multiple: true,
      required: false,
    }),
    'check-id': Flags.string({
      description: 'Trigger specific checks by ID.'
        + ' Accepts a comma separated list and can be passed multiple times.'
        + ' Can be combined with --tags to further filter the matching checks.',
      multiple: true,
      delimiter: ',',
      required: false,
    }),
    'config': Flags.string({
      char: 'c',
      description: 'The Checkly CLI config filename.',
    }),
    'timeout': Flags.integer({
      default: DEFAULT_CHECK_RUN_TIMEOUT_SECONDS,
      description: 'A timeout (in seconds) to wait for each check to make progress once it starts running: report a retry attempt or its result. '
        + `Checks that have not started yet get up to ${MAX_SCHEDULING_DELAY_SECONDS} additional seconds for server-side scheduling.`,
    }),
    'verbose': Flags.boolean({
      char: 'v',
      description: 'Always show the full logs of the checks.',
      allowNo: true,
    }),
    'fail-on-no-matching': Flags.boolean({
      description: 'Exit with a failing status code when there are no matching tests. Enabled by default.',
      default: true,
      allowNo: true,
    }),
    'reporter': Flags.string({
      char: 'r',
      description: 'A list of custom reporters for the test output.',
      options: ['list', 'dot', 'ci', 'github', 'json'],
      multiple: true,
      delimiter: ',',
    }),
    'env': Flags.string({
      char: 'e',
      description: 'Env vars to be passed to the check run.',
      exclusive: ['env-file'],
      multiple: true,
      default: [],
    }),
    'env-file': Flags.string({
      description: 'dotenv file path to be passed. For example --env-file="./.env"',
      exclusive: ['env'],
    }),
    'record': Flags.boolean({
      description: '[default: true] Record check results in Checkly as a test session with full logs, traces and videos.',
      default: true,
      allowNo: true,
    }),
    'test-session-name': Flags.string({
      char: 'n',
      description: 'A name to use when storing results in Checkly.',
    }),
    'retries': Flags.integer({
      description: `[default: 0, max: ${MAX_RETRIES}] How many times to retry a check run.`,
    }),
    'refresh-cache': Flags.boolean({
      description: 'Force a fresh install of dependencies and update the cached version.',
      default: false,
    }),
    'detach': Flags.boolean({
      char: 'd',
      description: 'Start checks in the cloud and exit after printing the test session ID.',
      default: false,
    }),
    'max-failures': Flags.integer({
      description: 'Stop waiting for the remaining checks once this many checks have failed, and exit with an error.'
        + ' Overrides cli.maxFailures in the Checkly config.',
      min: 1,
      exclusive: ['detach'],
    }),
  }

  async run (): Promise<void> {
    const { flags } = await this.parse(Trigger)
    const {
      location: runLocation,
      'private-location': privateRunLocation,
      config: configFilename,
      tags: targetTags,
      'check-id': targetCheckIds,
      timeout,
      verbose: verboseFlag,
      'fail-on-no-matching': failOnNoMatching,
      record: shouldRecord,
      reporter: reporterFlag,
      env,
      'env-file': envFile,
      'test-session-name': testSessionName,
      retries,
      'refresh-cache': refreshCache,
      'detach': detach,
      'max-failures': maxFailuresFlag,
    } = flags
    const envVars = await getEnvs(envFile, env)
    const { configDirectory, configFilenames } = splitConfigFilePath(configFilename)

    let checklyConfig
    try {
      const { config, diagnostics: configDiagnostics } = await loadChecklyConfig(configDirectory, configFilenames)
      checklyConfig = config
      this.style.diagnostics(configDiagnostics)
    } catch (err) {
      // Trigger works without a project, so config-load failures are
      // tolerated - except an invalid config, which should be fixed rather
      // than silently ignored.
      if (err instanceof InvalidConfigError) {
        throw err
      }
    }
    const location = await this.prepareRunLocation(checklyConfig?.cli, {
      runLocation: runLocation as keyof Region,
      privateRunLocation,
    })
    const verbose = this.prepareVerboseFlag(verboseFlag, checklyConfig?.cli?.verbose)
    const reporterTypes = prepareReportersTypes(reporterFlag as ReporterType[], checklyConfig?.cli?.reporters)
    if (detach) {
      validateDetachReporterTypes(reporterTypes)
    }
    const { maxFailures } = prepareMaxFailures(maxFailuresFlag, checklyConfig?.cli?.maxFailures, { detach })
    const reporters = createReporters(reporterTypes, location, verbose)
    const testRetryStrategy = this.prepareTestRetryStrategy(retries, checklyConfig?.cli?.retries)

    const repoInfo = getGitInformation(checklyConfig?.repoUrl)
    const ciInfo = getCiInformation()

    const runner = new TriggerRunner(
      config.getAccountId(),
      timeout,
      verbose,
      shouldRecord,
      location,
      targetTags?.map((tags: string) => tags.split(',')) ?? [],
      targetCheckIds ?? [],
      Object.entries(envVars).map(([key, value]) => ({ key, value })),
      repoInfo,
      ciInfo.environment,
      testSessionName,
      testRetryStrategy,
      refreshCache,
      detach,
      maxFailures,
    )
    runner.readScriptErrors = reporterTypes.includes('json')
    // TODO: This is essentially the same for `checkly test`. Maybe reuse code.
    runner.on(Events.RUN_STARTED,
      (checks: Array<{ check: any, sequenceId: SequenceId }>, testSessionId: string) =>
        reporters.forEach(r => r.onBegin(checks, testSessionId)))
    runner.on(Events.CHECK_INPROGRESS, (check: any, sequenceId: SequenceId) => {
      reporters.forEach(r => r.onCheckInProgress(check, sequenceId))
    })
    runner.on(Events.CHECK_ATTEMPT_RESULT, (sequenceId: SequenceId, check, result, links?: TestResultsShortLinks) => {
      reporters.forEach(r => r.onCheckAttemptResult(sequenceId, result, links))
    })
    runner.on(Events.CHECK_SUCCESSFUL,
      (sequenceId: SequenceId, _, result, testResultId, links?: TestResultsShortLinks) => {
        if (result.hasFailures) {
          process.exitCode = 1
        }
        reporters.forEach(r => r.onCheckEnd(sequenceId, result, testResultId, links))
      })
    runner.on(Events.CHECK_FAILED, (sequenceId: SequenceId, check, message: string, failure?: CheckFailure) => {
      reporters.forEach(r => r.onCheckEnd(sequenceId, {
        ...check,
        hasFailures: true,
        runError: message,
        timedOut: failure?.timedOut ?? false,
      }))
      process.exitCode = 1
    })
    runner.on(Events.RUN_FINISHED, () => reporters.forEach(r => r.onEnd()),
    )
    runner.on(Events.ERROR, err => {
      if (err instanceof NoMatchingChecksError) {
        // A notice, not a result: nothing ran. The exit code says whether it
        // fails the command.
        this.logToStderr('No matching checks were found.')
        if (failOnNoMatching) {
          process.exitCode = 1
        }
        return
      }
      reporters.forEach(r => r.onError(err))
      process.exitCode = 1
    })
    registerTestSessionCancelHandler(runner, reporters)
    runner.on(Events.DETACH, () => reporters.forEach(r => r.onDetach()))
    runner.on(Events.MAX_FAILURES_REACHED, (limit: number) => reporters.forEach(r => r.onMaxFailuresReached(limit)))
    registerCancelledResultHandler(runner)
    await runner.run()
    if (runner.maxFailuresReached && runner.testSessionId) {
      await cancelTestSessionBestEffort(runner.testSessionId)
    }
  }

  // TODO: Reuse prepare* methods from the `checkly test command`
  async prepareRunLocation (
    configOptions: { runLocation?: keyof Region, privateRunLocation?: string } = {},
    cliFlags: { runLocation?: keyof Region, privateRunLocation?: string } = {},
  ): Promise<RunLocation> {
    // Command line options take precedence
    if (cliFlags.runLocation) {
      rejectRetiredRunLocation(cliFlags.runLocation, 'flag')
      const { data: availableLocations } = await api.locations.getAll()
      if (availableLocations.some(l => l.region === cliFlags.runLocation)) {
        return { type: 'PUBLIC', region: cliFlags.runLocation }
      }
      throw new Error(`Unable to run checks on unsupported location "${cliFlags.runLocation}". `
        + `Supported locations are:\n${availableLocations.map(l => `${l.region}`).join('\n')}`)
    } else if (cliFlags.privateRunLocation) {
      return this.preparePrivateRunLocation(cliFlags.privateRunLocation)
    } else if (configOptions.runLocation && configOptions.privateRunLocation) {
      throw new Error('Both runLocation and privateRunLocation fields were set in the Checkly config file.'
        + ' Please only specify one run location. The configured locations were'
        + ` "${configOptions.runLocation}" and "${configOptions.privateRunLocation}".`)
    } else if (configOptions.runLocation) {
      rejectRetiredRunLocation(configOptions.runLocation, 'config')
      return { type: 'PUBLIC', region: configOptions.runLocation }
    } else if (configOptions.privateRunLocation) {
      return this.preparePrivateRunLocation(configOptions.privateRunLocation)
    } else {
      return { type: 'PUBLIC', region: DEFAULT_REGION }
    }
  }

  async preparePrivateRunLocation (privateLocationSlugName: string): Promise<PrivateRunLocation> {
    try {
      const privateLocations = await Session.getPrivateLocations()
      const privateLocation = privateLocations.find(({ slugName }) => slugName === privateLocationSlugName)
      if (privateLocation) {
        return { type: 'PRIVATE', id: privateLocation.id, slugName: privateLocationSlugName }
      }
      throw new Error(`The specified private location "${privateLocationSlugName}" was not found on account "${this.account.name}".`)
    } catch (err: any) {
      throw new Error(`Failed to get private locations. ${err.message}.`, { cause: err })
    }
  }

  prepareVerboseFlag (verboseFlag?: boolean, cliVerboseFlag?: boolean) {
    return verboseFlag ?? cliVerboseFlag ?? false
  }

  prepareTestRetryStrategy (retries?: number, configRetries?: number) {
    const numRetries = retries ?? configRetries ?? 0
    if (numRetries > MAX_RETRIES) {
      printLnErr(`Defaulting to the maximum of ${MAX_RETRIES} retries.`)
    }
    return numRetries
      ? RetryStrategyBuilder.fixedStrategy({
          maxRetries: Math.min(numRetries, MAX_RETRIES),
          baseBackoffSeconds: 0,
        })
      : null
  }
}
