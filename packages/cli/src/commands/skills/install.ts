import { Flags } from '@oclif/core'
import { constants } from 'fs'
import { access } from 'fs/promises'
import { join, resolve } from 'path'

import { detectCliMode, detectOperator, isPersonAtTerminal, platformForOperator } from '../../helpers/cli-mode.js'
import { BaseCommand } from '../baseCommand.js'
import {
  PLATFORM_TARGETS,
  resolvePlatformTarget,
  readSkillFile,
  writeSkillToTarget,
  promptForPlatformTarget,
} from '../../services/skills.js'
import { prompt } from '../../helpers/prompts.js'
import { noteCliError } from '../../services/error-reporting/report.js'

const SKILL_FILENAME = 'SKILL.md'

const VALID_TARGETS = Object.keys(PLATFORM_TARGETS)

export default class SkillsInstall extends BaseCommand {
  static hidden = false
  static idempotent = true
  static description = 'Install the Checkly agent skill (SKILL.md) into your project.'

  static flags = {
    target: Flags.string({
      char: 't',
      description: `Platform to install the skill for (${VALID_TARGETS.join(', ')}). `
        + 'When an AI agent runs the command without it, the CLI installs for the agent it detects.',
      exclusive: ['path'],
    }),
    path: Flags.string({
      char: 'p',
      description: 'Custom target directory to install the skill into.',
      exclusive: ['target'],
    }),
    force: Flags.boolean({
      char: 'f',
      description: 'Overwrite existing SKILL.md without confirmation.',
      default: false,
    }),
  }

  async run (): Promise<void> {
    const { flags } = await this.parse(SkillsInstall)

    const skillContent = await this.readSkillFile()

    const targetDir = this.resolveTarget(flags)

    if (targetDir) {
      await this.installSkill(skillContent, targetDir, flags.force)
      return
    }

    const agentDir = this.resolveDetectedAgent()

    if (agentDir) {
      await this.installSkill(skillContent, agentDir, flags.force)
      return
    }

    // A script or cron job has no agent or CI markers, so it runs in
    // interactive mode, but nobody is there to answer the question.
    if (detectCliMode() !== 'interactive' || !isPersonAtTerminal()) {
      this.failWithoutTarget()
    }

    const selectedDir = await this.promptForTarget()
    if (!selectedDir) {
      this.logToStderr('Cancelled. No skill file written.')
      return
    }

    await this.installSkill(skillContent, selectedDir, flags.force)
  }

  private async readSkillFile (): Promise<string> {
    try {
      return await readSkillFile()
    } catch (err: any) {
      noteCliError(err)
      this.error(err.message, { exit: 1 })
    }
  }

  private resolveTarget (flags: { target?: string, path?: string }): string | undefined {
    if (flags.path) {
      return flags.path
    }

    if (flags.target) {
      const dir = resolvePlatformTarget(flags.target)
      if (!dir) {
        this.error(
          `Unknown target "${flags.target}".`
          + `\n\nAvailable targets: ${VALID_TARGETS.join(', ')}`,
        )
      }
      return dir
    }

    return undefined
  }

  // The same choice `init` makes when an agent runs it without a target.
  private resolveDetectedAgent (): string | undefined {
    if (detectCliMode() !== 'agent') {
      return undefined
    }

    const platform = platformForOperator(detectOperator())
    if (!platform) {
      return undefined
    }

    this.logToStderr(`No target given. Using the detected agent: --target ${platform}`)
    return resolvePlatformTarget(platform)
  }

  private failWithoutTarget (): never {
    const flagCol = '--target '.length
    const maxLen = Math.max(...VALID_TARGETS.map(t => t.length))
    const descCol = flagCol + maxLen + 2
    const padTo = (flag: string, arg: string) =>
      `  ${(flag + ' ' + arg).padEnd(descCol)}`

    this.logToStderr('Non-interactive mode detected. Use one of the following flags:\n')
    for (const [name, dir] of Object.entries(PLATFORM_TARGETS)) {
      this.logToStderr(`${padTo('--target', name)}Install to ${dir}/`)
    }
    this.logToStderr(`${padTo('--path', '<dir>')}Install to a custom directory`)
    this.logToStderr(`${padTo('--force', '')}Overwrite existing SKILL.md without confirmation`)
    this.logToStderr('\nExample: npx checkly skills install --target claude --force\n')

    this.error('No skill was installed. Pass --target or --path to say where it should go.')
  }

  private promptForTarget (): Promise<string | undefined> {
    return promptForPlatformTarget()
  }

  private async installSkill (content: string, targetDir: string, force: boolean): Promise<void> {
    const absoluteDir = resolve(process.cwd(), targetDir)
    const targetPath = join(absoluteDir, SKILL_FILENAME)

    if (!force) {
      const shouldOverwrite = await this.confirmOverwrite(targetPath)
      if (!shouldOverwrite) {
        this.logToStderr(`Skipped ${targetPath}`)
        return
      }
    }

    try {
      const writtenPath = await writeSkillToTarget(targetDir, content)
      this.style.shortSuccess(`Installed Checkly agent skill to: ${writtenPath}`)
    } catch (err: any) {
      noteCliError(err)
      this.error(err.message, { exit: 1 })
    }
  }

  private async confirmOverwrite (targetPath: string): Promise<boolean> {
    try {
      await access(targetPath, constants.F_OK)
    } catch {
      return true
    }

    if (detectCliMode() !== 'interactive') {
      this.logToStderr(`Skill file already exists at ${targetPath}. Use --force to overwrite.`)
      return false
    }

    const { overwrite } = await prompt({
      type: 'confirm',
      name: 'overwrite',
      message: `Skill file already exists at ${targetPath}. Overwrite?`,
      initial: false,
    })

    return overwrite ?? false
  }
}
