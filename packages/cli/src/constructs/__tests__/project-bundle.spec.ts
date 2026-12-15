import path from 'node:path'

import { describe, it, expect, beforeEach } from 'vitest'

import { EmailAlertChannel } from '../email-alert-channel.js'
import { Project } from '../project.js'
import { resolveSourceFile } from '../project-bundle.js'
import { Session } from '../session.js'
import { Bundler } from '../../services/check-parser/bundler.js'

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
  })
})
