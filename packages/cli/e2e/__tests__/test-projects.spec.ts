import path from 'node:path'
import fs from 'node:fs'

import * as uuid from 'uuid'
import { describe, it, expect, afterAll, beforeAll } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { checklyEnv } from '../run-checkly'
import { runTest } from '../run-test'
import { ExecaError } from 'execa'

// Split from test.spec.ts so that the two halves can run in parallel: Vitest
// runs one file sequentially.
describe('test', { timeout: 45000 }, () => {
  describe('esm-module', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'esm-module'),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('ESModule project should run successfully', async () => {
      const secretEnv = uuid.v4()
      const result = await runTest(fixt, ['-e', `SECRET_ENV=${secretEnv}`, '--verbose'])
      expect(result.stdout).not.toContain('File extension type example')
      expect(result.stdout).toContain(secretEnv)
    })
  })

  describe('snapshot-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'snapshot-project'),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('Should run snapshot tests', async () => {
      const secretEnv = uuid.v4()
      const result = await runTest(fixt, ['-e', `SECRET_ENV=${secretEnv}`, '--verbose', '--record'], {
        env: {
          PROJECT_LOGICAL_ID: `snapshot-project-${uuid.v4()}`,
        },
      })
      expect(result.stdout).toContain(secretEnv)
    })
  })

  describe('snapshot-project-missing-snapshots', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'snapshot-project-missing-snapshots'),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('Should create snapshots when using --update-snapshots', async () => {
      const snapshotDir = fixt.abspath('snapshot-test.spec.ts-snapshots')
      await runTest(fixt, ['--update-snapshots'], {
        env: {
          PROJECT_LOGICAL_ID: `snapshot-project-${uuid.v4()}`,
        },
      })
      expect(fs.readdirSync(snapshotDir)).toEqual([
        'Danube-Snapshot-Test-1-chromium-linux.png',
      ])
    })
  })

  describe('retry-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'retry-project'),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('Should execute retries', async () => {
      expect.assertions(1)
      try {
        await runTest(fixt, ['--retries=3'])
      } catch (err) {
        if (err instanceof ExecaError) {
          // The failing check result will have "Failing Check Result" in the output.
          // We expect the check to be run 4 times.
          expect((err.stdout as unknown as string).match(/Failing Check Result/g)).toHaveLength(4)
        } else {
          throw err
        }
      }
    }, 120_000)
  })

  describe('max-failures-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'max-failures-project'),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    // The slow check passes only after 90 seconds. The test's own timeout is
    // longer than that, so a run that waits for it fails the elapsed-time
    // assertion rather than timing out.
    it('Should stop waiting for the remaining checks once the limit is reached', async () => {
      expect.assertions(5)
      const startedAt = Date.now()
      try {
        await fixt.run('pnpm', ['checkly', 'test', '--max-failures=1', '--reporter=json'], {
          timeout: 140_000,
          env: checklyEnv(),
        })
      } catch (err) {
        if (!(err instanceof ExecaError)) {
          throw err
        }
        expect(err.exitCode).toBe(1)
        expect(Date.now() - startedAt).toBeLessThan(80_000)
        const report = JSON.parse(fs.readFileSync(path.join(fixt.root, 'checkly-json-report.json'), 'utf8'))
        expect(report.stoppedEarly).toEqual({ reason: 'maxFailures', maxFailures: 1 })
        expect(report.checks.find((check: any) => check.name === 'Failing check').result).toBe('Fail')
        expect(report.checks.find((check: any) => check.name === 'Slow passing check').result).toBe('Not finished')
      }
    }, 150_000)
  })

  describe('shared-constructs-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        // The parser's sandbox spec covers the same fixture; it lives with the
        // parser fixtures so there is one copy.
        source: path.join(
          __dirname, '..', '..', 'src', 'services', '__tests__', 'project-parser-fixtures', 'shared-constructs-project',
        ),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('Should list a check under the module that declares it, not under the check file importing it', async () => {
      const result = await runTest(fixt, ['--list', 'shared/checks'])
      expect(result.stdout).toContain('src/shared/checks.ts')
      expect(result.stdout).toContain('Shared API')
      expect(result.stdout).not.toContain('src/b.check.ts')
    })

    it('Should select a check made by a helper when naming the check file that called it', async () => {
      const result = await runTest(fixt, ['--list', 'factory.check'])
      expect(result.stdout).toContain('src/lib/factory.ts')
      expect(result.stdout).toContain('factory-browser')
    })

    it('Should select the checks a check file loads from imported modules, listed under their own files', async () => {
      const result = await runTest(fixt, ['--list', 'b.check'])
      expect(result.stdout).toContain('src/b.check.ts')
      expect(result.stdout).toContain('src/shared/checks.ts')
      expect(result.stdout).toContain('Shared API')
    })

    it('Should not select checks from modules the named check file does not load', async () => {
      const result = await runTest(fixt, ['--list', 'a.check'])
      expect(result.stdout).toContain('src/a.check.ts')
      expect(result.stdout).not.toContain('Shared API')
      expect(result.stdout).not.toContain('Shared browser')
    })
  })
})
