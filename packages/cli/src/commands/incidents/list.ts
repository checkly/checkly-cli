import { Flags } from '@oclif/core'
import chalk from 'chalk'
import { AuthCommand } from '../authCommand.js'
import { outputFlag } from '../../helpers/flags.js'
import * as api from '../../rest/api.js'
import { shellJoin } from '../../services/shell.js'
import { renderCommandHints, type OutputFormat } from '../../formatters/render.js'
import { formatIncidentsList } from '../../formatters/incidents.js'
import {
  filterIncidentsByStatus,
  flattenStatusPageServices,
  incidentListStatusOptions,
  type IncidentListStatusOption,
} from '../../helpers/incidents.js'

export default class IncidentsList extends AuthCommand {
  static hidden = false
  static readOnly = true
  static idempotent = true
  static description = 'List incidents, optionally filtered by status page or status.'

  static flags = {
    'limit': Flags.integer({
      char: 'l',
      description: 'Number of incidents per page before filtering (1-100).',
      default: 25,
    }),
    'cursor': Flags.string({
      description: 'Cursor for the next page (nextId from the previous JSON output).',
    }),
    'status-page-id': Flags.string({
      description: 'Filter incidents by status page ID.',
    }),
    'status': Flags.string({
      description: 'Filter by incident status.',
      options: incidentListStatusOptions,
      default: 'open',
    }),
    'output': outputFlag({ default: 'table' }),
  }

  async run (): Promise<void> {
    const { flags } = await this.parse(IncidentsList)
    this.style.outputFormat = flags.output

    try {
      const page = await api.incidents.getAll({ limit: flags.limit, nextId: flags.cursor })
      let incidents = filterIncidentsByStatus(page.entries, flags.status as IncidentListStatusOption)

      if (flags['status-page-id']) {
        const statusPage = await api.statusPages.get(flags['status-page-id'])
        const statusPageServiceIds = new Set(flattenStatusPageServices(statusPage).map(service => service.id))
        incidents = incidents.filter(incident =>
          incident.services.some(service => statusPageServiceIds.has(service.id)),
        )
      }

      if (flags.output === 'json') {
        this.log(JSON.stringify({
          data: incidents,
          count: incidents.length,
          ...(page.nextId ? { nextId: page.nextId } : {}),
        }, null, 2))
        return
      }

      const fmt: OutputFormat = flags.output === 'md' ? 'md' : 'terminal'
      const output: string[] = []
      if (incidents.length === 0) {
        output.push(page.nextId ? 'No incidents found on this page.' : 'No incidents found.')
      } else {
        output.push(formatIncidentsList(incidents, fmt))
        if (fmt === 'terminal') {
          const filters: string[] = []
          if (flags.status !== 'all') filters.push(`status=${flags.status}`)
          if (flags['status-page-id']) filters.push(`status-page-id=${flags['status-page-id']}`)

          const summary = `${incidents.length} incident${incidents.length === 1 ? '' : 's'}`
          const suffix = filters.length ? ` (${filters.join(', ')})` : ''
          output.push('', chalk.dim(`Showing ${summary}${suffix}`))
        }
      }

      if (page.nextId) {
        const args = ['checkly', 'incidents', 'list', '--cursor', page.nextId, '--limit', String(flags.limit), '--status', flags.status]
        if (flags['status-page-id']) args.push('--status-page-id', flags['status-page-id'])
        if (fmt === 'md') args.push('--output', 'md')
        const command = shellJoin(args)
        output.push('', fmt === 'md'
          ? `Next page:\n\n    ${command}`
          : renderCommandHints([{ label: 'Next page', command }]))
      }

      this.log(output.join('\n'))
    } catch (err: any) {
      this.style.longError('Failed to list incidents.', err)
      process.exitCode = 1
    }
  }
}
