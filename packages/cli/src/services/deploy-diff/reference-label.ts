import type { DiffEntry } from '../../rest/projects.js'
import { FROM_ID, fromIdCall, type FromIdType, type RelationNames } from './relation-spelling.js'

/**
 * How a deploy plan names a reference: a resource the project points at by
 * id (`AlertChannel.fromId(5)`, `CheckGroupV2.fromId(12)`, sent with
 * `member: false`), which the deploy never writes or deletes. Adding one
 * adds the project's reference only, and removing one drops only that
 * reference: the resource and its other uses stay in Checkly. An alert
 * channel reference is named as the code spells it, with the name Checkly
 * gives the channel; a private location reference by the slug the code can
 * spell it with instead, when Checkly gives one; any other type by its
 * logical id.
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

/** An alert channel or private location reference, as the code spells it. */
export interface FromIdReference {
  type: FromIdType
  id: number | string
  /**
   * The logical id `fromId()` gives the construct (`alert-channel-<id>`), with
   * an id the call takes: the code spells it `AlertChannel.fromId(<id>)`.
   * False for a reference constructed with a logical id of its own, which
   * goes by that.
   */
  fromId: boolean
  /** The name Checkly gives the resource. */
  name?: string
  /** A private location's slug, which the code can spell it by instead of `fromId()`. */
  slug?: string
}

/**
 * The name Checkly gives a referenced resource, a private location's followed
 * by its slug (`Basement (basement)`), for a reference not named by its slug.
 */
export function describedName ({ name, slug }: FromIdReference): string | undefined {
  if (name === undefined) {
    return undefined
  }
  return slug !== undefined ? `${name} (${slug})` : name
}

/**
 * A private location by its slug, quoted as the code spells it, and its name:
 * `'basement' (Basement)`, or `'basement'` without a name; undefined without
 * a slug.
 */
export function slugLabel (slug: string | undefined, name: string | undefined): string | undefined {
  if (slug === undefined) {
    return undefined
  }
  return name !== undefined ? `'${slug}' (${name})` : `'${slug}'`
}

/**
 * An alert channel or private location reference as the code spells it,
 * named from `names` (the plan's auxiliary resources, read by
 * `auxiliaryRelationNames`), a private location with its slug; undefined for
 * any other type, or without an id to spell it by. `physicalId` stands in for
 * the entry's own when that has none.
 */
export function fromIdOf (
  entry: Pick<DiffEntry, 'type' | 'logicalId' | 'physicalId'>,
  names: RelationNames | undefined,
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
  const name = names?.[type][String(id)]
  const slug = type === 'private-location' ? names?.slugs[String(id)] : undefined
  return {
    type,
    id,
    fromId: entry.logicalId === `${type}-${id}` && FROM_ID[type].argument(String(id)) !== undefined,
    ...name !== undefined ? { name } : {},
    ...slug !== undefined ? { slug } : {},
  }
}

/**
 * The argument of the `fromId()` call, as {@link FROM_ID} spells it. `short`
 * cuts a long private location id to its first 8 characters, for the
 * overview.
 */
export function fromIdArgument ({ type, id }: FromIdReference, { short = false } = {}): string {
  const text = String(id)
  const shown = short && type === 'private-location' && text.length > 8 ? `${text.slice(0, 8)}…` : text
  return FROM_ID[type].argument(shown) ?? shown
}

const TYPE_NOUNS: Record<string, string> = {
  'alert-channel': FROM_ID['alert-channel'].noun,
  'private-location': FROM_ID['private-location'].noun,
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
 * (Email to on-call@example.com)`, `PrivateLocationRef 'basement' (Basement)`
 * for a private location `fromId()` reference with a slug,
 * `AlertChannel reference: primary`, or `CheckGroup reference: grp` for a
 * type without a `fromId()` spelling here.
 */
export function referenceLabel (
  entry: DiffEntry, prettyTypes: Record<string, string>, names: RelationNames | undefined,
): string {
  const reference = fromIdOf(entry, names)
  const bySlug = reference?.fromId ? slugLabel(reference.slug, reference.name) : undefined
  if (bySlug !== undefined) {
    return `${prettyTypes[entry.type] ?? entry.type}Ref ${bySlug}`
  }
  const description = reference !== undefined ? describedName(reference) : undefined
  const named = description !== undefined ? ` (${description})` : ''
  if (reference?.fromId) {
    return `${fromIdCall(reference.type, String(reference.id))}${named}`
  }
  return `${prettyTypes[entry.type] ?? entry.type} reference: ${entry.logicalId}${named}`
}
