import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Check } from '../../rest/checks.js'
import type { CheckSession, CompletedCheckSession } from '../../rest/check-sessions.js'

vi.mock('../../helpers/cli-mode.js', () => ({
  detectCliMode: vi.fn(),
  isPersonAtTerminal: vi.fn(),
}))

vi.mock('../../helpers/prompts.js', () => ({
  prompt: vi.fn(),
}))

vi.mock('../../rest/api.js', () => ({
  checks: {
    getAllPaginated: vi.fn(),
  },
  checkSessions: {
    trigger: vi.fn(),
    pollUntilComplete: vi.fn(),
  },
}))

import { detectCliMode, isPersonAtTerminal } from '../../helpers/cli-mode.js'
import { prompt } from '../../helpers/prompts.js'
import * as api from '../../rest/api.js'
import {
  CheckSessionWaitTimeoutError,
  NoMatchingChecksError,
} from '../../rest/check-sessions.js'
import ChecksRun from '../checks/run.js'
import { createCommandContext as createSharedCommandContext } from './helpers/command-context.js'

const pendingSessions: CheckSession[] = [
  {
    checkSessionId: '8166fa86-c9b4-4162-8541-d380c6c212d8',
    checkSessionLink: 'https://app.checklyhq.com/check-sessions/8166fa86-c9b4-4162-8541-d380c6c212d8',
    checkId: 'a4cd4ad9-4815-4a9e-92d2-0a7c562ee69a',
    checkType: 'API',
    name: 'Production API',
    status: 'PROGRESS',
    startedAt: '2026-07-21T12:00:00.000Z',
    stoppedAt: null,
    timeElapsed: 0,
    runLocations: ['us-east-1'],
    runSource: 'TRIGGER_API',
  },
  {
    checkSessionId: '16e22c0d-22a5-4d03-93c5-91bc38ac3c85',
    checkSessionLink: 'https://app.checklyhq.com/check-sessions/16e22c0d-22a5-4d03-93c5-91bc38ac3c85',
    checkId: '22336fd1-c407-4bf7-a793-91c2246fd08f',
    checkType: 'BROWSER',
    name: 'Checkout journey',
    status: 'PROGRESS',
    startedAt: '2026-07-21T12:00:00.000Z',
    stoppedAt: null,
    timeElapsed: 0,
    runLocations: ['eu-west-1'],
    runSource: 'TRIGGER_API',
  },
]

const completedSessions: CompletedCheckSession[] = pendingSessions.map((session, index) => ({
  ...session,
  status: index === 0 ? 'PASSED' : 'DEGRADED',
  stoppedAt: '2026-07-21T12:00:01.000Z',
  timeElapsed: 1_000,
  results: [],
}))

function defaultFlags (overrides: Record<string, unknown> = {}) {
  return {
    'tags': undefined,
    'check-id': undefined,
    'refresh-cache': false,
    'timeout': 600,
    'detach': false,
    'fail-on-no-matching': true,
    'force': false,
    'output': 'table',
    ...overrides,
  }
}

function createCommandContext (flags: Record<string, unknown>) {
  return createSharedCommandContext({
    command: ChecksRun,
    parsed: { flags },
    members: { account: { id: 'account-id', name: 'Acme' } },
  })
}

describe('checks run command', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.exitCode = undefined
    // Most tests run without a selection. CI is the mode that never asks.
    vi.mocked(detectCliMode).mockReturnValue('ci')
    vi.mocked(isPersonAtTerminal).mockReturnValue(false)
    vi.mocked(api.checkSessions.trigger).mockResolvedValue({ sessions: pendingSessions })
    vi.mocked(api.checkSessions.pollUntilComplete)
      .mockImplementation(id => Promise.resolve(completedSessions.find(session => session.checkSessionId === id)!))
  })

  it('maps selectors to the public check sessions API and waits by default', async () => {
    const ctx = createCommandContext(defaultFlags({
      'tags': ['production,api', 'critical'],
      'check-id': [pendingSessions[0].checkId],
      'refresh-cache': true,
      'timeout': 120,
    }))

    await ChecksRun.prototype.run.call(ctx as any)

    expect(api.checkSessions.trigger).toHaveBeenCalledWith({
      target: {
        matchTags: [['production', 'api'], ['critical']],
        checkId: [pendingSessions[0].checkId],
      },
      refreshCache: true,
    })
    expect(api.checkSessions.pollUntilComplete).toHaveBeenCalledTimes(2)
    expect(api.checkSessions.pollUntilComplete).toHaveBeenCalledWith(
      pendingSessions[0].checkSessionId,
      expect.any(Number),
    )
    expect(ctx.style.actionStart).toHaveBeenCalledWith('Waiting for check sessions to complete...')
    expect(ctx.style.actionSuccess).toHaveBeenCalled()
    expect(ctx.logged[0]).toContain('2 check sessions completed')
    expect(process.exitCode).toBeUndefined()
  })

  it('omits the target when no selectors are provided', async () => {
    const ctx = createCommandContext(defaultFlags({ detach: true }))

    await ChecksRun.prototype.run.call(ctx as any)

    expect(api.checkSessions.trigger).toHaveBeenCalledWith({ refreshCache: false })
  })

  it('detaches without requesting completion', async () => {
    const ctx = createCommandContext(defaultFlags({ detach: true }))

    await ChecksRun.prototype.run.call(ctx as any)

    expect(api.checkSessions.pollUntilComplete).not.toHaveBeenCalled()
    expect(ctx.style.actionStart).not.toHaveBeenCalled()
    expect(ctx.logged[0]).toContain('2 check sessions started.')
  })

  it('prints a stable JSON envelope without spinner output', async () => {
    const ctx = createCommandContext(defaultFlags({ output: 'json' }))

    await ChecksRun.prototype.run.call(ctx as any)

    expect(JSON.parse(ctx.logged[0])).toEqual({ sessions: completedSessions })
    expect(ctx.style.actionStart).not.toHaveBeenCalled()
  })

  it.each(['FAILED', 'TIMED_OUT', 'CANCELLED'] as const)('exits 1 when a session is %s', async status => {
    vi.mocked(api.checkSessions.pollUntilComplete).mockResolvedValue({
      ...completedSessions[0],
      status,
    })
    vi.mocked(api.checkSessions.trigger).mockResolvedValue({ sessions: [pendingSessions[0]] })
    const ctx = createCommandContext(defaultFlags())

    await ChecksRun.prototype.run.call(ctx as any)

    expect(process.exitCode).toBe(1)
  })

  it('fails by default when no checks match', async () => {
    vi.mocked(api.checkSessions.trigger).mockRejectedValue(new NoMatchingChecksError())
    const ctx = createCommandContext(defaultFlags())

    await ChecksRun.prototype.run.call(ctx as any)

    // A notice, not a result: stderr.
    expect(ctx.logToStderr).toHaveBeenCalledWith('No matching checks were found.')
    expect(ctx.logged).not.toContain('No matching checks were found.')
    expect(process.exitCode).toBe(1)
  })

  it('can succeed when no checks match', async () => {
    vi.mocked(api.checkSessions.trigger).mockRejectedValue(new NoMatchingChecksError())
    const ctx = createCommandContext(defaultFlags({ 'fail-on-no-matching': false }))

    await ChecksRun.prototype.run.call(ctx as any)

    // Still a notice on stderr when it does not fail the command.
    expect(ctx.logToStderr).toHaveBeenCalledWith('No matching checks were found.')
    expect(ctx.logged).not.toContain('No matching checks were found.')
    expect(process.exitCode).toBeUndefined()
  })

  it('prints an empty JSON envelope when no checks match without failing', async () => {
    vi.mocked(api.checkSessions.trigger).mockRejectedValue(new NoMatchingChecksError())
    const ctx = createCommandContext(defaultFlags({
      'fail-on-no-matching': false,
      'output': 'json',
    }))

    await ChecksRun.prototype.run.call(ctx as any)

    expect(ctx.logged).toHaveLength(1)
    expect(JSON.parse(ctx.logged[0])).toEqual({ sessions: [] })
    expect(process.exitCode).toBeUndefined()
  })

  it('reports an overall completion timeout and leaves sessions running', async () => {
    vi.mocked(api.checkSessions.trigger).mockResolvedValue({ sessions: [pendingSessions[0]] })
    vi.mocked(api.checkSessions.pollUntilComplete)
      .mockRejectedValue(new CheckSessionWaitTimeoutError(pendingSessions[0].checkSessionId))
    const ctx = createCommandContext(defaultFlags())

    await ChecksRun.prototype.run.call(ctx as any)

    expect(ctx.style.actionFailure).toHaveBeenCalled()
    expect(ctx.style.longError).toHaveBeenCalledWith(
      'Timed out waiting for check sessions.',
      expect.stringContaining('--detach'),
    )
    expect(process.exitCode).toBe(1)
  })

  it('rejects a non-positive timeout before scheduling', async () => {
    const ctx = createCommandContext(defaultFlags({ timeout: 0 }))

    await expect(ChecksRun.prototype.run.call(ctx as any))
      .rejects
      .toThrow('--timeout must be an integer greater than 0.')
    expect(api.checkSessions.trigger).not.toHaveBeenCalled()
  })

  describe('without a selection', () => {
    const accountChecks = [
      { activated: true, checkType: 'API' },
      { activated: true, checkType: 'BROWSER' },
      { activated: true, checkType: 'URL' },
      { activated: false, checkType: 'API' },
      { activated: true, checkType: 'HEARTBEAT' },
      { activated: true, checkType: 'AGENTIC' },
    ] as Check[]

    function listChecks (checks: Check[], total = checks.length) {
      vi.mocked(api.checks.getAllPaginated).mockImplementation(({ page = 1, limit = 10 } = {}) => Promise.resolve({
        checks: checks.slice((page - 1) * limit, page * limit),
        total,
        page,
        limit,
      }))
    }

    beforeEach(() => {
      listChecks(accountChecks)
    })

    it('stops an agent and names the number of checks that would run', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      const ctx = createCommandContext(defaultFlags({ 'detach': true, 'refresh-cache': true }))
      ctx.parse.mockResolvedValue({
        args: {},
        flags: defaultFlags({ 'detach': true, 'refresh-cache': true }),
        metadata: { flags: { 'timeout': { setFromDefault: true }, 'fail-on-no-matching': { setFromDefault: true } } },
      })

      await expect(ChecksRun.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')

      // The group settings decide whether a check of a group is active.
      expect(api.checks.getAllPaginated).toHaveBeenCalledWith({ page: 1, limit: 100, applyGroupSettings: true })
      expect(JSON.parse(ctx.logged[0])).toEqual({
        status: 'confirmation_required',
        command: 'checks run',
        description: expect.stringContaining('--tags or --check-id'),
        classification: { readOnly: false, destructive: false, idempotent: false },
        changes: [
          'Run all 3 active checks in account "Acme" now',
          'Count towards your usage, update check health and send alerts, like scheduled runs',
        ],
        confirmCommand: 'npx checkly checks run --refresh-cache --detach --force',
      })
      expect(api.checkSessions.trigger).not.toHaveBeenCalled()
    })

    it.each([
      { answer: true, runs: 1 },
      { answer: false, runs: 0 },
    ])('asks a person at a terminal, who answers $answer', async ({ answer, runs }) => {
      vi.mocked(detectCliMode).mockReturnValue('interactive')
      vi.mocked(isPersonAtTerminal).mockReturnValue(true)
      vi.mocked(prompt).mockResolvedValue({ confirm: answer })
      const ctx = createCommandContext(defaultFlags())

      const run = ChecksRun.prototype.run.call(ctx as any)
      if (answer) {
        await run
      } else {
        await expect(run).rejects.toThrow('EXIT_0')
      }

      expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ message: 'Run all 3 active checks?' }))
      // The question and its context are not the command's result.
      expect(ctx.loggedToStderr[0]).toContain('Run all 3 active checks in account "Acme" now')
      expect(api.checkSessions.trigger).toHaveBeenCalledTimes(runs)
    })

    it('counts a single check', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      listChecks(accountChecks.slice(2))
      const ctx = createCommandContext(defaultFlags())

      await expect(ChecksRun.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')

      expect(JSON.parse(ctx.logged[0]).changes[0]).toBe('Run 1 active check in account "Acme" now')
    })

    it('counts across pages', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      listChecks(Array.from({ length: 250 }, (_, i) => ({ activated: i % 5 !== 0, checkType: 'API' }) as Check))
      const ctx = createCommandContext(defaultFlags())

      await expect(ChecksRun.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')

      expect(api.checks.getAllPaginated).toHaveBeenCalledTimes(3)
      expect(JSON.parse(ctx.logged[0]).changes[0]).toBe('Run all 200 active checks in account "Acme" now')
    })

    it('does not list every check of a very large account', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      listChecks(accountChecks, 43_000)
      const ctx = createCommandContext(defaultFlags())

      await expect(ChecksRun.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')

      expect(api.checks.getAllPaginated).toHaveBeenCalledTimes(1)
      expect(JSON.parse(ctx.logged[0]).changes[0])
        .toBe('Run every active check (out of 43000 checks) in account "Acme" now')
      expect(api.checkSessions.trigger).not.toHaveBeenCalled()
    })

    it.each([
      { name: 'CI', mode: 'ci', flags: {} },
      { name: 'a script nobody can answer', mode: 'interactive', flags: {} },
      { name: '--force', mode: 'agent', flags: { force: true } },
      { name: '--tags', mode: 'agent', flags: { tags: ['production'] } },
      { name: '--check-id', mode: 'agent', flags: { 'check-id': [pendingSessions[0].checkId] } },
    ] as const)('does not ask with $name', async ({ mode, flags }) => {
      vi.mocked(detectCliMode).mockReturnValue(mode)
      const ctx = createCommandContext(defaultFlags(flags))

      await ChecksRun.prototype.run.call(ctx as any)

      expect(api.checks.getAllPaginated).not.toHaveBeenCalled()
      expect(prompt).not.toHaveBeenCalled()
      expect(api.checkSessions.trigger).toHaveBeenCalledTimes(1)
    })

    it('does not ask when there is nothing to run', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      listChecks(accountChecks.slice(3))
      vi.mocked(api.checkSessions.trigger).mockRejectedValue(new NoMatchingChecksError())
      const ctx = createCommandContext(defaultFlags())

      await ChecksRun.prototype.run.call(ctx as any)

      expect(ctx.logToStderr).toHaveBeenCalledWith('No matching checks were found.')
      expect(process.exitCode).toBe(1)
    })

    it('runs nothing when the checks cannot be counted', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      const error = new Error('boom')
      vi.mocked(api.checks.getAllPaginated).mockRejectedValue(error)
      const ctx = createCommandContext(defaultFlags())

      await expect(ChecksRun.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

      expect(ctx.style.longError).toHaveBeenCalledWith(expect.stringContaining('Nothing was started.'), error)
      expect(api.checkSessions.trigger).not.toHaveBeenCalled()
    })
  })

  it('has intentional command metadata', () => {
    expect(ChecksRun.readOnly).toBe(false)
    expect(ChecksRun.destructive).toBe(false)
    expect(ChecksRun.idempotent).toBe(false)
  })
})
