import { Parser } from '@oclif/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../rest/api', () => ({
  incidents: { get: vi.fn(), createUpdate: vi.fn(), update: vi.fn() },
}))

import * as api from '../../../rest/api.js'
import IncidentsUpdate from '../update.js'
import { createCommandContext } from '../../__tests__/helpers/command-context.js'

// Parses argv with the command's own flags, so that a flag's `default` counts.
async function commandContext (argv: string[]) {
  const { args, flags, metadata } = await Parser.parse(['inc-1', '--message', 'Fix deployed', ...argv], {
    args: IncidentsUpdate.args,
    flags: IncidentsUpdate.flags,
  })
  return createCommandContext({ command: IncidentsUpdate, parsed: { args, flags, metadata } })
}

function mockIncident (lastUpdateStatus: string) {
  vi.mocked(api.incidents.get).mockResolvedValue({ id: 'inc-1', name: 'DB outage', lastUpdateStatus } as any)
}

describe('incidents update status', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.incidents.createUpdate).mockResolvedValue({ id: 'upd-1' } as any)
  })

  it.each([
    'INVESTIGATING',
    'IDENTIFIED',
    'MONITORING',
    'RESOLVED',
  ])('keeps the current status %s without --status', async status => {
    mockIncident(status)

    const context = await commandContext(['--force', '--output', 'json'])
    await IncidentsUpdate.prototype.run.call(context as any)

    expect(vi.mocked(api.incidents.createUpdate).mock.calls[0][1].status).toBe(status)
  })

  it('sets the status given with --status', async () => {
    mockIncident('MONITORING')

    const context = await commandContext(['--status', 'identified', '--force', '--output', 'json'])
    await IncidentsUpdate.prototype.run.call(context as any)

    expect(vi.mocked(api.incidents.createUpdate).mock.calls[0][1].status).toBe('IDENTIFIED')
  })

  it('previews the status the update will have', async () => {
    mockIncident('MONITORING')

    const unchanged = await commandContext(['--dry-run'])
    await expect(IncidentsUpdate.prototype.run.call(unchanged as any)).rejects.toThrow('EXIT_0')
    expect(JSON.parse(unchanged.logged[0]).changes).toContain('Status: monitoring (unchanged)')

    const changed = await commandContext(['--status', 'identified', '--dry-run'])
    await expect(IncidentsUpdate.prototype.run.call(changed as any)).rejects.toThrow('EXIT_0')
    expect(JSON.parse(changed.logged[0]).changes).toContain('Status: identified')
  })
})
