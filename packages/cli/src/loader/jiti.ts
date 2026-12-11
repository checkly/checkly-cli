import Debug from 'debug'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { FileLoader, FileLoaderOptions, UnsupportedFileLoaderError } from './loader.js'
import { FileMatch } from './match.js'
import { preferenceDelta } from './config.js'

const __filename = fileURLToPath(import.meta.url)

const debug = Debug('checkly:cli:loader:jiti')

interface JitiExports {
  createJiti (id: string, userOptions?: any): Jiti
}

interface Jiti {
  import<T = unknown> (
    id: string,
    opts?: { default?: true },
  ): Promise<T>
}

export class UninitializedJitiFileLoaderState extends FileLoader {
  private static init?: Promise<void>

  async loadFile<T = unknown> (filePath: string): Promise<T> {
    UninitializedJitiFileLoaderState.init ??= (async () => {
      debug('Initializing loader')
      try {
        const jitiExports: JitiExports = await import('jiti')
        const jiti = jitiExports.createJiti(__filename, {
          tsx: true,
          tsconfigPaths: true,
          // A `require('checkly/constructs')` in a file jiti compiles would
          // otherwise have jiti compile the CLI's ES module build into a
          // second copy, whose Session has no project, so every construct
          // created through it is refused. Node's own require returns the
          // copy the CLI imported.
          nativeModules: ['checkly'],
        })
        debug(`Successfully initialized loader`)
        JitiFileLoader.state = new InitializedJitiFileLoaderState(jiti)
      } catch (err) {
        debug(`Failed to initialize loader: ${err}`)
        JitiFileLoader.state = new FailedJitiFileLoaderState(err as Error)
      }
    })()

    await UninitializedJitiFileLoaderState.init

    return await JitiFileLoader.state.loadFile(filePath)
  }
}

export class FailedJitiFileLoaderState extends FileLoader {
  error: Error

  constructor (error: Error) {
    super()
    this.error = error
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars, require-await
  async loadFile<T = unknown> (filePath: string): Promise<T> {
    throw new UnsupportedFileLoaderError('JitiFileLoader is not supported', {
      cause: this.error,
    })
  }
}

export class InitializedJitiFileLoaderState extends FileLoader {
  jiti: Jiti

  constructor (jiti: Jiti) {
    super()
    this.jiti = jiti
  }

  async loadFile<T = unknown> (filePath: string): Promise<T> {
    debug(`Loading file ${filePath}`)
    try {
      const moduleExports = await this.jiti.import<T>(filePath)
      return moduleExports
    } catch (err) {
      debug(`Failed to load file ${filePath}: ${err}`)
      throw err
    }
  }
}

export type JitiFileLoaderOptions = FileLoaderOptions

export class JitiFileLoader extends FileLoader {
  static #defaultPriority?: number

  // Accessors, so that the preference is read when a loader is created
  // rather than when this module loads. A value assigned to the property
  // replaces the computed one, as when it was a plain static.
  static get DEFAULT_PRIORITY (): number {
    return JitiFileLoader.#defaultPriority ?? 500 + preferenceDelta('jiti')
  }

  static set DEFAULT_PRIORITY (priority: number) {
    JitiFileLoader.#defaultPriority = priority
  }

  static state: FileLoader = new UninitializedJitiFileLoaderState()

  constructor (options?: JitiFileLoaderOptions) {
    super({
      match: FileMatch.standardFiles().complement(),
      priority: JitiFileLoader.DEFAULT_PRIORITY,
      ...options,
    })
  }

  async loadFile<T = unknown> (filePath: string): Promise<T> {
    return await JitiFileLoader.state.loadFile<T>(filePath)
  }

  /**
   * Read from the module caches rather than imported again: jiti caches a
   * module in `require.cache` under the path its stack frames report, but
   * resolving that path again can yield another spelling of it (forward
   * slashes on Windows), which would miss the cache and evaluate the module
   * a second time. jiti leaves ES modules (`.mjs`, and `.js` in a
   * `"type": "module"` package) to Node's ESM loader, whose cache an import
   * by file URL reads.
   */
  async loadedFile<T = unknown> (filePath: string): Promise<T | undefined> {
    const cached = createRequire(__filename).cache[filePath]
    if (cached?.loaded) {
      return cached.exports
    }
    if (/\.m?js$/.test(filePath)) {
      return await import(pathToFileURL(filePath).href)
    }
    return undefined
  }
}
