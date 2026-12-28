import { ExecaError } from 'execa'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { runCheckly } from '../run-checkly'

// `checks get` makes five API requests per run and usually finishes in 1-2s, but in
// CI it has occasionally run past the global 15s test timeout. A test timeout above
// runCheckly()'s 30s command timeout lets a slow run finish, or fail as an ExecaError
// that carries the command's output instead of an opaque Vitest timeout.
describe('checkly checks get', { timeout: 45_000 }, () => {
  let fixt: FixtureSandbox
  let checkId: string
  let checkName: string

  beforeAll(async () => {
    fixt = await FixtureSandbox.create({})

    const { stdout } = await runCheckly(fixt, ['checks', 'list', '--output', 'json', '--limit', '1'])
    const parsed = JSON.parse(stdout)
    expect(parsed.data.length).toBeGreaterThan(0)
    checkId = parsed.data[0].id
    checkName = parsed.data[0].name
  }, 180_000)

  afterAll(async () => {
    await fixt?.destroy()
  })

  it('should get check detail with default output', async () => {
    const { stdout } = await runCheckly(fixt, ['checks', 'get', checkId])
    expect(stdout).toBeTruthy()
  })

  it('should output valid JSON with --output json', async () => {
    const { stdout } = await runCheckly(fixt, ['checks', 'get', checkId, '--output', 'json'])
    const parsed = JSON.parse(stdout)
    expect(parsed.check.id).toBe(checkId)
  })

  it('should output markdown with --output md', async () => {
    const { stdout } = await runCheckly(fixt, ['checks', 'get', checkId, '--output', 'md'])
    expect(stdout).toContain('| Field | Value |')
  })

  it('points from a name in place of the ID to the search', async () => {
    // One word of the name, so that no shell on the way has anything to quote.
    const word = checkName.match(/[a-z0-9]{3,}/i)?.[0] ?? checkName

    const error = await runCheckly(fixt, ['checks', 'get', word, '--output', 'json']).then(() => undefined, err => err)
    expect(error).toBeInstanceOf(ExecaError)
    expect(error.exitCode).toBe(1)
    expect(JSON.parse(error.stdout)).toMatchObject({
      hint: expect.stringContaining(`npx checkly checks list --search ${word}`),
    })

    const { stdout } = await runCheckly(fixt, ['checks', 'list', '--search', word, '--output', 'json', '--limit', '1'])
    // Another run on the account may have deleted the check since.
    for (const { name } of JSON.parse(stdout).data) {
      expect(name.toLowerCase()).toContain(word.toLowerCase())
    }
  })

  it('should fail for nonexistent check ID', async () => {
    try {
      await runCheckly(fixt, ['checks', 'get', 'nonexistent-check-id-00000'])
      expect.unreachable('Expected command to fail for nonexistent check ID')
    } catch (err) {
      if (err instanceof ExecaError) {
        expect(err.exitCode).not.toBe(0)
      } else {
        throw err
      }
    }
  })
})
