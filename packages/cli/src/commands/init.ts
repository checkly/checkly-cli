import chalk from 'chalk'
import { Flags } from '@oclif/core'

import { BaseCommand } from './baseCommand.js'
import { detectCliMode, type CliMode } from '../helpers/cli-mode.js'
import { wrap } from '../helpers/wrap.js'
import {
  PLATFORM_TARGETS,
  canonicalPlatform,
  resolvePlatformTarget,
  readSkillFile,
  writeSkillToTarget,
} from '../services/skills.js'
import {
  detectProjectContext,
  type ProjectContext,
  type SkillInstallResult,
  runSkillInstallStep,
  refreshSkill,
  runDepsInstall,
  createConfig,
  copyChecks,
  loadPromptTemplate,
  displayStarterPrompt,
  makeOnCancel,
  successMessage,
  greeting,
  footer,
  agentFooter,
  noSkillWarning,
  existingProjectFooter,
  localCliNote,
} from '../helpers/onboarding/index.js'
import { prompt } from '../helpers/prompts.js'

const VALID_TARGETS = Object.keys(PLATFORM_TARGETS)

function sanitizePackageName (name: string): string {
  const sanitized = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')

  return sanitized || 'checkly-project'
}

interface ExplicitSkillState {
  error: string | null
  result: SkillInstallResult | null
}

interface ProjectSetupResult {
  context: ProjectContext
  error: string | null
  ok: boolean
}

export default class Init extends BaseCommand {
  static description = 'Initialize Checkly in your project'
  static examples = [
    '$ npx checkly init',
    '$ npx checkly init --target claude',
    '$ CI=true npx checkly init',
  ]

  static hidden = false
  static coreCommand = true
  static idempotent = true

  static flags = {
    target: Flags.string({
      char: 't',
      description: `Install the Checkly skill for a specific AI agent (${VALID_TARGETS.join(', ')}).`,
    }),
  }

  async run (): Promise<void> {
    const { flags } = await this.parse(Init)
    const cliMode = detectCliMode()
    const projectDir = process.cwd()
    // init is a wizard: its human output (banner, status lines, starter
    // prompt, footers) is chatter, so it goes to stderr. Agent mode prints
    // its JSON result with this.log, keeping stdout machine-readable.
    const log = (msg: string) => this.logToStderr(msg)
    const explicitSkillState = await this.installExplicitTargetSkill(
      flags.target, log,
    )

    let context = detectProjectContext(projectDir)
    context = await this.ensureProjectPackageJson(
      projectDir, context, cliMode, log,
    ) ?? context

    if (!context.isExistingProject) {
      return
    }

    if (cliMode === 'agent') {
      await this.runAgentMode(
        projectDir, context, explicitSkillState,
      )
      return
    }

    if (cliMode === 'ci') {
      await this.runCiMode(
        projectDir,
        context,
        explicitSkillState,
        log,
      )
      return
    }

    log(greeting(this.config.version))

    if (context.hasChecklyConfig) {
      await this.runExistingProjectFlow(
        context, log, explicitSkillState.result,
      )
    } else {
      await this.runNewProjectFlow(
        projectDir, context, log, explicitSkillState.result,
      )
    }
  }

  // ─── NEW PROJECT ────────────────────────────────────────────

  private async runNewProjectFlow (
    projectDir: string,
    context: ProjectContext,
    log: (msg: string) => void,
    explicitSkillResult: SkillInstallResult | null,
  ): Promise<void> {
    const { wantAgent } = await prompt({
      type: 'confirm',
      name: 'wantAgent',
      message:
        'Do you want your AI agent to set up Checkly?',
      initial: true,
    }, { onCancel: makeOnCancel(log) })

    if (wantAgent) {
      await this.runAIPath(
        projectDir, context, log, explicitSkillResult,
      )
    } else {
      await this.runManualPath(projectDir, context, log)
    }
  }

  private async runAIPath (
    projectDir: string,
    context: ProjectContext,
    log: (msg: string) => void,
    explicitSkillResult: SkillInstallResult | null,
  ): Promise<void> {
    const skillResult = explicitSkillResult
      ?? await runSkillInstallStep(log)

    if (!skillResult.installed) {
      log(noSkillWarning())
    }

    const setupResult = await this.ensureProjectSetup(
      projectDir, context, log,
    )
    if (!setupResult.ok) {
      return
    }

    const promptText = await this.loadStarterPrompt(
      projectDir, context,
    )
    const copiedPrompt = await displayStarterPrompt(promptText, log)
    log(agentFooter(
      skillResult.platform,
      context.hasPlaywrightConfig,
      copiedPrompt,
    ))
  }

  private async runManualPath (
    projectDir: string,
    context: ProjectContext,
    log: (msg: string) => void,
  ): Promise<void> {
    const setupResult = await this.ensureProjectSetup(
      projectDir, context, log,
    )
    if (!setupResult.ok) {
      return
    }

    const { wantExamples } = await prompt({
      type: 'confirm',
      name: 'wantExamples',
      message: 'Add some demo checks to get started?',
      initial: true,
    }, { onCancel: makeOnCancel(log) })

    if (wantExamples) {
      copyChecks(projectDir, log)
    }

    log(footer(context.hasPlaywrightConfig))
  }

  // ─── EXISTING PROJECT ───────────────────────────────────────

  private async runExistingProjectFlow (
    context: ProjectContext,
    log: (msg: string) => void,
    explicitSkillResult: SkillInstallResult | null,
  ): Promise<void> {
    log(chalk.dim('  Checkly is already configured.\n'))

    if (explicitSkillResult?.installed) {
      log(existingProjectFooter(context.hasPlaywrightConfig))
      return
    }

    if (context.hasSkillInstalled) {
      log(chalk.dim(
        '  Updating skills to the latest version...',
      ))
      for (const skillPath of context.skillPaths) {
        const result = await refreshSkill(skillPath, log)
        if (result.installed) {
          log(successMessage(
            `Skill updated at ${result.targetPath}`,
          ))
        }
      }
    } else {
      await runSkillInstallStep(log)
    }

    log(existingProjectFooter(context.hasPlaywrightConfig))
  }

  // ─── HELPERS ────────────────────────────────────────────────

  private loadStarterPrompt (
    projectDir: string,
    context: ProjectContext,
  ): Promise<string> {
    const templateName = context.hasPlaywrightConfig
      ? 'playwright'
      : 'base'

    const variables: Record<string, string> = {
      projectPath: projectDir,
    }
    if (context.playwrightConfigPath) {
      variables.playwrightConfigPath =
        context.playwrightConfigPath
    }
    return loadPromptTemplate(templateName, variables)
  }

  private async installExplicitTargetSkill (
    target: string | undefined,
    log: (msg: string) => void,
  ): Promise<ExplicitSkillState> {
    if (!target) {
      return { error: null, result: null }
    }

    const targetDir = resolvePlatformTarget(target)
    if (!targetDir) {
      this.error(
        `Unknown target "${target}". `
        + `Available: ${VALID_TARGETS.join(', ')}`,
      )
    }

    try {
      const content = await readSkillFile()
      const targetPath = await writeSkillToTarget(
        targetDir, content,
      )
      log(successMessage(
        `Installed Checkly skill to ${targetPath}`,
      ))
      return {
        error: null,
        result: {
          installed: true,
          platform: canonicalPlatform(target),
          targetPath,
        },
      }
    } catch (error: any) {
      const message = error.message || String(error)
      log(chalk.red(
        `Could not install skill: ${message}`,
      ))
      return { error: message, result: null }
    }
  }

  private async ensureProjectPackageJson (
    projectDir: string,
    context: ProjectContext,
    cliMode: CliMode,
    log: (msg: string) => void,
  ): Promise<ProjectContext | null> {
    if (context.isExistingProject) {
      return context
    }

    if (cliMode === 'interactive') {
      const { createPkg } = await prompt({
        type: 'confirm',
        name: 'createPkg',
        message: 'No package.json found. Create one?',
        initial: true,
      }, { onCancel: makeOnCancel(log) })

      if (!createPkg) {
        return null
      }
    }

    // Agents and CI cannot answer the prompt, so mirror its default and
    // create the package.json. Agent mode must only ever print JSON.
    if (cliMode !== 'agent') {
      await this.createPackageJson(projectDir, log)
      return detectProjectContext(projectDir)
    }

    try {
      await this.createPackageJson(projectDir, () => {})
      return detectProjectContext(projectDir)
    } catch (error: any) {
      return this.exitWithAgentError(
        `Could not create package.json: ${error.message || String(error)}`,
      )
    }
  }

  private async createPackageJson (
    projectDir: string,
    log: (msg: string) => void,
  ): Promise<void> {
    const { writeFileSync } = await import('fs')
    const { join, basename } = await import('path')
    const name = sanitizePackageName(basename(projectDir))

    writeFileSync(
      join(projectDir, 'package.json'),
      JSON.stringify({
        name,
        version: '1.0.0',
        private: true,
      }, null, 2) + '\n',
    )
    log(successMessage('Created package.json'))
  }

  private async ensureProjectSetup (
    projectDir: string,
    context: ProjectContext,
    log: (msg: string) => void,
    skipPrompts: boolean = false,
  ): Promise<ProjectSetupResult> {
    if (context.hasChecklyConfig) {
      return { context, error: null, ok: true }
    }

    const configResult = createConfig(projectDir, log)
    if (!configResult.ok) {
      return {
        context,
        error: 'Could not create checkly.config.ts',
        ok: false,
      }
    }

    // eslint-disable-next-line no-useless-assignment
    let nextContext = detectProjectContext(projectDir)

    const depsResult = await runDepsInstall(
      projectDir,
      log,
      skipPrompts ? { skipPrompts: true } : {},
    )
    nextContext = detectProjectContext(projectDir)
    if (!depsResult.ok) {
      return {
        context: nextContext,
        error: 'Could not install dependencies',
        ok: false,
      }
    }

    return { context: nextContext, error: null, ok: true }
  }

  private async runAgentMode (
    projectDir: string,
    context: ProjectContext,
    explicitSkillState: ExplicitSkillState,
  ): Promise<void> {
    // Exit only after the try: oclif's exit throws, and the catch would
    // turn it into a second envelope.
    let failure: string
    try {
      const noop = () => {}
      const skillResult = explicitSkillState.result
        ?? await runSkillInstallStep(noop)
      const errors = explicitSkillState.error
        ? [explicitSkillState.error]
        : []
      const setupResult = await this.ensureProjectSetup(
        projectDir, context, noop, true,
      )

      if (!setupResult.ok && setupResult.error) {
        errors.push(setupResult.error)
      }

      if (errors.length === 0) {
        this.log(JSON.stringify({
          status: 'success',
          skillInstalled: skillResult.installed,
          skillPlatform: skillResult.platform,
          skillTargetPath: skillResult.targetPath,
          playwrightConfigDetected:
            setupResult.context.hasPlaywrightConfig,
          playwrightConfigPath:
            setupResult.context.playwrightConfigPath,
          hasChecklyConfig: setupResult.context.hasChecklyConfig,
          hasChecksDir: setupResult.context.hasChecksDir,
          hint: 'Run npx checkly skills for agent guidance',
          note: localCliNote(),
        }))
        return
      }
      failure = errors.join('; ')
    } catch (error: any) {
      failure = error.message || String(error)
    }
    this.exitWithAgentError(failure)
  }

  /** Prints agent mode's error envelope on stdout and exits 1. */
  private exitWithAgentError (message: string): never {
    this.log(JSON.stringify({ status: 'error', message }))
    return this.exit(1)
  }

  private async runCiMode (
    projectDir: string,
    context: ProjectContext,
    explicitSkillState: ExplicitSkillState,
    log: (msg: string) => void,
  ): Promise<void> {
    const setupResult = await this.ensureProjectSetup(
      projectDir, context, log, true,
    )
    // The failure's detail is already on stderr; the exit code tells the
    // job that init did not finish.
    if (!setupResult.ok || explicitSkillState.error) {
      this.style.shortError(setupResult.error ?? 'Could not install the Checkly skill')
      return this.exit(1)
    }

    if (explicitSkillState.result === null) {
      log('\nTo install the AI agent skill, run:')
      log('  npx checkly skills install'
        + ' --target <agent> --force')
      log(`  Available: ${VALID_TARGETS.join(', ')}`)
    }

    log(`\n${wrap(localCliNote(), { length: 80 })}`)
  }
}
