import path from 'node:path'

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
  projects: {
    // A deploy previews first and sends what it previewed, so both calls see
    // the same synthesized resources.
    preview: vi.fn().mockResolvedValue({ planToken: 'v1.AAAAAAAAAAAAAAAAAAAAAA', diff: [] }),
    deploy: vi.fn().mockResolvedValue({ data: { diff: [] } }),
  },
  validateAuthentication: vi.fn().mockResolvedValue({ name: 'Test Account' }),
}))

vi.mock('../../services/checkly-config-loader', async () => {
  const { Diagnostics } = await import('../../constructs/diagnostics.js')
  return {
    loadChecklyConfig: vi.fn().mockResolvedValue({
      config: {
        logicalId: 'my-project',
        projectName: 'My Project',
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

vi.mock('../../services/check-parser/bundler', () => ({
  Bundler: {
    createForWorkspace: vi.fn().mockResolvedValue({
      isEmpty: true,
      updateMarker: vi.fn(),
      finalize: vi.fn().mockResolvedValue({ archiveFile: 'bundle.tgz', store: vi.fn() }),
    }),
  },
}))

import * as api from '../../rest/api.js'
import { ValidationError } from '../../rest/errors.js'
import { parseProject } from '../../services/project-parser.js'
import { getGitInformation, getGitRepoRoot } from '../../services/util.js'
import { Ok } from '../../services/check-parser/package-files/result.js'
import { EmailAlertChannel } from '../../constructs/email-alert-channel.js'
import { Project } from '../../constructs/project.js'
import { Session } from '../../constructs/session.js'
import Deploy from '../deploy.js'
import { createCommandContext as createSharedCommandContext } from './helpers/command-context.js'

const repoRoot = path.resolve('/home/user/repo')

function createCommandContext (overrides: Record<string, unknown> = {}) {
  return createSharedCommandContext({
    command: Deploy,
    parsed: {
      flags: {
        'force': true,
        'preview': false,
        'dry-run': false,
        // A planned run: the preview is what the source files are sent to first.
        'plan': true,
        'plan-token': undefined,
        'prune-unmanaged-relations': false,
        'preserve-resources': false,
        'cancel-in-progress-deployment': false,
        'output': false,
        'verbose': false,
        'config': undefined,
        'schedule-on-deploy': true,
        'verify-runtime-dependencies': true,
        'debug-bundle': false,
        'debug-bundle-output-file': './debug-bundle.json',
        ...overrides,
      },
      metadata: { flags: {} },
    },
    members: { account: { name: 'Test Account', runtimeId: 'runtime-default' } },
  })
}

function declareProject () {
  Session.reset()
  Session.workspace = Ok({} as any)
  const project = new Project('my-project', { name: 'My Project' })
  Session.project = project

  Session.checkFileAbsolutePath = path.join(repoRoot, 'src', 'alerts.ts')
  new EmailAlertChannel('in-repo', { address: 'alerts@example.com' })
  Session.checkFileAbsolutePath = path.resolve('/home/user/elsewhere/alerts.ts')
  new EmailAlertChannel('outside-repo', { address: 'alerts@example.com' })
  Session.checkFileAbsolutePath = undefined
  // The folder the project's stored script paths are relative to.
  Session.basePath = path.join(repoRoot, 'packages', 'web')
  // Loading the project saw the in-repo channel exported by its file.
  Session.constructExports.push({
    type: 'alert-channel', logicalId: 'in-repo', filePath: path.join(repoRoot, 'src', 'alerts.ts'), exportName: 'inRepo',
  })

  vi.mocked(parseProject).mockResolvedValue(project)
  return project
}

function deployedResources () {
  expect(api.projects.deploy).toHaveBeenCalledOnce()
  const [payload] = vi.mocked(api.projects.deploy).mock.calls[0]
  return payload.resources
}

describe('deploy source files', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getGitInformation).mockReturnValue(null)
    declareProject()
  })

  afterEach(() => {
    Session.reset()
  })

  it('sends each resource\'s source file relative to the git repository root', async () => {
    vi.mocked(getGitRepoRoot).mockReturnValue(repoRoot)

    await Deploy.prototype.run.call(createCommandContext() as any)

    const resources = deployedResources()
    expect(resources).toEqual(expect.arrayContaining([
      expect.objectContaining({ logicalId: 'in-repo', type: 'alert-channel', sourceFile: 'src/alerts.ts' }),
    ]))
    const outside = resources.find(resource => resource.logicalId === 'outside-repo')
    expect(outside).toBeDefined()
    expect(outside).not.toHaveProperty('sourceFile')
    expect(outside!.payload).not.toHaveProperty('sourceFile')
  })

  it('omits source files outside a git repository', async () => {
    vi.mocked(getGitRepoRoot).mockReturnValue(undefined)

    await Deploy.prototype.run.call(createCommandContext() as any)

    const resources = deployedResources()
    expect(resources).toHaveLength(2)
    for (const resource of resources) {
      expect(resource).not.toHaveProperty('sourceFile')
    }
  })

  describe('construct variables', () => {
    const PLAN = { planToken: 'v1.AAAAAAAAAAAAAAAAAAAAAA', diff: [] }
    const refusal = (message: string) => new ValidationError({ statusCode: 400, error: 'Bad Request', message })
    const variableOf = (resources: any[]) => resources.find(({ logicalId }) => logicalId === 'in-repo')?.constructVariable
    const sentTo = (call: typeof api.projects.preview | typeof api.projects.deploy) =>
      vi.mocked(call).mock.calls.map(([payload]) => variableOf(payload.resources))

    beforeEach(() => {
      vi.mocked(getGitRepoRoot).mockReturnValue(repoRoot)
      vi.mocked(api.projects.preview).mockResolvedValue(PLAN)
      vi.mocked(api.projects.deploy).mockResolvedValue({ data: { diff: [] } as any })
    })

    it('sends each referenceable construct\'s variable with the preview and the deploy', async () => {
      await Deploy.prototype.run.call(createCommandContext() as any)

      const expected = { name: 'inRepo', file: 'src/alerts.ts', kind: 'named' }
      expect(sentTo(api.projects.preview)).toEqual([expected])
      expect(sentTo(api.projects.deploy)).toEqual([expected])
      const outside = deployedResources().find(resource => resource.logicalId === 'outside-repo')
      expect(outside).not.toHaveProperty('constructVariable')
    })

    it('previews again without it when the API refuses it, and deploys the plan without it', async () => {
      vi.mocked(api.projects.preview)
        .mockRejectedValueOnce(refusal('"resources[0].constructVariable" is not allowed'))
        .mockResolvedValueOnce(PLAN)
      const ctx = createCommandContext()

      await Deploy.prototype.run.call(ctx as any)

      expect(sentTo(api.projects.preview)).toEqual([expect.any(Object), undefined])
      expect(sentTo(api.projects.deploy)).toEqual([undefined])
      // Only that field goes: the deploy keeps the fields of the preview era.
      expect(deployedResources()).toEqual(expect.arrayContaining([
        expect.objectContaining({ logicalId: 'in-repo', sourceFile: 'src/alerts.ts' }),
      ]))
      expect(ctx.style.longWarning).not.toHaveBeenCalled()
    })

    it('deploys again without it when the deploy refuses it', async () => {
      vi.mocked(api.projects.deploy)
        .mockRejectedValueOnce(refusal('"resources[0].constructVariable" is not allowed'))
        .mockResolvedValueOnce({ data: { diff: [] } as any })

      await Deploy.prototype.run.call(createCommandContext() as any)

      expect(sentTo(api.projects.deploy)).toEqual([expect.any(Object), undefined])
      expect(vi.mocked(api.projects.deploy).mock.calls[1][0].resources)
        .toEqual(expect.arrayContaining([expect.objectContaining({ sourceFile: 'src/alerts.ts' })]))
    })

    it('sends the project\'s base path relative to the repository root with the preview and the deploy', async () => {
      await Deploy.prototype.run.call(createCommandContext() as any)

      expect(vi.mocked(api.projects.preview).mock.calls[0][0].project).toHaveProperty('basePath', 'packages/web')
      expect(vi.mocked(api.projects.deploy).mock.calls[0][0].project).toHaveProperty('basePath', 'packages/web')
    })

    it('previews again without each of the base path and the variables as the API refuses it', async () => {
      // An API that knows neither field refuses one unknown key at a time.
      vi.mocked(api.projects.preview).mockImplementation(payload => {
        if ('basePath' in payload.project) {
          return Promise.reject(refusal('"project.basePath" is not allowed'))
        }
        if (payload.resources.some(resource => 'constructVariable' in resource)) {
          return Promise.reject(refusal('"resources[0].constructVariable" is not allowed'))
        }
        return Promise.resolve(PLAN)
      })

      await Deploy.prototype.run.call(createCommandContext() as any)

      // The first resend leaves out only the refused base path; the API then
      // refuses the variables, and the second resend leaves out both.
      expect(api.projects.preview).toHaveBeenCalledTimes(3)
      expect(sentTo(api.projects.preview)).toEqual([expect.any(Object), expect.any(Object), undefined])
      expect(vi.mocked(api.projects.preview).mock.calls[1][0].project).not.toHaveProperty('basePath')
      const deployed = vi.mocked(api.projects.deploy).mock.calls[0][0]
      expect(deployed.project).not.toHaveProperty('basePath')
      expect(sentTo(api.projects.deploy)).toEqual([undefined])
    })

    it('deploys an unplanned run in the older form when the API refuses the base path, then a field of the preview era', async () => {
      // An API older than the preview endpoint, refusing one unknown key at a time.
      vi.mocked(api.projects.deploy).mockImplementation(payload => {
        if ('basePath' in payload.project) {
          return Promise.reject(refusal('"project.basePath" is not allowed'))
        }
        if (payload.resources.some(resource => 'sourceFile' in resource)) {
          return Promise.reject(refusal('"resources[0].sourceFile" is not allowed'))
        }
        return Promise.resolve({ data: { diff: [] } as any })
      })
      const ctx = createCommandContext({ plan: false })

      await Deploy.prototype.run.call(ctx as any)

      expect(api.projects.preview).not.toHaveBeenCalled()
      expect(api.projects.deploy).toHaveBeenCalledTimes(3)
      // A refused base path does not take the variables with it; the older form does.
      expect(sentTo(api.projects.deploy)).toEqual([expect.any(Object), expect.any(Object), undefined])
      const [sent] = vi.mocked(api.projects.deploy).mock.calls[2]
      expect(sent.project).not.toHaveProperty('basePath')
      for (const resource of sent.resources) {
        expect(resource).not.toHaveProperty('constructVariable')
        expect(resource).not.toHaveProperty('sourceFile')
      }
      expect(ctx.style.longWarning).toHaveBeenCalledWith(
        expect.stringContaining('does not know the fields the preview endpoint added'),
        expect.any(String),
      )
    })

    it('fails on a refusal of another field as before, without asking again', async () => {
      vi.mocked(api.projects.preview).mockRejectedValue(refusal('"resources[0].payload.address" must be a valid email'))
      const ctx = createCommandContext()

      await expect(Deploy.prototype.run.call(ctx as any)).rejects.toThrow('EXIT_1')

      expect(api.projects.preview).toHaveBeenCalledOnce()
      expect(api.projects.deploy).not.toHaveBeenCalled()
    })
  })
})
