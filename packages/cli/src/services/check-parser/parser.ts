import fs from 'node:fs/promises'
import path from 'node:path'

import * as acorn from 'acorn'
import * as walk from 'acorn-walk'
import Debug from 'debug'

import { Collector } from './collector.js'
import { DependencyParseError } from './errors.js'
import { PackageFilesResolver, Dependencies, RawDependency, RawDependencySource } from './package-files/resolver.js'
import type { PlaywrightConfig } from '../playwright-config.js'
import { pathToPosix } from '../util.js'
import { Package, Workspace } from './package-files/workspace.js'
import { isCoreExtension, isTSExtension } from './package-files/extension.js'
import { createFauxPackageFiles } from './faux-package.js'
import { isPnpmfilePath } from './package-files/pnpmfile.js'
import { PlaywrightConfigExpander } from './playwright-config-expander.js'
import { loadOxcParser, parseWithOxc } from '../oxc-parser.js'

const debug = Debug('checkly:cli:services:check-parser:parser')

// Our custom configuration to handle walking errors

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const ignore = (_node: any, _st: any, _c: any) => {}

type Module = {
  dependencies: Array<RawDependency>
}

type LegacySupportedFileExtension = '.js' | '.mjs' | '.ts'

function isLegacySupportedFileExtension (value: string): value is LegacySupportedFileExtension {
  switch (value) {
    case '.js':
    case '.mjs':
    case '.ts':
      return true
    default:
      return false
  }
}

const supportedBuiltinModules = [
  'node:assert',
  'node:buffer',
  'node:crypto',
  'node:dns',
  'node:fs',
  'node:path',
  'node:querystring',
  'node:readline',
  'node:stream',
  'node:string_decoder',
  'node:timers',
  'node:tls',
  'node:url',
  'node:util',
  'node:zlib',
]

// Checkly runs a check with the supported packages by their exact import path:
// importing another part of a package fails at run time, even when the package
// itself is supported. These parts are the exceptions, each with the package it
// belongs to. They have to match the ones that Checkly's runners allow.
const supportedSubpaths = new Map([
  ['@clerk/testing/playwright', '@clerk/testing'],
  ['csv-parse/sync', 'csv-parse'],
  ['protobufjs/light', 'protobufjs'],
  ['protobufjs/minimal', 'protobufjs'],
])

export type TsParse = (filePath: string, contents: string) => unknown

// acorn-walk doesn't know the TypeScript and JSX node types. TS/JSX nodes are
// skipped, so dependencies inside type positions or JSX aren't collected.
// Assertions are the exception: the value in `require('./x') as X` is code.
// Auto-accessor class fields (`accessor x = ...`) have the same shape as
// regular class fields, so their computed key and initializer are walked for
// dependencies.
const tsAssertionTypes = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
])

const walkAssertedValue = (node: any, state: unknown, callback: any) => callback(node.expression, state)

const tsWalkBase = new Proxy(walk.base, {
  get (base: any, type: string | symbol) {
    if (typeof type === 'string' && !(type in base)) {
      if (type === 'AccessorProperty') {
        return base.PropertyDefinition
      }
      if (tsAssertionTypes.has(type)) {
        return walkAssertedValue
      }
      if (type.startsWith('TS') || type.startsWith('JSX')) {
        return ignore
      }
    }
    return base[type]
  },
})

// oxc-parser is a native (Rust) parser that works whatever TypeScript version
// the project uses, or none. When its native binding can't load (optional
// dependencies not installed, node_modules copied from another platform), its
// own error says how to reinstall. Any syntax error fails the file, so a
// broken file doesn't yield partial dependencies.
const oxcTsParse: TsParse = (filePath, contents) => parseWithOxc(loadOxcParser(), filePath, contents).program

class RawDependencyCollector {
  #dependencies: RawDependency[] = []

  add (dependency: RawDependency) {
    this.#dependencies.push(dependency)
  }

  state (): RawDependency[] {
    return this.#dependencies
  }
}

class NeighborDependencyCollector {
  #depended = new Set<Package>()
  #referenced = new Set<Package>()

  markDepended (...pkg: Package[]): void {
    for (const p of pkg) {
      this.#depended.add(p)
    }
  }

  markReferenced (...pkg: Package[]): void {
    for (const p of pkg) {
      this.markDepended(p)
      this.#referenced.add(p)
    }
  }

  unreferencedDependedPackages (): Package[] {
    return Array.from(this.#depended).filter(pkg => !this.#referenced.has(pkg))
  }
}

type FileEntry = {
  filePath: string
  content: string
}

type ParserOptions = {
  supportedNpmModules?: Array<string>
  checkUnsupportedModules?: boolean
  workspace?: Workspace
  restricted?: boolean
}

export type VirtualFile = { filePath: string, physical: false, content: string }
export type PhysicalFile = {
  filePath: string
  physical: true
  /**
   * Where the file goes in the archive. Defaults to filePath relative to the
   * bundle root. Only needed when the two differ, which happens when a file is
   * bundled at the path of a symlink that points at it.
   */
  archivePath?: string
  /**
   * When set, the entry is archived as a symlink pointing here rather than as a
   * copy of the file's contents. Relative to the entry's own archive directory.
   */
  symlinkTarget?: string
  /**
   * Marks a symlink entry that a bundled file's own path references depend on
   * (e.g. a Playwright config's testDir spelled through the link). If such a
   * link cannot make it into the archive, those references break at run time —
   * dropping it deserves a warning, not just a debug line.
   */
  referencedLink?: true
}

export type File =
  | VirtualFile
  | PhysicalFile

const FILEOP_PARSE = 1
const FILEOP_RESOLVE = 2

export class Parser {
  supportedModules: Set<string>
  checkUnsupportedModules: boolean
  workspace?: Workspace
  resolver: PackageFilesResolver
  restricted: boolean

  #parseCache = new Map<string, Promise<{
    module: Module
    error?: any
  }>>()

  #resolveCache = new Map<string, Promise<Dependencies>>()

  #configExpander = new PlaywrightConfigExpander()

  // TODO: pass a npm matrix of supported npm modules
  // Maybe pass a cache so we don't have to fetch files separately all the time
  constructor (options: ParserOptions) {
    this.restricted = options.restricted ?? true
    this.supportedModules = new Set(supportedBuiltinModules.concat(options.supportedNpmModules ?? []))
    this.checkUnsupportedModules = options.checkUnsupportedModules ?? true
    this.workspace = options.workspace
    this.resolver = new PackageFilesResolver({
      workspace: options.workspace,
      restricted: this.restricted,
    })
  }

  supportsModule (importPath: string) {
    if (this.supportedModules.has(importPath)) {
      return true
    }

    if (this.supportedModules.has('node:' + importPath)) {
      return true
    }

    // Only in runtimes that have the package.
    const packageName = supportedSubpaths.get(importPath)
    if (packageName !== undefined && this.supportedModules.has(packageName)) {
      return true
    }

    return false
  }

  private validateEntrypoint (
    filePath: string,
  ): void {
    const ops = this.determineFileOps(filePath)
    if ((ops & FILEOP_PARSE) === 0) {
      throw new Error(`Unsupported file extension for ${filePath}`)
    }
  }

  private async readFile (
    filePath: string,
  ): Promise<FileEntry> {
    debug(`Reading file ${filePath}`)
    try {
      const content = await fs.readFile(filePath, { encoding: 'utf-8' })
      return { filePath, content }
    } catch (err) {
      debug(`Failed to read file ${filePath}: ${err}`)
      throw new DependencyParseError(filePath, [filePath], [], [])
    }
  }

  private determineFileOps (filePath: string): number {
    const extension = path.extname(filePath)

    // Pnpmfiles are pnpm install-time configuration, not check code: they are
    // bundled verbatim and must never be parsed. Parsing would treat their
    // require/import statements as check dependencies, and e.g. an optional
    // `try { require(...) } catch {}` of a gitignored file would fail the
    // whole bundle as a missing dependency.
    if (isPnpmfilePath(filePath)) {
      return 0
    }

    if (this.restricted) {
      if (isLegacySupportedFileExtension(extension)) {
        return FILEOP_RESOLVE | FILEOP_PARSE
      }

      return 0
    }

    if (isCoreExtension(extension)) {
      if (extension === '.json') {
        return FILEOP_RESOLVE
      }

      return FILEOP_RESOLVE | FILEOP_PARSE
    }

    if (isTSExtension(extension) || extension === '.jsx') {
      return FILEOP_RESOLVE | FILEOP_PARSE
    }

    return 0
  }

  async getFilesAndDependencies (
    playwrightConfig: PlaywrightConfig,
  ): Promise<{
    files: File[]
    errors: string[]
  }> {
    const expandOptions = {
      // The workspace root doubles as the bundle root (the Bundler's strip
      // prefix); discovered paths must be spelled relative to it or their
      // archive names go wrong. Without a workspace there is no bundle root and
      // paths pass through as discovered.
      bundleRoot: this.workspace?.root.path,
    }
    // The result includes the config file itself; the expander seeds it, so it
    // goes through the same root-spelling reconciliation as everything else.
    const files = new Set(await this.#configExpander.findTestFiles(playwrightConfig, expandOptions))
    const optionalFiles = new Set<string>()
    const errors = new Set<string>()
    const missingFiles = new Set<string>()
    const resultFileSet = new Set<string>()
    const neighbors = new NeighborDependencyCollector()
    const visit = async (filePath: string, required: boolean) => {
      if (resultFileSet.has(filePath)) {
        return
      }

      const ops = this.determineFileOps(filePath)

      // Not necessary - just a minor optimization.
      if (ops === 0) {
        resultFileSet.add(filePath)
        return
      }

      let dependencies: RawDependency[] = []
      if (ops & FILEOP_PARSE) {
        const { module, error } = await this.parseFile(filePath).catch(err => {
          if (required) {
            throw err
          }
          // E.g. a broken link. The archive skips what it cannot read.
          return { module: { dependencies: [] }, error: err }
        })

        if (error) {
          if (required) {
            errors.add(filePath)
          } else {
            resultFileSet.add(filePath)
          }
          return
        }

        dependencies = module.dependencies
      }

      if (ops & FILEOP_RESOLVE) {
        const collect = async (dependencies: RawDependency[], required: boolean) => {
          let resolved: Dependencies
          try {
            resolved = required
              ? await this.resolveDependencies(filePath, dependencies)
              : await this.resolver.resolveDependenciesForFilePath(filePath, dependencies)
          } catch (err) {
            if (required) {
              throw err
            }
            debug(`Failed to resolve optional dependencies of ${filePath}: ${err}`)
            return
          }

          if (required) {
            for (const dep of resolved.missing) {
              missingFiles.add(dep.filePath)
            }
          }

          neighbors.markDepended(...resolved.neighbors.depends)
          neighbors.markReferenced(...resolved.neighbors.references)

          for (const dep of resolved.local) {
            const filePath = dep.sourceFile.meta.filePath
            if (required) {
              files.add(filePath)
            } else if (this.#isInWorkspace(filePath)) {
              optionalFiles.add(filePath)
            }
          }
        }

        await collect(dependencies.filter(({ optional }) => !optional), required)
        // One at a time, so that one that cannot be resolved does not affect the others.
        for (const dependency of dependencies.filter(({ optional }) => optional)) {
          await collect([dependency], false)
        }
      }

      resultFileSet.add(filePath)
    }

    // Both sets grow while they are walked.
    for (const filePath of files) {
      await visit(filePath, true)
    }

    // Snapshots are data, even if they contain code.
    for (const snapshot of await this.#configExpander.findSnapshots(playwrightConfig, expandOptions)) {
      optionalFiles.add(snapshot)
    }

    // What is left are files that the tests may do without, so nothing about
    // them is an error.
    for (const filePath of optionalFiles) {
      if (!errors.has(filePath)) {
        await visit(filePath, false)
      }
    }

    if (missingFiles.size) {
      throw new DependencyParseError([].join(', '), Array.from(missingFiles), [], [])
    }

    const outputFiles: File[] = []

    for (const filePath of resultFileSet) {
      outputFiles.push({
        filePath: pathToPosix(filePath),
        physical: true,
      })
    }

    const neighborFiles = neighbors.unreferencedDependedPackages()
      .flatMap(pkg => createFauxPackageFiles(pkg))

    outputFiles.push(...neighborFiles)

    outputFiles.sort((a, b) => {
      return a.filePath.localeCompare(b.filePath)
    })

    return {
      files: outputFiles,
      errors: Array.from(errors),
    }
  }

  /** Files outside the workspace cannot be bundled. */
  #isInWorkspace (filePath: string): boolean {
    return this.workspace === undefined || filePath.startsWith(this.workspace.root.path + path.sep)
  }

  private async parseFile (
    filePath: string,
  ): Promise<{ module: Module, error?: any }> {
    const cached = this.#parseCache.get(filePath)
    if (cached !== undefined) {
      return await cached
    }
    // Cache the in-flight read+parse promise (not the resolved value) so that
    // when many checks resolve the same shared file concurrently they share a
    // single read and a single AST instead of each allocating its own.
    const promise = this.readFile(filePath)
      .then(({ content }) => Parser.parseDependencies(filePath, content))
    this.#parseCache.set(filePath, promise)
    return await promise
  }

  private async parseFileContent (
    filePath: string,
    content: string,
  ): Promise<{ module: Module, error?: any }> {
    const cached = this.#parseCache.get(filePath)
    if (cached !== undefined) {
      return await cached
    }
    // The content is already in hand, so parse synchronously, but cache the
    // result as a promise to share the same #parseCache with parseFile.
    const promise = Promise.resolve(Parser.parseDependencies(filePath, content))
    this.#parseCache.set(filePath, promise)
    return await promise
  }

  private async resolveDependencies (
    filePath: string,
    dependencies: RawDependency[],
  ): Promise<Dependencies> {
    const cached = this.#resolveCache.get(filePath)
    if (cached !== undefined) {
      return await cached
    }
    // Cache the in-flight promise so concurrent callers for the same file
    // share a single dependency resolution instead of each walking the whole
    // tree and allocating a separate result.
    const promise = this.resolver.resolveDependenciesForFilePath(filePath, dependencies)
    this.#resolveCache.set(filePath, promise)
    return await promise
  }

  async parse (entrypoint: string) {
    this.validateEntrypoint(entrypoint)

    const { content } = await this.readFile(entrypoint)

    /*
  * The importing of files forms a directed graph.
  * Vertices are source files and edges are from importing other files.
  * We can find all of the files we need to run the check by traversing this graph.
  * In this implementation, we use breadth first search.
  */
    const collector = new Collector(entrypoint, content)
    const neighbors = new NeighborDependencyCollector()
    const bfsQueue: [FileEntry] = [{ filePath: entrypoint, content }]
    while (bfsQueue.length > 0) {
      // Since we just checked the length, shift() will never return undefined.
      // We can add a not-null assertion operator (!).
      const item = bfsQueue.shift()!

      const ops = this.determineFileOps(item.filePath)

      // Not necessary - just a minor optimization.
      if (ops === 0) {
        continue
      }

      let dependencies: RawDependency[] = []
      if (ops & FILEOP_PARSE) {
        const { module, error } = await this.parseFileContent(item.filePath, item.content)

        if (error) {
          collector.addParsingError(item.filePath, error.message)
          continue
        }

        // These checks fail on packages the runtime does not have, which an
        // optional dependency must not cause.
        dependencies = module.dependencies.filter(({ optional }) => !optional)
      }

      if (ops & FILEOP_RESOLVE) {
        const resolvedDependencies = await this.resolveDependencies(item.filePath, dependencies)

        if (this.checkUnsupportedModules) {
          const unsupportedDependencies = resolvedDependencies.external.flatMap(dep => {
            if (!this.supportsModule(dep.importPath)) {
              return [dep.importPath]
            } else {
              return []
            }
          })
          if (unsupportedDependencies.length) {
            collector.addUnsupportedNpmDependencies(item.filePath, unsupportedDependencies)
          }
        }

        for (const dep of resolvedDependencies.missing) {
          collector.addMissingFile(dep.filePath)
        }

        for (const dep of resolvedDependencies.local) {
          const filePath = dep.sourceFile.meta.filePath
          if (collector.hasDependency(filePath)) {
            continue
          }
          collector.addDependency(filePath, dep.sourceFile.contents)
          bfsQueue.push({ filePath, content: dep.sourceFile.contents })
        }

        neighbors.markDepended(...resolvedDependencies.neighbors.depends)
        neighbors.markReferenced(...resolvedDependencies.neighbors.references)
      }
    }

    for (const pkg of neighbors.unreferencedDependedPackages()) {
      for (const f of createFauxPackageFiles(pkg)) {
        collector.addDependency(f.filePath, f.content)
      }
    }

    collector.validate()

    return collector.getItems()
  }

  static parseDependencies (filePath: string, contents: string, tsParse?: TsParse):
  { module: Module, error?: any } {
    debug(`Parsing dependencies of ${filePath}`)
    const dependencies = new RawDependencyCollector()

    const extension = path.extname(filePath)
    try {
      if (isCoreExtension(extension) && extension !== '.json') {
        const ast = acorn.parse(contents, {
          allowReturnOutsideFunction: true,
          ecmaVersion: 'latest',
          allowImportExportEverywhere: true,
          allowAwaitOutsideFunction: true,
        })
        walk.simple(ast, Parser.jsNodeVisitor(dependencies))
      } else if (isTSExtension(extension) || extension === '.jsx') {
        // The TypeScript parser also reads JSX, which acorn does not.
        const ast = (tsParse ?? oxcTsParse)(filePath, contents)
        // The TypeScript AST is a superset of the ESTree acorn-walk expects.
        walk.simple(ast as acorn.Node, Parser.tsNodeVisitor(dependencies), tsWalkBase)
      }
    } catch (err) {
      debug(`Failed to parse dependencies of ${filePath}: ${err}`)

      return {
        module: {
          dependencies: dependencies.state(),
        },
        error: err,
      }
    }

    return {
      module: {
        dependencies: dependencies.state(),
      },
    }
  }

  static jsNodeVisitor (dependencies: RawDependencyCollector): any {
    return {
      CallExpression (node: Node) {
        if (!Parser.isRequireExpression(node)) return
        const requireStringArg = Parser.getRequireStringArg(node)
        Parser.registerDependency(requireStringArg, 'require', dependencies, {
          partial: Parser.isPartialRequire(node),
        })
      },
      ImportExpression (node: any) {
        Parser.registerDependency(Parser.getStringValue(node.source), 'import', dependencies, { optional: true })
      },
      ImportDeclaration (node: any) {
        if (node.source.type !== 'Literal') return
        Parser.registerDependency(node.source.value, 'import', dependencies)
      },
      ExportNamedDeclaration (node: any) {
        if (node.source === null) return
        if (node.source.type !== 'Literal') return
        Parser.registerDependency(node.source.value, 'import', dependencies)
      },
      ExportAllDeclaration (node: any) {
        if (node.source === null) return
        if (node.source.type !== 'Literal') return
        Parser.registerDependency(node.source.value, 'import', dependencies)
      },
    }
  }

  static tsNodeVisitor (dependencies: RawDependencyCollector): any {
    return {
      // While rare, TypeScript files may also use require.
      CallExpression (node: Node) {
        if (!Parser.isRequireExpression(node)) return
        const requireStringArg = Parser.getRequireStringArg(node)
        Parser.registerDependency(requireStringArg, 'require', dependencies, {
          partial: Parser.isPartialRequire(node),
        })
      },
      ImportExpression (node: any) {
        Parser.registerDependency(Parser.getStringValue(node.source), 'import', dependencies, { optional: true })
      },
      // `import x = require('y')`
      TSImportEqualsDeclaration (node: any) {
        if (node.importKind === 'type') return
        if (node.moduleReference.type !== 'TSExternalModuleReference') return
        Parser.registerDependency(
          Parser.getStringValue(node.moduleReference.expression), 'require', dependencies, { optional: true },
        )
      },
      ImportDeclaration (node: any) {
        // `import type` is erased when the check is transpiled, so the file never runs.
        // `import { type X }` is still followed. The Checkly runtime drops it, but a project
        // compiled with `verbatimModuleSyntax` keeps it as a side-effect import, so the file
        // may run.
        if (node.importKind === 'type') return
        // For now, we only support literal strings in the import statement
        if (node.source.type !== 'Literal') return
        Parser.registerDependency(node.source.value, 'import', dependencies)
      },
      ExportNamedDeclaration (node: any) {
      // The statement isn't importing another dependency
        if (node.source === null) return
        // `export type { X } from` is erased when the check is transpiled.
        if (node.exportKind === 'type') return
        // For now, we only support literal strings in the export statement
        if (node.source.type !== 'Literal') return
        Parser.registerDependency(node.source.value, 'import', dependencies)
      },
      ExportAllDeclaration (node: any) {
        if (node.source === null) return
        // `export type * from` is erased when the check is transpiled.
        if (node.exportKind === 'type') return
        // For now, we only support literal strings in the export statement
        if (node.source.type !== 'Literal') return
        Parser.registerDependency(node.source.value, 'import', dependencies)
      },
    }
  }

  static isRequireExpression (node: any): boolean {
    if (node.type !== 'CallExpression') {
    // Ignore AST nodes that aren't call expressions
      return false
    } else if (node.arguments.length === 0) {
    // Weird case of `require()` or `module.require()` without arguments
      return false
    } else if (node.callee.type === 'Identifier') {
    // Handle the case of a simple call to `require('dependency')`
      return node.callee.name === 'require'
    } else if (node.callee.type === 'MemberExpression') {
    // Handle calls to `module.require('dependency')`
      const { object, property } = node.callee
      return object.type === 'Identifier'
        && object.name === 'module'
        && property.type === 'Identifier'
        && property.name === 'require'
    } else {
      return false
    }
  }

  /** Whether the path continues with something only known at runtime. */
  static isPartialRequire (node: any): boolean {
    const [arg] = node.arguments
    return arg.type === 'TemplateLiteral' && arg.expressions.length > 0
  }

  static getRequireStringArg (node: any): string | null {
    if (node.arguments[0].type === 'Literal') {
      return node.arguments[0].value
    } else if (node.arguments[0].type === 'TemplateLiteral') {
      return node.arguments[0].quasis[0].value.cooked
    } else {
    /*
    * It might be that `require` is called with a variable - `require(myPackage)`.
    * Unfortunately supporting that case would be complicated.
    * We just skip the dependency and hope that the check still works.
    */
      return null
    }
  }

  /** The value of a plain string, or null for anything only known at runtime. */
  static getStringValue (node: any): string | null {
    if (node.type === 'Literal' && typeof node.value === 'string') {
      return node.value
    }
    if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
      return node.quasis[0].value.cooked
    }
    return null
  }

  static registerDependency (
    importPath: string | null,
    source: RawDependencySource,
    dependencies: RawDependencyCollector,
    options: Omit<RawDependency, 'importPath' | 'source'> = {},
  ) {
    if (!importPath) {
      // If there's no importPath, don't register a dependency.
      return
    }

    dependencies.add({
      importPath,
      source,
      ...options,
    })
  }
}
