import { Flags } from '@oclif/core'
import chalk from 'chalk'
import { AuthCommand } from '../authCommand.js'
import { outputFlag } from '../../helpers/flags.js'
import * as api from '../../rest/api.js'
import type { CheckWithStatus } from '../../formatters/checks.js'
import type { OutputFormat } from '../../formatters/render.js'
import { allCheckTypes } from '../../constants.js'
import { shellJoin } from '../../services/shell.js'
import {
  formatChecks,
  formatSummaryBar,
  formatPaginationInfo,
  formatNavigationHints,
} from '../../formatters/checks.js'

const DEFAULT_LIMIT = 25

export default class ChecksList extends AuthCommand {
  static hidden = false
  static readOnly = true
  static idempotent = true
  static description = 'List all checks in your account.'

  static flags = {
    'limit': Flags.integer({
      char: 'l',
      description: 'Number of checks to return (1-100).',
      default: DEFAULT_LIMIT,
    }),
    'page': Flags.integer({
      char: 'p',
      description: 'Page number.',
      default: 1,
    }),
    'tag': Flags.string({
      char: 't',
      description: 'Filter by tag. Can be specified multiple times.',
      multiple: true,
      delimiter: ',',
    }),
    'search': Flags.string({
      char: 's',
      description: 'Filter checks by name (case-insensitive).',
    }),
    'type': Flags.string({
      description: 'Filter by check type.',
      options: allCheckTypes,
    }),
    'status': Flags.string({
      description: 'Filter by check status.',
      options: ['passing', 'failing', 'degraded'],
    }),
    'hide-id': Flags.boolean({
      description: 'Hide check IDs in table output.',
      default: false,
    }),
    'output': outputFlag({ default: 'table' }),
  }

  async run (): Promise<void> {
    const { flags } = await this.parse(ChecksList)
    this.style.outputFormat = flags.output
    const { page, limit } = flags

    try {
      // All filtering is server-side — single paginated API call
      const [paginated, statuses] = await Promise.all([
        api.checks.getAllPaginated({
          limit,
          page,
          tag: flags.tag,
          checkType: flags.type,
          search: flags.search,
          status: flags.status,
        }),
        api.checkStatuses.fetchAll().catch(() => []),
      ])

      const statusMap = new Map(statuses.map(s => [s.checkId, s]))
      const checks: CheckWithStatus[] = paginated.checks.map(c => ({ ...c, status: statusMap.get(c.id) }))
      const totalChecks = paginated.total
      const pagination = { page, limit, total: totalChecks }

      // Build active filters for display
      const activeFilters: string[] = []
      if (flags.tag) activeFilters.push(...flags.tag.map(t => `tag=${t}`))
      if (flags.search) activeFilters.push(`search="${flags.search}"`)
      if (flags.type) activeFilters.push(`type=${flags.type}`)
      if (flags.status) activeFilters.push(`status=${flags.status}`)

      // JSON output
      if (flags.output === 'json') {
        const totalPages = Math.ceil(totalChecks / limit)
        this.log(JSON.stringify({
          data: checks,
          pagination: { page, limit, total: totalChecks, totalPages },
        }, null, 2))
        return
      }

      if (totalChecks === 0 && activeFilters.length === 0) {
        this.log('No checks found.')
        return
      }

      const fmt: OutputFormat = flags.output === 'md' ? 'md' : 'terminal'

      // Markdown output
      if (fmt === 'md') {
        this.log(formatChecks(checks, fmt, { pagination }))
        return
      }

      // Table output
      const output: string[] = []

      output.push(formatSummaryBar(statuses, totalChecks))
      output.push('')

      if (checks.length === 0) {
        const filterDesc = activeFilters.join(', ')
        output.push(chalk.dim(`No checks matching: ${filterDesc}`))
        output.push('')
        output.push(chalk.dim('Try:'))
        output.push(`  checkly checks list ${chalk.dim('(show all)')}`)
      } else {
        output.push(formatChecks(checks, fmt, { showId: !flags['hide-id'] }))
        output.push('')
        output.push(formatPaginationInfo(pagination))
        output.push('')
        const args = ['checkly', 'checks', 'list']
        if (limit !== DEFAULT_LIMIT) args.push('--limit', String(limit))
        for (const tag of flags.tag ?? []) args.push('--tag', tag.replaceAll(',', '\\,'))
        if (flags.search) args.push('--search', flags.search)
        if (flags.type) args.push('--type', flags.type)
        if (flags.status) args.push('--status', flags.status)
        if (flags['hide-id']) args.push('--hide-id')
        output.push(formatNavigationHints(pagination, activeFilters, shellJoin(args)))
      }

      this.log(output.join('\n'))
    } catch (err: any) {
      this.style.longError('Failed to list checks.', err)
      process.exitCode = 1
    }
  }
}
