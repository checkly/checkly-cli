import path from 'node:path'

import * as api from '../rest/api.js'
import { CheckConfigDefaults } from '../services/checkly-config-loader.js'
import { type EngineDetectionResult } from '../services/engine-detector.js'
import { Parser } from '../services/check-parser/parser.js'
import { Construct } from './construct.js'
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

export interface ConstructExport {
  type: string
  logicalId: string
  filePath: string
  exportName: string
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
  static account?: Account
  static privateLocations: PrivateLocationApi[]
  static parsers = new Map<string, Parser>()
  static playwrightProjectBundler?: PlaywrightProjectBundler
  static embeddedPackagesMaterializer?: EmbeddedPackagesMaterializer
  static constructExports: ConstructExport[] = []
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
    this.ignoreDirectoriesMatch = []
    this.embeddedPackages = undefined
    this.warnOnWebServerConfig = false
    this.warnOnMissingCheckLocations = false
    this.checkAlertChannelSecrets = true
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

    try {
      const moduleExports = await loader.loadFile<Record<string, any>>(filePath)

      // Register all exported constructs we find.
      for (const [exportName, value] of Object.entries(moduleExports ?? {})) {
        if (value instanceof Construct) {
          this.constructExports.push({
            type: value.type,
            logicalId: value.logicalId,
            filePath,
            exportName,
          })
        }
      }

      const defaultExport = moduleExports?.default ?? moduleExports
      if (typeof defaultExport === 'function') {
        return await defaultExport()
      }

      return defaultExport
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
    }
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
