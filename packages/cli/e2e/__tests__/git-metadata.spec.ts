import path from 'node:path'

import * as uuid from 'uuid'
import { describe, expect, beforeAll, afterAll, it } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { runCheckly } from '../run-checkly'

// Release tools often run the CLI from an unpacked artifact instead of a Git
// checkout, and describe the release with the CHECKLY_REPO_* variables only.
// The sandbox is such a directory: it lives outside any Git repository.
describe('git metadata outside a Git repository', { timeout: 60_000 }, () => {
  let fixt: FixtureSandbox
  const executionId = uuid.v4()
  const runOptions = {
    env: {
      EXECUTION_ID: executionId,
      CHECKLY_REPO_BRANCH: 'release/2026-12',
      CHECKLY_REPO_COMMIT_OWNER: 'Release Manager',
      CHECKLY_REPO_COMMIT_MESSAGE: 'Release without a commit',
      CHECKLY_TEST_ENVIRONMENT: 'uat',
    },
  }

  // The session ID a command printed, read back from the API.
  async function recordedMetadata (stdout: string) {
    const [, testSessionId] = stdout.match(/Test session ID: (\S+)/) ?? []
    expect(testSessionId).toBeDefined()
    const session = await runCheckly(fixt, ['test-sessions', 'get', testSessionId, '--output', 'json'], runOptions)
    return JSON.parse(session.stdout).metadata
  }

  beforeAll(async () => {
    fixt = await FixtureSandbox.create({
      source: path.join(__dirname, 'fixtures', 'git-metadata-project'),
    })
    await runCheckly(fixt, ['deploy', '--force'], runOptions)
  }, 180_000)

  afterAll(async () => {
    try {
      await runCheckly(fixt, ['destroy', '--force'], runOptions)
    } catch {
      // cleanup best-effort
    }
    await fixt?.destroy()
  })

  // TEMPORARY, never merged: keeps the deployed project up so its deployment can be looked at in the web app.
  it.runIf(process.platform === 'linux')('stays up for a look', async () => {
    await new Promise(resolve => setTimeout(resolve, 15 * 60_000))
  }, 16 * 60_000)

  it.each([
    ['trigger', ['trigger', '--tags', executionId]],
    ['test', ['test', '--record']],
  ])('should record the declared branch, owner and message with checkly %s', async (_, args) => {
    const { stdout } = await runCheckly(fixt, args, runOptions)

    // Exact: no commit and no repository URL were declared, so none is recorded.
    expect(await recordedMetadata(stdout)).toEqual({
      environment: 'uat',
      branchName: 'release/2026-12',
      commitOwner: 'Release Manager',
      commitMessage: 'Release without a commit',
    })
  })
})
