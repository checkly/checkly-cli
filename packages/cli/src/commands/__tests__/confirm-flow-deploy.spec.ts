import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { Parser } from '@oclif/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A deploy pauses for half a second before its closing message. No test here is
// about that pause, so it ends at once instead of adding up over the tests.
vi.mock('node:timers/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:timers/promises')>()
  return { ...original, setTimeout: () => original.setTimeout(0) }
})

vi.mock('../../helpers/cli-mode', () => ({
  detectCliMode: vi.fn(() => 'agent'),
}))

vi.mock('../../rest/api', () => ({
  runtimes: { getAll: vi.fn().mockResolvedValue([]) },
  projects: { preview: vi.fn(), deploy: vi.fn() },
  validateAuthentication: vi.fn().mockResolvedValue({ name: 'Test Account' }),
}))

vi.mock('../../services/checkly-config-loader', async () => {
  const { Diagnostics } = await import('../../constructs/diagnostics.js')
  return {
    loadChecklyConfig: vi.fn().mockResolvedValue({
      config: {
        logicalId: 'my-project',
        projectName: 'My Project',
        repoUrl: 'https://github.com/checkly/checkly-cli',
        checks: {},
      },
      constructs: [],
      diagnostics: new Diagnostics(),
    }),
    resolveDependencyCacheVersion: vi.fn(),
  }
})

vi.mock('../../services/project-parser', () => ({
  parseProject: vi.fn(),
}))

vi.mock('../../services/util', async importOriginal => ({
  ...await importOriginal<typeof import('../../services/util.js')>(),
  splitConfigFilePath: vi.fn().mockReturnValue({
    configDirectory: '.',
    configFilenames: ['checkly.config.ts'],
  }),
  getGitInformation: vi.fn(),
  getGitRepoRoot: vi.fn(),
}))

// Hoisted, because the mock factory below is hoisted above the module body.
const { storeBundle } = vi.hoisted(() => ({ storeBundle: vi.fn() }))

vi.mock('../../services/check-parser/bundler', () => ({
  Bundler: {
    createForWorkspace: vi.fn().mockResolvedValue({
      // Not empty, so the code bundle upload is on the table and the tests can
      // assert when it happens.
      isEmpty: false,
      updateMarker: vi.fn(),
      finalize: vi.fn().mockResolvedValue({ archiveFile: 'bundle.tgz', store: storeBundle }),
    }),
  },
}))

vi.mock('prompts', () => ({
  default: vi.fn(() => Promise.resolve({ confirm: true })),
}))

vi.mock('../../services/write-back/plan', async importOriginal => {
  const original = await importOriginal<typeof import('../../services/write-back/plan.js')>()
  return { ...original, applyWriteBack: vi.fn(original.applyWriteBack) }
})

import prompts from 'prompts'

import { detectCliMode } from '../../helpers/cli-mode.js'
import { buildConfirmCommand } from '../../helpers/command-preview.js'
import * as api from '../../rest/api.js'
import { ConflictError, ValidationError } from '../../rest/errors.js'
import {
  type AuxiliaryResourceSync,
  type DiffEntry,
  ProjectDeployFailedError,
  ProjectPlanStaleError,
  ProjectPlanDisabledError,
  ProjectPreviewNotSupportedError,
} from '../../rest/projects.js'
import { Ok } from '../../services/check-parser/package-files/result.js'
import { parseProject } from '../../services/project-parser.js'
import { getGitRepoRoot } from '../../services/util.js'
import { applyWriteBack, setIdentityDigest } from '../../services/write-back/plan.js'
import { ApiCheck } from '../../constructs/api-check.js'
import { CheckGroupV2 } from '../../constructs/check-group-v2.js'
import { Diagnostic } from '../../constructs/diagnostics.js'
import { EmailAlertChannel } from '../../constructs/email-alert-channel.js'
import { Project } from '../../constructs/project.js'
import { Session } from '../../constructs/session.js'
import Deploy from '../deploy.js'
import { createCommandContext as createSharedCommandContext } from './helpers/command-context.js'

/** Turn a generated confirmCommand back into argv, so oclif can re-parse it. */
function flagArgv (confirmCommand: string): string[] {
  return [...confirmCommand.matchAll(/--[a-zA-Z0-9-]+(?:="[^"]*")?/g)]
    .map(([token]) => token.replace(/="(.*)"$/, '=$1'))
}

async function confirmCommandFor (argv: string[]): Promise<string> {
  const { flags, metadata } = await Parser.parse(argv, { flags: Deploy.flags, strict: true })
  return buildConfirmCommand('deploy', flags, undefined, metadata.flags)
}

function createConfirmContext () {
  return createSharedCommandContext({ command: Deploy })
}

const DEFAULT_FLAGS = {
  'force': false,
  'preview': false,
  'dry-run': false,
  'plan': true,
  'plan-token': undefined,
  'prune-unmanaged-relations': false,
  'fail-on-drift': false,
  'output': false,
  'verbose': false,
  'config': undefined,
  'schedule-on-deploy': false,
  'schedule-on-deploy-scope': 'changed',
  'schedule-on-deploy-threshold': 'auto',
  'schedule-on-deploy-min-frequency': 'auto',
  'preserve-resources': false,
  'cancel-in-progress-deployment': false,
  'verify-runtime-dependencies': true,
  'debug-bundle': false,
  'debug-bundle-output-file': './debug-bundle.json',
}

const DEFAULT_METADATA = {
  'preview': { setFromDefault: true },
  'dry-run': { setFromDefault: true },
  'plan': { setFromDefault: true },
  'prune-unmanaged-relations': { setFromDefault: true },
  'fail-on-drift': { setFromDefault: true },
  'output': { setFromDefault: true },
  'verbose': { setFromDefault: true },
  'schedule-on-deploy': { setFromDefault: true },
  'schedule-on-deploy-scope': { setFromDefault: true },
  'schedule-on-deploy-threshold': { setFromDefault: true },
  'schedule-on-deploy-min-frequency': { setFromDefault: true },
  'preserve-resources': { setFromDefault: true },
  'cancel-in-progress-deployment': { setFromDefault: true },
  'verify-runtime-dependencies': { setFromDefault: true },
  'debug-bundle': { setFromDefault: true },
  'debug-bundle-output-file': { setFromDefault: true },
}

/** A `checkly deploy --schedule-on-deploy` run with the flags given. */
function schedulingContext (given: Record<string, unknown> = {}) {
  return createCommandContext({ 'schedule-on-deploy': true, ...given })
}

/**
 * A `checkly deploy` run with the flags given. A deploy plans by default, so
 * the run is a planned one unless the flags say `plan: false`, which is a run
 * started with `--no-plan`.
 */
function createCommandContext (given: Record<string, unknown> = {}) {
  const typed = Object.keys(given)
  return createSharedCommandContext({
    command: Deploy,
    parsed: {
      flags: { ...DEFAULT_FLAGS, ...given },
      // A flag the test passes explicitly is one the user typed, so it is not
      // marked as coming from a default — which is what decides whether the
      // echoed confirmCommand repeats it.
      metadata: {
        flags: Object.fromEntries(
          Object.entries(DEFAULT_METADATA).filter(([key]) => !typed.includes(key)),
        ),
      },
    },
    members: {
      account: { name: 'Test Account', runtimeId: 'runtime-default' },
    },
  })
}

/**
 * Answers the deploy's question with the code update, and the question the
 * code update then asks, under its diff, with `confirm`.
 */
function chooseWriteBack (confirm = true) {
  vi.mocked(prompts).mockImplementation(((question: { type?: string }) =>
    Promise.resolve(question.type === 'select' ? { action: 'alternative:0' } : { confirm })) as any)
}

const repoRoot = path.resolve('/home/user/repo')

function declareProject () {
  Session.reset()
  Session.workspace = Ok({} as any)
  const project = new Project('my-project', { name: 'My Project' })
  Session.project = project
  new EmailAlertChannel('ops', { address: 'ops@example.com' })
  vi.mocked(parseProject).mockResolvedValue(project)
  return project
}

/** The same project, with its constructs declared in a file inside `root`. */
function declareProjectIn (root: string) {
  Session.reset()
  Session.workspace = Ok({} as any)
  const project = new Project('my-project', { name: 'My Project' })
  Session.project = project
  Session.checkFileAbsolutePath = path.join(root, 'src', 'alerts.ts')
  new EmailAlertChannel('ops', { address: 'ops@example.com' })
  Session.checkFileAbsolutePath = undefined
  vi.mocked(parseProject).mockResolvedValue(project)
  return project
}

const PLAN_TOKEN = 'v1.AAAAAAAAAAAAAAAAAAAAAA'

const CHANGED: DiffEntry = {
  type: 'alert-channel',
  logicalId: 'ops',
  physicalId: 42,
  action: 'UPDATE',
  changes: [{ path: '/config/address', origin: 'code', before: 'old@example.com', after: 'ops@example.com' }],
  before: { type: 'EMAIL', config: { address: 'old@example.com' } },
}

const DELETED: DiffEntry = {
  type: 'check',
  logicalId: 'gone',
  physicalId: 7,
  action: 'DELETE',
}

function planResolves (diff: DiffEntry[] = [CHANGED, DELETED]) {
  vi.mocked(api.projects.preview).mockResolvedValue({ planToken: PLAN_TOKEN, diff })
}

const deployPreview = {
  command: 'deploy',
  description: 'Deploy project to Checkly',
  changes: ['Will deploy project "test-project" to account "Test Account"'],
  flags: { force: false },
  classification: {
    readOnly: Deploy.readOnly,
    destructive: Deploy.destructive,
    idempotent: Deploy.idempotent,
  },
}

describe('deploy confirmation flow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(detectCliMode).mockReturnValue('agent')
    storeBundle.mockResolvedValue({ key: 'stored-bundle-key' })
    vi.mocked(api.projects.deploy).mockResolvedValue({ data: { project: {} as any, diff: [] } })
    declareProject()
  })

  afterEach(() => {
    Session.reset()
  })

  it('has correct metadata', () => {
    expect(Deploy.destructive).toBe(false)
    expect(Deploy.readOnly).toBe(false)
    expect(Deploy.idempotent).toBe(true)
  })

  it('exits 3 in agent mode without --force', async () => {
    const ctx = createConfirmContext()

    await expect(
      ctx.confirmOrAbort.call(ctx as any, deployPreview, { force: false }),
    ).rejects.toThrow('EXIT_3')

    const output = JSON.parse(ctx.logged[0])
    expect(output.status).toBe('confirmation_required')
    expect(output.command).toBe('deploy')
    expect(output.confirmCommand).toContain('--force')
  })

  it('passes through with --force in agent mode', async () => {
    const ctx = createConfirmContext()

    await ctx.confirmOrAbort.call(ctx as any, deployPreview, { force: true })

    expect(ctx.exit).not.toHaveBeenCalled()
  })

  it('asks once, with the plan and the token, and uploads nothing until then', async () => {
    planResolves()
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')

    // One preview, at the detail level this envelope carries: agent mode prints
    // the changed properties, so the values behind them are worth fetching.
    expect(api.projects.preview).toHaveBeenCalledOnce()
    expect(vi.mocked(api.projects.preview).mock.calls[0][1]).toMatchObject({ detail: 'full' })

    const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
    expect(output.status).toBe('confirmation_required')
    // The plan, in the envelope, next to the lines describing it.
    expect(output.preview.planToken).toBe(PLAN_TOKEN)
    expect(output.preview.diff).toHaveLength(2)
    expect(output.changes).toContain('Permanently delete Check: gone, losing its run history')
    expect(output.changes).toContain('Update AlertChannel: ops')
    // Re-running as told deploys the plan that was shown, not a newer one. A
    // plan is the default, so the command does not spell it out.
    expect(output.confirmCommand).not.toMatch(/ --plan( |$)/)
    expect(output.confirmCommand).toContain(`--plan-token="${PLAN_TOKEN}"`)
    expect(output.confirmCommand).toContain('--force')

    // Nothing was written and nothing was uploaded.
    expect(api.projects.deploy).not.toHaveBeenCalled()
    expect(storeBundle).not.toHaveBeenCalled()
  })

  describe('deletion of resources removed from code', () => {
    const DELETE_LINE = 'Delete any resources removed from code, losing their run history. '
      + 'Pass --preserve-resources to keep them in your Checkly account instead'

    async function changesOf (ctx: ReturnType<typeof createCommandContext>): Promise<string[]> {
      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')
      return JSON.parse(ctx.logged[ctx.logged.length - 1]).changes
    }

    it('is followed by what the deploy keeps, without the terminal\'s marker', async () => {
      planResolves([CHANGED, {
        type: 'check',
        logicalId: 'chk',
        physicalId: 1,
        action: 'UNCHANGED',
        changes: [{ path: '/alertChannels/7', origin: 'unmanaged', before: { ref: 'ops' } }],
      }])
      expect(await changesOf(createCommandContext())).toContain('Keep the alert channel subscriptions that exist in '
        + 'Checkly only. Pass --prune-unmanaged-relations to delete them instead, or run `npx checkly pull` to add '
        + 'them to your code')
    })

    it('is announced when the plan deletes a resource', async () => {
      planResolves([CHANGED, DELETED])
      expect(await changesOf(createCommandContext())).toContain(DELETE_LINE)
    })

    it('is not announced when the plan deletes nothing', async () => {
      planResolves([CHANGED])
      const changes = await changesOf(createCommandContext())
      expect(changes).not.toContain(DELETE_LINE)
      expect(changes).toContain('Update AlertChannel: ops')
    })

    it('is not announced when the plan only removes a reference, which deletes nothing', async () => {
      vi.mocked(api.projects.preview).mockResolvedValue({
        planToken: PLAN_TOKEN,
        diff: [CHANGED, {
          type: 'alert-channel', logicalId: 'alert-channel-5', physicalId: 5, action: 'DELETE', member: false,
        }],
        auxiliary: [{ type: 'alert-channel', physicalId: 5, payload: { id: 5, name: 'Email to on-call@example.com' } }],
      })
      const changes = await changesOf(createCommandContext())
      expect(changes).not.toContain(DELETE_LINE)
      expect(changes)
        .toContain('Remove AlertChannel.fromId(5) (Email to on-call@example.com). The alert channel stays in Checkly')
      expect(changes.some(line => line.startsWith('Permanently delete'))).toBe(false)
    })

    it('is not announced for relations a pruning deploy deletes', async () => {
      planResolves([CHANGED, {
        type: 'alert-channel-subscription',
        logicalId: 'sub',
        action: 'DELETE',
        origin: 'unmanaged',
        foldedInto: { type: 'check', logicalId: 'chk' },
      }])
      expect(await changesOf(createCommandContext({ 'prune-unmanaged-relations': true }))).not.toContain(DELETE_LINE)
    })

    it('follows what the dry run found when there is no plan', async () => {
      vi.mocked(api.projects.preview).mockRejectedValue(new ProjectPreviewNotSupportedError())
      vi.mocked(api.projects.deploy).mockResolvedValueOnce({ data: { project: {} as any, diff: [] } })
      expect(await changesOf(createCommandContext())).not.toContain(DELETE_LINE)

      vi.mocked(api.projects.deploy).mockResolvedValueOnce({ data: { project: {} as any, diff: [DELETED] } })
      expect(await changesOf(createCommandContext())).toContain(DELETE_LINE)
    })
  })

  const PRUNED_SUBSCRIPTION: DiffEntry = {
    type: 'alert-channel-subscription',
    logicalId: 'sub',
    action: 'DELETE',
    origin: 'unmanaged',
    foldedInto: { type: 'check', logicalId: 'chk' },
  }

  const PRUNED_LOCATION: DiffEntry = { ...PRUNED_SUBSCRIPTION, type: 'private-location-check-assignment' }

  describe('classification of the envelope', () => {
    async function destructive (given: Record<string, unknown> = {}): Promise<boolean> {
      const ctx = createCommandContext(given)
      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow(/^EXIT_/)
      return JSON.parse(ctx.logged[ctx.logged.length - 1]).classification.destructive
    }

    it('is destructive when the plan deletes a resource', async () => {
      planResolves([CHANGED, DELETED])
      expect(await destructive()).toBe(true)
      expect(await destructive({ 'dry-run': true })).toBe(true)
    })

    it('is not destructive when the plan deletes nothing', async () => {
      planResolves([CHANGED])
      expect(await destructive()).toBe(false)
    })

    it('is not destructive when removed resources are kept', async () => {
      planResolves([CHANGED, { ...DELETED, action: 'DETACH' }])
      expect(await destructive({ 'preserve-resources': true })).toBe(false)
    })

    it('is not destructive when the plan only removes a reference', async () => {
      planResolves([CHANGED, {
        type: 'alert-channel', logicalId: 'alert-channel-5', physicalId: 5, action: 'DELETE', member: false,
      }])
      expect(await destructive()).toBe(false)
    })

    it('is destructive when a pruning deploy deletes an alert channel subscription', async () => {
      planResolves([CHANGED, PRUNED_SUBSCRIPTION])
      expect(await destructive({ 'prune-unmanaged-relations': true })).toBe(true)
    })

    it('is not destructive when the plan removes a private location assignment', async () => {
      planResolves([CHANGED, PRUNED_LOCATION])
      expect(await destructive()).toBe(false)
    })

    it('follows what the dry run found when there is no plan', async () => {
      vi.mocked(api.projects.deploy).mockResolvedValueOnce({ data: { project: {} as any, diff: [DELETED] } })
      expect(await destructive({ plan: false })).toBe(true)

      vi.mocked(api.projects.deploy).mockResolvedValueOnce({ data: { project: {} as any, diff: [] } })
      expect(await destructive({ plan: false })).toBe(false)
    })
  })

  describe('deletions named after the deploy', () => {
    async function printedBy (diff: DiffEntry[], given: Record<string, unknown> = {}): Promise<string> {
      planResolves([CHANGED, DELETED])
      vi.mocked(api.projects.deploy).mockResolvedValue({ data: { project: {} as any, diff } })
      const ctx = createCommandContext({ force: true, ...given })
      await Deploy.prototype.run.call(ctx as any)
      return ctx.logged.join('\n')
    }

    it('names every deleted resource of a forced deploy, before the outcome', async () => {
      const channel: DiffEntry = { type: 'alert-channel', logicalId: 'old-channel', physicalId: 8, action: 'DELETE' }
      expect(await printedBy([CHANGED, DELETED, channel])).toMatch(new RegExp([
        'Permanently deleted 2 resources removed from code, losing any run history:',
        '  - AlertChannel: old-channel',
        '  - Check: gone',
        'Successfully deployed project',
      ].join('\n')))
    })

    it('names them for a forced deploy without a plan', async () => {
      expect(await printedBy([DELETED], { plan: false })).toContain(
        'Permanently deleted 1 resource removed from code, losing any run history:\n  - Check: gone\n',
      )
    })

    it('names the ones of the plan it made again after the account changed', async () => {
      planResolves([CHANGED])
      vi.mocked(api.projects.deploy)
        .mockRejectedValueOnce(new ProjectPlanStaleError('The plan is stale.', []))
        .mockResolvedValueOnce({ data: { project: {} as any, diff: [DELETED] } })
      const ctx = createCommandContext({ force: true })
      await Deploy.prototype.run.call(ctx as any)
      expect(ctx.logged.join('\n')).toContain('  - Check: gone\n')
    })

    it('names the check a pruned alert channel subscription was deleted from', async () => {
      const printed = await printedBy([CHANGED, PRUNED_SUBSCRIPTION], { 'prune-unmanaged-relations': true })
      expect(printed).toContain('Deleted 1 alert channel subscription not managed by this project, from:\n'
        + '  - Check: chk\n')
      expect(printed).not.toContain('removed from code')
    })

    it('names a check that lost several subscriptions once', async () => {
      const printed = await printedBy(
        [CHANGED, PRUNED_SUBSCRIPTION, { ...PRUNED_SUBSCRIPTION, logicalId: 'sub-2' }],
        { 'prune-unmanaged-relations': true },
      )
      expect(printed).toContain('Deleted 2 alert channel subscriptions not managed by this project, from:\n'
        + '  - Check: chk\nSuccessfully deployed')
    })

    it('says nothing when nothing was deleted', async () => {
      const kept: DiffEntry[] = [
        CHANGED,
        { ...DELETED, action: 'DETACH' },
        PRUNED_LOCATION,
        { type: 'alert-channel', logicalId: 'alert-channel-5', physicalId: 5, action: 'DELETE', member: false },
      ]
      expect((await printedBy(kept)).toLowerCase()).not.toContain('deleted')
    })

    it.each(['output', 'verbose'])('leaves them to the list --%s prints', async flag => {
      const printed = await printedBy([DELETED], { [flag]: true })
      expect(printed).toContain('permanently deleted, run history lost')
      expect(printed).not.toContain('removed from code')
    })
  })

  it('leaves the resources\' full state out of the envelope', async () => {
    planResolves()
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')

    const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
    const entry = output.preview.diff.find((candidate: DiffEntry) => candidate.logicalId === 'ops')
    expect(entry).not.toHaveProperty('before')
    // The changed properties themselves stay: that is the point of the plan.
    expect(entry.changes).toEqual(CHANGED.changes)
  })

  it('leaves a value too large for the envelope out of it, whatever its shape', async () => {
    const script = 'a'.repeat(400)
    const variables = Array.from({ length: 40 }, (_, index) => ({ key: `K${index}`, value: 'v'.repeat(20) }))
    planResolves([{
      type: 'check',
      logicalId: 'chk',
      physicalId: 1,
      action: 'UPDATE',
      changes: [
        { path: '/script', origin: 'code', before: 'console.log(1)', after: script },
        { path: '/environmentVariables', origin: 'code', before: [], after: variables },
      ],
    }])
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')

    const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
    const [scriptChange, variablesChange] = output.preview.diff[0].changes
    // A long string and a large collection are both summarized; the small
    // values next to them are kept.
    expect(scriptChange.after).toEqual({ $omitted: script.length })
    expect(scriptChange.before).toBe('console.log(1)')
    expect(variablesChange.after).toEqual({ $omitted: JSON.stringify(variables).length })
    expect(variablesChange.before).toEqual([])
  })

  it('warns about a check without a location, and deploys it anyway', async () => {
    // parseProject is mocked, so the option it is called with does not reach
    // the Session; set it the way parseProject would.
    Session.warnOnMissingCheckLocations = true
    new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    planResolves()
    const ctx = createCommandContext({ force: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(parseProject).toHaveBeenCalledWith(expect.objectContaining({ warnOnMissingCheckLocations: true }))
    const [diagnostics] = vi.mocked(ctx.style.diagnostics).mock.calls[0]
    expect(diagnostics.isFatal()).toBe(false)
    expect(diagnostics.observations.map((observation: Diagnostic) => observation.title))
      .toContain('[ApiCheck:api] Check has no location')
    expect(ctx.exitCodeValue).toBeUndefined()
    expect(api.projects.deploy).toHaveBeenCalledOnce()
  })

  it('deploys the previewed plan, pinned to its token, with --force', async () => {
    planResolves()
    const ctx = createCommandContext({ force: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(api.projects.preview).toHaveBeenCalledOnce()
    expect(api.projects.deploy).toHaveBeenCalledOnce()
    // The deploy is asked to apply a plan, and which one.
    expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ plan: true, planToken: PLAN_TOKEN })
    // The upload happens once the plan has been accepted, before the deploy.
    expect(storeBundle).toHaveBeenCalledOnce()
  })

  it('prints the plan and its token under --preview, and deploys nothing', async () => {
    planResolves()
    const ctx = createCommandContext({ preview: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(ctx.logged.join('\n')).toContain('Deploy preview · My Project → account Test Account')
    expect(ctx.logged.join('\n')).toContain(`checkly deploy --plan-token ${PLAN_TOKEN}`)
    expect(api.projects.deploy).not.toHaveBeenCalled()
    expect(storeBundle).not.toHaveBeenCalled()
  })

  it('prints the dry_run envelope with the plan and exits 0', async () => {
    planResolves()
    const ctx = createCommandContext({ 'dry-run': true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

    const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
    expect(output.status).toBe('dry_run')
    expect(output.preview.planToken).toBe(PLAN_TOKEN)
    expect(api.projects.deploy).not.toHaveBeenCalled()
  })

  it('aborts when the plan no longer matches the token the user pinned', async () => {
    planResolves()
    const ctx = createCommandContext({ 'force': true, 'plan-token': 'v1.BBBBBBBBBBBBBBBBBBBBBB' })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(api.projects.deploy).not.toHaveBeenCalled()
    expect(storeBundle).not.toHaveBeenCalled()
    expect(ctx.style.longError).toHaveBeenCalledWith(
      expect.stringContaining('no longer matches the plan'),
      expect.any(String),
    )
  })

  it('deploys with the token when it matches', async () => {
    planResolves()
    const ctx = createCommandContext({ 'force': true, 'plan-token': PLAN_TOKEN })

    await Deploy.prototype.run.call(ctx as any)

    expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ planToken: PLAN_TOKEN })
  })

  it('refuses --prune-unmanaged-relations against an API without the preview endpoint', async () => {
    vi.mocked(api.projects.preview).mockRejectedValue(new ProjectPreviewNotSupportedError())
    const ctx = createCommandContext({ 'force': true, 'prune-unmanaged-relations': true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(api.projects.deploy).not.toHaveBeenCalled()
    expect(ctx.style.longError).toHaveBeenCalledWith(
      expect.stringContaining('cannot prune unmanaged relations'),
      expect.any(String),
    )
  })

  it('deploys without a plan token when the preview fails', async () => {
    // One resource Checkly cannot report on must not make the project
    // undeployable: the deploy goes ahead, just unpinned.
    vi.mocked(api.projects.preview).mockRejectedValue(new Error('Could not read resource check:api-check'))
    const ctx = createCommandContext({ force: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(ctx.style.longWarning).toHaveBeenCalledWith(
      expect.stringContaining('Could not check what this deploy would change'),
      expect.any(String),
    )
    expect(api.projects.deploy).toHaveBeenCalledOnce()
    // Without a plan in hand the deploy is not asked to apply one either.
    expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ plan: false, planToken: undefined })
  })

  it('deploys without a plan, and the payload as it is, while Checkly has plans switched off', async () => {
    vi.mocked(api.projects.preview).mockRejectedValue(new ProjectPlanDisabledError())
    vi.mocked(getGitRepoRoot).mockReturnValue(repoRoot)
    declareProjectIn(repoRoot)
    const ctx = createCommandContext({ force: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(ctx.style.longWarning).toHaveBeenCalledWith(
      'Checkly has deploy plans switched off at the moment.',
      expect.any(String),
    )
    expect(api.projects.deploy).toHaveBeenCalledOnce()
    const [payload, options] = vi.mocked(api.projects.deploy).mock.calls[0]
    expect(options).toMatchObject({ plan: false, planToken: undefined })
    // This API knows the fields that arrived with the preview endpoint, so
    // they are sent: stripping them would blank the content hashes it stores.
    expect(payload.resources[0]).toHaveProperty('sourceFile', 'src/alerts.ts')
  })

  it('refuses to prune or to deploy a pinned plan while Checkly has plans switched off', async () => {
    for (const flags of [{ 'prune-unmanaged-relations': true }, { 'plan-token': PLAN_TOKEN }]) {
      vi.mocked(api.projects.preview).mockRejectedValue(new ProjectPlanDisabledError())
      const ctx = createCommandContext({ force: true, ...flags })

      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

      expect(api.projects.deploy).not.toHaveBeenCalled()
      expect(JSON.stringify(vi.mocked(ctx.style.longError).mock.calls[0])).toContain('switched off')
    }
  })

  it('says so when plans were switched off between the plan and the deploy', async () => {
    planResolves()
    vi.mocked(api.projects.deploy).mockRejectedValue(new ValidationError({
      statusCode: 400,
      error: 'Bad Request',
      message: 'Deploy plans are switched off at the moment, so a deploy that is pinned to a plan token cannot run.',
      code: 'DEPLOY_PLAN_DISABLED',
    }))
    const ctx = createCommandContext({ force: true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    // Not the refusal as the API words it, which tells the caller to drop a
    // token this run never asked the user for.
    expect(ctx.style.longError).toHaveBeenCalledWith(
      expect.stringContaining('switched deploy plans off while this deploy was being prepared'),
      'Re-run the command. While plans are switched off it deploys without one.',
    )
    expect(api.projects.deploy).toHaveBeenCalledOnce()
  })

  it('aborts when the user pinned a plan the API cannot check', async () => {
    vi.mocked(api.projects.preview).mockRejectedValue(new ProjectPreviewNotSupportedError())
    const ctx = createCommandContext({ 'force': true, 'plan-token': PLAN_TOKEN })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(api.projects.deploy).not.toHaveBeenCalled()
  })

  it('deploys a payload an API without the preview endpoint accepts', async () => {
    vi.mocked(api.projects.preview).mockRejectedValue(new ProjectPreviewNotSupportedError())
    // The payload has to carry the fields before stripping them can mean
    // anything: a repository root makes every construct report its sourceFile.
    vi.mocked(getGitRepoRoot).mockReturnValue(repoRoot)
    declareProjectIn(repoRoot)
    const ctx = createCommandContext({ force: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(api.projects.deploy).toHaveBeenCalledOnce()
    const [payload, options] = vi.mocked(api.projects.deploy).mock.calls[0]
    expect(options).toMatchObject({ planToken: undefined })
    // None of the fields that arrived with the preview endpoint are sent: an
    // older API rejects a key it does not know rather than ignoring it.
    const [resource] = payload.resources
    expect(resource).not.toHaveProperty('sourceFile')
    expect(resource.payload).not.toHaveProperty('codeBundleSha256')
  })

  it('sends those same fields to an API that does support the endpoint', async () => {
    // The other half of the fallback: without it, a passing strip test could
    // mean the fields are never produced at all.
    planResolves()
    vi.mocked(getGitRepoRoot).mockReturnValue(repoRoot)
    declareProjectIn(repoRoot)
    const ctx = createCommandContext({ force: true })

    await Deploy.prototype.run.call(ctx as any)

    const [payload] = vi.mocked(api.projects.deploy).mock.calls[0]
    expect(payload.resources[0]).toHaveProperty('sourceFile', 'src/alerts.ts')
  })

  it('sends a payload the deploy route accepts when a preview fails and nothing was uploaded', async () => {
    // A --preview run against a current API whose preview endpoint is busy: no
    // plan, no uploads, so the snapshots have no storage key — which the
    // dry-run deploy route requires, like every write route.
    vi.mocked(api.projects.preview).mockRejectedValue(new Error('the project is busy'))
    vi.mocked(getGitRepoRoot).mockReturnValue(repoRoot)
    declareProjectIn(repoRoot)
    const ctx = createCommandContext({ preview: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(storeBundle).not.toHaveBeenCalled()
    const [payload, options] = vi.mocked(api.projects.deploy).mock.calls[0]
    expect(options).toMatchObject({ dryRun: true })
    // The fields the route cannot accept in this state are gone.
    const [resource] = payload.resources
    expect(resource).not.toHaveProperty('sourceFile')
    expect(resource.payload).not.toHaveProperty('codeBundleSha256')
  })

  it('falls back to the dry-run delete guard and asks with what it found, uploading nothing', async () => {
    vi.mocked(api.projects.preview).mockRejectedValue(new ProjectPreviewNotSupportedError())
    vi.mocked(api.projects.deploy).mockResolvedValue({
      data: {
        project: {} as any,
        diff: [{ type: 'check', logicalId: 'gone', physicalId: 7, action: 'DELETE' }],
      },
    })
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')

    // Without a plan the deletions are only visible in a dry-run deploy. It is
    // sent without storage keys, so an answer of no leaves nothing in storage.
    expect(api.projects.deploy).toHaveBeenCalledOnce()
    // A busy project is retried, and the run says so while it waits.
    expect(vi.mocked(api.projects.deploy).mock.calls[0][1])
      .toMatchObject({ dryRun: true, onStatus: expect.any(Function) })
    expect(storeBundle).not.toHaveBeenCalled()

    const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
    expect(output.changes).toContain('Permanently delete Check: gone, losing its run history')
    // No plan, so nothing to pin: the envelope carries no structured preview.
    expect(output.preview).toBeUndefined()
    expect(output.confirmCommand).not.toContain('--plan-token')
  })

  it('plans again instead of failing an unattended deploy whose plan went stale', async () => {
    // Nobody reviewed this plan, so there is nothing to protect: a write that
    // lands while the code bundle uploads must not fail the pipeline.
    const fresh = 'v1.BBBBBBBBBBBBBBBBBBBBBB'
    vi.mocked(api.projects.preview)
      .mockResolvedValueOnce({ planToken: PLAN_TOKEN, diff: [CHANGED] })
      .mockResolvedValueOnce({ planToken: fresh, diff: [CHANGED] })
    vi.mocked(api.projects.deploy)
      .mockRejectedValueOnce(new ProjectPlanStaleError('The project changed since the preview.', []))
      .mockResolvedValueOnce({ data: { project: {} as any, diff: [] } })
    const ctx = createCommandContext({ force: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(api.projects.preview).toHaveBeenCalledTimes(2)
    expect(api.projects.deploy).toHaveBeenCalledTimes(2)
    // The retry carries the token of the plan it just computed; re-sending the
    // refused one would be refused again.
    expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ planToken: PLAN_TOKEN })
    expect(vi.mocked(api.projects.deploy).mock.calls[1][1]).toMatchObject({ planToken: fresh })
    expect(ctx.style.longError).not.toHaveBeenCalled()
  })

  it('plans again without constructVariable when the API refuses it then, and deploys without it', async () => {
    vi.mocked(getGitRepoRoot).mockReturnValue(repoRoot)
    declareProjectIn(repoRoot)
    Session.constructExports.push({
      type: 'alert-channel', logicalId: 'ops', filePath: path.join(repoRoot, 'src', 'alerts.ts'), exportName: 'ops',
    })
    const fresh = 'v1.BBBBBBBBBBBBBBBBBBBBBB'
    vi.mocked(api.projects.preview)
      .mockResolvedValueOnce({ planToken: PLAN_TOKEN, diff: [CHANGED] })
      .mockRejectedValueOnce(new ValidationError({
        statusCode: 400, error: 'Bad Request', message: '"resources[0].constructVariable" is not allowed',
      }))
      .mockResolvedValueOnce({ planToken: fresh, diff: [CHANGED] })
    vi.mocked(api.projects.deploy)
      .mockRejectedValueOnce(new ProjectPlanStaleError('The project changed since the preview.', []))
      .mockResolvedValueOnce({ data: { project: {} as any, diff: [] } })
    const ctx = createCommandContext({ force: true })

    await Deploy.prototype.run.call(ctx as any)

    const previewed = vi.mocked(api.projects.preview).mock.calls.map(([payload]) => payload.resources[0])
    expect(previewed).toHaveLength(3)
    expect(previewed[1]).toHaveProperty('constructVariable')
    expect(previewed[2]).not.toHaveProperty('constructVariable')
    const deployed = vi.mocked(api.projects.deploy).mock.calls
    expect(deployed[0][0].resources[0]).toHaveProperty('constructVariable')
    expect(deployed[1][0].resources[0]).not.toHaveProperty('constructVariable')
    expect(deployed[1][1]).toMatchObject({ planToken: fresh })
    expect(ctx.style.longError).not.toHaveBeenCalled()
  })

  it('refuses a pinned deploy whose plan went stale rather than re-planning', async () => {
    planResolves()
    vi.mocked(api.projects.deploy).mockRejectedValue(
      new ProjectPlanStaleError('The project changed since the preview.', []),
    )
    const ctx = createCommandContext({ 'force': true, 'plan-token': PLAN_TOKEN })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(api.projects.preview).toHaveBeenCalledTimes(1)
    expect(api.projects.deploy).toHaveBeenCalledTimes(1)
  })

  it('asks for property values only where they are reported', async () => {
    planResolves()

    // Nothing reports them: --force prints the deploy's own result, and the
    // terminal output lists resources rather than properties.
    await Deploy.prototype.run.call(createCommandContext({ force: true }) as any)
    expect(vi.mocked(api.projects.preview).mock.calls[0][1]).toMatchObject({ detail: 'changes' })

    // --output and --preview print the rendered construct diff of every
    // updated resource, which needs each one's deployed state.
    vi.mocked(api.projects.preview).mockClear()
    await Deploy.prototype.run.call(createCommandContext({ force: true, output: true }) as any)
    expect(vi.mocked(api.projects.preview).mock.calls[0][1]).toMatchObject({ detail: 'full' })

    vi.mocked(api.projects.preview).mockClear()
    await Deploy.prototype.run.call(createCommandContext({ preview: true }) as any)
    expect(vi.mocked(api.projects.preview).mock.calls[0][1]).toMatchObject({ detail: 'full' })

    // --dry-run prints the envelope, which carries the changed properties.
    vi.mocked(api.projects.preview).mockClear()
    await expect(Deploy.prototype.run.call(createCommandContext({ 'dry-run': true }) as any))
      .rejects.toThrow('EXIT_0')
    expect(vi.mocked(api.projects.preview).mock.calls[0][1]).toMatchObject({ detail: 'full' })
  })

  it('prints the construct diff under an updated resource of the preview', async () => {
    planResolves([{ ...CHANGED, redactions: [] }])

    const context = createCommandContext({ preview: true })
    await Deploy.prototype.run.call(context as any)
    const output = context.logged.join('\n')
    expect(output).toMatch(/^ {2}~ EmailAlertChannel {2}ops$/m)
    expect(output).not.toContain('--- deployed')
    expect(output).toContain('-   address: \'old@example.com\'')
    expect(output).toContain('+   address: \'ops@example.com\'')
    // The variable is named after the logical id on both sides, so the
    // address it would otherwise be named after is not a second change.
    expect(output).toContain('    export const opsAlert = new EmailAlertChannel(\'ops\', {')
    expect(output).not.toContain('- export const')
  })

  it('does not advise --prune-unmanaged-relations to a run that passed it', async () => {
    // The relation is already listed as one this deploy deletes; telling the
    // user to pass the flag they just passed would be absurd.
    planResolves([
      {
        type: 'check',
        logicalId: 'chk',
        physicalId: 1,
        action: 'UNCHANGED',
        changes: [{ path: '/alertChannels/7', origin: 'unmanaged', before: { ref: 'ops' } }],
      },
      {
        type: 'alert-channel-subscription',
        logicalId: 'unmanaged:7',
        physicalId: 7,
        action: 'DELETE',
        origin: 'unmanaged',
        foldedInto: { type: 'check', logicalId: 'chk' },
      },
    ])
    const ctx = createCommandContext({ 'preview': true, 'prune-unmanaged-relations': true })

    await Deploy.prototype.run.call(ctx as any)

    const printed = ctx.logged.join('\n')
    expect(printed).toContain('alert channel subscription on Check chk not managed by this project, deleted by --prune-unmanaged-relations')
    expect(printed).not.toContain('pass --prune-unmanaged-relations to delete them')
  })

  it('reports an unmanaged relation without advising anything twice when it will not prune', async () => {
    planResolves([{
      type: 'check',
      logicalId: 'chk',
      physicalId: 1,
      action: 'UNCHANGED',
      changes: [{ path: '/alertChannels/7', origin: 'unmanaged', before: { ref: 'ops' } }],
    }])
    const ctx = createCommandContext({ preview: true })

    await Deploy.prototype.run.call(ctx as any)

    const printed = ctx.logged.join('\n')
    expect(printed).toContain('pass --prune-unmanaged-relations to delete them')
    expect(printed).not.toMatch(/^ {2}~ /m)
  })

  it('names every relation a pruning deploy would delete', async () => {
    // The one prompt that gates this deploy has to say what it deletes, and a
    // pruned relation is reported on its own entry, folded into its parent.
    planResolves([
      {
        type: 'check',
        logicalId: 'chk',
        physicalId: 1,
        action: 'UNCHANGED',
        changes: [{ path: '/alertChannels/7', origin: 'unmanaged', before: { ref: 'ops' } }],
      },
      {
        type: 'alert-channel-subscription',
        logicalId: 'unmanaged:7',
        physicalId: 7,
        action: 'DELETE',
        origin: 'unmanaged',
        foldedInto: { type: 'check', logicalId: 'chk' },
      },
    ])
    const ctx = createCommandContext({ 'prune-unmanaged-relations': true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')

    const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
    expect(output.changes).toContain(
      'Delete the alert-channel-subscription on Check: chk, which this project does not manage',
    )
    expect(vi.mocked(api.projects.preview).mock.calls[0][1]).toMatchObject({ pruneRelations: true })
  })

  it('does not call a resource an update when only its unmanaged relations changed', async () => {
    // Checkly reports those on the owning resource whether or not the deploy
    // would delete them; without --prune-unmanaged-relations it deletes nothing.
    planResolves([{
      type: 'check',
      logicalId: 'chk',
      physicalId: 1,
      action: 'UNCHANGED',
      changes: [{ path: '/alertChannels/7', origin: 'unmanaged', before: { ref: 'ops' } }],
    }])
    // Such a plan has nothing to apply and nobody is asked to confirm it, so
    // the envelope is the one --dry-run prints.
    const ctx = createCommandContext({ 'dry-run': true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

    const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
    expect(output.changes).not.toContain('Update Check: chk')
    // It is still in the plan the envelope carries, so an agent can see it.
    expect(output.preview.diff).toHaveLength(1)
  })

  it('prints what the deploy did, in the past tense, under --output', async () => {
    planResolves()
    vi.mocked(api.projects.deploy).mockResolvedValue({
      data: {
        project: {} as any,
        diff: [{ type: 'check', logicalId: 'gone', physicalId: 7, action: 'DELETE' }],
      },
    })
    const ctx = createCommandContext({ force: true, output: true })

    await Deploy.prototype.run.call(ctx as any)

    const printed = ctx.logged.join('\n')
    expect(printed).toMatch(/^ {2}- Check {2}gone {2}permanently deleted, run history lost$/m)
    expect(printed).toContain('\n1 deleted, 0 unchanged\n')
    expect(printed).not.toContain('Deploy preview')
  })

  it('prints the current plan and fails when the deploy refuses a stale one', async () => {
    planResolves()
    const fresh: DiffEntry[] = [{
      type: 'alert-channel',
      logicalId: 'ops',
      physicalId: 42,
      action: 'UPDATE',
      changes: [{ path: '/config/address', origin: 'remote', before: 'ops@example.com', after: 'someone@else.com' }],
    }]
    vi.mocked(api.projects.deploy).mockRejectedValue(
      new ProjectPlanStaleError('The project changed since the preview.', fresh),
    )
    const ctx = createCommandContext({ 'force': true, 'plan-token': PLAN_TOKEN })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    // The current plan is the failure report's context, on stderr with it.
    expect(ctx.loggedToStderr.join('\n')).toContain('Current plan · My Project → account Test Account')
    expect(ctx.style.longError).toHaveBeenCalledWith(
      expect.stringContaining('changed while this deploy was being confirmed'),
      // Re-running is the way out: the refused token describes a state the
      // account has left behind, so it must not be sent again.
      expect.stringContaining('Re-run `checkly deploy`'),
    )
  })
})

describe('deploy confirmation in a terminal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(detectCliMode).mockReturnValue('interactive')
    vi.mocked(prompts).mockResolvedValue({ confirm: true })
    storeBundle.mockResolvedValue({ key: 'stored-bundle-key' })
    vi.mocked(api.projects.deploy).mockResolvedValue({ data: { project: {} as any, diff: [] } })
    declareProject()
  })

  afterEach(() => {
    Session.reset()
  })

  it('says under "This will:" that the deploy keeps relations the project does not manage', async () => {
    planResolves([{ ...CHANGED, redactions: [] }, {
      type: 'check',
      logicalId: 'chk',
      physicalId: 1,
      action: 'UNCHANGED',
      changes: [{ path: '/alertChannels/7', origin: 'unmanaged', before: { ref: 'ops' } }],
    }])
    const ctx = createCommandContext()

    await Deploy.prototype.run.call(ctx as any)

    // The line takes the place of the plan's own hint.
    const printed = ctx.loggedToStderr.join('\n')
    expect(printed).not.toContain('Deploys keep them')
    expect(printed).toContain('This will:\n')
    expect(printed).toContain('\n  - Keep the alert channel subscriptions marked ! that exist in Checkly only. '
      + 'Pass --prune-unmanaged-relations to delete them instead, or run `npx checkly pull` to add them to your code')
  })

  it('shows the rendered plan, then asks whether to apply it', async () => {
    // A `full` plan carries each entry's redaction rules; the construct diff
    // renders only from such an entry.
    planResolves([{ ...CHANGED, redactions: [] }, DELETED])
    const ctx = createCommandContext()

    await Deploy.prototype.run.call(ctx as any)

    // The construct diff needs each changed resource's deployed state.
    expect(vi.mocked(api.projects.preview).mock.calls[0][1]).toMatchObject({ detail: 'full' })

    // The plan is the question's context, so it renders on stderr with it.
    expect(ctx.logged.join('\n')).not.toContain('Deploy preview')
    const printed = ctx.loggedToStderr.join('\n')
    expect(printed).toContain('Deploy preview')
    expect(printed).toMatch(/^ {2}~ EmailAlertChannel {2}ops$/m)
    expect(printed).toMatch(/^ {2}- Check +gone +permanently deleted, run history lost$/m)
    expect(printed).toContain('-   address: \'old@example.com\'')
    expect(printed).toContain('+   address: \'ops@example.com\'')
    // The options follow the plan; the resources are not listed a second time,
    // and the token is not advertised since this run pins it.
    expect(printed).toContain('This will:\n  - Deploy project "My Project" to account "Test Account"')
    expect(printed).not.toContain('Update AlertChannel: ops')
    expect(printed).not.toContain('--plan-token')
    expect(vi.mocked(prompts).mock.calls[0][0]).toMatchObject({ message: 'Apply these changes?' })

    // Applying uploads and deploys the plan that was shown.
    expect(storeBundle).toHaveBeenCalledOnce()
    expect(api.projects.deploy).toHaveBeenCalledOnce()
    expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ planToken: PLAN_TOKEN })
  })

  it('cancels without uploading or deploying anything', async () => {
    planResolves()
    vi.mocked(prompts).mockResolvedValue({ confirm: false })
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

    expect(ctx.loggedToStderr.join('\n')).toContain('Deploy preview')
    expect(storeBundle).not.toHaveBeenCalled()
    expect(api.projects.deploy).not.toHaveBeenCalled()
  })

  it('prints no plan for a forced run', async () => {
    planResolves()
    const ctx = createCommandContext({ force: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(prompts).not.toHaveBeenCalled()
    expect(ctx.logged.join('\n')).not.toContain('Deploy preview')
    expect(api.projects.deploy).toHaveBeenCalledOnce()
  })

  it('prints the plan before the prompt and what was done after, under --output', async () => {
    planResolves()
    vi.mocked(api.projects.deploy).mockResolvedValue({
      data: { project: {} as any, diff: [{ type: 'check', logicalId: 'gone', physicalId: 7, action: 'DELETE' }] },
    })
    const ctx = createCommandContext({ output: true })

    await Deploy.prototype.run.call(ctx as any)

    // The plan before the prompt is the question's context (stderr); what the
    // deploy did is its result (stdout).
    expect(ctx.loggedToStderr.join('\n')).toContain('\n1 to update, 1 to delete, 0 unchanged\n')
    expect(ctx.logged.join('\n')).toContain('\n1 deleted, 0 unchanged\n')
    expect(ctx.logged.join('\n')).not.toContain('1 to update')
  })

  it('lists what the dry run found when there is no plan to render', async () => {
    vi.mocked(api.projects.preview).mockRejectedValue(new ProjectPreviewNotSupportedError())
    vi.mocked(api.projects.deploy).mockResolvedValue({
      data: { project: {} as any, diff: [{ type: 'check', logicalId: 'gone', physicalId: 7, action: 'DELETE' }] },
    })
    const ctx = createCommandContext()

    await Deploy.prototype.run.call(ctx as any)

    const printed = ctx.loggedToStderr.join('\n')
    expect(printed).not.toContain('Deploy preview')
    expect(printed).toContain('  - Permanently delete Check: gone, losing its run history')
    expect(vi.mocked(prompts).mock.calls[0][0]).toMatchObject({ message: 'Proceed?' })
    // The dry run, then the deploy the user confirmed.
    expect(api.projects.deploy).toHaveBeenCalledTimes(2)
    const confirmed = vi.mocked(api.projects.deploy).mock.calls[1][1]
    expect(confirmed?.dryRun).toBeFalsy()
    expect(confirmed?.planToken).toBeUndefined()
  })
})

describe('deploy with --no-plan', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(detectCliMode).mockReturnValue('interactive')
    vi.mocked(prompts).mockResolvedValue({ confirm: true })
    storeBundle.mockResolvedValue({ key: 'stored-bundle-key' })
    vi.mocked(api.projects.deploy).mockResolvedValue({ data: { project: {} as any, diff: [] } })
    declareProject()
  })

  afterEach(() => {
    Session.reset()
  })

  it('asks with the deletions the dry run found, without a plan', async () => {
    vi.mocked(api.projects.deploy).mockResolvedValue({
      data: { project: {} as any, diff: [{ type: 'check', logicalId: 'gone', physicalId: 7, action: 'DELETE' }] },
    })
    const ctx = createCommandContext({ plan: false })

    await Deploy.prototype.run.call(ctx as any)

    expect(api.projects.preview).not.toHaveBeenCalled()
    expect(ctx.style.actionStart).not.toHaveBeenCalledWith('Checking what would change')
    const printed = ctx.loggedToStderr.join('\n')
    expect(printed).not.toContain('Deploy preview')
    expect(printed).toContain('  - Deploy project "My Project" to account "Test Account"')
    expect(printed).toContain('  - Permanently delete Check: gone, losing its run history')
    expect(vi.mocked(prompts).mock.calls[0][0]).toMatchObject({ message: 'Proceed?' })

    // The dry run that found the deletion, then the confirmed deploy, neither
    // pinned to a token.
    expect(api.projects.deploy).toHaveBeenCalledTimes(2)
    expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ dryRun: true })
    const confirmed = vi.mocked(api.projects.deploy).mock.calls[1][1]
    expect(confirmed?.dryRun).toBeFalsy()
    expect(confirmed?.planToken).toBeUndefined()
    // The code bundle went up after the answer, not before the question.
    expect(storeBundle).toHaveBeenCalledOnce()
    expect(storeBundle.mock.invocationCallOrder[0]).toBeGreaterThan(vi.mocked(prompts).mock.invocationCallOrder[0])
  })

  it('uploads nothing when the answer is no', async () => {
    vi.mocked(api.projects.deploy).mockResolvedValue({
      data: { project: {} as any, diff: [{ type: 'check', logicalId: 'gone', physicalId: 7, action: 'DELETE' }] },
    })
    vi.mocked(prompts).mockResolvedValueOnce({ confirm: false })
    const ctx = createCommandContext({ plan: false })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_')

    expect(api.projects.deploy).toHaveBeenCalledOnce()
    expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ dryRun: true })
    expect(storeBundle).not.toHaveBeenCalled()
  })

  it('deploys straight away with --force', async () => {
    const ctx = createCommandContext({ plan: false, force: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(api.projects.preview).not.toHaveBeenCalled()
    expect(prompts).not.toHaveBeenCalled()
    expect(api.projects.deploy).toHaveBeenCalledOnce()
    expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ planToken: undefined })
  })

  it('sends the older payload once when the API rejects the full one, and says so', async () => {
    vi.mocked(getGitRepoRoot).mockReturnValue(repoRoot)
    declareProjectIn(repoRoot)
    vi.mocked(api.projects.deploy)
      .mockRejectedValueOnce(new ValidationError({ statusCode: 400, error: 'Bad Request', message: '"sourceFile" is not allowed' }))
      .mockResolvedValueOnce({ data: { project: {} as any, diff: [] } })
    const ctx = createCommandContext({ plan: false, force: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(api.projects.deploy).toHaveBeenCalledTimes(2)
    const [first] = vi.mocked(api.projects.deploy).mock.calls[0]
    const [second] = vi.mocked(api.projects.deploy).mock.calls[1]
    expect(first.resources[0]).toHaveProperty('sourceFile')
    expect(second.resources[0]).not.toHaveProperty('sourceFile')
    expect(ctx.style.longWarning).toHaveBeenCalledWith(
      expect.stringContaining('does not know the fields the preview endpoint added'),
      expect.any(String),
    )
  })

  it('sends the older payload to an API that refuses constructVariable first and a field of the preview era next', async () => {
    vi.mocked(getGitRepoRoot).mockReturnValue(repoRoot)
    declareProjectIn(repoRoot)
    Session.constructExports.push({
      type: 'alert-channel', logicalId: 'ops', filePath: path.join(repoRoot, 'src', 'alerts.ts'), exportName: 'ops',
    })
    vi.mocked(api.projects.deploy)
      .mockRejectedValueOnce(new ValidationError({
        statusCode: 400, error: 'Bad Request', message: '"resources[0].constructVariable" is not allowed',
      }))
      .mockRejectedValueOnce(new ValidationError({
        statusCode: 400, error: 'Bad Request', message: '"resources[0].sourceFile" is not allowed',
      }))
      .mockResolvedValueOnce({ data: { project: {} as any, diff: [] } })
    const ctx = createCommandContext({ plan: false, force: true })

    await Deploy.prototype.run.call(ctx as any)

    const sent = vi.mocked(api.projects.deploy).mock.calls.map(([payload]) => payload.resources[0])
    expect(sent).toHaveLength(3)
    expect(sent[0]).toMatchObject({ constructVariable: { name: 'ops', file: 'src/alerts.ts', kind: 'named' } })
    expect(sent[1]).not.toHaveProperty('constructVariable')
    expect(sent[1]).toHaveProperty('sourceFile')
    expect(sent[2]).not.toHaveProperty('constructVariable')
    expect(sent[2]).not.toHaveProperty('sourceFile')
    expect(ctx.style.longWarning).toHaveBeenCalledWith(
      expect.stringContaining('does not know the fields the preview endpoint added'),
      expect.any(String),
    )
  })

  it('treats a raw 400 naming such a field the same way, and surfaces the first refusal when both fail', async () => {
    vi.mocked(getGitRepoRoot).mockReturnValue(repoRoot)
    declareProjectIn(repoRoot)
    const first = Object.assign(
      new Error('"resources[0].sourceFile" is not allowed'),
      { response: { status: 400, data: { message: '"resources[0].sourceFile" is not allowed' } } },
    )
    const second = new ValidationError({ statusCode: 400, error: 'Bad Request', message: 'something else' })
    vi.mocked(api.projects.deploy).mockRejectedValueOnce(first).mockRejectedValueOnce(second)
    const ctx = createCommandContext({ plan: false, force: true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(api.projects.deploy).toHaveBeenCalledTimes(2)
    expect(vi.mocked(api.projects.deploy).mock.calls[1][0].resources[0]).not.toHaveProperty('sourceFile')
    expect(ctx.style.longError).toHaveBeenCalledWith(expect.any(String), first)
    expect(ctx.style.longWarning).not.toHaveBeenCalled()
  })

  it('does not retry a refusal that is not about an unknown field', async () => {
    vi.mocked(getGitRepoRoot).mockReturnValue(repoRoot)
    declareProjectIn(repoRoot)
    for (const message of ['"frequency" must be a number', '"resources[0].sourceFile" must be a string']) {
      vi.mocked(api.projects.deploy).mockClear()
      vi.mocked(api.projects.deploy)
        .mockRejectedValue(new ValidationError({ statusCode: 400, error: 'Bad Request', message }))
      const ctx = createCommandContext({ plan: false, force: true })

      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

      expect(api.projects.deploy).toHaveBeenCalledOnce()
    }
  })

  it('keeps a second failure that is not a refusal, and retries a plan-less run without the flag', async () => {
    vi.mocked(getGitRepoRoot).mockReturnValue(repoRoot)
    declareProjectIn(repoRoot)
    const refusal = new ValidationError({ statusCode: 400, error: 'Bad Request', message: '"sourceFile" is not allowed' })
    const conflict = new ConflictError({ statusCode: 409, error: 'Conflict', message: 'in progress' })
    vi.mocked(api.projects.deploy).mockRejectedValueOnce(refusal).mockRejectedValueOnce(conflict)
    const ctx = createCommandContext({ plan: false, force: true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')
    expect(api.projects.deploy).toHaveBeenCalledTimes(2)
    expect(ctx.style.longError).toHaveBeenCalledWith(expect.stringContaining('in progress'), expect.anything())

    // A preview that failed for a reason other than a missing endpoint leaves
    // the run equally unsure of the API, so it gets the same retry.
    vi.mocked(api.projects.deploy).mockClear()
    vi.mocked(api.projects.preview).mockRejectedValue(new Error('gateway timeout'))
    vi.mocked(api.projects.deploy)
      .mockRejectedValueOnce(refusal)
      .mockResolvedValueOnce({ data: { project: {} as any, diff: [] } })
    const unplanned = createCommandContext({ force: true })
    await Deploy.prototype.run.call(unplanned as any)
    expect(api.projects.deploy).toHaveBeenCalledTimes(2)
    expect(unplanned.style.longWarning).toHaveBeenCalledWith(
      expect.stringContaining('does not know the fields the preview endpoint added'),
      expect.any(String),
    )
  })

  it('warns after the deploy, not before a prompt, when the dry run already fell back', async () => {
    vi.mocked(getGitRepoRoot).mockReturnValue(repoRoot)
    declareProjectIn(repoRoot)
    vi.mocked(api.projects.deploy)
      .mockRejectedValueOnce(new ValidationError({ statusCode: 400, error: 'Bad Request', message: '"sourceFile" is not allowed' }))
      .mockResolvedValue({ data: { project: {} as any, diff: [] } })
    const ctx = createCommandContext({ plan: false })

    await Deploy.prototype.run.call(ctx as any)

    // Dry run, its retry, then the confirmed deploy already in the older form.
    expect(api.projects.deploy).toHaveBeenCalledTimes(3)
    expect(vi.mocked(api.projects.deploy).mock.calls[2][0].resources[0]).not.toHaveProperty('sourceFile')
    expect(ctx.style.longWarning).toHaveBeenCalledOnce()
    expect(vi.mocked(ctx.style.longWarning).mock.invocationCallOrder[0])
      .toBeGreaterThan(vi.mocked(prompts).mock.invocationCallOrder[0])
  })

  it('does not retry a planned deploy', async () => {
    planResolves()
    vi.mocked(api.projects.deploy)
      .mockRejectedValue(new ValidationError({ statusCode: 400, error: 'Bad Request', message: '"sourceFile" is not allowed' }))
    const ctx = createCommandContext({ force: true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(api.projects.deploy).toHaveBeenCalledOnce()
  })

  it('is off only when --no-plan says so', async () => {
    const parse = async (argv: string[]) =>
      (await Parser.parse(argv, { flags: Deploy.flags, strict: true })).flags.plan

    expect(await parse([])).toBe(true)
    expect(await parse(['--no-plan'])).toBe(false)
    expect(await parse(['--plan'])).toBe(true)
  })

  it('echoes --no-plan in the command that confirms it', async () => {
    vi.mocked(detectCliMode).mockReturnValue('agent')
    const ctx = createCommandContext({ plan: false })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')

    const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
    expect(output.confirmCommand).toBe('npx checkly deploy --no-plan --force')
    expect(output).not.toHaveProperty('preview')
  })

  it('sends no plan to the deploy, which then writes every resource', async () => {
    const ctx = createCommandContext({ plan: false, force: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ plan: false })
  })

  it('refuses what only a plan can deliver, before doing anything', async () => {
    for (const [flags, named] of [
      [{ 'plan-token': PLAN_TOKEN }, '--plan-token'],
      [{ 'prune-unmanaged-relations': true }, '--prune-unmanaged-relations'],
      [{ 'fail-on-drift': true }, '--fail-on-drift'],
    ] as const) {
      vi.mocked(parseProject).mockClear()
      const ctx = createCommandContext({ plan: false, force: true, ...flags })

      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_2')

      expect(ctx.style.longError).toHaveBeenCalledWith(
        `${named} applies to a planned deploy only.`,
        `Re-run without --no-plan, or without ${named}.`,
      )
      expect(parseProject).not.toHaveBeenCalled()
      expect(api.projects.preview).not.toHaveBeenCalled()
      expect(api.projects.deploy).not.toHaveBeenCalled()
    }
  })
})

describe('deploy with --fail-on-drift', () => {
  const DRIFTED: DiffEntry = {
    ...CHANGED,
    changes: [{ path: '/config/address', origin: 'remote', before: 'ops@example.com', after: 'oncall@example.com' }],
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(detectCliMode).mockReturnValue('agent')
    storeBundle.mockResolvedValue({ key: 'stored-bundle-key' })
    vi.mocked(api.projects.deploy).mockResolvedValue({ data: { project: {} as any, diff: [] } })
    declareProject()
  })

  afterEach(() => {
    Session.reset()
  })

  it('deploys nothing and uploads nothing when the plan would overwrite a change made in Checkly', async () => {
    planResolves([DRIFTED])
    const ctx = createCommandContext({ 'force': true, 'fail-on-drift': true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(api.projects.deploy).not.toHaveBeenCalled()
    expect(storeBundle).not.toHaveBeenCalled()
    expect(ctx.style.longError).toHaveBeenCalledWith(
      'This deploy would overwrite changes made in Checkly to 1 resource, so nothing was deployed.',
      expect.stringContaining('- AlertChannel: ops was changed in Checkly (/config/address); '
        + 'this deploy would overwrite it'),
    )
    // The way to keep the changes is named, as the command that pulls them.
    expect(vi.mocked(ctx.style.longError).mock.calls[0][1]).toContain(
      'To keep these changes, run `npx checkly pull`, which shows them and can add many of them to your code. '
      + 'To discard them, deploy with --no-fail-on-drift.')
  })

  it('deploys a plan of code changes as usual', async () => {
    planResolves([CHANGED, DELETED])
    const ctx = createCommandContext({ 'force': true, 'fail-on-drift': true })

    await Deploy.prototype.run.call(ctx as any)

    expect(api.projects.deploy).toHaveBeenCalledOnce()
    expect(ctx.style.longError).not.toHaveBeenCalled()
    expect(ctx.style.longWarning).not.toHaveBeenCalled()
  })

  it('overwrites a change made in Checkly without the flag', async () => {
    planResolves([DRIFTED])
    const ctx = createCommandContext({ force: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(api.projects.deploy).toHaveBeenCalledOnce()
  })

  it('prints the plan under --preview, then fails', async () => {
    planResolves([DRIFTED])
    const ctx = createCommandContext({ 'preview': true, 'fail-on-drift': true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    const printed = ctx.logged.join('\n')
    expect(printed).toContain('Deploy preview · My Project → account Test Account')
    // The plan cannot be deployed under this flag, so its token is not offered.
    expect(printed).not.toContain('--plan-token')
    expect(ctx.style.longError).toHaveBeenCalledWith(
      'This deploy would overwrite changes made in Checkly to 1 resource.',
      expect.any(String),
    )
  })

  it('leaves --dry-run its envelope, which reports the changes made in Checkly', async () => {
    planResolves([DRIFTED])
    const ctx = createCommandContext({ 'dry-run': true, 'fail-on-drift': true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

    const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
    expect(output.status).toBe('dry_run')
    expect(output.preview.diff[0].changes[0]).toMatchObject({ path: '/config/address', origin: 'remote' })
    expect(ctx.style.longError).not.toHaveBeenCalled()
  })

  it('warns that resources without a baseline could not be checked, and deploys them', async () => {
    planResolves([{ ...CHANGED, basis: 'live' }])
    const ctx = createCommandContext({ 'force': true, 'fail-on-drift': true })

    await Deploy.prototype.run.call(ctx as any)

    expect(api.projects.deploy).toHaveBeenCalledOnce()
    expect(ctx.style.longWarning).toHaveBeenCalledWith(
      '1 resource could not be checked for changes made in Checkly.',
      expect.any(String),
    )
  })

  it('checks the plan again when it went stale, and deploys nothing if that one would overwrite a change', async () => {
    vi.mocked(api.projects.preview)
      .mockResolvedValueOnce({ planToken: PLAN_TOKEN, diff: [CHANGED] })
      .mockResolvedValueOnce({ planToken: 'v1.BBBBBBBBBBBBBBBBBBBBBB', diff: [DRIFTED] })
    vi.mocked(api.projects.deploy)
      .mockRejectedValueOnce(new ProjectPlanStaleError('The project changed since the preview.', []))
    const ctx = createCommandContext({ 'force': true, 'fail-on-drift': true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(api.projects.preview).toHaveBeenCalledTimes(2)
    expect(api.projects.deploy).toHaveBeenCalledOnce()
    expect(ctx.style.longError).toHaveBeenCalledWith(
      expect.stringContaining('Your Checkly account changed while this deploy was being prepared'),
      expect.stringContaining('- AlertChannel: ops was changed in Checkly'),
    )
  })

  it.each([
    ['an API without the preview endpoint', new ProjectPreviewNotSupportedError(), 'cannot detect changes'],
    ['plans switched off', new ProjectPlanDisabledError(), 'switched off'],
    ['a preview that failed', new Error('Could not read resource check:api-check'), 'Could not check'],
  ])('deploys nothing without a plan to check, as with %s', async (_, error, message) => {
    vi.mocked(api.projects.preview).mockRejectedValue(error)
    const ctx = createCommandContext({ 'force': true, 'fail-on-drift': true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(api.projects.deploy).not.toHaveBeenCalled()
    expect(ctx.style.longError).toHaveBeenCalledWith(expect.stringContaining(message), expect.any(String))
  })
})

describe('deploy of a private location the code does not declare', () => {
  /** The check `chk`, unchanged but for the private location `pl-1` assigned to it in Checkly. */
  const owner: DiffEntry = {
    type: 'check',
    logicalId: 'chk',
    physicalId: 'c1',
    action: 'UNCHANGED',
    changes: [{ path: '/privateLocations/k1', origin: 'unmanaged', before: { privateLocation: { $id: 'pl-1' } } }],
    before: { privateLocationAssignments: [{ id: 'pa1', privateLocationId: 'pl-1', checkId: 'c1' }] },
  }
  /** The entry of that assignment, which a Checkly API that removes such locations adds to the plan. */
  const pruned: DiffEntry = {
    type: 'private-location-check-assignment',
    logicalId: 'unmanaged:pa1',
    physicalId: 'pa1',
    action: 'DELETE',
    origin: 'unmanaged',
    foldedInto: { type: 'check', logicalId: 'chk' },
  }
  const stranded = [{ type: 'check', logicalId: 'chk', privateLocations: ['basement'] }]

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(detectCliMode).mockReturnValue('agent')
    storeBundle.mockResolvedValue({ key: 'stored-bundle-key' })
    vi.mocked(api.projects.deploy).mockResolvedValue({ data: { project: {} as any, diff: [] } })
    declareProject()
  })

  afterEach(() => {
    Session.reset()
  })

  it('says it removes the location, without --prune-unmanaged-relations', async () => {
    planResolves([owner, pruned])
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')

    const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
    expect(output.changes.join('\n')).not.toContain('Remove the private locations that are assigned')
    expect(output.changes).toContain('Remove the private location pl-1, which is not in the code, from Check: chk')
    expect(output.changes.join('\n')).not.toContain('prune-unmanaged-relations')
    expect(output.changes.join('\n')).not.toContain('Keep the')
  })

  it('says it keeps a private location the plan does not prune, without naming --prune-unmanaged-relations', async () => {
    // An API that does not remove such locations: no pruned entry.
    planResolves([CHANGED, owner])
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')

    const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
    expect(output.changes).toContain('Keep the private location assignments that exist in Checkly only. '
      + 'Run `npx checkly pull` to add them to your code')
    expect(output.changes.join('\n')).not.toContain('prune-unmanaged-relations')

    vi.mocked(detectCliMode).mockReturnValue('interactive')
    vi.mocked(prompts).mockResolvedValue({ confirm: true })
    const terminal = createCommandContext()
    await Deploy.prototype.run.call(terminal as any)
    expect(terminal.loggedToStderr.join('\n')).toContain('\n  - Keep the private location assignments marked ! that '
      + 'exist in Checkly only. Run `npx checkly pull` to add them to your code')
  })

  it('says under "This will:" what --prune-unmanaged-relations deletes, and shows the location removed in the plan', async () => {
    vi.mocked(detectCliMode).mockReturnValue('interactive')
    vi.mocked(prompts).mockResolvedValue({ confirm: true })
    planResolves([owner, pruned])
    const ctx = createCommandContext({ 'prune-unmanaged-relations': true })

    await Deploy.prototype.run.call(ctx as any)

    const printed = ctx.loggedToStderr.join('\n')
    expect(printed).toContain('This will:\n')
    // The plan shows the location removed; no option line restates it.
    expect(printed).not.toContain('Remove the private locations that are assigned')
    expect(printed).toContain('\n  - Delete the alert channel subscriptions on this project\'s checks and groups that '
      + 'the project does not manage')
    expect(printed).toContain('private location assignment on Check chk not in the code, removed by this deploy')
    expect(api.projects.deploy).toHaveBeenCalledOnce()
  })

  it.each([
    ['without --prune-unmanaged-relations', {}],
    ['with --prune-unmanaged-relations, which concerns alert channel subscriptions only', { 'prune-unmanaged-relations': true }],
  ])('counts the removal as drift under --fail-on-drift, %s', async (_, flags) => {
    planResolves([owner, pruned])
    const ctx = createCommandContext({ 'force': true, 'fail-on-drift': true, ...flags })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(api.projects.deploy).not.toHaveBeenCalled()
    expect(ctx.style.longError).toHaveBeenCalledWith(
      'This deploy would overwrite changes made in Checkly to 1 resource, so nothing was deployed.',
      expect.stringContaining('- Check: chk was changed in Checkly (/privateLocations); this deploy would overwrite it'),
    )
  })

  it('prints the refusal of an asynchronous deployment that Checkly fails, every line of it', async () => {
    // A deploy Checkly refuses after planning it itself: the deployment ends
    // FAILED, and its error message is printed as Checkly wrote it.
    planResolves([owner, pruned])
    const message = [
      'Deploying would leave 1 check with no location. The private locations below are assigned in Checkly but not '
      + 'in your code, so the deploy removes them, and a check with no location runs from Checkly\'s default public '
      + 'location:',
      '- check \'chk\': private location \'basement\'',
      'Add each private location to its check or group in your code, or give the check a location.',
    ].join('\n')
    vi.mocked(api.projects.deploy).mockRejectedValue(new ProjectDeployFailedError(message))
    const ctx = createCommandContext({ force: true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    const [title, error] = vi.mocked(ctx.style.longError).mock.calls[0]
    expect(title).toBe('Your project could not be deployed.')
    expect((error as Error).message).toBe(message)
  })

  describe('that would leave a check with no location', () => {
    function strandedPlan () {
      vi.mocked(api.projects.preview).mockResolvedValue({ planToken: PLAN_TOKEN, diff: [owner, pruned], stranded })
    }
    const TITLE = 'Removing the private locations that are not in the code would leave 1 check with no location. '
      + 'Nothing was deployed.'

    it('is named by the preview, which deploys nothing and offers no token', async () => {
      strandedPlan()
      const ctx = createCommandContext({ preview: true })

      await Deploy.prototype.run.call(ctx as any)

      const printed = ctx.logged.join('\n')
      expect(printed).toContain('Removing the private locations that are not in the code would leave 1 check with no '
        + 'location.\n  - Check chk would lose private location \'basement\'\n')
      expect(printed).not.toContain('--plan-token')
      expect(ctx.exit).not.toHaveBeenCalled()
      expect(api.projects.deploy).not.toHaveBeenCalled()
    })

    it.each([
      ['an agent', {}, 'agent' as const],
      ['a forced run', { force: true }, 'interactive' as const],
    ])('is refused for %s, before anything is asked or uploaded', async (_, flags, mode) => {
      vi.mocked(detectCliMode).mockReturnValue(mode)
      strandedPlan()
      const ctx = createCommandContext(flags)

      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

      expect(ctx.style.longError).toHaveBeenCalledWith(TITLE, [
        '- Check chk would lose private location \'basement\'',
        '',
        'A check with no location would run from Checkly\'s default public location, so Checkly refuses such a '
        + 'deploy. To keep the private locations, run `npx checkly pull`, which adds them to your code. '
        + 'Or give each check a location in your code.',
      ].join('\n'))
      expect(ctx.logged.join('\n')).not.toContain('"status"')
      expect(prompts).not.toHaveBeenCalled()
      expect(storeBundle).not.toHaveBeenCalled()
      expect(api.projects.deploy).not.toHaveBeenCalled()
    })

    it('is reported in the dry run\'s envelope, which exits as a dry run does', async () => {
      strandedPlan()
      const ctx = createCommandContext({ 'dry-run': true })

      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

      const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
      expect(output.status).toBe('dry_run')
      expect(output.preview.stranded).toEqual(stranded)
      expect(output.preview.planToken).toBe(PLAN_TOKEN)
      expect(api.projects.deploy).not.toHaveBeenCalled()
    })

    it('is refused in a terminal without asking when the code cannot take the location', async () => {
      // The check is not in the project, so there is nothing to write it into.
      vi.mocked(detectCliMode).mockReturnValue('interactive')
      strandedPlan()
      const ctx = createCommandContext()

      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

      expect(ctx.style.longError).toHaveBeenCalledWith(TITLE, expect.any(String))
      expect(prompts).not.toHaveBeenCalled()
      expect(api.projects.deploy).not.toHaveBeenCalled()
    })

    it('is refused when the plan made again after a stale one would leave a check with no location', async () => {
      vi.mocked(api.projects.preview)
        .mockResolvedValueOnce({ planToken: PLAN_TOKEN, diff: [CHANGED] })
        .mockResolvedValueOnce({ planToken: 'v1.BBBBBBBBBBBBBBBBBBBBBB', diff: [owner, pruned], stranded })
      vi.mocked(api.projects.deploy)
        .mockRejectedValueOnce(new ProjectPlanStaleError('The project changed since the preview.', []))
      const ctx = createCommandContext({ force: true })

      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

      expect(api.projects.preview).toHaveBeenCalledTimes(2)
      expect(api.projects.deploy).toHaveBeenCalledOnce()
      expect(ctx.style.longError).toHaveBeenCalledWith(TITLE, expect.stringContaining('- Check chk would lose'))
    })
  })
})

describe('deploy confirmCommand', () => {
  it('echoes only the flags the user typed', async () => {
    expect(await confirmCommandFor([])).toBe('npx checkly deploy --force')
    expect(await confirmCommandFor(['--preserve-resources'])).toBe('npx checkly deploy --preserve-resources --force')
  })

  it('keeps an explicit --no-<flag> for flags that allow it', async () => {
    expect(await confirmCommandFor(['--no-schedule-on-deploy']))
      .toBe('npx checkly deploy --no-schedule-on-deploy --force')
  })

  it('keeps an explicit --schedule-on-deploy, which is off by default', async () => {
    expect(await confirmCommandFor(['--schedule-on-deploy']))
      .toBe('npx checkly deploy --schedule-on-deploy --force')
  })

  it('generates a command oclif can parse back', async () => {
    const argvs = [
      [],
      ['--preserve-resources'],
      ['--no-schedule-on-deploy'],
      ['--schedule-on-deploy'],
      ['--schedule-on-deploy', '--schedule-on-deploy-scope', 'all'],
      ['--schedule-on-deploy', '--schedule-on-deploy-threshold', '20'],
      ['--schedule-on-deploy', '--schedule-on-deploy-min-frequency', '0'],
      ['--verbose'],
      ['--plan'],
      ['--no-plan'],
      ['--plan', '--prune-unmanaged-relations'],
      ['--plan', '--plan-token', PLAN_TOKEN],
    ]
    for (const argv of argvs) {
      const confirmCommand = await confirmCommandFor(argv)
      await expect(
        Parser.parse(flagArgv(confirmCommand), { flags: Deploy.flags, strict: true }),
        `confirmCommand for "checkly deploy ${argv.join(' ')}" must be runnable: ${confirmCommand}`,
      ).resolves.toBeDefined()
    }
  })
})

describe('deploy write-back from a terminal', () => {
  const SOURCE = `import { ApiCheck } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },
})
`
  const remoteEdit: DiffEntry = {
    type: 'check',
    logicalId: 'api',
    physicalId: 'a1',
    action: 'UPDATE',
    changes: [
      { path: '/name', origin: 'remote', before: 'API', after: 'API renamed' },
      { path: '/frequency', origin: 'remote', before: 10, after: 5 },
    ],
    before: { id: 'a1', checkType: 'API', name: 'API renamed', frequency: 5, request: { url: 'https://example.com', method: 'GET' } },
    redactions: [],
  }
  let dir: string

  /** The project with an API check declared in a real file, so the write-back has something to edit. */
  async function declareProjectWithFile () {
    Session.reset()
    Session.workspace = Ok({} as any)
    const project = new Project('my-project', { name: 'My Project' })
    Session.project = project
    const file = path.join(dir, 'api.check.ts')
    await fs.writeFile(file, SOURCE, 'utf8')
    Session.checkFileAbsolutePath = file
    new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    Session.checkFileAbsolutePath = undefined
    vi.mocked(parseProject).mockResolvedValue(project)
  }

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.mocked(detectCliMode).mockReturnValue('interactive')
    storeBundle.mockResolvedValue({ key: 'stored-bundle-key' })
    vi.mocked(api.projects.deploy).mockResolvedValue({ data: { project: {} as any, diff: [] } })
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'deploy-write-back-')))
    await declareProjectWithFile()
  })

  afterEach(async () => {
    Session.reset()
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('offers to update the code when a resource was edited in Checkly, and does so instead of deploying', async () => {
    planResolves([remoteEdit])
    chooseWriteBack()
    const spy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    const ctx = createCommandContext()

    try {
      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')
    } finally {
      spy.mockRestore()
    }

    expect(vi.mocked(prompts).mock.calls[0][0]).toMatchObject({
      type: 'select',
      choices: [
        { value: 'apply' },
        { title: 'Update my code with the changes made in Checkly (deploys nothing)', value: 'alternative:0' },
        { value: 'cancel' },
      ],
    })
    expect(await fs.readFile(path.join(dir, 'api.check.ts'), 'utf8')).toBe(`import { ApiCheck, Frequency } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API renamed',
  request: { url: 'https://example.com', method: 'GET' },
  frequency: Frequency.EVERY_5M,
})
`)
    // Asked again under the code diff, which goes to stderr with the question.
    expect(vi.mocked(prompts).mock.calls[1][0]).toMatchObject({
      type: 'confirm',
      message: 'Write these changes to your code?',
    })
    const asked = ctx.loggedToStderr.join('\n')
    // The construct's source as it is against as the update leaves it, under
    // the header the plan gave the resource. A property the code does not set
    // is added the way `checkly import` spells it, and the helper it needs is
    // imported, which the file's import lines show first.
    expect(asked).toContain('Code update preview · My Project ← account Test Account\n\n2 properties in 1 file to update\n')
    expect(asked).toContain('replaced or removed by this update')
    expect(asked).toContain([
      '~ ApiCheck api  api.check.ts',
      '  - import { ApiCheck } from \'checkly/constructs\'',
      '  + import { ApiCheck, Frequency } from \'checkly/constructs\'',
      '    ⋯',
      '    new ApiCheck(\'api\', {',
      '  -   name: \'API\',',
      '  +   name: \'API renamed\',',
      '      request: { url: \'https://example.com\', method: \'GET\' },',
      '  +   frequency: Frequency.EVERY_5M,',
      '    })',
      '',
    ].join('\n'))
    expect(ctx.logged.join('\n')).toContain('Updated 2 properties in 1 file. Nothing was deployed.')
    expect(ctx.loggedToStderr).toContain('Review with `git diff`, then run `npx checkly deploy` again.')
    expect(storeBundle).not.toHaveBeenCalled()
    expect(api.projects.deploy).not.toHaveBeenCalled()
  })

  it('does not offer the choice when no remote change could be written', async () => {
    planResolves([{
      ...remoteEdit,
      changes: [
        { path: '/script', origin: 'remote', before: 'a', after: 'b' },
        // A check moved to the global alert policy has nothing to write either.
        { path: '/useGlobalAlertSettings', origin: 'remote', before: false, after: true },
      ],
      before: { ...remoteEdit.before, useGlobalAlertSettings: true },
    }])
    vi.mocked(prompts).mockResolvedValue({ confirm: false })
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

    expect(vi.mocked(prompts).mock.calls[0][0]).toMatchObject({ type: 'confirm' })
    expect(await fs.readFile(path.join(dir, 'api.check.ts'), 'utf8')).toBe(SOURCE)
    expect(api.projects.deploy).not.toHaveBeenCalled()
  })

  it('does not offer the choice for a change the table refuses, or for a secret', async () => {
    planResolves([
      {
        ...CHANGED,
        redactions: [],
        changes: [{ path: '/type', origin: 'remote', before: 'EMAIL', after: 'SLACK' }],
      },
      {
        ...remoteEdit,
        changes: [{ path: '/environmentVariables', origin: 'remote', secret: true, after: [{ key: 'K', value: { $masked: 'changed' } }] }],
      },
    ])
    vi.mocked(prompts).mockResolvedValue({ confirm: false })
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

    expect(vi.mocked(prompts).mock.calls[0][0]).toMatchObject({ type: 'confirm' })
  })

  it('writes nothing when the user declines the code diff', async () => {
    planResolves([remoteEdit])
    chooseWriteBack(false)
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

    expect(ctx.loggedToStderr.join('\n')).toContain('2 properties in 1 file to update')
    expect(applyWriteBack).not.toHaveBeenCalled()
    expect(await fs.readFile(path.join(dir, 'api.check.ts'), 'utf8')).toBe(SOURCE)
    expect(ctx.logged.join('\n')).toContain('Nothing was changed. Nothing was deployed.')
    expect(api.projects.deploy).not.toHaveBeenCalled()
  })

  it('lists what it could not update and changes nothing when nothing applies after all', async () => {
    // A writable path that turns out unwritable only once the file is read.
    await fs.writeFile(path.join(dir, 'api.check.ts'), SOURCE.replace('name: \'API\'', 'name: title'), 'utf8')
    planResolves([{ ...remoteEdit, changes: [remoteEdit.changes![0]] }])
    chooseWriteBack()
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

    const printed = ctx.logged.join('\n')
    expect(printed).toContain('Not updated · edit these by hand\n\n! ApiCheck api  ')
    expect(printed).toContain('\n    name  name is the variable title, not a plain literal\n')
    expect(printed).toContain('Nothing in the code could be updated automatically, so nothing was changed.')
    expect(applyWriteBack).not.toHaveBeenCalled()
    expect(api.projects.deploy).not.toHaveBeenCalled()
  })

  it('reports a write that fails as an error, after listing nothing as updated', async () => {
    planResolves([remoteEdit])
    chooseWriteBack()
    vi.mocked(applyWriteBack).mockRejectedValueOnce(new Error('Could not write api.check.ts: EACCES. No file was changed.'))
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(ctx.style.longError).toHaveBeenCalledWith(
      'Could not update your code.',
      'Could not write api.check.ts: EACCES. No file was changed.',
      { cause: expect.objectContaining({ message: 'Could not write api.check.ts: EACCES. No file was changed.' }) },
    )
    expect(ctx.logged.join('\n')).not.toContain('Updated')
    expect(api.projects.deploy).not.toHaveBeenCalled()
  })

  // A setting changed in Checkly that this tool does not write.
  const withRefusedChange: DiffEntry = {
    ...remoteEdit,
    changes: [...remoteEdit.changes!, { path: '/runParallel', origin: 'remote', before: false, after: true }],
  }

  it('writes a group Checkly moved the check to, importing the file that exports it', async () => {
    const groups = path.join(dir, 'groups.ts')
    await fs.writeFile(groups, `import { CheckGroupV2 } from 'checkly/constructs'

export const backendGroup = new CheckGroupV2('backend', { name: 'Backend' })
`, 'utf8')
    Session.checkFileAbsolutePath = groups
    new CheckGroupV2('backend', { name: 'Backend' })
    Session.checkFileAbsolutePath = undefined
    planResolves([
      {
        ...remoteEdit,
        changes: [{ path: '/groupId', origin: 'remote', before: { $id: '7' }, after: { $ref: 'backend' } }],
        before: { ...remoteEdit.before as object, groupId: 42 },
      },
      { type: 'check-group', logicalId: 'backend', physicalId: 42, action: 'UNCHANGED', changes: [] },
    ])
    chooseWriteBack()
    const spy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    const ctx = createCommandContext()

    try {
      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')
    } finally {
      spy.mockRestore()
    }

    expect(await fs.readFile(path.join(dir, 'api.check.ts'), 'utf8')).toBe(`import { ApiCheck } from 'checkly/constructs'
import { backendGroup } from './groups'

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },
  group: backendGroup,
})
`)
    const printed = ctx.loggedToStderr.join('\n')
    expect(printed).toContain('1 property in 1 file to update')
    expect(printed).toContain('  +   group: backendGroup,')
    expect(printed).toContain([
      '    import { ApiCheck } from \'checkly/constructs\'',
      '  + import { backendGroup } from \'./groups\'',
    ].join('\n'))
    expect(api.projects.deploy).not.toHaveBeenCalled()
  })

  it('lists what it could not update under what it updated', async () => {
    planResolves([withRefusedChange])
    chooseWriteBack()
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

    // Both before the question, the diff first.
    const asked = ctx.loggedToStderr.join('\n')
    const updating = asked.indexOf('2 properties in 1 file to update')
    const notUpdated = asked.indexOf('Not updated · edit these by hand')
    expect(updating).toBeGreaterThan(-1)
    expect(notUpdated).toBeGreaterThan(updating)
    expect(asked).toContain('\n    runParallel  not a property this tool can update\n')
    expect(ctx.logged.join('\n')).toContain('Updated 2 properties in 1 file. Nothing was deployed.')
  })

  it('lists what has to be edited by hand once when the write fails', async () => {
    planResolves([withRefusedChange])
    chooseWriteBack()
    vi.mocked(applyWriteBack).mockRejectedValueOnce(new Error('Could not write api.check.ts: EACCES. No file was changed.'))
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    // Listed once, above the question, and the error report on stderr.
    const printed = ctx.loggedToStderr.join('\n')
    expect(printed.split('Not updated · edit these by hand')).toHaveLength(2)
    expect(printed).toContain('Nothing was deployed.')
    expect(ctx.logged.join('\n')).not.toContain('Nothing was deployed.')
    expect(ctx.logged.join('\n')).not.toContain('Updated')
  })

  it('asks the plain yes/no question when nothing was edited in Checkly', async () => {
    planResolves([{ ...CHANGED, redactions: [] }])
    vi.mocked(prompts).mockResolvedValue({ confirm: true })
    const ctx = createCommandContext()

    await Deploy.prototype.run.call(ctx as any)

    expect(vi.mocked(prompts).mock.calls[0][0]).toMatchObject({ type: 'confirm', message: 'Apply these changes?' })
    expect(api.projects.deploy).toHaveBeenCalledOnce()
  })

  it('applies the plan when the user chooses to', async () => {
    planResolves([remoteEdit])
    vi.mocked(prompts).mockResolvedValue({ action: 'apply' })
    const ctx = createCommandContext()

    await Deploy.prototype.run.call(ctx as any)

    expect(await fs.readFile(path.join(dir, 'api.check.ts'), 'utf8')).toBe(SOURCE)
    expect(api.projects.deploy).toHaveBeenCalledOnce()
  })

  it('never prompts a forced run', async () => {
    planResolves([remoteEdit])
    const ctx = createCommandContext({ force: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(prompts).not.toHaveBeenCalled()
    expect(api.projects.deploy).toHaveBeenCalledOnce()
  })

  it('offers the code update when the plan would leave a check with no location, and makes it instead', async () => {
    const key = setIdentityDigest({ $id: 'pl-1' }).slice(0, 6)
    vi.mocked(api.projects.preview).mockResolvedValue({
      planToken: PLAN_TOKEN,
      diff: [
        {
          ...remoteEdit,
          action: 'UNCHANGED',
          changes: [{ path: `/privateLocations/${key}`, origin: 'unmanaged', before: { privateLocation: { $id: 'pl-1' } } }],
          before: { ...remoteEdit.before, privateLocationAssignments: [{ id: 'pa1', privateLocationId: 'pl-1', checkId: 'a1' }] },
        },
        {
          type: 'private-location-check-assignment',
          logicalId: 'unmanaged:pa1',
          physicalId: 'pa1',
          action: 'DELETE',
          origin: 'unmanaged',
          foldedInto: { type: 'check', logicalId: 'api' },
        },
      ],
      stranded: [{ type: 'check', logicalId: 'api', privateLocations: ['basement'] }],
    })
    // The update, then the question it asks under its code diff.
    const answer = (confirm: boolean) => vi.mocked(prompts).mockImplementation(((question: { type?: string }) =>
      Promise.resolve(question.type === 'select' ? { action: 'update' } : { confirm })) as any)
    answer(true)
    const spy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    const ctx = createCommandContext()

    try {
      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')
    } finally {
      spy.mockRestore()
    }

    expect(ctx.style.longError).toHaveBeenCalledWith(
      expect.stringContaining('would leave 1 check with no location'),
      expect.stringContaining('- ApiCheck api would lose private location \'basement\''),
    )
    // The code update is offered, so the way out names it.
    expect(vi.mocked(ctx.style.longError).mock.calls[0][1]).toContain(
      'run `npx checkly pull`, which adds them to your code, or update your code below. ')
    expect(vi.mocked(prompts).mock.calls[0][0]).toMatchObject({
      type: 'select',
      message: 'Update your code instead?',
      choices: [
        { title: 'Update my code with the changes made in Checkly (deploys nothing)', value: 'update' },
        { title: 'Cancel', value: 'cancel' },
      ],
      initial: 0,
    })
    expect(await fs.readFile(path.join(dir, 'api.check.ts'), 'utf8')).toContain('PrivateLocation.fromId(\'pl-1\')')
    expect(storeBundle).not.toHaveBeenCalled()
    expect(api.projects.deploy).not.toHaveBeenCalled()

    // Cancelled, or the code diff declined, the deploy stays refused.
    vi.mocked(prompts).mockResolvedValue({ action: 'cancel' })
    const cancelled = createCommandContext()
    await expect(Deploy.prototype.run.call(cancelled as any)).rejects.toThrow('EXIT_1')
    answer(false)
    const declined = createCommandContext()
    await expect(Deploy.prototype.run.call(declined as any)).rejects.toThrow('EXIT_1')
    expect(api.projects.deploy).not.toHaveBeenCalled()
  })

  it('refuses without offering the code update when it would not write the location the check would lose', async () => {
    // The check's private locations are a variable, which the update cannot
    // edit, while its name, changed in Checkly, it can.
    const file = path.join(dir, 'api.check.ts')
    const source = `import { ApiCheck } from 'checkly/constructs'

const locations: string[] = []

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },
  privateLocations: locations,
})
`
    await fs.writeFile(file, source, 'utf8')
    const key = setIdentityDigest({ $id: 'pl-1' }).slice(0, 6)
    vi.mocked(api.projects.preview).mockResolvedValue({
      planToken: PLAN_TOKEN,
      diff: [
        {
          ...remoteEdit,
          changes: [
            { path: '/name', origin: 'remote', before: 'API', after: 'API renamed' },
            { path: `/privateLocations/${key}`, origin: 'unmanaged', before: { privateLocation: { $id: 'pl-1' } } },
          ],
          before: { ...remoteEdit.before, privateLocationAssignments: [{ id: 'pa1', privateLocationId: 'pl-1', checkId: 'a1' }] },
        },
        {
          type: 'private-location-check-assignment',
          logicalId: 'unmanaged:pa1',
          physicalId: 'pa1',
          action: 'DELETE',
          origin: 'unmanaged',
          foldedInto: { type: 'check', logicalId: 'api' },
        },
      ],
      stranded: [{ type: 'check', logicalId: 'api', privateLocations: ['basement'] }],
    })
    const spy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
    const ctx = createCommandContext()

    try {
      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')
    } finally {
      spy.mockRestore()
    }

    expect(prompts).not.toHaveBeenCalled()
    const [, body] = vi.mocked(ctx.style.longError).mock.calls[0]
    expect(body).toContain('run `npx checkly pull`, which adds them to your code. ')
    expect(body).not.toContain('update your code below')
    expect(await fs.readFile(file, 'utf8')).toBe(source)
    expect(api.projects.deploy).not.toHaveBeenCalled()
  })

  describe('of a channel added in Checkly to a plan with nothing to apply', () => {
    /** The check, unchanged but for a channel the project does not manage, which Checkly holds as `activated`. */
    const addedInCheckly = (activated = true): DiffEntry => ({
      type: 'check',
      logicalId: 'api',
      physicalId: 'a1',
      action: 'UNCHANGED',
      changes: [{
        path: `/alertChannels/${setIdentityDigest({ $id: '99' }).slice(0, 6)}`,
        origin: 'unmanaged',
        before: { alertChannel: { $id: 99 }, activated },
      }],
    })

    function nothingToApply (diff: DiffEntry[], auxiliary?: AuxiliaryResourceSync[]) {
      vi.mocked(api.projects.preview).mockResolvedValue({ planToken: PLAN_TOKEN, diff, auxiliary })
      vi.mocked(api.projects.deploy).mockResolvedValue({ data: { project: {} as any, diff } })
    }

    it('asks whether to deploy, starting on the deploy, and records the deployment', async () => {
      nothingToApply([addedInCheckly()])
      vi.mocked(prompts).mockResolvedValue({ action: 'apply' })
      const ctx = createCommandContext()

      await Deploy.prototype.run.call(ctx as any)

      expect(vi.mocked(prompts).mock.calls[0][0]).toMatchObject({
        type: 'select',
        message: 'Deploy?',
        choices: [
          { title: 'Yes, deploy (records the deployment, changes nothing in Checkly)', value: 'apply' },
          { title: 'Update my code with the changes made in Checkly (deploys nothing)', value: 'alternative:0' },
          { title: 'Cancel', value: 'cancel' },
        ],
        initial: 0,
      })
      // The plan is the question's context, so it goes to stderr with it.
      const asked = ctx.loggedToStderr.join('\n')
      expect(asked).toContain('      ! alertChannels: AlertChannel.fromId(99)')
      expect(asked).toContain('No changes.')
      expect(await fs.readFile(path.join(dir, 'api.check.ts'), 'utf8')).toBe(SOURCE)
      expect(api.projects.deploy).toHaveBeenCalledOnce()
      expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ plan: true, planToken: PLAN_TOKEN })
      expect(ctx.style.actionStart).toHaveBeenCalledWith('Recording the deployment')
    })

    it('updates the code instead, deploying nothing', async () => {
      nothingToApply([addedInCheckly()], [{ type: 'alert-channel', physicalId: 99, payload: { id: 99, name: 'On-call Slack' } }])
      chooseWriteBack()
      const spy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
      const ctx = createCommandContext()

      try {
        await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')
      } finally {
        spy.mockRestore()
      }

      // The list the code did not set is written one element per line, each
      // `fromId()` named as Checkly names it.
      expect(await fs.readFile(path.join(dir, 'api.check.ts'), 'utf8'))
        .toContain('  alertChannels: [\n    AlertChannel.fromId(99), // On-call Slack\n  ],\n')
      expect(storeBundle).not.toHaveBeenCalled()
      expect(api.projects.deploy).not.toHaveBeenCalled()
    })

    it('asks nobody when the code cannot take it, an agent or a forced run, as before', async () => {
      const runs: Array<[DiffEntry, Record<string, unknown>, 'interactive' | 'agent' | 'ci']> = [
        // Added switched off: the code has no spelling for it.
        [addedInCheckly(false), {}, 'interactive'],
        [addedInCheckly(), {}, 'agent'],
        [addedInCheckly(), {}, 'ci'],
        [addedInCheckly(), { force: true }, 'interactive'],
      ]
      for (const [entry, flags, mode] of runs) {
        vi.clearAllMocks()
        vi.mocked(detectCliMode).mockReturnValue(mode)
        vi.mocked(api.projects.deploy).mockResolvedValue({ data: { project: {} as any, diff: [entry] } })
        planResolves([entry])
        const ctx = createCommandContext(flags)

        await Deploy.prototype.run.call(ctx as any)

        expect(prompts).not.toHaveBeenCalled()
        expect(ctx.exit).not.toHaveBeenCalled()
        expect(ctx.logged.join('\n')).toContain('No changes.')
        expect(ctx.logged.join('\n')).not.toContain('confirmation_required')
        expect(api.projects.deploy).toHaveBeenCalledOnce()
      }
    })

    it('keeps the dry_run envelope in a terminal, asking nothing', async () => {
      nothingToApply([addedInCheckly()])
      const ctx = createCommandContext({ 'dry-run': true })

      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

      expect(prompts).not.toHaveBeenCalled()
      const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
      expect(output.status).toBe('dry_run')
      expect(output.preview.planToken).toBe(PLAN_TOKEN)
      expect(api.projects.deploy).not.toHaveBeenCalled()
    })
  })
})

describe('deploy of a plan with nothing to apply', () => {
  const UNCHANGED_CHANNEL: DiffEntry = { type: 'alert-channel', logicalId: 'ops', physicalId: 42, action: 'UNCHANGED' }
  const UNCHANGED_CHECK: DiffEntry = { type: 'check', logicalId: 'api', physicalId: 'a1', action: 'UNCHANGED' }

  /** The project every other test deploys, with a check next to its alert channel. */
  function declareProjectWithCheck () {
    const project = declareProject()
    new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    return project
  }

  function nothingToApply (diff: DiffEntry[] = [UNCHANGED_CHANNEL]) {
    planResolves(diff)
    vi.mocked(api.projects.deploy).mockResolvedValue({ data: { project: {} as any, diff } })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(detectCliMode).mockReturnValue('agent')
    vi.mocked(prompts).mockResolvedValue({ confirm: true })
    storeBundle.mockResolvedValue({ key: 'stored-bundle-key' })
    declareProject()
    nothingToApply()
  })

  afterEach(() => {
    Session.reset()
  })

  it('asks nobody in a terminal: says so, then records the deployment', async () => {
    vi.mocked(detectCliMode).mockReturnValue('interactive')
    const ctx = createCommandContext()

    await Deploy.prototype.run.call(ctx as any)

    expect(prompts).not.toHaveBeenCalled()
    const printed = ctx.logged.join('\n')
    expect(printed).toContain('No changes. The 1 resource in account "Test Account" matches your code.')
    expect(printed).not.toContain('Deploy preview')
    expect(printed).not.toContain('This will:')
    expect(printed).not.toContain('--plan-token')

    // The deploy is still sent, pinned to the plan that said so.
    expect(storeBundle).toHaveBeenCalledOnce()
    expect(api.projects.deploy).toHaveBeenCalledOnce()
    expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ plan: true, planToken: PLAN_TOKEN })
    expect(ctx.style.actionStart).toHaveBeenCalledWith('Recording the deployment')
    expect(ctx.style.actionStart).not.toHaveBeenCalledWith('Deploying project')
    // A project without checks has nothing to schedule, so nothing is claimed.
    expect(ctx.logged[ctx.logged.length - 1]).toBe('Project "My Project" is up to date.')
  })

  it('hands an agent or CI run no confirmation envelope', async () => {
    const ctx = createCommandContext()

    await Deploy.prototype.run.call(ctx as any)

    expect(ctx.exit).not.toHaveBeenCalled()
    expect(ctx.logged.join('\n')).not.toContain('confirmation_required')
    expect(api.projects.deploy).toHaveBeenCalledOnce()
  })

  it('says the same to a forced run', async () => {
    const ctx = createCommandContext({ force: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(ctx.logged.join('\n')).toContain('No changes.')
    expect(api.projects.deploy).toHaveBeenCalledOnce()
  })

  it('says whether the checks were scheduled', async () => {
    // Without marks from Checkly: an up-to-date deploy schedules its checks
    // only under the `all` scope.
    declareProjectWithCheck()
    nothingToApply([UNCHANGED_CHANNEL, UNCHANGED_CHECK])
    const scheduling = schedulingContext({ 'schedule-on-deploy-scope': 'all' })
    await Deploy.prototype.run.call(scheduling as any)
    expect(scheduling.logged[scheduling.logged.length - 1])
      .toBe('Project "My Project" is up to date. Checks were scheduled to run.')

    declareProjectWithCheck()
    const changedOnly = schedulingContext()
    await Deploy.prototype.run.call(changedOnly as any)
    expect(changedOnly.logged[changedOnly.logged.length - 1]).toBe('Project "My Project" is up to date.')

    declareProjectWithCheck()
    const notScheduling = createCommandContext({ 'schedule-on-deploy': false })
    await Deploy.prototype.run.call(notScheduling as any)
    expect(notScheduling.logged[notScheduling.logged.length - 1]).toBe('Project "My Project" is up to date.')
  })

  describe('scheduling threshold', () => {
    it('sends a threshold the user set, and echoes it in the confirm command', async () => {
      nothingToApply([{ ...UNCHANGED_CHANNEL, action: 'UPDATE', basis: 'live' }])
      const asked = schedulingContext({ 'schedule-on-deploy-threshold': 20 })
      await expect(Deploy.prototype.run.call(asked as any)).rejects.toThrow('EXIT_3')
      const output = JSON.parse(asked.logged[asked.logged.length - 1])
      // The confirmation does not go into the threshold; the deploy reports it.
      expect(output.changes).toContain('Schedule changed checks after deploy')
      expect(output.confirmCommand).toContain('--schedule-on-deploy-threshold="20"')

      const forced = schedulingContext({ 'force': true, 'schedule-on-deploy-threshold': 20 })
      await Deploy.prototype.run.call(forced as any)
      expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ scheduleOnDeployThreshold: 20 })
    })

    it('sends no threshold when the user left it to Checkly', async () => {
      await Deploy.prototype.run.call(schedulingContext() as any)
      expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ scheduleOnDeployThreshold: undefined })
    })

    it('warns when Checkly did not schedule the checks', async () => {
      declareProjectWithCheck()
      planResolves([UNCHANGED_CHANNEL, UNCHANGED_CHECK])
      vi.mocked(api.projects.deploy).mockResolvedValue({
        data: { project: {} as any, diff: [UNCHANGED_CHANNEL, UNCHANGED_CHECK], scheduled: false },
      })
      const ctx = schedulingContext()

      await Deploy.prototype.run.call(ctx as any)

      // A blank line sets the warning apart from the line before it.
      expect(ctx.logged[ctx.logged.length - 1]).toBe('Project "My Project" is up to date.')
      // The result line ends stdout; the blank line before the warning or
      // notice goes to stderr with it.
      expect(vi.mocked(ctx.log).mock.calls.at(-1)).toEqual([ctx.logged[ctx.logged.length - 1]])
      expect(ctx.logToStderr).toHaveBeenCalledWith()
      expect(ctx.style.longWarning).toHaveBeenCalledTimes(1)
      const [title, message] = vi.mocked(ctx.style.longWarning).mock.calls[0]
      expect(title).toBe('Checks were not scheduled')
      expect(message).toMatch(/^This deploy would have scheduled more checks than the scheduling threshold allows\.\n/)
      expect(message).toContain('\nAll checks will run at their next scheduled time.\n')
      // Scheduling is opt-in, so the user who sees this asked for it.
      expect(message).not.toContain('--no-schedule-on-deploy')
      for (const option of [
        '--schedule-on-deploy-threshold=<number>',
        '--schedule-on-deploy-min-frequency=<number>',
      ]) {
        expect(message).toContain(`\n  ${option}\n`)
      }
    })

    it('does not warn when the user asked for no scheduling', async () => {
      vi.mocked(api.projects.deploy).mockResolvedValue({
        data: { project: {} as any, diff: [UNCHANGED_CHANNEL], scheduled: false },
      })
      const ctx = createCommandContext({ 'schedule-on-deploy': false })

      await Deploy.prototype.run.call(ctx as any)

      expect(ctx.style.longWarning).not.toHaveBeenCalled()
    })
  })

  describe('scheduling minimum frequency', () => {
    it('sends a minimum the user set and keeps the confirmation plain', async () => {
      nothingToApply([{ ...UNCHANGED_CHANNEL, action: 'UPDATE', basis: 'live' }])
      const asked = schedulingContext({ 'schedule-on-deploy-min-frequency': 15 })
      await expect(Deploy.prototype.run.call(asked as any)).rejects.toThrow('EXIT_3')
      const output = JSON.parse(asked.logged[asked.logged.length - 1])
      expect(output.changes).toContain('Schedule changed checks after deploy')
      expect(output.confirmCommand).toContain('--schedule-on-deploy-min-frequency="15"')

      const forced = schedulingContext({ 'force': true, 'schedule-on-deploy-min-frequency': 15 })
      await Deploy.prototype.run.call(forced as any)
      expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ scheduleOnDeployMinFrequency: 15 })
    })

    it('sends no minimum when the user left it to Checkly', async () => {
      await Deploy.prototype.run.call(schedulingContext() as any)
      expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ scheduleOnDeployMinFrequency: undefined })
    })
  })

  describe('scheduling scope', () => {
    it('sends the scope the user typed, names it in the confirmation and echoes it in the command', async () => {
      nothingToApply([{ ...UNCHANGED_CHANNEL, action: 'UPDATE', basis: 'live' }])
      const asked = schedulingContext({ 'schedule-on-deploy-scope': 'all' })
      await expect(Deploy.prototype.run.call(asked as any)).rejects.toThrow('EXIT_3')
      const output = JSON.parse(asked.logged[asked.logged.length - 1])
      expect(output.changes).toContain('Schedule all checks after deploy')
      expect(output.confirmCommand).toContain('--schedule-on-deploy-scope="all"')

      const forced = schedulingContext({ 'force': true, 'schedule-on-deploy-scope': 'all' })
      await Deploy.prototype.run.call(forced as any)
      expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ scheduleOnDeployScope: 'all' })
    })

    it('sends the default scope when the user left it alone, and names it in the confirmation', async () => {
      nothingToApply([{ ...UNCHANGED_CHANNEL, action: 'UPDATE', basis: 'live' }])
      const asked = schedulingContext()
      await expect(Deploy.prototype.run.call(asked as any)).rejects.toThrow('EXIT_3')
      const output = JSON.parse(asked.logged[asked.logged.length - 1])
      expect(output.changes).toContain('Schedule changed checks after deploy')
      expect(output.confirmCommand).not.toContain('--schedule-on-deploy-scope')

      await Deploy.prototype.run.call(schedulingContext({ force: true }) as any)
      expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ scheduleOnDeployScope: 'changed' })
    })

    it('says nothing about the checks the deploy left unchanged, and that none were scheduled', async () => {
      declareProjectWithCheck()
      planResolves([UNCHANGED_CHANNEL, UNCHANGED_CHECK])
      vi.mocked(api.projects.deploy).mockResolvedValue({
        data: {
          project: {} as any,
          diff: [UNCHANGED_CHANNEL, { ...UNCHANGED_CHECK, scheduled: false, scheduleSkippedReason: 'UNCHANGED' }],
        },
      })
      const ctx = schedulingContext()

      await Deploy.prototype.run.call(ctx as any)

      expect(ctx.logged[ctx.logged.length - 1]).toBe('Project "My Project" is up to date.')
      expect(ctx.style.longInfo).not.toHaveBeenCalled()
      expect(ctx.style.longWarning).not.toHaveBeenCalled()
    })

    it('suggests narrowing the scope when the threshold stopped a deploy that scheduled every check', async () => {
      vi.mocked(api.projects.deploy).mockResolvedValue({
        data: {
          project: {} as any,
          diff: [UNCHANGED_CHANNEL, { ...UNCHANGED_CHECK, scheduled: false, scheduleSkippedReason: 'THRESHOLD' }],
          scheduled: false,
        },
      })
      const all = schedulingContext({ 'schedule-on-deploy-scope': 'all' })
      await Deploy.prototype.run.call(all as any)
      expect(vi.mocked(all.style.longWarning).mock.calls[0][1]).toContain('\n  --schedule-on-deploy-scope=changed\n')

      const changed = schedulingContext()
      await Deploy.prototype.run.call(changed as any)
      expect(vi.mocked(changed.style.longWarning).mock.calls[0][1]).not.toContain('--schedule-on-deploy-scope')
    })

    // What the deploy marks on its checks, the way Checkly reports it.
    const marked = (scheduled: boolean, scheduleSkippedReason?: DiffEntry['scheduleSkippedReason']) =>
      ({ ...UNCHANGED_CHECK, scheduled, ...scheduleSkippedReason ? { scheduleSkippedReason } : {} })

    it('says the checks were scheduled when Checkly scheduled any of them', async () => {
      declareProjectWithCheck()
      planResolves([UNCHANGED_CHANNEL, UNCHANGED_CHECK])
      vi.mocked(api.projects.deploy).mockResolvedValue({
        data: {
          project: {} as any,
          diff: [UNCHANGED_CHANNEL, marked(true), { ...marked(false, 'MIN_FREQUENCY'), logicalId: 'frequent' }],
        },
      })
      const ctx = schedulingContext()

      await Deploy.prototype.run.call(ctx as any)

      expect(ctx.logged[ctx.logged.length - 1]).toBe('Project "My Project" is up to date. Checks were scheduled to run.')
      // The result line ends stdout; the blank line before the warning or
      // notice goes to stderr with it.
      expect(vi.mocked(ctx.log).mock.calls.at(-1)).toEqual([ctx.logged[ctx.logged.length - 1]])
      expect(ctx.logToStderr).toHaveBeenCalledWith()
      expect(ctx.style.longInfo).toHaveBeenCalledWith(
        'Some checks were not scheduled',
        'The checks will run at their next scheduled time.\n'
        + '\n'
        + 'Not scheduled:\n'
        + '- 1 check that runs more often than the minimum frequency allows',
      )
    })

    it('does not say the checks were scheduled when the minimum left out every one', async () => {
      declareProjectWithCheck()
      planResolves([UNCHANGED_CHANNEL, UNCHANGED_CHECK])
      vi.mocked(api.projects.deploy).mockResolvedValue({
        data: {
          project: {} as any,
          diff: [
            UNCHANGED_CHANNEL,
            marked(false, 'MIN_FREQUENCY'),
            { ...marked(false, 'MIN_FREQUENCY'), logicalId: 'frequent' },
          ],
        },
      })
      const ctx = schedulingContext()

      await Deploy.prototype.run.call(ctx as any)

      expect(ctx.logged[ctx.logged.length - 1]).toBe('Project "My Project" is up to date.')
      // The result line ends stdout; the blank line before the warning or
      // notice goes to stderr with it.
      expect(vi.mocked(ctx.log).mock.calls.at(-1)).toEqual([ctx.logged[ctx.logged.length - 1]])
      expect(ctx.logToStderr).toHaveBeenCalledWith()
      expect(ctx.style.longInfo).toHaveBeenCalledWith(
        'Some checks were not scheduled',
        expect.stringMatching(/\n- 2 checks that run more often than the minimum frequency allows$/),
      )
    })

    it('says nothing about the minimum when it left no check out', async () => {
      vi.mocked(api.projects.deploy).mockResolvedValue({
        data: { project: {} as any, diff: [UNCHANGED_CHANNEL, marked(true)] },
      })
      const ctx = schedulingContext()

      await Deploy.prototype.run.call(ctx as any)

      expect(ctx.style.longInfo).not.toHaveBeenCalled()
    })

    it('only warns about a deploy the threshold stopped, whatever else left checks out', async () => {
      vi.mocked(api.projects.deploy).mockResolvedValue({
        data: {
          project: {} as any,
          diff: [UNCHANGED_CHANNEL, marked(false, 'THRESHOLD'), { ...marked(false, 'MIN_FREQUENCY'), logicalId: 'often' }],
          scheduled: false,
        },
      })
      const ctx = schedulingContext()

      await Deploy.prototype.run.call(ctx as any)

      expect(ctx.style.longWarning).toHaveBeenCalledTimes(1)
      expect(ctx.style.longInfo).not.toHaveBeenCalled()
    })

    it('lists a reason it does not know yet by its code, after the known ones', async () => {
      vi.mocked(api.projects.deploy).mockResolvedValue({
        data: {
          project: {} as any,
          diff: [
            UNCHANGED_CHANNEL,
            marked(true),
            { ...marked(false, 'MIN_FREQUENCY'), logicalId: 'often' },
            { ...marked(false, 'MOON_PHASE' as any), logicalId: 'moon-1' },
            { ...marked(false, 'MOON_PHASE' as any), logicalId: 'moon-2' },
            { ...marked(false, 'TIDE' as any), logicalId: 'tide' },
          ],
        },
      })
      const ctx = schedulingContext()

      await Deploy.prototype.run.call(ctx as any)

      expect(ctx.style.longInfo).toHaveBeenCalledWith(
        'Some checks were not scheduled',
        'The checks will run at their next scheduled time.\n'
        + '\n'
        + 'Not scheduled:\n'
        + '- 1 check that runs more often than the minimum frequency allows\n'
        + '- 2 checks for another reason (MOON_PHASE)\n'
        + '- 1 check for another reason (TIDE)',
      )
    })

    it('says nothing about checks left out when the deploy asked for no scheduling', async () => {
      vi.mocked(api.projects.deploy).mockResolvedValue({
        data: { project: {} as any, diff: [UNCHANGED_CHANNEL, marked(false, 'NOT_REQUESTED')], scheduled: false },
      })
      const ctx = createCommandContext({ 'schedule-on-deploy': false })

      await Deploy.prototype.run.call(ctx as any)

      expect(ctx.style.longInfo).not.toHaveBeenCalled()
      expect(ctx.style.longWarning).not.toHaveBeenCalled()
    })
  })

  describe('scheduling is opt-in', () => {
    it('schedules no checks unless asked to, and says so in the confirmation', async () => {
      nothingToApply([{ ...UNCHANGED_CHANNEL, action: 'UPDATE', basis: 'live' }])
      const asked = createCommandContext()
      await expect(Deploy.prototype.run.call(asked as any)).rejects.toThrow('EXIT_3')
      const output = JSON.parse(asked.logged[asked.logged.length - 1])
      expect(output.changes).toContain('Leave checks to run at their next scheduled time. '
        + 'Pass --schedule-on-deploy to schedule them right after the deploy instead')
      expect(output.confirmCommand).not.toContain('schedule-on-deploy')

      await Deploy.prototype.run.call(createCommandContext({ force: true }) as any)
      expect(vi.mocked(api.projects.deploy).mock.calls[0][1]).toMatchObject({ scheduleOnDeploy: false })
    })

    it('refuses a flag that refines scheduling on a deploy that schedules nothing, before doing anything', async () => {
      for (const [flags, named] of [
        [{ 'schedule-on-deploy-scope': 'all' }, '--schedule-on-deploy-scope'],
        [{ 'schedule-on-deploy-threshold': 20 }, '--schedule-on-deploy-threshold'],
        [{ 'schedule-on-deploy-min-frequency': 15 }, '--schedule-on-deploy-min-frequency'],
        [{ 'schedule-on-deploy': false, 'schedule-on-deploy-scope': 'changed' }, '--schedule-on-deploy-scope'],
      ] as const) {
        vi.mocked(parseProject).mockClear()
        const ctx = createCommandContext({ force: true, ...flags })

        await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_2')

        expect(ctx.style.longError).toHaveBeenCalledWith(
          `${named} applies only when checks are scheduled after the deploy.`,
          `Add --schedule-on-deploy to schedule them, or drop ${named}.`,
        )
        expect(parseProject).not.toHaveBeenCalled()
        expect(api.projects.deploy).not.toHaveBeenCalled()
      }
    })
  })

  it('still warns about relations the project does not manage, naming them, without asking', async () => {
    // In a terminal too: a check the project does not declare has no code to update.
    vi.mocked(detectCliMode).mockReturnValue('interactive')
    nothingToApply([{
      type: 'check',
      logicalId: 'chk',
      physicalId: 1,
      action: 'UNCHANGED',
      changes: [{ path: '/alertChannels/k7', origin: 'unmanaged', before: { alertChannel: { $id: 7 }, activated: true } }],
    }])
    const ctx = createCommandContext()

    await Deploy.prototype.run.call(ctx as any)

    expect(prompts).not.toHaveBeenCalled()
    const printed = ctx.logged.join('\n')
    expect(printed).toMatch(/^ {2}! Check {2}chk {2}keeps alert channel subscriptions added in Checkly$/m)
    expect(printed).toContain('      ! alertChannels: AlertChannel.fromId(7)')
    expect(printed).toContain('Deploys keep them: `npx checkly pull` adds them to your code')
    // The check differs from the code by the relation, so it is not counted as matching it.
    expect(printed).toMatch(/^No changes\.$/m)
    expect(api.projects.deploy).toHaveBeenCalledOnce()
  })

  it('prints the sentence and no token under --preview, and deploys nothing', async () => {
    const ctx = createCommandContext({ preview: true })

    await Deploy.prototype.run.call(ctx as any)

    const printed = ctx.logged.join('\n')
    expect(printed).toContain('No changes.')
    expect(printed).not.toContain('--plan-token')
    expect(api.projects.deploy).not.toHaveBeenCalled()
    expect(storeBundle).not.toHaveBeenCalled()
  })

  it('keeps the dry_run envelope, token included', async () => {
    const ctx = createCommandContext({ 'dry-run': true })

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

    const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
    expect(output.status).toBe('dry_run')
    expect(output.preview.planToken).toBe(PLAN_TOKEN)
    expect(api.projects.deploy).not.toHaveBeenCalled()
  })

  it('prints no overview of nothing after the deploy under --output', async () => {
    const ctx = createCommandContext({ output: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(ctx.logged.join('\n')).not.toContain('unchanged')
  })

  it('reports a deploy that wrote something after all as a deploy', async () => {
    // A forced run plans again when the account moved under it, and deploys
    // whatever the new plan holds.
    vi.mocked(api.projects.preview)
      .mockResolvedValueOnce({ planToken: PLAN_TOKEN, diff: [UNCHANGED_CHANNEL] })
      .mockResolvedValueOnce({ planToken: 'v1.BBBBBBBBBBBBBBBBBBBBBB', diff: [CHANGED] })
    vi.mocked(api.projects.deploy)
      .mockRejectedValueOnce(new ProjectPlanStaleError('The project changed since the preview.', []))
      .mockResolvedValueOnce({ data: { project: {} as any, diff: [CHANGED] } })
    const ctx = createCommandContext({ force: true, output: true })

    await Deploy.prototype.run.call(ctx as any)

    expect(api.projects.deploy).toHaveBeenCalledTimes(2)
    const printed = ctx.logged.join('\n')
    expect(printed).toContain('1 updated')
    expect(ctx.logged[ctx.logged.length - 1])
      .toBe('Successfully deployed project "My Project" to account "Test Account".')
  })

  it('refuses, in words that claim no confirmation, when the account moves before the deploy lands', async () => {
    // Nobody confirmed this plan, but it was shown, so it is not replaced by
    // another one behind the user's back.
    vi.mocked(api.projects.deploy).mockRejectedValue(
      new ProjectPlanStaleError('The project changed since the preview.', [CHANGED]),
    )
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(api.projects.deploy).toHaveBeenCalledOnce()
    expect(ctx.style.longError).toHaveBeenCalledWith(
      'Your Checkly account changed after the plan found no changes, so nothing was deployed.',
      expect.any(String),
    )
  })

  it('claims no scheduling for a project whose only checks are never deployed', async () => {
    declareProject()
    new ApiCheck('smoke', { name: 'Smoke', testOnly: true, request: { url: 'https://example.com', method: 'GET' } })
    const ctx = createCommandContext()

    await Deploy.prototype.run.call(ctx as any)

    expect(ctx.logged[ctx.logged.length - 1]).toBe('Project "My Project" is up to date.')
  })

  it('still asks when the plan could not be made', async () => {
    // Without a plan nothing says there are no changes: the fallback lists
    // every existing resource as an update, and the confirmation stands.
    vi.mocked(api.projects.preview).mockRejectedValue(new Error('boom'))
    const ctx = createCommandContext()

    await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')
  })

  describe('when the plan sets the baseline', () => {
    // No earlier planned deploy to compare with: the deploy writes each of
    // them whatever was found, so a plan with no difference is still a write.
    const SETS_BASELINE: DiffEntry = { ...UNCHANGED_CHANNEL, action: 'UPDATE', basis: 'live' }

    it('asks for confirmation, listing the resource as one that sets a baseline', async () => {
      nothingToApply([SETS_BASELINE])
      const ctx = createCommandContext()

      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')

      const output = JSON.parse(ctx.logged[ctx.logged.length - 1])
      expect(output.status).toBe('confirmation_required')
      expect(output.changes).toContain('Set a baseline for AlertChannel: ops')
      expect(output.preview.diff).toEqual([SETS_BASELINE])
      expect(api.projects.deploy).not.toHaveBeenCalled()
    })

    it('asks as well when the only thing reported on one is a relation the project does not manage', async () => {
      declareProjectWithCheck()
      nothingToApply([{
        ...UNCHANGED_CHECK,
        action: 'UPDATE',
        basis: 'live',
        changes: [{ path: '/alertChannels/7', origin: 'unmanaged', before: { ref: 'ops' } }],
      }])
      const ctx = createCommandContext()

      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')
    })

    it('reports the deploy as one that wrote, with the note, under --output', async () => {
      nothingToApply([SETS_BASELINE])
      const ctx = createCommandContext({ force: true, output: true })

      await Deploy.prototype.run.call(ctx as any)

      const printed = ctx.logged.join('\n')
      expect(printed).not.toContain('No changes.')
      expect(printed).toContain('\n1 set a baseline, 0 unchanged\n')
      expect(printed).toContain(
        '= 1 resource showed no difference from what was live and was written once to set the baseline later deploys compare with.',
      )
      expect(ctx.logged[ctx.logged.length - 1])
        .toBe('Successfully deployed project "My Project" to account "Test Account".')
    })
  })
})
