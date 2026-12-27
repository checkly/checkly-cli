import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const download = vi.hoisted(() => vi.fn())
vi.mock('../../rest/api.js', () => ({ checklyStorage: { download } }))

import { pullSnapshots } from '../snapshot-service.js'

describe('pullSnapshots()', () => {
  let directory: string

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'pull-snapshots-'))
    download.mockImplementation(() => Promise.resolve({ data: Readable.from(['new ', 'image']) }))
  })

  afterEach(() => fs.rm(directory, { recursive: true, force: true }))

  it('writes the snapshots, replacing existing files', async () => {
    await fs.writeFile(path.join(directory, 'a.png'), 'a longer old image')

    await pullSnapshots(directory, [{ key: '1', path: 'a.png' }, { key: '2', path: 'new/b.png' }])

    expect(await fs.readFile(path.join(directory, 'a.png'), 'utf8')).toBe('new image')
    expect(await fs.readFile(path.join(directory, 'new', 'b.png'), 'utf8')).toBe('new image')
  })

  it('reports a snapshot that cannot be written', async () => {
    await fs.mkdir(path.join(directory, 'a.png'))

    await expect(pullSnapshots(directory, [{ key: '1', path: 'a.png' }]))
      .rejects.toThrow('Error downloading snapshots:')
  })

  it.each([
    ['fails', () => Promise.reject(new Error('aborted'))],
    ['stops partway', () => Promise.resolve({
      data: Readable.from((async function* () {
        yield Buffer.from('part')
        await new Promise(resolve => setImmediate(resolve))
        throw new Error('aborted')
      })()),
    })],
  ])('keeps the existing file when the download %s', async (_, response) => {
    await fs.writeFile(path.join(directory, 'a.png'), 'old image')
    download.mockImplementation(response)

    await expect(pullSnapshots(directory, [{ key: '1', path: 'a.png' }]))
      .rejects.toThrow('Error downloading snapshots: aborted')

    expect(await fs.readFile(path.join(directory, 'a.png'), 'utf8')).toBe('old image')
  })
})
