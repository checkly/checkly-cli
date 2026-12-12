import { afterEach, describe, expect, it, vi } from 'vitest'
import * as api from '../../../rest/api.js'
import type { StatusPageIncident } from '../../../rest/incidents.js'
import { createCommandContext } from '../../__tests__/helpers/command-context.js'
import IncidentsList from '../list.js'

vi.mock('../../../rest/api.js', () => ({
  incidents: { getAll: vi.fn() },
  statusPages: { get: vi.fn() },
}))

const incident: StatusPageIncident = {
  id: 'inc-1',
  name: 'Database outage',
  severity: 'MAJOR',
  lastUpdateStatus: 'INVESTIGATING',
  services: [{ id: 'svc-1', name: 'Database' }],
  incidentUpdates: [],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: null,
}

async function list (flags: Record<string, unknown>) {
  const ctx = createCommandContext({
    command: IncidentsList,
    parsed: { flags: { status: 'open', limit: 1, output: 'table', ...flags } },
  })
  await IncidentsList.prototype.run.call(ctx as any)
  return ctx
}

describe('incidents list pagination', () => {
  afterEach(() => {
    vi.resetAllMocks()
    process.exitCode = undefined
  })

  it('can follow nextId past a filtered page without changing the JSON shape', async () => {
    vi.mocked(api.incidents.getAll)
      .mockResolvedValueOnce({ entries: [{ ...incident, lastUpdateStatus: 'RESOLVED' }], length: 1, nextId: 'page-2' })
      .mockResolvedValueOnce({ entries: [incident], length: 1, nextId: null })

    const first = await list({ output: 'json' })
    const page = JSON.parse(first.logged.join('\n'))
    expect(page).toEqual({ data: [], count: 0, nextId: 'page-2' })

    const second = await list({ output: 'json', cursor: page.nextId })
    expect(api.incidents.getAll).toHaveBeenLastCalledWith({ limit: 1, nextId: 'page-2' })
    expect(JSON.parse(second.logged.join('\n'))).toEqual({ data: [incident], count: 1 })
  })

  it.each(['table', 'md'])('keeps filters in the %s next command even when no services match', async output => {
    vi.mocked(api.incidents.getAll).mockResolvedValue({ entries: [incident], length: 1, nextId: 'next page' })
    vi.mocked(api.statusPages.get).mockResolvedValue({ cards: [] } as any)

    const ctx = await list({ 'status-page-id': 'sp-1', 'status': 'all', output })
    const result = ctx.logged.join('\n')
    expect(api.statusPages.get).toHaveBeenCalledWith('sp-1')
    expect(result).toContain('No incidents found on this page.')
    expect(result).toContain('checkly incidents list --cursor \'next page\' --limit 1 --status all --status-page-id sp-1')
    expect(result.includes('--output md')).toBe(output === 'md')
  })

  it('shows the next command after matching results and omits it on the last page', async () => {
    vi.mocked(api.incidents.getAll)
      .mockResolvedValueOnce({ entries: [incident], length: 1, nextId: 'page-2' })
      .mockResolvedValueOnce({ entries: [], length: 0, nextId: null })
    const first = await list({})
    expect(first.logged.join('\n')).toContain(incident.name)
    expect(first.logged.join('\n')).toContain('checkly incidents list --cursor page-2')
    const last = await list({ cursor: 'page-2' })
    expect(last.logged).toEqual(['No incidents found.'])
  })

  it('reports a failed page request without printing a continuation', async () => {
    const error = new Error('Invalid cursor')
    vi.mocked(api.incidents.getAll).mockRejectedValueOnce(error)
    const ctx = await list({ cursor: 'invalid' })
    expect(ctx.style.longError).toHaveBeenCalledWith('Failed to list incidents.', error)
    expect(ctx.logged).toEqual([])
    expect(process.exitCode).toBe(1)
  })
})
