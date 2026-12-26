import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../rest/api', () => ({}))

vi.mock('../../../helpers/prompts', () => ({ prompt: vi.fn() }))

import { prompt } from '../../../helpers/prompts.js'
import { createCommandContext } from '../../__tests__/helpers/command-context.js'
import ImportPlanCommand from '../plan.js'

describe('import plan when --config names a missing file', () => {
  let dir: string

  beforeEach(async () => {
    vi.mocked(prompt).mockReset().mockRejectedValue(new Error('asked to set up a project'))
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'import-missing-config-'))
  })

  afterEach(() => fs.rm(dir, { recursive: true, force: true }))

  async function run () {
    const ctx = createCommandContext({
      parsed: { flags: { config: path.join(dir, 'checkly.stagin.config.ts'), root: '__checks__' }, argv: [] },
    })
    // The command keeps private methods, which need a real instance.
    const command = new ImportPlanCommand([], {} as any)
    for (const name of ['parse', 'log', 'logToStderr', 'exit', 'error', 'style'] as const) {
      Object.defineProperty(command, name, { value: ctx[name], writable: true })
    }
    await command.run()
  }

  it('stops instead of offering to set up a project over the existing config', async () => {
    await fs.writeFile(path.join(dir, 'checkly.config.ts'), 'my config')

    await expect(run()).rejects.toThrow('checkly.stagin.config.ts')

    expect(prompt).not.toHaveBeenCalled()
    expect(await fs.readFile(path.join(dir, 'checkly.config.ts'), 'utf8')).toBe('my config')
  })

  it('still offers to set up a project when there is no config', async () => {
    await expect(run()).rejects.toThrow('asked to set up a project')
  })
})
