import { AuthCommand } from './authCommand.js'
import {
  findPlaywrightConfigPath,
  getCiInformation,
  getDefaultChecklyConfig,
  getEnvs,
  getGitInformation,
  splitConfigFilePath, writeChecklyConfigFile,
} from '../services/util.js'
import { getChecklyConfigFile, loadChecklyConfig, PlaywrightSlimmedProp, resolveDependencyCacheVersion } from '../services/checkly-config-loader.js'
import {
  prepareReportersTypes, prepareRunLocation, rejectRetiredRunLocation, splitChecklyAndPlaywrightFlags,
  validateDetachReporterTypes,
} from '../helpers/test-helper.js'
import * as api from '../rest/api.js'
import config from '../services/config.js'
import { parseProject } from '../services/project-parser.js'
import { PlaywrightCheck, RuntimeCheck, Session } from '../constructs/index.js'
import { Flags } from '@oclif/core'
import { createReporters, ReporterType } from '../reporters/reporter.js'
import TestRunner from '../services/test-runner.js'
import {
  DEFAULT_PLAYWRIGHT_CHECK_RUN_TIMEOUT_SECONDS,
  Events,
  MAX_SCHEDULING_DELAY_SECONDS,
  SequenceId,
  CheckFailure,
} from '../services/abstract-check-runner.js'
import { TestResultsShortLinks } from '../rest/test-sessions.js'
import commonMessages from '../messages/common-messages.js'
import type { Region } from '../index.js'
import path from 'node:path'
import * as recast from 'recast'
import {
  addItemToArray, addOrReplaceItem,
  findPropertyByName,
  reWriteChecklyConfigFile,
} from '../helpers/write-config-helpers.js'
import * as acornParser from '../helpers/recast-acorn-parser.js'
import JSON5 from 'json5'
import { detectPackageManager } from '../services/check-parser/package-files/package-manager.js'
import { DEFAULT_REGION } from '../helpers/constants.js'
import { cased } from '../sourcegen/index.js'
import { shellQuote } from '../services/shell.js'
import { Runtime } from '../runtimes/index.js'
import { Bundler } from '../services/check-parser/bundler.js'
import { registerTestSessionCancelHandler } from '../services/test-session-cancel.js'

function isSamePath (directory: string, a: string | undefined, b: string): boolean {
  return a !== undefined && path.resolve(directory, a) === path.resolve(directory, b)
}

export default class PwTestCommand extends AuthCommand {
  static coreCommand = true
  static hidden = false
  static readOnly = true
  static idempotent = true
  static description = 'Test your Playwright Tests on Checkly.'
  static flags = {
    'location': Flags.string({
      char: 'l',
      description: 'The location to run the checks at.',
    }),
    'private-location': Flags.string({
      description: 'The private location to run checks at.',
      exclusive: ['location'],
    }),
    'env': Flags.string({
      char: 'e',
      description: 'Env vars to be passed to the test run.',
      exclusive: ['env-file'],
      multiple: true,
      default: [],
    }),
    'env-file': Flags.string({
      description: 'dotenv file path to be passed. For example --env-file="./.env"',
      exclusive: ['env'],
    }),
    'timeout': Flags.integer({
      default: DEFAULT_PLAYWRIGHT_CHECK_RUN_TIMEOUT_SECONDS,
      description: 'A timeout (in seconds) to wait for each check to make progress once it starts running: report a retry attempt or its result. '
        + `Checks that have not started yet get up to ${MAX_SCHEDULING_DELAY_SECONDS} additional seconds for server-side scheduling.`,
    }),
    'verbose': Flags.boolean({
      description: 'Always show the full logs of the checks.',
    }),
    'reporter': Flags.string({
      description: 'A list of custom reporters for the test output.',
      options: ['list', 'dot', 'ci', 'github', 'json'],
      multiple: true,
      delimiter: ',',
    }),
    'config': Flags.string({
      description: commonMessages.configFile,
    }),
    'record': Flags.boolean({
      description: '[default: true] Record test results in Checkly as a test session with full logs, traces and videos.',
      default: true,
      allowNo: true,
    }),
    'test-session-name': Flags.string({
      description: 'A name to use when storing results in Checkly',
    }),
    'create-check': Flags.boolean({
      description: 'Create a Checkly check from the Playwright test.',
      default: false,
    }),
    'frequency': Flags.integer({
      char: 'f',
      description: 'The frequency in minutes for the created check.',
      default: 10,
      options: ['1', '2', '5', '10', '15', '30', '60', '120', '180', '360', '720', '1440'],
    }),
    'stream-logs': Flags.boolean({
      description: 'Stream logs from the test run to the console.',
      default: true,
      allowNo: true,
    }),
    'include': Flags.string({
      char: 'i',
      description: 'File patterns to include when bundling the test project (e.g., "utils/**/*").',
      multiple: true,
      default: [],
    }),
    'install-command': Flags.string({
      description: 'Command to install dependencies before running tests.',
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
  }

  async run (): Promise<void> {
    this.style.actionStart('Parsing your Playwright project')

    const { checklyFlags, playwrightFlags } = splitChecklyAndPlaywrightFlags(this.argv)

    const { flags } = await this.parse(PwTestCommand, checklyFlags)
    const {
      location: runLocation,
      'private-location': privateRunLocation,
      env = [],
      'env-file': envFile,
      timeout,
      verbose: verboseFlag,
      reporter: reporterFlag,
      config: configFilename,
      record,
      'test-session-name': testSessionName,
      'create-check': createCheck,
      'stream-logs': streamLogs,
      'include': includeFlag,
      'frequency': frequency,
      'install-command': installCommand,
      'refresh-cache': refreshCache,
      'detach': detach,
    } = flags
    // Never sends alert channels, and its CI job may not have their secrets.
    Session.checkAlertChannelSecrets = false
    const { configDirectory, configFilenames } = splitConfigFilePath(configFilename)
    const pwPathFlag = this.getConfigPath(playwrightFlags)
    const {
      config: checklyConfig,
      constructs: checklyConfigConstructs,
      diagnostics: configDiagnostics,
    } = await loadChecklyConfig(configDirectory, configFilenames, false, pwPathFlag)
    let playwrightConfigPath = pwPathFlag ?? checklyConfig.checks?.playwrightConfigPath

    if (!playwrightConfigPath) {
      const foundPath = findPlaywrightConfigPath(configDirectory)
      if (!foundPath) {
        this.style.actionFailure()
        this.style.shortError('No Playwright config found. You can specify a custom path using the playwright --config flag.')
        this.exit(1)
      }
      playwrightConfigPath = `./${path.relative(configDirectory, foundPath)}`
    }

    const absoluteConfigPath = path.resolve(configDirectory, playwrightConfigPath)
    const dir = path.dirname(absoluteConfigPath)
    const playwrightCheck = await PwTestCommand.createPlaywrightCheck(
      playwrightFlags,
      runLocation as keyof Region,
      privateRunLocation,
      dir,
      frequency,
      installCommand,
    )
    if (createCheck) {
      this.style.actionStart('Adding check with specified options to the Checkly config file')
      await this.createPlaywrightCheck(
        playwrightCheck,
        playwrightConfigPath,
        configDirectory,
        configFilenames,
        checklyConfig.checks?.playwrightConfigPath,
      )
      this.style.shortInfo('Next: Run npx checkly deploy to deploy it.')
      return
    }

    const location = await prepareRunLocation(checklyConfig.cli, {
      runLocation: runLocation as keyof Region,
      privateRunLocation,
    }, api, config.getAccountId())

    const reporterTypes = prepareReportersTypes(reporterFlag as ReporterType[], checklyConfig.cli?.reporters)
    if (detach) {
      validateDetachReporterTypes(reporterTypes)
    }
    const account = this.account
    const availableRuntimes = await api.runtimes.getAll()
    const testEnvVars = await getEnvs(envFile, env)

    const project = await parseProject({
      directory: configDirectory,
      projectLogicalId: checklyConfig.logicalId,
      projectName: testSessionName ?? checklyConfig.projectName,
      repoUrl: checklyConfig.repoUrl,
      includeTestOnlyChecks: true,
      availableRuntimes: availableRuntimes.reduce((acc, runtime) => {
        acc[runtime.name] = runtime
        return acc
      }, <Record<string, Runtime>>{}),
      defaultRuntimeId: account.runtimeId,
      verifyRuntimeDependencies: false,
      checklyConfigConstructs,
      playwrightConfigPath,
      include: includeFlag.length ? includeFlag : checklyConfig.checks?.include,
      embeddedPackages: checklyConfig.bundle?.packages?.embed,
      playwrightChecks: [playwrightCheck],
      loadPlaywrightChecksOnly: true,
      warnOnWebServerConfig: !(includeFlag.length > 0),
      checkFilter: check => {
        // Skip non Playwright checks
        if (!(check instanceof PlaywrightCheck)) {
          return false
        }
        if (check instanceof RuntimeCheck) {
          if (Object.keys(testEnvVars).length) {
            check.environmentVariables = check.environmentVariables
              ?.filter((envVar: any) => !testEnvVars[envVar.key]) || []
            for (const [key, value] of Object.entries(testEnvVars)) {
              check.environmentVariables.push({
                key,
                value,
                locked: true,
              })
            }
          }
        }
        return true
      },
    })

    this.style.actionSuccess()

    await this.validateProject(project, { configDiagnostics })

    const bundler = await Bundler.createForWorkspace(Session.workspace.unwrap(), {
      dependencyCacheVersion: resolveDependencyCacheVersion(checklyConfig),
      embeddedPackagesMaterializer: Session.getEmbeddedPackagesMaterializer(),
      packageManager: Session.packageManager,
      packagePrune: checklyConfig.bundle?.packages?.prune,
      runnerRegistries: checklyConfig.runner?.registries,
    })

    this.style.actionStart('Bundling project resources')
    const projectBundle = await (async () => {
      try {
        const bundle = await project.bundle(bundler)
        this.style.actionSuccess()
        return bundle
      } catch (err) {
        this.style.actionFailure()
        throw err
      }
    })()

    const archive = await bundler.finalize()
    bundler.updateMarker(archive.archiveFile)

    this.style.actionStart('Uploading Playwright tests')
    try {
      const storedArchive = await archive.store()
      bundler.updateMarker(storedArchive.key)
      this.style.actionSuccess()
    } catch (err) {
      this.style.actionFailure()
      throw err
    }

    const checkBundles = Object.values(projectBundle.data.check)

    if (!checkBundles.length) {
      this.style.shortError('Unable to find checks to run.')
      this.style.shortInfo('Check your Playwright configuration to ensure it targets your test files.')
      process.exitCode = 1
      return
    }

    const reporters = createReporters(reporterTypes, location, verboseFlag, {
      showStreamingHeaders: false,
    })
    const repoInfo = getGitInformation(project.repoUrl)
    const ciInfo = getCiInformation()
    // TODO: ADD PROPER RETRY STRATEGY HANDLING
    // const testRetryStrategy = this.prepareTestRetryStrategy(retries, checklyConfig?.cli?.retries)

    const runner = new TestRunner(
      config.getAccountId(),
      projectBundle,
      checkBundles,
      Session.sharedFiles,
      location,
      timeout,
      verboseFlag,
      record,
      repoInfo,
      ciInfo.environment,
      // NO NEED TO UPLOAD SNAPSHOTS FOR PLAYWRIGHT TESTS
      false,
      // TODO: ADD PROPER RETRY STRATEGY HANDLING
      null, // testRetryStrategy
      streamLogs,
      refreshCache,
      detach,
    )
    runner.readScriptErrors = reporterTypes.includes('json')

    runner.on(Events.RUN_STARTED,
      (checks: Array<{ check: any, sequenceId: SequenceId }>, testSessionId: string) =>
        reporters.forEach(r => r.onBegin(checks, testSessionId)),
    )

    runner.on(Events.CHECK_INPROGRESS, (check: any, sequenceId: SequenceId) => {
      reporters.forEach(r => r.onCheckInProgress(check, sequenceId))
    })

    runner.on(Events.MAX_SCHEDULING_DELAY_EXCEEDED, () => {
      reporters.forEach(r => r.onSchedulingDelayExceeded())
    })

    runner.on(Events.CHECK_ATTEMPT_RESULT, (sequenceId: SequenceId, check, result, links?: TestResultsShortLinks) => {
      reporters.forEach(r => r.onCheckAttemptResult(sequenceId, {
        logicalId: check.logicalId,
        sourceFile: check.getSourceFile(),
        ...result,
      }, links))
    })

    registerTestSessionCancelHandler(runner, reporters)

    runner.on(Events.DETACH, () => reporters.forEach(r => r.onDetach()))

    const noTestsFoundChecks = new Set<string>()

    runner.on(Events.CHECK_SUCCESSFUL,
      (sequenceId: SequenceId, check, result, testResultId, links?: TestResultsShortLinks) => {
        if (result.hasFailures) {
          process.exitCode = 1
          if (noTestsFoundChecks.has(check.logicalId)) {
            this.style.shortInfo('Check your Playwright configuration to ensure it targets your test files.')
          }
        }

        reporters.forEach(r => r.onCheckEnd(sequenceId, {
          logicalId: check.logicalId,
          sourceFile: check.getSourceFile(),
          ...result,
        }, testResultId, links))
      })

    runner.on(Events.CHECK_FAILED, (sequenceId: SequenceId, check, message: string, failure?: CheckFailure) => {
      reporters.forEach(r => r.onCheckEnd(sequenceId, {
        ...check,
        logicalId: check.logicalId,
        sourceFile: check.getSourceFile(),
        hasFailures: true,
        runError: message,
        timedOut: failure?.timedOut ?? false,
      }))
      if (message.includes('No tests found')) {
        this.style.shortInfo('Check your Playwright configuration to ensure it targets your test files.')
      }
      process.exitCode = 1
    })
    runner.on(Events.RUN_FINISHED, () => reporters.forEach(r => r.onEnd()))
    runner.on(Events.ERROR, err => {
      reporters.forEach(r => r.onError(err))
      process.exitCode = 1
    })
    runner.on(Events.STREAM_LOGS, (check: any, sequenceId: SequenceId, logs) => {
      reporters.forEach(r => r.onStreamLogs(check, sequenceId, logs))
      const hasNoTestsFound = logs.some((log: { message: string }) => log.message?.includes('No tests found'))
      if (hasNoTestsFound) {
        noTestsFoundChecks.add(check.logicalId)
      }
    })
    await runner.run()
  }

  static async createPlaywrightCheck (
    args: string[],
    runLocation: keyof Region,
    privateRunLocation: string | undefined,
    dir: string,
    frequency: number = 10,
    installCommand?: string,
  ): Promise<PlaywrightSlimmedProp> {
    /**
     * Checked here as well: `--create-check` writes this check into the Checkly config
     * before the run location is prepared.
     */
    rejectRetiredRunLocation(runLocation, 'flag')
    const parseArgs = args.map(arg => shellQuote(arg))
    const input = parseArgs.join(' ') || ''
    const inputLogicalId = cased(input, 'kebab-case').substring(0, 50)
    const testCommand = await PwTestCommand.getTestCommand(dir, input)

    // Use private location if provided, otherwise use public location (with default if neither is provided)
    const locationConfig = privateRunLocation
      ? { privateLocations: [privateRunLocation] }
      : { locations: [runLocation || DEFAULT_REGION] }

    return {
      logicalId: inputLogicalId ? `playwright-check-${inputLogicalId}` : 'playwright-check',
      name: input ? `Playwright Test: ${input}` : 'Playwright Test',
      testCommand,
      ...locationConfig,
      frequency,
      ...(installCommand ? { installCommand } : {}),
    }
  }

  private getConfigPath (playwrightFlags: string[]) {
    for (let i = 0; i < playwrightFlags.length; i++) {
      const arg = playwrightFlags[i]
      if (arg.startsWith('--config') || arg.startsWith('-c')) {
        return arg.includes('=') ? arg.split('=')[1] : playwrightFlags[i + 1]
      }
    }
  }

  private async createPlaywrightCheck (
    playwrightCheck: PlaywrightSlimmedProp,
    playwrightConfigPath: string,
    dir: string,
    configFilenames?: string[],
    loadedConfigPath?: string,
  ) {
    const baseName = path.basename(dir)

    // Without the file that --config names, an existing default config is still
    // extended: the config generated below would replace it.
    const configFile = await getChecklyConfigFile(dir, configFilenames) ?? await getChecklyConfigFile(dir)
    if (!configFile) {
      this.style.shortWarning('No Checkly config file found')
      this.style.shortInfo('Creating a checkly config file.')
      const checklyConfig = getDefaultChecklyConfig(baseName, `./${path.relative(dir, path.resolve(dir, playwrightConfigPath))}`, playwrightCheck)
      await writeChecklyConfigFile(dir, checklyConfig)
      this.style.actionSuccess()
      return
    }
    const checklyAst = recast.parse(configFile.checklyConfig, { parser: acornParser })
    const checksAst = findPropertyByName(checklyAst, 'checks')
    if (!checksAst) {
      this.style.longError('Unable to automatically sync your config file.', 'This can happen if your Checkly config is '
      + 'built using helper functions or other JS/TS features. You can still manually set Playwright config values in '
      + 'your Checkly config: https://www.checklyhq.com/docs/cli/constructs-reference/#project')

      return
    }
    const b = recast.types.builders
    const playwrightPropertyNode = b.property(
      'init',
      b.identifier('playwrightConfigPath'),
      b.stringLiteral(playwrightConfigPath),
    )

    // The checks already in the config run with its Playwright config. A check
    // for another one names it itself, so that they keep theirs.
    const configuredPath = findPropertyByName(checksAst.value, 'playwrightConfigPath')
    const usesOtherPath = configuredPath !== undefined
      && !isSamePath(dir, (configuredPath.value as any).value ?? loadedConfigPath, playwrightConfigPath)
    if (usesOtherPath) {
      playwrightCheck = { ...playwrightCheck, playwrightConfigPath }
    }

    const playwrightCheckString = `const playwrightCheck = ${JSON5.stringify(playwrightCheck, { space: 2 })}`
    const playwrightCheckAst = recast.parse(playwrightCheckString, { parser: acornParser })
    const playwrightCheckNode = playwrightCheckAst.program.body[0].declarations[0].init
    if (!usesOtherPath) {
      addOrReplaceItem(checksAst.value, playwrightPropertyNode, 'playwrightConfigPath')
    }
    addItemToArray(checksAst.value, playwrightCheckNode, 'playwrightChecks')
    const checklyConfigData = recast.print(checklyAst, { tabWidth: 2 }).code
    await reWriteChecklyConfigFile(checklyConfigData, configFile.fileName, dir)
    this.style.actionSuccess()
    return
  }

  private static async getTestCommand (directoryPath: string, input: string): Promise<string | undefined> {
    const packageManager = await detectPackageManager(directoryPath)
    // Passing the input to the execCommand will return it quoted, which we want to avoid
    const baseCommand = packageManager.execCommand(['playwright', 'test']).unsafeDisplayCommand
    return input ? `${baseCommand} ${input}` : baseCommand
  }
}
