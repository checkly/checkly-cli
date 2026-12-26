import { Args, Flags } from '@oclif/core'
import chalk from 'chalk'
import { AuthCommand } from '../authCommand.js'
import { outputFlag, forceFlag, dryRunFlag } from '../../helpers/flags.js'
import { exitCodeFor } from '../../helpers/invalid-input-error.js'
import * as api from '../../rest/api.js'
import type { OutputFormat } from '../../formatters/render.js'
import { formatIncidentUpdateDetail } from '../../formatters/incidents.js'
import { DEFAULT_RESOLVE_INCIDENT_MESSAGE } from '../../helpers/incidents.js'

export default class IncidentsResolve extends AuthCommand {
  static hidden = false
  static description = 'Resolve an incident.'

  static args = {
    id: Args.string({
      description: 'The incident ID.',
      required: true,
    }),
  }

  static flags = {
    'message': Flags.string({
      description: 'Optional closing note.',
    }),
    'notify-subscribers': Flags.boolean({
      description: 'Notify status page subscribers about this incident update.',
      default: true,
      allowNo: true,
    }),
    'output': outputFlag({ default: 'table' }),
    'force': forceFlag(),
    'dry-run': dryRunFlag(),
  }

  async run (): Promise<void> {
    const { args, flags, metadata } = await this.parse(IncidentsResolve)
    this.style.outputFormat = flags.output

    let incident
    try {
      incident = await api.incidents.get(args.id)
    } catch (err: any) {
      this.style.longError('Failed to load incident.', err)
      process.exitCode = exitCodeFor(err)
      return
    }

    await this.confirmOrAbort({
      command: 'incidents resolve',
      description: 'Resolve incident',
      changes: [
        `Will resolve incident "${incident.name}" (${args.id})`,
        flags['notify-subscribers']
          ? 'Will notify subscribers'
          : 'Subscribers will NOT be notified',
      ],
      flags,
      flagMetadata: metadata.flags,
      args: { id: args.id },
      classification: {
        readOnly: IncidentsResolve.readOnly,
        destructive: IncidentsResolve.destructive,
        idempotent: IncidentsResolve.idempotent,
      },
    }, { force: flags.force, dryRun: flags['dry-run'] })

    try {
      const update = await api.incidents.createUpdate(args.id, {
        description: flags.message ?? DEFAULT_RESOLVE_INCIDENT_MESSAGE,
        status: 'RESOLVED',
        notifySubscribers: flags['notify-subscribers'],
      })

      if (flags.output === 'json') {
        this.log(JSON.stringify(update, null, 2))
        return
      }

      const fmt: OutputFormat = flags.output === 'md' ? 'md' : 'terminal'
      if (fmt === 'md') {
        this.log(formatIncidentUpdateDetail(args.id, update, fmt, 'Incident Resolved'))
        return
      }

      const output: string[] = []
      output.push(formatIncidentUpdateDetail(args.id, update, fmt, 'Incident Resolved'))
      output.push('')
      output.push(`  ${chalk.dim('List:')}        checkly incidents list --status resolved`)
      this.log(output.join('\n'))
    } catch (err: any) {
      this.style.longError('Failed to resolve incident.', err)
      process.exitCode = exitCodeFor(err)
    }
  }
}
