import { Flags } from '@oclif/core'
import chalk from 'chalk'
import { AuthCommand } from '../authCommand.js'
import { outputFlag, forceFlag, dryRunFlag } from '../../helpers/flags.js'
import { exitCodeFor } from '../../helpers/invalid-input-error.js'
import * as api from '../../rest/api.js'
import type { OutputFormat } from '../../formatters/render.js'
import { formatIncidentDetail } from '../../formatters/incidents.js'
import {
  DEFAULT_CREATE_INCIDENT_MESSAGE,
  flattenStatusPageServices,
  incidentSeverityOptions,
  type IncidentSeverityOption,
  resolveIncidentServices,
  toIncidentSeverity,
} from '../../helpers/incidents.js'

export default class IncidentsCreate extends AuthCommand {
  static hidden = false
  static description = 'Declare a new incident on a status page.'

  static flags = {
    'status-page-id': Flags.string({
      description: 'Target status page ID.',
      required: true,
    }),
    'title': Flags.string({
      description: 'Incident title.',
      required: true,
    }),
    'services': Flags.string({
      description: 'Affected service IDs. Repeat the flag for multiple services.',
      multiple: true,
      delimiter: ',',
    }),
    'severity': Flags.string({
      description: 'Incident severity.',
      options: incidentSeverityOptions,
      default: 'minor',
    }),
    'message': Flags.string({
      description: 'Initial incident update message.',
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
    const { flags, metadata } = await this.parse(IncidentsCreate)
    this.style.outputFormat = flags.output

    let statusPage
    try {
      statusPage = await api.statusPages.get(flags['status-page-id'])
    } catch (err: any) {
      this.style.longError('Failed to load status page.', err)
      process.exitCode = exitCodeFor(err)
      return
    }

    let incidentServices
    try {
      const statusPageServices = flattenStatusPageServices(statusPage)
      incidentServices = resolveIncidentServices(statusPageServices, flags.services)
    } catch (err: any) {
      this.style.longError('Failed to create incident.', err)
      process.exitCode = exitCodeFor(err)
      return
    }
    const serviceNames = incidentServices.map(s => s.name)

    await this.confirmOrAbort({
      command: 'incidents create',
      description: 'Create incident on status page',
      changes: [
        `Will create incident "${flags.title}" on status page "${statusPage.name}"`,
        `Severity: ${flags.severity}`,
        serviceNames.length > 0
          ? `Affected services: ${serviceNames.join(', ')}`
          : 'All services affected',
        flags['notify-subscribers']
          ? 'Will notify subscribers'
          : 'Subscribers will NOT be notified',
      ],
      flags,
      flagMetadata: metadata.flags,
      classification: {
        readOnly: IncidentsCreate.readOnly,
        destructive: IncidentsCreate.destructive,
        idempotent: IncidentsCreate.idempotent,
      },
    }, { force: flags.force, dryRun: flags['dry-run'] })

    try {
      const incident = await api.incidents.create({
        name: flags.title,
        severity: toIncidentSeverity(flags.severity as IncidentSeverityOption),
        services: incidentServices,
        incidentUpdates: [{
          description: flags.message ?? DEFAULT_CREATE_INCIDENT_MESSAGE,
          status: 'INVESTIGATING',
          notifySubscribers: flags['notify-subscribers'],
        }],
      })

      if (flags.output === 'json') {
        this.log(JSON.stringify(incident, null, 2))
        return
      }

      const fmt: OutputFormat = flags.output === 'md' ? 'md' : 'terminal'
      if (fmt === 'md') {
        this.log(formatIncidentDetail(incident, fmt))
        return
      }

      const output: string[] = []
      output.push(formatIncidentDetail(incident, fmt))
      output.push('')
      output.push(`  ${chalk.dim('Next:')}        checkly incidents update ${incident.id} --message "..."`)
      output.push(`  ${chalk.dim('Resolve:')}     checkly incidents resolve ${incident.id}`)

      this.log(output.join('\n'))
    } catch (err: any) {
      this.style.longError('Failed to create incident.', err)
      process.exitCode = exitCodeFor(err)
    }
  }
}
