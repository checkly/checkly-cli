import type { AuxiliaryResourceSync, DiffEntry } from '../../rest/projects.js'
import { printableName } from './relation-spelling.js'

/**
 * How a deploy plan names a reference: a resource the project points at by
 * id (`AlertChannel.fromId(5)`, `CheckGroupV2.fromId(12)`, sent with
 * `member: false`), which the deploy never writes or deletes. Adding one
 * adds the project's reference only, and removing one drops only that
 * reference: the resource and its other uses stay in Checkly. An alert
 * channel or private location reference is named as the code spells it,
 * with the name Checkly gives the resource; any other type by its logical id.
 */

/** The `<type>:<logicalId>` keys of the resources a deploy payload sends as references (`member: false`). */
export function referenceKeys (
  resources: ReadonlyArray<{ type: string, logicalId: string, member: boolean }>,
): Set<string> {
  return new Set(resources.filter(({ member }) => !member).map(({ type, logicalId }) => `${type}:${logicalId}`))
}

/**
 * Whether a plan entry is a reference: Checkly says so (`member: false`), or,
 * for an API that predates the flag, the entry adds or keeps a resource the
 * payload sends as one (`references`, from {@link referenceKeys}). A removed
 * reference is not in the payload, so without the flag it cannot be told
 * from a deleted resource.
 */
export function isReference (entry: DiffEntry, references?: ReadonlySet<string>): boolean {
  if (entry.member === false) {
    return true
  }
  return (entry.action === 'CREATE' || entry.action === 'UNCHANGED')
    && (references?.has(`${entry.type}:${entry.logicalId}`) ?? false)
}

/** A reference the code no longer declares, which the deploy drops; the resource stays in Checkly. */
export function isRemovedReference (entry: DiffEntry): boolean {
  return entry.member === false
    && (entry.action === 'DELETE' || entry.action === 'DETACH' || entry.action === 'DETACHED')
}

const FROM_ID_CONSTRUCTS = {
  'alert-channel': 'AlertChannel',
  'private-location': 'PrivateLocation',
} as const

/** An alert channel or private location reference, as the code spells it. */
export interface FromIdReference {
  construct: typeof FROM_ID_CONSTRUCTS[keyof typeof FROM_ID_CONSTRUCTS]
  id: number | string
  /**
   * The logical id `fromId()` gives the construct (`alert-channel-<id>`):
   * the code spells it `AlertChannel.fromId(<id>)`. False for a reference
   * constructed with a logical id of its own, which goes by that.
   */
  fromId: boolean
  /** The name Checkly gives the resource; a private location's with its slug. */
  name?: string
}

/**
 * An alert channel or private location reference as the code spells it,
 * named from the plan's auxiliary resources; undefined for any other type,
 * or without an id to spell it by. `physicalId` stands in for the entry's
 * own when that has none.
 */
export function fromIdOf (
  entry: Pick<DiffEntry, 'type' | 'logicalId' | 'physicalId'>,
  auxiliary: readonly AuxiliaryResourceSync[] | undefined,
  physicalId?: string | number | null,
): FromIdReference | undefined {
  const type = entry.type
  if (type !== 'alert-channel' && type !== 'private-location') {
    return undefined
  }
  const id = entry.physicalId ?? physicalId
  if (id === undefined || id === null) {
    return undefined
  }
  const name = auxiliaryName(type, String(id), auxiliary)
  return {
    construct: FROM_ID_CONSTRUCTS[type],
    id,
    fromId: entry.logicalId === `${type}-${id}`,
    ...name !== undefined ? { name } : {},
  }
}

/** The name an auxiliary resource gives the alert channel or private location with id `id`. */
function auxiliaryName (
  type: 'alert-channel' | 'private-location', id: string, auxiliary: readonly AuxiliaryResourceSync[] | undefined,
): string | undefined {
  const entries: readonly AuxiliaryResourceSync[] = Array.isArray(auxiliary) ? auxiliary : []
  const found = entries.find(entry =>
    entry?.type === type && String(entry.payload?.id ?? entry.physicalId) === id)
  const name = printableName(found?.payload?.name)
  if (name === '') {
    return undefined
  }
  const slug = type === 'private-location' ? printableName(found?.payload?.slugName) : ''
  return slug !== '' ? `${name} (${slug})` : name
}

/**
 * The argument of the `fromId()` call: an alert channel's number as is, a
 * private location's id quoted as in code. `short` cuts a long private
 * location id to its first 8 characters, for the overview.
 */
export function fromIdArgument ({ construct, id }: FromIdReference, { short = false } = {}): string {
  if (construct === 'AlertChannel') {
    return String(id)
  }
  const text = String(id)
  const shown = short && text.length > 8 ? `${text.slice(0, 8)}…` : text
  return `'${shown.replace(/[\\']/g, '\\$&')}'`
}

const TYPE_NOUNS: Record<string, string> = {
  'alert-channel': 'alert channel',
  'private-location': 'private location',
  'check-group': 'check group',
  'status-page': 'status page',
  'status-page-service': 'status page service',
  'status-page-component': 'status page component',
}

/** What a resource of the type is called in a sentence: `alert channel`, `check group`. */
export function typeNoun (type: string, prettyTypes: Record<string, string>): string {
  return TYPE_NOUNS[type] ?? (prettyTypes[type] ?? type).toLowerCase()
}

/** What the overview and the confirmation say of a removed reference. */
export function removedReferenceNote (type: string, prettyTypes: Record<string, string>): string {
  return `reference removed, the ${typeNoun(type, prettyTypes)} stays in Checkly`
}

/**
 * A reference as a line of the confirmation names it: `AlertChannel.fromId(5)
 * (Email to on-call@example.com)`, `AlertChannel reference: primary`, or
 * `CheckGroup reference: grp` for a type without a `fromId()` spelling here.
 */
export function referenceLabel (
  entry: DiffEntry, prettyTypes: Record<string, string>, auxiliary: readonly AuxiliaryResourceSync[] | undefined,
): string {
  const reference = fromIdOf(entry, auxiliary)
  const named = reference?.name !== undefined ? ` (${reference.name})` : ''
  if (reference?.fromId) {
    return `${reference.construct}.fromId(${fromIdArgument(reference)})${named}`
  }
  return `${prettyTypes[entry.type] ?? entry.type} reference: ${entry.logicalId}${named}`
}
