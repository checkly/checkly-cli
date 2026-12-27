import chalk from 'chalk'
import type { BatchAnalyticsResult } from '../rest/batch-analytics.js'
import { type CheckWithStatus, type PaginationInfo, resolveStatus } from './checks.js'
import type { OutputFormat, ColumnDef, CommandHint } from './render.js'
import { renderAdaptiveTable, renderCommandHints } from './render.js'
import { findUnit, rangeLabels } from './analytics.js'
import type { QuickRange } from '../rest/analytics.js'

export type StatsRow = CheckWithStatus & { analytics?: BatchAnalyticsResult }

// TRACEROUTE stays in TIMING_TYPES so it keeps its final-hop-latency responseTime
// columns; it additionally gets a bespoke Hops column (see hasTraceroute below).
const TIMING_TYPES = new Set(['API', 'BROWSER', 'PLAYWRIGHT', 'MULTI_STEP', 'URL', 'TCP', 'DNS', 'GRPC', 'SSL', 'TRACEROUTE'])
const ICMP_TYPE = 'ICMP'
const TRACEROUTE_TYPE = 'TRACEROUTE'
const DASH = '—'

/**
 * Format a metric value for the batch stats table.
 *
 * Unlike the single-check detail view, the table needs consistent formatting
 * within each column for visual scanning. Key differences from formatMetricValue:
 * - ms values always display as seconds with 2 decimal places (e.g. 0.34s, 14.71s)
 *   so the suffix and decimal structure are identical across rows for alignment.
 * - Percentages always use .toFixed(2) + "%" — already consistent.
 */
function formatTableMetric (key: string, value: number, format: OutputFormat): string {
  if (key === 'availability') {
    const display = `${value.toFixed(2)}%`
    if (format === 'md') return display
    if (value >= 99.9) return chalk.green(display)
    if (value >= 99) return chalk.yellow(display)
    return chalk.red(display)
  }

  const unit = findUnit(key)
  if (unit === 'ms') {
    const display = `${(value / 1000).toFixed(3)}s`
    if (format === 'md') return display
    if (value < 1000) return chalk.green(display)
    if (value < 5000) return chalk.yellow(display)
    return chalk.red(display)
  }

  if (unit === 'percentage') {
    const display = `${value.toFixed(2)}%`
    if (format === 'md') return display
    return value <= 1 ? chalk.green(display) : chalk.red(display)
  }

  return value.toFixed(2)
}

function metricOrDash (
  key: string,
  value: number | null,
  format: OutputFormat,
  applicable: boolean,
): string {
  if (!applicable || value == null) {
    return format === 'terminal' ? chalk.dim(DASH) : DASH
  }
  return formatTableMetric(key, value, format)
}

function buildColumns (rows: StatsRow[], format: OutputFormat): ColumnDef<StatsRow>[] {
  const hasTiming = rows.some(r => TIMING_TYPES.has(r.checkType))
  const hasIcmp = rows.some(r => r.checkType === ICMP_TYPE)
  const hasTraceroute = rows.some(r => r.checkType === TRACEROUTE_TYPE)

  if (format === 'md') {
    const cols: ColumnDef<StatsRow>[] = [
      { header: 'Name', value: r => r.name },
      { header: 'Type', value: r => r.checkType },
      { header: 'Status', value: (r, fmt) => resolveStatus(r, fmt) },
      {
        header: 'Availability',
        align: 'right',
        value: (r, fmt) => metricOrDash('availability', r.analytics?.availability ?? null, fmt, true),
      },
    ]
    if (hasTiming) {
      cols.push({
        header: 'Resp (avg)',
        align: 'right',
        value: (r, fmt) => metricOrDash('responseTime_avg', r.analytics?.responseTime_avg ?? null, fmt, TIMING_TYPES.has(r.checkType)),
      })
      cols.push({
        header: 'Resp (p95)',
        align: 'right',
        value: (r, fmt) => metricOrDash('responseTime_p95', r.analytics?.responseTime_p95 ?? null, fmt, TIMING_TYPES.has(r.checkType)),
      })
    }
    if (hasIcmp) {
      cols.push({
        header: 'Latency (avg)',
        align: 'right',
        value: (r, fmt) => metricOrDash('latency_avg', r.analytics?.latency_avg ?? null, fmt, r.checkType === ICMP_TYPE),
      })
      cols.push({
        header: 'Packet Loss',
        align: 'right',
        value: (r, fmt) => metricOrDash('packetLoss_avg', r.analytics?.packetLoss_avg ?? null, fmt, r.checkType === ICMP_TYPE),
      })
    }
    if (hasTraceroute) {
      cols.push({
        header: 'Hops (avg)',
        align: 'right',
        value: (r, fmt) => metricOrDash('hopCount_avg', r.analytics?.hopCount_avg ?? null, fmt, r.checkType === TRACEROUTE_TYPE),
      })
    }
    return cols
  }

  const typeWidth = 12
  const statusWidth = 10
  const availWidth = 10
  const metricWidth = 12

  const cols: ColumnDef<StatsRow>[] = [
    {
      header: 'Name',
      minWidth: 20,
      maxWidth: 42,
      value: r => r.name,
    },
    {
      header: 'Type',
      width: typeWidth,
      value: r => r.checkType,
    },
    {
      header: 'Status',
      width: statusWidth,
      value: (r, fmt) => resolveStatus(r, fmt),
    },
    {
      header: 'Avail',
      width: availWidth,
      align: 'right',
      value: (r, fmt) => metricOrDash('availability', r.analytics?.availability ?? null, fmt, true),
    },
  ]

  if (hasTiming) {
    cols.push({
      header: 'Resp (avg)',
      width: metricWidth,
      align: 'right',
      value: (r, fmt) => metricOrDash('responseTime_avg', r.analytics?.responseTime_avg ?? null, fmt, TIMING_TYPES.has(r.checkType)),
    })
    cols.push({
      header: 'Resp (p95)',
      width: metricWidth,
      align: 'right',
      value: (r, fmt) => metricOrDash('responseTime_p95', r.analytics?.responseTime_p95 ?? null, fmt, TIMING_TYPES.has(r.checkType)),
    })
  }

  if (hasIcmp) {
    cols.push({
      header: 'Latency',
      width: metricWidth,
      align: 'right',
      value: (r, fmt) => metricOrDash('latency_avg', r.analytics?.latency_avg ?? null, fmt, r.checkType === ICMP_TYPE),
    })
    cols.push({
      header: 'Pkt Loss',
      width: metricWidth,
      align: 'right',
      value: (r, fmt) => metricOrDash('packetLoss_avg', r.analytics?.packetLoss_avg ?? null, fmt, r.checkType === ICMP_TYPE),
    })
  }

  if (hasTraceroute) {
    cols.push({
      header: 'Hops',
      width: metricWidth,
      align: 'right',
      value: (r, fmt) => metricOrDash('hopCount_avg', r.analytics?.hopCount_avg ?? null, fmt, r.checkType === TRACEROUTE_TYPE),
    })
  }

  return cols
}

export function formatBatchStats (rows: StatsRow[], range: string, format: OutputFormat): string {
  const rangeDisplay = rangeLabels[range as QuickRange] ?? range
  const columns = buildColumns(rows, format)

  if (format === 'md') {
    const heading = `## Stats (${rangeDisplay})\n\n`
    return heading + renderAdaptiveTable(columns, rows, format)
  }

  const heading = chalk.bold('STATS') + ' ' + chalk.dim(`(${rangeDisplay})`)
  return heading + '\n\n' + renderAdaptiveTable(columns, rows, format)
}

/** `statsCommand` is the shell-quoted invocation that reproduces the current page's flags. */
export function formatBatchStatsNavigationHints (
  pagination: PaginationInfo,
  range: string,
  activeFilters: string[],
  statsCommand = 'checkly checks stats',
): string {
  const { page, limit, total } = pagination
  const totalPages = Math.ceil(total / limit)
  const hints: CommandHint[] = []

  if (page < totalPages) {
    hints.push({ label: 'Next page', command: `${statsCommand} --page ${page + 1}` })
  }
  if (page > 1) {
    hints.push({ label: 'Prev page', command: `${statsCommand} --page ${page - 1}` })
  }
  hints.push({ label: 'View check', command: 'checkly checks get <id>' })
  hints.push({
    label: 'Change range',
    command: `checkly checks stats --range ${range === 'last24Hours' ? 'last7Days' : 'last24Hours'}`,
  })
  if (activeFilters.length === 0) {
    hints.push({
      label: 'Filter',
      command: 'checkly checks stats --tag <tag> --type <type> --search <name>',
    })
  }

  return renderCommandHints(hints, { gap: 2 })
}
