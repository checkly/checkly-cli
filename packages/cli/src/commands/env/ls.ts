import * as api from '../../rest/api.js'
import type { EnvironmentVariable } from '../../rest/environment-variables.js'
import { AuthCommand } from '../authCommand.js'
import { outputFlag } from '../../helpers/flags.js'
import { exitCodeFor } from '../../helpers/invalid-input-error.js'
import { escapeValue } from '../../services/util.js'

/**
 * The JSON entry of a variable. A `null` value is one that is not shown: the
 * API never returns a secret, and a locked value stays out of the JSON output.
 * An empty value is an empty string, for locked variables too.
 */
function toJsonEntry ({ key, value, locked, secret }: EnvironmentVariable) {
  return {
    key,
    value: secret || (locked && value) ? null : value,
    locked,
    secret: secret ?? false,
  }
}

/** One line per kind of variable that `KEY=value` alone does not tell apart. */
function formatLabels (environmentVariables: EnvironmentVariable[]): string[] {
  const secret = environmentVariables.filter(({ secret }) => secret)
  const readable = environmentVariables.filter(({ secret }) => !secret)
  const labels: Array<[string, EnvironmentVariable[]]> = [
    ['Secret, value hidden', secret],
    ['Locked', readable.filter(({ locked, value }) => locked && value !== null)],
    ['Locked, value hidden from your role', readable.filter(({ locked, value }) => locked && value === null)],
    ['Empty', readable.filter(({ value }) => value === '')],
  ]
  return labels
    .filter(([, variables]) => variables.length > 0)
    .map(([label, variables]) => `${label}: ${variables.map(({ key }) => key).join(', ')}`)
}

export default class EnvLs extends AuthCommand {
  static hidden = false
  static readOnly = true
  static idempotent = true
  static description = 'List all Checkly environment variables via "checkly env ls".'

  static flags = {
    output: outputFlag({
      default: 'env',
      options: ['env', 'json'],
      description: 'Output format. "env" prints KEY=value lines, including the locked values your role may read. '
        + '"json" says which variables are locked or secret and leaves their values out.',
    }),
  }

  async run (): Promise<void> {
    const { flags } = await this.parse(EnvLs)
    this.style.outputFormat = flags.output

    try {
      const { data: environmentVariables } = await api.environmentVariables.getAll()

      if (flags.output === 'json') {
        // The API returns every variable at once, so there is never a next page.
        this.log(JSON.stringify({
          data: environmentVariables.map(toJsonEntry),
          pagination: { nextId: null, length: environmentVariables.length },
        }, null, 2))
        return
      }

      if (environmentVariables.length === 0) {
        this.log('No environment variables found.')
        return
      }
      // The heading and the labels are for whoever reads along. Scripts parse
      // the listing, so stdout stays plain KEY=value lines.
      this.logToStderr('Environment variables:')
      this.log(environmentVariables.map(({ key, value }) => `${key}=${escapeValue(value)}`).join('\n'))
      const labels = formatLabels(environmentVariables)
      if (labels.length > 0) {
        this.logToStderr(`\n${labels.join('\n')}`)
      }
    } catch (err: any) {
      this.style.longError('Failed to list environment variables.', err)
      process.exitCode = exitCodeFor(err)
    }
  }
}
