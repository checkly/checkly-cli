import fs from 'node:fs'
import path from 'node:path'

import axios from 'axios'
import config from 'config'
import { parse } from 'dotenv'
import { nanoid } from 'nanoid'
import { ExecaError } from 'execa'
import { describe, beforeAll, afterAll, it, expect } from 'vitest'

import { FixtureSandbox } from '../../../src/testing/fixture-sandbox'
import { runCheckly } from '../../run-checkly'
import { runTest } from '../../run-test'

describe('checkly env pull', () => {
  const executionId = nanoid(5)
  let fixt: FixtureSandbox

  // before testing add a new environment variable call envPullTest with value testvalue
  // additionally delete .envPullTest file if it exists
  beforeAll(async () => {
    fixt = await FixtureSandbox.create({
      source: path.join(__dirname, '..', 'fixtures', 'check-parse-error'),
    })
    await runCheckly(fixt, ['env', 'add', `envPullTest-${executionId}`, 'testvalue'])

    // delete .envPullTest file if it exists
    const envPullTestPath = path.join(fixt.root, '.envPullTest')
    if (fs.existsSync(envPullTestPath)) {
      fs.unlinkSync(envPullTestPath)
    }
  }, 180_000)

  // after testing remove the environment variable envPullTest from checkly
  // additionally delete .envPullTest file if it exists
  afterAll(async () => {
    try {
      await runCheckly(fixt, ['env', 'rm', `envPullTest-${executionId}`, '--force'])
    } catch {
      // ignore cleanup errors
    }

    if (fixt) {
      const envPullTestPath = path.join(fixt.root, '.envPullTest')
      if (fs.existsSync(envPullTestPath)) {
        fs.unlinkSync(envPullTestPath)
      }
    }

    await fixt?.destroy()
  })

  // test that env pull .envPullTest creates a .envPullTest file with the correct content
  it('should create a .envPullTest file with the correct content', async () => {
    const { stdout } = await runCheckly(fixt, ['env', 'pull', '.envPullTest'])
    const filename = path.join(fixt.root, '.envPullTest')
    // expect that 'testenvvars' is in the output
    expect(fs.existsSync(filename)).toBe(true)
    expect(fs.readFileSync(filename, 'utf8')).toContain(`envPullTest-${executionId}=testvalue`)
    // result.stdout contains Success! ${filename} file
    expect(stdout).toContain('Success! Environment variables written to .envPullTest.')
  })

  it('should ask for permission to overwrite a .envPullTest file', async () => {
    // create .envPullTest file in directory
    fs.writeFileSync(path.join(fixt.root, '.envPullTest'), 'test=test')
    try {
      await runCheckly(fixt, ['env', 'pull', '.envPullTest'], {
        timeout: 5000,
      })
      expect.unreachable('Expected process to be killed by timeout')
    } catch (err) {
      if (err instanceof ExecaError) {
        // The overwrite question renders on stderr.
        expect(err.stderr).toContain('Found existing file .envPullTest.')
      } else {
        throw err
      }
    }
  })

  it('should overwrite a .envPullTest file w/o asking for permission', async () => {
    // create .envPullTest file in directory
    fs.writeFileSync(path.join(fixt.root, '.envPullTest'), 'test=test')
    const { stdout } = await runCheckly(fixt, ['env', 'pull', '.envPullTest', '--force'])
    // result.stdout contains Success! ${filename} file
    expect(stdout).toContain('Success! Environment variables written to .envPullTest.')
  })
})

describe('checkly env pull and test --env-file', () => {
  const prefix = `envPullTest-${nanoid(5)}`
  const values: Record<string, string> = {
    [`${prefix}-password`]: 'abc#123',
    [`${prefix}-url`]: 'https://example.com/#/login',
    [`${prefix}-key`]: '-----BEGIN KEY-----\nMII==\n-----END KEY-----\n',
    [`${prefix}-spaces`]: ' x ',
    [`${prefix}-quotes`]: '"it\'s"',
  }
  // The API rather than `env add`, since a shell can change such values.
  const api = axios.create({
    baseURL: config.get<string>('baseURL'),
    headers: {
      'x-checkly-account': config.get<string>('accountId'),
      'Authorization': `Bearer ${config.get<string>('apiKey')}`,
    },
  })
  const removeValues = () => Promise.allSettled(
    Object.keys(values).map(name => api.delete(`/v1/variables/${name}`)),
  )
  let fixt: FixtureSandbox

  beforeAll(async () => {
    fixt = await FixtureSandbox.create({
      source: path.join(__dirname, '..', 'fixtures', 'env-pull-project'),
    })
  }, 180_000)

  afterAll(async () => {
    await removeValues()
    await fixt?.destroy()
  })

  it('should give a check the values as they were stored', async () => {
    for (const [key, value] of Object.entries(values)) {
      await api.post('/v1/variables', { key, value, locked: false })
    }
    await runCheckly(fixt, ['env', 'pull', '.envPullTest'])

    // Not the whole file: it holds every variable of the account.
    const pulled = parse(fs.readFileSync(fixt.abspath('.envPullTest'), 'utf8'))
    for (const [name, value] of Object.entries(values)) {
      expect(pulled[name]).toBe(value)
    }

    // A check also gets the variables of its account, so without this it would
    // find values that are missing from the file.
    const removed = await removeValues()
    expect(removed.filter(({ status }) => status === 'rejected')).toEqual([])

    const { stdout } = await runTest(fixt, ['--env-file', '.envPullTest'], {
      env: { PROJECT_LOGICAL_ID: `env-pull-project-${prefix}`, EXPECTED_VALUES: JSON.stringify(values) },
    })
    expect(stdout).toContain('1 passed, 1 total')
  }, 180_000)

  // TEMPORARY, to see that the check fails with the file `env pull` wrote before.
  it('TEMP should fail with the old file', async () => {
    fs.writeFileSync(fixt.abspath('.envOld'), Object.entries(values)
      .map(([name, value]) => `${name}=${value.replace(/\n/g, '\\n')}`).join('\n') + '\n')
    const result = await runCheckly(fixt, ['test', '--env-file', '.envOld'], {
      timeout: 120_000,
      env: { PROJECT_LOGICAL_ID: `env-pull-project-${prefix}`, EXPECTED_VALUES: JSON.stringify(values), NO_COLOR: '1' },
    }).catch(err => err)
    // eslint-disable-next-line no-console
    console.log(`OLDFILE exit ${result.exitCode}\n${result.stdout}`)
    expect(result.stdout).toContain('1 failed, 1 total')
  }, 180_000)
})
