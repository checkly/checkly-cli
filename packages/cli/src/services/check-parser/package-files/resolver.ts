import { createRequire } from 'node:module'
import path from 'node:path'

import Debug from 'debug'

import { SourceFile } from './source-file.js'
import { PackageJsonFile } from './package-json-file.js'
import { TSConfigFile, Schema, ResolveExtends, ExtendedConfig } from './tsconfig-json-file.js'
import { JSConfigFile } from './jsconfig-json-file.js'
import { isBuiltinPath, isImportsPath, isLocalPath, isNativeBinaryPath, PathResult, splitExternalPath } from './paths.js'
import { FileLoader, LoadFile } from './loader.js'
import { JsonSourceFile } from './json-source-file.js'
import { JsonTextSourceFile } from './json-text-source-file.js'
import { LookupContext } from './lookup.js'
import { lineage, LineageOptions } from './walk.js'
import { PnpmfileInfo } from './pnpmfile.js'
import { Package, Workspace } from './workspace.js'

const debug = Debug('checkly:cli:services:check-parser:resolver')

const NPMRC_FILENAME = '.npmrc'

// resolveDependenciesForFilePath runs for every resolved file, and a project
// creates multiple resolver instances (one per parser), so warnings are
// deduplicated by the PnpmfileInfo object identity: every resolver shares
// the Session's Workspace (and therefore its PnpmfileInfo instances), so the
// user sees each warning once per run, while fresh Workspace instances (new
// runs, tests) warn again.
const warnedPnpmfiles = new WeakSet<PnpmfileInfo>()

/**
 * Candidate file paths for an `extends` target. TypeScript appends `.json` when
 * the specifier has no extension and falls back to `<dir>/tsconfig.json` when it
 * points at a directory.
 */
function configFileCandidates (base: string): string[] {
  if (base.endsWith('.json')) {
    return [base]
  }
  return [`${base}.json`, path.join(base, TSConfigFile.FILENAME)]
}

class PackageFilesCache {
  #workspace?: Workspace

  #sourceFileCache = new FileLoader(SourceFile.loadFromFilePath)

  #fileLoader<T> (load: (sourceFile: SourceFile) => Promise<T | undefined>): LoadFile<T> {
    return async filePath => {
      const sourceFile = await this.#sourceFileCache.load(filePath)
      if (sourceFile === undefined) {
        return
      }

      return load(sourceFile)
    }
  }

  #jsonFileLoader<T, S> (load: (jsonFile: JsonSourceFile<S>) => Promise<T | undefined>): LoadFile<T> {
    return this.#fileLoader(async sourceFile => {
      const jsonFile = await JsonSourceFile.loadFromSourceFile<S>(sourceFile)
      if (jsonFile === undefined) {
        return
      }

      return load(jsonFile)
    })
  }

  #jsonTextFileLoader<T, S> (load: (jsonFile: JsonTextSourceFile<S>) => Promise<T | undefined>): LoadFile<T> {
    return this.#fileLoader(async sourceFile => {
      const jsonFile = await JsonTextSourceFile.loadFromSourceFile<S>(sourceFile)
      if (jsonFile === undefined) {
        return
      }

      return load(jsonFile)
    })
  }

  // Loads any file path as a raw tsconfig/jsconfig schema, tolerating JSONC
  // (comments and trailing commas). Used to pull in the configs referenced by a
  // config's `extends` property, whatever their filename.
  #tsconfigSchemaCache = new FileLoader<JsonTextSourceFile<Schema>>(async filePath => {
    const sourceFile = await this.#sourceFileCache.load(filePath)
    if (sourceFile === undefined) {
      return
    }

    return JsonTextSourceFile.loadFromSourceFile<Schema>(sourceFile)
  })

  // Resolves a config referenced by another config's `extends` property. A
  // relative/absolute path or a workspace-member package is bundled; an external
  // node_modules package is read for its options but left to the runner to
  // restore from package.json (so it is not bundled).
  #resolveExtends: ResolveExtends = async (specifier, fromDir) => {
    if (isLocalPath(specifier) || path.isAbsolute(specifier)) {
      const base = path.resolve(fromDir, specifier)
      return this.#loadExtendedConfig(configFileCandidates(base), true)
    }

    const { name, path: subPath } = splitExternalPath(specifier)
    const member = this.#workspace?.memberByName(name)
    if (member !== undefined) {
      const base = path.resolve(member.path, subPath === '' ? TSConfigFile.FILENAME : subPath)
      const resolved = await this.#loadExtendedConfig(configFileCandidates(base), true)
      if (resolved !== undefined) {
        return resolved
      }
    }

    // External node_modules package. Let Node resolve it the way tsc does,
    // falling back to `<package>/tsconfig.json` for the common case of a package
    // that exposes a config but no main entry point.
    try {
      const require = createRequire(path.join(fromDir, TSConfigFile.FILENAME))
      let resolvedPath: string
      try {
        resolvedPath = require.resolve(specifier)
      } catch {
        resolvedPath = require.resolve(path.posix.join(specifier, TSConfigFile.FILENAME))
      }
      return await this.#loadExtendedConfig([resolvedPath], false)
    } catch {
      // Could not resolve the extended config; behave as if `extends` were
      // absent, matching the behavior before `extends` was supported.
    }
  }

  async #loadExtendedConfig (candidates: string[], bundle: boolean): Promise<ExtendedConfig | undefined> {
    for (const candidate of candidates) {
      const jsonFile = await this.#tsconfigSchemaCache.load(candidate)
      if (jsonFile !== undefined) {
        return { jsonFile, bundle }
      }
    }
  }

  #packageJsonCache = new FileLoader(this.#jsonFileLoader(PackageJsonFile.loadFromJsonSourceFile))
  #tsconfigJsonCache = new FileLoader(this.#jsonTextFileLoader(
    (jsonFile: JsonTextSourceFile<Schema>) =>
      TSConfigFile.loadFromJsonTextSourceFile(jsonFile, this.#resolveExtends),
  ))

  #jsconfigJsonCache = new FileLoader(this.#jsonFileLoader(
    (jsonFile: JsonSourceFile<Schema>) =>
      JSConfigFile.loadFromJsonSourceFile(jsonFile, this.#resolveExtends),
  ))

  constructor (workspace?: Workspace) {
    this.#workspace = workspace
  }

  async exactSourceFile (filePath: string): Promise<SourceFile | undefined> {
    return await this.#sourceFileCache.load(filePath)
  }

  async sourceFile (filePath: string, context: LookupContext): Promise<SourceFile | undefined> {
    for (const lookupPath of context.collectLookupPaths(filePath)) {
      const sourceFile = await this.exactSourceFile(lookupPath)
      if (sourceFile === undefined) {
        continue
      }

      return sourceFile
    }
  }

  async packageJson (filePath: string): Promise<PackageJsonFile | undefined> {
    return await this.#packageJsonCache.load(filePath)
  }

  async tsconfigJson (filePath: string): Promise<TSConfigFile | undefined> {
    return await this.#tsconfigJsonCache.load(filePath)
  }

  async jsconfigJson (filePath: string): Promise<JSConfigFile | undefined> {
    return await this.#jsconfigJsonCache.load(filePath)
  }
}

class PackageFiles {
  packageJson?: PackageJsonFile
  tsconfigJson?: TSConfigFile
  jsconfigJson?: JSConfigFile

  async satisfyFromDirPath (dirPath: string, cache: PackageFilesCache): Promise<boolean> {
    if (this.packageJson === undefined) {
      this.packageJson = await cache.packageJson(PackageJsonFile.filePath(dirPath))
    }

    if (this.tsconfigJson === undefined && this.jsconfigJson === undefined) {
      this.tsconfigJson = await cache.tsconfigJson(TSConfigFile.filePath(dirPath))
    }

    if (this.jsconfigJson === undefined && this.tsconfigJson === undefined) {
      this.jsconfigJson = await cache.jsconfigJson(JSConfigFile.filePath(dirPath))
    }

    return this.satisfied
  }

  get satisfied (): boolean {
    // Never satisfied until we find a package.json file.
    if (this.packageJson === undefined) {
      return false
    }

    // Not satisfied until either a tsconfig.json or a jsconfig.json file
    // is found.
    if (this.tsconfigJson === undefined && this.jsconfigJson === undefined) {
      return false
    }

    return true
  }
}

export type RawDependencySource = 'require' | 'import'

export type RawDependency = {
  importPath: string
  /**
   * Only the start of the path is known, as in `require(`./locales/${name}`)`.
   * What it leads to is bundled, but nothing can be said if that is nothing.
   */
  partial?: boolean
  source: RawDependencySource
  /**
   * The file may do without this dependency, e.g. an `import()` in a branch
   * that only runs locally.
   */
  optional?: boolean
}

type WorkspaceRootPackageJsonFileLocalDependency = {
  kind: 'workspace-root-package-json-file'
  importPath: string
  sourceFile: SourceFile
  packageJsonFile: PackageJsonFile
}

type WorkspaceRootTSConfigFileLocalDependency = {
  kind: 'workspace-root-tsconfig-file'
  importPath: string
  sourceFile: SourceFile
  configFile: TSConfigFile
}

type WorkspaceRootLockfileLocalDependency = {
  kind: 'workspace-root-lockfile'
  importPath: string
  sourceFile: SourceFile
}

type WorkspaceRootConfigFileLocalDependency = {
  kind: 'workspace-root-config-file'
  importPath: string
  sourceFile: SourceFile
}

type WorkspaceNpmrcLocalDependency = {
  kind: 'workspace-npmrc'
  importPath: string
  sourceFile: SourceFile
}

type WorkspaceRootPnpmfileLocalDependency = {
  kind: 'workspace-root-pnpmfile'
  importPath: string
  sourceFile: SourceFile
}

type NearestPackageJsonFileLocalDependency = {
  kind: 'nearest-package-json-file'
  importPath: string
  sourceFile: SourceFile
  packageJsonFile: PackageJsonFile
}

type NearestTSConfigFileLocalDependency = {
  kind: 'nearest-tsconfig-file'
  importPath: string
  sourceFile: SourceFile
  configFile: TSConfigFile
}

type SupportingTSConfigFileLocalDependency = {
  kind: 'supporting-tsconfig-file'
  importPath: string
  sourceFile: SourceFile
  configFile: TSConfigFile
}

type ExtendedTSConfigFileLocalDependency = {
  kind: 'extended-tsconfig-file'
  importPath: string
  sourceFile: SourceFile
  configFile: TSConfigFile
}

type SupportingTSConfigResolvedPathLocalDependency = {
  kind: 'supporting-tsconfig-resolved-path'
  importPath: string
  sourceFile: SourceFile
  configFile: TSConfigFile
  pathResult: PathResult
}

type SupportingTSConfigBaseUrlRelativePathLocalDependency = {
  kind: 'supporting-tsconfig-baseurl-relative-path'
  importPath: string
  configFile: TSConfigFile
  sourceFile: SourceFile
}

type RelativePathLocalDependency = {
  kind: 'relative-path'
  importPath: string
  sourceFile: SourceFile
}

type ImportsPathLocalDependency = {
  kind: 'imports-path'
  importPath: string
  sourceFile: SourceFile
}

type WorkspaceNeighborLocalDependency = {
  kind: 'workspace-neighbor'
  neighbor: Package
  importPath: string
  sourceFile: SourceFile
}

type LocalDependency =
  | WorkspaceRootPackageJsonFileLocalDependency
  | WorkspaceRootTSConfigFileLocalDependency
  | WorkspaceRootLockfileLocalDependency
  | WorkspaceRootConfigFileLocalDependency
  | WorkspaceNpmrcLocalDependency
  | WorkspaceRootPnpmfileLocalDependency
  | NearestPackageJsonFileLocalDependency
  | NearestTSConfigFileLocalDependency
  | SupportingTSConfigFileLocalDependency
  | ExtendedTSConfigFileLocalDependency
  | SupportingTSConfigResolvedPathLocalDependency
  | SupportingTSConfigBaseUrlRelativePathLocalDependency
  | RelativePathLocalDependency
  | ImportsPathLocalDependency
  | WorkspaceNeighborLocalDependency

type MissingDependency = {
  importPath: string
  filePath: string
}

type ExternalDependency = {
  importPath: string
}

type NeighborDependencies = {
  depends: Package[]
  references: Package[]
}

export type Dependencies = {
  external: ExternalDependency[]
  missing: MissingDependency[]
  local: LocalDependency[]
  neighbors: NeighborDependencies
}

interface ResolveSourceFileOptions {
  exportPath?: string
  source?: RawDependencySource
}

export interface PackageFilesResolverOptions {
  workspace?: Workspace
  restricted?: boolean
}

export class PackageFilesResolver {
  cache: PackageFilesCache
  workspace?: Workspace
  restricted: boolean

  constructor (options?: PackageFilesResolverOptions) {
    this.workspace = options?.workspace
    this.restricted = options?.restricted ?? false
    this.cache = new PackageFilesCache(options?.workspace)
  }

  async loadPackageFiles (filePath: string, options?: LineageOptions): Promise<PackageFiles> {
    const files = new PackageFiles()

    for (const searchPath of lineage(path.dirname(filePath), options)) {
      const found = await files.satisfyFromDirPath(searchPath, this.cache)
      if (found) {
        break
      }
    }

    return files
  }

  /**
   * Playwright also loads `.jsx` files, and leaves out style sheets that a
   * component imports. The runtime of restricted checks does neither.
   */
  private async otherSourceFile (filePath: string): Promise<SourceFile | undefined> {
    if (!this.restricted && /\.(jsx|css|less|scss)$/.test(filePath)) {
      return await this.cache.exactSourceFile(filePath)
    }
  }

  private async resolveSourceFile (
    sourceFile: SourceFile,
    context: LookupContext,
    options?: ResolveSourceFileOptions,
  ): Promise<SourceFile[]> {
    if (sourceFile.meta.basename === PackageJsonFile.FILENAME) {
      const packageJson = await this.cache.packageJson(sourceFile.meta.filePath)
      if (packageJson === undefined) {
        // This should never happen unless the package.json is invalid or
        // something.
        return [sourceFile]
      }

      const {
        exportPath = '',
        source = 'import',
      } = options ?? {}

      const searchPaths: string[] = []

      if (packageJson.hasExports()) {
        const { root, paths } = packageJson.resolveExportPath(exportPath, [
          source,
          'node',
          'module-sync',
          'default',
        ])

        for (const { target: targetPath } of paths) {
          searchPaths.push(path.resolve(root, targetPath.path))
        }
      }

      if (searchPaths.length === 0 && exportPath === '') {
        searchPaths.push(...packageJson.mainPaths)
      }

      // Go through each main path. A fallback path is included. If we can
      // find a tsconfig for the main file, look it up and attempt to find
      // the original TypeScript sources roughly the same way tsc does it.
      for (const searchPath of searchPaths) {
        const { tsconfigJson, jsconfigJson } = await this.loadPackageFiles(searchPath, {
          root: packageJson.basePath,
        })

        // TODO: Prefer jsconfig.json when dealing with a JavaScript file.
        for (const configJson of [tsconfigJson, jsconfigJson]) {
          if (configJson === undefined) {
            continue
          }

          const candidatePaths = configJson.collectLookupPaths(searchPath).flatMap(filePath => {
            return context.collectLookupPaths(filePath)
          })
          for (const candidatePath of candidatePaths) {
            const mainSourceFile = await this.cache.sourceFile(candidatePath, context)
            if (mainSourceFile === undefined) {
              continue
            }

            configJson.registerRelatedSourceFile(mainSourceFile)

            return [
              sourceFile,
              mainSourceFile,
              configJson.jsonFile.sourceFile,
              ...configJson.bundledExtendsSourceFiles,
            ]
          }
        }

        const mainSourceFile = await this.cache.sourceFile(searchPath, context)
        if (mainSourceFile === undefined) {
          continue
        }

        return [sourceFile, mainSourceFile]
      }

      // TODO: Is this even useful without any code files?
      return [sourceFile]
    }

    return [sourceFile]
  }

  async resolveDependenciesForFilePath (
    filePath: string,
    dependencies: RawDependency[],
  ): Promise<Dependencies> {
    debug(`Resolving dependencies for %s`, filePath)

    const resolved: Dependencies = {
      external: [],
      missing: [],
      local: [],
      neighbors: {
        depends: [],
        references: [],
      },
    }

    // Whenever a config is included as a dependency, the local configs it
    // reaches through `extends` must be included too, so that path resolution
    // still works at runtime.
    const pushExtendedConfigs = (importPath: string, configFile: TSConfigFile) => {
      for (const sourceFile of configFile.bundledExtendsSourceFiles) {
        resolved.local.push({
          kind: 'extended-tsconfig-file',
          importPath,
          sourceFile,
          configFile,
        })
      }
    }

    const dirname = path.dirname(filePath)

    const {
      packageJson,
      tsconfigJson,
      jsconfigJson,
    } = await this.loadPackageFiles(filePath, {
      root: this.workspace?.root.path,
    })

    // Only add workspace files if we are not running in restricted mode.
    // Restricted mode is used by ApiChecks, BrowserChecks and MultiStepChecks.
    // In restricted mode, files are not bundled into a separate archive,
    // which means that including potentially large files like the lockfile
    // is going to significantly increase the payload size for no benefit,
    // since they do not currently even support installation of external
    // packages.
    if (this.workspace && !this.restricted) {
      const {
        packageJson,
        tsconfigJson,
        jsconfigJson,
      } = await this.loadPackageFiles(PackageJsonFile.filePath(this.workspace.root.path), {
        root: this.workspace.root.path,
      })

      if (packageJson) {
        debug('Found workspace root package.json file %s',
          packageJson.meta.filePath,
        )
        resolved.local.push({
          kind: 'workspace-root-package-json-file',
          importPath: filePath,
          sourceFile: packageJson.jsonFile.sourceFile,
          packageJsonFile: packageJson,
        })
      }

      if (tsconfigJson) {
        debug('Found workspace root tsconfig.json file %s',
          tsconfigJson.meta.filePath,
        )
        resolved.local.push({
          kind: 'workspace-root-tsconfig-file',
          importPath: filePath,
          sourceFile: tsconfigJson.jsonFile.sourceFile,
          configFile: tsconfigJson,
        })
        pushExtendedConfigs(filePath, tsconfigJson)
      }

      if (jsconfigJson) {
        debug('Found workspace root jsconfig.json file %s',
          jsconfigJson.meta.filePath,
        )
        resolved.local.push({
          kind: 'workspace-root-tsconfig-file',
          importPath: filePath,
          sourceFile: jsconfigJson.jsonFile.sourceFile,
          configFile: jsconfigJson,
        })
        pushExtendedConfigs(filePath, jsconfigJson)
      }

      if (this.workspace.lockfile.isOk()) {
        const lockfile = await this.cache.exactSourceFile(
          this.workspace.lockfile.ok(),
        )
        if (lockfile !== undefined) {
          debug('Found workspace root lockfile %s',
            lockfile.meta.filePath,
          )
          resolved.local.push({
            kind: 'workspace-root-lockfile',
            importPath: filePath,
            sourceFile: lockfile,
          })
        }
      }

      if (this.workspace.configFile.isOk()) {
        const configFile = await this.cache.exactSourceFile(
          this.workspace.configFile.ok(),
        )
        if (configFile !== undefined) {
          debug('Found workspace root config file %s',
            configFile.meta.filePath,
          )
          resolved.local.push({
            kind: 'workspace-root-config-file',
            importPath: filePath,
            sourceFile: configFile,
          })
        }
      }

      // Bundle the .npmrc from the workspace root and every workspace member
      // package root. These carry registry configuration (alternate registries,
      // auth) that the cloud install needs to resolve dependencies. This is the
      // exact set a package manager consults (project .npmrc is read from the
      // install directory upward, never from subdirectories below it), and it
      // matches the set fed into the workspace cache hash, so a bundled .npmrc
      // is always reflected in the cache key.
      for (const pkg of [this.workspace.root, ...this.workspace.packages]) {
        const npmrc = await this.cache.exactSourceFile(
          path.join(pkg.path, NPMRC_FILENAME),
        )
        if (npmrc !== undefined) {
          debug('Found workspace .npmrc file %s', npmrc.meta.filePath)
          resolved.local.push({
            kind: 'workspace-npmrc',
            importPath: filePath,
            sourceFile: npmrc,
          })
        }
      }

      // Bundle the workspace root's pnpmfiles (pnpm workspaces only; see
      // Workspace.pnpmfiles). pnpm records a checksum of the pnpmfile in the
      // lockfile (`pnpmfileChecksum`), and installing without the file makes
      // pnpm consider the lockfile out of date and silently re-resolve
      // everything — so a bundle that carries the lockfile should carry the
      // pnpmfile too. Only bundleable (self-contained) pnpmfiles are included;
      // like .npmrc, they are also fed into the workspace cache hash so the
      // bundled set is always reflected in the cache key.
      for (const pnpmfileInfo of this.workspace.pnpmfiles) {
        if (pnpmfileInfo.skipReason !== undefined) {
          if (!warnedPnpmfiles.has(pnpmfileInfo)) {
            warnedPnpmfiles.add(pnpmfileInfo)
            process.stderr.write(
              `Warning: not bundling pnpmfile '${pnpmfileInfo.path}': ${pnpmfileInfo.skipReason}. `
              + `The remote install may re-resolve dependencies instead of using the lockfile.\n`)
          }
          continue
        }
        const pnpmfile = await this.cache.exactSourceFile(pnpmfileInfo.path)
        if (pnpmfile !== undefined) {
          debug('Found workspace root pnpmfile %s', pnpmfile.meta.filePath)
          resolved.local.push({
            kind: 'workspace-root-pnpmfile',
            importPath: filePath,
            sourceFile: pnpmfile,
          })
        }
      }
    }

    // As above, only add nearest package files if we are not running in
    // restricted mode.
    //
    // Including these files not only increases the size of the deployment,
    // but can also affect the way Node.js treats the code files. Mainly,
    // the package.json file can define whether the package uses CJS or ESM.
    // Since our legacy runners do not support ESM, this leads into a
    // compatibility issue. For tsconfig files, they will get included anyway
    // if they are necessary for TypeScript file resolution, so including them
    // here is not necessary in restricted mode.
    if (!this.restricted) {
      if (packageJson) {
        debug('Found nearest package.json file %s',
          packageJson.meta.filePath,
        )
        resolved.local.push({
          kind: 'nearest-package-json-file',
          importPath: filePath,
          sourceFile: packageJson.jsonFile.sourceFile,
          packageJsonFile: packageJson,
        })
      }

      if (tsconfigJson) {
        debug('Found nearest tsconfig.json file %s',
          tsconfigJson.meta.filePath,
        )
        resolved.local.push({
          kind: 'nearest-tsconfig-file',
          importPath: filePath,
          sourceFile: tsconfigJson.jsonFile.sourceFile,
          configFile: tsconfigJson,
        })
        pushExtendedConfigs(filePath, tsconfigJson)
      }

      if (jsconfigJson) {
        debug('Found nearest jsconfig.json file %s',
          jsconfigJson.meta.filePath,
        )
        resolved.local.push({
          kind: 'nearest-tsconfig-file',
          importPath: filePath,
          sourceFile: jsconfigJson.jsonFile.sourceFile,
          configFile: jsconfigJson,
        })
        pushExtendedConfigs(filePath, jsconfigJson)
      }
    }

    const usedNeighbors = new Set<Package>()

    const context = LookupContext.forFilePath(filePath)

    // Resolves a bare/external specifier: prefer a workspace-neighbor package
    // when one provides the files, otherwise record it as an external
    // dependency. Shared by ordinary specifiers and by bare targets produced
    // by a package.json `imports` mapping.
    const resolveWorkspaceOrExternal = async (
      specifier: string,
      source: RawDependencySource,
      importPath = specifier,
      partial?: boolean,
    ) => {
      if (this.workspace) {
        const { name, path: exportPath } = splitExternalPath(specifier)
        const neighbor = this.workspace.memberByName(name)
        if (neighbor) {
          const sourceFile = await this.cache.sourceFile(neighbor.path, context)
          if (sourceFile !== undefined) {
            const resolvedFiles = await this.resolveSourceFile(sourceFile, context, {
              exportPath,
              source,
            })
            let found = false
            for (const resolvedFile of resolvedFiles) {
              debug('Found workspace neighbor file %s', resolvedFile.meta.filePath)
              resolved.local.push({
                kind: 'workspace-neighbor',
                neighbor,
                importPath,
                sourceFile: resolvedFile,
              })
              found = true
            }
            if (found) {
              debug('Found workspace neighbor reference %s', neighbor.path)
              usedNeighbors.add(neighbor)
              return
            }
          }
        }
      }

      if (partial) {
        return
      }

      debug(`Found external dependency %s`, specifier)
      resolved.external.push({
        importPath: specifier,
      })
    }

    resolve:
    for (const { importPath, source, partial } of dependencies) {
      if (isBuiltinPath(importPath)) {
        debug('Found built-in %s', importPath)
        resolved.external.push({
          importPath,
        })
        continue resolve
      }

      // Native addon imports (e.g. fsevents.js doing `require('./fsevents.node')`)
      // are loaded by Node.js at runtime via process.dlopen. They are not
      // JavaScript and cannot be bundled, so skip them silently rather than
      // reporting them as missing dependencies — see issue #1274.
      if (isNativeBinaryPath(importPath)) {
        debug('Skipping native binary %s', importPath)
        continue resolve
      }

      if (isLocalPath(importPath)) {
        const relativeDepPath = path.resolve(dirname, importPath)
        const sourceFile = await this.cache.sourceFile(relativeDepPath, context)
          ?? await this.otherSourceFile(relativeDepPath)
        if (sourceFile !== undefined) {
          const resolvedFiles = await this.resolveSourceFile(sourceFile, context)
          let found = false
          for (const resolvedFile of resolvedFiles) {
            debug('Found local file %s', resolvedFile.meta.filePath)
            resolved.local.push({
              kind: 'relative-path',
              importPath,
              sourceFile: resolvedFile,
            })
            found = true
          }
          if (found) {
            continue resolve
          }
        }
        debug('Failed to find local file %s', importPath)
        if (partial) {
          continue resolve
        }
        resolved.missing.push({
          importPath,
          filePath: relativeDepPath,
        })
        continue resolve
      }

      for (const configJson of [tsconfigJson, jsconfigJson]) {
        if (configJson === undefined) {
          continue
        }

        const { root, paths: resolvedPaths } = configJson.resolvePath(importPath)
        if (resolvedPaths.length > 0) {
          let found = false
          for (const { source, target } of resolvedPaths) {
            const relativePath = path.resolve(root, target.path)
            const sourceFile = await this.cache.sourceFile(relativePath, context)
            if (sourceFile !== undefined) {
              const resolvedFiles = await this.resolveSourceFile(sourceFile, context)
              for (const resolvedFile of resolvedFiles) {
                configJson.registerRelatedSourceFile(resolvedFile)
                debug('Found tsconfig paths resolved file %s',
                  resolvedFile.meta.filePath,
                )
                resolved.local.push({
                  kind: 'supporting-tsconfig-resolved-path',
                  importPath,
                  sourceFile: resolvedFile,
                  configFile: configJson,
                  pathResult: {
                    source,
                    target,
                  },
                })
                debug('Found supporting tsconfig.json file %s (paths)',
                  configJson.meta.filePath,
                )
                resolved.local.push({
                  kind: 'supporting-tsconfig-file',
                  importPath,
                  sourceFile: configJson.jsonFile.sourceFile,
                  configFile: configJson,
                })
                pushExtendedConfigs(importPath, configJson)
                found = true
              }
              if (found) {
                // We're trying to find the first match out of many possible
                // candidates. Stop once we find a match.
                break
              }
            }
          }
          if (found) {
            continue resolve
          }
        }

        if (configJson.baseUrl !== undefined) {
          const relativePath = path.resolve(configJson.basePath, configJson.baseUrl, importPath)
          const sourceFile = await this.cache.sourceFile(relativePath, context)
          if (sourceFile !== undefined) {
            const resolvedFiles = await this.resolveSourceFile(sourceFile, context)
            let found = false
            for (const resolvedFile of resolvedFiles) {
              configJson.registerRelatedSourceFile(resolvedFile)
              debug('Found tsconfig baseUrl relative file %s',
                resolvedFile.meta.filePath,
              )
              resolved.local.push({
                kind: 'supporting-tsconfig-baseurl-relative-path',
                importPath,
                sourceFile: resolvedFile,
                configFile: configJson,
              })
              debug('Found supporting tsconfig file %s (baseUrl)',
                configJson.meta.filePath,
              )
              resolved.local.push({
                kind: 'supporting-tsconfig-file',
                importPath,
                sourceFile: configJson.jsonFile.sourceFile,
                configFile: configJson,
              })
              pushExtendedConfigs(importPath, configJson)
              found = true
            }
            if (found) {
              continue resolve
            }
          }
        }
      }

      // Node.js subpath imports (`#`-prefixed specifiers) resolve against the
      // `imports` map of the nearest package.json (the importing file's package
      // scope). Every `#` specifier terminates here — an unmatched one is left
      // unbundled rather than being misrecorded as an external npm dependency.
      if (isImportsPath(importPath)) {
        if (packageJson?.hasImports()) {
          const { root, paths } = packageJson.resolveImportPath(importPath, [
            source,
            'node',
            'module-sync',
            'default',
          ])

          for (const { target } of paths) {
            if (isLocalPath(target.path)) {
              // Relative targets point at files within the declaring package,
              // resolved relative to the package root (not the importing file).
              const relativeDepPath = path.resolve(root, target.path)
              const sourceFile = await this.cache.sourceFile(relativeDepPath, context)
              if (sourceFile !== undefined) {
                const resolvedFiles = await this.resolveSourceFile(sourceFile, context)
                for (const resolvedFile of resolvedFiles) {
                  debug('Found subpath imports file %s', resolvedFile.meta.filePath)
                  resolved.local.push({
                    kind: 'imports-path',
                    importPath,
                    sourceFile: resolvedFile,
                  })
                }
              } else {
                debug('Failed to find subpath imports file %s', relativeDepPath)
                if (!partial) {
                  resolved.missing.push({
                    importPath,
                    filePath: relativeDepPath,
                  })
                }
              }
            } else {
              // Bare targets are external packages (or workspace neighbors).
              await resolveWorkspaceOrExternal(target.path, source, importPath)
            }
          }
        }

        continue resolve
      }

      await resolveWorkspaceOrExternal(importPath, source, importPath, partial)
    }

    const requiredNeighbors = new Set<Package>()

    if (packageJson && this.workspace) {
      const combinedDependencies = {
        ...packageJson.dependencies,
        ...packageJson.devDependencies,
      }

      for (const dep of Object.keys(combinedDependencies)) {
        const neighbor = this.workspace.memberByName(dep)
        if (neighbor) {
          debug('Found workspace neighbor requirement %s', neighbor.path)
          requiredNeighbors.add(neighbor)
        }
      }
    }

    resolved.neighbors = {
      depends: Array.from(requiredNeighbors),
      references: Array.from(usedNeighbors),
    }

    return resolved
  }
}
