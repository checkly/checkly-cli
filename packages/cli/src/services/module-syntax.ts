import fs from 'node:fs'
import path from 'node:path'

import * as acorn from 'acorn'

/**
 * Tells a CommonJS source file from an ES module by its extension and, where
 * the extension leaves it open, by whether its top level has `import` or
 * `export` statements. Kept free of the write-back's parsers and of the
 * constructs so that loading a project can use it too.
 */

/** The top-level statements of a parsed program; acorn's and oxc's ESTree both fit. */
export interface ProgramBody {
  body: ReadonlyArray<{ type: string }>
}

/** Whether the file is a CommonJS module: a `.cjs` file, or one with no `import` or `export` outside an ES module extension. */
export function isCommonJs (filePath: string, program: ProgramBody): boolean {
  const extension = path.extname(filePath)
  if (extension === '.cjs' || extension === '.cts') {
    return true
  }
  if (extension === '.mjs' || extension === '.mts') {
    return false
  }
  return !program.body.some(statement => statement.type === 'ImportDeclaration'
    || statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration'
    || statement.type === 'ExportAllDeclaration')
}

/**
 * Whether a file is CommonJS source: a `.cjs` or `.cts` file, or a `.js`
 * file with no top-level `import` or `export` (see `isCommonJs`), which is
 * read and parsed only then. A `.js` file that cannot be read or parsed is
 * taken to be CommonJS. Any other extension is not: TypeScript is not parsed
 * here. `isCommonJsFileSync` is the same for synchronous callers.
 */
export async function isCommonJsFile (filePath: string): Promise<boolean> {
  const byExtension = commonJsByExtension(filePath)
  if (byExtension !== undefined) {
    return byExtension
  }
  try {
    return isCommonJsText(filePath, await fs.promises.readFile(filePath, 'utf8'))
  } catch {
    return true
  }
}

/** `isCommonJsFile`, reading the file synchronously. */
export function isCommonJsFileSync (filePath: string): boolean {
  const byExtension = commonJsByExtension(filePath)
  if (byExtension !== undefined) {
    return byExtension
  }
  try {
    return isCommonJsText(filePath, fs.readFileSync(filePath, 'utf8'))
  } catch {
    return true
  }
}

/** Whether the extension alone makes the file CommonJS or not; undefined for a `.js` file, whose source decides. */
function commonJsByExtension (filePath: string): boolean | undefined {
  const extension = path.extname(filePath)
  if (extension === '.cjs' || extension === '.cts') {
    return true
  }
  return extension === '.js' ? undefined : false
}

/** Parses `.js` source; throws when it does not parse. */
function isCommonJsText (filePath: string, text: string): boolean {
  // The options the check dependency parser reads .js files with.
  const program = acorn.parse(text, {
    ecmaVersion: 'latest',
    allowHashBang: true,
    allowImportExportEverywhere: true,
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
  })
  return isCommonJs(filePath, program)
}
