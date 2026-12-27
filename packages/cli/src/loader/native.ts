import { pathToFileURL } from 'node:url'

import { BunDetector, DenoDetector } from '../services/check-parser/package-files/package-manager.js'
import { FileLoader, FileLoaderOptions } from './loader.js'
import { FileMatch } from './match.js'

export { BunDetector, DenoDetector }

export function detectNativeTypeScriptSupport (): boolean {
  if (new BunDetector().detectRuntime()) {
    return true
  }

  if (new DenoDetector().detectRuntime()) {
    return true
  }

  return false
}

export const hasNativeTypeScriptSupport = detectNativeTypeScriptSupport()

export type NativeFileLoaderOptions = FileLoaderOptions

export class NativeFileLoader extends FileLoader {
  constructor (options?: NativeFileLoaderOptions) {
    super({
      match: hasNativeTypeScriptSupport
        ? FileMatch.any()
        : FileMatch.standardFiles(),
      ...options,
    })
  }

  async loadFile<T = unknown> (filePath: string): Promise<T> {
    const moduleExports = await import(fileUrlForImport(filePath))
    return moduleExports
  }
}

/**
 * The URL to import a file by. A bare path would lose the drive letter on
 * Windows, so a file on another drive than the CLI would not load, and `#`,
 * `?` or `%` in it would be read as URL syntax.
 *
 * The drive letter is upper-cased, as in the URLs Node gives the CLI's own
 * modules. Node keeps one module per URL, so with a lower-case one (from a
 * working directory like `c:\proj`) the file's `import 'checkly'` would load
 * a second copy of the constructs, and its checks would not reach the CLI.
 */
export function fileUrlForImport (filePath: string, windows = process.platform === 'win32'): string {
  const withDrive = windows ? filePath.replace(/^[a-z]:/, drive => drive.toUpperCase()) : filePath
  return pathToFileURL(withDrive, { windows }).href
}
