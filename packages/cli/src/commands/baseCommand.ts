import axios from 'axios'
import { Command } from '@oclif/core'
import { fileURLToPath } from 'node:url'
import { dirname, relative } from 'node:path'
import { getApi } from '../rest/api.js'
import { assignProxy } from '../services/proxy.js'
import { CommandStyle } from '../helpers/command-style.js'
import { NotFoundError } from '../rest/errors.js'
import { InvalidConfigError } from '../services/config-diagnostics.js'
import { findStaleSkills } from '../services/skills.js'
import type { PackageJsonFile } from '../services/check-parser/package-files/package-json-file.js'
import { detectNearestPackageJson } from '../services/check-parser/package-files/nearest-package-json.js'
import { isDevelopmentBuild } from '../services/project-cli.js'
import { noteCliError, reportNotedCliError } from '../services/error-reporting/report.js'
import { detectCliMode } from '../helpers/cli-mode.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

/**
 * Resolves the CLI version reported to the Checkly API in the
 * `x-checkly-cli-version` header.
 *
 * `CHECKLY_E2E_CLI_VERSION` is an internal override used by the e2e suite and
 * the AI-context build. It only changes the reported value; it never changes
 * which CLI version actually runs. Development builds (`0.0.1-dev`, `0.0.0-*`)
 * report the latest published version instead, because the backend parses the
 * header as semver and rejects unknown versions.
 */
export async function resolveReportedCliVersion (configVersion: string): Promise<string> {
  let version = process.env.CHECKLY_E2E_CLI_VERSION ?? configVersion

  if (isDevelopmentBuild(version)) {
    try {
      const registryUrl = 'https://registry.npmjs.org/checkly/latest'
      const { data: packageInformation } = await axios.get(
        registryUrl,
        assignProxy(registryUrl, {}),
      )
      version = packageInformation.version
    } catch {
      // Reporting a dev version is harmless; never block the command.
    }
  }

  return version
}

export type BaseCommandClass = typeof Command & {
  coreCommand: boolean
}

export abstract class BaseCommand extends Command {
  static coreCommand = false
  static hidden = true
  static readOnly = false
  static destructive = false
  static idempotent = false
  style = new CommandStyle(this)
  #packageJsonLoader?: Promise<PackageJsonFile | undefined>

  async loadPackageJsonOfSelf (): Promise<PackageJsonFile | undefined> {
    try {
      if (!this.#packageJsonLoader) {
        this.#packageJsonLoader = detectNearestPackageJson(__dirname)
      }

      return await this.#packageJsonLoader
    } catch {
      return
    }
  }

  async checkEngineCompatibility (): Promise<void> {
    const nodeVersion = process.versions.node
    if (nodeVersion === undefined) {
      // Do nothing if Node version is not present. Note that Bun and Deno
      // do set a value for it though.
      return
    }

    const packageJson = await this.loadPackageJsonOfSelf()
    if (packageJson === undefined) {
      // Do nothing if there's no package.json.
      return
    }

    const {
      incompatible,
      requirements,
    } = packageJson.supportsEngine('node', nodeVersion)

    if (!incompatible) {
      // Do nothing if not incompatible.
      return
    }

    this.style.longWarning(
      `Unsupported Node version`,
      `You are using Node v${nodeVersion}, which is not compatible with `
      + `the Checkly CLI. While you may continue to use the CLI, please be `
      + `advised that some functionality may not function correctly. Please `
      + `update to a newer version as soon as possible.`
      + `\n\n`
      + `We currently support the following versions:`
      + `\n\n`
      + `  ${requirements}`,
    )
  }

  async checkSkillFreshness (): Promise<void> {
    // The `init` and `skills` commands install or refresh skills themselves,
    // so a freshness warning there is either noise or self-contradictory.
    if (this.id === 'init' || this.id?.startsWith('skills')) {
      return
    }

    try {
      const stale = await findStaleSkills(process.cwd())
      if (stale.length === 0) {
        return
      }

      const entries = stale
        .map(({ dir, targetPath }) =>
          `${relative(process.cwd(), targetPath)}\n`
          + `  npx checkly skills install --path ${dir} --force`,
        )
        .join('\n\n')

      this.style.longWarning(
        'Checkly skill is out of date',
        `The installed skill no longer matches this CLI version. `
        + `Re-install to update:\n\n${entries}\n\n`
        + `Had to customize the skill to make it work? Tell us how we can `
        + `improve it — open an issue at `
        + `https://github.com/checkly/checkly-cli/issues`,
      )
    } catch {
      // Never block a command on the freshness check.
    }
  }

  protected async init (): Promise<void> {
    await this.checkEngineCompatibility()
    await this.checkSkillFreshness()

    getApi().defaults.headers['x-checkly-cli-version'] = await resolveReportedCliVersion(this.config.version)

    // This overrides prompts answers/selections (used on E2E tests)
    if (process.env.CHECKLY_E2E_PROMPTS_INJECTIONS) {
      try {
        const injections = JSON.parse(process.env.CHECKLY_E2E_PROMPTS_INJECTIONS)
        const { default: prompts } = await import('prompts')
        prompts.inject(injections)
      } catch {
        process.stderr.write('Error parsing CHECKLY_E2E_PROMPTS_INJECTIONS environment variable for injections.')
      }
    }

    return super.init()
  }

  async run (): Promise<void> {
    await this.exit(0)
  }

  /**
   * The account a lookup searched when the user may have others to search:
   * set only by AuthCommand, and only for a `checkly login` key.
   */
  searchedAccount (): { id: string, name: string } | undefined {
    return undefined
  }

  /** What to add to an API error saying a resource was not found, if anything. */
  notFoundHint (): string | undefined {
    const account = this.searchedAccount()
    return account && `Searched account "${account.name}" (${account.id}). If it belongs to another of your `
      + 'accounts, run the command again with `CHECKLY_ACCOUNT_ID=<id>` set; `npx checkly whoami` lists them.'
  }

  /** `message` followed by the not-found hint, for commands with their own not-found message. */
  withNotFoundHint (message: string): string {
    const hint = this.notFoundHint()
    return hint ? `${message} ${hint}` : message
  }

  protected catch (err: Error & { exitCode?: number }): Promise<any> {
    if (err instanceof InvalidConfigError) {
      // Stops the spinner if one is running (e.g. `validate` starts one
      // before loading the config); also emits a blank separator line.
      this.style.actionFailure()
      this.style.diagnostics(err.diagnostics)
      this.style.shortError(`Your Checkly configuration file is not valid.`)
      return this.exit(1)
    }
    if (err instanceof NotFoundError) {
      err.message = this.withNotFoundHint(err.message)
    }
    noteCliError(err, { handled: false })
    return super.catch(err)
  }

  protected async finally (err: Error | undefined): Promise<any> {
    // Here and not in catch(), so it also sends the errors a command printed
    // itself and only exited on (see noteCliError).
    await reportNotedCliError(() => ({ version: this.config.version, command: this.id, cliMode: detectCliMode() }))
    return super.finally(err)
  }
}
