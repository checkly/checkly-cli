import { existsSync } from 'fs'
import { join } from 'path'
import { Command, Help } from '@oclif/core'
import { Topic } from '@oclif/core/interfaces'
import { formatCommandSuggestion } from '../helpers/command-suggestion.js'
import examples from './examples.js'
import { skills, skillsDescription } from './skills.js'

export default class ChecklyHelpClass extends Help {
  // `check list --help` ends here, not in the command_not_found hook.
  public async showHelp (argv: string[]): Promise<void> {
    try {
      await super.showHelp(argv)
    } catch (err) {
      if (err instanceof Error && /^Command .* not found\.$/s.test(err.message)) {
        err.message = [err.message, ...formatCommandSuggestion(argv, this.config)].join('\n')
      }
      throw err
    }
  }

  protected formatAllCommands (commands: Array<Command.Loadable>,
    topics: Array<Topic>): string {
    if (commands.length === 0) return ''

    const coreCommands = commands.filter(c => c.coreCommand)
    const additionalCommands = commands.filter(c => !c.coreCommand)

    const formatCommandsWithoutTopics = (commands: Array<Command.Loadable>) =>
      commands
        // discard commands with ':' indicating they are under a topic
        .filter(c => !c.id.includes(':') || c.coreCommand)
        .map(c => [c.id.replace(/:/g, ' '), this.summary(c)])

    const formatCommandsWithTopics = (commands: Array<Command.Loadable>) => {
      const explicitTopics = new Map(topics.map(t => [t.name, t.description]))
      // Nested topics (e.g. account:usage) are listed under their parent's help, not at the root.
      const topicNames = new Set<string>(topics.map(t => t.name).filter(name => !name.includes(':')))

      for (const command of commands) {
        const separatorIndex = command.id.indexOf(':')
        if (separatorIndex > 0) {
          topicNames.add(command.id.slice(0, separatorIndex))
        }
      }

      // Exclude topics that have a matching top-level command (e.g. skills index)
      const topLevelIds = new Set(commands.filter(c => !c.id.includes(':')).map(c => c.id))
      const topicRows = [...topicNames]
        .filter(name => !topLevelIds.has(name))
        .map(name => [name, explicitTopics.get(name)])

      return commands
        // discard commands with ':' indicating they are under a topic
        .filter(c => !c.id.includes(':'))
        .map(c => [c.id, this.summary(c)])
        .concat(topicRows)
        .sort(([a], [b]) => (a! < b!) ? -1 : 1)
    }

    const reder = (commands: (string | undefined)[][]) =>
      this.renderList(commands, {
        spacer: '\n',
        stripAnsi: this.opts.stripAnsi,
        indentation: 2,
      })

    return this.section('CORE COMMANDS', reder(formatCommandsWithoutTopics(coreCommands)))
      + '\n' + '\n'
      + this.section('ADDITIONAL COMMANDS', reder(formatCommandsWithTopics(additionalCommands)))
  }

  public showRootHelp (): Promise<void> {
    const state = this.config.pjson?.oclif?.state
    if (state) {
      this.log(
        state === 'deprecated'
          ? `${this.config.bin} is deprecated`
          : `${this.config.bin} is in ${state}.\n`,
      )
    }

    // Nudge when no Checkly project is detected
    const cwd = process.cwd()
    const hasConfig = ['checkly.config.ts', 'checkly.config.js', 'checkly.config.mts', 'checkly.config.mjs']
      .some(name => existsSync(join(cwd, name)))

    if (!hasConfig) {
      this.log('')
      this.log('No Checkly project detected. Get started with:')
      this.log('')
      this.log('  npx checkly init              Set up Checkly in this project')
      this.log('  npx checkly skills install    Install the AI agent skill')
      this.log('')
    }

    this.log(this.formatRoot())
    this.log('')

    if (this.sortedCommands.length > 0) {
      this.log(this.formatAllCommands(this.sortedCommands, this.sortedTopics))
      this.log('')
    }

    this.log(this.section('ENVIRONMENT VARIABLES',
      `The CLI automatically loads variables from a .env file in the current directory.
  To disable, set CHECKLY_NO_DOTENV=1.

  CHECKLY_ACCOUNT_ID    Checkly account ID. On its own, picks the account for your
                        \`checkly login\` instead of the default.
  CHECKLY_API_KEY       Checkly User API Key.
    `))

    const skillsCommands = this.renderList(
      skills.map(s => [s.command, s.description]),
      {
        spacer: '\n',
        stripAnsi: this.opts.stripAnsi,
        indentation: 2,
      })
    this.log(this.section('DOCS & AGENT SKILLS', skillsDescription + '\n' + skillsCommands))
    this.log('')

    const examplesString = examples.reduce((accumulator, example) => {
      return accumulator + `${example.description}\n\n${this.indent('$ ' + example.command)}\n\n`
    }, '')

    this.log(this.section('EXAMPLES', examplesString))
    return Promise.resolve()
  }
}
