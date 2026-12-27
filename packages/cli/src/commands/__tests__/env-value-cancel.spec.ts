import { beforeEach, describe, expect, it, vi } from 'vitest'

import * as api from '../../rest/api.js'
import EnvAdd from '../env/add.js'
import EnvUpdate from '../env/update.js'

// What `prompts` answers when the question is cancelled with Ctrl+C.
vi.mock('../../helpers/prompts.js', () => ({ prompt: vi.fn(() => Promise.resolve({})) }))
vi.mock('../../rest/api.js', () => ({
  environmentVariables: { add: vi.fn(), update: vi.fn() },
}))

describe('cancelling the question for a value', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each([['add', EnvAdd], ['update', EnvUpdate]] as const)('makes env %s fail without a request', async (_, Env) => {
    const command = new Env(['FOO'], { runHook: () => ({ successes: [], failures: [] }) } as any)
    await expect(command.run()).rejects.toThrow('No value received for "FOO"')
    expect(api.environmentVariables.add).not.toHaveBeenCalled()
    expect(api.environmentVariables.update).not.toHaveBeenCalled()
  })
})
