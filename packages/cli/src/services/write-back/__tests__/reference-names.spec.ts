import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Session } from '../../../constructs/session.js'
import type { AlertChannel } from '../../../rest/alert-channels.js'
import type { PrivateLocationApi } from '../../../rest/private-locations.js'
import { fetchReferencedNames, type NameSources } from '../reference-names.js'

/** REST resources answering from `channels` by id and with `locations`, and their mocked methods. */
function sources (channels: Record<number, AlertChannel>, locations: PrivateLocationApi[] = []) {
  const get = vi.fn((id: number) => channels[id] === undefined
    ? Promise.reject(new Error('404'))
    : Promise.resolve(channels[id]))
  const getAll = vi.fn(() => Promise.resolve({ data: locations }))
  return { get, getAll, api: { alertChannels: { get }, privateLocations: { getAll } } as unknown as NameSources }
}

beforeEach(() => {
  Session.reset()
})

afterEach(() => {
  Session.reset()
})

describe('fetchReferencedNames', () => {
  it('names an alert channel by its name, or else by what its configuration addresses', async () => {
    const { api, get } = sources({
      1: { id: 1, type: 'SLACK', name: 'On-call Slack', config: { url: 'https://hooks.example.com/secret' } },
      2: { id: 2, type: 'EMAIL', name: '', config: { address: 'ops@example.com' } },
      3: { id: 3, type: 'WEBHOOK', config: { url: 'https://example.com/hook?token=secret' } },
    })
    const names = await fetchReferencedNames({ 'alert-channel': ['1', '2', '3'], 'private-location': [] }, api)
    expect(names).toEqual({
      'alert-channel': { 1: 'On-call Slack', 2: 'ops@example.com', 3: 'webhook alert channel' },
      'private-location': {},
    })
    expect(get.mock.calls).toEqual([[1], [2], [3]])
  })

  it('leaves out a channel it cannot read, and names the rest', async () => {
    const { api } = sources({ 1: { id: 1, type: 'SLACK', name: 'On-call Slack' } })
    const names = await fetchReferencedNames({ 'alert-channel': ['1', '404'], 'private-location': [] }, api)
    expect(names['alert-channel']).toEqual({ 1: 'On-call Slack' })
  })

  it('names private locations from those loading the project fetched, reading none', async () => {
    Session.privateLocations = [{ id: 'pl-1', slugName: 'office', name: 'Office DC' }]
    const { api, getAll } = sources({})
    const names = await fetchReferencedNames({ 'alert-channel': [], 'private-location': ['pl-1'] }, api)
    expect(names['private-location']).toEqual({ 'pl-1': 'Office DC' })
    expect(getAll).not.toHaveBeenCalled()
  })

  it('reads the private locations once when those fetched lack one', async () => {
    Session.privateLocations = [{ id: 'pl-1', slugName: 'office', name: 'Office DC' }]
    const { api, getAll } = sources({}, [
      { id: 'pl-1', slugName: 'office', name: 'Office DC' },
      { id: 'pl-2', slugName: 'lab', name: 'Lab' },
      { id: 'pl-3', slugName: 'other', name: 'Other' },
    ])
    const names = await fetchReferencedNames({ 'alert-channel': [], 'private-location': ['pl-1', 'pl-2'] }, api)
    expect(names['private-location']).toEqual({ 'pl-1': 'Office DC', 'pl-2': 'Lab' })
    expect(getAll).toHaveBeenCalledOnce()
  })

  it('names no private location when they cannot be read', async () => {
    const { api, getAll } = sources({})
    getAll.mockRejectedValue(new Error('403'))
    const names = await fetchReferencedNames({ 'alert-channel': [], 'private-location': ['pl-1'] }, api)
    expect(names['private-location']).toEqual({})
  })

  it('makes no request when there is nothing to name', async () => {
    const { api, get, getAll } = sources({})
    expect(await fetchReferencedNames({ 'alert-channel': [], 'private-location': [] }, api))
      .toEqual({ 'alert-channel': {}, 'private-location': {} })
    expect(get).not.toHaveBeenCalled()
    expect(getAll).not.toHaveBeenCalled()
  })
})
