import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, it, expect } from 'vitest'

import {
  getAutoIncludes,
  getPlaywrightVersionFromPackage,
  PlaywrightProjectBundle,
  PlaywrightProjectBundler,
  resolvePlaywrightVersion,
} from '../playwright-project-bundler.js'
import { PackageManager, PNpmDetector } from '../check-parser/package-files/package-manager.js'
import { Package, Workspace } from '../check-parser/package-files/workspace.js'
import { Err, Ok } from '../check-parser/package-files/result.js'
import { Session } from '../../constructs/session.js'

// A promise we can resolve from the outside, to hold a bundle "in flight"
// while we issue concurrent calls — keeps the dedup test deterministic.
function deferred<T> () {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(res => {
    resolve = res
  })
  return { promise, resolve }
}

// Subclass that stubs the real bundling so we can count how many times it runs
// and control its timing, without needing a full Session/filesystem setup.
class CountingBundler extends PlaywrightProjectBundler {
  calls: Array<{ config: string, include: string[] }> = []
  #gate?: Promise<void>

  constructor (gate?: Promise<void>) {
    super()
    this.#gate = gate
  }

  protected async bundleProject (config: string, include: string[]): Promise<PlaywrightProjectBundle> {
    this.calls.push({ config, include })
    if (this.#gate) {
      await this.#gate
    }
    return {
      browsers: [],
      relativePlaywrightConfigPath: config,
      playwrightVersion: '1.0.0',
      files: [],
      importedPackages: [],
    }
  }
}

describe('PlaywrightProjectBundler cache', () => {
  it('runs the bundle once for concurrent calls with the same config and include', async () => {
    const gate = deferred<void>()
    const bundler = new CountingBundler(gate.promise)

    const results = Promise.all([
      bundler.bundle('pw.config.ts', ['a/**']),
      bundler.bundle('pw.config.ts', ['a/**']),
      bundler.bundle('pw.config.ts', ['a/**']),
    ])

    gate.resolve()
    await results

    expect(bundler.calls).toHaveLength(1)
  })

  it('reuses the cached result on sequential calls with the same key', async () => {
    const bundler = new CountingBundler()

    const first = await bundler.bundle('pw.config.ts', ['a/**'])
    const second = await bundler.bundle('pw.config.ts', ['a/**'])

    expect(bundler.calls).toHaveLength(1)
    // Same resolved object is shared across callers.
    expect(second).toBe(first)
  })

  it('bundles separately for different include patterns', async () => {
    const bundler = new CountingBundler()

    await bundler.bundle('pw.config.ts', ['a/**'])
    await bundler.bundle('pw.config.ts', ['b/**'])

    expect(bundler.calls).toHaveLength(2)
  })

  it('bundles separately for different config paths', async () => {
    const bundler = new CountingBundler()

    await bundler.bundle('a/pw.config.ts', [])
    await bundler.bundle('b/pw.config.ts', [])

    expect(bundler.calls).toHaveLength(2)
  })
})

describe('getAutoIncludes()', () => {
  const basePath = path.resolve('/project')
  const makePm = (name: string): PackageManager => ({
    name,
    representativeLockfiles: [],
    representativeConfigFile: undefined,
    installCommand: () => ({ executable: name, args: ['install'], unsafeDisplayCommand: `${name} install` }),
    execCommand: (args: string[]) => ({ executable: name, args, unsafeDisplayCommand: `${name} ${args.join(' ')}` }),
    lookupWorkspace: () => Promise.resolve(undefined),
    detector: () => ({}) as any,
  })

  it('should return patches/*.patch for pnpm', () => {
    const result = getAutoIncludes(basePath, basePath, makePm('pnpm'), [])
    expect(result).toEqual(['patches/*.patch'])
  })

  it('should return patches/*.patch for bun', () => {
    const result = getAutoIncludes(basePath, basePath, makePm('bun'), [])
    expect(result).toEqual(['patches/*.patch'])
  })

  it('should return empty for npm', () => {
    const result = getAutoIncludes(basePath, basePath, makePm('npm'), [])
    expect(result).toEqual([])
  })

  it('should return .yarn/patches/*.patch for yarn', () => {
    const result = getAutoIncludes(basePath, basePath, makePm('yarn'), [])
    expect(result).toEqual(['.yarn/patches/*.patch'])
  })

  it('should skip when user already includes .yarn/patches/*.patch', () => {
    const result = getAutoIncludes(basePath, basePath, makePm('yarn'), ['.yarn/patches/*.patch'])
    expect(result).toEqual([])
  })

  it('should not let a sibling directory suppress the pnpm auto-include', () => {
    // `patches-archive` shares the `patches` prefix but is a different
    // directory; only includes at or under the patches dir count.
    const result = getAutoIncludes(basePath, basePath, makePm('pnpm'), ['patches-archive/*.patch'])
    expect(result).toEqual(['patches/*.patch'])
  })

  it('should not let a sibling directory suppress the yarn auto-include', () => {
    const result = getAutoIncludes(basePath, basePath, makePm('yarn'), ['.yarn/patches-archive/*.patch'])
    expect(result).toEqual(['.yarn/patches/*.patch'])
  })

  it('should skip when user already includes patches/*.patch', () => {
    const result = getAutoIncludes(basePath, basePath, makePm('pnpm'), ['patches/*.patch'])
    expect(result).toEqual([])
  })

  it('should skip when user already includes a patches/ subpath', () => {
    const result = getAutoIncludes(basePath, basePath, makePm('pnpm'), ['patches/some-patch.patch'])
    expect(result).toEqual([])
  })

  it('should skip when user includes ./patches/**', () => {
    const result = getAutoIncludes(basePath, basePath, makePm('pnpm'), ['./patches/**'])
    expect(result).toEqual([])
  })

  it('should skip when user includes absolute patches path', () => {
    const result = getAutoIncludes(basePath, basePath, makePm('pnpm'), [path.join(basePath, 'patches/**')])
    expect(result).toEqual([])
  })

  it('should return relative pattern when globCwd is a subdirectory', () => {
    const globCwd = path.resolve('/project/packages/app')
    const result = getAutoIncludes(basePath, globCwd, makePm('pnpm'), [])
    expect(result).toEqual(['../../patches/*.patch'])
  })

  it('should detect alreadyIncluded when patterns are relative to globCwd', () => {
    const globCwd = path.resolve('/project/packages/app')
    const result = getAutoIncludes(basePath, globCwd, makePm('pnpm'), ['../../patches/foo.patch'])
    expect(result).toEqual([])
  })
})

describe('getPlaywrightVersionFromPackage()', () => {
  it('should throw error when playwright package is not found', async () => {
    const nonExistentDir = '/tmp/non-existent-dir'
    await expect(getPlaywrightVersionFromPackage(nonExistentDir)).rejects.toThrow()
  })

  it('should get version from installed playwright package', async () => {
    // Use the current working directory which should have playwright installed
    const currentDir = process.cwd()
    const version = await getPlaywrightVersionFromPackage(currentDir)

    // Should return a valid semver version
    expect(version).toMatch(/^\d+\.\d+\.\d+/)
  })
})

describe('resolvePlaywrightVersion()', () => {
  afterEach(() => {
    Session.reset()
  })

  // Builds a single-package project on disk with a pnpm lockfile pinning one
  // version and an *installed* node_modules pinning a different one, then wires
  // up Session as project-parser would. This reproduces a local install that
  // has drifted from the lockfile (e.g. switching branches without
  // reinstalling), where the lockfile must win over the stale install.
  async function setupProject (
    lockfileVersion: string,
    installedVersion: string,
    { environmentDocument = false } = {},
  ): Promise<string> {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'checkly-pw-version-')),
    )

    await fs.writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({
        name: 'project',
        version: '1.0.0',
        devDependencies: { '@playwright/test': '^1.40.0' },
      }),
    )

    // pnpm 12 leads with a separate environment document that pins pnpm
    // itself when package.json has a packageManager field.
    const envDocument = environmentDocument
      ? `---\n`
      + `lockfileVersion: '9.0'\n`
      + `importers:\n`
      + `  .:\n`
      + `    packageManagerDependencies:\n`
      + `      pnpm:\n`
      + `        specifier: 12.3.4\n`
      + `        version: 12.3.4\n`
      + `\n---\n`
      : ''
    await fs.writeFile(
      path.join(root, 'pnpm-lock.yaml'),
      envDocument
      + `lockfileVersion: '9.0'\n`
      + `importers:\n`
      + `  .:\n`
      + `    devDependencies:\n`
      + `      '@playwright/test':\n`
      + `        specifier: ^1.40.0\n`
      + `        version: ${lockfileVersion}\n`,
    )

    const installedDir = path.join(root, 'node_modules', '@playwright', 'test')
    await fs.mkdir(installedDir, { recursive: true })
    await fs.writeFile(
      path.join(installedDir, 'package.json'),
      JSON.stringify({ name: '@playwright/test', version: installedVersion }),
    )

    const workspace = new Workspace({
      root: new Package({ name: 'project', path: root }),
      packages: [],
      lockfile: Ok(path.join(root, 'pnpm-lock.yaml')),
      configFile: Err(new Error('none')),
    })

    Session.packageManager = new PNpmDetector()
    Session.workspace = Ok(workspace)

    return root
  }

  it('prefers the lockfile version over the installed node_modules version', async () => {
    const root = await setupProject('1.41.0', '1.40.0')
    const version = await resolvePlaywrightVersion(root)
    expect(version).toBe('1.41.0')
  })

  it('reads the lockfile version from a pnpm 12 lockfile with an environment document', async () => {
    const root = await setupProject('1.41.0', '1.40.0', { environmentDocument: true })
    const version = await resolvePlaywrightVersion(root)
    expect(version).toBe('1.41.0')
  })

  it('falls back to the installed package when no workspace lockfile is available', async () => {
    // Session left at its default (no workspace), so the lockfile path is
    // skipped and we read the installed package in the cwd.
    const version = await resolvePlaywrightVersion(process.cwd())
    expect(version).toMatch(/^\d+\.\d+\.\d+/)
  })

  it('resolves the enclosing member version for a nested non-declaring config package', async () => {
    // Workspace where `other-package` (holding the Playwright config) is
    // physically nested inside `some-package` and declares no @playwright/test.
    // Node resolves the version from the enclosing `some-package` (1.41.0), not
    // the root (1.40.0) — and so must we.
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'checkly-pw-nested-')),
    )
    const somePackage = path.join(root, 'packages', 'some-package')
    const otherPackage = path.join(somePackage, 'more-packages', 'other-package')
    await fs.mkdir(otherPackage, { recursive: true })

    await fs.writeFile(path.join(root, 'package.json'),
      JSON.stringify({ name: 'root', version: '1.0.0', devDependencies: { '@playwright/test': '1.40.0' } }))
    await fs.writeFile(path.join(somePackage, 'package.json'),
      JSON.stringify({ name: 'some-package', version: '1.0.0', dependencies: { '@playwright/test': '1.41.0' } }))
    await fs.writeFile(path.join(otherPackage, 'package.json'),
      JSON.stringify({ name: 'other-package', version: '1.0.0' }))

    await fs.writeFile(
      path.join(root, 'pnpm-lock.yaml'),
      `lockfileVersion: '9.0'\n`
      + `importers:\n`
      + `  .:\n`
      + `    devDependencies:\n`
      + `      '@playwright/test':\n`
      + `        specifier: 1.40.0\n`
      + `        version: 1.40.0\n`
      + `  packages/some-package:\n`
      + `    dependencies:\n`
      + `      '@playwright/test':\n`
      + `        specifier: 1.41.0\n`
      + `        version: 1.41.0\n`
      + `  packages/some-package/more-packages/other-package: {}\n`,
    )

    const workspace = new Workspace({
      root: new Package({ name: 'root', path: root }),
      packages: [
        new Package({ name: 'some-package', path: somePackage }),
        new Package({ name: 'other-package', path: otherPackage }),
      ],
      lockfile: Ok(path.join(root, 'pnpm-lock.yaml')),
      configFile: Err(new Error('none')),
    })

    Session.packageManager = new PNpmDetector()
    Session.workspace = Ok(workspace)

    const version = await resolvePlaywrightVersion(otherPackage)
    expect(version).toBe('1.41.0')
  })
})
