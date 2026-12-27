import { BaseCommand } from './baseCommand.js'
import * as api from '../rest/api.js'
import { Account } from '../rest/accounts.js'
import { sessionAccount } from '../constructs/session-account.js'
import { Diagnostics } from '../constructs/diagnostics.js'
import { canLogInInline, detectCliMode } from '../helpers/cli-mode.js'
import config from '../services/config.js'
import { shellJoin } from '../services/shell.js'
import type { Project } from '../constructs/project.js'
import type { CommandPreview } from '../helpers/command-preview.js'
import { formatPreviewForAgent, formatPreviewForTerminal } from '../helpers/command-preview.js'
import { prompt } from '../helpers/prompts.js'

/**
 * Without stored credentials an interactive user or an agent gets the login
 * flow right here instead of an error telling them to run it. CI keeps the
 * error: it should be configured through environment variables. So does an
 * unattended run that is not recognised as CI (cron, a script, a container
 * without a TTY): nobody would see the login code, and the flow would wait
 * for it until it expires. A `CHECKLY_API_KEY` skips it too: login refuses
 * to run while it is set. A `CHECKLY_ACCOUNT_ID` alone does not; after the
 * login, this command uses that account.
 * Returns whether it logged the user in.
 */
async function loginInlineIfNeeded (command: BaseCommand): Promise<boolean> {
  if (process.env.CHECKLY_SKIP_AUTH === '1' || config.hasValidCredentials()) {
    return false
  }

  // `CHECKLY_API_KEY` means the user chose API key credentials; login would
  // refuse to run, and authentication names what is missing. A
  // `CHECKLY_ACCOUNT_ID` alone only picks an account for a login, so the
  // login still runs.
  if (config.getCredentialSource() === 'environment') {
    return false
  }

  const mode = detectCliMode()
  if (mode === 'ci') {
    return false
  }

  if (mode === 'interactive' && !canLogInInline()) {
    return false
  }

  if (mode === 'interactive') {
    command.logToStderr('No Checkly credentials found. Let\'s log in first.\n')
  }

  // Loaded only here: login imports every construct, which no other
  // command should pay for on startup.
  const { default: Login } = await import('./login.js')
  const ok = await new Login([], command.config).login({ inline: true, command: commandLine(command) })
  if (!ok) {
    return command.exit(1)
  }
  return true
}

/**
 * Exit code of a write command that stopped for confirmation in agent or CI
 * mode, after printing the `confirmation_required` envelope. It differs from
 * oclif's 2 for usage errors, so the exit code alone says whether the command
 * needs approval.
 */
export const CONFIRMATION_REQUIRED_EXIT_CODE = 3

/**
 * The command line that ran `command`, for an agent to run again after the
 * login; undefined when the command's id is not known.
 */
function commandLine (command: BaseCommand): string | undefined {
  if (!command.id) {
    return undefined
  }
  return shellJoin(['npx', 'checkly', ...command.id.split(':'), ...command.argv])
}

export abstract class AuthCommand extends BaseCommand {
  static hidden = true

  #account?: Account

  /** Whether this run logged the user in (and had them pick an account) before the command started. */
  protected loggedInInline = false

  get account (): Account {
    if (this.#account === undefined) {
      throw new Error('This command requires authentication.')
    }

    return this.#account
  }

  /**
   * A lookup that found nothing may have searched the wrong account: a key
   * from `checkly login` belongs to the user and works with all of their
   * accounts. API key credentials belong to one account, so there is no
   * other to search.
   */
  searchedAccount (): { id: string, name: string } | undefined {
    if (this.#account === undefined || config.getCredentialSource() === 'environment') {
      return undefined
    }
    return { id: this.#account.id, name: this.#account.name }
  }

  protected async init (): Promise<any> {
    await super.init()
    this.loggedInInline = await loginInlineIfNeeded(this)
    this.#account = await api.validateAuthentication()
    config.pinEnvironment()
    // Constructs validate against account-specific limits and have no access to
    // the command instance. They read this as `Session.account`.
    sessionAccount.current = this.#account
  }

  protected async validateProject (
    project: Project,
    options: {
      configDiagnostics: Diagnostics
      failureMessage?: string
    },
  ): Promise<void> {
    const {
      configDiagnostics,
      failureMessage = `Unable to continue due to unresolved validation errors.`,
    } = options

    this.style.actionStart('Validating project resources')

    const diagnostics = new Diagnostics()
    // Config diagnostics come first so that they render before any
    // project-level diagnostics.
    diagnostics.extend(configDiagnostics)
    await project.validate(diagnostics)

    // Stop the spinner before printing: oclif holds back all output while a
    // spinner runs, which would put the diagnostics above the blank line that
    // separates them from the spinner's status line.
    if (diagnostics.isFatal()) {
      this.style.actionFailure()
      this.style.diagnostics(diagnostics)
      this.style.shortError(failureMessage)
      this.exit(1)
    }

    this.style.actionSuccess()
    this.style.diagnostics(diagnostics)
  }

  protected async confirmOrAbort (
    preview: CommandPreview,
    options: { force: boolean, dryRun?: boolean, interactiveConfirm?: () => Promise<boolean> },
  ): Promise<void> {
    const CommandClass = this.constructor as typeof BaseCommand

    // --dry-run always shows preview and exits, regardless of other flags
    if (options.dryRun) {
      this.log(JSON.stringify(formatPreviewForAgent(preview, 'dry_run'), null, 2))
      return this.exit(0)
    }

    // Read-only commands never need confirmation
    if (CommandClass.readOnly) return

    // --force skips confirmation
    if (options.force) return

    const mode = detectCliMode()

    if (mode === 'interactive') {
      // The preview is the question's context, not a result: it renders on
      // stderr with the prompt.
      this.logToStderr(formatPreviewForTerminal(preview))
      this.logToStderr()

      if (options.interactiveConfirm !== undefined) {
        if (!await options.interactiveConfirm()) {
          return this.exit(0)
        }
        return
      }

      const question = preview.question ?? 'Proceed?'
      const alternatives = preview.terminal?.alternatives ?? []
      if (alternatives.length === 0) {
        const { confirm } = await prompt({ name: 'confirm', type: 'confirm', message: question })
        if (!confirm) {
          return this.exit(0)
        }
        return
      }

      // With something else on offer, the yes/no question becomes a list. The
      // cursor starts on Cancel unless the command says otherwise, so Enter
      // alone applies nothing — as the confirm's default of No did.
      const choices = [
        { title: preview.terminal?.applyTitle ?? 'Yes, apply these changes', value: 'apply' },
        ...alternatives.map((alternative, index) => ({ title: alternative.title, value: `alternative:${index}` })),
        { title: 'Cancel', value: 'cancel' },
      ]
      const { action } = await prompt({
        name: 'action',
        type: 'select',
        message: question,
        choices,
        initial: preview.terminal?.initialChoice === 'apply' ? 0 : choices.length - 1,
      })
      if (action === 'apply') {
        return
      }
      if (typeof action === 'string' && action.startsWith('alternative:')) {
        await alternatives[Number(action.slice('alternative:'.length))].run()
      }
      return this.exit(0)
    }

    // Agent or CI mode: output structured JSON and exit for approval
    this.log(JSON.stringify(formatPreviewForAgent(preview, 'confirmation_required'), null, 2))
    return this.exit(CONFIRMATION_REQUIRED_EXIT_CODE)
  }
}
