import path from 'node:path'
import * as acorn from 'acorn'
import type { TSESTree } from '@typescript-eslint/types'

import * as constructs from '../../constructs/index.js'
import type { Construct } from '../../constructs/construct.js'
import { singleLineCommentText } from '../../sourcegen/index.js'
import { loadOxcParser, parseWithOxc, type ParseSync } from '../oxc-parser.js'

/**
 * Reads a construct's source file far enough to find the `new X('id', { … })`
 * that declared it, so `literal-edit.ts` can splice values into that options
 * object by byte range.
 *
 * Two parsers, one AST shape: `.js`/`.mjs`/`.cjs` go through acorn and
 * TypeScript and JSX through oxc-parser, as the check dependency parser reads
 * them. Both produce ESTree nodes carrying `range` (oxc's TypeScript nodes
 * are the ones `@typescript-eslint/types` describes), and only `range` and
 * the node types below are read. Recast (which edits `checkly.config.ts` elsewhere in the CLI) is not
 * used: its acorn parser cannot read TypeScript, and reprinting a touched
 * node re-quotes it, whereas splicing by range leaves every other byte of the
 * file exactly as the user wrote it.
 */

/** The extensions of the JavaScript files a construct may be declared in. */
export const JAVASCRIPT_EXTENSIONS: readonly string[] = ['.js', '.mjs', '.cjs', '.jsx']
/** The extensions of the TypeScript files a construct may be declared in. */
export const TYPESCRIPT_EXTENSIONS: readonly string[] = ['.ts', '.mts', '.cts', '.tsx']
/** Every extension of a file `parseSource` reads. */
export const SOURCE_EXTENSIONS: readonly string[] = [...JAVASCRIPT_EXTENSIONS, ...TYPESCRIPT_EXTENSIONS]

/** Why a file, a construct or a value cannot be edited; the message is shown to the user as the reason it was skipped. */
export class WriteBackSkipped extends Error {}

export type Node = TSESTree.Node

/** A token or a comment of the parsed file: only its kind and where it sits are read. */
export interface SourceToken {
  kind: 'token' | 'comment'
  /** The token's text; empty for a comment. */
  value: string
  range: [number, number]
}

/**
 * A parsed file with its comments, which the splicer needs to tell a comma
 * of the source from one inside a comment.
 */
export interface ParsedSource {
  /** The file the text was read from, as `parseSource` was given it. */
  path: string
  /** The text the program was parsed from; every range below indexes it. */
  text: string
  program: TSESTree.Program
  /** The `[start, end)` of every comment, in source order. */
  comments: Array<[number, number]>
}

/** A replacement of the bytes `[start, end)` of the parsed text. */
export interface Splice {
  start: number
  end: number
  text: string
}

const WORD_CHARACTER = /[\p{ID_Continue}$\u200c\u200d]/u

/**
 * The tokens and comments lying within `[start, end)`, read off the text of
 * a gap between two nodes, such as between a list's last member and its
 * closing bracket, or between `import` and a specifier. Such a gap holds
 * only whitespace, comments, punctuation and keywords or names (`from`, a
 * default import), never a string or a regular expression, so outside the
 * parser's comments each run of word characters is one token and every
 * other non-space character is a one-character token.
 */
export function gapTokens (source: ParsedSource, start: number, end: number): SourceToken[] {
  const { text, comments } = source
  const tokens: SourceToken[] = []
  const first = comments.findIndex(comment => comment[0] >= start)
  let next = first === -1 ? comments.length : first
  let at = start
  while (at < end) {
    const comment = comments[next]
    if (comment !== undefined && comment[0] === at) {
      if (comment[1] <= end) {
        tokens.push({ kind: 'comment', value: '', range: comment })
      }
      at = comment[1]
      next++
    } else if (/\s/.test(text[at])) {
      at++
    } else {
      let tokenEnd = at + 1
      if (WORD_CHARACTER.test(text[at])) {
        while (tokenEnd < end && WORD_CHARACTER.test(text[tokenEnd])) {
          tokenEnd++
        }
      }
      tokens.push({ kind: 'token', value: text.slice(at, tokenEnd), range: [at, tokenEnd] })
      at = tokenEnd
    }
  }
  return tokens
}

const CHECKLY_MODULE = /^checkly(\/.*)?$/

/** The one module that exports the constructs and their helpers by name. */
export const CONSTRUCTS_MODULE = 'checkly/constructs'

export function parseSource (filePath: string, text: string, loadParser = loadOxcParser): ParsedSource {
  const extension = path.extname(filePath)
  if (!SOURCE_EXTENSIONS.includes(extension)) {
    throw new WriteBackSkipped(`${extension === '' ? 'the file' : `"${extension}"`} is not a JavaScript or TypeScript file`)
  }
  try {
    if (extension === '.js' || extension === '.mjs' || extension === '.cjs') {
      const comments: Array<[number, number]> = []
      // The same options the check dependency parser reads .js files with,
      // so the two agree on what parses.
      const program = acorn.parse(text, {
        ecmaVersion: 'latest',
        ranges: true,
        allowHashBang: true,
        allowImportExportEverywhere: true,
        allowReturnOutsideFunction: true,
        allowAwaitOutsideFunction: true,
        onComment: (_block, _text, start, end) => comments.push([start, end]),
      }) as unknown as TSESTree.Program
      return { path: filePath, text, program, comments }
    }
    let parseSync: ParseSync
    try {
      parseSync = loadParser()
    } catch (err: any) {
      // oxc-parser's own reason, e.g. "Cannot find native binding.", without
      // the reinstall instructions or require stack that follow it.
      const cause = err?.cause ?? err
      const reason = String(cause instanceof Error ? cause.message : cause).split('\n')[0].split(/(?<=\.)\s/)[0]
      throw new WriteBackSkipped(`oxc-parser, which reads TypeScript and JSX files, failed to load (${reason});`
        + ' reinstall the project\'s dependencies')
    }
    // Without `preserveParens`, a parenthesized expression's range excludes
    // its parentheses, as typescript-estree's and acorn's do.
    const result = parseWithOxc(parseSync, filePath, text, { range: true, preserveParens: false })
    return {
      path: filePath,
      text,
      program: result.program as unknown as TSESTree.Program,
      comments: result.comments.map(({ start, end }): [number, number] => [start, end]),
    }
  } catch (err: any) {
    if (err instanceof WriteBackSkipped) {
      throw err
    }
    throw new WriteBackSkipped(`could not parse the file: ${err.message}`)
  }
}

/**
 * Every node below (and including) `root`, in source order: a parent before
 * its children, and siblings by where they start, whatever order the parser
 * put their keys in. Only object-valued keys are followed, which covers every
 * ESTree child slot.
 */
export function* walk (root: Node): Generator<Node> {
  const stack: Node[] = [root]
  while (stack.length > 0) {
    const node = stack.pop() as Node
    yield node
    const children: Node[] = []
    for (const [key, value] of Object.entries(node)) {
      // `parent` would cycle.
      if (key === 'parent') {
        continue
      }
      if (Array.isArray(value)) {
        for (const element of value) {
          if (isNode(element)) {
            children.push(element)
          }
        }
      } else if (isNode(value)) {
        children.push(value)
      }
    }
    children.sort((a, b) => a.range[0] - b.range[0])
    for (let i = children.length - 1; i >= 0; i--) {
      stack.push(children[i])
    }
  }
}

function isNode (value: unknown): value is Node {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string'
}

/** The string a literal argument spells, for a plain string literal or a template with no `${}` in it. */
export function stringOf (node: Node | null | undefined): string | undefined {
  if (node === null || node === undefined) {
    return undefined
  }
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value
  }
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1) {
    return node.quasis[0].value.cooked ?? undefined
  }
  return undefined
}

/**
 * The local names this file binds to the given exported names of a checkly
 * package: `import { ApiCheck } from 'checkly/constructs'`,
 * `import { ApiCheck as Api } from 'checkly'`, and the top-level
 * `const { ApiCheck } = require('checkly/constructs')` (with or without a
 * rename). Anything bound another way — a namespace import, a re-export from
 * the user's own module, a wrapper class — is not a construct call this
 * module can recognise, which keeps it from editing the options of a class
 * that merely shares the name. A type-only import (`import type`, or a
 * `type` specifier) binds nothing at runtime and is not a binding here.
 * Scope is not tracked: a local that shadows the import inside a function
 * is taken for it, which the logical id and the later read-back of the edit
 * bound.
 */
export function checklyBindings (program: TSESTree.Program, exportedNames: ReadonlySet<string>): Set<string> {
  const locals = new Set<string>()
  for (const statement of program.body) {
    if (statement.type === 'ImportDeclaration') {
      if (typeof statement.source.value !== 'string' || !CHECKLY_MODULE.test(statement.source.value)
        || statement.importKind === 'type') {
        continue
      }
      for (const specifier of statement.specifiers) {
        if (specifier.type !== 'ImportSpecifier' || specifier.importKind === 'type') {
          continue
        }
        const imported = specifier.imported.type === 'Identifier' ? specifier.imported.name : stringOf(specifier.imported)
        if (imported !== undefined && exportedNames.has(imported)) {
          locals.add(specifier.local.name)
        }
      }
    } else if (statement.type === 'VariableDeclaration') {
      for (const declarator of statement.declarations) {
        if (declarator.id.type !== 'ObjectPattern' || !isChecklyRequire(declarator.init)) {
          continue
        }
        for (const property of declarator.id.properties) {
          if (property.type !== 'Property' || property.computed || property.value.type !== 'Identifier') {
            continue
          }
          const imported = property.key.type === 'Identifier' ? property.key.name : stringOf(property.key)
          if (imported !== undefined && exportedNames.has(imported)) {
            locals.add(property.value.name)
          }
        }
      }
    }
  }
  return locals
}

/** The one local name the file binds an exported name to, if any (the first when several). */
export function localBinding (program: TSESTree.Program, name: string): string | undefined {
  return [...checklyBindings(program, new Set([name]))][0]
}

/**
 * A member to append to a list: its text, and the text of a line comment
 * to write after it (and after the comma that separates it from the next)
 * where the member ends a line.
 */
export interface ListMember {
  text: string
  comment?: string
}

/** A list member as a `ListMember`. */
export const listMember = (member: string | ListMember): ListMember =>
  typeof member === 'string' ? { text: member } : member

/**
 * ` // <comment>`, its text made safe for a line comment
 * (`singleLineCommentText`: a line break would end the comment and turn the
 * rest into code), or nothing for no comment or one that is empty then.
 */
export function lineComment (comment: string | undefined): string {
  const text = comment === undefined ? '' : singleLineCommentText(comment)
  return text === '' ? '' : ` // ${text}`
}

/**
 * The splice that appends `members` to a multi-line list after its last
 * member: one per line at `indentation`, after the line the last member
 * (or its comma) ends on, so a comment on that line stays with that
 * member — unless a comment runs on past that line end, in which case they
 * go right after the member's comma rather than into the comment. The
 * trailing comma is kept when the list has one, and added to the last
 * member when it has none; `close` is the offset of the closing bracket.
 * A member's comment follows its comma, and is left out when the new lines
 * are not followed by a line break of the list's own (the closing bracket
 * or a comment share the last member's line), since it would swallow them.
 */
export function appendAfterLast (
  source: ParsedSource,
  last: Node,
  close: number,
  members: readonly (string | ListMember)[],
  indentation: string,
  lineEnding: string,
): Splice {
  const { text } = source
  const comma = gapTokens(source, last.range[1], close).find(token => token.kind === 'token' && token.value === ',')
  const afterMember = comma === undefined ? last.range[1] : comma.range[1]
  const breakAt = text.indexOf('\n', afterMember)
  const lineEnd = breakAt === -1 || breakAt >= close
    ? afterMember
    : text[breakAt - 1] === '\r' ? breakAt - 1 : breakAt
  const straddles = gapTokens(source, last.range[1], close)
    .some(token => token.range[0] < lineEnd && token.range[1] > lineEnd)
  const at = straddles ? afterMember : lineEnd
  const endsLine = !straddles && breakAt !== -1 && breakAt < close
  const lines = members.map(listMember).map((member, index) => {
    const separator = index < members.length - 1 || comma !== undefined ? ',' : ''
    return `${lineEnding}${indentation}${member.text}${separator}${endsLine ? lineComment(member.comment) : ''}`
  }).join('')
  if (comma === undefined) {
    // The comma goes on the member; whatever sat between it and the line
    // end (a comment) is kept, and the new lines follow.
    return { start: last.range[1], end: at, text: `,${text.slice(last.range[1], at)}${lines}` }
  }
  return { start: at, end: at, text: lines }
}

export function isChecklyRequire (node: Node | null | undefined): boolean {
  return node !== null && node !== undefined
    && node.type === 'CallExpression'
    && node.callee.type === 'Identifier' && node.callee.name === 'require'
    && node.arguments.length === 1
    && CHECKLY_MODULE.test(stringOf(node.arguments[0]) ?? '')
}

/** A name that can be written as an identifier: a variable, or an object key without quotes. */
export const IDENTIFIER = /^[A-Za-z_$][\w$]*$/

/**
 * The names `checkly/constructs` exports for a construct's class; empty for a
 * class of the user's own. One set per class, shared by every caller.
 */
export function exportedNamesOf (construct: Construct): ReadonlySet<string> {
  let names = exportedNamesByClass.get(construct.constructor)
  if (names === undefined) {
    const found = new Set<string>()
    for (const [name, value] of Object.entries(constructs)) {
      if (value === construct.constructor) {
        found.add(name)
      }
    }
    names = found
    exportedNamesByClass.set(construct.constructor, names)
  }
  return names
}

/** `exportedNamesOf` by class: the names `checkly/constructs` exports never change. */
const exportedNamesByClass = new WeakMap<object, ReadonlySet<string>>()

/** Whether a node is `new <Class>('<logicalId>', …)` of a class one of `locals` is bound to. */
export function isConstructCall (
  node: Node | null | undefined,
  locals: ReadonlySet<string>,
  logicalId: string,
): node is TSESTree.NewExpression {
  return node?.type === 'NewExpression' && node.callee.type === 'Identifier' && locals.has(node.callee.name)
    && stringOf(node.arguments[0]) === logicalId
}

/** Every `new <Class>('<logicalId>', …)` in the program, of a class one of `locals` is bound to, in source order. */
function constructCalls (
  program: TSESTree.Program,
  locals: ReadonlySet<string>,
  logicalId: string,
): TSESTree.NewExpression[] {
  const calls: TSESTree.NewExpression[] = []
  for (const node of walk(program)) {
    if (isConstructCall(node, locals, logicalId)) {
      calls.push(node)
    }
  }
  return calls
}

/**
 * The options object literal of the one `new <Class>('<logicalId>', { … })`
 * in the file, where `<Class>` is bound to one of `exportedNames` from a
 * checkly package.
 *
 * @throws WriteBackSkipped when the file has no such call, several of them,
 * or its options are not a plain object literal (a variable, a spread, a call,
 * a TypeScript `as`/`satisfies` wrapper): anything the rewriter cannot edit
 * without guessing what the code means.
 */
export function findConstructOptions (
  { program }: ParsedSource,
  logicalId: string,
  exportedNames: ReadonlySet<string>,
): TSESTree.ObjectExpression {
  const locals = checklyBindings(program, exportedNames)
  const names = [...exportedNames].sort().join(' or ')
  if (locals.size === 0) {
    throw new WriteBackSkipped(`${names} is not imported from checkly in this file`)
  }
  const matches = constructCalls(program, locals, logicalId)
  if (matches.length === 0) {
    throw new WriteBackSkipped(`no \`new ${[...locals].sort().join('|')}('${logicalId}', …)\` found in this file`)
  }
  if (matches.length > 1) {
    throw new WriteBackSkipped(`several constructs use the logical id '${logicalId}' in this file`)
  }
  const options = matches[0].arguments[1]
  if (options === undefined || options.type !== 'ObjectExpression') {
    throw new WriteBackSkipped('its options are not a plain object literal')
  }
  if (options.properties.some(property => property.type === 'SpreadElement')) {
    throw new WriteBackSkipped('its options spread another object')
  }
  return options
}

/**
 * What the file writes before the `new` of its one
 * `new <Class>('<logicalId>', …)`, where `<Class>` is bound to one of
 * `exportedNames` from a checkly package, on one line: the declaration
 * as written when the call initialises a top-level variable
 * (`export const api: ApiCheck = `, `let api = `; of a declaration of
 * several variables, the keyword and the one the call initialises) or is
 * the file's default export (`export default `), and nothing for a call
 * made anywhere else (a statement of its own, an array element, an
 * argument, a function's body, a call wrapped in `as` or `satisfies` or
 * in parentheses, an opening with a comment in it).
 * Whitespace runs read as one space, so a declaration split over lines
 * reads as one. Undefined when the file has no such call, or several (a
 * class reached through a namespace, `new constructs.ApiCheck(…)`, is no
 * such call).
 */
export function findConstructOpening (
  { program, text, comments }: ParsedSource,
  logicalId: string,
  exportedNames: ReadonlySet<string>,
): string | undefined {
  const calls = constructCalls(program, checklyBindings(program, exportedNames), logicalId)
  if (calls.length !== 1) {
    return undefined
  }
  const [call] = calls
  // Written only when nothing but whitespace stands between the `=` (or
  // `export default`) and the `new`, and no comment sits in the opening: a
  // parenthesised call would leave its `(` unbalanced, and a line comment
  // would read as commenting out the call.
  const commented = (start: number) => comments.some(([from, to]) => from < call.range[0] && to > start)
  const oneLine = (written: string) => `${written.replace(/\s+/g, ' ').trimEnd()} `
  for (const statement of program.body) {
    if (statement.type === 'ExportDefaultDeclaration' && statement.declaration === call) {
      const written = text.slice(statement.range[0], call.range[0])
      return /^export\s+default\s*$/.test(written) && !commented(statement.range[0]) ? oneLine(written) : ''
    }
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (declaration?.type !== 'VariableDeclaration') {
      continue
    }
    const declarator = declaration.declarations.find(({ init }) => init === call)
    if (declarator !== undefined) {
      const keyword = text.slice(statement.range[0], declaration.declarations[0].range[0])
      const written = text.slice(declarator.range[0], call.range[0])
      const plain = /=\s*$/.test(written) && !commented(statement.range[0])
      return plain ? oneLine(keyword + written) : ''
    }
  }
  return ''
}

/**
 * The top-level variable the file initialises with its one
 * `new <Class>('<logicalId>', …)`, exported or not, where `<Class>` is bound
 * to one of `exportedNames` from a checkly package: its name, whether an
 * `export const` declares it, and where its declarator ends (code after that
 * offset can read it). None when the construct is not declared that way (made
 * inside a function or a loop, passed straight to another call,
 * destructured), or when several declarations match.
 */
export function findConstructDeclaration (
  { program }: ParsedSource,
  logicalId: string,
  exportedNames: ReadonlySet<string>,
): ConstructDeclaration | undefined {
  const index = declarationIndexOf(program)
  const locals = index.bindings(exportedNames)
  const found = (index.byLogicalId().get(logicalId) ?? []).filter(({ init }) => locals.has(init.callee.name))
  return found.length === 1 ? found[0].declaration : undefined
}

/** A top-level variable declaration of a construct: its name, whether `export const` declares it, and where its declarator ends. */
export interface ConstructDeclaration {
  variable: string
  exported: boolean
  end: number
}

/** A top-level declarator binding an identifier, with the value it is initialised with. */
interface TopLevelDeclarator {
  init: Node | null
  declaration: ConstructDeclaration
}

/** A `new <Identifier>('<string>', …)`: the shape `isConstructCall` matches, whatever the class is bound to. */
type ConstructCallShape = TSESTree.NewExpression & { callee: TSESTree.Identifier }

/**
 * What the declaration lookups read of a program, gathered once however many
 * constructs are looked up in it: its top-level declarators, those of them
 * initialised with a construct call by the call's logical id, and the
 * checkly bindings per set of exported names. A lookup then makes no pass
 * over the program, so reading the declarations of every construct of a
 * file stays linear in its size.
 */
interface DeclarationIndex {
  declarators: readonly TopLevelDeclarator[]
  byLogicalId: () => ReadonlyMap<string, ReadonlyArray<TopLevelDeclarator & { init: ConstructCallShape }>>
  bindings: (exportedNames: ReadonlySet<string>) => ReadonlySet<string>
}

/** Keyed by the program, which is never changed once parsed: an edited file is parsed again. */
const declarationIndexes = new WeakMap<TSESTree.Program, DeclarationIndex>()

function declarationIndexOf (program: TSESTree.Program): DeclarationIndex {
  const cached = declarationIndexes.get(program)
  if (cached !== undefined) {
    return cached
  }
  const declarators: TopLevelDeclarator[] = []
  for (const statement of program.body) {
    const exported = statement.type === 'ExportNamedDeclaration'
    const declaration = exported ? statement.declaration : statement
    if (declaration?.type !== 'VariableDeclaration') {
      continue
    }
    for (const { id, init, range } of declaration.declarations) {
      if (id.type === 'Identifier') {
        declarators.push({ init, declaration: { variable: id.name, exported, end: range[1] } })
      }
    }
  }
  let byLogicalId: Map<string, Array<TopLevelDeclarator & { init: ConstructCallShape }>> | undefined
  // Keyed by the set itself: `exportedNamesOf` hands out one set per class.
  const bindings = new WeakMap<ReadonlySet<string>, ReadonlySet<string>>()
  const index: DeclarationIndex = {
    declarators,
    byLogicalId: () => {
      if (byLogicalId === undefined) {
        byLogicalId = new Map()
        for (const declarator of declarators) {
          const { init } = declarator
          const logicalId = init?.type === 'NewExpression' && init.callee.type === 'Identifier'
            ? stringOf(init.arguments[0])
            : undefined
          if (logicalId === undefined) {
            continue
          }
          let entries = byLogicalId.get(logicalId)
          if (entries === undefined) {
            entries = []
            byLogicalId.set(logicalId, entries)
          }
          entries.push(declarator as TopLevelDeclarator & { init: ConstructCallShape })
        }
      }
      return byLogicalId
    },
    bindings: exportedNames => {
      let locals = bindings.get(exportedNames)
      if (locals === undefined) {
        locals = checklyBindings(program, exportedNames)
        bindings.set(exportedNames, locals)
      }
      return locals
    },
  }
  declarationIndexes.set(program, index)
  return index
}

/** The one top-level variable declaration whose initialiser `matches`; none when there is none or several. */
function findTopLevelDeclaration (
  program: TSESTree.Program,
  matches: (init: Node | null) => boolean,
): ConstructDeclaration | undefined {
  const found = declarationIndexOf(program).declarators.filter(({ init }) => matches(init))
  return found.length === 1 ? found[0].declaration : undefined
}

/**
 * The names `checkly/constructs` exports for the classes whose `fromId()`
 * makes a reference of `type`: `AlertChannel` and each of its subclasses for
 * an alert channel, `PrivateLocation` for a private location.
 */
function fromIdClassNamesOf (type: string): Set<string> {
  const names = new Set<string>()
  for (const [name, value] of Object.entries(constructs)) {
    if (typeof value === 'function' && typeof (value as { fromId?: unknown }).fromId === 'function'
      && (value as { __checklyType?: unknown }).__checklyType === type) {
      names.add(name)
    }
  }
  return names
}

/**
 * The one argument of `<Class>.fromId(<argument>)`, with the class one of
 * `locals` binds; undefined for any other node.
 */
export function fromIdArgumentOf (node: Node | null | undefined, locals: ReadonlySet<string>): Node | undefined {
  if (node?.type !== 'CallExpression' || node.arguments.length !== 1) {
    return undefined
  }
  const { callee } = node
  return callee.type === 'MemberExpression' && !callee.computed
    && callee.object.type === 'Identifier' && locals.has(callee.object.name)
    && callee.property.type === 'Identifier' && callee.property.name === 'fromId'
    ? node.arguments[0]
    : undefined
}

/** Whether a node is `<Class>.fromId(<physicalId>)` of a class one of `locals` is bound to. */
function isFromIdCallOf (node: Node | null | undefined, locals: ReadonlySet<string>, physicalId: string): boolean {
  const argument = fromIdArgumentOf(node, locals)
  const value = argument?.type === 'Literal' && typeof argument.value === 'number'
    ? String(argument.value)
    : stringOf(argument)
  return value === physicalId
}

/**
 * The top-level variable declaration of `construct` in a file, as
 * `findConstructDeclaration` finds it. A reference construct (`fromId()`,
 * `member: false`) is declared by `<Class>.fromId(<its physical id>)`, on any
 * class of its type, or by its own class's constructor with its logical id.
 */
export function findDeclarationOf (source: ParsedSource, construct: Construct): ConstructDeclaration | undefined {
  const { logicalId, physicalId } = construct
  const own = exportedNamesOf(construct)
  if (construct.member !== false || physicalId === undefined || physicalId === null) {
    return findConstructDeclaration(source, logicalId, own)
  }
  const constructors = checklyBindings(source.program, own)
  const classes = checklyBindings(source.program, fromIdClassNamesOf(construct.type))
  return findTopLevelDeclaration(source.program, init => isConstructCall(init, constructors, logicalId)
    || isFromIdCallOf(init, classes, String(physicalId)))
}

/** The name of a plain `key: value` member, or undefined for a spread, method, accessor or computed key. */
export function memberName (property: TSESTree.ObjectExpressionProperty | TSESTree.SpreadElement): string | undefined {
  if (property.type !== 'Property' || property.computed || property.kind !== 'init' || property.method) {
    return undefined
  }
  if (property.key.type === 'Identifier') {
    return property.key.name
  }
  if (property.key.type === 'Literal' && typeof property.key.value === 'string') {
    return property.key.value
  }
  return undefined
}

/** A value with the TypeScript wrappers that change nothing at run time (`as`, `satisfies`, `!`) taken off. */
function unwrapped (node: Node): Node {
  let current = node
  while (current.type === 'TSAsExpression' || current.type === 'TSSatisfiesExpression'
    || current.type === 'TSNonNullExpression') {
    current = current.expression
  }
  return current
}

/**
 * The properties a construct's options literal spells out, as the dotted
 * paths `ContextOptions.spelledOut` takes: every plain `key: value` member,
 * the members of an object value under its key, the members of the one
 * object argument of a call or `new` (a builder such as
 * `RetryStrategyBuilder.linearStrategy({ … })`) under the property's key,
 * and, for an object element of an array with a string `key` property, its
 * members under `<path>[<key>]`. Spreads, computed keys, methods and
 * elements without such a key add nothing, and neither do the arguments of a
 * call with several (`AlertEscalationBuilder.runBasedEscalation(1, { … })`):
 * the codegen could not tell which value they stand for.
 */
export function spelledOutPaths (options: TSESTree.ObjectExpression): Set<string> {
  const paths = new Set<string>()
  const visitValue = (value: Node, path: string): void => {
    const node = unwrapped(value)
    if (node.type === 'ObjectExpression') {
      visitObject(node, path)
    } else if ((node.type === 'CallExpression' || node.type === 'NewExpression') && node.arguments.length === 1) {
      const argument = unwrapped(node.arguments[0])
      if (argument.type === 'ObjectExpression') {
        visitObject(argument, path)
      }
    } else if (node.type === 'ArrayExpression') {
      for (const element of node.elements) {
        const unwrappedElement = element === null ? null : unwrapped(element)
        if (unwrappedElement?.type !== 'ObjectExpression') {
          continue
        }
        const keyProperty = unwrappedElement.properties.find(property => memberName(property) === 'key')
        const key = keyProperty === undefined
          ? undefined
          : stringOf(unwrapped((keyProperty as TSESTree.ObjectExpressionProperty).value))
        if (key !== undefined) {
          visitObject(unwrappedElement, `${path}[${key}]`)
        }
      }
    }
  }
  const visitObject = (object: TSESTree.ObjectExpression, prefix: string): void => {
    for (const property of object.properties) {
      const name = memberName(property)
      if (name === undefined) {
        continue
      }
      const path = prefix === '' ? name : `${prefix}.${name}`
      paths.add(path)
      visitValue((property as TSESTree.ObjectExpressionProperty).value, path)
    }
  }
  visitObject(options, '')
  return paths
}

/**
 * Whether `name` is used as an identifier anywhere in the program: a
 * declaration, an import, a reference, a type name. Member and property
 * names (`x.name`, `{ name: 1 }`) are not identifiers of the name. `walk`
 * yields a parent before its children, so the key or property node to
 * ignore is known by the time it comes up.
 */
/**
 * Whether the program binds `name` at its top level: an import, a variable,
 * function or class declaration. A global such as `Date` that a file binds
 * to something of its own is not the global there.
 */
export function declaresName (program: TSESTree.Program, name: string): boolean {
  for (const statement of program.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (declaration === null || declaration === undefined) {
      continue
    }
    if (declaration.type === 'ImportDeclaration') {
      if (declaration.specifiers.some(specifier => specifier.local.name === name)) {
        return true
      }
    } else if (declaration.type === 'VariableDeclaration') {
      if (declaration.declarations.some(declarator => usesIdentifier(declarator.id, name))) {
        return true
      }
    } else if ((declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration')
      && declaration.id?.name === name) {
      return true
    }
  }
  return false
}

export function usesIdentifier (root: Node, name: string): boolean {
  const ignored = new Set<Node>()
  for (const node of walk(root)) {
    if (node.type === 'MemberExpression' && !node.computed) {
      ignored.add(node.property)
    }
    if ('key' in node && 'computed' in node && node.computed === false) {
      ignored.add(node.key as Node)
    }
    if (node.type === 'Identifier' && node.name === name && !ignored.has(node)) {
      return true
    }
  }
  return false
}
