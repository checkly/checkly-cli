import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

import { loadChecklyConfig, defaultFilenames, resolveDependencyCacheVersion } from '../checkly-config-loader.js'
import { InvalidConfigError } from '../config-diagnostics.js'
import { splitConfigFilePath } from '../util.js'
import { Session } from '../../constructs/session.js'
import { CheckGroupV1 } from '../../constructs/check-group-v1.js'

const configDir = path.join(__dirname, 'fixtures', 'configs')

async function loadInvalidConfig (filename: string): Promise<InvalidConfigError> {
  const error = await loadChecklyConfig(configDir, [filename]).then(
    () => undefined,
    err => err,
  )
  expect(error).toBeInstanceOf(InvalidConfigError)
  return error
}

describe('loadChecklyConfig()', () => {
  it('config file should export an object', async () => {
    await expect(loadChecklyConfig(configDir, ['no-export-config.js']))
      .rejects.toThrow(`Property "logicalId" is required and must be set`)
  })
  it('config file should export an object with projectName and logicalId', async () => {
    await expect(loadChecklyConfig(configDir, ['no-logical-id-config.js']))
      .rejects.toThrow(`Property "logicalId" is required and must be set`)
  })
  it('reports all config errors in a single run', async () => {
    const error = await loadInvalidConfig('multiple-errors.js')
    expect(error.diagnostics.isFatal()).toBe(true)
    expect(error.diagnostics.observations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        message: expect.stringContaining(`Property "logicalId" is required and must be set`),
      }),
      expect.objectContaining({
        message: expect.stringContaining(`The value provided for property "bundle" is not valid`),
      }),
      expect.objectContaining({
        message: expect.stringContaining(`Property "runner.registires" is not supported`),
      }),
    ]))
  })
  it('attributes diagnostics to the config file', async () => {
    const error = await loadInvalidConfig('multiple-errors.js')
    expect(error.diagnostics.observations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        title: expect.stringMatching(/^\[[^\]]*multiple-errors\.js\] /),
      }),
    ]))
  })
  it('reports present but non-string required fields as invalid values', async () => {
    const error = await loadInvalidConfig('non-string-fields.js')
    expect(error.diagnostics.observations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        title: expect.stringContaining(`Invalid property value`),
        message: expect.stringContaining(`The value provided for property "logicalId" is not valid`),
      }),
      expect.objectContaining({
        title: expect.stringContaining(`Invalid property value`),
        message: expect.stringContaining(`The value provided for property "projectName" is not valid`),
      }),
    ]))
  })
  it('error should indicate the tried file name combinations', async () => {
    const missingConfigDir = path.join(__dirname, 'fixtures', 'not-existing-config-path')
    try {
      await loadChecklyConfig(missingConfigDir)
    } catch (e: any) {
      expect(e.message).toContain(`Unable to detect a Checkly configuration file`)
      for (const filename of defaultFilenames) {
        expect(e.message).toContain(filename)
      }
    }
  })
  it('config TS file should export an object', async () => {
    const filename = 'good-config.ts'
    const configFile = `./fixtures/configs/${filename}`
    const { configDirectory, configFilenames } = splitConfigFilePath(configFile)

    expect(configFilenames).toEqual([filename])
    expect(configDirectory).toEqual(path.dirname(path.join(process.cwd(), configFile)))

    const {
      config,
      diagnostics,
    } = await loadChecklyConfig(configDir, [filename])

    expect(config).toMatchObject({
      checks: {
        checkMatch: '**/*.check.ts',
        browserChecks: {
          testMatch: '**/__checks__/*.spec.ts',
        },
      },
    })
    expect(diagnostics.isFatal()).toBe(false)
    expect(diagnostics.observations).toEqual([])
  })
  it('config JS file should export an object', async () => {
    const filename = 'good-config.js'
    const configFile = `./fixtures/configs/${filename}`
    const { configDirectory, configFilenames } = splitConfigFilePath(configFile)

    expect(configFilenames).toEqual([filename])
    expect(configDirectory).toEqual(path.dirname(path.join(process.cwd(), configFile)))

    const {
      config,
    } = await loadChecklyConfig(configDir, [filename])

    expect(config).toMatchObject({
      checks: {
        checkMatch: '**/*.check.ts',
        browserChecks: {
          testMatch: '**/__checks__/*.spec.ts',
        },
      },
    })
  })
  it('rejects shouldFail in the browser and multistep check defaults', async () => {
    const error = await loadInvalidConfig('check-type-defaults-should-fail.js')
    expect(error.message).toContain('Property "checks.browserChecks.shouldFail" is not supported')
    expect(error.message).toContain('Property "checks.multiStepChecks.shouldFail" is not supported')
    expect(error.message).not.toContain('Property "checks.shouldFail"')
  })
  it('rejects doubleCheck in the check defaults', async () => {
    const error = await loadInvalidConfig('check-defaults-double-check.js')
    expect(error.message).toContain('Property "checks.doubleCheck" has been removed')
    expect(error.message).toContain('Property "checks.browserChecks.doubleCheck" has been removed')
    expect(error.message).toContain('Property "checks.multiStepChecks.doubleCheck" has been removed')
    expect(error.message).toContain('RetryStrategyBuilder.noRetries()')
  })
  it('rejects the removed caching block with a migration hint', async () => {
    const error = await loadInvalidConfig('caching-removed.js')
    expect(error.message).toContain('Property "caching" has been removed')
    expect(error.message).toContain('Use "runner.cache.install.version" instead of "caching.dependencyCache.version"')
  })
  it('accepts a string runner.cache.install.version', async () => {
    const { config, diagnostics } = await loadChecklyConfig(
      configDir,
      ['runner-cache-install-version-string.ts'],
    )
    expect(config.runner?.cache?.install?.version).toBe('v2')
    expect(diagnostics.observations).toEqual([])
  })
  it('accepts 0 as a runner.cache.install.version', async () => {
    const { config, diagnostics } = await loadChecklyConfig(
      configDir,
      ['runner-cache-install-version-zero.ts'],
    )
    expect(config.runner?.cache?.install?.version).toBe(0)
    expect(diagnostics.observations).toEqual([])
  })
  it('rejects a non-integer runner.cache.install.version', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['runner-cache-install-version-float.js'],
    )).rejects.toThrow(`The value provided for property "runner.cache.install.version" is not valid`)
  })
  it('rejects an unsafe integer runner.cache.install.version', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['runner-cache-install-version-unsafe-integer.js'],
    )).rejects.toThrow(`must be a safe integer if given as a number`)
  })
  it('rejects a runner.cache.install.version that is neither string nor number', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['runner-cache-install-version-bad-type.js'],
    )).rejects.toThrow(`The value provided for property "runner.cache.install.version" is not valid`)
  })
  it('rejects a runner.cache that is not an object', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['runner-cache-not-object.js'],
    )).rejects.toThrow(`The value provided for property "runner.cache" is not valid`)
  })
  it('rejects unknown keys in the runner.cache block', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['runner-cache-unknown-key.js'],
    )).rejects.toThrow(`Property "runner.cache.instal" is not supported`)
  })
  it('rejects a runner.cache.install that is not an object', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['runner-cache-install-not-object.js'],
    )).rejects.toThrow(`The value provided for property "runner.cache.install" is not valid`)
  })
  it('rejects unknown keys in the runner.cache.install block', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['runner-cache-install-unknown-key.js'],
    )).rejects.toThrow(`Property "runner.cache.install.verison" is not supported`)
  })
  it('accepts valid bundle.packages.embed entries', async () => {
    const { config } = await loadChecklyConfig(
      configDir,
      ['embedded-packages-valid.ts'],
    )
    expect(config.bundle?.packages?.embed)
      .toEqual(['@acme/private-utils', 'legacy-private-pkg@2.1.0', '@acme/*', 'acme-*', '!@acme/foo'])
  })
  it('rejects a bundle.packages.embed that is not an array', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['embedded-packages-not-array.js'],
    )).rejects.toThrow(`The value provided for property "bundle.packages.embed" is not valid`)
  })
  it('rejects a bundle that is not an object', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['embedded-packages-bundle-not-object.js'],
    )).rejects.toThrow(`The value provided for property "bundle" is not valid`)
  })
  it('rejects a bundle.packages that is not an object', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['embedded-packages-packages-not-object.js'],
    )).rejects.toThrow(`The value provided for property "bundle.packages" is not valid`)
  })
  it('rejects a bundle.packages.embed entry that is not a valid package name', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['embedded-packages-bad-name.js'],
    )).rejects.toThrow(`is not a valid npm package name`)
  })
  it('rejects a bundle.packages.embed entry with a version range', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['embedded-packages-range-version.js'],
    )).rejects.toThrow(`is not an exact semver version`)
  })
  it('reports every invalid bundle.packages.embed entry', async () => {
    const error = await loadInvalidConfig('embedded-packages-multiple-bad.js')
    expect(error.diagnostics.observations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        message: expect.stringContaining(`is not a valid npm package name`),
      }),
      expect.objectContaining({
        message: expect.stringContaining(`is not an exact semver version`),
      }),
    ]))
  })
  it('accepts a bundle.packages.prune pattern array', async () => {
    const { config } = await loadChecklyConfig(
      configDir,
      ['bundle-packages-prune-valid.ts'],
    )
    expect(config.bundle?.packages?.prune).toEqual(['@acme/*', '!@acme/keep', 'left-pad'])
  })
  it('accepts a bundle.packages.prune per-class map', async () => {
    const { config } = await loadChecklyConfig(
      configDir,
      ['bundle-packages-prune-valid-classes.ts'],
    )
    expect(config.bundle?.packages?.prune).toEqual({
      peerDependencies: true,
      devDependencies: ['@acme/*'],
    })
  })
  it('rejects a bundle.packages.prune that is neither array nor object', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['bundle-packages-prune-bad-shape.js'],
    )).rejects.toThrow(
      `must be an array of package name patterns or an object keyed by dependency class`,
    )
  })
  it('rejects a bundle.packages.prune with an unknown dependency class', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['bundle-packages-prune-bad-class.js'],
    )).rejects.toThrow(`'peerDependences' is not a dependency class`)
  })
  it('rejects a bundle.packages.prune class value that is neither true nor an array', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['bundle-packages-prune-bad-class-value.js'],
    )).rejects.toThrow(
      `'peerDependencies' must be true or an array of package name patterns`,
    )
  })
  it('accepts bundle.packages.prune member-scoped entries', async () => {
    const { config } = await loadChecklyConfig(
      path.join(__dirname, 'fixtures', 'configs'),
      ['bundle-packages-prune-valid-members.ts'],
    )
    expect(config.bundle?.packages?.prune).toEqual([
      '@acme/*',
      { member: 'my-app', remove: { peerDependencies: true } },
      { member: ['.', '@acme/**'], keep: { dependencies: ['@acme/utils'], devDependencies: true } },
    ])
  })
  it('rejects a member-scoped prune entry with both remove and keep', async () => {
    await expect(loadChecklyConfig(
      path.join(__dirname, 'fixtures', 'configs'),
      ['bundle-packages-prune-member-both.js'],
    )).rejects.toThrow(
      `a member-scoped prune entry must have exactly one of 'remove' and 'keep'`,
    )
  })
  it('rejects a member-scoped prune entry with neither remove nor keep', async () => {
    await expect(loadChecklyConfig(
      path.join(__dirname, 'fixtures', 'configs'),
      ['bundle-packages-prune-member-neither.js'],
    )).rejects.toThrow(
      `a member-scoped prune entry must have exactly one of 'remove' and 'keep'`,
    )
  })
  it('rejects a member-scoped prune entry with an unknown field', async () => {
    await expect(loadChecklyConfig(
      path.join(__dirname, 'fixtures', 'configs'),
      ['bundle-packages-prune-member-unknown-field.js'],
    )).rejects.toThrow(
      `'path' is not a member-scoped prune entry field (expected member, remove, keep)`,
    )
  })
  it('rejects a member selector that is not a name pattern', async () => {
    await expect(loadChecklyConfig(
      path.join(__dirname, 'fixtures', 'configs'),
      ['bundle-packages-prune-member-bad-pattern.js'],
    )).rejects.toThrow(`'./packages/app' is not a valid npm package name`)
  })
  it('rejects a bundle.packages.prune entry with an embed-style version pin', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['bundle-packages-prune-bad-pattern.js'],
    )).rejects.toThrow(`'name@version' pins are not supported here`)
  })
  it('accepts a valid runner.registries configuration', async () => {
    const { config } = await loadChecklyConfig(
      configDir,
      ['runner-registries-valid.ts'],
    )
    expect(config.runner?.registries).toEqual({
      upstreams: {
        npmjs: { url: 'https://registry.npmjs.org/' },
        internal: {
          url: 'https://npm.example.com/',
          auth: { type: 'bearer', token: '${INTERNAL_NPM_TOKEN}' },
        },
      },
      packages: [
        { pattern: '@acme/**', upstreams: ['internal'] },
        { pattern: '**', upstreams: ['npmjs', 'internal'] },
      ],
    })
  })
  it('rejects a runner that is not an object', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['runner-registries-runner-not-object.js'],
    )).rejects.toThrow(`The value provided for property "runner" is not valid`)
  })
  it('rejects a misspelled key inside the runner block', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['runner-registries-misspelled-key.js'],
    )).rejects.toThrow(`Property "runner.registires" is not supported`)
  })
  it('reports every runner.registries issue in a single run', async () => {
    const error = await loadInvalidConfig('runner-registries-multiple-errors.js')
    expect(error.diagnostics.observations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        message: expect.stringContaining(`property "runner.registries"`),
      }),
      expect.objectContaining({
        message: expect.stringContaining(`upstream 'yarnpkg': 'auth.type' must be 'bearer'`),
      }),
      expect.objectContaining({
        message: expect.stringContaining(`upstream 'yarnpkg': 'auth.token' must be exactly one environment variable reference`),
      }),
      expect.objectContaining({
        message: expect.stringContaining(`packages[0]: upstream 'red' is not defined under 'upstreams' (defined: 'yarnpkg')`),
      }),
    ]))
  })
  it('reports every bundle.packages.prune issue in a single run', async () => {
    const error = await loadInvalidConfig('bundle-packages-prune-multiple-errors.js')
    expect(error.diagnostics.observations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        message: expect.stringContaining(`property "bundle.packages.prune"`),
      }),
      expect.objectContaining({
        message: expect.stringContaining(`'peerDependences' is not a dependency class`),
      }),
      expect.objectContaining({
        message: expect.stringContaining(`'name@version' pins are not supported here`),
      }),
      expect.objectContaining({
        message: expect.stringContaining(`'dependencies' must be true or an array of package name patterns`),
      }),
    ]))
  })
  it('rejects a runner.registries rule using an unknown upstream name', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['runner-registries-unknown-upstream.js'],
    )).rejects.toThrow(
      `packages[0]: upstream 'mirror' is not defined under 'upstreams' (defined: 'npmjs')`,
    )
  })
  it('rejects a runner.registries auth token without a ${VAR} reference', async () => {
    await expect(loadChecklyConfig(
      configDir,
      ['runner-registries-literal-token.js'],
    )).rejects.toThrow(/must be exactly one environment variable reference in \$\{VAR\} syntax/)
  })
  describe('construct source file attribution', () => {
    afterEach(() => {
      vi.restoreAllMocks()
    })
    it('loads the config file with its absolute path as the current check file', async () => {
      const filename = 'good-config.ts'
      let checkFileAbsolutePath: string | undefined
      const loadFile = vi.spyOn(Session, 'loadFile').mockImplementation(() => {
        checkFileAbsolutePath = Session.checkFileAbsolutePath
        return Promise.resolve({ logicalId: 'test', projectName: 'Test' })
      })

      await loadChecklyConfig(configDir, [filename])

      expect(loadFile).toHaveBeenCalledOnce()
      expect(checkFileAbsolutePath).toBe(path.join(configDir, filename))
      expect(path.isAbsolute(checkFileAbsolutePath!)).toBe(true)
    })
    it('clears the current check file after loading the config, even on failure', async () => {
      const filename = 'good-config.ts'
      let checkFileAbsolutePath: string | undefined
      vi.spyOn(Session, 'loadFile').mockImplementation(() => {
        checkFileAbsolutePath = Session.checkFileAbsolutePath
        return Promise.reject(new Error('boom'))
      })

      await expect(loadChecklyConfig(configDir, [filename])).rejects.toThrow('boom')

      expect(checkFileAbsolutePath).toBe(path.join(configDir, filename))
      expect(Session.checkFileAbsolutePath).toBeUndefined()
    })
    it('restores a previously active check file instead of clearing it', async () => {
      const filename = 'good-config.ts'
      const previous = path.join(configDir, 'some.check.ts')
      Session.checkFileAbsolutePath = previous
      vi.spyOn(Session, 'loadFile').mockResolvedValue({ logicalId: 'test', projectName: 'Test' })
      try {
        await loadChecklyConfig(configDir, [filename])
        expect(Session.checkFileAbsolutePath).toBe(previous)
      } finally {
        Session.checkFileAbsolutePath = undefined
      }
    })
    it('resolves relative paths on config-declared constructs against the config file', async () => {
      // Before the loader set the check file, a CheckGroup with a testMatch
      // in checkly.config.ts crashed on `path.dirname(undefined)`. It now
      // globs relative to the config directory and records the config file
      // as its declaring file.
      const filename = 'good-config.ts'
      const configPath = path.join(configDir, filename)
      vi.spyOn(Session, 'loadFile').mockImplementation(() => {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const group = new CheckGroupV1('config-group', {
          name: 'Config group',
          locations: ['us-east-1'],
          browserChecks: { testMatch: '__no_such_dir__/*.spec.ts' },
        })
        return Promise.resolve({ logicalId: 'test', projectName: 'Test' })
      })

      const { constructs } = await loadChecklyConfig(configDir, [filename])

      expect(constructs).toHaveLength(1)
      expect(constructs[0]).toBeInstanceOf(CheckGroupV1)
      expect(constructs[0].checkFileAbsolutePath).toBe(configPath)
    })
    it('rejects a config-declared CheckGroup whose testMatch finds files, naming the config file', async () => {
      // Checks cannot be declared in the config file, and a testMatch that
      // matches creates checks. This used to crash on the missing base path
      // before it got as far as that rule.
      const filename = 'good-config.ts'
      vi.spyOn(Session, 'loadFile').mockImplementation(() => {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const group = new CheckGroupV1('config-group', {
          name: 'Config group',
          locations: ['us-east-1'],
          browserChecks: { testMatch: 'good-config.js' },
        })
        return Promise.resolve({ logicalId: 'test', projectName: 'Test' })
      })

      await expect(loadChecklyConfig(configDir, [filename]))
        .rejects.toThrow('Creating a BrowserCheck construct in the Checkly config file isn\'t supported.')
    })
  })
  it('config from absolute path', async () => {
    const filename = 'good-config.ts'
    const configFile = `./fixtures/configs/${filename}`
    const { configDirectory, configFilenames } = splitConfigFilePath(path.join(process.cwd(), configFile))

    expect(configFilenames).toEqual([filename])
    expect(configDirectory).toEqual(path.dirname(path.join(process.cwd(), configFile)))

    const {
      config,
    } = await loadChecklyConfig(configDir, [filename])

    expect(config).toMatchObject({
      checks: {
        checkMatch: '**/*.check.ts',
        browserChecks: {
          testMatch: '**/__checks__/*.spec.ts',
        },
      },
    })
  })
})

describe('resolveDependencyCacheVersion()', () => {
  const baseConfig = {
    projectName: 'test-config-project',
    logicalId: 'test-config-project',
  }

  it('returns undefined when runner.cache.install.version is not set', () => {
    expect(resolveDependencyCacheVersion(baseConfig)).toBeUndefined()
  })

  it('reads runner.cache.install.version', () => {
    expect(resolveDependencyCacheVersion({
      ...baseConfig,
      runner: { cache: { install: { version: 'v2' } } },
    })).toBe('v2')
  })
})

describe('loadChecklyConfig() for a file that does not exist', () => {
  let dir: string

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'missing-config-'))
    await fs.writeFile(path.join(dir, 'playwright.config.ts'), 'export default {}')
  })

  afterEach(() => fs.rm(dir, { recursive: true, force: true }))

  it.each(['checkly.config.ts', 'checkly.config.js'])('leaves an existing %s alone and names the missing file', async existing => {
    await fs.writeFile(path.join(dir, existing), 'my config')

    await expect(loadChecklyConfig(dir, ['checkly.stagin.config.ts'])).rejects.toThrow('checkly.stagin.config.ts')

    expect(await fs.readFile(path.join(dir, existing), 'utf8')).toBe('my config')
    expect((await fs.readdir(dir)).sort()).toEqual([existing, 'playwright.config.ts'])
  })

  it('still generates a config from the Playwright config when there is none', async () => {
    const { config } = await loadChecklyConfig(dir)

    expect(config.checks?.playwrightConfigPath).toBe('./playwright.config.ts')
    expect(await fs.readFile(path.join(dir, 'checkly.config.ts'), 'utf8')).toContain('./playwright.config.ts')
  })
})
