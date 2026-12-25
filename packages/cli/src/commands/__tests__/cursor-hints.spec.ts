import { describe, expect, it, vi } from 'vitest'

vi.mock('../../rest/api.js', () => ({
  accountMembers: { getAll: vi.fn() },
  statusPages: { getAll: vi.fn() },
  checks: { get: vi.fn() },
  checkStatuses: { get: vi.fn().mockRejectedValue(new Error('none')) },
  checkResults: { getAll: vi.fn() },
  errorGroups: { getByCheckId: vi.fn().mockResolvedValue({ data: [] }) },
  analytics: { get: vi.fn().mockRejectedValue(new Error('none')) },
}))

import { stripAnsi } from '../../formatters/render.js'
import * as api from '../../rest/api.js'
import ChecksGet from '../checks/get.js'
import Members from '../members.js'
import StatusPagesList from '../status-pages/list.js'
import { createCommandContext } from './helpers/command-context.js'

async function run (
  command: typeof ChecksGet | typeof Members | typeof StatusPagesList,
  flags: Record<string, unknown>,
) {
  const ctx = createCommandContext({ command, parsed: { args: { id: 'check-1' }, flags } })
  await command.prototype.run.call(ctx as any)
  return stripAnsi(ctx.logged.join('\n'))
}

describe('next page hints with a cursor', () => {
  it('keep the filters of members', async () => {
    const members = [{ type: 'invite', id: 'i1', email: 'a@example.com', role: 'ADMIN', status: 'PENDING' }]
    vi.mocked(api.accountMembers.getAll).mockResolvedValue({ data: { members, length: 1, nextId: 'abc' } } as any)

    expect(await run(Members, { limit: 1, output: 'table' })).toMatch(/checkly members --limit 1 --next-id abc$/m)

    const flags = { limit: 1, search: 'jane d', type: 'invite', role: 'Admin', status: 'pending' }
    expect(await run(Members, { ...flags, 'hide-id': true, 'output': 'table' })).toContain(
      'checkly members --limit 1 --search \'jane d\' --type invite --role admin --status pending'
      + ' --hide-id --next-id abc',
    )
  })

  it('keep the page size of status-pages list', async () => {
    const entries = [{ id: 'sp1', name: 'Status', url: 'status', cards: [] }]
    vi.mocked(api.statusPages.getAll).mockResolvedValue({ entries, length: 1, nextId: 'abc' } as any)

    expect(await run(StatusPagesList, { limit: 25, output: 'table' }))
      .toMatch(/checkly status-pages list --cursor abc$/m)
    expect(await run(StatusPagesList, { limit: 1, compact: true, output: 'table' }))
      .toContain('checkly status-pages list --limit 1 --compact --cursor abc')
  })

  it('keep the options of checks get', async () => {
    vi.mocked(api.checks.get).mockResolvedValue({
      data: { id: 'check-1', name: 'Home', checkType: 'API', activated: true, frequency: 10, locations: [], tags: [] },
    } as any)
    vi.mocked(api.checkResults.getAll).mockResolvedValue({ data: { entries: [], length: 0, nextId: 'abc' } } as any)
    const defaults = { 'results-limit': 10, 'stats-range': 'last24Hours', 'output': 'detail' }

    expect(await run(ChecksGet, defaults)).toMatch(/checkly checks get check-1 --results-cursor abc$/m)
    expect(await run(ChecksGet, {
      ...defaults,
      'results-limit': 2,
      'stats-range': 'last7Days',
      'group-by': 'location',
      'metrics': 'availability, responseTime',
      'filter-status': 'failure',
    })).toContain(
      'checkly checks get check-1 --results-limit 2 --stats-range last7Days --group-by location'
      + ' --metrics \'availability, responseTime\' --filter-status failure --results-cursor abc',
    )
  })
})
