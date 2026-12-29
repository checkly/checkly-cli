import path from 'node:path'

import Debug from 'debug'

import * as api from '../rest/api.js'
import { CheckConfigDefaults } from '../services/checkly-config-loader.js'
import { type EngineDetectionResult } from '../services/engine-detector.js'
import { Parser } from '../services/check-parser/parser.js'
import { Construct } from './construct.js'
import { sessionAccount } from './session-account.js'
import { PrivateLocationApi } from '../rest/private-locations.js'
import type { Account } from '../rest/accounts.js'
import {
  FileLoader,
  JitiFileLoader,
  MixedFileLoader,
  NativeFileLoader,
  UnsupportedFileLoaderError,
} from '../loader/index.js'
import { pathToPosix } from '../services/util.js'
import { Workspace } from '../services/check-parser/package-files/workspace.js'
import { npmPackageManager, PackageManager } from '../services/check-parser/package-files/package-manager.js'
import { Err, Result } from '../services/check-parser/package-files/result.js'
import { Runtime } from '../runtimes/index.js'
import { EmbeddedPackagesMaterializer } from '../services/embedded-packages/materializer.js'
import { PlaywrightProjectBundler } from '../services/playwright-project-bundler.js'
import { PROJECT_CONSTRUCT_TYPE } from '../constants.js'
import { isCommonJsFile } from '../services/module-syntax.js'
import { explainFromConstructSide, explainFromRunningSide, TWO_INSTALLS_MARKER } from '../services/two-installs.js'

// Construct classes are imported as TYPES ONLY. Session lives in its own module
// (rather than in project.js) precisely so that the construct base classes can
// import it without pulling in `project.js`, which re-exports every construct
// through the barrel and forms an import cycle. A value import of a construct
// here would re-introduce that cycle (and the "Class extends value undefined"
// initialisation failures it causes under bundlers such as Vite/vitest).
import type { Project } from './project.js'
import type { Check } from './check.js'
import type { ProjectDefaults } from './internal/codegen/context.js'

/**
 * A construct created outside a project, thrown by this copy of checkly.
 * Another copy's (or an older version's) error is not an instance, which is
 * how loadFile tells that a project's files use a different install.
 */
export class OutsideProjectError extends Error {}

const OUTSIDE_PROJECT_MESSAGE = 'outside a Checkly CLI project.'

const debug = Debug('checkly:cli:session')

/** A construct created while a file loads, and the user files on its stack. */
interface ExportSearch {
  construct: Construct
  /** Innermost first, as `captureDeclaringFiles` returns them. */
  files: string[]
}

/**
 * A name a file exports a construct by. `Session.constructExports` lists the
 * exports of one construct nearest to its declaration first.
 */
export interface ConstructExport {
  type: string
  logicalId: string
  filePath: string
  exportName: string
  /**
   * The name generated code binds a default export (`exportName` is
   * `'default'`) to. When unset, one is derived from the logical id.
   */
  local?: string
}

export type CheckFilter = (check: Check) => boolean

export interface SharedFile {
  path: string
  content: string
}

export type SharedFileRef = number

export class Session {
  static #loader?: FileLoader

  /**
   * The loader for check and config files. The default one is created on
   * first use, since creating it reads the loader preference from the
   * environment, which a program that only imports a construct should not do.
   */
  static get loader (): FileLoader {
    return Session.#loader ??= new MixedFileLoader(
      new NativeFileLoader(),
      new JitiFileLoader(),
    )
  }

  static set loader (loader: FileLoader) {
    Session.#loader = loader
  }

  static project?: Project
  static basePath?: string
  static contextPath?: string
  static checkDefaults?: CheckConfigDefaults
  static checkFilter?: CheckFilter
  static browserCheckDefaults?: CheckConfigDefaults
  static multiStepCheckDefaults?: CheckConfigDefaults
  /**
   * The parser's current check file, as an absolute physical path. A
   * construct whose declaring file cannot be read off the call stack (one
   * the CLI creates itself for a `browserChecks` or `multiStepChecks` glob
   * entry, a Playwright check, or one created from a test) is attributed
   * to it; see `Construct.checkFileAbsolutePath`.
   */
  static checkFileAbsolutePath?: string
  /**
   * The physical directory the project is parsed from. `Check.__checkFilePath`,
   * the path `checkly test <file>` filters on and reporters group by, is
   * relative to it.
   */
  static checkFilesDirectory?: string
  static availableRuntimes: Record<string, Runtime>
  static defaultRuntimeId?: string
  static verifyRuntimeDependencies = true
  static loadingChecklyConfigFile: boolean
  static checklyConfigFileConstructs?: Construct[]
  /**
   * The authenticated account, for constructs that validate against it.
   * Undefined when the command does not authenticate.
   */
  static get account (): Account | undefined {
    return sessionAccount.current
  }

  static set account (account: Account | undefined) {
    sessionAccount.current = account
  }

  static privateLocations: PrivateLocationApi[]
  static parsers = new Map<string, Parser>()
  static playwrightProjectBundler?: PlaywrightProjectBundler
  static embeddedPackagesMaterializer?: EmbeddedPackagesMaterializer
  static constructExports: ConstructExport[] = []
  /** Keys of the `constructExports` entries `loadFile` added, to add each once. */
  static #constructExportKeys = new Set<string>()
  /** Constructs created while `loadFile` runs, to look for among the exports of their stack's files. */
  static #exportSearches: ExportSearch[] = []
  /** How many `loadFile` calls are running. */
  static #loadingFiles = 0
  /** Whether `loadFile` is importing the files on construct stacks again. */
  static #searchingExports = false
  static ignoreDirectoriesMatch: string[] = []
  static embeddedPackages?: string[]
  static warnOnWebServerConfig?: boolean
  /**
   * Whether to warn about checks without a location to run on. Only
   * deploying uses a check's locations; `checkly test` runs every check on
   * its own run location instead.
   */
  static warnOnMissingCheckLocations = false
  /**
   * Whether alert channels report a missing secret, API key or token. A
   * command that never sends alert channels turns it off before it loads the
   * config: its CI job may not have the deploy secrets, and alert channels
   * check the flag when constructed, which for those in checkly.config.ts
   * happens while the config loads.
   */
  static checkAlertChannelSecrets = true
  /**
   * Whether properties that constructs and the config do not have, and
   * values they cannot use, are errors. `checkly validate` turns it on before
   * it loads the config. Elsewhere they are warnings: a project that deployed
   * before this was checked keeps deploying.
   */
  static failOnUnknownProperties = false
  static #availableLocations?: Promise<Set<string> | undefined>
  static packageManager: PackageManager = npmPackageManager
  static workspace: Result<Workspace, Error> = Err(new Error(`Workspace support not initialized`))
  static detectedEnginePromise?: Promise<EngineDetectionResult | null>

  static reset () {
    this.project = undefined
    this.basePath = undefined
    this.contextPath = undefined
    this.checkDefaults = undefined
    this.checkFilter = undefined
    this.browserCheckDefaults = undefined
    this.multiStepCheckDefaults = undefined
    this.checkFileAbsolutePath = undefined
    this.checkFilesDirectory = undefined
    this.availableRuntimes = {}
    this.defaultRuntimeId = undefined
    this.verifyRuntimeDependencies = true
    this.loadingChecklyConfigFile = false
    this.checklyConfigFileConstructs = undefined
    this.account = undefined
    this.privateLocations = []
    this.parsers = new Map<string, Parser>()
    this.playwrightProjectBundler = undefined
    this.embeddedPackagesMaterializer = undefined
    this.constructExports = []
    this.#constructExportKeys = new Set()
    this.#exportSearches = []
    this.ignoreDirectoriesMatch = []
    this.embeddedPackages = undefined
    this.warnOnWebServerConfig = false
    this.warnOnMissingCheckLocations = false
    this.checkAlertChannelSecrets = true
    this.failOnUnknownProperties = false
    this.#availableLocations = undefined
    this.packageManager = npmPackageManager
    this.workspace = Err(new Error(`Workspace support not initialized`))
    this.detectedEnginePromise = undefined
    this.resetSharedFiles()
  }

  static async loadFile<T = unknown> (filePath: string): Promise<T> {
    const loader = this.loader
    if (loader === undefined) {
      throw new Error(`Session has no loader set`)
    }

    if (!loader.isAuthoritativeFor(filePath)) {
      throw new Error(`Unable to find a compatible loader for file '${filePath}'`)
    }

    const searchesFrom = this.#exportSearches.length
    this.#loadingFiles++
    try {
      const moduleExports = await loader.loadFile<Record<string, any>>(filePath)

      const defaultExport = moduleExports?.default ?? moduleExports
      const result = typeof defaultExport === 'function'
        ? await defaultExport()
        : defaultExport

      await this.#recordExports(filePath, moduleExports, this.#exportSearches.splice(searchesFrom))

      return result
    } catch (err: any) {
      if (err instanceof UnsupportedFileLoaderError && /\.[cm]?ts$/.test(filePath)) {
        throw new Error(
          `Unable to load the TypeScript file '${filePath}'.`,
          { cause: err },
        )
      }

      const twoInstallsMessage = this.explainOtherInstall(filePath, err)
      if (twoInstallsMessage) {
        // The other install's stack and a cause would only repeat the
        // message (oclif prints the cause chain), so neither is attached.
        // eslint-disable-next-line preserve-caught-error
        throw new Error(`Error loading file '${filePath}'\n${twoInstallsMessage}`)
      }

      throw new Error(`Error loading file '${filePath}'\n${err.stack}`, { cause: err })
    } finally {
      this.#loadingFiles--
      this.#exportSearches.splice(searchesFrom)
    }
  }

  /**
   * Loads a Playwright config. Playwright compiles JavaScript configs too, so
   * one may use `import` in a `"type": "commonjs"` package, which Node refuses.
   */
  static async loadPlaywrightConfig<T = unknown> (filePath: string): Promise<T> {
    try {
      return await this.loadFile<T>(filePath)
    } catch (err: any) {
      // Node refuses a file with such syntax before running any of it.
      const isModuleSyntaxError = err.cause instanceof SyntaxError
        && /Cannot use import statement|Unexpected token 'export'/.test(err.cause.message)
      if (path.extname(filePath) !== '.js' || !isModuleSyntaxError) {
        throw err
      }
    }

    try {
      const moduleExports = await new JitiFileLoader().loadFile<any>(filePath)
      return moduleExports?.default ?? moduleExports
    } catch (err: any) {
      throw new Error(`Error loading file '${filePath}'\n${err.stack}`, { cause: err })
    }
  }

  /**
   * Notes the user files on the stack of a construct being created,
   * innermost first, so that once the file being loaded has finished
   * loading, `loadFile` can look for the construct among their exports.
   * Constructs created while no file loads are not noted.
   */
  static noteDeclaringFiles (construct: Construct, files: string[]) {
    if (this.#loadingFiles > 0 && files.length > 0) {
      this.#exportSearches.push({ construct, files })
    }
  }

  /**
   * Adds to `constructExports` the exports, by any name, of each construct
   * created while `filePath` loaded, from every file on its stack (the
   * declaring module, a helper's caller, a barrel re-exporting it, the
   * check file), nearest to the declaration first; then the exported
   * constructs of `filePath` itself not listed yet.
   *
   * Every file on such a stack has finished evaluating by now, so the loader
   * that loaded `filePath` has its exports in its module cache. Looking for
   * exports is best effort: a file whose exports cannot be had is skipped.
   */
  static async #recordExports (
    filePath: string,
    moduleExports: Record<string, unknown> | undefined,
    searches: ExportSearch[],
  ) {
    // A loader a config supplies may predate `loaderFor`.
    const loader = typeof this.loader.loaderFor === 'function' ? this.loader.loaderFor(filePath) : undefined
    // Stack frames and the caller may spell a path differently (separators
    // on Windows); they are compared and recorded resolved.
    const loadedPath = path.resolve(filePath)
    const ownNames = await exportNamesByValue(filePath, moduleExports)
    const namesByValue = new Map([[loadedPath, ownNames]])

    for (const { construct, files } of searches) {
      // Only the files from the declaration out to `filePath` are its
      // imports; any further out (a script running the CLI) were not loaded
      // by its loader, and may still be running. Node's ESM loader evaluates
      // a module apart from its importer, so there `filePath` is missing
      // from the stack of a construct an imported module declares.
      const loaded = files.findIndex(file => path.resolve(file) === loadedPath)
      for (const file of loaded === -1 ? files : files.slice(0, loaded + 1)) {
        const resolved = path.resolve(file)
        let names = namesByValue.get(resolved)
        if (names === undefined) {
          names = await this.#exportNamesAgain(loader, file)
          namesByValue.set(resolved, names)
        }
        for (const exportName of names.get(construct) ?? []) {
          this.#addConstructExport(construct, resolved, exportName)
        }
      }
    }

    // Constructs created before `filePath` loaded (in a module an earlier
    // file loaded first) that it exports as well.
    for (const [construct, exportNames] of ownNames) {
      for (const exportName of exportNames) {
        this.#addConstructExport(construct, loadedPath, exportName)
      }
    }
  }

  /**
   * The names a file that has been evaluated already exports each construct
   * by, from the module cache of `loader`; none when the file is not there
   * or its exports cannot be read, or when getting them would evaluate it
   * again.
   */
  static async #exportNamesAgain (
    loader: FileLoader | undefined,
    file: string,
  ): Promise<Map<Construct, string[]>> {
    if (loader === undefined) {
      return new Map()
    }
    this.#searchingExports = true
    try {
      // A loader a config supplies may predate `loadedFile`.
      const exports = typeof loader.loadedFile === 'function'
        ? await loader.loadedFile<Record<string, unknown>>(file)
        : await loader.loadFile<Record<string, unknown>>(file)
      return await exportNamesByValue(file, exports)
    } catch (err) {
      debug(`Not looking for exported constructs in '${file}': ${err}`)
      return new Map()
    } finally {
      this.#searchingExports = false
    }
  }

  static #addConstructExport (construct: Construct, filePath: string, exportName: string) {
    const { type, logicalId } = construct
    const key = JSON.stringify([type, logicalId, filePath, exportName])
    if (this.#constructExportKeys.has(key)) {
      return
    }
    this.#constructExportKeys.add(key)
    this.constructExports.push({ type, logicalId, filePath, exportName })
  }

  /**
   * The message to report when loading `filePath` failed because its
   * constructs come from another checkly install, or `undefined`.
   */
  private static explainOtherInstall (filePath: string, err: any): string | undefined {
    const message = typeof err?.message === 'string' ? err.message : undefined
    if (!message?.includes(OUTSIDE_PROJECT_MESSAGE) || err instanceof OutsideProjectError) {
      return undefined
    }
    if (message.includes(TWO_INSTALLS_MARKER)) {
      // The other install explained it already.
      return message
    }
    // The project's directory is the config file's (what the hand-off
    // searches from), which is the file itself while it loads.
    const projectDir = this.loadingChecklyConfigFile || !this.checkFilesDirectory
      ? path.dirname(filePath)
      : this.checkFilesDirectory
    const explanation = explainFromRunningSide(filePath, projectDir)
    return explanation && `${message}\n\n${explanation}`
  }

  static registerConstruct (construct: Construct) {
    if (Session.project) {
      Session.project.addResource(construct.type, construct.logicalId, construct)
    } else if (Session.loadingChecklyConfigFile && construct.allowInChecklyConfig()) {
      Session.checklyConfigFileConstructs!.push(construct)
    } else {
      throw new Error('Internal Error: Session is not properly configured for using a construct. Please contact Checkly support at support@checklyhq.com.')
    }
  }

  static validateCreateConstruct (construct: Construct) {
    if (Session.#searchingExports) {
      // A module evaluated a second time would declare its constructs again.
      // Throwing stops that evaluation before it registers any (whatever the
      // module did before its first construct has run again by then);
      // `loadFile` then skips the module.
      throw new Error(`Internal Error: a module was evaluated again while looking for its exported constructs.`)
    }
    if (construct.type === PROJECT_CONSTRUCT_TYPE) {
      // Creating the construct is allowed - We're creating the project.
    } else if (Session.project) {
      // Creating the construct is allowed - We're in the process of parsing the project.
    } else if (Session.loadingChecklyConfigFile && construct.allowInChecklyConfig()) {
      // Creating the construct is allowed - We're in the process of parsing the Checkly config.
    } else if (Session.loadingChecklyConfigFile) {
      throw new Error(`Creating a ${construct.constructor.name} construct in the Checkly config file isn't supported.`)
    } else {
      const message = `Unable to create a construct '${construct.constructor.name}' ${OUTSIDE_PROJECT_MESSAGE}`
      const explanation = explainFromConstructSide()
      throw new OutsideProjectError(explanation ? `${message}\n\n${explanation}` : message)
    }
  }

  static async getPrivateLocations () {
    if (!Session.privateLocations) {
      const { data: privateLocations } = await api.privateLocations.getAll()
      Session.privateLocations = privateLocations
    }
    return Session.privateLocations
  }

  /**
   * Whether Checkly runs checks in `location`; undefined when it cannot be
   * asked.
   */
  static async isAvailableLocation (location: string): Promise<boolean | undefined> {
    this.#availableLocations ??= (async () => {
      try {
        const { data: locations } = await api.locations.getAll({ signal: AbortSignal.timeout(10_000) })
        return new Set(locations.map(({ region }) => region))
      } catch (err) {
        debug('Unable to look up the available locations: %s', err)
      }
    })()
    return (await this.#availableLocations)?.has(location)
  }

  /**
   * The loaded project's check defaults, for code generated to live in that
   * project. Without a loaded project these are all unset, which a codegen
   * reads as a project without defaults.
   */
  static projectDefaults (): ProjectDefaults {
    return {
      checks: this.checkDefaults,
      browserChecks: this.browserCheckDefaults,
      multiStepChecks: this.multiStepCheckDefaults,
    }
  }

  static getRuntime (runtimeId?: string): Runtime | undefined {
    const effectiveRuntimeId = runtimeId ?? Session.defaultRuntimeId
    if (effectiveRuntimeId === undefined) {
      throw new Error('Internal Error: Account default runtime is not set. Please contact Checkly support at support@checklyhq.com.')
    }
    return Session.availableRuntimes[effectiveRuntimeId]
  }

  static #getOrInitParser (cacheKey: string, init: () => Parser) {
    const existingParser = Session.parsers.get(cacheKey)
    if (existingParser !== undefined) {
      return existingParser
    }

    const newParser = init()

    Session.parsers.set(cacheKey, newParser)

    return newParser
  }

  static getParser (runtime: Runtime): Parser {
    return this.#getOrInitParser(`runtime:${runtime.name}`, () => {
      return new Parser({
        supportedNpmModules: Object.keys(runtime.dependencies),
        checkUnsupportedModules: Session.verifyRuntimeDependencies,
        workspace: Session.workspace.ok(),
      })
    })
  }

  static getPlaywrightParser (): Parser {
    return this.#getOrInitParser(`playwright`, () => {
      return new Parser({
        checkUnsupportedModules: false,
        workspace: Session.workspace.ok(),
        restricted: false,
      })
    })
  }

  static getPlaywrightProjectBundler (): PlaywrightProjectBundler {
    if (this.playwrightProjectBundler === undefined) {
      this.playwrightProjectBundler = new PlaywrightProjectBundler()
    }
    return this.playwrightProjectBundler
  }

  /**
   * The materializer for the project's `bundle.packages.embed` option, or
   * undefined when the option is not set. Memoized so that validation and
   * bundling share one plan; tarballs are materialized once, at bundle
   * finalize time, after the bundled lockfile has been pruned.
   */
  static getEmbeddedPackagesMaterializer (): EmbeddedPackagesMaterializer | undefined {
    const specs = this.embeddedPackages
    if (specs === undefined || specs.length === 0) {
      return undefined
    }
    if (this.embeddedPackagesMaterializer === undefined) {
      this.embeddedPackagesMaterializer = new EmbeddedPackagesMaterializer({
        specs,
        lockfilePath: this.workspace.ok()?.lockfile.ok(),
        workspaceRoot: this.basePath,
        contextDir: this.contextPath,
      })
    }
    return this.embeddedPackagesMaterializer
  }

  /**
   * A construct's declaring file relative to the directory the project is
   * parsed from, with posix separators; `undefined` until a parse is under
   * way (constructs declared in the Checkly config file are created before
   * that) or when the file is unknown.
   */
  static relativeCheckFilePath (absolutePath?: string): string | undefined {
    if (!Session.checkFilesDirectory || !absolutePath) {
      return undefined
    }
    return pathToPosix(path.relative(Session.checkFilesDirectory, absolutePath))
  }

  static relativePosixPath (filePath: string): string {
    return pathToPosix(path.relative(Session.basePath!, filePath))
  }

  static contextRelativePosixPath (filePath: string): string {
    return pathToPosix(path.relative(Session.contextPath!, filePath))
  }

  static sharedFileRefs = new Map<string, SharedFileRef>()
  static sharedFiles: SharedFile[] = []

  static registerSharedFile (file: SharedFile): SharedFileRef {
    const ref = Session.sharedFileRefs.get(file.path)
    if (ref !== undefined) {
      return ref
    }
    const newRef = Session.sharedFiles.push(file) - 1
    Session.sharedFileRefs.set(file.path, newRef)
    return newRef
  }

  static resetSharedFiles (): void {
    Session.sharedFileRefs.clear()
    Session.sharedFiles.splice(0)
  }
}

/**
 * The names the module `file` exports each construct by. A module whose
 * exports are a construct (CommonJS `module.exports = construct`, read from
 * `require.cache`) exports it as `default` only: an importer's default import
 * binds it, and its own properties are no exports of the module.
 */
async function exportNamesByValue (
  file: string,
  moduleExports: Record<string, unknown> | undefined,
): Promise<Map<Construct, string[]>> {
  const names = new Map<Construct, string[]>()
  if (moduleExports instanceof Construct) {
    names.set(moduleExports, ['default'])
    return names
  }
  const dropDefault = moduleExports?.default instanceof Construct && !await defaultExportIsBound(file, moduleExports)
  for (const [exportName, value] of Object.entries(moduleExports ?? {})) {
    if (exportName === 'default' && dropDefault) {
      continue
    }
    if (value instanceof Construct) {
      names.set(value, [...names.get(value) ?? [], exportName])
    }
  }
  return names
}

/**
 * Whether a default import of `file` binds the `default` of its exports
 * under every loader, so that an import generated for it works whichever
 * loader runs the importer. A Module namespace's `default` is what a default
 * import binds. CommonJS source setting `exports.default` (a `.cjs` or `.cts`
 * file, or a `.js` file with no top-level `import` or `export`, such as a
 * package's transpiled `dist/`) is not: jiti binds `exports.default`, but a
 * native ES-module importer (Node's own loader) gets the whole exports
 * object. An ES module compiled to CommonJS by jiti keeps its `default`.
 * `.ts`, `.mts` and `.tsx` files keep it without being parsed: jiti loads them
 * by default, and its default import binds `exports.default`; a hand-written
 * TypeScript file assigning `exports.default` is not told apart.
 */
async function defaultExportIsBound (file: string, moduleExports: Record<string, unknown>): Promise<boolean> {
  return Object.prototype.toString.call(moduleExports) === '[object Module]' || !await isCommonJsFile(file)
}
