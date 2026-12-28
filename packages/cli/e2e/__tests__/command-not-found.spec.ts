import { ExecaError } from 'execa'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { runCheckly } from '../run-checkly'

describe('command-not-found', () => {
  let fixt: FixtureSandbox

  beforeAll(async () => {
    fixt = await FixtureSandbox.create({})
  }, 180_000)

  afterAll(async () => {
    await fixt?.destroy()
  })

  it('points users to the docs and skills command for unknown commands', async () => {
    try {
      await runCheckly(fixt, ['does-not-exist'])
      expect.unreachable('Expected command to fail')
    } catch (err) {
      if (err instanceof ExecaError) {
        expect(err.exitCode).toBe(127)
        expect(err.stderr).toContain('does-not-exist is not a checkly command')
        expect(err.stderr).toContain('https://www.checklyhq.com/docs/cli/')
        expect(err.stderr).toContain('checkly skills')
        expect(err.stderr).toContain('checkly help')
        expect(err.stderr).not.toContain('Did you mean')
      } else {
        throw err
      }
    }
  })

  it.each([
    ['a singular topic', ['check', 'list'], 'Did you mean: checkly checks list'],
    ['help for a topic', ['help', 'checks'], 'Did you mean: checkly checks --help'],
    ['a typo, with its flags', ['depoy', '--preview'], 'Did you mean: checkly deploy --preview'],
    ['an unknown command of a known topic', ['env', 'list'], 'checkly env ls'],
  ])('suggests what to run for %s', async (_, args, suggestion) => {
    const error = await runCheckly(fixt, args).then(() => undefined, err => err)

    expect(error).toBeInstanceOf(ExecaError)
    expect(error.exitCode).toBe(127)
    expect(error.stdout).toBe('')
    expect(error.stderr).toContain(suggestion)
  })

  it('suggests what to run for the help of an unknown command', async () => {
    const error = await runCheckly(fixt, ['check', 'list', '--help']).then(() => undefined, err => err)

    expect(error).toBeInstanceOf(ExecaError)
    expect(error.exitCode).toBe(2)
    expect(error.stderr).toContain('Did you mean: checkly checks list --help')
  })
})
