import path from 'node:path'

import { Parser } from '../../../services/check-parser/parser.js'
import type { ProgramFile } from '../../../sourcegen/program.js'

export class UnsupportedScriptError extends Error {}

export interface Snippet {
  id: number
  name: string
  script: string
}

export function isSafeSnippetFilename (name: string): boolean {
  // These are the characters the backend supports.
  return /^[\w-]+$/.test(name)
}

export function isSnippet (resource: any): resource is Snippet {
  if (typeof resource.id !== 'number') {
    return false
  }

  if (typeof resource.name !== 'string') {
    return false
  }

  if (typeof resource.script !== 'string') {
    return false
  }

  validateScript(resource.script)

  return true
}

export function snippetUsesHandlebarsSyntax (script: string): boolean {
  return script.includes('{{>') || script.includes('{{#')
}

export function validateScript (content: string) {
  if (snippetUsesHandlebarsSyntax(content)) {
    throw new UnsupportedScriptError(`Conversion from legacy handlebars syntax is not supported.`)
  }
}

const SNIPPET_PATH_PREFIX = './snippets/'

/**
 * The files `content` requires under `prefix` (by default the magic
 * `./snippets/` folder), with the prefix removed.
 */
export function parseSnippetDependencies (content: string, prefix = SNIPPET_PATH_PREFIX): string[] {
  const {
    module: { dependencies },
    error,
  } = Parser.parseDependencies('__placeholder.ts', content)

  if (error) {
    throw new Error(`Failed to parse '${SNIPPET_PATH_PREFIX}...' dependencies: ${error}`, { cause: error })
  }

  return dependencies
    .filter(({ importPath }) => importPath.startsWith(prefix))
    .map(({ importPath }) => importPath.slice(prefix.length))
}

/**
 * The path of the file a script at `scriptPath` requires `snippetFile`
 * through, `<directory of the script>/snippets/<file name>`, with `/`
 * separators and no `./` segment. Undefined for a script at the root, whose
 * `./snippets/` folder is the one the snippet file itself is in, so it
 * needs no alias.
 */
export function snippetAliasPath (scriptPath: string, snippetFile: ProgramFile): string | undefined {
  const posix = (filePath: string) => path.posix.normalize(filePath.replace(/\\/g, '/'))
  const alias = path.posix.join(path.posix.dirname(posix(scriptPath)), 'snippets', snippetFile.basename)
  return alias === posix(snippetFile.path) ? undefined : alias
}
