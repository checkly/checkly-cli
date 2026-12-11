import path from 'node:path'

import type { Project } from '../../constructs/project.js'
import { type ConstructExport, Session } from '../../constructs/session.js'
import { exportedNamesOf, findConstructVariable, IDENTIFIER } from '../write-back/source-file.js'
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
    for (const [logicalId, construct] of Object.entries(project.data[type])) {
      // A reference construct (`fromId(...)`) is rendered as the reference it is.
      if (construct.member === false) {
        continue
      }
      const declaredIn = construct.checkFileAbsolutePath
      const declared = () => {
        const source = declaredIn !== undefined ? sources.source(declaredIn) : undefined
        return source && findConstructVariable(source, logicalId, exportedNamesOf(construct))
      }
      const name = ownExportName(exports, type, logicalId, declaredIn, declared)
        ?? declared()
        ?? exportsOf(exports, type, logicalId)[0]?.exportName
      if (name !== undefined) {
        names.set(idKey(type, logicalId), name)
      }
    }
  }
  return names
}

/** The exports `exports` lists for a construct under a name another file can import it by. */
function exportsOf (exports: readonly ConstructExport[], type: string, logicalId: string): ConstructExport[] {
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
