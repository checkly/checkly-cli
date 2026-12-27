import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { RunLocation } from '../abstract-check-runner.js'
import TestRunner from '../test-runner.js'
import TriggerRunner from '../trigger-runner.js'
import { checklyStorage, testSessions } from '../../rest/api.js'
import { Session } from '../../constructs/session.js'
import { detectSnapshots } from '../snapshot-service.js'

vi.mock('../../rest/api.js', () => ({
  testSessions: {
    run: vi.fn(),
    trigger: vi.fn(),
  },
  checklyStorage: { download: vi.fn() },
}))

const RUN_LOCATION: RunLocation = { type: 'PUBLIC', region: 'eu-west-1' }

describe('test-session runners', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('schedules local Playwright checks as cancellable test-session jobs', async () => {
    vi.mocked(testSessions.run).mockResolvedValue({
      data: {
        testSessionId: 'ts-playwright',
        sequenceIds: {
          'playwright-logical-id': 'seq-playwright',
        },
      },
    } as any)

    const playwrightCheck = {
      logicalId: 'playwright-logical-id',
      groupId: undefined,
      getSourceFile: () => 'playwright.check.ts',
    }
    const playwrightBundle = {
      synthesize: vi.fn(() => ({
        checkType: 'PLAYWRIGHT',
        name: 'Playwright Check',
      })),
    }
    const projectBundle = {
      project: { name: 'Playwright Project', logicalId: 'playwright-project' },
      data: {
        'check-group': {},
      },
    }

    const runner = new TestRunner(
      'account-id',
      projectBundle as any,
      [{ construct: playwrightCheck, bundle: playwrightBundle }] as any,
      [],
      RUN_LOCATION,
      60,
      false,
      true,
      null,
      null,
      false,
      null,
    )

    const scheduled = await runner.scheduleChecks('suite-id')
    const payload = vi.mocked(testSessions.run).mock.calls[0][0]

    expect(payload.checkRunJobs[0]).toMatchObject({
      checkType: 'PLAYWRIGHT',
      logicalId: 'playwright-logical-id',
      filePath: 'playwright.check.ts',
      sourceInfo: {
        checkRunSuiteId: 'suite-id',
        updateSnapshots: false,
      },
    })
    expect(scheduled).toEqual({
      testSessionId: 'ts-playwright',
      checks: [{ check: playwrightCheck, sequenceId: 'seq-playwright' }],
    })
  })

  it('leaves the deploy-only content hashes out of a check run job', async () => {
    // A check's payload is synthesized the same way for a deploy and for a
    // test session, but only a deploy compares content hashes — and only the
    // deploy schemas accept them, so sending them here would break `checkly
    // test` against an API that has not shipped the matching change yet.
    vi.mocked(testSessions.run).mockResolvedValue({
      data: { testSessionId: 'ts-hashes', sequenceIds: { 'browser-check': 'seq-1' } },
    } as any)

    const check = { logicalId: 'browser-check', groupId: { ref: 'group' }, getSourceFile: () => 'home.check.ts' }
    const bundle = {
      synthesize: vi.fn(() => ({
        checkType: 'BROWSER',
        name: 'Browser Check',
        codeBundleSha256: 'a'.repeat(64),
        snapshots: [{ path: 'home.png', key: 'checks/home.png', sha256: 'b'.repeat(64) }],
      })),
    }
    const groupBundle = {
      synthesize: vi.fn(() => ({ name: 'Group', codeBundleSha256: 'c'.repeat(64) })),
    }
    const projectBundle = {
      project: { name: 'Project', logicalId: 'project' },
      data: { 'check-group': { group: { bundle: groupBundle } } },
    }

    const runner = new TestRunner(
      'account-id',
      projectBundle as any,
      [{ construct: check, bundle }] as any,
      [],
      RUN_LOCATION,
      60,
      false,
      true,
      null,
      null,
      false,
      null,
    )

    await runner.scheduleChecks('suite-id')
    const [job] = vi.mocked(testSessions.run).mock.calls[0][0].checkRunJobs

    expect(job).not.toHaveProperty('codeBundleSha256')
    expect(job.group).not.toHaveProperty('codeBundleSha256')
    // The storage key stays: that is what the run needs to fetch the file.
    expect(job.snapshots).toEqual([{ path: 'home.png', key: 'checks/home.png' }])
  })

  it('sends null for a group that is only referenced by ID', async () => {
    // CheckGroupV2.fromId() synthesizes to null: the group already exists and
    // the check's groupId points at it. An empty object instead would read as
    // a full group definition, which the API rejects for having no name.
    vi.mocked(testSessions.run).mockResolvedValue({
      data: { testSessionId: 'ts-group-ref', sequenceIds: { 'api-check': 'seq-1' } },
    } as any)

    const check = {
      logicalId: 'api-check',
      groupId: { ref: 'check-group-123' },
      getSourceFile: () => 'api.check.ts',
    }
    const bundle = { synthesize: vi.fn(() => ({ checkType: 'API', name: 'API Check' })) }
    const groupRefBundle = { synthesize: vi.fn(() => null) }
    const projectBundle = {
      project: { name: 'Project', logicalId: 'project' },
      data: { 'check-group': { 'check-group-123': { bundle: groupRefBundle } } },
    }

    const runner = new TestRunner(
      'account-id',
      projectBundle as any,
      [{ construct: check, bundle }] as any,
      [],
      RUN_LOCATION,
      60,
      false,
      true,
      null,
      null,
      false,
      null,
    )

    await runner.scheduleChecks('suite-id')
    const [job] = vi.mocked(testSessions.run).mock.calls[0][0].checkRunJobs

    expect(job.group).toBeNull()
  })

  it('maps triggered Playwright checks back to the test-session sequence IDs', async () => {
    const playwrightCheck = {
      id: 'playwright-check-id',
      name: 'Triggered Playwright Check',
      checkType: 'PLAYWRIGHT',
    }
    vi.mocked(testSessions.trigger).mockResolvedValue({
      data: {
        checks: [playwrightCheck],
        testSessionId: 'ts-trigger-playwright',
        sequenceIds: {
          'playwright-check-id': 'seq-trigger-playwright',
        },
      },
    } as any)

    const runner = new TriggerRunner(
      'account-id',
      60,
      false,
      true,
      RUN_LOCATION,
      [],
      ['playwright-check-id'],
      [],
      null,
      null,
      undefined,
      null,
    )

    const scheduled = await runner.scheduleChecks('suite-id')

    expect(testSessions.trigger).toHaveBeenCalledWith(expect.objectContaining({
      checkRunSuiteId: 'suite-id',
      checkId: ['playwright-check-id'],
    }))
    expect(scheduled).toEqual({
      testSessionId: 'ts-trigger-playwright',
      checks: [{ check: playwrightCheck, sequenceId: 'seq-trigger-playwright' }],
    })
  })

  it('updates the snapshot it sent when the config is not at the base path', async () => {
    const basePath = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'update-snapshots-')))
    try {
      const script = path.join(basePath, 'monitoring', 'home.spec.ts')
      const snapshot = path.join(`${script}-snapshots`, 'home.png')
      await fs.mkdir(path.dirname(snapshot), { recursive: true })
      await fs.writeFile(snapshot, 'old image')
      Session.basePath = basePath
      const [{ path: sentPath }] = await detectSnapshots(basePath, script)
      vi.mocked(checklyStorage.download).mockResolvedValue({ data: Readable.from(['new image']) } as any)
      const runner = new TestRunner('account-id', {} as any, [], [], RUN_LOCATION, 60, false, true, null, null, true, null)

      await runner.processCheckResult({ assets: { snapshots: [{ key: 'key', path: sentPath }] } })

      expect(await fs.readFile(snapshot, 'utf8')).toBe('new image')
      const files = (await fs.readdir(basePath, { recursive: true, withFileTypes: true })).filter(f => f.isFile())
      expect(files).toHaveLength(1)
    } finally {
      Session.reset()
      await fs.rm(basePath, { recursive: true, force: true })
    }
  })
})
