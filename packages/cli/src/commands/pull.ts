import { createHash } from 'node:crypto'

import { Flags } from '@oclif/core'

import * as api from '../rest/api.js'
import { AuthCommand } from './authCommand.js'
import { parseProject } from '../services/project-parser.js'
import { loadChecklyConfig, resolveDependencyCacheVersion } from '../services/checkly-config-loader.js'
import { Session } from '../constructs/index.js'
import { splitConfigFilePath, getGitInformation, getGitRepoRoot } from '../services/util.js'
import commonMessages from '../messages/common-messages.js'
import { dryRunFlag, forceFlag } from '../helpers/flags.js'
import { detectCliMode } from '../helpers/cli-mode.js'
import {
  type DiffEntry,
  ProjectPlanDisabledError,
  ProjectPreviewNotSupportedError,
  type ProjectPreviewResponse,
} from '../rest/projects.js'
import { NON_REPORTED_TYPES, PRETTY_RESOURCE_TYPES } from '../services/deploy-diff/preview-output.js'
import {
  type DriftedResource, findDrift, RELATION_LISTS, unbaselinedResources,
} from '../services/deploy-diff/plan-summary.js'
import {
  formatWriteBackPreview,
  formatWriteBackSkipped,
  formatWriteBackUpdated,
  writeBackChangeLines,
  writeBackExtent,
  writeBackSkipLines,
} from '../services/write-back/output.js'
import {
  applyWriteBack, planWriteBack, WriteBackFiles, type WriteBackPlan, type WriteBackSkip,
} from '../services/write-back/plan.js'
import { Bundler } from '../services/check-parser/bundler.js'
import { Runtime } from '../runtimes/index.js'

const summaryOptions = { prettyTypes: PRETTY_RESOURCE_TYPES, foldedTypes: NON_REPORTED_TYPES }

/**
 * Writes the changes made in Checkly to this project's resources into the
 * code: what an interactive `checkly deploy` offers as "update my code", as a
 * command of its own that also runs unattended. Checkly's deploy plan says
 * which properties moved in the account since the last planned deploy; the
 * write-back turns those it knows the construct's spelling of into edits of
 * the source files. Nothing is deployed.
 *
 * The diff it shows is oriented for a pull, the reverse of the deploy plan:
 * `-` is the code as it is, `+` is the value from Checkly that replaces it.
 */
export default class Pull extends AuthCommand {
  static coreCommand = true
  static hidden = false
  // Changes nothing in the Checkly account, but overwrites values in the
  // project's source files, a local edit of the same property included,
  // which is lost unless it was committed.
  static readOnly = false
  static destructive = true
  static idempotent = true
  static description = 'Update your code with the changes made in Checkly.'

  static flags = {
    'force': forceFlag(),
    'dry-run': dryRunFlag(),
    'plan-token': Flags.string({
      description: 'Update the code only if the plan still matches this token from an earlier run. '
        + 'Aborts if anything changed in your Checkly account or your code since then.',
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
  }

  async run (): Promise<void> {
    const { flags, metadata } = await this.parse(Pull)
    const {
      force,
      'dry-run': dryRun,
      'plan-token': requestedPlanToken,
      config: configFilename,
      'verify-runtime-dependencies': verifyRuntimeDependencies,
    } = flags

    const { configDirectory, configFilenames } = splitConfigFilePath(configFilename)
    const {
      config: checklyConfig,
      constructs: checklyConfigConstructs,
      diagnostics: configDiagnostics,
    } = await loadChecklyConfig(configDirectory, configFilenames)
    const account = this.account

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

    // Checkly compares the payload the code would deploy with the account;
    // a project that would not deploy cannot be compared accurately.
    await this.validateProject(project, { configDiagnostics })

    // Bundled as a deploy bundles it, so that the payload describes the code
    // bundle and the snapshots by the same content hashes a deploy would send
    // and they do not read as changes. Nothing is uploaded.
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

    // Without construct variables on purpose: a preview stores nothing, and only a deploy keeps them.
    const payload = { ...projectBundle.synthesize({ repoRoot }), repoInfo }
    if (!payload.resources.length) {
      throw new Error('Failed to pull changes into your project. Unable to find constructs in it.\n'
        + 'More information on how to set up a Checkly CLI project is available at https://checklyhq.com/docs/cli/.\n')
    }

    this.style.actionStart('Checking what was changed in Checkly')
    let plan: ProjectPreviewResponse
    try {
      // `full` carries each changed resource's current state in Checkly,
      // which is where the values written into the code come from.
      plan = await api.projects.preview(payload, {
        detail: 'full',
        preserveResources: false,
        pruneRelations: false,
        onStatus: message => this.style.actionStatus(message),
      })
      this.style.actionSuccess()
    } catch (err: any) {
      this.style.actionFailure()
      // The deploy plan is what says which properties moved in Checkly, so
      // without one there is nothing to pull, and no fallback.
      if (err instanceof ProjectPlanDisabledError) {
        this.style.longError('Checkly has deploy plans switched off at the moment, so nothing can be pulled.', err.message)
      } else if (err instanceof ProjectPreviewNotSupportedError) {
        this.style.longError(
          'This Checkly API cannot report changes made in Checkly, so nothing can be pulled.',
          'It answered 404 for the deploy preview endpoint.',
        )
      } else {
        this.style.longError('Could not check what was changed in Checkly.', err)
      }
      this.exit(1)
    }

    const cwd = process.cwd()
    // Both plans below read each file once, from the same texts.
    const options = { diff: plan.diff, project, cwd, auxiliary: plan.auxiliary, files: new WriteBackFiles() }
    // The names a `fromId()` element carries as a comment come from the
    // preview, and may change between the preview and the confirming run
    // without changing what the pull does: the token is taken from a plan
    // without them, and only an element to name costs a second plan with
    // them, which is what is shown and written. It plans from the texts the
    // first read, so the token covers the files it writes.
    const unnamed = await planWriteBack(options)
    const planned = Object.values(unnamed.nameable).every(ids => ids.length === 0)
      ? unnamed
      : await planWriteBack({ ...options, nameReferences: true })
    // What the write-back does not cover is listed with what has to be
    // edited by hand: a resource deleted in Checkly, which has no property to
    // write (the code decides whether it goes or is deployed again), and
    // relations changed in Checkly that the write-back neither wrote nor
    // refused (`relationSkips`).
    const deleted = findDrift(plan.diff, summaryOptions).filter(resource => resource.deleted)
    const writeBack = {
      ...planned,
      skipped: [
        ...planned.skipped,
        ...deleted.map(({ type, logicalId }) => ({
          type, logicalId, reason: 'deleted in Checkly; remove it from your code, or deploy to create it again',
        })),
        ...relationSkips(plan.diff, deleted, planned),
      ],
    }

    // Checkly's plan token describes the account alone, so the token this
    // command pins also covers the edits it would make: a confirming run
    // whose code changed in between would write something nobody approved.
    const token = pullToken(plan.planToken, unnamed)
    if (requestedPlanToken !== undefined && requestedPlanToken !== token) {
      this.style.longError(
        'Your Checkly account or your code no longer matches the plan this pull is pinned to, so nothing was changed.',
        'Re-run `checkly pull` to see what it would change now.',
      )
      this.exit(1)
    }

    const unbaselined = unbaselinedResources(plan.diff, summaryOptions)
    if (unbaselined > 0) {
      this.style.longWarning(
        `${unbaselined === 1 ? '1 resource' : `${unbaselined} resources`} could not be checked for changes made in Checkly.`,
        'Checkly has no earlier planned deploy of them to compare with. '
        + 'A planned deploy records one, so later pulls can check them.',
      )
    }

    // What the pull cannot write, said wherever its outcome is.
    const notes = writeBack.skipped.length > 0 ? [formatWriteBackSkipped({ writeBack, project, cwd })] : []
    const extent = writeBackExtent(writeBack)

    // With nothing to write there is nothing to approve: every mode reads the
    // same outcome. A dry run keeps its envelope, which a script reads the
    // same way whatever the plan holds.
    if (writeBack.applied.length === 0 && !dryRun) {
      if (notes.length === 0) {
        this.log(unbaselined > 0
          ? 'Nothing to pull: none of the resources that could be checked was changed in Checkly.'
          : `Nothing was changed in Checkly since the last deploy of project "${project.name}".`)
        return
      }
      notes.forEach(note => this.log(note))
      this.log('Nothing in the code could be updated automatically, so nothing was changed.')
      return
    }

    // Shown only in a terminal that is asked, which the result then does not
    // repeat.
    const prompted = !force && !dryRun && detectCliMode() === 'interactive'

    await this.confirmOrAbort({
      command: 'pull',
      description: 'Update your code with the changes made in Checkly',
      changes: [
        ...writeBackChangeLines({ writeBack, project }),
        ...writeBackSkipLines({ writeBack, project }),
      ],
      terminal: {
        plan: () => [
          formatWriteBackPreview({ writeBack, project, cwd, accountName: account.name }),
          ...notes,
        ].join('\n'),
        // One line, which the prompt prints after "This will ".
        changes: [`write ${extent} with the values from account "${account.name}"`],
      },
      question: 'Write these changes to your code?',
      // The token rides along in the echoed command, so the confirming run
      // writes what was shown here and refuses if either side moved.
      flags: { ...flags, 'plan-token': token },
      flagMetadata: metadata.flags,
      classification: {
        readOnly: Pull.readOnly,
        destructive: Pull.destructive,
        idempotent: Pull.idempotent,
      },
    }, { force, dryRun })

    try {
      await applyWriteBack(writeBack)
    } catch (err: any) {
      // What has to be edited by hand is true whether or not the write went
      // through, so it is still said, as part of the error report.
      notes.forEach(note => this.logToStderr(note))
      // The error names the files already rewritten, if any.
      this.style.longError('Could not update your code.', err.message, { cause: err })
      this.exit(1)
    }

    if (prompted) {
      this.log(`Updated ${extent}.`)
    } else {
      this.log(formatWriteBackUpdated({ writeBack, project, cwd }))
      notes.forEach(note => this.log(note))
    }
    // Deploying the pulled code changes nothing in Checkly, and records the
    // state that later plans compare with.
    this.logToStderr('Review with `git diff`, then run `npx checkly deploy` to record the pulled state.')
  }
}

/** What the elements of a check's or group's relation list are, as a reader knows them. */
const RELATION_NAMES: Record<string, string> = {
  alertChannels: 'alert channel subscriptions',
  privateLocations: 'private location assignments',
}

/**
 * One "not updated" entry per check or group whose relations were changed in
 * Checkly in a way the write-back did not deal with. The write-back edits
 * the owner's `alertChannels` or `privateLocations` list from the changes
 * Checkly folds onto the owner, and says which it wrote, refused or found
 * the code holding already (`WriteBackPlan.handledRelations`); a relation whose
 * folded changes are all among those needs no second line. What remains is
 * drift only the relation's own entry carries (an older Checkly reports a
 * change made there on the owner as the code's), a relation the code
 * declares outside the list, or an owner the write-back skipped as a whole;
 * leaving it out would let a pull report nothing changed while a deploy
 * reports drift.
 */
function relationSkips (
  diff: readonly DiffEntry[],
  deleted: readonly DriftedResource[],
  writeBack: Pick<WriteBackPlan, 'handledRelations'>,
): WriteBackSkip[] {
  const skips = new Map<string, WriteBackSkip>()
  for (const entry of diff) {
    // A relation without the check or group it belongs to has nothing to
    // be named by; the write-back reports it on its own.
    const owner = entry.foldedInto
    if (owner === undefined || findDrift([entry], summaryOptions).length === 0) {
      continue
    }
    // A check or group deleted in Checkly lost its relations with it.
    if (deleted.some(resource => resource.type === owner.type && resource.logicalId === owner.logicalId)) {
      continue
    }
    const list = RELATION_LISTS[entry.type]
    // The write-back wrote, refused or found in the code every change
    // Checkly folded onto the owner for this element.
    if (writeBack.handledRelations.has(`${entry.type}:${entry.logicalId}`)) {
      continue
    }
    const what = (list !== undefined ? RELATION_NAMES[list] : undefined) ?? entry.type
    skips.set(`${owner.type}:${owner.logicalId}:${what}`, {
      type: owner.type,
      logicalId: owner.logicalId,
      reason: `${what} changed in Checkly`,
    })
  }
  return [...skips.values()]
}

/**
 * The token a confirming run must match: Checkly's plan token, which
 * describes the account alone, joined with a digest of the edits this run
 * would make (each file as read and as it would be written), so that a
 * change to either side refuses the confirmation.
 */
function pullToken (planToken: string, writeBack: Pick<WriteBackPlan, 'files'>): string {
  const digest = createHash('sha256')
  for (const file of writeBack.files) {
    digest.update(file.path).update('\0').update(file.original).update('\0').update(file.text).update('\0')
  }
  return `${planToken}.${digest.digest('base64url').slice(0, 22)}`
}
