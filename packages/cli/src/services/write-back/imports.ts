import path from 'node:path'

import type { TSESTree } from '@typescript-eslint/types'

import { Session } from '../../constructs/session.js'
import { type FileLoader, JitiFileLoader, MixedFileLoader } from '../../loader/index.js'
import { isCommonJsFileSync } from '../module-syntax.js'
import { indentationAt, lineEndingOf, quoteString } from './literal-edit.js'
import {
  appendAfterLast,
  JAVASCRIPT_EXTENSIONS,
  SOURCE_EXTENSIONS,
  TYPESCRIPT_EXTENSIONS,
  checklyBindings,
  CONSTRUCTS_MODULE,
  isChecklyRequire,
  type Node,
  type ParsedSource,
  type Splice,
  stringOf,
  gapTokens,
  parseSource,
  usesIdentifier,
} from './source-file.js'

/**
 * Makes the names an expression references available in a construct file.
 *
 * A class of `checkly/constructs` (`Frequency`, `RetryStrategyBuilder`, an
 * assertion builder, a `fromId` receiver) is used under the local name an
 * existing import or `require` of a checkly package already binds it to, or
 * added to the file's top-level `import { … } from 'checkly/constructs'` (or
 * `const { … } = require('checkly/constructs')`).
 *
 * A construct exported by another of the user's files (`moduleBinding`) is
 * used under the name an import of that file already binds it to, or
 * imported by a new statement after the file's last import (or `require`),
 * in the module style of its `checkly/constructs` declaration.
 *
 * A name the file already uses for something else is refused, and so is
 * every name when the file has no `checkly/constructs` declaration: its
 * module style would have to be guessed.
 */

export interface ImportResolution {
  /** Names that cannot be made available, with the reason. */
  refused: Map<string, string>
  /** Names the file binds nowhere yet, which `appendImports` can add. */
  missing: string[]
}

/** Which of `names` the file lacks, and which it cannot take. Independent of which of them end up written. */
export function resolveImports (source: ParsedSource, names: readonly string[]): ImportResolution {
  const { program } = source
  const refused = new Map<string, string>()
  const missing: string[] = []
  for (const name of new Set(names)) {
    if (checklyBindings(program, new Set([name])).size > 0) {
      continue
    }
    if (usesIdentifier(program, name)) {
      refused.set(name, `${name} is already used for something else in this file`)
    } else if (constructsDeclaration(source) === undefined) {
      refused.set(name, `add \`import { ${name} } from '${CONSTRUCTS_MODULE}'\` by hand`)
    } else {
      missing.push(name)
    }
  }
  return { refused, missing }
}

/**
 * The edit that adds `names` (each one `resolveImports` reported missing) to
 * the file's `checkly/constructs` declaration, after its last specifier: on
 * the same line when the list is one line, otherwise one per line at the
 * last specifier's indentation, after the line the last specifier (or its
 * comma, or a comment behind it) ends on, keeping the trailing comma when
 * the list has one.
 */
export function appendImports (source: ParsedSource, names: readonly string[]): Splice | undefined {
  const declaration = constructsDeclaration(source)
  if (declaration === undefined || names.length === 0) {
    return undefined
  }
  return appendToDeclaration(source, declaration, names)
}

/** The splice adding `names` (spelled for the declaration) inside a declaration's braces. */
function appendToDeclaration (source: ParsedSource, declaration: Declaration, names: readonly string[]): Splice {
  const { text } = source
  const { last, open, close } = declaration
  if (!text.slice(open, close).includes('\n')) {
    return { start: last.range[1], end: last.range[1], text: names.map(name => `, ${name}`).join('') }
  }
  return appendAfterLast(source, last, close, names, indentationAt(text, last.range[0]), lineEndingOf(text))
}

interface Declaration {
  /** The top-level statement: an `import`, or the `const`/`let`/`var` holding the `require`. */
  statement: TSESTree.ImportDeclaration | TSESTree.VariableDeclaration
  /** The last named specifier, or pattern property. */
  last: Node
  /** The offset of the opening brace. */
  open: number
  /** The offset of the closing brace. */
  close: number
}

/**
 * The top-level declaration that names what `checkly/constructs` exports:
 * a value import with named specifiers, or, for a CommonJS file, a
 * destructuring `require` of the same module.
 */
function constructsDeclaration (source: ParsedSource): Declaration | undefined {
  return namedDeclaration(source, CONSTRUCTS_MODULE)
}

/**
 * The top-level declaration that names what `module` (as the file spells
 * it) exports: a value import with named specifiers, or a destructuring
 * `require` of it that ends at or before `before`, since a require runs
 * where it stands.
 */
function namedDeclaration (source: ParsedSource, module: string, before = Infinity): Declaration | undefined {
  const { program } = source
  const brace = (start: number, end: number, value: '{' | '}'): number | undefined =>
    gapTokens(source, start, end).find(token => token.kind === 'token' && token.value === value)?.range[0]
  for (const statement of program.body) {
    if (statement.type === 'ImportDeclaration' && statement.source.value === module
      && statement.importKind !== 'type') {
      const named = statement.specifiers.filter(specifier => specifier.type === 'ImportSpecifier')
      if (named.length === 0) {
        continue
      }
      const last = named[named.length - 1]
      const open = brace(statement.range[0], named[0].range[0], '{')
      const close = brace(last.range[1], statement.source.range[0], '}')
      if (open !== undefined && close !== undefined) {
        return { statement, last, open, close }
      }
    }
    if (statement.type === 'VariableDeclaration' && statement.range[1] <= before) {
      for (const declarator of statement.declarations) {
        if (declarator.id.type !== 'ObjectPattern' || requiredModule(declarator.init) !== module) {
          continue
        }
        const properties = declarator.id.properties.filter(property => property.type === 'Property')
        if (properties.length > 0) {
          const pattern = declarator.id
          const last = properties[properties.length - 1]
          // A TypeScript annotation (`const { … }: T = require(…)`) is part of
          // the pattern's range; the closing brace comes before it.
          const close = brace(last.range[1], pattern.typeAnnotation?.range[0] ?? pattern.range[1], '}')
          if (close !== undefined) {
            return { statement, last, open: pattern.range[0], close }
          }
        }
      }
    }
  }
  return undefined
}

/** The TypeScript file a `.js`-style specifier names when the file on disk is TypeScript. */
const TYPESCRIPT_FOR: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
}

/** The extension a `.js`-style specifier gives a file of each extension. */
const JAVASCRIPT_FOR: Readonly<Record<string, string>> = {
  '.ts': '.js',
  '.tsx': '.js',
  '.mts': '.mjs',
  '.cts': '.cjs',
}

export const isRelative = (specifier: string): boolean =>
  specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../')

/**
 * The files the relative `specifier`, written in `fromFile`, may name, most
 * likely first: as it is, for a `.js`-style specifier the TypeScript file
 * it stands for (`./group.js` for `group.ts`), with an extension added, or
 * as a directory's `index` file. Empty for a package specifier.
 */
export function moduleCandidates (fromFile: string, specifier: string): string[] {
  if (!isRelative(specifier)) {
    return []
  }
  const base = path.resolve(path.dirname(fromFile), specifier)
  const extension = path.extname(base)
  return [
    base,
    ...(TYPESCRIPT_FOR[extension] ?? []).map(ext => base.slice(0, -extension.length) + ext),
    ...SOURCE_EXTENSIONS.map(ext => base + ext),
    ...SOURCE_EXTENSIONS.map(ext => path.join(base, `index${ext}`)),
  ]
}

/**
 * Whether the relative `specifier`, written in `fromFile`, names the file
 * `target` (one of its `moduleCandidates`). Decided on the paths alone; the
 * disk is not read, so a specifier that could name several files is taken
 * to name any of them.
 */
export function resolvesTo (fromFile: string, specifier: string, target: string): boolean {
  const wanted = path.resolve(target)
  return moduleCandidates(fromFile, specifier).some(candidate => candidate === wanted)
}

/** A top-level `import` or `require` of a module, with the names it binds. */
export interface ModuleDeclaration {
  specifier: string
  /**
   * Each binding: the name the module exports (`'default'` for a default
   * import, none for a namespace import or a `require` of the whole module,
   * whose value depends on how the module was compiled), the local name,
   * and whether it binds a type only, which takes the name but cannot stand
   * for a value.
   */
  bindings: { imported?: string, local: string, typeOnly?: boolean }[]
  /** Whether it is a `require`, which binds its names only once it has run, rather than a hoisted `import`. */
  required: boolean
  /** Where the statement ends. */
  end: number
}

/** The string a `require('<specifier>')` call names, or undefined for anything else. */
function requiredModule (node: Node | null | undefined): string | undefined {
  if (node?.type !== 'CallExpression' || node.callee.type !== 'Identifier' || node.callee.name !== 'require'
    || node.arguments.length !== 1) {
    return undefined
  }
  return stringOf(node.arguments[0])
}

/**
 * Every top-level declaration that binds names from a module: an `import`
 * (type-only ones included, as they take the name too) or a variable
 * initialised with `require(…)`, destructured or not.
 */
export function moduleDeclarations (program: TSESTree.Program): ModuleDeclaration[] {
  const declarations: ModuleDeclaration[] = []
  for (const statement of program.body) {
    if (statement.type === 'ImportDeclaration' && typeof statement.source.value === 'string') {
      declarations.push({
        specifier: statement.source.value,
        bindings: statement.specifiers.map(specifier => specifier.type === 'ImportSpecifier'
          ? {
              imported: specifier.imported.type === 'Identifier' ? specifier.imported.name : stringOf(specifier.imported),
              local: specifier.local.name,
              typeOnly: statement.importKind === 'type' || specifier.importKind === 'type',
            }
          : specifier.type === 'ImportDefaultSpecifier'
            ? { imported: 'default', local: specifier.local.name, typeOnly: statement.importKind === 'type' }
            : { local: specifier.local.name, typeOnly: statement.importKind === 'type' }),
        required: false,
        end: statement.range[1],
      })
    } else if (statement.type === 'VariableDeclaration') {
      for (const declarator of statement.declarations) {
        const specifier = requiredModule(declarator.init)
        if (specifier === undefined) {
          continue
        }
        const bindings: ModuleDeclaration['bindings'] = []
        if (declarator.id.type === 'Identifier') {
          bindings.push({ local: declarator.id.name })
        } else if (declarator.id.type === 'ObjectPattern') {
          for (const property of declarator.id.properties) {
            if (property.type === 'Property' && !property.computed && property.value.type === 'Identifier') {
              const imported = property.key.type === 'Identifier' ? property.key.name : stringOf(property.key)
              bindings.push({ imported, local: property.value.name })
            } else if (property.type === 'RestElement' && property.argument.type === 'Identifier') {
              bindings.push({ local: property.argument.name })
            }
          }
        }
        declarations.push({ specifier, bindings, required: true, end: statement.range[1] })
      }
    }
  }
  return declarations
}

/**
 * The lines of a file's top-level `import` statements and `require`
 * declarations, in file order and without the code between them: the part
 * of the file a reader compares to see which imports were added.
 */
export function importLines (source: ParsedSource): string {
  const { text, program } = source
  const spans: [number, number][] = []
  for (const statement of program.body) {
    const imports = statement.type === 'ImportDeclaration'
      || (statement.type === 'VariableDeclaration'
        && statement.declarations.some(declarator => requiredModule(declarator.init) !== undefined))
    if (!imports) {
      continue
    }
    const from = text.lastIndexOf('\n', statement.range[0] - 1) + 1
    const end = text.indexOf('\n', statement.range[1])
    const to = end === -1 ? text.length : end
    // Two statements on one line share it.
    const last = spans[spans.length - 1]
    if (last !== undefined && from <= last[1]) {
      last[1] = Math.max(last[1], to)
    } else {
      spans.push([from, to])
    }
  }
  return spans.map(([from, to]) => text.slice(from, to)).join('\n')
}

const FUNCTION_TYPES: ReadonlySet<string> = new Set([
  'FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'MethodDefinition',
  'TSDeclareFunction', 'TSMethodSignature',
])

/**
 * The string of every `require('<literal>')` call in `node` that runs when
 * the statement does: anywhere in it (`require('./x').y`,
 * `module.exports = require('./x')`) except inside a function, which runs
 * later if at all.
 */
function requiresIn (node: Node, found: string[] = []): string[] {
  if (FUNCTION_TYPES.has(node.type)) {
    return found
  }
  const specifier = requiredModule(node)
  if (specifier !== undefined) {
    found.push(specifier)
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') {
      continue
    }
    for (const child of Array.isArray(value) ? value : [value]) {
      if (typeof child === 'object' && child !== null && typeof (child as { type?: unknown }).type === 'string') {
        requiresIn(child as Node, found)
      }
    }
  }
  return found
}

/**
 * The specifiers of the modules the file loads when it runs, in source
 * order, relative or not: its value imports (a bare `import './x'` too),
 * re-exports (`export … from`), `import x = require('./x')`, and every
 * `require('<literal>')` its top-level statements call outside a function.
 * An import or re-export of types only is erased before the file runs and
 * loads nothing.
 */
export function loadedModules (source: ParsedSource): string[] {
  const specifiers: string[] = []
  for (const statement of source.program.body) {
    switch (statement.type) {
      case 'ImportDeclaration': {
        const typeOnly = statement.importKind === 'type' || (statement.specifiers.length > 0
          && statement.specifiers.every(specifier => specifier.type === 'ImportSpecifier' && specifier.importKind === 'type'))
        if (!typeOnly && typeof statement.source.value === 'string') {
          specifiers.push(statement.source.value)
        }
        break
      }
      case 'ExportAllDeclaration':
      case 'ExportNamedDeclaration': {
        const typeOnly = statement.exportKind === 'type' || (statement.type === 'ExportNamedDeclaration'
          && statement.specifiers.length > 0 && statement.specifiers.every(specifier => specifier.exportKind === 'type'))
        if (typeof statement.source?.value === 'string') {
          if (!typeOnly) {
            specifiers.push(statement.source.value)
          }
        } else {
          specifiers.push(...requiresIn(statement))
        }
        break
      }
      case 'TSImportEqualsDeclaration': {
        const reference = statement.moduleReference
        if (statement.importKind !== 'type' && reference.type === 'TSExternalModuleReference') {
          const specifier = stringOf(reference.expression)
          if (specifier !== undefined) {
            specifiers.push(specifier)
          }
        }
        break
      }
      default:
        specifiers.push(...requiresIn(statement))
    }
  }
  return specifiers
}

/** A construct one of the user's files exports, which an expression references by name. */
export interface ModuleImport {
  /** The name the module exports it by: `'default'` for its default export. */
  name: string
  /**
   * The name the expression calls it by, when the codegen had to give it
   * another; for a default export, always the name it is bound to.
   */
  alias?: string
  /** The module's absolute path. */
  from: string
  /** What the construct is, for a refusal: `CheckGroupV2 'backend'`. */
  label: string
}

export type ModuleBinding =
  /** The file binds the construct already, under `local`. */
  | { kind: 'bound', local: string }
  /** The file lacks it; `appendModuleImports` adds it from `specifier` under the name the expression uses. */
  | { kind: 'missing', specifier: string }
  | { kind: 'refused', reason: string }

/**
 * How `source` can refer to the construct `need` names: under the local
 * name an import of its module already binds it to (whatever specifier
 * spells that module), or by a new import. A `require` binds its names only
 * once it has run, so one that ends after `before` (the offset of the
 * construct reading the name) is refused. The name the expression uses may
 * not be taken already, by an import of another module or anything else
 * the file declares or refers to.
 */
export function moduleBinding (source: ParsedSource, need: ModuleImport, before = Infinity): ModuleBinding {
  const declarations = moduleDeclarations(source.program)
  for (const declaration of declarations) {
    if (!resolvesTo(source.path, declaration.specifier, need.from)) {
      continue
    }
    const binding = declaration.bindings.find(candidate => candidate.imported === need.name && !candidate.typeOnly)
    if (binding === undefined) {
      continue
    }
    if (declaration.required && declaration.end > before) {
      return {
        kind: 'refused',
        reason: `${binding.local} is required after this construct in this file;`
          + ` move the require of '${declaration.specifier}' above it to write this change`,
      }
    }
    return { kind: 'bound', local: binding.local }
  }
  const local = need.alias ?? need.name
  const specifier = specifierFor(source, need.from)
  const other = declarations.find(declaration => declaration.bindings.some(binding => binding.local === local))
  if (other !== undefined) {
    return {
      kind: 'refused',
      reason: `${local} is imported from '${other.specifier}' in this file; import ${need.label} from '${specifier}' by hand`,
    }
  }
  if (usesIdentifier(source.program, local)) {
    return { kind: 'refused', reason: `${local} is already used for something else in this file` }
  }
  // What a CommonJS `require` returns for a default export depends on how
  // the module was compiled: the construct itself (`module.exports = …`) or
  // an object holding it as `default`. Only the user can tell which. A
  // module that is not CommonJS itself can export the construct by name
  // too, which a `require` can destructure.
  if (need.name === 'default' && isCommonJsEdited(source)) {
    const fix = isCommonJsFileSync(need.from)
      ? 'require it and edit the reference by hand'
      : `export it by name from '${specifier}' too and deploy again to write this change, or edit the reference by hand`
    return {
      kind: 'refused',
      reason: `${need.label} is the default export of '${specifier}', which this CommonJS file would have to require; ${fix}`,
    }
  }
  if (constructsDeclaration(source) === undefined) {
    const imported = need.name === 'default' ? local : `{ ${specifierText(need)} }`
    return { kind: 'refused', reason: `add \`import ${imported} from '${specifier}'\` by hand` }
  }
  return { kind: 'missing', specifier }
}

/** Whether the edited file is CommonJS, as `specifierFor` tells: a `.cjs` file, or one that requires `checkly/constructs`. */
function isCommonJsEdited (source: ParsedSource): boolean {
  return path.extname(source.path) === '.cjs'
    || constructsDeclaration(source)?.statement.type === 'VariableDeclaration'
}

/** How a need is listed in an import's braces: `name`, or `name as alias`. */
export function specifierText ({ name, alias }: { name: string, alias?: string }): string {
  return alias === undefined || alias === name ? name : `${name} as ${alias}`
}

type ExtensionStyle = 'js' | 'own' | 'none'

/**
 * The extension style of a relative specifier: `.js` (for a TypeScript file
 * too), the file's own extension, or none; undefined for a file that is not
 * a module (`./data.json`), which says nothing about the style.
 */
function extensionStyle (specifier: string): ExtensionStyle | undefined {
  const extension = path.posix.extname(specifier)
  if (extension === '' || specifier.endsWith('/') || /(^|\/)\.\.?$/.test(specifier)) {
    return 'none'
  }
  if (JAVASCRIPT_EXTENSIONS.includes(extension)) {
    return 'js'
  }
  if (TYPESCRIPT_EXTENSIONS.includes(extension)) {
    return 'own'
  }
  return undefined
}

/**
 * The specifier `source` imports `target` by: relative, with forward
 * slashes, and with the extension style its other relative imports use.
 * With none to copy, the extension is left out, as `checkly import` does,
 * where that resolves: in a CommonJS file (`require` resolves it) and in a
 * file the CLI loads with jiti (by default every TypeScript file). An ES
 * module the runtime's own `import()` loads (by default every JavaScript
 * file, or any file under a `loader` set to native loading) names the file
 * as it is, because that resolves no specifier without its extension.
 */
export function specifierFor (source: ParsedSource, target: string, loader: FileLoader = Session.loader): string {
  let relative = path.relative(path.dirname(source.path), target).split(path.sep).join('/')
  if (!isRelative(relative)) {
    relative = `./${relative}`
  }
  const precedent = moduleDeclarations(source.program)
    .map(declaration => declaration.specifier)
    .filter(isRelative)
    .map(extensionStyle)
    .find(style => style !== undefined)
  const extension = path.posix.extname(relative)
  const stripped = SOURCE_EXTENSIONS.includes(extension)
    ? relative.slice(0, -extension.length)
    : relative
  const commonjs = isCommonJsEdited(source)
  const style = precedent ?? (commonjs || loadsWithJiti(loader, source.path) ? 'none' : 'own')
  switch (style) {
    case 'none':
      return stripped
    case 'js':
      return stripped + (JAVASCRIPT_FOR[extension] ?? extension)
    case 'own':
      return relative
  }
}

/**
 * The edits that import `needs` (each one `moduleBinding` reported
 * missing). A module the file already names things from by a value import,
 * or by a destructuring `require` that runs before `before`, gets the new
 * names in that declaration's braces, and a default export (`name`
 * `'default'`, bound to `alias`) in front of the braces of such an import.
 * Every other module gets one statement of its own (`import local, { … }`
 * for a default export with named ones), on new lines after the file's last
 * top-level `import`, or for a CommonJS file its last top-level `require`
 * declaration that ends before `before` (the offset of the construct that
 * reads the names; a `require` binds them only once it has run), else its
 * `checkly/constructs` one. The statements take the module style, quotes and
 * semicolons of the `checkly/constructs` declaration. The new lines go after
 * the line the statement before them ends on, unless a comment runs on past
 * that line's end. A CommonJS file gets no default export: `moduleBinding`
 * refuses one.
 */
export function appendModuleImports (
  source: ParsedSource,
  needs: readonly { name: string, alias?: string, specifier: string }[],
  before = Infinity,
): Splice[] {
  const declaration = constructsDeclaration(source)
  if (declaration === undefined || needs.length === 0) {
    return []
  }
  const { text, program } = source
  const { statement } = declaration
  const commonjs = statement.type === 'VariableDeclaration'
  const anchor = program.body.filter(candidate => commonjs
    ? candidate.type === 'VariableDeclaration' && candidate.range[1] <= before
    && candidate.declarations.some(declarator => requiredModule(declarator.init) !== undefined)
    : candidate.type === 'ImportDeclaration').pop() ?? statement
  const quoted = commonjs
    ? (statement.declarations.find(declarator => isChecklyRequire(declarator.init))?.init as TSESTree.CallExpression)
        .arguments[0]
    : statement.source
  const quote = text[quoted.range[0]] === '"' ? '"' : '\''
  const semicolon = text[statement.range[1] - 1] === ';' ? ';' : ''
  const lineEnding = lineEndingOf(text)
  // A module has one default export; `applyEdits` passes each module's
  // default export under a single local.
  const modules = new Map<string, { local?: string, names: string[] }>()
  for (const need of needs) {
    const entry = modules.get(need.specifier) ?? { names: [] }
    modules.set(need.specifier, entry)
    if (need.name !== 'default') {
      entry.names.push(specifierText(need))
    } else if (commonjs) {
      throw new Error(`Cannot add a default import of '${need.specifier}' to a CommonJS file`)
    } else {
      entry.local ??= need.alias ?? need.name
    }
  }
  // A module the file already names things from gets the new names in the
  // same braces, and a default export in front of an import's braces.
  const splices: Splice[] = []
  const lines: string[] = []
  for (const [specifier, entry] of modules) {
    let { local, names } = entry
    const existing = namedDeclaration(source, specifier, before)
    if (existing !== undefined) {
      if (names.length > 0) {
        const spelled = existing.statement.type === 'VariableDeclaration'
          ? names.map(name => name.replace(' as ', ': '))
          : names
        splices.push(appendToDeclaration(source, existing, spelled))
        names = []
      }
      const takesDefault = existing.statement.type === 'ImportDeclaration'
        && existing.statement.specifiers.every(binding => binding.type === 'ImportSpecifier')
      if (local !== undefined && takesDefault) {
        splices.push({ start: existing.open, end: existing.open, text: `${local}, ` })
        local = undefined
      }
    }
    const from = commonjs ? `require(${quoteString(specifier, quote)})` : `from ${quoteString(specifier, quote)}`
    if (names.length > 0) {
      lines.push(commonjs
        ? `${statement.kind} { ${names.map(name => name.replace(' as ', ': ')).join(', ')} } = ${from}${semicolon}`
        : `import ${local === undefined ? '' : `${local}, `}{ ${names.join(', ')} } ${from}${semicolon}`)
    } else if (local !== undefined) {
      lines.push(`import ${local} ${from}${semicolon}`)
    }
  }
  if (lines.length === 0) {
    return splices
  }
  const end = anchor.range[1]
  const breakAt = text.indexOf('\n', end)
  const lineEnd = breakAt === -1 ? text.length : text[breakAt - 1] === '\r' ? breakAt - 1 : breakAt
  const straddles = source.comments.some(([start, stop]) => start < lineEnd && stop > lineEnd)
  const at = straddles ? end : lineEnd
  return [...splices, { start: at, end: at, text: lines.map(line => `${lineEnding}${line}`).join('') }]
}

/** Whether `loader` loads the file with jiti: itself, or as the loader a mixed one picks for it. */
export function loadsWithJiti (loader: FileLoader, filePath: string): boolean {
  if (loader instanceof MixedFileLoader) {
    const chosen = [...loader.loaders].find(candidate => candidate.isAuthoritativeFor(filePath))
    return chosen !== undefined && loadsWithJiti(chosen, filePath)
  }
  return loader instanceof JitiFileLoader && loader.isAuthoritativeFor(filePath)
}

/**
 * Where a top-level declaration of the file binds `name` from
 * `checkly/constructs`, as a value: a named specifier of an `import`, or a
 * property of a destructuring `require`, with the members of the list it
 * sits in. `others` is how many bindings the statement has besides that
 * list (an `import`'s default binding). A type-only or namespace import is
 * not looked at.
 */
function constructsBinding (program: TSESTree.Program, name: string): {
  statement: TSESTree.ProgramStatement
  members: Node[]
  member: Node
  others: number
} | undefined {
  for (const statement of program.body) {
    if (statement.type === 'ImportDeclaration') {
      if (statement.source.value !== CONSTRUCTS_MODULE || statement.importKind === 'type') {
        continue
      }
      const named = statement.specifiers.filter(specifier => specifier.type === 'ImportSpecifier')
      const member = named.find(specifier => specifier.local.name === name && specifier.importKind !== 'type')
      if (member !== undefined) {
        return { statement, members: named, member, others: statement.specifiers.length - named.length }
      }
    } else if (statement.type === 'VariableDeclaration' && statement.declarations.length === 1) {
      const [{ id, init }] = statement.declarations
      if (id.type !== 'ObjectPattern' || requiredModule(init) !== CONSTRUCTS_MODULE) {
        continue
      }
      const member = id.properties.find(property => property.type === 'Property'
        && property.value.type === 'Identifier' && property.value.name === name)
      if (member !== undefined) {
        return { statement, members: id.properties, member, others: 0 }
      }
    }
  }
  return undefined
}

/**
 * The text of `source` without the bindings of `names` from
 * `checkly/constructs` that nothing else in the file reads any more (the
 * class a removed `fromId()` element was called on), and the names it took
 * out. A binding goes from its `import { … }` or destructuring `require`
 * with the comma beside it; `import checkly, { AlertChannel }` keeps
 * `import checkly`; a statement goes whole only when it binds nothing else.
 * Imports of other modules are never touched: the user's own file may be
 * what loads the constructs it declares, and a binding left unread there
 * does no harm.
 */
export function removeUnusedImports (
  source: ParsedSource, names: readonly string[],
): { text: string, removed: { name: string, from: string }[] } {
  let current = source
  const removed: { name: string, from: string }[] = []
  for (const name of names) {
    const { text, program } = current
    const found = constructsBinding(program, name)
    // An import reads no binding; the name in one (`import type { AlertChannel as Channel }`) is another module's.
    if (found === undefined || program.body.some(statement => statement !== found.statement
      && statement.type !== 'ImportDeclaration' && usesIdentifier(statement, name))) {
      continue
    }
    const { statement, members, member, others } = found
    const index = members.indexOf(member)
    let splice: Splice
    if (members.length > 1) {
      // With the comma after it, or the one before it for the last member.
      splice = index < members.length - 1
        ? { start: member.range[0], end: members[index + 1].range[0], text: '' }
        : { start: members[index - 1].range[1], end: member.range[1], text: '' }
    } else if (others > 0) {
      // `import checkly, { AlertChannel } from …` keeps `import checkly from …`.
      const open = text.lastIndexOf(',', member.range[0])
      const close = text.indexOf('}', member.range[1]) + 1
      splice = { start: open, end: close, text: '' }
    } else {
      const lineBreak = text.indexOf('\n', statement.range[1])
      splice = { start: statement.range[0], end: lineBreak === -1 ? statement.range[1] : lineBreak + 1, text: '' }
    }
    current = parseSource(current.path, text.slice(0, splice.start) + splice.text + text.slice(splice.end))
    removed.push({ name, from: CONSTRUCTS_MODULE })
  }
  return { text: current.text, removed }
}
