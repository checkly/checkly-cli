import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'

import { beforeEach, describe, expect, it, vi } from 'vitest'

const request = vi.hoisted(() => vi.fn())

vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  readFile: vi.fn(),
}))
vi.mock('../../rest/api.js', () => ({ getApi: () => ({ request, defaults: {} }) }))

import Api from '../api.js'
import { createCommandContext } from './helpers/command-context.js'

async function send (file: string) {
  vi.mocked(readFile).mockResolvedValue(file)
  const flags = { field: [], header: [], input: 'body.json' }
  const ctx = createCommandContext({ command: Api, parsed: { args: { endpoint: '/v1/checks' }, flags } })
  await Api.prototype.run.call(ctx as any)
  return request.mock.calls[0][0].data
}

describe('checkly api --input', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    request.mockResolvedValue({ status: 204, statusText: '', headers: {}, data: Readable.from([]) })
  })

  it('sends a JSON file as JSON', async () => {
    expect(await send('{"name":"Test"}')).toEqual({ name: 'Test' })
  })

  it('sends a JSON file that starts with a byte order mark as JSON', async () => {
    expect(await send('\uFEFF{"name":"Test"}')).toEqual({ name: 'Test' })
  })

  it('sends any other file unchanged', async () => {
    expect(await send('\uFEFFa=1')).toBe('\uFEFFa=1')
  })
})
