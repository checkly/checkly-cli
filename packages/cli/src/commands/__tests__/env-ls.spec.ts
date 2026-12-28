import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../rest/api', () => ({
  environmentVariables: { getAll: vi.fn() },
}))

import * as api from '../../rest/api.js'
import type { EnvironmentVariable } from '../../rest/environment-variables.js'
import EnvLs from '../env/ls.js'
import { createCommandContext } from './helpers/command-context.js'

const variables: EnvironmentVariable[] = [
  { key: 'PLAIN', value: 'one\ntwo', locked: false, secret: false },
  { key: 'LOCKED', value: 'made-up-locked', locked: true, secret: false },
  { key: 'SECRET', value: null, locked: false, secret: true },
  { key: 'EMPTY', value: '', locked: false, secret: false },
]

async function list (data: EnvironmentVariable[], output = 'env') {
  vi.mocked(api.environmentVariables.getAll).mockResolvedValue({ data } as any)
  const ctx = createCommandContext({ command: EnvLs, parsed: { flags: { output } } })
  await EnvLs.prototype.run.call(ctx as any)
  return { stdout: ctx.logged.join('\n'), stderr: ctx.loggedToStderr.join('\n') }
}

describe('env ls', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    process.exitCode = undefined
  })

  it('prints KEY=value lines by default and offers JSON', () => {
    expect(EnvLs.flags.output.default).toBe('env')
    expect(EnvLs.flags.output.options).toEqual(['env', 'json'])
  })

  it('keeps stdout to plain KEY=value lines, locked values included', async () => {
    const { stdout } = await list(variables)

    expect(stdout).toBe('PLAIN=one\\ntwo\nLOCKED=made-up-locked\nSECRET=\nEMPTY=')
  })

  it('labels secret, locked and empty variables on stderr, without their values', async () => {
    const { stderr } = await list(variables)

    expect(stderr).toBe([
      'Environment variables:',
      '',
      'Secret, value hidden: SECRET',
      'Locked: LOCKED',
      'Empty: EMPTY',
    ].join('\n'))
  })

  it('says when the role may not see a locked value', async () => {
    const { stdout, stderr } = await list([{ key: 'LOCKED', value: null, locked: true, secret: false }])

    expect(stdout).toBe('LOCKED=')
    expect(stderr).toContain('Locked, value hidden from your role: LOCKED')
    expect(stderr).not.toContain('Empty')
  })

  it('prints no labels when there is nothing to tell apart', async () => {
    const { stderr } = await list([{ key: 'PLAIN', value: 'one', locked: false }])

    expect(stderr).toBe('Environment variables:')
  })

  it('leaves secret and locked values out of the JSON output', async () => {
    const { stdout, stderr } = await list(variables, 'json')

    expect(JSON.parse(stdout)).toEqual({
      data: [
        { key: 'PLAIN', value: 'one\ntwo', locked: false, secret: false },
        { key: 'LOCKED', value: null, locked: true, secret: false },
        { key: 'SECRET', value: null, locked: false, secret: true },
        { key: 'EMPTY', value: '', locked: false, secret: false },
      ],
      pagination: { nextId: null, length: 4 },
    })
    expect(stdout).not.toContain('made-up-locked')
    expect(stderr).toBe('')
  })

  it('shows in JSON that a locked variable is empty', async () => {
    const { stdout } = await list([{ key: 'LOCKED', value: '', locked: true }], 'json')

    expect(JSON.parse(stdout).data).toEqual([{ key: 'LOCKED', value: '', locked: true, secret: false }])
  })

  it('prints an empty list', async () => {
    expect((await list([])).stdout).toBe('No environment variables found.')
    expect(JSON.parse((await list([], 'json')).stdout)).toEqual({
      data: [],
      pagination: { nextId: null, length: 0 },
    })
  })

  it('fails with exit code 1 when the API call fails', async () => {
    const error = new Error('nope')
    vi.mocked(api.environmentVariables.getAll).mockRejectedValue(error)
    const ctx = createCommandContext({ command: EnvLs, parsed: { flags: { output: 'json' } } })

    await EnvLs.prototype.run.call(ctx as any)

    expect(ctx.style.outputFormat).toBe('json')
    expect(ctx.style.longError).toHaveBeenCalledWith('Failed to list environment variables.', error)
    expect(process.exitCode).toBe(1)
  })
})
