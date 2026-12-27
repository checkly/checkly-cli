import path from 'node:path'
import fs from 'node:fs'

import * as uuid from 'uuid'
import { describe, it, expect, afterAll, beforeAll } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { runTest } from '../run-test'
import { ExecaError } from 'execa'

describe('test', { timeout: 45000 }, () => {
  describe('test-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'test-project'),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('Test project should run successfully', async () => {
      const secretEnv = uuid.v4()
      const result = await runTest(fixt, ['-e', `SECRET_ENV=${secretEnv}`, '--verbose'])
      expect(result.stdout).not.toContain('File extension type example')
      expect(result.stdout).toContain(secretEnv)
    }, 130_000)

    it('Should include only one check', async () => {
      const result = await runTest(fixt, ['secret.check.ts'])
      expect(result.stdout).toContain('Show SECRET_ENV value')
      expect(result.stdout).toContain('1 passed, 1 total')
    })

    it('Should use different config file', async () => {
      const result = await runTest(fixt, ['secret.check.ts', '--config', 'checkly.staging.config.ts'])
      expect(result.stdout).toContain('Show SECRET_ENV value')
      expect(result.stdout).toContain('1 passed, 1 total')
    })

    it('Should fail with config file not found', async () => {
      expect.assertions(1)
      try {
        await runTest(fixt, ['secret.check.ts', '--config', 'checkly.notfound.config.ts'])
      } catch (err) {
        if (err instanceof ExecaError) {
          expect(err.exitCode).toBe(1)
        } else {
          throw err
        }
      }
    })

    it('Should fail when no checks are found', async () => {
      expect.assertions(2)
      try {
        await runTest(fixt, ['does-not-exist.js'])
      } catch (err) {
        if (err instanceof ExecaError) {
          expect(err.exitCode).toBe(1)
          expect(err.stderr).toContain('Unable to find checks to run using [FILEARGS]=\'')
        } else {
          throw err
        }
      }
    })

    it('Should terminate successfully when no checks are found and --no-fail-on-no-matching is set', async () => {
      const result = await runTest(fixt, ['does-not-exist.js', '--no-fail-on-no-matching'])
      // A notice on stderr; nothing ran, so there is no result on stdout.
      expect(result.stderr).toContain('Unable to find checks to run using [FILEARGS]=\'')
      expect(result.stdout).not.toContain('Unable to find checks to run')
    })

    it('Should list checks and not execute them with `--list`', async () => {
      const result = await runTest(fixt, ['--list'])
      expect(result.stdout).toContain('Listing all checks')
    })

    it('Should terminate successfully with `--list` when no checks are found', async () => {
      const result = await runTest(fixt, ['does-not-exist.js', '--list'])
      expect(result.stdout).toContain('Unable to find checks to run using [FILEARGS]=\'')
    })

    it('Should use the ci reporter when asked to', async () => {
      // The default reporter follows the CLI mode, which the e2e harness forces
      // to interactive, so the ci reporter is only exercised when named.
      const result = await runTest(fixt, ['secret.check.ts', '--reporter', 'ci'])
      expect(result.stdout).toContain('Finished running all checks:')
      expect(result.stdout).toContain('1 passed, 1 total')
    })

    it('Should use Github reporter and show test-session link', async () => {
      const reportFilename = fixt.abspath('./reports/checkly-summary.md')
      try {
        fs.unlinkSync(reportFilename)
      } catch {
        // No-op
      }
      // Keep this reporter test scoped to one stable check. The GitHub assertions below do not
      // need the whole fixture project, and unrelated remote checks can make this fail first.
      const result = await runTest(fixt, ['secret.check.ts', '--record', '--reporter', 'github'], {
        env: {
          CHECKLY_REPORTER_GITHUB_OUTPUT: reportFilename,
        },
      })
      expect(result.stdout).toContain('Github summary saved in')
      expect(result.stdout).toContain('Detailed session summary at')
      expect(result.stdout).toContain('https://chkly.link/l')
      expect(fs.existsSync(reportFilename)).toBe(true)
    })

    it('Should report timeouts correctly', async () => {
      expect.assertions(2)
      try {
        await runTest(fixt, ['homepage.test.ts', '--timeout', '0'])
      } catch (err) {
        if (err instanceof ExecaError) {
          expect(err.stdout).toContain('Reached timeout of 0 seconds waiting for check result.')
          expect(err.exitCode).toEqual(1)
        }
      }
    })
  })

  describe('test-parse-error', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'test-parse-error'),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('Should terminate with error when JS/TS throws error', async () => {
      expect.assertions(3)
      try {
        await runTest(fixt, [])
      } catch (err) {
        if (err instanceof ExecaError) {
          expect(err.stderr).toContain('Error loading file')
          expect(err.stderr).toContain('Error: Big bang!')
          expect(err.exitCode).toBe(1)
        } else {
          throw err
        }
      }
    })
  })

  describe('test-duplicated-groups', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'test-duplicated-groups'),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('Should terminate with error when duplicated logicalId', async () => {
      expect.assertions(2)
      try {
        await runTest(fixt, [])
      } catch (err) {
        if (err instanceof ExecaError) {
          // A duplicate logicalId is reported as a fatal validation
          // diagnostic (printed to stderr) rather than a thrown error.
          expect((err.stderr as unknown as string).replace(/(\n {4})/gm, ''))
            .toContain('A check-group with logicalId "my-check-group" already exists.')
          expect(err.exitCode).toBe(1)
        } else {
          throw err
        }
      }
    })
  })

  describe('test-only-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'test-only-project'),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('Should include a testOnly check', async () => {
      const result = await runTest(fixt, [], {
        env: {
          PROJECT_LOGICAL_ID: 'test-only-project',
          TEST_ONLY: 'true',
        },
      })
      expect(result.stdout).toContain('TestOnly=false (default) Check')
      expect(result.stdout).toContain('TestOnly=false Check')
      expect(result.stdout).toContain('TestOnly=true Check')
    })
  })

  describe('test-skip-deactivated-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'test-skip-deactivated-project'),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('Should include deactivated checks by default', async () => {
      const result = await runTest(fixt, ['--list'])
      expect(result.stdout).toContain('Activated Check')
      expect(result.stdout).toContain('Deactivated Check')
      expect(result.stdout).toContain('Check In Deactivated Group')
    })

    it('Should skip deactivated checks and checks in deactivated groups with `--skip-deactivated`', async () => {
      const result = await runTest(fixt, ['--list', '--skip-deactivated'])
      expect(result.stdout).toContain('Activated Check')
      expect(result.stdout).not.toContain('Deactivated Check')
      expect(result.stdout).not.toContain('Check In Deactivated Group')
    })

    it('Should skip deactivated checks when `cli.skipDeactivated` is set in the config', async () => {
      const result = await runTest(fixt, ['--list'], { env: { SKIP_DEACTIVATED: 'true' } })
      expect(result.stdout).toContain('Activated Check')
      expect(result.stdout).not.toContain('Deactivated Check')
      expect(result.stdout).not.toContain('Check In Deactivated Group')
    })

    it('Should include deactivated checks with `--no-skip-deactivated` despite `cli.skipDeactivated`', async () => {
      const result = await runTest(fixt, ['--list', '--no-skip-deactivated'], { env: { SKIP_DEACTIVATED: 'true' } })
      expect(result.stdout).toContain('Activated Check')
      expect(result.stdout).toContain('Deactivated Check')
      expect(result.stdout).toContain('Check In Deactivated Group')
    })
  })
})
