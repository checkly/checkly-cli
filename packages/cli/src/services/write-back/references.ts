import fs from 'node:fs'
import { isBuiltin } from 'node:module'
import path from 'node:path'

import type { TSESTree } from '@typescript-eslint/types'

import type { Construct } from '../../constructs/construct.js'
import {
  constructVariableName, Context, type ContextOptions, type ReferencedNames, VARIABLE_BASES,
} from '../../constructs/internal/codegen/index.js'
import type { FriendVariableLocator } from '../../constructs/internal/codegen/context.js'
import {
  type FriendRegistration, type FriendType, registerFriend, registerValidAuxiliaryPrivateLocationSlugs,
  registerValidAuxiliaryStatusPages,
} from '../../codegen/generate.js'
import type { Project, ProjectData } from '../../constructs/project.js'
import { type ConstructExport, Session } from '../../constructs/session.js'
import type { AuxiliaryResourceSync, DiffEntry, FriendResourceSync } from '../../rest/projects.js'
import {
  idKey, NUMERIC_ID_TYPES, type PhysicalIds, physicalIdsFromPlan, REFERENCEABLE_TYPES,
} from '../deploy-diff/import-shape.js'
import { registerProjectStatusPageVersions } from '../deploy-diff/render.js'
import { SourceIndex } from '../deploy-diff/source-index.js'
import { exportsAsDefault, exportsOf, ownExportName } from '../deploy-diff/variable-names.js'
import { isCommonJs } from '../module-syntax.js'
import { isRelative, loadedModules, moduleBinding, moduleCandidates, resolvesTo } from './imports.js'
import {
  findDeclarationOf,
  IDENTIFIER,
  parseSource,
  type ParsedSource,
  SOURCE_EXTENSIONS,
  spelledOutPaths,
  stringOf,
  WriteBackSkipped,
} from './source-file.js'

/**
 * What the write-back needs to write a reference to another resource the
 * way `checkly import` would: a construct of the project by its variable,
 * imported from the file that exports it, and so a resource the code holds
 * in a variable as a reference (`export const onCall = AlertChannel.fromId(5)`);
 * anything else as a private location's slug or as `<Class>.fromId(…)`.
 *
 * The codegen does the spelling. It looks a physical id up among the
 * "friends" registered on its `Context` (constructs other code may import)
 * and falls back to the slug or `fromId` for an id it does not find. Falling
 * back is right for a resource the project does not declare, and wrong for
 * one it does: the code would stop referring to its own construct. So every
 * id is classified first (`classify`), and a construct of the project that
 * cannot be referred to from the edited file (not exported, declared further
 * down that file, in a file that imports the edited one, directly or through
 * others) is refused with the reason rather than written as `fromId`. A
 * reference construct is no construct of the project: when its variable
 * cannot be referred to, the reference is written as the fallback, which
 * still means the same resource. The deploy preview shows such a reference
 * by its variable all the same (`constructVariableNames`), so the code
 * update may spell it otherwise than the preview did.
 */

/** A construct other code can refer to by name: where it is declared, the name, and its class for messages. */
export interface ReferenceFriend extends ConstructExport {
  className: string
}

export type Classification =
  /**
   * Not a construct of the project, nor held in a variable the edited file
   * can refer to: the codegen writes a private location's slug or
   * `<Class>.fromId(…)`.
   */
  | { kind: 'fromId' }
  /**
   * A construct of the project, or a reference construct's variable, the
   * edited file can refer to by `friend.exportName`, or for a default export
   * (`'default'`) by a default import bound to `friend.local`.
   */
  | { kind: 'variable', friend: ReferenceFriend }
  | { kind: 'refused', reason: string }

/** The codegen context of one edited construct, with the friends registered on it. */
export interface ConstructReferences {
  context: WriteBackContext
  friends: readonly ReferenceFriend[]
  /** `WriteBackReferences.classify` for this construct. */
  classify: (type: string, physicalId: string | number) => Classification
}

/**
 * The codegen context of one edited construct. A codegen looks a referenced
 * id up among the friends and, missing it, writes `<Class>.fromId(…)`. For a
 * construct of the project that is never right, so a miss on a project
 * member that `classify` refuses throws `WriteBackSkipped` with the reason,
 * and since a codegen may catch it and fall back anyway, keeps the reason
 * for `takeRefusals`, which the reference edit checks after building.
 */
export class WriteBackContext extends Context {
  readonly #classify: (type: string, physicalId: string | number) => Classification
  #refusals: string[] = []

  constructor (options: ContextOptions, classify: (type: string, physicalId: string | number) => Classification) {
    super(options)
    this.#classify = classify
  }

  /** The refusals since the last call. */
  takeRefusals (): string[] {
    const refusals = this.#refusals
    this.#refusals = []
    return refusals
  }

  #miss (type: string, physicalId: string | number, err: unknown): never {
    const classification = this.#classify(type, physicalId)
    if (classification.kind === 'refused') {
      this.#refusals.push(classification.reason)
      throw new WriteBackSkipped(classification.reason)
    }
    throw err
  }

  lookupFriendCheckGroup (physicalId: number): FriendVariableLocator {
    try {
      return super.lookupFriendCheckGroup(physicalId)
    } catch (err) {
      return this.#miss('check-group', physicalId, err)
    }
  }

  lookupFriendAlertChannel (physicalId: number): FriendVariableLocator {
    try {
      return super.lookupFriendAlertChannel(physicalId)
    } catch (err) {
      return this.#miss('alert-channel', physicalId, err)
    }
  }

  lookupFriendPrivateLocation (physicalId: string): FriendVariableLocator {
    try {
      return super.lookupFriendPrivateLocation(physicalId)
    } catch (err) {
      return this.#miss('private-location', physicalId, err)
    }
  }

  lookupFriendStatusPage (physicalId: string): FriendVariableLocator {
    try {
      return super.lookupFriendStatusPage(physicalId)
    } catch (err) {
      return this.#miss('status-page', physicalId, err)
    }
  }

  lookupFriendStatusPageService (physicalId: string): FriendVariableLocator {
    try {
      return super.lookupFriendStatusPageService(physicalId)
    } catch (err) {
      return this.#miss('status-page-service', physicalId, err)
    }
  }

  lookupFriendStatusPageComponent (physicalId: string): FriendVariableLocator {
    try {
      return super.lookupFriendStatusPageComponent(physicalId)
    } catch (err) {
      return this.#miss('status-page-component', physicalId, err)
    }
  }
}

/** A referenceable construct of the project, with the physical id the deploy plan reports for it. */
interface Member {
  type: keyof typeof VARIABLE_BASES
  logicalId: string
  physicalId: string | number
  /** The construct as a friend resource, for `registerFriend`. */
  resource: FriendResourceSync
  /** The name its file exports it by, if it does. */
  exportName?: string
  construct: Construct
  className: string
  /**
   * The file that declares it, resolved; undefined when it is not known. For
   * a reference construct, also another file that exports it.
   */
  file?: string
}

/** A construct's top-level variable declaration in a file (`findConstructDeclaration`). */
interface Declaration {
  variable: string
  /** The name the file exports the variable by, in ESM or CommonJS syntax, if it does. */
  exportName?: string
  /** Where the declarator ends: code after it can read the variable. */
  end: number
}

function declarationOf (source: ParsedSource, construct: Construct): Declaration | undefined {
  const found = findDeclarationOf(source, construct)
  if (found === undefined) {
    return undefined
  }
  const { variable, exported, end } = found
  const exportName = exported
    ? variable
    : exportListName(source.program, variable) ?? commonJsExportName(source.program, variable)
  return { variable, exportName, end }
}

const exportable = (name: string | undefined): name is string =>
  name !== undefined && name !== 'default' && IDENTIFIER.test(name)

/** The name an `export { <variable> }` or `export { <variable> as <name> }` of the file exports a local by. */
function exportListName (program: TSESTree.Program, variable: string): string | undefined {
  for (const statement of program.body) {
    if (statement.type !== 'ExportNamedDeclaration' || statement.source !== null || statement.exportKind === 'type') {
      continue
    }
    for (const specifier of statement.specifiers) {
      const local = specifier.local.type === 'Identifier' ? specifier.local.name : stringOf(specifier.local)
      const exported = specifier.exported.type === 'Identifier' ? specifier.exported.name : stringOf(specifier.exported)
      if (local === variable && exportable(exported) && specifier.exportKind !== 'type') {
        return exported
      }
    }
  }
  return undefined
}

/** Whether a node is `module.exports`. */
const isModuleExports = (node: TSESTree.Node): boolean =>
  node.type === 'MemberExpression' && !node.computed
  && node.object.type === 'Identifier' && node.object.name === 'module'
  && node.property.type === 'Identifier' && node.property.name === 'exports'

/**
 * The name a top-level CommonJS assignment of the file exports a local by:
 * `module.exports = { <name>: <variable> }` (or the shorthand
 * `{ <variable> }`), `exports.<name> = <variable>` or
 * `module.exports.<name> = <variable>`.
 */
function commonJsExportName (program: TSESTree.Program, variable: string): string | undefined {
  for (const statement of program.body) {
    if (statement.type !== 'ExpressionStatement' || statement.expression.type !== 'AssignmentExpression'
      || statement.expression.operator !== '=') {
      continue
    }
    const { left, right } = statement.expression
    if (isModuleExports(left) && right.type === 'ObjectExpression') {
      for (const property of right.properties) {
        if (property.type === 'Property' && !property.computed && property.value.type === 'Identifier'
          && property.value.name === variable) {
          const name = property.key.type === 'Identifier' ? property.key.name : stringOf(property.key)
          if (exportable(name)) {
            return name
          }
        }
      }
    } else if (left.type === 'MemberExpression' && !left.computed && left.property.type === 'Identifier'
      && ((left.object.type === 'Identifier' && left.object.name === 'exports') || isModuleExports(left.object))
      && right.type === 'Identifier' && right.name === variable && exportable(left.property.name)) {
      return left.property.name
    }
  }
  return undefined
}

export interface WriteBackReferencesOptions {
  diff: readonly DiffEntry[]
  project: Project
  /** The directory file names in reasons are relative to. */
  cwd: string
  /** The exports loading the project found; `Session.constructExports` by default. */
  exports?: readonly ConstructExport[]
  sources?: SourceIndex
  /**
   * The preview's auxiliary resources: the status pages the deployed
   * maintenance windows link, whose version picks `StatusPage.fromId()` or
   * `StatusPageV3.fromId()` for a page the project does not declare.
   */
  auxiliary?: readonly AuxiliaryResourceSync[]
}

/**
 * The project's referenceable constructs, built once per write-back: each
 * member construct (not a `fromId` reference) the deploy plan reports a
 * physical id for, and, when the file that declares it exports it, the name
 * it does so by. The name comes from what loading the check files saw that
 * file export, or else from an ESM or CommonJS export of the construct's
 * variable in its source. A construct the file exports by no name, but as
 * its default export (as loading saw it), has the name `'default'`.
 *
 * Each reference construct (`fromId`) is kept apart, the same way, as a
 * variable the code may hold the resource in. Every `fromId()` of a resource
 * makes the same logical id and the project keeps the first, which need not
 * be the one assigned to a variable, so the names other files export the
 * reference by (as loading saw them) are candidates as well.
 *
 * Files are read from disk, except those the write-back has already edited
 * in this run (`setText`): an import it added to one of them can close an
 * import cycle.
 */
export class WriteBackReferences {
  readonly #members: readonly Member[]
  /** The reference constructs' variables, to try in order: by logical id, the declaring file before others. */
  readonly #references: readonly Member[]
  readonly #project: Project
  readonly #ids: PhysicalIds
  readonly #auxiliary: readonly AuxiliaryResourceSync[] | undefined
  readonly #cwd: string
  readonly #sources: SourceIndex
  readonly #edited = new Map<string, { text: string, source?: ParsedSource }>()

  constructor ({
    diff, project, cwd, exports = Session.constructExports, sources = new SourceIndex(), auxiliary,
  }: WriteBackReferencesOptions) {
    this.#cwd = cwd
    this.#sources = sources
    this.#project = project
    this.#auxiliary = auxiliary
    const ids = physicalIdsFromPlan(diff, [])
    this.#ids = ids
    const members: Member[] = []
    const references: Member[] = []
    // One candidate per reference and file.
    const seen = new Set<string>()
    for (const type of REFERENCEABLE_TYPES as (keyof typeof VARIABLE_BASES)[]) {
      const constructs = project.data[type as keyof ProjectData] as Record<string, Construct>
      for (const [logicalId, construct] of Object.entries(constructs)) {
        const reference = construct.member === false
        // A reference carries its id, which the plan need not list.
        const physicalId = ids.get(idKey(type, logicalId)) ?? (reference ? construct.physicalId : undefined)
        if (physicalId === undefined) {
          continue
        }
        const declaredIn = construct.checkFileAbsolutePath
        const file = declaredIn === undefined ? undefined : path.resolve(declaredIn)
        const resourceId = NUMERIC_ID_TYPES.has(type) ? Number(physicalId) : String(physicalId)
        const resource = { type, logicalId, physicalId: resourceId }
        const member: Member = {
          type, logicalId, physicalId, resource: resource as FriendResourceSync, construct,
          className: construct.constructor.name, file,
        }
        if (!reference) {
          members.push(member)
          continue
        }
        references.push(member)
        seen.add(JSON.stringify([type, logicalId, file]))
        // The names other files export the reference by: one of them may
        // hold another `fromId()` of the resource than the one the project kept.
        for (const { filePath, exportName } of exportsOf(exports, type, logicalId)) {
          const other = path.resolve(filePath)
          const key = JSON.stringify([type, logicalId, other])
          if (!seen.has(key)) {
            seen.add(key)
            references.push({ ...member, file: other, exportName })
          }
        }
      }
    }
    for (const member of [...members, ...references]) {
      if (member.exportName !== undefined) {
        continue
      }
      const declared = () => {
        const source = member.file === undefined ? undefined : this.#source(member.file)
        return source === undefined ? undefined : declarationOf(source, member.construct)
      }
      // A default export is taken last: a name of its own is what other code
      // most likely imports the construct by already.
      member.exportName = ownExportName(exports, member.type, member.logicalId, member.file, () => declared()?.variable)
        ?? declared()?.exportName
        ?? (exportsAsDefault(exports, member.type, member.logicalId, member.file) ? 'default' : undefined)
    }
    // Sorted by logical id, a reference's own file staying ahead of the others.
    this.#references = references.sort((a, b) => a.type.localeCompare(b.type) || a.logicalId.localeCompare(b.logicalId))
    this.#members = members
  }

  /**
   * Records the text a file has now, after edits of this write-back that
   * are not on disk yet. Only its imports are read from it: the exports of
   * the project's files were settled when they were loaded.
   */
  setText (filePath: string, text: string): void {
    this.#edited.set(path.resolve(filePath), { text })
  }

  /** A file as it is now: as this write-back left it, or else as it is on disk. Undefined when it cannot be read or parsed. */
  #source (filePath: string): ParsedSource | undefined {
    const edited = this.#edited.get(filePath)
    if (edited === undefined) {
      return this.#sources.source(filePath)
    }
    if (edited.source === undefined) {
      try {
        edited.source = parseSource(filePath, edited.text)
      } catch {
        return undefined
      }
    }
    return edited.source
  }

  /** Whether a file exists, as this write-back sees it. */
  #exists (filePath: string): boolean {
    return this.#edited.has(filePath) || fs.existsSync(filePath)
  }

  /**
   * A fresh codegen context for editing the construct whose options are
   * `options` in `source`: it knows what that construct's code spells out,
   * and registers every construct `classify` lets it refer to by variable.
   * Looking up any other construct of the project refuses the edit
   * (`WriteBackContext`), so the codegen spells only what the project does
   * not declare as `fromId`. A context is not shared between constructs,
   * because what it spells out is fixed when it is made and what it
   * registers cannot be taken back. `referencedNames` are the names a
   * `fromId()` reference carries as a comment.
   */
  forConstruct (
    source: ParsedSource,
    options: TSESTree.ObjectExpression,
    referencedNames?: ReferencedNames,
  ): ConstructReferences {
    const classify = (type: string, physicalId: string | number) =>
      this.classify(type, physicalId, source, options.range[0])
    const context = new WriteBackContext({ spelledOut: spelledOutPaths(options), referencedNames }, classify)
    // A status page's generation picks the class of a `fromId()` written for
    // it, as in the deploy preview: the project's own pages by their class
    // first, then the pages the preview reported.
    registerProjectStatusPageVersions(context, this.#project, this.#ids)
    registerValidAuxiliaryStatusPages(context, this.#auxiliary)
    // A private location the code does not hold as a variable is written by
    // its slug, as `checkly pull` writes it.
    registerValidAuxiliaryPrivateLocationSlugs(context, this.#auxiliary)
    const friends: ReferenceFriend[] = []
    const registered = new Set<string>()
    for (const member of [...this.#members, ...this.#references]) {
      const key = idKey(member.type, String(member.physicalId))
      if (registered.has(key)) {
        continue
      }
      registered.add(key)
      const classification = classify(member.type, member.physicalId)
      if (classification.kind === 'variable') {
        const register = registerFriend[member.resource.type] as FriendRegistration<FriendType>
        register(context, member.resource, classification.friend)
        friends.push(classification.friend)
      }
    }
    return { context, friends, classify }
  }

  /** Whether the resource of `type` with `physicalId` is a construct of the project, which is never written as `fromId()`. */
  isMember (type: string, physicalId: string | number): boolean {
    return this.#members.some(member => member.type === type && String(member.physicalId) === String(physicalId))
  }

  /**
   * How the construct at `constructOffset` in `editedFile` can refer to the
   * resource of `type` with `physicalId`, or why it cannot: a construct of
   * the edited file by its variable when declared above that offset, one of
   * another file by the name that file exports it by (or by a default
   * import, for its default export), unless that file imports the edited one.
   * A resource the project only refers to by id goes by the first variable
   * of a reference construct it can refer to that way, else by a `fromId()`
   * of it the edited file holds in a variable above the construct, and is
   * never refused: without either, it is written as the fallback (`fromId`).
   */
  classify (
    type: string,
    physicalId: string | number,
    editedFile: ParsedSource,
    constructOffset: number,
  ): Classification {
    const matches = (candidate: Member) =>
      candidate.type === type && String(candidate.physicalId) === String(physicalId)
    const member = this.#members.find(matches)
    if (member !== undefined) {
      return this.#classifyMember(member, editedFile, constructOffset)
    }
    const references = this.#references.filter(matches)
    if (references.length === 0) {
      return { kind: 'fromId' }
    }
    // A `fromId()` of the resource the edited file holds in a variable above
    // the construct, which need not be the one the project kept, goes first:
    // importing another file's variable of the same name would clash with it.
    const declaration = declarationOf(editedFile, references[0].construct)
    if (declaration !== undefined && declaration.end <= constructOffset) {
      const file = path.resolve(editedFile.path)
      return { kind: 'variable', friend: friendOf({ ...references[0], file }, declaration.variable) }
    }
    for (const reference of references) {
      const classification = this.#classifyMember(reference, editedFile, constructOffset)
      if (classification.kind === 'variable' && bindable(classification.friend, editedFile, constructOffset)) {
        return classification
      }
    }
    return { kind: 'fromId' }
  }

  /** `classify` for one construct the edited file may refer to. */
  #classifyMember (member: Member, editedFile: ParsedSource, constructOffset: number): Classification {
    const { className, logicalId } = member
    const label = `${className} '${logicalId}'`
    if (member.file === undefined) {
      return { kind: 'refused', reason: `the file that declares the ${label} is not known; edit the reference by hand` }
    }
    const shown = path.relative(this.#cwd, member.file)
    const edited = path.resolve(editedFile.path)
    if (member.file === edited) {
      const declaration = declarationOf(editedFile, member.construct)
      if (declaration === undefined) {
        return {
          kind: 'refused',
          reason: `the ${label} is not a top-level variable in ${shown}; declare it as one`
            + ` (\`const ${suggestedName(member)} = new ${className}(...)\`) above this construct to write this change`,
        }
      }
      if (declaration.end > constructOffset) {
        return { kind: 'refused', reason: `${label} is declared after this construct in ${shown}; move it above to write this change` }
      }
      return { kind: 'variable', friend: friendOf(member, declaration.variable) }
    }
    const { exportName } = member
    if (exportName === undefined) {
      return { kind: 'refused', reason: this.#notExported(member, label, shown) }
    }
    const cycle = this.#importChain(member.file, edited)
    if (cycle.kind === 'unreadable') {
      return {
        kind: 'refused',
        reason: `could not read ${path.relative(this.#cwd, cycle.file)} to rule out an import cycle; edit the reference by hand`,
      }
    }
    if (cycle.kind === 'unresolved') {
      return {
        kind: 'refused',
        reason: `could not resolve '${cycle.specifier}' in ${path.relative(this.#cwd, cycle.file)} to rule out an import cycle;`
          + ' edit the reference by hand',
      }
    }
    if (cycle.kind === 'cycle') {
      const through = cycle.through.length === 0
        ? ''
        : ` (through ${cycle.through.map(file => path.relative(this.#cwd, file)).join(', ')})`
      return {
        kind: 'refused',
        reason: `${shown} imports this file${through}; importing the ${label} from it would make the two`
          + ' import each other, so edit the reference by hand',
      }
    }
    if (exportName === 'default') {
      // The edited file binds a default export to a name of its choosing:
      // the variable the declaring file holds the construct in, else the
      // name `checkly import` would give it.
      const source = this.#source(member.file)
      const local = (source === undefined ? undefined : declarationOf(source, member.construct)?.variable)
        ?? suggestedName(member)
      return { kind: 'variable', friend: { ...friendOf(member, exportName), local } }
    }
    return { kind: 'variable', friend: friendOf(member, exportName) }
  }

  /**
   * Whether `from` loads `target`, directly or through the relative modules
   * it loads in turn (imports, `require` declarations, re-exports), and the
   * files in between when it does. A module of the chain that cannot be
   * read leaves the question open, and so does a specifier this cannot
   * follow to a file: a subpath import (`#groups`) or an alias of the
   * project's tsconfig `paths` may name one of the user's files. Either
   * refuses the reference: importing from a file that imports the edited one
   * would leave one of them reading the other's constructs before they exist.
   * A checkly package, a Node built-in or a package installed in a
   * `node_modules` above the file is not the user's code and is not followed.
   */
  #importChain (from: string, target: string):
    | { kind: 'none' }
    | { kind: 'cycle', through: string[] }
    | { kind: 'unreadable', file: string }
    | { kind: 'unresolved', file: string, specifier: string } {
    const queue: { file: string, through: string[] }[] = [{ file: from, through: [] }]
    const seen = new Set([from])
    while (queue.length > 0) {
      const { file, through } = queue.shift() as { file: string, through: string[] }
      const source = this.#source(file)
      if (source === undefined) {
        return { kind: 'unreadable', file }
      }
      for (const specifier of loadedModules(source)) {
        if (!isRelative(specifier)) {
          if (!isPackage(file, specifier)) {
            return { kind: 'unresolved', file, specifier }
          }
          continue
        }
        if (resolvesTo(file, specifier, target)) {
          return { kind: 'cycle', through }
        }
        const next = moduleCandidates(file, specifier).find(candidate =>
          SOURCE_EXTENSIONS.includes(path.extname(candidate)) && this.#exists(candidate))
        if (next !== undefined && !seen.has(next)) {
          seen.add(next)
          queue.push({ file: next, through: [...through, next] })
        }
      }
    }
    return { kind: 'none' }
  }

  /** Why a construct another file does not export cannot be referred to, with the export its file's module style needs. */
  #notExported (member: Member, label: string, shown: string): string {
    const source = member.file === undefined ? undefined : this.#source(member.file)
    const variable = source === undefined ? undefined : declarationOf(source, member.construct)?.variable
    const name = variable ?? suggestedName(member)
    let how: string
    if (source !== undefined && isCommonJs(source.path, source.program)) {
      how = variable === undefined
        ? `\`const ${name} = new ${member.className}(...)\` and \`module.exports.${name} = ${name}\``
        : `\`module.exports.${name} = ${name}\``
    } else {
      how = `\`export const ${name} = new ${member.className}(...)\``
    }
    return `the ${label} in ${shown} is not exported; export it (${how}) and deploy again to write this change`
  }
}

/**
 * Whether the edited file can bind a reference's variable `friend` above
 * `before`: one of its own, or an import that takes no name the file
 * already uses. A reference that cannot be bound is written as its fallback
 * rather than refused.
 */
function bindable (friend: ReferenceFriend, editedFile: ParsedSource, before: number): boolean {
  if (friend.filePath === path.resolve(editedFile.path)) {
    return true
  }
  const need = {
    name: friend.exportName,
    alias: friend.exportName === 'default' ? friend.local : undefined,
    from: friend.filePath,
    label: `${friend.className} '${friend.logicalId}'`,
  }
  return moduleBinding(editedFile, need, before).kind !== 'refused'
}

/** The name `checkly import` would give a construct's variable, for one that has none. */
function suggestedName (member: Member): string {
  return constructVariableName(member.type, (member.construct as { name?: unknown }).name, member.logicalId)
}

/**
 * Whether a bare specifier names code that is not the user's: a checkly
 * package, a Node built-in, or a package installed in a `node_modules`
 * directory at or above the file's.
 */
function isPackage (fromFile: string, specifier: string): boolean {
  if (/^checkly(\/|$)/.test(specifier) || isBuiltin(specifier)) {
    return true
  }
  if (specifier.startsWith('#')) {
    return false
  }
  const segments = specifier.split('/')
  const name = specifier.startsWith('@') ? segments.slice(0, 2).join('/') : segments[0]
  for (let dir = path.dirname(fromFile); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'node_modules', name, 'package.json'))) {
      return true
    }
    if (path.dirname(dir) === dir) {
      return false
    }
  }
}

function friendOf (member: Member, exportName: string): ReferenceFriend {
  return {
    type: member.type,
    logicalId: member.logicalId,
    filePath: member.file as string,
    exportName,
    className: member.className,
  }
}
