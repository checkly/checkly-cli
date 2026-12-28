import path from 'node:path'

import { ExecaError } from 'execa'
import { nanoid } from 'nanoid'
import { describe, beforeAll, afterAll, it, expect } from 'vitest'

import { FixtureSandbox } from '../../../src/testing/fixture-sandbox'
import { runCheckly } from '../../run-checkly'

describe('checkly env ls', () => {
  const executionId = nanoid(5)
  const plain = `testenvvarsls-${executionId}`
  const locked = `testenvvarsls-locked-${executionId}`
  const secret = `testenvvarsls-secret-${executionId}`
  const keys = [plain, locked, secret]
  let fixt: FixtureSandbox

  // The account may hold other variables. Assert on this run's own lines only,
  // so that a failure never prints anyone else's values to the CI log.
  const ownLines = (output: string) => output.split(/\r?\n/).filter(line => line.includes(executionId))

  beforeAll(async () => {
    fixt = await FixtureSandbox.create({
      source: path.join(__dirname, '..', 'fixtures', 'check-parse-error'),
    })
    await runCheckly(fixt, ['env', 'add', plain, 'testvalue'])
    await runCheckly(fixt, ['env', 'add', locked, 'made-up-locked-value', '--locked'])
    await runCheckly(fixt, ['env', 'add', secret, 'made-up-secret-value', '--secret'])
  }, 180_000)

  afterAll(async () => {
    for (const key of keys) {
      try {
        await runCheckly(fixt, ['env', 'rm', key, '--force'])
      } catch {
        // ignore cleanup errors
      }
    }
    await fixt?.destroy()
  }, 180_000)

  it('should list the variables as KEY=value on stdout and label them on stderr', async () => {
    const { stdout, stderr } = await runCheckly(fixt, ['env', 'ls'])

    expect(ownLines(stdout).sort()).toEqual([
      `${plain}=testvalue`,
      `${locked}=made-up-locked-value`,
      `${secret}=`,
    ].sort())

    // Other variables may share a label's line: keep the label and this run's key.
    const labels = ownLines(stderr).map(line => {
      const [label, listed] = line.split(': ')
      return [label, ...listed.split(', ').filter(key => keys.includes(key))]
    })
    expect(labels).toEqual([
      ['Secret, value hidden', secret],
      ['Locked', locked],
    ])
  })

  it('should leave locked and secret values out of the JSON output', async () => {
    const { stdout } = await runCheckly(fixt, ['env', 'ls', '--output', 'json'])

    let list: { data: Array<{ key: string }> } | undefined
    try {
      list = JSON.parse(stdout)
    } catch {
      // The parser's own message quotes the output.
    }
    expect(list !== undefined, 'stdout is a JSON document').toBe(true)

    const own = list!.data.filter(({ key }) => keys.includes(key))
    expect(own).toHaveLength(3)
    expect(own).toEqual(expect.arrayContaining([
      { key: plain, value: 'testvalue', locked: false, secret: false },
      { key: locked, value: null, locked: true, secret: false },
      { key: secret, value: null, locked: false, secret: true },
    ]))
  })

  it('should refuse an unknown flag', async () => {
    let failure: ExecaError | undefined
    try {
      await runCheckly(fixt, ['env', 'ls', '--bogus'])
    } catch (err) {
      if (!(err instanceof ExecaError)) {
        throw err
      }
      failure = err
    }

    expect(failure?.exitCode).toBe(2)
    expect(failure?.stderr).toContain('Nonexistent flag: --bogus')
    expect(failure?.stdout).toBe('')
  })
})
