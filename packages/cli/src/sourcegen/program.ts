import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path, { extname } from 'node:path'

import { Comment } from './comment.js'
import { Output } from './output.js'
import { Value } from './value.js'
import { Declaration } from './decl.js'
import { quote } from './string.js'

type Content = Comment | Declaration | Value

type Header = Comment

export interface ProgramOptions {
  rootDirectory: string
  constructFileSuffix: string
  constructHeaders?: Header[]
  specFileSuffix: string
  language: 'typescript' | 'javascript'
  /**
   * The longest line, in characters, a named import may take before its
   * items are put on lines of their own. Defaults to 80.
   */
  maxLineLength?: number
}

export class Program {
  #options: ProgramOptions
  #ext: string
  #generatedFiles = new Map<string, GeneratedFile>()
  #generatedConstructFiles = new Set<GeneratedFile>()
  #staticAuxiliaryFiles = new Map<string, StaticAuxiliaryFile>()

  constructor (options: ProgramOptions) {
    this.#options = {
      ...options,
    }

    switch (options.language) {
      case 'typescript':
        this.#ext = '.ts'
        break
      case 'javascript':
        this.#ext = '.js'
        break
      default:
        throw new Error(`Unknown value '${options.language}' for \`ProgramOptions.language\``)
    }
  }

  get paths () {
    const paths = []

    for (const file of this.#generatedFiles.values()) {
      paths.push(path.join(this.#options.rootDirectory, file.path))
    }

    for (const file of this.#staticAuxiliaryFiles.values()) {
      paths.push(path.join(this.#options.rootDirectory, file.path))
    }

    paths.sort()

    return paths
  }

  /**
   * The files declaring constructs, in the order they were first asked for.
   *
   * Support and static auxiliary files are not included: a caller that wants
   * the construct a single `gencode` call produced has no other way to tell
   * that file apart from the script, snippet and stylesheet files the same
   * call may register beside it.
   */
  get generatedConstructFiles (): GeneratedFile[] {
    return Array.from(this.#generatedConstructFiles)
  }

  /** The path `generatedConstructFile(path)` gives its file, without creating it. */
  constructFilePath (path: string): string {
    return this.#shouldModifyPath(path) ? path + this.#options.constructFileSuffix + this.#ext : path
  }

  generatedConstructFile (path: string): GeneratedFile {
    path = this.constructFilePath(path)

    let file = this.#generatedFiles.get(path)
    if (file === undefined) {
      file = new GeneratedFile(path)
      for (const header of this.#options.constructHeaders ?? []) {
        file.header(header)
      }
      this.#generatedFiles.set(path, file)
    }

    // Unconditional, and a set: being asked for as a construct file is what
    // makes a file one, even if a support file at the same path came first.
    this.#generatedConstructFiles.add(file)

    return file
  }

  generatedSupportFile (path: string): GeneratedFile {
    if (this.#shouldModifyPath(path)) {
      path += this.#ext
    }

    let file = this.#generatedFiles.get(path)
    if (file === undefined) {
      file = new GeneratedFile(path)
      this.#generatedFiles.set(path, file)
    }

    return file
  }

  staticSpecFile (path: string, content: string | Buffer): StaticAuxiliaryFile {
    if (this.#shouldModifyPath(path)) {
      path += this.#options.specFileSuffix
      path += this.#ext
    }
    const file = new StaticAuxiliaryFile(path, content)
    this.#staticAuxiliaryFiles.set(path, file)
    return file
  }

  staticStyleFile (path: string, content: string | Buffer): StaticAuxiliaryFile {
    if (this.#shouldModifyPath(path)) {
      path += '.css'
    }
    const file = new StaticAuxiliaryFile(path, content)
    this.#staticAuxiliaryFiles.set(path, file)
    return file
  }

  staticSupportFile (path: string, content: string | Buffer): StaticAuxiliaryFile {
    if (this.#shouldModifyPath(path)) {
      path += this.#ext
    }
    const file = new StaticAuxiliaryFile(path, content)
    this.#staticAuxiliaryFiles.set(path, file)
    return file
  }

  #shouldModifyPath (path: string): boolean {
    // Don't add extensions if it looks like we already have some.
    return extname(path) === ''
  }

  /**
   * Renders every file of the program in memory, in the order `realize()`
   * writes them: generated files first, then static auxiliary files. Paths
   * are relative to the program's root directory, as the program holds them.
   */
  render (): RenderedFile[] {
    const files: RenderedFile[] = []

    for (const file of this.#generatedFiles.values()) {
      const output = new Output()
      try {
        file.render(output, { maxLineLength: this.#options.maxLineLength })
      } catch (cause) {
        const fullFilePath = path.resolve(this.#options.rootDirectory, file.path)
        throw new Error(`Failed to render output file '${fullFilePath}': ${cause}`, { cause })
      }

      files.push({ path: file.path, content: output.finalize() })
    }

    for (const file of this.#staticAuxiliaryFiles.values()) {
      files.push({ path: file.path, content: file.content })
    }

    return files
  }

  /**
   * Writes every file to disk, over an existing one. A file whose path is a
   * key of `merge` is written as what that function makes of the existing
   * content and the new one, if it exists already. Nothing is written when
   * that fails.
   */
  async realize (merge: Record<string, (existing: string, content: string) => string> = {}): Promise<void> {
    const files: Array<{ fullFilePath: string, content: string | Buffer }> = []
    for (const file of this.render()) {
      const fullFilePath = path.resolve(this.#options.rootDirectory, file.path)
      const existing = Object.hasOwn(merge, file.path) ? await readIfExists(fullFilePath) : undefined
      const content = existing === undefined ? file.content : merge[file.path](existing, file.content.toString())
      files.push({ fullFilePath, content })
    }

    for (const { fullFilePath, content } of files) {
      const { dir: fileDir } = path.parse(fullFilePath)

      if (fileDir !== '') {
        await mkdir(fileDir, {
          recursive: true,
        })
      }

      await writeFile(fullFilePath, content)
    }
  }
}

async function readIfExists (filePath: string): Promise<string | undefined> {
  try {
    return await readFile(filePath, 'utf8')
  } catch (err: any) {
    if (err.code === 'ENOENT') {
      return undefined
    }
    throw err
  }
}

/** A file of a program rendered to its final content. */
export interface RenderedFile {
  /** Relative to the program's root directory. */
  path: string
  content: string | Buffer
}

export abstract class ProgramFile {
  readonly path: string

  constructor (path: string) {
    this.path = path
  }

  get dirname (): string {
    return path.dirname(this.path)
  }

  get basename (): string {
    return path.basename(this.path)
  }

  relativePath (to: ProgramFile): string {
    let relpath = path.relative(this.dirname, to.path)
    if (!relpath.startsWith('.')) {
      relpath = `./${relpath}`
    }
    return posixPath(relpath)
  }
}

function posixPath (path: string): string {
  return path.replace(/\\/g, '/')
}

export interface ImportOptions {
  relativeTo?: string
  relativeToSelf?: boolean
  alias?: string
}

export interface NamedImport {
  identifier: string
  alias?: string
}

/** What a generated file imports from one module: its default export's local, and named imports. */
interface ModuleImports {
  default?: string
  named: NamedImport[]
}

function sortNamedImports (imports: NamedImport[]): NamedImport[] {
  return Array.from(imports).sort((a, b) => {
    const valueA = [a.identifier, a.alias].join(', ')
    const valueB = [b.identifier, b.alias].join(', ')
    return valueA.localeCompare(valueB)
  })
}

export class GeneratedFile extends ProgramFile {
  /** The imports of each module, in the order the module was first asked for. */
  #moduleImports = new Map<string, ModuleImports>()
  #plainImports = new Set<string>()
  #sections: Content[] = []
  #headers: Header[] = []

  #importsOf (from: string): ModuleImports {
    let imports = this.#moduleImports.get(from)
    if (imports === undefined) {
      imports = { named: [] }
      this.#moduleImports.set(from, imports)
    }
    return imports
  }

  namedImport (identifier: string, from: string, options?: ImportOptions) {
    from = this.#processImportFrom(from, options)

    const namedImports = this.#importsOf(from).named

    for (const namedImport of namedImports) {
      if (namedImport.identifier === identifier && namedImport.alias === options?.alias) {
        // Already imported.
        return
      }
    }

    namedImports.push({
      identifier,
      alias: options?.alias,
    })
  }

  /**
   * Imports the default export of `from` as `local`. It shares a line with
   * the named imports of the same module (`import local, { a } from '…'`).
   * A module has one default export, so it is bound once: a later call with
   * another local for the same module keeps the first one.
   * `options.alias` is ignored: `local` is the name the import binds.
   *
   * @returns The name the import binds, which callers must refer to the
   * default export by.
   */
  defaultImport (local: string, from: string, options?: ImportOptions): string {
    from = this.#processImportFrom(from, options)

    const imports = this.#importsOf(from)
    imports.default ??= local
    return imports.default
  }

  /** Whether an import of the file binds `local`: a named import (under its alias, if any) or a default import. */
  importBinds (local: string): boolean {
    for (const imports of this.#moduleImports.values()) {
      if (imports.default === local || imports.named.some(({ identifier, alias }) => (alias ?? identifier) === local)) {
        return true
      }
    }
    return false
  }

  plainImport (from: string, options?: ImportOptions) {
    from = this.#processImportFrom(from, options)

    this.#plainImports.add(from)
  }

  #processImportFrom (from: string, options?: ImportOptions): string {
    let relativeTo = options?.relativeTo
    if (relativeTo === undefined && options?.relativeToSelf) {
      relativeTo = path.dirname(this.path)
    }
    if (relativeTo !== undefined) {
      from = posixPath(path.relative(relativeTo, from))
      // A path into a dot directory (`.checkly/alerts`) is relative too.
      if (from !== '.' && from !== '..' && !from.startsWith('./') && !from.startsWith('../')) {
        from = `./${from}`
      }
    }

    // TypeScript resolves `.mts` and `.cts` files by the extension they
    // compile to, and any of the others without one.
    const extension = extname(from)
    if (extension === '.mts' || extension === '.cts') {
      from = from.slice(0, -extension.length) + extension.replace('t', 'j')
    } else if (['.ts', '.js', '.tsx', '.jsx'].includes(extension)) {
      from = from.slice(0, -extension.length)
    }

    return from
  }

  header (header: Header) {
    this.#headers.push(header)
  }

  section (content: Content) {
    this.#sections.push(content)
  }

  /**
   * @param options `scaffolding` defaults to true, so writing a file to disk
   * needs no options. A caller rendering one construct for a reader — a diff
   * of what a deploy would change, say — passes false: the generated-file
   * header and the import list belong to the file, not to the construct, and
   * an import path invented for an in-memory render would be noise.
   * `maxLineLength` defaults to 80; a named import longer than that is
   * rendered with one imported item per line.
   */
  render (output: Output, options: { scaffolding?: boolean, maxLineLength?: number } = {}): void {
    const { scaffolding = true, maxLineLength = 80 } = options

    if (scaffolding) {
      for (const header of this.#headers) {
        header.render(output)
        output.endLine()
        output.endLine()
      }
    }

    if (scaffolding) {
      for (const [pkg, imports] of this.#moduleImports) {
        const items = sortNamedImports(imports.named).map(({ identifier, alias }) => {
          return alias === undefined ? identifier : `${identifier} as ${alias}`
        })
        const from = `from ${quote(pkg)}`
        if (items.length === 0) {
          output.append(`import ${imports.default} ${from}`)
          output.endLine()
          continue
        }
        const head = imports.default === undefined ? 'import {' : `import ${imports.default}, {`
        const line = `${head} ${items.join(', ')} } ${from}`
        if (line.length <= maxLineLength) {
          output.append(line)
          output.endLine()
          continue
        }
        output.append(head)
        output.increaseIndent()
        for (const item of items) {
          output.endLine()
          output.append(`${item},`)
        }
        output.decreaseIndent()
        output.endLine()
        output.append(`} ${from}`)
        output.endLine()
      }
    }

    if (scaffolding && this.#plainImports.size > 0) {
      for (const pkg of this.#plainImports.values()) {
        output.append('import')
        output.significantWhitespace()
        output.append(quote(pkg))
        output.endLine()
      }
    }

    for (const section of this.#sections) {
      output.endLine()
      section.render(output)
      output.endLine()
    }
  }
}

export class StaticAuxiliaryFile extends ProgramFile {
  readonly content: string | Buffer

  constructor (path: string, content: string | Buffer) {
    super(path)

    this.content = content
  }
}
