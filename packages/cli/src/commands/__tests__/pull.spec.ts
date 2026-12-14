import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../helpers/cli-mode', () => ({
  detectCliMode: vi.fn(() => 'interactive'),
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
      config: { logicalId: 'my-project', projectName: 'My Project', checks: {} },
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
  splitConfigFilePath: vi.fn().mockReturnValue({ configDirectory: '.', configFilenames: ['checkly.config.ts'] }),
  getGitInformation: vi.fn(),
  getGitRepoRoot: vi.fn(),
}))

const { storeBundle } = vi.hoisted(() => ({ storeBundle: vi.fn() }))

vi.mock('../../services/check-parser/bundler', () => ({
  Bundler: {
    createForWorkspace: vi.fn().mockResolvedValue({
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
  return {
    ...original,
    applyWriteBack: vi.fn(original.applyWriteBack),
    planWriteBack: vi.fn(original.planWriteBack),
  }
})

import prompts from 'prompts'

import { detectCliMode } from '../../helpers/cli-mode.js'
import * as api from '../../rest/api.js'
import { ValidationError } from '../../rest/errors.js'
import {
  type AuxiliaryResourceSync, type DiffEntry, ProjectPlanDisabledError, ProjectPreviewNotSupportedError,
} from '../../rest/projects.js'
import { Ok } from '../../services/check-parser/package-files/result.js'
import { parseProject } from '../../services/project-parser.js'
import { applyWriteBack, planWriteBack, setIdentityDigest } from '../../services/write-back/plan.js'
import { AlertChannel } from '../../constructs/alert-channel.js'
import { AlertChannelSubscription } from '../../constructs/alert-channel-subscription.js'
import { EmailAlertChannel } from '../../constructs/email-alert-channel.js'
import { Ref } from '../../constructs/ref.js'
import { ApiCheck } from '../../constructs/api-check.js'
import { ErrorDiagnostic } from '../../constructs/diagnostics.js'
import { Project } from '../../constructs/project.js'
import { Session } from '../../constructs/session.js'
import Pull from '../pull.js'
import { createCommandContext as createSharedCommandContext } from './helpers/command-context.js'

const SOURCE = `import { ApiCheck } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },
})
`

const PULLED = `import { ApiCheck, Frequency } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API renamed',
  request: { url: 'https://example.com', method: 'GET' },
  frequency: Frequency.EVERY_5M,
})
`

const PLAN_TOKEN = 'v1.AAAAAAAAAAAAAAAAAAAAAA'

const remoteEdit: DiffEntry = {
  type: 'check',
  logicalId: 'api',
  physicalId: 'a1',
  action: 'UPDATE',
  changes: [
    { path: '/name', origin: 'remote', before: 'API', after: 'API renamed' },
    { path: '/frequency', origin: 'remote', before: 10, after: 5 },
  ],
  before: {
    id: 'a1', checkType: 'API', name: 'API renamed', frequency: 5,
    request: { url: 'https://example.com', method: 'GET' },
  },
  redactions: [],
}

/** A check deleted in Checkly that the code still declares: the plan creates it again. */
const deletedInCheckly: DiffEntry = { type: 'check', logicalId: 'gone', action: 'CREATE', origin: 'remote' }

/** An edit of the code that Checkly does not have yet: nothing for a pull to write. */
const codeEdit: DiffEntry = {
  ...remoteEdit,
  changes: [{ path: '/name', origin: 'code', before: 'API', after: 'API local' }],
  before: { ...remoteEdit.before as object, name: 'API' },
}

const DEFAULT_FLAGS = {
  'force': false,
  'dry-run': false,
  'plan-token': undefined,
  'config': undefined,
  'verify-runtime-dependencies': true,
}

const DEFAULT_METADATA = {
  'force': { setFromDefault: true },
  'dry-run': { setFromDefault: true },
  'verify-runtime-dependencies': { setFromDefault: true },
}

function createCommandContext (given: Record<string, unknown> = {}) {
  const typed = Object.keys(given)
  return createSharedCommandContext({
    command: Pull,
    parsed: {
      flags: { ...DEFAULT_FLAGS, ...given },
      metadata: {
        flags: Object.fromEntries(Object.entries(DEFAULT_METADATA).filter(([key]) => !typed.includes(key))),
      },
    },
    members: {
      account: { name: 'Test Account', runtimeId: 'runtime-default' },
    },
  })
}

function planResolves (diff: DiffEntry[], auxiliary?: AuxiliaryResourceSync[]) {
  vi.mocked(api.projects.preview).mockResolvedValue({ planToken: PLAN_TOKEN, diff, auxiliary })
}

describe('pull', () => {
  let dir: string
  let file: string
  let project: Project
  let cwdSpy: { mockRestore: () => void }

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.mocked(detectCliMode).mockReturnValue('interactive')
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'pull-')))
    file = path.join(dir, 'api.check.ts')
    await fs.writeFile(file, SOURCE, 'utf8')
    Session.reset()
    Session.workspace = Ok({} as any)
    project = new Project('my-project', { name: 'My Project' })
    Session.project = project
    Session.checkFileAbsolutePath = file
    new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    Session.checkFileAbsolutePath = undefined
    vi.mocked(parseProject).mockResolvedValue(project)
    cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(dir)
  })

  afterEach(async () => {
    cwdSpy.mockRestore()
    Session.reset()
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('is a core command, destructive since it overwrites the code', () => {
    expect(Pull.coreCommand).toBe(true)
    expect(Pull.hidden).toBe(false)
    expect(Pull.readOnly).toBe(false)
    expect(Pull.destructive).toBe(true)
    expect(Pull.idempotent).toBe(true)
  })

  it('shows the code on the - side and Checkly on the + side, then writes it once confirmed', async () => {
    planResolves([remoteEdit])
    vi.mocked(prompts).mockResolvedValue({ confirm: true })
    const ctx = createCommandContext()

    await Pull.prototype.run.call(ctx as any)

    // Asked as a deploy with default options would ask, so the plan is the one a deploy makes.
    expect(api.projects.preview).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      detail: 'full', preserveResources: false, pruneRelations: false,
    }))
    expect(vi.mocked(prompts).mock.calls[0][0]).toMatchObject({
      type: 'confirm',
      message: 'Write these changes to your code?',
    })
    // The preview is the question's context: stderr.
    const preview = ctx.loggedToStderr.join('\n')
    expect(preview).toContain([
      'Pull preview · My Project ← account Test Account',
      '',
      '2 properties in 1 file to update',
      '  - in your code   replaced or removed by this pull',
      '  + in Checkly     written to your code by this pull',
      '',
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
    ].join('\n'))
    expect(preview).toContain('This will write 2 properties in 1 file with the values from account "Test Account"')
    expect(await fs.readFile(file, 'utf8')).toBe(PULLED)
    // The diff was shown with the question, so the result does not repeat it.
    expect(ctx.logged).toEqual(['Updated 2 properties in 1 file.'])
    expect(ctx.loggedToStderr).toContain(
      'Review with `git diff`, then run `npx checkly deploy` to record the pulled state.')
    expect(api.projects.deploy).not.toHaveBeenCalled()
    expect(storeBundle).not.toHaveBeenCalled()
    // Nothing is written as `fromId()`, so one plan without names does.
    expect(planWriteBack).toHaveBeenCalledOnce()
  })

  it('writes nothing when the user declines', async () => {
    planResolves([remoteEdit])
    vi.mocked(prompts).mockResolvedValue({ confirm: false })
    const ctx = createCommandContext()

    await expect(Pull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

    expect(await fs.readFile(file, 'utf8')).toBe(SOURCE)
    expect(applyWriteBack).not.toHaveBeenCalled()
  })

  it('writes without asking when forced, and prints the diff as the result', async () => {
    planResolves([remoteEdit])
    const ctx = createCommandContext({ force: true })

    await Pull.prototype.run.call(ctx as any)

    expect(prompts).not.toHaveBeenCalled()
    expect(await fs.readFile(file, 'utf8')).toBe(PULLED)
    const printed = ctx.logged.join('\n')
    expect(printed).toContain('Updated your code · 2 properties in 1 file')
    expect(printed).toContain('  +   name: \'API renamed\',')
  })

  it('asks an agent to confirm with the values it would write, pinned to the plan', async () => {
    vi.mocked(detectCliMode).mockReturnValue('agent')
    planResolves([remoteEdit, deletedInCheckly])
    const ctx = createCommandContext()

    await expect(Pull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')

    const envelope = JSON.parse(ctx.logged[0])
    expect(envelope).toMatchObject({
      status: 'confirmation_required',
      command: 'pull',
      changes: [
        'Update ApiCheck api name in api.check.ts: \'API\' → \'API renamed\'',
        'Update ApiCheck api frequency in api.check.ts: not set → Frequency.EVERY_5M',
        'Not updated Check gone: deleted in Checkly; remove it from your code, or deploy to create it again',
      ],
      // Checkly's token, joined with a digest of the edits to the code.
      confirmCommand: expect.stringMatching(new RegExp(`^npx checkly pull --plan-token="${PLAN_TOKEN}\\.[\\w-]{22}" --force$`)),
    })
    // Its diff would be the deploy's, the reverse of what a pull writes.
    expect(envelope.preview).toBeUndefined()
    expect(await fs.readFile(file, 'utf8')).toBe(SOURCE)
  })

  it('prints the dry-run envelope and writes nothing', async () => {
    planResolves([remoteEdit])
    const ctx = createCommandContext({ 'dry-run': true })

    await expect(Pull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

    expect(JSON.parse(ctx.logged[0])).toMatchObject({ status: 'dry_run', command: 'pull' })
    expect(await fs.readFile(file, 'utf8')).toBe(SOURCE)
  })

  it('keeps the dry-run envelope when there is nothing to pull', async () => {
    planResolves([codeEdit])
    const ctx = createCommandContext({ 'dry-run': true })

    await expect(Pull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_0')

    expect(JSON.parse(ctx.logged[0])).toMatchObject({ status: 'dry_run', changes: [] })
  })

  it('refuses to write when the plan no longer matches the pinned token', async () => {
    planResolves([remoteEdit])
    const ctx = createCommandContext({ 'force': true, 'plan-token': 'v1.other' })

    await expect(Pull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(ctx.style.longError).toHaveBeenCalledWith(
      'Your Checkly account or your code no longer matches the plan this pull is pinned to, so nothing was changed.',
      'Re-run `checkly pull` to see what it would change now.',
    )
    expect(await fs.readFile(file, 'utf8')).toBe(SOURCE)
  })

  /** The token the envelope of an agent run pins, which its confirmCommand passes back. */
  async function pinnedToken (): Promise<string> {
    vi.mocked(detectCliMode).mockReturnValue('agent')
    const ctx = createCommandContext()
    await expect(Pull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_3')
    return JSON.parse(ctx.logged[0]).confirmCommand.match(/--plan-token="([^"]+)"/)[1]
  }

  it('writes when the confirming run matches the pinned token', async () => {
    planResolves([remoteEdit])
    const token = await pinnedToken()
    const ctx = createCommandContext({ 'force': true, 'plan-token': token })

    await Pull.prototype.run.call(ctx as any)

    expect(await fs.readFile(file, 'utf8')).toBe(PULLED)
  })

  it('refuses the pinned token once the code changed, although Checkly did not', async () => {
    planResolves([remoteEdit])
    const token = await pinnedToken()
    // A local edit after the confirmation was asked for: Checkly's own token
    // is the same, the edits the pull would make are not.
    await fs.writeFile(file, SOURCE.replace('method: \'GET\'', 'method: \'POST\''), 'utf8')
    const ctx = createCommandContext({ 'force': true, 'plan-token': token })

    await expect(Pull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(await fs.readFile(file, 'utf8')).toContain('method: \'POST\'')
    expect(applyWriteBack).not.toHaveBeenCalled()
  })

  it('lists relations changed in Checkly, which it cannot write, instead of saying nothing changed', async () => {
    planResolves([
      { ...remoteEdit, action: 'UNCHANGED', changes: [] },
      // An alert channel subscription removed in Checkly, which a deploy creates again.
      {
        type: 'alert-channel-subscription', logicalId: 'api#ops', action: 'CREATE', origin: 'remote',
        foldedInto: { type: 'check', logicalId: 'api' },
      },
    ])
    const ctx = createCommandContext()

    await Pull.prototype.run.call(ctx as any)

    const printed = ctx.logged.join('\n')
    expect(printed).toContain('Not updated · edit these by hand')
    expect(printed).toContain('! ApiCheck api  api.check.ts\n    alert channel subscriptions changed in Checkly')
    expect(printed).not.toContain('Nothing was changed in Checkly')
  })

  it('lists no private location as changed in Checkly when the plan prunes it, but writes it', async () => {
    // A deploy removes a private location the code does not declare, which the
    // plan holds an entry of its own for; a pull writes it into the code.
    planResolves([
      {
        ...remoteEdit,
        action: 'UNCHANGED',
        changes: [{
          path: `/privateLocations/${setIdentityDigest({ $id: 'pl-1' }).slice(0, 6)}`,
          origin: 'unmanaged',
          before: { privateLocation: { $id: 'pl-1' } },
        }],
        before: { ...remoteEdit.before as object, name: 'API', privateLocationAssignments: [{ id: 'pa1', privateLocationId: 'pl-1', checkId: 'a1' }] },
      },
      {
        type: 'private-location-check-assignment', logicalId: 'unmanaged:pa1', physicalId: 'pa1', action: 'DELETE',
        origin: 'unmanaged', foldedInto: { type: 'check', logicalId: 'api' },
      },
    ])
    const ctx = createCommandContext({ force: true })

    await Pull.prototype.run.call(ctx as any)

    expect(await fs.readFile(file, 'utf8')).toContain('PrivateLocation.fromId(\'pl-1\')')
    const printed = ctx.logged.join('\n')
    expect(printed).not.toContain('Not updated')
    expect(printed).not.toContain('private location assignments changed in Checkly')
  })

  describe('a relation the write-back covers', () => {
    /** Declares the check `api` again, its options holding `list` and its alert channels `fromId()` the ids `channels`. */
    async function declareChannels (list: string, channels: number[]) {
      const source = SOURCE.replace('method: \'GET\' },', `method: 'GET' },\n  ${list},`)
      await fs.writeFile(file, list.includes('AlertChannel.')
        ? source.replace('{ ApiCheck }', '{ AlertChannel, ApiCheck }')
        : source, 'utf8')
      project = new Project('my-project', { name: 'My Project' })
      Session.project = project
      Session.checkFileAbsolutePath = file
      new ApiCheck('api', {
        name: 'API',
        request: { url: 'https://example.com', method: 'GET' },
        alertChannels: channels.map(id => AlertChannel.fromId(id)),
      })
      Session.checkFileAbsolutePath = undefined
      vi.mocked(parseProject).mockResolvedValue(project)
    }

    const subscription = (id: string) => ({ alertChannel: { $id: id }, activated: true })
    const path = (id: string) => `/alertChannels/${setIdentityDigest({ $id: id }).slice(0, 6)}`
    /** The check with its folded relation changes, Checkly holding the channels `live`. */
    const owner = (changes: NonNullable<DiffEntry['changes']>, live: number[]): DiffEntry => ({
      ...remoteEdit,
      changes,
      before: {
        ...remoteEdit.before as object,
        name: 'API',
        alertChannelSubscriptions: live.map((id, index) => ({ id: index, alertChannelId: id, checkId: 'a1', activated: true })),
      },
    })
    /** The relation entry of the check's subscription to channel `id`, as the check declares it. */
    const subscriptionEntry = (id: number, entry: Pick<DiffEntry, 'action'> & Partial<DiffEntry>): DiffEntry => ({
      type: 'alert-channel-subscription',
      logicalId: `check-alert-channel-subscription#api#alert-channel-${id}`,
      foldedInto: { type: 'check', logicalId: 'api' },
      ...entry,
    })
    /** The subscription to channel 7 that Checkly removed, which a deploy creates again. */
    const removedSubscription = subscriptionEntry(7, { action: 'CREATE', origin: 'remote' })

    it('writes a removal made in Checkly, and does not list it again as not updated', async () => {
      await declareChannels('alertChannels: [AlertChannel.fromId(7)]', [7])
      planResolves([
        owner([{ path: path('7'), origin: 'remote', before: subscription('7') }], []),
        removedSubscription,
      ])
      const ctx = createCommandContext({ force: true })

      await Pull.prototype.run.call(ctx as any)

      expect(await fs.readFile(file, 'utf8')).toContain('  alertChannels: [],\n')
      const printed = ctx.logged.join('\n')
      expect(printed).not.toContain('Not updated')
      expect(printed).not.toContain('changed in Checkly')
    })

    it('writes an addition made in Checkly, with nothing listed as not updated', async () => {
      await declareChannels('alertChannels: []', [])
      planResolves([
        owner([{ path: path('9'), origin: 'unmanaged', before: subscription('9') }], [9]),
        {
          type: 'alert-channel-subscription', logicalId: 'unmanaged/check/api/0', physicalId: 0, action: 'DELETE',
          origin: 'unmanaged', foldedInto: { type: 'check', logicalId: 'api' },
        },
      ])
      const ctx = createCommandContext({ force: true })

      await Pull.prototype.run.call(ctx as any)

      expect(await fs.readFile(file, 'utf8')).toContain('  alertChannels: [AlertChannel.fromId(9)],\n')
      expect(ctx.logged.join('\n')).not.toContain('Not updated')
    })

    describe('named by Checkly', () => {
      const addition = () => [
        owner([{ path: path('9'), origin: 'unmanaged', before: subscription('9') }], [7, 9]),
        {
          type: 'alert-channel-subscription', logicalId: 'unmanaged/check/api/0', physicalId: 0, action: 'DELETE',
          origin: 'unmanaged', foldedInto: { type: 'check', logicalId: 'api' },
        } satisfies DiffEntry,
      ]
      /** The preview's auxiliary entry naming channel 9. */
      const named = (name: string): AuxiliaryResourceSync[] =>
        [{ type: 'alert-channel', physicalId: 9, payload: { id: 9, name } }]

      it('names an alert channel it adds to a multi-line list by fromId()', async () => {
        await declareChannels('alertChannels: [\n    AlertChannel.fromId(7),\n  ]', [7])
        planResolves(addition(), named('On-call Slack'))
        const ctx = createCommandContext({ force: true })

        await Pull.prototype.run.call(ctx as any)

        expect(await fs.readFile(file, 'utf8')).toContain(
          '  alertChannels: [\n    AlertChannel.fromId(7),\n    AlertChannel.fromId(9), // On-call Slack\n  ],\n')
        // The first plan, which the token is taken from, carries no names.
        const nameReferences = vi.mocked(planWriteBack).mock.calls.map(([options]) => options.nameReferences)
        expect(nameReferences).toEqual([undefined, true])
      })

      it('confirms a pinned pull whose names changed since, writing the names it reads now', async () => {
        await declareChannels('alertChannels: [\n    AlertChannel.fromId(7),\n  ]', [7])
        planResolves(addition(), named('Before'))
        const token = await pinnedToken()
        planResolves(addition(), named('After'))
        const ctx = createCommandContext({ 'force': true, 'plan-token': token })

        await Pull.prototype.run.call(ctx as any)

        expect(await fs.readFile(file, 'utf8')).toContain('    AlertChannel.fromId(9), // After\n')
      })

      it('plans the named edits from the texts the token covers, leaving a file edited meanwhile alone', async () => {
        await declareChannels('alertChannels: [\n    AlertChannel.fromId(7),\n  ]', [7])
        planResolves(addition(), named('On-call Slack'))
        const edited = (await fs.readFile(file, 'utf8')).replace('name: \'API\'', 'name: \'Edited\'')
        // The file changes on disk after the plan the token is taken from read it.
        const plan = vi.mocked(planWriteBack).getMockImplementation()!
        vi.mocked(planWriteBack).mockImplementationOnce(async options => {
          const unnamed = await plan(options)
          await fs.writeFile(file, edited, 'utf8')
          return unnamed
        })
        const ctx = createCommandContext({ force: true })

        await expect(Pull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

        expect(vi.mocked(applyWriteBack).mock.calls[0][0].files[0].original).not.toContain('Edited')
        expect(ctx.style.longError).toHaveBeenCalledWith(
          'Could not update your code.', expect.stringContaining('changed since the plan was made'), expect.anything())
        expect(await fs.readFile(file, 'utf8')).toBe(edited)
      })

      it('writes the element without a name when the preview names no channel', async () => {
        await declareChannels('alertChannels: [\n    AlertChannel.fromId(7),\n  ]', [7])
        planResolves(addition())
        const ctx = createCommandContext({ force: true })

        await Pull.prototype.run.call(ctx as any)

        expect(await fs.readFile(file, 'utf8')).toContain('    AlertChannel.fromId(9),\n  ],\n')
      })
    })

    it('still lists a switch-off only the relation\'s entry reports, beside an addition it writes', async () => {
      // An older Checkly reports the switch-off of channel 7 on the
      // subscription alone, folding it onto the check as the code's.
      await declareChannels('alertChannels: [AlertChannel.fromId(7)]', [7])
      planResolves([
        owner([
          { path: path('7'), origin: 'code', after: subscription('7') },
          { path: path('9'), origin: 'unmanaged', before: subscription('9') },
        ], [7, 9]),
        subscriptionEntry(7, {
          action: 'UPDATE', changes: [{ path: '/activated', origin: 'remote', before: true, after: false }],
        }),
      ])
      const ctx = createCommandContext({ force: true })

      await Pull.prototype.run.call(ctx as any)

      expect(await fs.readFile(file, 'utf8'))
        .toContain('  alertChannels: [AlertChannel.fromId(7), AlertChannel.fromId(9)],\n')
      expect(ctx.logged.join('\n')).toContain('! ApiCheck api  api.check.ts\n    alert channel subscriptions changed in Checkly')
    })

    it('lists a subscription the code declares outside the list, beside an addition it writes', async () => {
      await declareChannels('alertChannels: [AlertChannel.fromId(9)]', [9])
      new EmailAlertChannel('ops', { address: 'ops@example.com' })
      new AlertChannelSubscription('my-sub', {
        alertChannelId: Ref.from('ops'), checkId: Ref.from('api'), activated: true,
      })
      planResolves([
        owner([
          {
            path: `/alertChannels/${setIdentityDigest({ $ref: 'ops' }).slice(0, 6)}`,
            origin: 'remote',
            before: { alertChannel: { $ref: 'ops' }, activated: true },
          },
          { path: path('10'), origin: 'unmanaged', before: subscription('10') },
        ], [9, 10]),
        { type: 'alert-channel', logicalId: 'ops', physicalId: 11, action: 'UNCHANGED' },
        {
          type: 'alert-channel-subscription', logicalId: 'my-sub', action: 'CREATE', origin: 'remote',
          foldedInto: { type: 'check', logicalId: 'api' },
        },
      ])
      const ctx = createCommandContext({ force: true })

      await Pull.prototype.run.call(ctx as any)

      expect(await fs.readFile(file, 'utf8'))
        .toContain('  alertChannels: [AlertChannel.fromId(9), AlertChannel.fromId(10)],\n')
      expect(ctx.logged.join('\n')).toContain('! ApiCheck api  api.check.ts\n    alert channel subscriptions changed in Checkly')
    })

    it('lists a removal it refuses once, by its reason', async () => {
      await declareChannels('alertChannels: channels', [7])
      planResolves([
        owner([{ path: path('7'), origin: 'remote', before: subscription('7') }], []),
        removedSubscription,
      ])
      const ctx = createCommandContext()

      await Pull.prototype.run.call(ctx as any)

      const printed = ctx.logged.join('\n')
      expect(printed).toContain([
        '! ApiCheck api  api.check.ts',
        '    alertChannels  alertChannels is not a literal list this tool can edit (the variable channels); '
        + 'edit it by hand',
        '',
      ].join('\n'))
      expect(printed).not.toContain('alert channel subscriptions changed in Checkly')
      expect(printed).toContain('Nothing in the code could be updated automatically, so nothing was changed.')
    })
  })

  it('lists a check deleted in Checkly once, not again for the relations it lost', async () => {
    planResolves([
      deletedInCheckly,
      {
        type: 'alert-channel-subscription', logicalId: 'gone#ops', action: 'CREATE', origin: 'remote',
        foldedInto: { type: 'check', logicalId: 'gone' },
      },
    ])
    const ctx = createCommandContext()

    await Pull.prototype.run.call(ctx as any)

    const printed = ctx.logged.join('\n')
    expect(printed).toContain('deleted in Checkly')
    expect(printed).not.toContain('alert channel subscriptions changed in Checkly')
  })

  it('does not claim nothing changed when some resources could not be checked', async () => {
    planResolves([{ ...codeEdit, basis: 'live' }])
    const ctx = createCommandContext()

    await Pull.prototype.run.call(ctx as any)

    expect(ctx.logged).toEqual(['Nothing to pull: none of the resources that could be checked was changed in Checkly.'])
  })

  it('says there is nothing to pull when only the code changed, without asking', async () => {
    vi.mocked(detectCliMode).mockReturnValue('agent')
    planResolves([codeEdit])
    const ctx = createCommandContext()

    await Pull.prototype.run.call(ctx as any)

    expect(ctx.logged).toEqual(['Nothing was changed in Checkly since the last deploy of project "My Project".'])
    expect(prompts).not.toHaveBeenCalled()
    expect(applyWriteBack).not.toHaveBeenCalled()
  })

  it('lists a resource deleted in Checkly, which it cannot pull, and changes nothing', async () => {
    planResolves([deletedInCheckly])
    const ctx = createCommandContext()

    await Pull.prototype.run.call(ctx as any)

    const printed = ctx.logged.join('\n')
    expect(printed).toContain([
      'Not updated · edit these by hand',
      '',
      '! Check gone',
      '    deleted in Checkly; remove it from your code, or deploy to create it again',
    ].join('\n'))
    expect(printed).toContain('Nothing in the code could be updated automatically, so nothing was changed.')
    expect(prompts).not.toHaveBeenCalled()
    expect(applyWriteBack).not.toHaveBeenCalled()
  })

  it('lists what it cannot update and changes nothing when nothing can be written', async () => {
    await fs.writeFile(file, SOURCE.replace('name: \'API\'', 'name: title'), 'utf8')
    planResolves([{ ...remoteEdit, changes: [remoteEdit.changes![0]] }])
    const ctx = createCommandContext()

    await Pull.prototype.run.call(ctx as any)

    const printed = ctx.logged.join('\n')
    expect(printed).toContain('Not updated · edit these by hand')
    expect(printed).toContain('name is the variable title, not a plain literal')
    expect(printed).toContain('Nothing in the code could be updated automatically, so nothing was changed.')
    expect(applyWriteBack).not.toHaveBeenCalled()
  })

  it('warns about resources it could not check for changes made in Checkly', async () => {
    planResolves([{ ...remoteEdit, basis: 'live' }])
    const ctx = createCommandContext({ force: true })

    await Pull.prototype.run.call(ctx as any)

    expect(ctx.style.longWarning).toHaveBeenCalledWith(
      '1 resource could not be checked for changes made in Checkly.',
      expect.stringContaining('no earlier planned deploy'),
    )
  })

  it('stops on validation errors before asking Checkly anything', async () => {
    vi.spyOn(project, 'validate').mockImplementation(diagnostics => {
      diagnostics.add(new ErrorDiagnostic({ title: 'Broken', message: 'broken' }))
      return Promise.resolve()
    })
    const ctx = createCommandContext()

    await expect(Pull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(api.projects.preview).not.toHaveBeenCalled()
  })

  it('fails when the API cannot report changes made in Checkly', async () => {
    vi.mocked(api.projects.preview).mockRejectedValue(new ProjectPreviewNotSupportedError())
    const ctx = createCommandContext()

    await expect(Pull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(ctx.style.longError).toHaveBeenCalledWith(
      'This Checkly API cannot report changes made in Checkly, so nothing can be pulled.',
      expect.any(String),
    )
  })

  it('fails with Checkly\'s own words when it refuses the payload', async () => {
    const refusal = new ValidationError({ statusCode: 400, error: 'Bad Request', message: 'No runner offers Node.js 12.' })
    vi.mocked(api.projects.preview).mockRejectedValue(refusal)
    const ctx = createCommandContext()

    await expect(Pull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(ctx.style.longError).toHaveBeenCalledWith('Could not check what was changed in Checkly.', refusal)
  })

  it('fails when deploy plans are switched off', async () => {
    vi.mocked(api.projects.preview).mockRejectedValue(new ProjectPlanDisabledError())
    const ctx = createCommandContext()

    await expect(Pull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(ctx.style.longError).toHaveBeenCalledWith(
      'Checkly has deploy plans switched off at the moment, so nothing can be pulled.',
      'Checkly has deploy plans switched off at the moment.',
    )
  })

  it('reports a write that fails, with what has to be edited by hand', async () => {
    planResolves([remoteEdit, deletedInCheckly])
    vi.mocked(applyWriteBack).mockRejectedValueOnce(new Error('Could not write api.check.ts: EACCES. No file was changed.'))
    const ctx = createCommandContext({ force: true })

    await expect(Pull.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

    expect(ctx.style.longError).toHaveBeenCalledWith(
      'Could not update your code.',
      'Could not write api.check.ts: EACCES. No file was changed.',
      { cause: expect.any(Error) },
    )
    expect(ctx.loggedToStderr.join('\n')).toContain('deleted in Checkly')
    expect(ctx.logged.join('\n')).not.toContain('Updated')
  })
})
