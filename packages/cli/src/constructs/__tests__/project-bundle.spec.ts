import path from 'node:path'

import { describe, it, expect, beforeEach } from 'vitest'

import { ApiCheck } from '../api-check.js'
import { Dashboard } from '../dashboard.js'
import { EmailAlertChannel } from '../email-alert-channel.js'
import { MaintenanceWindow } from '../maintenance-window.js'
import { Project } from '../project.js'
import { pathInRepository, resolveSourceFile } from '../project-bundle.js'
import { Session } from '../session.js'
import { StatusPageV3 } from '../status-page-v3.js'
import { StatusPageV3AutomationRule } from '../status-page-v3-automation-rule.js'
import { Bundler } from '../../services/check-parser/bundler.js'
import { SourceIndex } from '../../services/deploy-diff/source-index.js'
import { deployConstructVariables } from '../../services/deploy-diff/variable-names.js'

const repoRoot = path.resolve('/home/user/repo')

async function bundleProject () {
  const bundler = await Bundler.create({ cacheHash: 'foo' })
  return Session.project!.bundle(bundler)
}

describe('resolveSourceFile()', () => {
  it('returns the file relative to the repository root', () => {
    expect(resolveSourceFile(repoRoot, path.join(repoRoot, 'src', '__checks__', 'api.check.ts')))
      .toBe('src/__checks__/api.check.ts')
  })

  it('is undefined without a repository root', () => {
    expect(resolveSourceFile(undefined, path.join(repoRoot, 'api.check.ts'))).toBeUndefined()
  })

  it('is undefined without a declaring file', () => {
    expect(resolveSourceFile(repoRoot, undefined)).toBeUndefined()
  })

  it('is undefined for a file outside the repository', () => {
    expect(resolveSourceFile(repoRoot, path.resolve('/home/user/elsewhere/api.check.ts'))).toBeUndefined()
    expect(resolveSourceFile(repoRoot, repoRoot)).toBeUndefined()
  })

  it('keeps a repository entry whose name merely starts with two dots', () => {
    expect(resolveSourceFile(repoRoot, path.join(repoRoot, '..dotted', 'api.check.ts')))
      .toBe('..dotted/api.check.ts')
  })

  it('uses posix separators for Windows paths', () => {
    expect(resolveSourceFile('C:\\repo', 'C:\\repo\\src\\api.check.ts', path.win32))
      .toBe('src/api.check.ts')
  })

  it('is undefined for a file on another Windows drive', () => {
    expect(resolveSourceFile('C:\\repo', 'D:\\other\\api.check.ts', path.win32)).toBeUndefined()
  })
})

describe('pathInRepository()', () => {
  it('is the base path relative to the repository root, \'\' for the root itself', () => {
    expect(pathInRepository(repoRoot, repoRoot)).toBe('')
    expect(pathInRepository(repoRoot, path.join(repoRoot, 'packages', 'web'))).toBe('packages/web')
  })

  it('is undefined without a repository root or a base path', () => {
    expect(pathInRepository(undefined, repoRoot)).toBeUndefined()
    expect(pathInRepository(repoRoot, undefined)).toBeUndefined()
  })

  it('is undefined for a base path outside the repository, as a source file there is', () => {
    expect(pathInRepository(repoRoot, path.resolve('/home/user'))).toBeUndefined()
    expect(pathInRepository(repoRoot, path.resolve('/home/user/elsewhere'))).toBeUndefined()
    // A checkout reached through a link the repository root resolves through
    // names another path: the base path and its source files are left out alike.
    const linked = path.resolve('/home/user/link-to-repo')
    expect(pathInRepository(repoRoot, linked)).toBeUndefined()
    expect(resolveSourceFile(repoRoot, path.join(linked, 'api.check.ts'))).toBeUndefined()
  })

  it('uses posix separators for Windows paths, and leaves out another drive', () => {
    expect(pathInRepository('C:\\repo', 'C:\\repo\\packages\\web', path.win32)).toBe('packages/web')
    expect(pathInRepository('C:\\repo', 'C:\\repo', path.win32)).toBe('')
    expect(pathInRepository('C:\\repo', 'D:\\repo', path.win32)).toBeUndefined()
  })
})

describe('ProjectBundle.synthesize()', () => {
  beforeEach(() => {
    Session.reset()
    Session.project = new Project('project-id', {
      name: 'Test Project',
      repoUrl: 'https://github.com/checkly/checkly-cli',
    })
  })

  function declareAlertChannel (logicalId: string, checkFileAbsolutePath: string | undefined) {
    Session.checkFileAbsolutePath = checkFileAbsolutePath
    try {
      return new EmailAlertChannel(logicalId, { address: 'alerts@example.com' })
    } finally {
      Session.checkFileAbsolutePath = undefined
    }
  }

  it('reports each resource\'s source file relative to the repository root', async () => {
    declareAlertChannel('email', path.join(repoRoot, 'src', 'alerts', 'email.ts'))

    const { resources } = (await bundleProject()).synthesize({ repoRoot })

    expect(resources).toEqual([
      expect.objectContaining({ logicalId: 'email', sourceFile: 'src/alerts/email.ts' }),
    ])
  })

  it('reports the config file for constructs declared in checkly.config.ts', async () => {
    declareAlertChannel('email', path.join(repoRoot, 'checkly.config.ts'))

    const { resources } = (await bundleProject()).synthesize({ repoRoot })

    expect(resources).toEqual([
      expect.objectContaining({ logicalId: 'email', sourceFile: 'checkly.config.ts' }),
    ])
  })

  it('omits sourceFile without a repository root', async () => {
    declareAlertChannel('email', path.join(repoRoot, 'src', 'email.ts'))

    const { resources } = (await bundleProject()).synthesize()

    expect(resources).toHaveLength(1)
    expect(resources[0]).not.toHaveProperty('sourceFile')
  })

  it('omits sourceFile for constructs declared outside the repository', async () => {
    declareAlertChannel('outside', path.resolve('/home/user/elsewhere/email.ts'))
    declareAlertChannel('unknown', undefined)

    const { resources } = (await bundleProject()).synthesize({ repoRoot })

    expect(resources).toHaveLength(2)
    for (const resource of resources) {
      expect(resource).not.toHaveProperty('sourceFile')
    }
  })

  it('keeps sourceFile on the envelope rather than in the payload', async () => {
    declareAlertChannel('email', path.join(repoRoot, 'src', 'email.ts'))

    const { resources } = (await bundleProject()).synthesize({ repoRoot })

    expect(resources[0].payload).not.toHaveProperty('sourceFile')
  })

  describe('basePath', () => {
    it('reports the project\'s base path relative to the repository root, \'\' for the root', async () => {
      declareAlertChannel('email', path.join(repoRoot, 'src', 'email.ts'))
      const bundle = await bundleProject()

      expect(bundle.synthesize({ repoRoot, absoluteBasePath: repoRoot }).project).toEqual({
        logicalId: 'project-id',
        name: 'Test Project',
        repoUrl: 'https://github.com/checkly/checkly-cli',
        basePath: '',
      })
      expect(bundle.synthesize({ repoRoot, absoluteBasePath: path.join(repoRoot, 'packages', 'web') }).project)
        .toHaveProperty('basePath', 'packages/web')
    })

    it('omits it without a repository root or a base path, and for a base path outside the repository', async () => {
      declareAlertChannel('email', path.join(repoRoot, 'src', 'email.ts'))
      const bundle = await bundleProject()

      expect(bundle.synthesize({ absoluteBasePath: repoRoot }).project).not.toHaveProperty('basePath')
      // `checkly pull` gives the repository root but no base path.
      expect(bundle.synthesize({ repoRoot }).project).not.toHaveProperty('basePath')
      expect(bundle.synthesize({ repoRoot, absoluteBasePath: path.resolve('/home/user/elsewhere') }).project)
        .not.toHaveProperty('basePath')
    })
  })

  describe('constructVariable', () => {
    const variables = (filePath: string) => new Map([
      ['alert-channel:email', { name: 'ops', filePath, kind: 'named' as const }],
    ])

    it('reports a construct\'s variable with its file relative to the repository root', async () => {
      declareAlertChannel('email', path.join(repoRoot, 'src', 'alerts', 'email.ts'))
      declareAlertChannel('other', path.join(repoRoot, 'src', 'alerts', 'email.ts'))

      const { resources } = (await bundleProject())
        .synthesize({ repoRoot, constructVariables: variables(path.join(repoRoot, 'src', 'alerts', 'index.ts')) })

      expect(resources.find(({ logicalId }) => logicalId === 'email')).toMatchObject({
        sourceFile: 'src/alerts/email.ts',
        constructVariable: { name: 'ops', file: 'src/alerts/index.ts', kind: 'named' },
      })
      expect(resources.find(({ logicalId }) => logicalId === 'email')!.payload).not.toHaveProperty('constructVariable')
      // A construct without a binding has no key at all.
      expect(resources.find(({ logicalId }) => logicalId === 'other')).not.toHaveProperty('constructVariable')
    })

    it('carries the declaring file\'s own variable of an aliased export', async () => {
      declareAlertChannel('email', path.join(repoRoot, 'src', 'email.ts'))
      const filePath = path.join(repoRoot, 'src', 'email.ts')
      const { resources } = (await bundleProject()).synthesize({
        repoRoot,
        constructVariables: new Map([['alert-channel:email', { name: 'ops', filePath, kind: 'named', local: 'opsEmail' }]]),
      })
      expect(resources[0].constructVariable).toEqual({ name: 'ops', file: 'src/email.ts', kind: 'named', local: 'opsEmail' })
    })

    it('omits it without a repository root, or for a file outside the repository', async () => {
      declareAlertChannel('email', path.join(repoRoot, 'src', 'email.ts'))
      const bundle = await bundleProject()

      expect(bundle.synthesize({ constructVariables: variables(path.join(repoRoot, 'src', 'email.ts')) })
        .resources[0]).not.toHaveProperty('constructVariable')
      expect(bundle.synthesize({ repoRoot, constructVariables: variables(path.resolve('/home/user/elsewhere/a.ts')) })
        .resources[0]).not.toHaveProperty('constructVariable')
    })

    it('omits it for a file path with a backslash or a control character', async () => {
      declareAlertChannel('email', path.join(repoRoot, 'src', 'email.ts'))
      const bundle = await bundleProject()

      // On Windows a backslash separates segments, so only POSIX can hold one in a file name.
      const backslash = process.platform === 'win32' ? [] : ['back\\slash.ts']
      for (const name of [...backslash, 'line\nbreak.ts', 'nul\u0000.ts', 'del\u007f.ts']) {
        expect(bundle.synthesize({ repoRoot, constructVariables: variables(path.join(repoRoot, 'src', name)) })
          .resources[0]).not.toHaveProperty('constructVariable')
      }
    })

    it('omits it for a file path longer than Checkly accepts', async () => {
      declareAlertChannel('email', path.join(repoRoot, 'src', 'email.ts'))
      const bundle = await bundleProject()
      const deep = (length: number) => path.join(repoRoot, 'x'.repeat(length - 3), 'a.ts')

      expect(bundle.synthesize({ repoRoot, constructVariables: variables(deep(4096 - 2)) }).resources[0])
        .toMatchObject({ constructVariable: { file: `${'x'.repeat(4091)}/a.ts` } })
      expect(bundle.synthesize({ repoRoot, constructVariables: variables(deep(4096 - 1)) }).resources[0])
        .not.toHaveProperty('constructVariable')
    })

    it('carries the variable of a check, a dashboard, a maintenance window and an automation rule in a deploy payload', async () => {
      const filePath = path.join(repoRoot, 'src', 'monitoring.ts')
      Session.checkFileAbsolutePath = filePath
      const page = new StatusPageV3('page', { name: 'ACME', url: 'acme-status' })
      const constructs = [
        new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } }),
        new Dashboard('board', { customUrl: 'acme', header: 'ACME' }),
        new MaintenanceWindow('window', {
          name: 'Weekly',
          tags: ['database'],
          startsAt: new Date('2030-01-01T09:00:00.000Z'),
          endsAt: new Date('2030-01-01T10:00:00.000Z'),
        }),
        new StatusPageV3AutomationRule('rule', {
          statusPage: page,
          name: 'API down',
          firstUpdate: 'Investigating',
          lastUpdate: 'Resolved',
          tags: [],
          components: [],
        }),
      ]
      Session.checkFileAbsolutePath = undefined
      // The exports loading the project saw; the file itself cannot be read here.
      for (const { type, logicalId } of constructs) {
        Session.constructExports.push({ type, logicalId, filePath, exportName: `${logicalId}Variable` })
      }
      const constructVariables = deployConstructVariables(Session.project!, new SourceIndex(), repoRoot)

      const { resources } = (await bundleProject()).synthesize({ repoRoot, constructVariables })

      for (const { type, logicalId } of constructs) {
        expect(resources.find(resource => resource.type === type && resource.logicalId === logicalId), type)
          .toMatchObject({
            sourceFile: 'src/monitoring.ts',
            constructVariable: { name: `${logicalId}Variable`, file: 'src/monitoring.ts', kind: 'named' },
          })
      }
    })
  })
})
