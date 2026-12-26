import path from 'node:path'

import { v4 as uuidv4 } from 'uuid'
import { ExecaError } from 'execa'
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { cleanupProjects, expectStderrWithoutErrors, runDeploy, tableRows } from '../run-deploy'

// The deploys of the smaller fixture projects. They are apart from
// deploy.spec.ts so that the two files run in parallel: together they take
// longer than any other file and would set the length of a whole CI job.
describe('deploy', { timeout: 45_000 }, () => {
  // Create a unique ID suffix to support parallel test executions
  let projectLogicalId: string
  let privateLocationSlugname: string
  // Cleanup projects that may have not been deleted in previous runs
  beforeAll(async () => {
    await cleanupProjects()
  })
  beforeEach(() => {
    projectLogicalId = `e2e-test-deploy-project-${uuidv4()}`
    privateLocationSlugname = `private-location-cli-${uuidv4().split('-')[0]}`
  })
  // Clean up by deleting the project
  afterEach(() => cleanupProjects(projectLogicalId))
  afterAll(() => cleanupProjects())

  describe('deploy-esm-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'deploy-esm-project'),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('Simple esm project should deploy successfully', async () => {
      const { stderr } = await runDeploy(fixt, ['--force'], {
        env: {
          PROJECT_LOGICAL_ID: projectLogicalId,
          PRIVATE_LOCATION_SLUG_NAME: privateLocationSlugname,
          CHECKLY_E2E_CLI_VERSION: '4.8.0',
        },
      })

      expectStderrWithoutErrors(stderr)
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

    it('Should mark testOnly check as skipped', async () => {
      const { stdout } = await runDeploy(fixt, ['--preview'], {
        env: {
          PROJECT_LOGICAL_ID: projectLogicalId,
          PRIVATE_LOCATION_SLUG_NAME: privateLocationSlugname,
          TEST_ONLY: 'true',
          CHECKLY_E2E_CLI_VERSION: '4.8.0',
        },
      })
      expect(stdout).toMatch(tableRows([
        ['+', 'ApiCheck', 'not-testonly-default-check'],
        ['+', 'ApiCheck', 'not-testonly-false-check'],
      ]))
      expect(stdout).toMatch(tableRows([['·', 'ApiCheck', 'testonly-true-check']], 'skipped (testOnly)'))
    })

    it('Should mark testOnly check as deleted if there is a deletion', async () => {
      // Deploy a check (testOnly=false)
      await runDeploy(fixt, ['--force'], {
        env: {
          PROJECT_LOGICAL_ID: projectLogicalId,
          PRIVATE_LOCATION_SLUG_NAME: privateLocationSlugname,
          TEST_ONLY: 'false',
          CHECKLY_E2E_CLI_VERSION: '4.8.0',
        },
      })
      // Deploy a check (testOnly=true)
      const { stdout, stderr } = await runDeploy(fixt, ['--force', '--output'], {
        env: {
          PROJECT_LOGICAL_ID: projectLogicalId,
          PRIVATE_LOCATION_SLUG_NAME: privateLocationSlugname,
          TEST_ONLY: 'true',
          CHECKLY_E2E_CLI_VERSION: '4.8.0',
        },
      })
      // Moving the check to testOnly causes it to be deleted.
      // The check should only be listed under "Delete" and not "Skip".
      expect(stdout).toMatch(tableRows([['-', 'Check', 'testonly-true-check']], 'permanently deleted, run history lost'))
      expect(stdout).not.toContain('skipped (testOnly)')
      // The two surviving checks are unchanged between the deploys, and the
      // plan the deploy works from by default leaves them alone: they are
      // counted as unchanged rather than listed as updates. Against an API
      // without the preview endpoint, or one that has plans switched off,
      // the deploy falls back to writing every resource and warns on stderr.
      if (stderr.includes('for the deploy preview endpoint') || stderr.includes('deploy plans switched off')) {
        expect(stdout).toMatch(tableRows([
          ['~', 'ApiCheck', 'not-testonly-default-check'],
          ['~', 'ApiCheck', 'not-testonly-false-check'],
        ]))
      } else {
        expect(stdout).toMatch(/^ {4}2 unchanged$/m)
        expect(stdout).not.toMatch(tableRows([['~', 'ApiCheck', 'not-testonly-default-check']]))
      }
      // --output without --verbose should not show name or id
      expect(stdout).not.toContain('name:')
      expect(stdout).not.toContain('id:')
    })

    it('Should show resource name and id with --verbose', async () => {
      const { stdout } = await runDeploy(fixt, ['--force', '--verbose'], {
        env: {
          PROJECT_LOGICAL_ID: projectLogicalId,
          PRIVATE_LOCATION_SLUG_NAME: privateLocationSlugname,
          TEST_ONLY: 'true',
          CHECKLY_E2E_CLI_VERSION: '4.8.0',
        },
      })
      const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
      // Each test uses a fresh projectLogicalId (see beforeEach), so the
      // first deploy in this test renders as Create, not Update.
      expect(stdout).toMatch(new RegExp(
        `^ {2}\\+ ApiCheck +not-testonly-default-check(?: +\\S+)?\n`
        + `      name: TestOnly=false \\(default\\) Check\n`
        + `      id: ${uuid}\n`
        + ` {2}\\+ ApiCheck +not-testonly-false-check(?: +\\S+)?\n`
        + `      name: TestOnly=false Check\n`
        + `      id: ${uuid}`,
        'm',
      ))
    })
  })

  describe('empty-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'empty-project'),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('Should terminate when no resources are found', async () => {
      expect.assertions(1)
      try {
        await runDeploy(fixt, ['--force'], {
          env: {
            PROJECT_LOGICAL_ID: projectLogicalId,
            PRIVATE_LOCATION_SLUG_NAME: privateLocationSlugname,
            CHECKLY_E2E_CLI_VERSION: '4.8.0',
          },
        })
      } catch (err: any) {
        if (err instanceof ExecaError) {
          expect(`${err.stdout}\n${err.stderr}`).toContain('Failed to deploy your project. Unable to find constructs to deploy.')
        } else {
          throw err
        }
      }
    })
  })

  describe('preview-playwright-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'preview-playwright-project'),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    // A deployed suite first: the preview renders a construct diff only for
    // an updated resource, and only against a deploy that planned, since a
    // deploy with --no-plan records nothing to compare the next one with.
    // Both runs bundle the Playwright project, which is what takes the time;
    // the enclosing suite's budget is smaller than one deploy's own.
    it('Should render a renamed Playwright check suite as a construct diff', async () => {
      await runDeploy(fixt, ['--force'], {
        env: {
          PROJECT_LOGICAL_ID: projectLogicalId,
          CHECKLY_E2E_CLI_VERSION: '4.8.0',
        },
      })
      const { stdout, stderr } = await runDeploy(fixt, ['--preview'], {
        env: {
          PROJECT_LOGICAL_ID: projectLogicalId,
          SUITE_NAME: 'Renamed suite',
          CHECKLY_E2E_CLI_VERSION: '4.8.0',
        },
      })
      expect(stdout).toMatch(tableRows([['~', 'PlaywrightCheck', 'suite']]))
      expect(stdout).not.toContain('could not render this resource')
      // The construct diff needs a plan; against an API without the preview
      // endpoint, or one that has plans switched off, the CLI prints the
      // overview only and warns on stderr.
      if (stderr.includes('for the deploy preview endpoint') || stderr.includes('deploy plans switched off')) {
        return
      }
      expect(stdout).toMatch(/^\s*-\s+name: 'Suite',$/m)
      expect(stdout).toMatch(/^\s*\+\s+name: 'Renamed suite',$/m)
      // The rename is the only change the diff shows: the deployed side
      // unfolds the config path and the projects from the stored test command
      // exactly as the local side does, and spells the engine the same way,
      // or each would be a changed line of its own. The config path is close
      // enough to the rename to be printed as context; the engine is not.
      expect(stdout).toContain('playwrightConfigPath: \'playwright.config.ts\'')
      expect(stdout.match(/^\s*[-+]\s+[A-Za-z]+: /gm)).toHaveLength(2)
    }, 300_000)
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

    it('Should deploy a project with snapshots', async () => {
      await runDeploy(fixt, ['--force'], {
        env: {
          PROJECT_LOGICAL_ID: projectLogicalId,
          CHECKLY_E2E_CLI_VERSION: '4.8.0',
        },
      })
      // TODO: Add assertions that the snapshots are successfully uploaded.
    })
  })
})
