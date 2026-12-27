import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../rest/api', () => ({
  environmentVariables: {
    getAll: vi.fn().mockResolvedValue({ data: [{ key: 'FOO', value: 'bar', locked: false }] }),
  },
}))

import EnvPull from '../env/pull.js'
import { createCommandContext } from './helpers/command-context.js'

describe('env pull', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'checkly-env-pull-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  function createContext (filename: string, force = false) {
    return createCommandContext({ command: EnvPull, parsed: { args: { filename }, flags: { force } } })
  }

  it('writes the variables to the file', async () => {
    const filename = path.join(dir, '.env')
    const ctx = createContext(filename)

    await EnvPull.prototype.run.call(ctx as any)

    expect(await readFile(filename, 'utf8')).toContain('FOO=bar\n')
    expect(ctx.logged.join('\n')).toContain('Success!')
  })

  it('fails when the target directory does not exist', async () => {
    const ctx = createContext(path.join(dir, 'missing', '.env'))

    await expect(EnvPull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(ctx.style.longError).toHaveBeenCalledWith(
      'Your environment variables could not be written.',
      expect.objectContaining({ code: 'ENOENT' }),
    )
    expect(ctx.logged.join('\n')).not.toContain('Success!')
  })

  it('fails when --force targets a directory', async () => {
    const filename = path.join(dir, 'folder')
    await mkdir(filename)
    const ctx = createContext(filename, true)

    await expect(EnvPull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(ctx.style.longError).toHaveBeenCalled()
    expect(ctx.logged.join('\n')).not.toContain('Success!')
  })
})
