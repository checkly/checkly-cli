import path from 'node:path'

import Debug from 'debug'

import type { Project } from '../../constructs/project.js'
import { type ConstructExport, Session } from '../../constructs/session.js'
import type { Construct } from '../../constructs/construct.js'
import type { DeployConstructVariable } from '../../rest/projects.js'
import { type ConstructDeclaration, findDeclarationOf, IDENTIFIER } from '../write-back/source-file.js'
import { idKey, REFERENCEABLE_TYPES } from './import-shape.js'
import { SourceIndex } from './source-index.js'

const debug = Debug('checkly:cli:services:deploy-diff:variable-names')

/** The variable each construct goes by in the user's code, keyed like `PhysicalIds` (`idKey`). */
export type VariableNames = ReadonlyMap<string, string>

/**
 * The name each referenceable construct of the project (a group, an alert
 * channel, a private location, a status page and its parts) has in the
 * user's code, so a deploy preview refers to it the way the code does rather
 * than by a name generated from its logical id.
 *
 * The name the file that creates the construct exports it by comes first: it
 * is what another file imports the construct by, and it is known however the
 * construct was made. A file that exports the construct by several names
 * settles it with the one its declaration uses. Only the exports loading
 * the project saw are known (those of the check files and of the files on
 * the call stack that created each construct), so for the rest (a construct
 * no loaded file exports) the name is read from the declaration in the file
 * that creates the construct. An export from another file, which passes the
 * construct on under a name of its own, comes last: the one nearest to the
 * construct's declaration. A construct with none of these is left out and keeps its
 * generated name.
 *
 * A reference construct (`fromId()`) the code holds in a variable
 * (`export const onCall = AlertChannel.fromId(5)`) is named the same way, and
 * one it does not (an inline `fromId()` in a list) is left out, to be
 * rendered as the reference it is. Every `fromId()` of a resource makes the
 * same logical id, and the project keeps only the first, so a variable
 * another `fromId()` of the resource was assigned to is found among the
 * exports. Of several reference constructs of one resource with logical ids
 * of their own, every one goes by the name of the first by logical id that
 * has one, so that the resource has one name wherever the code refers to it.
 *
 * The name is the one where the construct is made. A file that imports the
 * construct under an alias, or reaches it through a namespace, still calls
 * it something else. And two constructs that go by the same name in
 * different files cannot both have it in one rendered construct: the second
 * one registered gets a counter (`group`, `group2`), the same on both sides
 * of a comparison.
 */
export function constructVariableNames (
  project: Project,
  exports: readonly ConstructExport[] = Session.constructExports,
  sources: SourceIndex = new SourceIndex(),
): VariableNames {
  const variables = bindings(project, REFERENCEABLE_TYPES, exports, sources, () => true)
  const names = new Map<string, string>()
  for (const type of REFERENCEABLE_TYPES) {
    const constructs = project.data[type] as Record<string, Construct>
    // The name of each referenced resource, by physical id, from the first
    // reference construct by logical id that has one.
    const referenced = new Map<string, string>()
    // The reference constructs, by logical id, and the resource each points at.
    const references: Array<{ logicalId: string, physicalId: string }> = []
    for (const logicalId of Object.keys(constructs).sort()) {
      const construct = constructs[logicalId]
      const name = variables.get(idKey(type, logicalId))?.name
      const physicalId = construct.member === false ? referencedId(construct) : undefined
      if (physicalId === undefined) {
        if (name !== undefined) {
          names.set(idKey(type, logicalId), name)
        }
        continue
      }
      references.push({ logicalId, physicalId })
      if (name !== undefined && !referenced.has(physicalId)) {
        referenced.set(physicalId, name)
      }
    }
    for (const { logicalId, physicalId } of references) {
      const name = referenced.get(physicalId)
      if (name !== undefined) {
        names.set(idKey(type, logicalId), name)
      }
    }
  }
  return names
}

/**
 * How code in another file can reach a construct's variable: `named`, by
 * importing `name` from `filePath`; `default`, by importing the default
 * export of `filePath`, which `name` is the variable of; `local`, not at all,
 * since `name` is a top-level variable of `filePath` that the file does not
 * export. Only code in `filePath` itself can use a `local` one.
 */
export type ConstructVariableKind = DeployConstructVariable['kind']

/**
 * The names a deploy can send as a construct's variable: the ASCII
 * identifiers Checkly accepts, at most 255 characters long. A name outside
 * them (`café`) is valid JavaScript, but Checkly would refuse the deploy.
 */
const SENDABLE_NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,254}$/

/** The variable a construct is bound to in the user's code, and where. */
export interface ConstructVariable {
  /** An ASCII JavaScript identifier: the export name for `named`, else the variable's own name. */
  name: string
  /** Absolute path of the file that exports the variable (`named`, `default`) or declares it (`local`). */
  filePath: string
  kind: ConstructVariableKind
  /**
   * For a `named` binding from the declaring file's own export, the
   * variable that file binds the construct to when it differs from the
   * export name (`const backendGroup = …; export { backendGroup as backend }`):
   * code in that file knows the construct by `local`, other files by `name`.
   */
  local?: string
}

/** The variable each construct is bound to, keyed like `PhysicalIds` (`idKey`). */
export type ConstructVariables = ReadonlyMap<string, ConstructVariable>

/**
 * The construct types a deploy sends a variable binding for: the
 * referenceable ones, which generated code refers to by their variable, and
 * the other types that record the file declaring them, which generated code
 * declares under their variable.
 */
export const BOUND_TYPES: ReadonlyArray<keyof Project['data']> = [
  ...REFERENCEABLE_TYPES,
  'check',
  'dashboard',
  'maintenance-window',
  'status-page-automation-rule',
]

/**
 * The variable each construct of the project of a `BOUND_TYPES` type is
 * bound to in the user's code, found in the order `constructVariableNames`
 * names them by: the declaring file's own export (`named`); else the top-level
 * declaration in the declaring file, `named` when `export const` declares
 * it, `default` when the exports loading the project saw show the file
 * exporting the construct as its default export, else `local`; else the
 * nearest export of the construct by another file (`named`, with that
 * file's path). Only names a deploy can send count (`SENDABLE_NAME`): a
 * binding by any other name is passed over for the next. An own export
 * under another name than the declared variable carries that variable as
 * `local` when it can be sent, and leaves it out otherwise. A construct with
 * none of these is left out.
 *
 * Each construct gets its own binding only: a reference construct
 * (`fromId()`) held in no variable is left out even where another reference
 * construct of the same resource has one, which `constructVariableNames`
 * fills in for the preview.
 */
export function constructVariables (
  project: Project,
  exports: readonly ConstructExport[] = Session.constructExports,
  sources: SourceIndex = new SourceIndex(),
): ConstructVariables {
  return bindings(project, BOUND_TYPES, exports, sources, name => SENDABLE_NAME.test(name))
}

/** The bindings of `constructVariables` for the constructs of `types`, by the names `accepts` lets through. */
function bindings (
  project: Project,
  types: ReadonlyArray<keyof Project['data']>,
  exports: readonly ConstructExport[],
  sources: SourceIndex,
  accepts: (name: string) => boolean,
): ConstructVariables {
  const index = indexExports(exports)
  const variables = new Map<string, ConstructVariable>()
  for (const type of types) {
    const constructs = project.data[type] as Record<string, Construct>
    for (const [logicalId, construct] of Object.entries(constructs)) {
      const key = idKey(type, logicalId)
      const variable = variableOf(construct, type, logicalId, index.get(key), sources, accepts)
      if (variable !== undefined) {
        variables.set(key, variable)
      }
    }
  }
  return variables
}

/**
 * `constructVariables` as a deploy sends them, with the exports loading the
 * project saw. Outside a git repository (no `repoRoot`) a deploy sends
 * none, so none are computed. The bindings are a convenience for code
 * Checkly generates later, so a failure to read them never fails the
 * command: it is logged (`DEBUG=checkly:*`) and the deploy goes out without
 * any.
 */
export function deployConstructVariables (
  project: Project,
  sources: SourceIndex,
  repoRoot: string | undefined,
): ConstructVariables {
  if (repoRoot === undefined) {
    return new Map()
  }
  try {
    return constructVariables(project, Session.constructExports, sources)
  } catch (err) {
    debug(`Not sending construct variables: ${err}`)
    return new Map()
  }
}

/** The exports of one construct: those another file can import it by name, and its default exports. */
interface ExportsOfConstruct {
  named: ConstructExport[]
  defaults: ConstructExport[]
}

/** `exports` by `idKey`, each list in the order of `exports`. */
function indexExports (exports: readonly ConstructExport[]): Map<string, ExportsOfConstruct> {
  const index = new Map<string, ExportsOfConstruct>()
  for (const candidate of exports) {
    const isDefault = candidate.exportName === 'default'
    if (!isDefault && !IDENTIFIER.test(candidate.exportName)) {
      continue
    }
    const key = idKey(candidate.type, candidate.logicalId)
    let entry = index.get(key)
    if (entry === undefined) {
      entry = { named: [], defaults: [] }
      index.set(key, entry)
    }
    (isDefault ? entry.defaults : entry.named).push(candidate)
  }
  return index
}

function variableOf (
  construct: Construct,
  type: string,
  logicalId: string,
  exports: ExportsOfConstruct | undefined,
  sources: SourceIndex,
  accepts: (name: string) => boolean,
): ConstructVariable | undefined {
  const declaredIn = construct.checkFileAbsolutePath
  const named = (exports?.named ?? []).filter(({ exportName }) => accepts(exportName))
  // Read only when an export does not settle the name already; `sources`
  // parses each file once.
  const declared = (): ConstructDeclaration | undefined => {
    const source = declaredIn !== undefined ? sources.source(declaredIn) : undefined
    return source && findDeclarationOf(source, construct)
  }
  const own = ownExportName(named, type, logicalId, declaredIn, () => declared()?.variable)
  if (own !== undefined) {
    const local = declared()?.variable
    return local !== undefined && local !== own && accepts(local)
      ? { name: own, filePath: path.resolve(declaredIn!), kind: 'named', local }
      : { name: own, filePath: path.resolve(declaredIn!), kind: 'named' }
  }
  const declaration = declared()
  if (declaration !== undefined && declaredIn !== undefined && accepts(declaration.variable)) {
    const kind: ConstructVariableKind = declaration.exported
      ? 'named'
      : exportsAsDefault(exports?.defaults ?? [], type, logicalId, declaredIn) ? 'default' : 'local'
    return { name: declaration.variable, filePath: path.resolve(declaredIn), kind }
  }
  const nearest = named[0]
  return nearest !== undefined
    ? { name: nearest.exportName, filePath: path.resolve(nearest.filePath), kind: 'named' }
    : undefined
}

/** The physical id a reference construct points at, as text; undefined for one without. */
function referencedId (construct: Construct): string | undefined {
  const { physicalId } = construct
  return physicalId === undefined || physicalId === null ? undefined : String(physicalId)
}

/** The exports `exports` lists for a construct under a name another file can import it by. */
export function exportsOf (exports: readonly ConstructExport[], type: string, logicalId: string): ConstructExport[] {
  return exports.filter(candidate => candidate.type === type && candidate.logicalId === logicalId
    && candidate.exportName !== 'default' && IDENTIFIER.test(candidate.exportName))
}

/**
 * The name the file that declares a construct (`declaredIn`) exports it by,
 * among the exports loading the check files saw: the only one, or of
 * several the one its declaration (`variable`) uses, else the first.
 * Undefined when that file exports it by none, or is not known.
 */
export function ownExportName (
  exports: readonly ConstructExport[],
  type: string,
  logicalId: string,
  declaredIn: string | undefined,
  variable: () => string | undefined,
): string | undefined {
  if (declaredIn === undefined) {
    return undefined
  }
  const own = exportsOf(exports, type, logicalId)
    .filter(candidate => path.resolve(candidate.filePath) === path.resolve(declaredIn))
    .map(({ exportName }) => exportName)
  if (own.length <= 1) {
    return own[0]
  }
  const declared = variable()
  return declared !== undefined && own.includes(declared) ? declared : own[0]
}

/**
 * Whether the file that declares a construct (`declaredIn`) exports it as
 * its default export, among the exports loading the check files saw. A
 * default export gives the construct no name of its own, so variable naming
 * never uses it; another file can still import the construct by it.
 */
export function exportsAsDefault (
  exports: readonly ConstructExport[],
  type: string,
  logicalId: string,
  declaredIn: string | undefined,
): boolean {
  return declaredIn !== undefined && exports.some(candidate => candidate.type === type
    && candidate.logicalId === logicalId && candidate.exportName === 'default'
    && path.resolve(candidate.filePath) === path.resolve(declaredIn))
}
