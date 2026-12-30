import { setTimeout } from 'node:timers/promises'
import * as fs from 'fs/promises'
import * as api from '../rest/api.js'
import { Flags } from '@oclif/core'
import { AuthCommand } from './authCommand.js'
import { parseProject } from '../services/project-parser.js'
import { loadChecklyConfig, resolveDependencyCacheVersion } from '../services/checkly-config-loader.js'
import { Session } from '../constructs/index.js'
import chalk from 'chalk'
import { splitConfigFilePath, getGitInformation, getGitRepoRoot } from '../services/util.js'
import commonMessages from '../messages/common-messages.js'
import { autoOrWholeNumberFlag, dryRunFlag, forceFlag } from '../helpers/flags.js'
import {
  formatPreview,
  keptRelationsLine,
  NON_REPORTED_TYPES,
  PRETTY_RESOURCE_TYPES,
  type PreviewOutput,
  renderPreview,
  ResourceDeployStatus,
  strandedReport,
} from '../services/deploy-diff/preview-output.js'
import {
  DEPLOY_PLAN_DISABLED,
  AuxiliaryResourceSync,
  DiffEntry,
  ProjectDeployResponse,
  ProjectDeployCancelledError,
  ProjectPlanStaleError,
  ProjectPlanDisabledError,
  ProjectPreviewNotSupportedError,
  ProjectPreviewResponse,
  ProjectSync,
  ScheduleOnDeployScope,
  StrandedCheck,
} from '../rest/projects.js'
import { ConflictError, ValidationError } from '../rest/errors.js'
import {
  LaterDeployFieldsFallback,
  rejectsUnknownField,
  stripUnsupportedDeployFields,
} from '../services/deploy-diff/legacy-payload.js'
import { SourceIndex } from '../services/deploy-diff/source-index.js'
import { deployConstructVariables } from '../services/deploy-diff/variable-names.js'
import {
  type DriftedResource,
  driftLines,
  findDeployDrift,
  isPrunedPrivateLocation,
  isPrunedRelation,
  planChangeLines,
  planHasNoChanges,
  reducePlanForAgent,
  unbaselinedResources,
} from '../services/deploy-diff/plan-summary.js'
import { nodeVersionLines, nodeVersionRequests } from '../services/deploy-diff/node-versions.js'
import { referenceKeys } from '../services/deploy-diff/reference-label.js'
import { formatWriteBackPreview, formatWriteBackSkipped, writeBackExtent } from '../services/write-back/output.js'
import { prompt } from '../helpers/prompts.js'
import { applyWriteBack, hasWritableChanges, planWriteBack, type WriteBackPlan } from '../services/write-back/plan.js'
import type { CommandAlternative } from '../helpers/command-preview.js'
import { detectCliMode } from '../helpers/cli-mode.js'
import type { Project } from '../constructs/project.js'
import { uploadSnapshots } from '../services/snapshot-service.js'
import { BrowserCheckBundle } from '../constructs/browser-check-bundle.js'
import { Runtime } from '../runtimes/index.js'
import { Bundler } from '../services/check-parser/bundler.js'

/**
 * The deploy payload fields that arrived with the preview endpoint, which a
 * deploy schema older than it rejects by name (`"sourceFile" is not allowed`).
 * A refusal of one of them has the run send the older form of the payload
 * (`stripUnsupportedDeployFields`, kept in step with this list).
 * `constructVariable` and the project's `basePath` came later and are not
 * among them: their refusal is settled by `LaterDeployFieldsFallback` alone,
 * which leaves the content hashes in place, so they must not be added here.
 */
const PREVIEW_ERA_FIELDS = ['sourceFile', 'codeBundleSha256', 'sha256']

/**
 * Thrown when a `--fail-on-drift` run plans again after its plan went stale
 * and the new plan would overwrite changes made in Checkly. Nothing has been
 * written at that point.
 */
class DriftDetectedError extends Error {
  constructor (readonly drift: DriftedResource[]) {
    super('The plan would overwrite changes made in Checkly.')
  }
}

/** Whether the plan would leave checks with no location, which Checkly refuses to deploy. */
function hasStranded (plan: ProjectPreviewResponse): plan is ProjectPreviewResponse & { stranded: StrandedCheck[] } {
  return (plan.stranded?.length ?? 0) > 0
}

/**
 * Thrown when a forced run plans again after its plan went stale and the new
 * plan would leave checks with no location, which Checkly refuses to deploy.
 * Nothing has been written at that point.
 */
class StrandedChecksError extends Error {
  constructor (readonly stranded: StrandedCheck[]) {
    super('The plan would leave checks with no location.')
  }
}

const WRITE_BACK_TITLE = 'Update my code with the changes made in Checkly (deploys nothing)'

/**
 * The further choice a terminal gets when the plan shows a resource edited
 * outside the project and the code can take the edit: write the account's
 * current values into the code and deploy nothing, so the user reviews the
 * diff and deploys again rather than overwriting the edit. Only the
 * properties the write-back knows the construct's spelling of (a literal,
 * a helper such as `Frequency.EVERY_5M`, or a reference to another
 * resource, written as its exported variable or with `fromId`) can be
 * written; everything else is listed with its reason. Choosing it shows the
 * code diff `checkly pull` would show and asks again before writing, since
 * the deploy plan above it says what the deploy does to Checkly, not what
 * the code update does to the code.
 */
function writeBackAlternatives (
  diff: DiffEntry[],
  project: Project,
  command: Deploy,
  auxiliary: AuxiliaryResourceSync[] | undefined,
  accountName: string,
): CommandAlternative[] {
  if (!hasWritableChanges(diff, project)) {
    return []
  }
  return [{
    title: WRITE_BACK_TITLE,
    run: async () => {
      await updateCode(diff, project, command, auxiliary, accountName)
    },
  }]
}

/** The code update a deploy offers, as planned from its plan in the working directory. */
function planCodeUpdate (
  diff: DiffEntry[], project: Project, auxiliary: AuxiliaryResourceSync[] | undefined,
): Promise<WriteBackPlan> {
  return planWriteBack({ diff, project, cwd: process.cwd(), auxiliary, nameReferences: true })
}

/**
 * Whether a code update writes every private location the stranded checks
 * would lose: the `privateLocations` of each check, and of its group where
 * the group's are lost, are edited and nothing about them is skipped. A
 * check the code does not declare cannot be updated.
 */
function coversStranded (writeBack: WriteBackPlan, stranded: readonly StrandedCheck[]): boolean {
  const owners = stranded.flatMap(check => [
    ...check.privateLocations.length > 0 ? [{ type: check.type, logicalId: check.logicalId }] : [],
    ...check.group !== undefined && check.group.privateLocations.length > 0
      ? [{ type: 'check-group', logicalId: check.group.logicalId }]
      : [],
  ])
  const about = (owner: { type: string, logicalId?: string }) =>
    (line: { type: string, logicalId: string, property?: string }) =>
      line.type === owner.type && line.logicalId === owner.logicalId
  return owners.every(owner => owner.logicalId !== undefined
    && writeBack.applied.some(line => about(owner)(line) && line.property.startsWith('privateLocations'))
    && !writeBack.skipped.some(skip => about(owner)(skip)
      && (skip.property === undefined || skip.property.startsWith('privateLocations'))))
}

/**
 * The code update {@link writeBackAlternatives} offers: shows the code diff,
 * asks, and writes. True when it wrote something.
 */
async function updateCode (
  diff: DiffEntry[],
  project: Project,
  command: Deploy,
  auxiliary: AuxiliaryResourceSync[] | undefined,
  accountName: string,
  planned?: WriteBackPlan,
): Promise<boolean> {
  const cwd = process.cwd()
  const writeBack = planned ?? await planCodeUpdate(diff, project, auxiliary)
  const skipped = writeBack.skipped.length > 0 ? formatWriteBackSkipped({ writeBack, project, cwd }) : undefined
  // Sets the outcome apart from the question above it, on stderr.
  command.logToStderr()
  if (writeBack.applied.length === 0) {
    if (skipped !== undefined) {
      command.log(skipped)
    }
    command.log('Nothing in the code could be updated automatically, so nothing was changed.')
    command.log('Nothing was deployed.')
    return false
  }
  // The question's context, as the deploy plan above it is.
  command.logToStderr(formatWriteBackPreview({ writeBack, project, cwd, accountName, command: 'deploy' }))
  if (skipped !== undefined) {
    command.logToStderr(skipped)
  }
  const { confirm } = await prompt({ name: 'confirm', type: 'confirm', message: 'Write these changes to your code?' })
  if (confirm !== true) {
    command.log('Nothing was changed. Nothing was deployed.')
    return false
  }
  try {
    await applyWriteBack(writeBack)
  } catch (err: any) {
    // What has to be edited by hand was listed above the question.
    // The error names the files already rewritten, if any.
    command.style.longError('Could not update your code.', err.message, { cause: err })
    command.logToStderr('Nothing was deployed.')
    command.exit(1)
  }
  // The diff was shown before the question, so the outcome is one line.
  command.log(`Updated ${writeBackExtent(writeBack)}. Nothing was deployed.`)
  command.logToStderr('Review with `git diff`, then run `npx checkly deploy` again.')
  return true
}

export default class Deploy extends AuthCommand {
  static coreCommand = true
  static hidden = false
  static idempotent = true
  static description = 'Deploy your project to your Checkly account.'

  static flags = {
    'preview': Flags.boolean({
      char: 'p',
      description: 'Show a preview of the changes made by the deploy command.',
      default: false,
    }),
    'output': Flags.boolean({
      char: 'o',
      description: 'Shows the changes made after the deploy command.',
      default: false,
    }),
    'verbose': Flags.boolean({
      char: 'v',
      description: 'Show resource names and IDs in the deploy output.',
      default: false,
    }),
    'schedule-on-deploy': Flags.boolean({
      description: 'Schedule checks to run right after the deploy instead of waiting for their next scheduled run. '
        + 'The other --schedule-on-deploy-* flags refine which checks it schedules.',
      default: false,
      allowNo: true,
    }),
    'schedule-on-deploy-scope': Flags.string({
      description: 'Which checks to schedule after the deploy: "changed" schedules the checks the deploy created or '
        + 'updated, "all" also the ones it left unchanged.',
      options: ['changed', 'all'],
      default: 'changed',
    }),
    'schedule-on-deploy-threshold': autoOrWholeNumberFlag({
      description: 'Schedule no checks after the deploy if it would schedule more than this many, not counting the '
        + 'ones --schedule-on-deploy-scope and --schedule-on-deploy-min-frequency leave out. '
        + '"auto" leaves the threshold to Checkly, which also caps the number you can set.',
      default: 'auto',
    }),
    'schedule-on-deploy-min-frequency': autoOrWholeNumberFlag({
      description: 'After the deploy, schedule only the checks that run every this many minutes or less often; '
        + 'more frequent checks wait for their next scheduled run. Goes by the frequency Checkly resolves for each '
        + 'check, its defaults included. 0 schedules every check. "auto" leaves the minimum to Checkly, which also '
        + 'caps the number you can set.',
      default: 'auto',
    }),
    'preserve-resources': Flags.boolean({
      description: 'Keep resources removed from code (and their run history) in your Checkly account instead of deleting them.',
      default: false,
    }),
    'force': forceFlag(),
    'dry-run': dryRunFlag(),
    'plan': Flags.boolean({
      description: 'Plan the deploy first: Checkly says what would change, property by property, compared '
        + 'with what is deployed. The deploy then applies that plan, leaves unchanged resources alone and '
        + 'refuses to run if your Checkly account changed in between. --no-plan deploys without a plan '
        + 'and writes every resource.',
      default: true,
      allowNo: true,
    }),
    'plan-token': Flags.string({
      description: 'Deploy only if the plan still matches this token from an earlier run. '
        + 'Aborts if anything changed in your Checkly account since then. Not available with --no-plan.',
    }),
    'prune-unmanaged-relations': Flags.boolean({
      description: 'Delete the alert channel subscriptions on this project\'s checks and groups that the project '
        + 'does not manage. Not available with --no-plan.',
      default: false,
    }),
    'fail-on-drift': Flags.boolean({
      description: 'Deploy nothing and fail if any resource of this project was changed or deleted in Checkly '
        + 'since the last planned deploy, which this deploy would overwrite. Ignored with --dry-run, whose output '
        + 'reports those changes. Not available with --no-plan.',
      default: false,
      allowNo: true,
      env: 'CHECKLY_FAIL_ON_DRIFT',
    }),
    'cancel-in-progress-deployment': Flags.boolean({
      description: 'If a deployment for this project is already in progress, cancel it instead of waiting for it to finish.',
      default: false,
    }),
    'config': Flags.string({
      char: 'c',
      description: commonMessages.configFile,
    }),
    'verify-runtime-dependencies': Flags.boolean({
      description: '[default: true] Return an error if checks import dependencies that are not supported by the selected runtime.',
      default: true,
      allowNo: true,
      env: 'CHECKLY_VERIFY_RUNTIME_DEPENDENCIES',
    }),
    'debug-bundle': Flags.boolean({
      description: 'Output the project bundle to a file without deploying any resources.',
      default: false,
      hidden: true,
    }),
    'debug-bundle-output-file': Flags.string({
      description: 'The file to output the debug debug bundle to.',
      default: './debug-bundle.json',
      hidden: true,
    }),
  }

  async run (): Promise<void> {
    const { flags, metadata } = await this.parse(Deploy)
    const {
      force,
      preview,
      'dry-run': dryRun,
      // Named for what it is, the user's request: `plan` further down is the
      // plan Checkly answered with, which a run that asked may still not have.
      'plan': planRequested,
      'plan-token': requestedPlanToken,
      'prune-unmanaged-relations': pruneRelations,
      'fail-on-drift': failOnDriftFlag,
      'cancel-in-progress-deployment': cancelInProgress,
      'schedule-on-deploy': scheduleOnDeploy,
      'schedule-on-deploy-scope': scheduleScope,
      'schedule-on-deploy-threshold': scheduleThreshold,
      'schedule-on-deploy-min-frequency': scheduleMinFrequency,
      'preserve-resources': preserveResources,
      output: outputFlag,
      verbose,
      config: configFilename,
      'verify-runtime-dependencies': verifyRuntimeDependencies,
      'debug-bundle': debugBundle,
      'debug-bundle-output-file': debugBundleOutputFile,
    } = flags
    const output = outputFlag || verbose
    // A dry run deploys nothing, and its envelope is read by scripts the same
    // way whatever the plan holds, the changes made in Checkly included (each
    // change carries its origin). So the drift check, which a pipeline may
    // switch on for every step with CHECKLY_FAIL_ON_DRIFT, leaves it alone.
    const failOnDrift = failOnDriftFlag && !dryRun

    // All are promises only a plan can keep: the token, that nothing is
    // deployed unless the account still is what was reviewed; pruning, that
    // what gets deleted was listed first; and the drift check, which reads
    // what was changed in Checkly off the plan. Checked here rather than with
    // the flags' `dependsOn`, which a flag that has a default always satisfies.
    if (!planRequested) {
      const needsPlan = requestedPlanToken !== undefined
        ? '--plan-token'
        : pruneRelations
          ? '--prune-unmanaged-relations'
          : failOnDrift ? '--fail-on-drift' : undefined
      if (needsPlan !== undefined) {
        this.style.longError(
          `${needsPlan} applies to a planned deploy only.`,
          `Re-run without --no-plan, or without ${needsPlan}.`,
        )
        this.exit(2)
      }
    }

    // The flags that refine scheduling mean nothing on a deploy that schedules
    // no checks. Passing one is taken as having expected scheduling, which is
    // opt-in, so the deploy stops rather than quietly scheduling nothing.
    if (!scheduleOnDeploy) {
      const refiningFlag = [
        'schedule-on-deploy-scope',
        'schedule-on-deploy-threshold',
        'schedule-on-deploy-min-frequency',
      ].find(name => metadata.flags[name]?.setFromDefault !== true)
      if (refiningFlag !== undefined) {
        this.style.longError(
          `--${refiningFlag} applies only when checks are scheduled after the deploy.`,
          `Add --schedule-on-deploy to schedule them, or drop --${refiningFlag}.`,
        )
        this.exit(2)
      }
    }

    const { configDirectory, configFilenames } = splitConfigFilePath(configFilename)
    const {
      config: checklyConfig,
      constructs: checklyConfigConstructs,
      diagnostics: configDiagnostics,
    } = await loadChecklyConfig(configDirectory, configFilenames)
    const account = this.account

    // The confirmation happens further down, once the project has been parsed
    // and Checkly has said what the deploy would change, so that one prompt
    // can show the actual plan instead of asking about a deploy nobody has
    // seen yet.

    this.style.actionStart('Parsing your project')

    const availableRuntimes = await api.runtimes.getAll()
    const project = await parseProject({
      directory: configDirectory,
      projectLogicalId: checklyConfig.logicalId,
      projectName: checklyConfig.projectName,
      repoUrl: checklyConfig.repoUrl,
      checkMatch: checklyConfig.checks?.checkMatch,
      browserCheckMatch: checklyConfig.checks?.browserChecks?.testMatch,
      multiStepCheckMatch: checklyConfig.checks?.multiStepChecks?.testMatch,
      ignoreDirectoriesMatch: checklyConfig.checks?.ignoreDirectoriesMatch,
      checkDefaults: checklyConfig.checks,
      browserCheckDefaults: checklyConfig.checks?.browserChecks,
      multiStepCheckDefaults: checklyConfig.checks?.multiStepChecks,
      availableRuntimes: availableRuntimes.reduce((acc, runtime) => {
        acc[runtime.name] = runtime
        return acc
      }, <Record<string, Runtime>> {}),
      defaultRuntimeId: account.runtimeId,
      verifyRuntimeDependencies,
      checklyConfigConstructs,
      playwrightConfigPath: checklyConfig.checks?.playwrightConfigPath,
      include: checklyConfig.checks?.include,
      embeddedPackages: checklyConfig.bundle?.packages?.embed,
      playwrightChecks: checklyConfig.checks?.playwrightChecks,
      warnOnMissingCheckLocations: true,
    })
    const repoInfo = getGitInformation(project.repoUrl)
    const repoRoot = getGitRepoRoot()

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

    // The Node.js release each Playwright check runs on is part of the result,
    // read off the diff the preview or the deploy answers with.
    const nodeRequests = nodeVersionRequests(Object.values(projectBundle.data.check).map(({ construct }) => construct))
    const logNodeVersions = (diff: readonly DiffEntry[]): void => {
      for (const line of nodeVersionLines(nodeRequests, diff)) {
        this.log(line)
      }
    }

    const browserBundles: BrowserCheckBundle[] = Object.values(projectBundle.data.check)
      .map(({ bundle }) => bundle)
      .filter((bundle): bundle is BrowserCheckBundle => bundle instanceof BrowserCheckBundle)

    // Uploading is what produces the storage keys a deploy needs, and it is
    // deferred until the deploy has been confirmed: a preview describes the
    // code bundle and every snapshot by content hash, and a dry-run deploy
    // accepts a payload without keys, so finding out what a deploy would
    // change costs no uploads. `uploaded` tells `deployPayload` whether the
    // snapshots carry keys yet.
    let uploaded = false
    const uploadArtifacts = async () => {
      uploaded = true

      // The remote code bundle is only consumed by Playwright check suites (via
      // bundler.marker). If nothing registered files to bundle (e.g. a project of
      // only uptime monitors), there is nothing to upload — skip the store() to
      // avoid an unnecessary code-bundle upload.
      if (!bundler.isEmpty) {
        this.style.actionStart('Uploading Playwright tests')
        try {
          const storedArchive = await archive.store()
          bundler.updateMarker(storedArchive.key)
          this.style.actionSuccess()
        } catch (err) {
          this.style.actionFailure()
          throw err
        }
      }

      // The step is only announced when there is a snapshot to upload. Every
      // browser check gets its snapshot list either way, an empty one included.
      if (browserBundles.some(bundle => bundle.rawSnapshots?.length)) {
        this.style.actionStart('Uploading Playwright snapshots')
        try {
          for (const bundle of browserBundles) {
            bundle.snapshots = await uploadSnapshots(bundle.rawSnapshots)
          }
          this.style.actionSuccess()
        } catch (err) {
          this.style.actionFailure()
          throw err
        }
      } else {
        for (const bundle of browserBundles) {
          bundle.snapshots = []
        }
      }
    }

    // Synthesized on demand rather than once: the snapshot entries are copied
    // into the payload as values, so the payload sent after the upload has to
    // be built after it to carry the keys.
    //
    // The source files are parsed once, for the construct variables sent with
    // the payload and for the variable names the rendered plan uses.
    const sources = new SourceIndex()
    const constructVariables = deployConstructVariables(project, sources, repoRoot)
    const synthesize = (): ProjectSync =>
      ({ ...projectBundle.synthesize({ repoRoot, constructVariables, absoluteBasePath: Session.basePath }), repoInfo })
    // Every request carrying the payload goes through it, so that once an API
    // refuses `constructVariable` or the project's `basePath` the rest of the
    // run, the deploy of a plan previewed without it included, leaves it out.
    const laterFieldsFallback = new LaterDeployFieldsFallback()

    const projectPayload = synthesize()
    if (!projectPayload.resources.length) {
      if (preview) {
        // The empty preview is the result; where to read up is advice.
        this.log('No checks were detected.')
        this.logToStderr('More information on how to set up a Checkly CLI project is available at https://checklyhq.com/docs/cli/.')
        return
      } else {
        throw new Error('Failed to deploy your project. Unable to find constructs to deploy.\nMore information on how to set up a Checkly CLI project is available at https://checklyhq.com/docs/cli/.\n')
      }
    }

    if (debugBundle) {
      const output = JSON.stringify(projectPayload, null, 2)
      await fs.writeFile(debugBundleOutputFile, output, 'utf8')
      this.log(`Successfully wrote debug bundle to "${debugBundleOutputFile}".`)
      return
    }

    const summaryOptions = { prettyTypes: PRETTY_RESOURCE_TYPES, foldedTypes: NON_REPORTED_TYPES }
    // The refusal of a run whose plan would overwrite changes made in Checkly.
    // The way forward depends on which side should win, so both are named.
    const reportDrift = (drift: DriftedResource[], title: string): void => this.style.longError(title, [
      ...driftLines(drift, summaryOptions).map(line => `- ${line}`),
      '',
      'To keep these changes, run `npx checkly pull`, which shows them and can add many of them to your code. '
      + 'To discard them, deploy with --no-fail-on-drift.',
    ].join('\n'))
    const resourceCount = (count: number) => count === 1 ? '1 resource' : `${count} resources`
    // The refusal of a plan that leaves checks with no location, in the words
    // the preview prints it in.
    const reportStranded = (stranded: readonly StrandedCheck[], codeUpdate = false): void => {
      const { title, checks, fix } = strandedReport(stranded, project, { codeUpdate })
      this.style.longError(`${title} Nothing was deployed.`, [...checks.map(line => `- ${line}`), '', fix].join('\n'))
    }
    // Ask Checkly what this payload would change. Writes nothing, and needs no
    // upload: the payload describes the code bundle and every snapshot by
    // content hash.
    // `full` buys each changed resource's current state, which is what the
    // rendered construct diff (`--preview`, `--output`, the plan an interactive
    // run shows before asking) and the machine-readable envelope (`--dry-run`,
    // the `confirmation_required` an agent or CI run prints) show. Only a
    // forced deploy prints nothing of the kind, so only it skips paying for
    // the state.
    const detail = dryRun || preview || output || !force ? 'full' : 'changes'

    let plan: ProjectPreviewResponse | undefined
    // Set when the API has no preview endpoint, which also means it rejects the
    // payload fields that arrived with it.
    let previewNotSupported = false
    // With --no-plan the deploy applies to whatever the account looks like
    // when it runs: no plan, no token, and nothing to render before the prompt.
    if (planRequested) {
      this.style.actionStart('Checking what would change')
      try {
        plan = await laterFieldsFallback.send(() => projectPayload, payload => api.projects.preview(payload, {
          detail,
          preserveResources,
          pruneRelations,
          onStatus: message => this.style.actionStatus(message),
        }))
        this.style.actionSuccess()
      } catch (err: any) {
        this.style.actionFailure()
        // A 400 is Checkly refusing the payload itself, such as a Node.js
        // version no runner offers. The deploy routes refuse the same payload,
        // so the refusal is the outcome, in Checkly's own words.
        if (err instanceof ValidationError) {
          this.style.longError(
            preview ? 'Could not check what this deploy would change.' : 'Your project could not be deployed.',
            err,
          )
          this.exit(1)
        }
        // An API that has plans switched off is not one that predates them: it
        // knows the payload fields that arrived with the preview endpoint, so
        // the payload is not stripped of them.
        const plansDisabled = err instanceof ProjectPlanDisabledError
        previewNotSupported = err instanceof ProjectPreviewNotSupportedError
        const previewSupported = !previewNotSupported && !plansDisabled

        // --prune-unmanaged-relations deletes data, and without a plan nothing
        // can say what: an API that predates the preview endpoint would not
        // prune at all, and an API that would prune cannot be asked what it is
        // about to delete. Both are refused rather than silently downgraded.
        if (pruneRelations) {
          this.style.longError(
            previewSupported
              ? 'Could not check which relations --prune-unmanaged-relations would delete, so nothing was deployed.'
              : plansDisabled
                ? 'Checkly has deploy plans switched off at the moment, so relations cannot be pruned.'
                : 'This Checkly API cannot prune unmanaged relations yet.',
            previewSupported ? 'Try again in a moment.' : 'Re-run without --prune-unmanaged-relations.',
          )
          this.exit(1)
        }

        // A deploy pinned to a plan cannot proceed without knowing the plan.
        if (requestedPlanToken !== undefined) {
          this.style.longError(
            'Could not check the plan this deploy is pinned to.',
            previewSupported
              ? err.message
              : plansDisabled
                ? 'Checkly has deploy plans switched off at the moment; re-run without --plan-token.'
                : 'This Checkly API does not support deploy previews; re-run without --plan-token.',
          )
          this.exit(1)
        }

        // Without a plan nothing says what was changed in Checkly, and a run
        // that asked to be stopped by such changes must not overwrite them
        // unchecked.
        if (failOnDrift) {
          this.style.longError(
            previewSupported
              ? `Could not check whether anything was changed in Checkly, so nothing was deployed: ${err.message}`
              : plansDisabled
                ? 'Checkly has deploy plans switched off at the moment, '
                + 'so changes made in Checkly cannot be detected and nothing was deployed.'
                : 'This Checkly API cannot detect changes made in Checkly, so nothing was deployed.',
            previewSupported ? 'Try again in a moment.' : 'Re-run without --fail-on-drift.',
          )
          this.exit(1)
        }

        // Deploying without a reviewed plan beats not deploying at all: one
        // resource Checkly cannot read, or an API that is a version behind, must
        // not make a project undeployable. The run falls back to the coarser
        // dry-run diff and its delete guard, and sends no plan token.
        this.style.longWarning(
          previewSupported
            // Say which failure it was: the user is about to get a coarser answer
            // than a planned deploy gives and deserves to know why.
            ? `Could not check what this deploy would change: ${err.message}`
            : plansDisabled
              ? err.message
              // A 404 from this path means the endpoint is not there; whether that
              // is an API predating it or something else in the way, the CLI cannot
              // tell, so it says what it observed.
              : 'This Checkly API answered 404 for the deploy preview endpoint.',
          'Falling back to a summary of created, updated and deleted resources.',
        )
      }

      if (plan !== undefined && requestedPlanToken !== undefined && requestedPlanToken !== plan.planToken) {
        this.style.longError(
          'Your Checkly account no longer matches the plan this deploy is pinned to, so nothing was deployed.',
          'Re-run `checkly deploy --preview` to see the current plan.',
        )
        this.exit(1)
      }
    }

    // The payload goes out in the form the deploy route accepted before the
    // preview endpoint existed in exactly the two cases where the full one
    // cannot be sent: an API that does not have the endpoint rejects the fields
    // that arrived with it, and a run that skipped the uploads describes
    // snapshots it has no storage key for, which every write route requires.
    //
    // Not for every missing plan: a preview that failed transiently against a
    // current API leaves the fields perfectly acceptable, and stripping them
    // would blank the stored content hashes — making the NEXT deploy report
    // every Playwright suite and every snapshot-bearing check as changed.
    const deployPayload = (): ProjectSync =>
      previewNotSupported || !uploaded ? stripUnsupportedDeployFields(synthesize()) : synthesize()

    // A planned run learns from the preview call whether the API has the
    // endpoint, and with it whether the deploy route knows the fields that
    // arrived with it. A run without a plan — one started with --no-plan, or
    // a preview that failed for a reason other than a missing endpoint — does not, so a
    // payload the route refuses because of one of those fields is sent once
    // more in the older form; the rest of the run then sends that form too.
    // If the older form is refused as well, the refusal of the payload the
    // user asked for is the one that surfaces; any other failure of the
    // second attempt is its own and keeps its own handling. The older form
    // blanks the stored content hashes, which the next planned deploy reports
    // as a change to every Playwright check suite and every check with
    // snapshots — once, and worth a warning once a deploy has gone out that
    // way.
    let sentLegacyPayload = false
    const deployOrRetryLegacy = async (
      options: Parameters<typeof api.projects.deploy>[1],
    ): Promise<{ data: ProjectDeployResponse }> => {
      // A refusal of `constructVariable` or `basePath` alone is settled
      // inside `send`, which resends without the refused field; an API that predates the
      // preview endpoint then refuses one of its fields, and the older form
      // follows below.
      const send = () => laterFieldsFallback.send(deployPayload, payload => api.projects.deploy(payload, options))
      try {
        return await send()
      } catch (err: any) {
        if (plan !== undefined || previewNotSupported || !rejectsUnknownField(err, PREVIEW_ERA_FIELDS)) {
          throw err
        }
        previewNotSupported = true
        try {
          const result = await send()
          sentLegacyPayload = true
          return result
        } catch (retryErr: any) {
          if (retryErr instanceof ValidationError) {
            throw err
          }
          throw retryErr
        }
      }
    }

    // Without a plan, deletions are only visible in a dry-run deploy. It runs
    // before the uploads, like the preview: a run that is about to ask for
    // confirmation, or that only reports, must not leave a code bundle and
    // snapshots in storage for an answer that may be no. The dry run validates
    // the payload it is given, in which a code bundle it has not been handed a
    // key for is described by its path on disk and snapshots without a key are
    // left out, as it was before the preview endpoint existed. A storage key
    // the deploy route refuses is therefore caught by the deploy itself, after
    // the uploads, not by this dry run.
    let fallbackDiff: ProjectDeployResponse | undefined
    if (plan === undefined && (preview || dryRun || (!preserveResources && !force))) {
      this.style.actionStart('Verifying deployed state')
      try {
        const { data } = await deployOrRetryLegacy({
          dryRun: true,
          scheduleOnDeploy,
          preserveResources,
          onStatus: message => this.style.actionStatus(message),
        })
        fallbackDiff = data
        this.style.actionSuccess()
      } catch (err: any) {
        this.style.actionFailure()
        this.style.longError(`Your project could not be deployed.`, err)
        this.exit(1)
      }
    }

    // The plan as `--preview` prints it, which is also what a terminal sees
    // before it is asked. Without a plan, the dry run's findings are listed.
    const previewOf = ({ planToken, hint }: { planToken?: string, hint?: boolean } = {}) => renderPreview({
      heading: { title: 'Deploy preview', projectName: project.name, accountName: account.name },
      diff: plan?.diff ?? fallbackDiff?.diff ?? [],
      project,
      verbose,
      rendering: plan !== undefined
        ? { plan: plan.diff, local: projectPayload.resources, auxiliary: plan.auxiliary }
        : undefined,
      sources,
      planToken,
      stranded: plan?.stranded,
      hint,
    })
    const renderPlan = (planToken?: string): string => previewOf({ planToken }).text

    // Checked before anything is asked or uploaded, in every mode but a dry
    // run (see `failOnDrift`): a run that asked to be stopped by changes made
    // in Checkly is stopped whoever runs it. A plan exists here, since a run with --fail-on-drift that could not
    // get one has already failed. `--preview --fail-on-drift` doubles as a
    // drift check that deploys nothing: it prints the plan, then fails.
    if (failOnDrift && plan !== undefined) {
      const drift = findDeployDrift(plan.diff, summaryOptions)
      if (drift.length > 0) {
        if (preview) {
          this.log(renderPlan())
        }
        reportDrift(drift, preview
          ? `This deploy would overwrite changes made in Checkly to ${resourceCount(drift.length)}.`
          : `This deploy would overwrite changes made in Checkly to ${resourceCount(drift.length)}, `
            + 'so nothing was deployed.')
        this.exit(1)
      }
      const unbaselined = unbaselinedResources(plan.diff, summaryOptions)
      if (unbaselined > 0) {
        this.style.longWarning(
          `${resourceCount(unbaselined)} could not be checked for changes made in Checkly.`,
          'Checkly has no earlier planned deploy of them to compare with. '
          + 'A planned deploy records one, so later deploys can check them.',
        )
      }
    }

    if (preview && !dryRun) {
      this.log(renderPlan(plan?.planToken))
      logNodeVersions(plan?.diff ?? fallbackDiff?.diff ?? [])
      return
    }

    // A plan that would leave checks with no location is refused by Checkly,
    // so it is refused here, before anything is asked or uploaded. A dry run
    // reports it in its envelope instead (`preview.stranded`), as it reports
    // drift. The way out is to write the private locations into the code,
    // which a terminal is offered right away when the code can take them; the
    // update deploys nothing, and the next deploy plans afresh. The run
    // succeeds only when the code was updated.
    if (!dryRun && plan !== undefined && hasStranded(plan)) {
      // Offered only when it writes every location the checks would lose:
      // an update that leaves one out would not lift the refusal.
      const planned = !force && detectCliMode() === 'interactive' && hasWritableChanges(plan.diff, project)
        ? await planCodeUpdate(plan.diff, project, plan.auxiliary)
        : undefined
      const codeUpdate = planned !== undefined && coversStranded(planned, plan.stranded)
      reportStranded(plan.stranded, codeUpdate)
      if (codeUpdate) {
        this.logToStderr()
        const { action } = await prompt({
          name: 'action',
          type: 'select',
          message: 'Update your code instead?',
          choices: [
            { title: WRITE_BACK_TITLE, value: 'update' },
            { title: 'Cancel', value: 'cancel' },
          ],
          initial: 0,
        })
        // The update asks again before it writes, and says what it did.
        if (action === 'update' && await updateCode(plan.diff, project, this, plan.auxiliary, account.name, planned)) {
          this.exit(0)
        }
      }
      this.exit(1)
    }

    // Resources removed from code that the deploy deletes, as the plan or,
    // without one, the dry run found them. Undefined when neither ran (a
    // forced run without a plan), so nothing is known about them.
    const knownDiff = plan?.diff ?? fallbackDiff?.diff
    const deletions = knownDiff !== undefined ? collectDeletions(knownDiff) : undefined
    // Unmanaged alert channel subscriptions are deleted only when the run asks
    // for it, but then they are gone as well.
    const deletesAnything = (deletions?.length ?? 0) > 0
      || (knownDiff !== undefined && collectPrunedSubscriptions(knownDiff).length > 0)

    // What the deploy does as a whole, worded as the confirmation prompt words
    // it. The plan's own lines follow these. The scheduling threshold is left
    // out: few deploys reach it, and the deploy reports it when one does.
    // The plan the confirmation shows, without its hint on the relations the
    // project does not manage: the confirmation says what the deploy does
    // with them, as it does for the resources removed from code.
    // Rendered here, before it is known whether a terminal sees it, for the
    // kinds the line names, which agents read too. A run that shows no plan
    // must not fail on rendering one, so a failure leaves the line out and
    // a terminal is shown the plan as `--preview` renders it.
    let confirmPreview: PreviewOutput | undefined
    if (plan !== undefined) {
      try {
        confirmPreview = previewOf({ hint: false })
      } catch {
        // Left undefined: see above.
      }
    }
    const keptKinds = confirmPreview?.keptKinds
    const optionLines = [
      `Deploy project "${checklyConfig.projectName}" to account "${account.name}"`,
      scheduleOnDeploy
        ? `Schedule ${scheduleScope} checks after deploy`
        : 'Leave checks to run at their next scheduled time. '
          + 'Pass --schedule-on-deploy to schedule them right after the deploy instead',
      // Saying resources will be deleted when none are reads as a warning
      // about data loss that is not going to happen.
      ...preserveResources
        ? ['Keep any resources removed from code (and their run history) in your Checkly account, where you can manage them from the Checkly web app']
        : deletions === undefined || deletions.length > 0
          ? ['Delete any resources removed from code, losing their run history. Pass --preserve-resources to keep them in your Checkly account instead']
          : [],
      ...pruneRelations
        ? ['Delete the alert channel subscriptions on this project\'s checks and groups that the project '
          + 'does not manage']
        : [],
    ]
    // Kept relations are marked `!` in the plan a terminal is shown; an
    // agent reads no such marker.
    const keptLine = (marked: boolean): string[] =>
      keptKinds !== undefined ? [keptRelationsLine(keptKinds, marked)] : []

    // With a plan, every touched resource has a line; without one, only the
    // deletions the dry run found are known.
    const planLines = plan !== undefined
      ? planChangeLines(plan.diff, summaryOptions, {
          auxiliary: plan.auxiliary,
          references: referenceKeys(projectPayload.resources),
        })
      : (deletions ?? [])
          .map(({ resourceType, logicalId }) =>
            `Permanently delete ${PRETTY_RESOURCE_TYPES[resourceType] ?? resourceType}: ${logicalId}, `
            + 'losing its run history')

    // A plan with nothing to write has nothing to approve, so nobody is asked:
    // a terminal, an agent and a forced run all read that there are no changes
    // and carry on. The deploy is still sent, pinned to the plan's token like
    // any other. It writes no resource, but it records the deployment, renews
    // the deployed state the next plan compares against (which is what clears
    // the mark of a resource edited outside code once the code agrees with
    // it), and schedules the checks unless told not to. --dry-run keeps its
    // envelope, which a script reads the same way whatever the plan holds.
    const nothingToApply = plan !== undefined && planHasNoChanges(plan.diff, summaryOptions)
    // Except in a terminal, when the code can take something added in Checkly
    // that the deploy keeps (an alert channel the project does not manage, or
    // a private location on a plan from an API that keeps them): the deploy is then one of two things the user can do,
    // so they are asked which. The deploy is the choice Enter picks, since
    // such a relation is reported on every plan until the code or the account
    // changes, and a user who leaves it be should get what they got unasked.
    const nothingToApplyAlternatives = plan !== undefined && nothingToApply && !dryRun && !force
      && detectCliMode() === 'interactive'
      ? writeBackAlternatives(plan.diff, project, this, plan.auxiliary, account.name)
      : []

    if (nothingToApply && !dryRun && nothingToApplyAlternatives.length === 0) {
      this.log(renderPlan())
    } else {
      // The one confirmation of the command: the plan is known by now, so the
      // prompt, the agent envelope and --dry-run all describe the deploy that is
      // about to run rather than a deploy nobody has seen. A terminal gets the
      // plan rendered as `--preview` prints it, with the options under it; the
      // plan lines are not repeated there since the overview names every
      // resource. No plan-token footer: this run pins the token itself.
      const onlyRecords = nothingToApplyAlternatives.length > 0
      await this.confirmOrAbort({
        command: 'deploy',
        description: 'Deploy project to Checkly',
        changes: [...optionLines, ...keptLine(false), ...planLines],
        ...plan !== undefined
          ? {
              terminal: {
                plan: () => confirmPreview?.text ?? renderPlan(),
                changes: [...optionLines, ...keptLine(true)],
                ...onlyRecords
                  ? {
                      alternatives: nothingToApplyAlternatives,
                      applyTitle: 'Yes, deploy (records the deployment, changes nothing in Checkly)',
                      initialChoice: 'apply' as const,
                    }
                  : { alternatives: writeBackAlternatives(plan.diff, project, this, plan.auxiliary, account.name) },
              },
              question: onlyRecords ? 'Deploy?' : 'Apply these changes?',
            }
          : {},
        // The token rides along in the echoed command, so the confirming run
        // deploys the plan that was shown here and refuses a different one.
        flags: plan !== undefined ? { ...flags, 'plan-token': plan.planToken } : flags,
        flagMetadata: metadata.flags,
        // The command as such is not destructive, but this deploy is when it
        // deletes something.
        classification: {
          readOnly: Deploy.readOnly,
          destructive: Deploy.destructive || deletesAnything,
          idempotent: Deploy.idempotent,
        },
        ...plan !== undefined
          ? {
              preview: {
                planToken: plan.planToken,
                diff: reducePlanForAgent(plan.diff),
                ...hasStranded(plan) ? { stranded: plan.stranded } : {},
              },
            }
          : {},
      }, { force, dryRun })
    }

    await uploadArtifacts()

    const runDeploy = () => deployOrRetryLegacy({
      scheduleOnDeploy,
      scheduleOnDeployScope: scheduleScope as ScheduleOnDeployScope,
      scheduleOnDeployThreshold: scheduleThreshold === 'auto' ? undefined : scheduleThreshold,
      scheduleOnDeployMinFrequency: scheduleMinFrequency === 'auto' ? undefined : scheduleMinFrequency,
      preserveResources,
      pruneRelations,
      // Read when the deploy is sent, so that a run which planned again after
      // a stale plan is covered. Only a run that holds a plan asks the deploy
      // to apply one: without it the deploy writes every resource, as it did
      // before plans existed.
      plan: plan !== undefined,
      planToken: plan?.planToken,
      cancelInProgress,
      onProgress: progress => this.style.actionStatus(`${progress}% complete`),
      onStatus: message => this.style.actionStatus(message),
    })

    try {
      // "Deploying" right under "No changes" would read as a contradiction.
      this.style.actionStart(nothingToApply ? 'Recording the deployment' : 'Deploying project')
      let data: ProjectDeployResponse
      try {
        ({ data } = await runDeploy())
      } catch (err) {
        // A run that showed nobody a plan has nothing to protect: rather than
        // failing a pipeline because someone touched the account while the code
        // bundle was uploading, it plans again and deploys that. A pinned run,
        // or one a person confirmed, is refused instead — see the catch below.
        // A run without a plan sent no token, so it cannot be told its plan
        // went stale; the guard keeps it out of the re-plan regardless.
        if (!(err instanceof ProjectPlanStaleError) || !force || requestedPlanToken !== undefined || !planRequested) {
          throw err
        }
        this.style.actionStatus('Your Checkly account changed; checking again and deploying the current plan')
        plan = await laterFieldsFallback.send(
          deployPayload,
          payload => api.projects.preview(payload, { detail, preserveResources, pruneRelations }),
        )
        // An account that moved under the deploy most likely moved because
        // someone changed it in Checkly, which is what the drift check is for.
        const drift = failOnDrift ? findDeployDrift(plan.diff, summaryOptions) : []
        if (drift.length > 0) {
          throw new DriftDetectedError(drift)
        }
        // A private location added in Checkly meanwhile can be the last one
        // a check runs from.
        if (hasStranded(plan)) {
          throw new StrandedChecksError(plan.stranded)
        }
        ;({ data } = await runDeploy())
      }
      this.style.actionSuccess()
      if (sentLegacyPayload) {
        this.style.longWarning(
          'This Checkly API does not know the fields the preview endpoint added, so the deploy was sent without them.',
          'The next planned deploy reports every Playwright check suite and every check with snapshots as changed.',
        )
      }
      // Judged on what the deploy answered, not on the plan it started from: a
      // forced run that planned again after the account moved may have written
      // something after all.
      const wroteNothing = plan !== undefined && planHasNoChanges(data.diff, summaryOptions)
      if (output && !wroteNothing) {
        // The deploy response names every resource with its id; the plan the
        // deploy was confirmed against is where each one's deployed state is.
        // No heading: the success line that follows names the project and account.
        this.log(formatPreview({
          done: true,
          diff: data.diff,
          project,
          verbose,
          rendering: plan !== undefined
            ? { plan: plan.diff, local: projectPayload.resources, auxiliary: plan.auxiliary }
            : undefined,
          sources,
        }))
      }
      // --output lists the deletions with everything else. Any other run names
      // them here: a deletion cannot be undone, and a forced run showed no plan.
      // Read off what the deploy answered, which is what was in fact deleted.
      const deleted = output ? [] : deletedLines(data.diff)
      if (deleted.length > 0) {
        this.log(deleted.join('\n'))
      }
      await setTimeout(500)
      // The checks Checkly marked with whether it scheduled them; none from an
      // API that predates the marks.
      const markedChecks = data.diff.filter(entry => entry.scheduled !== undefined)
      if (wroteNothing) {
        // Scheduling is the one thing such a deploy visibly does, so it is said.
        // Without marks it is counted on what was sent and can be scheduled: a
        // deploy that changed nothing schedules only under the `all` scope, a
        // testOnly check is in the project but not in the deploy, and a
        // heartbeat monitor waits for pings instead of running.
        const heartbeats = project.getHeartbeatLogicalIds()
        const scheduled = markedChecks.length > 0
          ? markedChecks.some(entry => entry.scheduled)
          : (data.scheduled ?? scheduleOnDeploy)
            && scheduleScope === 'all'
            && Object.keys(projectBundle.data.check).some(logicalId => !heartbeats.includes(logicalId))
        this.log(`Project "${project.name}" is up to date.${scheduled ? ' Checks were scheduled to run.' : ''}`)
      } else {
        this.log(`Successfully deployed project "${project.name}" to account "${account.name}".`)
      }
      logNodeVersions(data.diff)
      // Checkly schedules none of a deploy's checks when there are more than
      // the threshold allows, which is worth a warning. Otherwise it may still
      // leave some out, such as the ones that already run often; a notice
      // lists those, kept short so that it does not push people into relaxing
      // the limits. A deploy that asked for no scheduling hears about neither,
      // and the checks a deploy left unchanged are what the scope leaves out
      // by design, not something to report.
      const notScheduled = scheduleOnDeploy
        ? markedChecks.filter(entry =>
            entry.scheduled === false
            && entry.scheduleSkippedReason !== 'NOT_REQUESTED'
            && entry.scheduleSkippedReason !== 'UNCHANGED',
          )
        : []
      if (scheduleOnDeploy && data.scheduled === false) {
        // Set apart from the line above, which ends without one. The blank
        // line belongs to the warning, so it goes to stderr with it.
        this.logToStderr()
        this.style.longWarning('Checks were not scheduled', [
          'This deploy would have scheduled more checks than the scheduling threshold allows.',
          '',
          'All checks will run at their next scheduled time.',
          '',
          'Helpful options:',
          ...scheduleScope === 'all'
            ? [
                '  --schedule-on-deploy-scope=changed',
                '    Only schedule the checks the deploy changed.',
                '',
              ]
            : [],
          '  --schedule-on-deploy-threshold=<number>',
          '    Change the threshold to a suitable number of checks.',
          '',
          '  --schedule-on-deploy-min-frequency=<number>',
          '    Only schedule checks that run less often than the specified frequency',
          '    (in minutes), reducing the number of scheduled checks.',
          '',
          '  For a full list of options, pass --help.',
        ].join('\n'))
      } else if (notScheduled.length > 0) {
        this.logToStderr()
        this.style.longInfo('Some checks were not scheduled', [
          'The checks will run at their next scheduled time.',
          '',
          'Not scheduled:',
          ...Object.entries(countBy(notScheduled, entry => entry.scheduleSkippedReason ?? 'UNKNOWN'))
            .map(([reason, count]) => `- ${describeNotScheduled(reason, count)}`),
        ].join('\n'))
      }

      // Print the ping URL for heartbeat checks. Awaited, so that the lines are
      // part of the run's output. The deploy has been written by now: a failed
      // fetch is a warning about that one check, never a failed deploy.
      const heartbeatLogicalIds = project.getHeartbeatLogicalIds()
      const heartbeatChecks = data.diff.filter(check => heartbeatLogicalIds.includes(check.logicalId))

      for (const { logicalId, physicalId } of heartbeatChecks) {
        try {
          const { data: { pingUrl, name } } = await api.heartbeatCheck.get(physicalId as string)
          this.log(`Ping URL of heartbeat check ${chalk.green(name)} is ${chalk.italic.underline.blue(pingUrl)}.`)
        } catch (err: any) {
          this.style.longWarning(
            `The project was deployed, but the ping URL of heartbeat check "${logicalId}" could not be retrieved.`,
            err,
          )
        }
      }
    } catch (err: any) {
      this.style.actionFailure()
      if (err instanceof DriftDetectedError) {
        reportDrift(err.drift, 'Your Checkly account changed while this deploy was being prepared, and the current '
        + `plan would overwrite changes made in Checkly to ${resourceCount(err.drift.length)}, `
        + 'so nothing was deployed.')
      } else if (err instanceof StrandedChecksError) {
        reportStranded(err.stranded)
      } else if (err instanceof ProjectPlanStaleError) {
        // Nothing was written. The way out is another run, which previews
        // afresh: this run's token describes a state Checkly has left behind,
        // so sending it again would be refused again.
        if (err.diff.length) {
          // The current plan is the failure report's context: stderr.
          this.logToStderr(formatPreview({
            heading: { title: 'Current plan', projectName: project.name, accountName: account.name },
            diff: err.diff,
            project,
            verbose,
            sources,
          }))
          this.style.longError(
            // A plan with nothing to apply was confirmed by nobody.
            nothingToApply
              ? 'Your Checkly account changed after the plan found no changes, so nothing was deployed.'
              : 'Your Checkly account changed while this deploy was being confirmed, so nothing was deployed.',
            'The plan above is the current one. Re-run `checkly deploy` to review and deploy it.',
          )
        } else {
          // A refusal with no plan attached: the account moved for a reason the
          // error itself explains, and there is nothing to print above.
          this.style.longError(
            `${err.message} Nothing was deployed.`,
            'Re-run `checkly deploy` to see the current plan and deploy it.',
          )
        }
      } else if (plan !== undefined && err instanceof ValidationError && err.data.code === DEPLOY_PLAN_DISABLED) {
        // The plan was made, and plans were switched off before the deploy
        // that applies it arrived. The refusal is worded for whoever sent a
        // token; this run pinned its own.
        this.style.longError(
          'Checkly switched deploy plans off while this deploy was being prepared, so nothing was deployed.',
          requestedPlanToken !== undefined || pruneRelations
            ? 'Re-run the command without --plan-token and --prune-unmanaged-relations. '
            + 'While plans are switched off it deploys without one.'
            : 'Re-run the command. While plans are switched off it deploys without one.',
        )
      } else if (err instanceof ProjectDeployCancelledError) {
        this.style.longError('Your deployment was cancelled.', err.message)
      } else if (err instanceof ConflictError) {
        // deploy() waits-and-retries behind an in-progress deployment, so a 409
        // only reaches here once that wait exceeded its deadline.
        this.style.longError(
          'A deployment for this project is still in progress.',
          'Try again later, or re-run with `--cancel-in-progress-deployment` to '
          + 'cancel the running deployment and deploy now.',
        )
      } else {
        this.style.longError(`Your project could not be deployed.`, err)
      }
      this.exit(1)
    }
  }
}

function collectDeletions (diff: DiffEntry[]): Array<{ resourceType: string, logicalId: string }> {
  return diff
    .filter(change =>
      change.action === ResourceDeployStatus.DELETE
      // A resource the project no longer declares, not a relation it never
      // managed: pruning those is reported under its own heading.
      && change.origin !== 'unmanaged'
      // A reference (`fromId()`) removed from code: the deploy drops the
      // reference only, and the resource stays in Checkly.
      && change.member !== false
      && !NON_REPORTED_TYPES.some(t => t === change.type),
    )
    .map(({ type, logicalId }) => ({ resourceType: type, logicalId }))
    .sort((a, b) =>
      a.resourceType.localeCompare(b.resourceType) || a.logicalId.localeCompare(b.logicalId),
    )
}

/** The alert channel subscriptions the project does not manage that a pruning deploy deletes. */
function collectPrunedSubscriptions (diff: DiffEntry[]): DiffEntry[] {
  return diff.filter(entry => isPrunedRelation(entry) && !isPrunedPrivateLocation(entry))
}

/** What a finished deploy deleted, as its outcome names it: a heading and one line per deletion, or nothing. */
function deletedLines (diff: DiffEntry[]): string[] {
  const named = (type: string, logicalId: string) => `  - ${PRETTY_RESOURCE_TYPES[type] ?? type}: ${logicalId}`
  const resources = collectDeletions(diff)
  const subscriptions = collectPrunedSubscriptions(diff)
  const lines: string[] = []
  if (resources.length > 0) {
    lines.push(
      `Permanently deleted ${resources.length} ${resources.length === 1 ? 'resource' : 'resources'} `
      + 'removed from code, losing any run history:',
      ...resources.map(({ resourceType, logicalId }) => named(resourceType, logicalId)),
    )
  }
  if (subscriptions.length > 0) {
    lines.push(
      `Deleted ${subscriptions.length} alert channel ${subscriptions.length === 1 ? 'subscription' : 'subscriptions'} `
      + 'not managed by this project, from:',
      // The check or group they hung off says more than their own ids. One that
      // lost several is named once.
      ...new Set(subscriptions.map(({ type, logicalId, foldedInto }) =>
        named(foldedInto?.type ?? type, foldedInto?.logicalId ?? logicalId))),
    )
  }
  return lines
}

function countBy<T> (items: T[], key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const item of items) {
    counts[key(item)] = (counts[key(item)] ?? 0) + 1
  }
  return counts
}

/** One line of the not-scheduled notice: how many checks a skip reason left out. */
function describeNotScheduled (reason: string, count: number): string {
  const checks = count === 1 ? '1 check' : `${count} checks`
  switch (reason) {
    case 'MIN_FREQUENCY':
      return `${checks} that ${count === 1 ? 'runs' : 'run'} more often than the minimum frequency allows`
    default:
      // A reason this CLI does not know yet, from a newer Checkly API: named
      // as the API reports it.
      return `${checks} for another reason (${reason})`
  }
}
