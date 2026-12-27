import * as api from '../../rest/api.js'
import { Flags, Args } from '@oclif/core'
import { AuthCommand } from '../authCommand.js'
import { promptForEnvValue } from '../../helpers/env-value.js'

export default class EnvUpdate extends AuthCommand {
  static hidden = false
  static idempotent = true
  static description = 'Update environment variable via "checkly env update <key> <value>".'

  static flags = {
    locked: Flags.boolean({
      char: 'l',
      description: 'Indicate if environment variable is locked.',
      default: false,
    }),
    secret: Flags.boolean({
      char: 's',
      description: 'Indicate if environment variable is secret.',
      default: false,
      exclusive: ['locked'],
    }),
  }

  static args = {
    key: Args.string({
      name: 'arguments',
      required: true,
      description: 'Environment variable key.',
    }),
    value: Args.string({
      name: 'arguments',
      required: false,
      description: 'Environment variable value.',
    }),
  }

  async run (): Promise<void> {
    const { flags, args } = await this.parse(EnvUpdate)
    const { locked, secret } = flags

    const envVariableName = args.key
    const envValue = args.value ?? await promptForEnvValue(envVariableName)
    if (envValue === undefined) {
      this.error(`No value received for "${envVariableName}". `
        + 'Pass it as an argument, or pipe it in with a trailing newline.')
    }
    try {
      await api.environmentVariables.update(envVariableName, envValue, locked, secret)
      this.style.shortSuccess(secret
        ? `Secret environment variable "${envVariableName}" updated.`
        : `Environment variable "${envVariableName}" updated.`,
      )
    } catch (err: any) {
      this.style.longError(`Your environment variable could not be updated.`, err)
      this.exit(1)
    }
  }
}
