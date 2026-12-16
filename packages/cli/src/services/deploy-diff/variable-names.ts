import path from 'node:path'

import type { Project } from '../../constructs/project.js'
import { type ConstructExport, Session } from '../../constructs/session.js'
import type { Construct } from '../../constructs/construct.js'
import { findDeclarationOf, IDENTIFIER } from '../write-back/source-file.js'
import { idKey, REFERENCEABLE_TYPES } from './import-shape.js'
import { SourceIndex } from './source-index.js'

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
      const declaredIn = construct.checkFileAbsolutePath
      const declared = () => {
        const source = declaredIn !== undefined ? sources.source(declaredIn) : undefined
        return source && findDeclarationOf(source, construct)?.variable
      }
      const name = ownExportName(exports, type, logicalId, declaredIn, declared)
        ?? declared()
        ?? exportsOf(exports, type, logicalId)[0]?.exportName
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
