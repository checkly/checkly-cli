import type { Construct } from '../../constructs/construct.js'
import type { Project } from '../../constructs/project.js'
import type { AuxiliaryResourceSync, DiffEntry } from '../../rest/projects.js'
import { idKey } from './import-shape.js'
import type { VariableNames } from './variable-names.js'

/**
 * How a deploy plan names the alert channels and private locations that a
 * check or group has in Checkly but not in the code (changes reported with
 * `origin: 'unmanaged'`): each spelled the way the code would refer to it,
 * by the rules `checkly pull` follows when it adds one. A construct of the
 * project goes by its variable, and so does a `fromId` construct the code
 * holds in one; any other `fromId` construct of the project and anything the
 * project does not declare by `AlertChannel.fromId(...)` or
 * `PrivateLocation.fromId(...)`. What cannot be spelled is named by its
 * noun and id instead. Reporting only: nothing here throws.
 */

/**
 * The alert channels and private locations the code refers to by id, as
 * `AlertChannel.fromId(5)` or `PrivateLocation.fromId('<uuid>')`: the
 * construct, what one is called, and the call's argument for an id, quoted
 * for a private location; undefined for an id the call cannot take.
 */
export const FROM_ID = {
  'alert-channel': {
    construct: 'AlertChannel',
    noun: 'alert channel',
    argument: (id: string): string | undefined => /^\d+$/.test(id) ? id : undefined,
  },
  'private-location': {
    construct: 'PrivateLocation',
    noun: 'private location',
    argument: (id: string): string | undefined => `'${id.replace(/[\\']/g, '\\$&')}'`,
  },
} as const

export type FromIdType = keyof typeof FROM_ID

/** `AlertChannel.fromId(5)`, `PrivateLocation.fromId('<uuid>')`; undefined for an id the call cannot take. */
export function fromIdCall (type: FromIdType, id: string): string | undefined {
  const argument = FROM_ID[type].argument(id)
  return argument !== undefined ? `${FROM_ID[type].construct}.fromId(${argument})` : undefined
}

/**
 * The lists of a check or group whose elements are relations of their own
 * in Checkly. The plan folds each relation onto its owner as a change at
 * `/<list>/<key>` whose value is `{ <member>: { $ref } | { $id }, activated? }`.
 */
const LISTS = {
  alertChannels: {
    type: 'alert-channel',
    member: 'alertChannel',
    relation: 'alert channel subscription',
  },
  privateLocations: {
    type: 'private-location',
    member: 'privateLocation',
    relation: 'private location assignment',
  },
} as const

export type ListName = keyof typeof LISTS

type ListType = typeof LISTS[ListName]['type']

/**
 * What the relations the entries report and the project does not manage
 * are, as the deploy names them: the `alertChannels` of a check or group
 * subscribe it to alert channels and its `privateLocations` assign it to
 * private locations, so these are subscriptions and assignments, not the
 * channels or locations themselves. Only the kinds the entries hold are
 * named, with those of `relationTypes` (relation resources a diff shows as
 * kept, which a plan need not report: see `relationNoun`); both when none
 * can be told apart.
 */
export function unmanagedRelationKinds (entries: DiffEntry[], relationTypes: readonly string[] = []): string {
  const lists = new Set([
    ...entries.flatMap(entry => entry.changes ?? []).flatMap(change => unmanagedListOf(change) ?? []),
    ...relationTypes.flatMap(type => LIST_OF_RELATION_TYPE[type] ?? []),
  ])
  const named = (Object.keys(LISTS) as ListName[]).filter(list => lists.size === 0 || lists.has(list))
  return named.map(list => `${LISTS[list].relation}s`).join(' and ')
}

/** The list each type of relation resource belongs in. */
const LIST_OF_RELATION_TYPE: Record<string, ListName> = {
  'alert-channel-subscription': 'alertChannels',
  'private-location-check-assignment': 'privateLocations',
  'private-location-group-assignment': 'privateLocations',
}

/**
 * What a relation resource is, by its type, as {@link unmanagedRelationKinds}
 * names its kind: `alert channel subscription`, `private location
 * assignment`, or `relation` for a type this CLI does not know.
 */
export function relationNoun (type: string): string {
  const list = LIST_OF_RELATION_TYPE[type]
  return list !== undefined ? LISTS[list].relation : 'relation'
}

/** The list of a change to a relation the project does not manage, from its `/<list>/<key>` path. */
export function unmanagedListOf (change: NonNullable<DiffEntry['changes']>[number]): ListName | undefined {
  const [list] = change.path.split('/').slice(1)
  return change.origin === 'unmanaged' && Object.hasOwn(LISTS, list) ? list as ListName : undefined
}

export interface UnmanagedRelation {
  /** The list of the check or group the relation belongs in: `alertChannels` or `privateLocations`. */
  list: ListName
  /** The element as the code would spell it, or the noun and id when it cannot be spelled. */
  spelling: string
  /** A subscription that Checkly holds switched off. */
  switchedOff: boolean
  /** The name Checkly gives the resource, for an element spelled with `fromId(...)`. */
  name?: string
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
  /** The names of the resources referenced by id, from {@link auxiliaryRelationNames}. */
  names?: RelationNames
}

/**
 * The name of each alert channel and private location by its id, as Checkly
 * names it, and each private location's slug, by which a plan line names the
 * location, as the code can spell it, and tells two locations of one name
 * apart. The comments written into the code give the name alone.
 */
export type RelationNames = Record<'alert-channel' | 'private-location', Record<string, string>> & {
  slugs: Record<string, string>
}

/** An empty record without a prototype, so that no id (`constructor`, `__proto__`) finds an inherited value. */
function byId (): Record<string, string> {
  return Object.create(null) as Record<string, string>
}

/**
 * The names of the alert channels and private locations among a preview's
 * auxiliary resources, keyed by id, each on one line without the control
 * characters a terminal would act on: anyone in the account can set a name,
 * and it is printed and written into the code as a comment. An entry without
 * an id or a name is ignored: a name is a courtesy to the reader, never a
 * reason to fail.
 */
export function auxiliaryRelationNames (auxiliary: readonly AuxiliaryResourceSync[] | undefined): RelationNames {
  const names: RelationNames = { 'alert-channel': byId(), 'private-location': byId(), 'slugs': byId() }
  const entries: readonly AuxiliaryResourceSync[] = Array.isArray(auxiliary) ? auxiliary : []
  for (const entry of entries) {
    if (entry?.type !== 'alert-channel' && entry?.type !== 'private-location') {
      continue
    }
    const id: unknown = entry.payload?.id ?? entry.physicalId
    const name = printableName(entry.payload?.name)
    if ((typeof id === 'string' || typeof id === 'number') && name !== '') {
      names[entry.type][String(id)] = name
      const slug = entry.type === 'private-location' ? printableName(entry.payload?.slugName) : ''
      if (slug !== '') {
        names.slugs[String(id)] = slug
      }
    }
  }
  return names
}

/**
 * A name set in Checkly as one printable line: whitespace runs and the
 * control characters a terminal would act on become one space. The empty
 * string for anything but a string.
 */
export function printableName (raw: unknown): string {
  // eslint-disable-next-line no-control-regex
  return typeof raw === 'string' ? raw.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim() : ''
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
    const list = unmanagedListOf(change)
    if (list === undefined) {
      continue
    }
    byId ??= logicalIdsById(input)
    const value = change.before as Record<string, unknown> | null | undefined
    const spelled = spell(list, value?.[LISTS[list].member], input, byId)
    if (spelled !== undefined) {
      const { spelling, byId: id } = spelled
      const name = id !== undefined ? input.names?.[LISTS[list].type][id] : undefined
      relations.push({
        list,
        spelling,
        switchedOff: value?.activated === false,
        ...name !== undefined ? { name } : {},
      })
    }
  }
  return relations
}

/**
 * The logical id of each construct of the project by its reported physical
 * id, keyed `<type>:<id>`. A resource the project both declares and refers to
 * by id goes by its construct; of several reference constructs of one
 * resource, the first by logical id goes.
 */
function logicalIdsById ({ project, diff }: RelationSpellingInput): Map<string, string> {
  const byId = new Map<string, string>()
  const types: readonly string[] = Object.values(LISTS).map(({ type }) => type)
  const isReference = (type: string, logicalId: string) =>
    (project.data[type as ListType] as Record<string, Construct>)[logicalId]?.member === false
  for (const type of types) {
    const constructs: Record<string, Construct> = project.data[type as ListType]
    for (const logicalId of Object.keys(constructs).sort()) {
      const { physicalId } = constructs[logicalId]
      const key = physicalId !== undefined && physicalId !== null ? idKey(type, String(physicalId)) : undefined
      if (key !== undefined && !byId.has(key)) {
        byId.set(key, logicalId)
      }
    }
  }
  for (const { type, logicalId, physicalId } of diff) {
    if (physicalId !== undefined && physicalId !== null && types.includes(type) && !isReference(type, logicalId)) {
      byId.set(idKey(type, String(physicalId)), logicalId)
    }
  }
  return byId
}

/**
 * The element naming `reference` (a folded `{ $ref } | { $id }`), with the
 * id it is spelled by when that is a `fromId(...)`; undefined when Checkly
 * named no resource.
 */
function spell (
  list: ListName, reference: unknown, input: RelationSpellingInput, byId: Map<string, string>,
): { spelling: string, byId?: string } | undefined {
  const { type } = LISTS[list]
  const { noun } = FROM_ID[type]
  const { $id, $ref } = (reference !== null && typeof reference === 'object' ? reference : {}) as
    { $id?: unknown, $ref?: unknown }
  if (typeof $ref === 'string') {
    return spellConstruct(list, $ref, input) ?? { spelling: `${noun} '${$ref}'` }
  }
  if (typeof $id === 'string' || typeof $id === 'number') {
    const id = String($id)
    const logicalId = byId.get(idKey(type, id))
    const construct = logicalId !== undefined ? spellConstruct(list, logicalId, input) : undefined
    if (construct !== undefined) {
      return construct
    }
    const spelling = fromIdCall(type, id)
    return spelling !== undefined ? { spelling, byId: id } : { spelling: `${noun} ${id}` }
  }
  return undefined
}

/**
 * A construct of the project as the code refers to it: its variable, or the
 * `fromId` of a reference construct the code holds in none, else its noun
 * and logical id. Undefined when the project does not declare it.
 */
function spellConstruct (list: ListName, logicalId: string, { project, variableNames }: RelationSpellingInput):
  { spelling: string, byId?: string } | undefined {
  const { type } = LISTS[list]
  const { noun } = FROM_ID[type]
  const construct: Construct | undefined = project.data[type][logicalId]
  if (construct === undefined) {
    return undefined
  }
  const variable = variableNames?.get(idKey(type, logicalId))
  if (variable !== undefined) {
    return { spelling: variable }
  }
  if (construct.member === false) {
    const id = construct.physicalId !== undefined && construct.physicalId !== null
      ? String(construct.physicalId)
      : undefined
    const spelling = id !== undefined ? fromIdCall(type, id) : undefined
    return spelling !== undefined ? { spelling, byId: id } : { spelling: `${noun} '${logicalId}'` }
  }
  return { spelling: `${noun} '${logicalId}'` }
}
