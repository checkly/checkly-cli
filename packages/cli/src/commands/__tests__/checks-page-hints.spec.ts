import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../rest/api', () => ({
  checks: { getAllPaginated: vi.fn(), fetchAll: vi.fn() },
  alertChannels: { getAllPaginated: vi.fn() },
  checkStatuses: { fetchAll: vi.fn().mockResolvedValue([]) },
  batchAnalytics: { get: vi.fn().mockResolvedValue({ data: [] }) },
}))

import { passingCheck } from '../../formatters/__tests__/__fixtures__/fixtures.js'
import { stripAnsi } from '../../formatters/render.js'
import * as api from '../../rest/api.js'
import AlertChannelsList from '../alert-channels/list.js'
import ChecksList from '../checks/list.js'
import ChecksStats from '../checks/stats.js'
import { createCommandContext } from './helpers/command-context.js'

async function run (
  command: typeof ChecksList | typeof ChecksStats | typeof AlertChannelsList,
  flags: Record<string, unknown>,
  argv: string[] = [],
) {
  const ctx = createCommandContext({
    command,
    parsed: { argv, flags: { limit: 25, page: 2, range: 'last24Hours', output: 'table', ...flags } },
    members: { fetchBatchAnalytics: () => Promise.resolve([]) },
  })
  await command.prototype.run.call(ctx as any)
  return stripAnsi(ctx.logged.join('\n'))
}

describe('page hints', () => {
  beforeEach(() => {
    vi.mocked(api.checks.getAllPaginated).mockResolvedValue({ checks: [passingCheck], total: 100, page: 2, limit: 25 })
  })

  it('stay short when no flags are set', async () => {
    const list = await run(ChecksList, {})
    expect(list).toMatch(/checkly checks list --page 3$/m)
    expect(list).toMatch(/checkly checks list --page 1$/m)
    expect(await run(ChecksStats, {})).toMatch(/checkly checks stats --page 3$/m)
  })

  it('keep the page size and filters of checks list', async () => {
    const flags = {
      'limit': 5, 'tag': ['prod', 'team a'], 'search': 'it\'s', 'type': 'API', 'status': 'failing', 'hide-id': true,
    }
    const command = 'checkly checks list --limit 5 --tag prod --tag \'team a\' --search \'it\'"\'"\'s\''
      + ' --type API --status failing --hide-id'
    const output = await run(ChecksList, flags)
    expect(output).toContain(`${command} --page 3`)
    expect(output).toContain(`${command} --page 1`)
  })

  it('keep the range, page size and filters of checks stats', async () => {
    const output = await run(ChecksStats, { range: 'last7Days', limit: 5, tag: ['prod'], search: 'home', type: 'API' })
    const command = 'checkly checks stats --range last7Days --limit 5 --tag prod --search home --type API'
    expect(output).toContain(`${command} --page 3`)
    expect(output).toContain(`${command} --page 1`)
  })

  it('keep a comma in a tag of checks list from splitting it', async () => {
    expect(await run(ChecksList, { tag: ['a,b'] })).toContain('checkly checks list --tag \'a\\,b\' --page 3')
  })

  it('are left out of checks stats for explicit IDs, which are all shown at once', async () => {
    const checks = ['a', 'b', 'c'].map(id => ({ ...passingCheck, id }))
    vi.mocked(api.checks.fetchAll).mockResolvedValue(checks)
    const output = await run(ChecksStats, { limit: 1, page: 1 }, ['a', 'b', 'c'])
    expect(output).toContain('Showing 1-3 of 3')
    expect(output).not.toContain('--page')
  })

  it('keep the page size of alert-channels list', async () => {
    const alertChannels = [{ id: 1, type: 'EMAIL', config: { address: 'a@example.com' } }] as any
    vi.mocked(api.alertChannels.getAllPaginated).mockResolvedValue({ alertChannels, total: 100, page: 2, limit: 5 })
    const output = await run(AlertChannelsList, { limit: 5 })
    expect(output).toContain('checkly alert-channels list --limit 5 --page 3')
    expect(output).toContain('checkly alert-channels list --limit 5 --page 1')
    expect(await run(AlertChannelsList, {})).toContain('checkly alert-channels list --page 3')
  })
})
