import type { Construct } from '../../constructs/construct.js'
import type { Project } from '../../constructs/project.js'
import type { DiffEntry } from '../../rest/projects.js'
import { idKey } from './import-shape.js'
import type { VariableNames } from './variable-names.js'

/**
 * How a deploy plan names the alert channels and private locations that a
 * check or group has in Checkly but not in the code (changes reported with
 * `origin: 'unmanaged'`): each spelled the way the code would refer to it,
 * by the rules `checkly pull` follows when it adds one. A construct of the
 * project goes by its variable; a `fromId` construct of the project and
 * anything the project does not declare by `AlertChannel.fromId(...)` or
 * `PrivateLocation.fromId(...)`. What cannot be spelled is named by its
 * noun and id instead. Reporting only: nothing here throws.
 */

/**
 * The lists of a check or group whose elements are relations of their own
 * in Checkly. The plan folds each relation onto its owner as a change at
 * `/<list>/<key>` whose value is `{ <member>: { $ref } | { $id }, activated? }`.
 */
const LISTS = {
  alertChannels: {
    type: 'alert-channel',
    member: 'alertChannel',
    noun: 'alert channel',
    fromId: (id: string) => /^\d+$/.test(id) ? `AlertChannel.fromId(${id})` : undefined,
  },
  privateLocations: {
    type: 'private-location',
    member: 'privateLocation',
    noun: 'private location',
    fromId: (id: string) => `PrivateLocation.fromId('${id.replace(/[\\']/g, '\\$&')}')`,
  },
} as const

type ListName = keyof typeof LISTS

export interface UnmanagedRelation {
  /** The list of the check or group the relation belongs in: `alertChannels` or `privateLocations`. */
  list: ListName
  /** The element as the code would spell it, or the noun and id when it cannot be spelled. */
  spelling: string
  /** A subscription that Checkly holds switched off. */
  switchedOff: boolean
}

export interface RelationSpellingInput {
  project: Project
  /**
   * Plan entries, for the physical id of each resource the project declares.
   * Only ids Checkly reported: a resource not deployed yet has none, and
   * cannot be what Checkly attached.
   */
  diff: readonly DiffEntry[]
  /** The variable each construct goes by in the user's code; without it a project construct is named by noun. */
  variableNames?: VariableNames
}

/**
 * The relations not managed by the project that a plan entry reports on its
 * check or group, in reported order; one whose value names no resource is
 * left out.
 */
export function unmanagedRelations (entry: DiffEntry, input: RelationSpellingInput): UnmanagedRelation[] {
  const relations: UnmanagedRelation[] = []
  let byId: Map<string, string> | undefined
  for (const change of entry.changes ?? []) {
    if (change.origin !== 'unmanaged') {
      continue
    }
    const [list] = change.path.split('/').slice(1)
    if (!Object.hasOwn(LISTS, list)) {
      continue
    }
    byId ??= logicalIdsById(input)
    const value = change.before as Record<string, unknown> | null | undefined
    const spelling = spell(list as ListName, value?.[LISTS[list as ListName].member], input, byId)
    if (spelling !== undefined) {
      relations.push({ list: list as ListName, spelling, switchedOff: value?.activated === false })
    }
  }
  return relations
}

/** The logical id of each construct of the project by its reported physical id, keyed `<type>:<id>`. */
function logicalIdsById ({ project, diff }: RelationSpellingInput): Map<string, string> {
  const byId = new Map<string, string>()
  for (const { type } of Object.values(LISTS)) {
    const constructs: Record<string, Construct> = project.data[type]
    for (const [logicalId, construct] of Object.entries(constructs)) {
      if (construct.physicalId !== undefined && construct.physicalId !== null) {
        byId.set(idKey(type, String(construct.physicalId)), logicalId)
      }
    }
  }
  const types: readonly string[] = Object.values(LISTS).map(({ type }) => type)
  for (const { type, logicalId, physicalId } of diff) {
    if (physicalId !== undefined && physicalId !== null && types.includes(type)) {
      byId.set(idKey(type, String(physicalId)), logicalId)
    }
  }
  return byId
}

/** The element naming `reference` (a folded `{ $ref } | { $id }`); undefined when Checkly named no resource. */
function spell (
  list: ListName, reference: unknown, input: RelationSpellingInput, byId: Map<string, string>,
): string | undefined {
  const { type, noun, fromId } = LISTS[list]
  const { $id, $ref } = (reference !== null && typeof reference === 'object' ? reference : {}) as
    { $id?: unknown, $ref?: unknown }
  if (typeof $ref === 'string') {
    return spellConstruct(list, $ref, input) ?? `${noun} '${$ref}'`
  }
  if (typeof $id === 'string' || typeof $id === 'number') {
    const id = String($id)
    const logicalId = byId.get(idKey(type, id))
    return (logicalId !== undefined ? spellConstruct(list, logicalId, input) : undefined)
      ?? fromId(id) ?? `${noun} ${id}`
  }
  return undefined
}

/**
 * A construct of the project as the code refers to it: its variable, or its
 * `fromId` for a reference construct, else its noun and logical id.
 * Undefined when the project does not declare it.
 */
function spellConstruct (list: ListName, logicalId: string, { project, variableNames }: RelationSpellingInput):
  string | undefined {
  const { type, noun, fromId } = LISTS[list]
  const construct: Construct | undefined = project.data[type][logicalId]
  if (construct === undefined) {
    return undefined
  }
  const spelled = construct.member === false
    ? construct.physicalId !== undefined && construct.physicalId !== null
      ? fromId(String(construct.physicalId))
      : undefined
    : variableNames?.get(idKey(type, logicalId))
  return spelled ?? `${noun} '${logicalId}'`
}
