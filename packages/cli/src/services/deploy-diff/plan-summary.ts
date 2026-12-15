import { isDeepStrictEqual } from 'node:util'

import { AlertChannelSubscription } from '../../constructs/alert-channel-subscription.js'
import { PrivateLocationCheckAssignment } from '../../constructs/private-location-check-assignment.js'
import { PrivateLocationGroupAssignment } from '../../constructs/private-location-group-assignment.js'
import type { AuxiliaryResourceSync, DiffChange, DiffEntry } from '../../rest/projects.js'
import { isReference, isRemovedReference, referenceLabel, slugLabel, typeNoun } from './reference-label.js'
import { auxiliaryRelationNames, type ListName, type RelationNames, unmanagedListOf } from './relation-spelling.js'

/**
 * Turns a deploy plan into the two forms `confirmOrAbort` needs: the
 * human-readable `changes` lines of its preview, and the machine-readable plan
 * that goes into the agent envelope next to them.
 */

/**
 * How many create/update lines the confirmation prompt lists before summing up
 * the rest. A first deploy of a large project would otherwise scroll its own
 * question off the screen. Deletions are never summarized away: they are the
 * part of a plan that loses data, so every one of them is named.
 */
const MAX_LISTED_CHANGES = 20

/**
 * Largest value the agent envelope carries inline, serialized. Repeating a
 * whole script, response body or environment-variable list in a confirmation
 * envelope helps nobody and can be megabytes; what is left in its place says
 * how long it was.
 */
const MAX_INLINE_VALUE = 256

export interface PlanSummaryOptions {
  /** Display names per resource type, for the types a user declares. */
  prettyTypes: Record<string, string>
  /** Types reported as part of their owning check or group rather than on their own. */
  foldedTypes: readonly string[]
}

/**
 * A relation the project does not manage, which this deploy will delete.
 * Checkly reports such an entry only for a relation it prunes: every private
 * location assignment the code does not declare (every plan the CLI asks for
 * prunes those), and every alert channel subscription under
 * `--prune-unmanaged-relations`. What the deploy prunes is read off these
 * entries, never off the flag.
 */
export function isPrunedRelation (entry: DiffEntry): boolean {
  return entry.action === 'DELETE' && entry.origin === 'unmanaged'
}

/** A private location assignment the code does not declare, which this deploy removes. */
export function isPrunedPrivateLocation (entry: DiffEntry): boolean {
  return isPrunedRelation(entry) && RELATION_LISTS[entry.type] === 'privateLocations'
}

/**
 * The lists of a check or group whose elements the deploy prunes: those that
 * a pruned relation entry folded into it belongs to. Decided per owner, since
 * Checkly can leave an owner's relations alone while pruning another's.
 */
export function prunedOn (owner: { type: string, logicalId: string }, diff: readonly DiffEntry[]): Set<ListName> {
  const lists = new Set<ListName>()
  for (const entry of diff) {
    const into = entry.foldedInto
    if (!isPrunedRelation(entry) || into?.type !== owner.type || into.logicalId !== owner.logicalId) {
      continue
    }
    const list = Object.hasOwn(RELATION_LISTS, entry.type) ? RELATION_LISTS[entry.type] : undefined
    if (list !== undefined) {
      lists.add(list)
    }
  }
  return lists
}

/** A change to a relation the project does not manage, on a list whose elements the deploy prunes (see {@link prunedOn}). */
function isPrunedChange (change: DiffChange, pruned: ReadonlySet<ListName>): boolean {
  const list = unmanagedListOf(change)
  return list !== undefined && pruned.has(list)
}

/**
 * An entry with only the changes to relations the project does not manage
 * that the deploy prunes (`pruned: true`) or keeps (`pruned: false`) left on
 * it, for counting and naming them apart.
 */
export function withUnmanagedChanges (entry: DiffEntry, diff: readonly DiffEntry[], pruned: boolean): DiffEntry {
  const lists = prunedOn(entry, diff)
  return {
    ...entry,
    changes: (entry.changes ?? [])
      .filter(change => change.origin === 'unmanaged' && isPrunedChange(change, lists) === pruned),
  }
}

/**
 * True when every change reported on a resource is a relation the project does
 * not manage. Checkly reports those on the owning check or group whether or not
 * the deploy would delete them, and a pruned one is deleted on an entry of its
 * own — so the resource itself is untouched and naming it as an update would
 * describe a write that never happens.
 */
export function onlyUnmanagedChanges (entry: DiffEntry): boolean {
  return (entry.changes?.length ?? 0) > 0 && entry.changes!.every(change => change.origin === 'unmanaged')
}

/**
 * True for a resource the deploy writes only to set a baseline: Checkly
 * compared it with what is live for want of an earlier planned deploy
 * (`basis: 'live'`) and found nothing to report, or nothing but relations the
 * project does not manage. The write happens whatever was found, and the
 * reported changes are not exhaustive (a secret or content Checkly does not
 * return may differ), so the plan lists the resource; but as a baseline, not
 * as the update a resource with a difference to show is. Relations the
 * project does not manage count for nothing here whether or not the deploy
 * prunes them: pruned, each is deleted on an entry of its own, which the plan
 * lists; not pruned, they are left alone, which the `!` row says.
 */
export function writtenForBaseline (entry: DiffEntry): boolean {
  return entry.basis === 'live' && entry.action === 'UPDATE'
    && (entry.changes ?? []).every(change => change.origin === 'unmanaged')
}

/** A relation reported as part of the check or group it belongs to, not as a resource of its own. */
function isFolded (entry: DiffEntry, foldedTypes: readonly string[]): boolean {
  return entry.foldedInto !== undefined || foldedTypes.includes(entry.type)
}

/**
 * Entries worth showing: a resource the deploy touches. An `UNCHANGED` entry
 * with no changes of its own is the converged case and says nothing, a relation
 * folded into its parent is already reported there, and a resource whose only
 * reported changes are unmanaged relations is not written either, unless the
 * deploy writes it to set the baseline for later plans.
 */
function reportable (entry: DiffEntry, { foldedTypes }: PlanSummaryOptions): boolean {
  // A relation the deploy would delete is reported on its own entry, folded
  // into its parent for display. It is the one folded entry worth a line of its
  // own: nothing else in the plan says which relations are about to go.
  if (isPrunedRelation(entry)) {
    return true
  }
  if (isFolded(entry, foldedTypes)) {
    return false
  }
  // Whether or not the relations are pruned, the resource they hang off is not
  // written: a pruned relation's own entry carries the line.
  // Except when Checkly had no usable state from an earlier planned deploy and
  // compared the resource with what is deployed (`basis: 'live'`): the deploy
  // writes it whatever was found, so it is never "nothing to apply".
  if (onlyUnmanagedChanges(entry) && entry.basis !== 'live') {
    return false
  }
  return entry.action !== 'UNCHANGED' || (entry.changes?.length ?? 0) > 0
}

/**
 * True when the plan gives the deploy nothing to write: no resource to create,
 * update, delete or detach, and no relation to prune. Relations the project
 * does not manage and is not pruning do not count, since the deploy leaves
 * them alone.
 */
export function planHasNoChanges (diff: DiffEntry[], options: PlanSummaryOptions): boolean {
  return !diff.some(entry => reportable(entry, options))
}

function label (entry: DiffEntry, { prettyTypes }: PlanSummaryOptions): string {
  return `${prettyTypes[entry.type] ?? entry.type}: ${entry.logicalId}`
}

/** What {@link planChangeLines} names references by. */
export interface PlanReferences {
  /** The plan's auxiliary resources, which name the alert channels and private locations referenced by id. */
  auxiliary?: AuxiliaryResourceSync[]
  /**
   * The `<type>:<logicalId>` keys of the resources the payload sends as
   * references (see `referenceKeys`), for an API that does not flag them.
   */
  references?: ReadonlySet<string>
}

/**
 * One line per resource the deploy would touch, deletions first and in full,
 * for the confirmation prompt and the agent envelope. A reference (see
 * `reference-label.ts`) is named as one: removing it deletes nothing.
 */
export function planChangeLines (
  diff: DiffEntry[], options: PlanSummaryOptions, { auxiliary, references }: PlanReferences = {},
): string[] {
  const shown = diff.filter(entry => reportable(entry, options))
  const names = auxiliaryRelationNames(auxiliary)
  const removedReferences = shown.filter(isRemovedReference)
  const deletions = shown.filter(entry => entry.action === 'DELETE' && !isRemovedReference(entry))
  // `DETACHED` is what an API older than the deploy diff calls the same thing.
  const detached = (entry: DiffEntry) => entry.action === 'DETACH' || entry.action === 'DETACHED'
  const detachments = shown.filter(entry => detached(entry) && !isRemovedReference(entry))
  // What the deploy changes comes first, so that a long first plan does not
  // push its few real edits past the window with resources it only baselines.
  // A resource written for a baseline that loses relations the deploy prunes
  // is not set a baseline for: the lines of those relations name it.
  const baselineOnly = (entry: DiffEntry) => writtenForBaseline(entry) && prunedOn(entry, diff).size === 0
  const rest = [
    ...shown.filter(entry => entry.action !== 'DELETE' && !detached(entry) && !writtenForBaseline(entry)),
    ...shown.filter(baselineOnly),
  ]
  const named = (entry: DiffEntry): string => isReference(entry, references)
    ? referenceLabel(entry, options.prettyTypes, names)
    : label(entry, options)

  const deletion = (entry: DiffEntry): string => {
    if (isPrunedPrivateLocation(entry)) {
      return prunedLocationLine(entry, diff, options, names)
    }
    if (isPrunedRelation(entry)) {
      // Not a resource the project declared, so it has no run history to lose;
      // what it names is the check or group it hangs off, when the plan says.
      return `Delete the ${options.prettyTypes[entry.type] ?? entry.type} `
        + (entry.foldedInto
          ? `on ${options.prettyTypes[entry.foldedInto.type] ?? entry.foldedInto.type}: `
          + `${entry.foldedInto.logicalId}, `
          : `${entry.logicalId}, `)
        + 'which this project does not manage'
    }
    return `Permanently delete ${label(entry, options)}, losing its run history`
  }

  const lines = [
    ...deletions.map(deletion),
    ...detachments.map(entry => `Keep ${label(entry, options)} in your Checkly account, managed from the web app`),
    ...removedReferences.map(entry => `Remove ${referenceLabel(entry, options.prettyTypes, names)}. `
      + `The ${typeNoun(entry.type, options.prettyTypes)} stays in Checkly`),
    ...rest.slice(0, MAX_LISTED_CHANGES).map(entry => {
      const verb = entry.action === 'CREATE'
        ? 'Create'
        : writtenForBaseline(entry) ? 'Set a baseline for' : 'Update'
      return `${verb} ${named(entry)}`
    }),
  ]

  const hidden = rest.slice(MAX_LISTED_CHANGES)
  const hiddenBaselines = hidden.filter(writtenForBaseline).length
  const hiddenChanges = hidden.length - hiddenBaselines
  const summed = [
    ...(hiddenChanges > 0 ? [`Create or update ${hiddenChanges} more resource(s)`] : []),
    ...(hiddenBaselines > 0 ? [`Set a baseline for ${hiddenBaselines} more resource(s)`] : []),
  ]
  if (summed.length > 0) {
    lines.push(`${summed.join(' and ')}; run with --preview to see them all`)
  }
  return lines
}

/**
 * The line of a private location assignment the code does not declare, which
 * the deploy removes: the location by its slug and name as Checkly gives
 * them, read off the deployed assignment rows of the check or group it is
 * folded into, and that check or group.
 */
function prunedLocationLine (
  entry: DiffEntry, diff: readonly DiffEntry[], options: PlanSummaryOptions, names: RelationNames,
): string {
  const into = entry.foldedInto
  const owner = into !== undefined
    ? diff.find(candidate => candidate.type === into.type && candidate.logicalId === into.logicalId)
    : undefined
  const rows = owner?.before?.privateLocationAssignments
  const row = Array.isArray(rows)
    ? (rows as Array<{ id?: unknown, privateLocationId?: unknown }>)
        .find(row => row !== null && typeof row === 'object' && entry.physicalId !== undefined
          && String(row.id) === String(entry.physicalId))
    : undefined
  const id = row?.privateLocationId
  const location = typeof id === 'string' || typeof id === 'number' ? locationLabel(String(id), names) : undefined
  return `Remove ${location !== undefined ? `the private location ${location}` : 'a private location'}, `
    + 'which is not in the code, '
    + `from ${into !== undefined ? `${options.prettyTypes[into.type] ?? into.type}: ${into.logicalId}` : entry.logicalId}`
}

/**
 * A private location by its slug and name, as Checkly gives them and as a
 * reference to it is named ({@link slugLabel}), or by its name or id when it
 * has no slug.
 */
function locationLabel (id: string, names: RelationNames): string {
  const name = names['private-location'][id]
  return slugLabel(names.slugs[id], name) ?? name ?? id
}

/**
 * A resource the plan reports as changed in Checkly since the last planned
 * deploy, which the deploy would overwrite: properties edited in Checkly
 * (`paths`), or the resource deleted there, which the deploy creates again.
 */
export interface DriftedResource {
  type: string
  logicalId: string
  deleted: boolean
  paths: string[]
}

/**
 * Whether the deploy would overwrite a value changed in Checkly. A path both
 * sides moved is settled when the code now holds what Checkly holds (the
 * user copied the edit into the code), and Checkly can still report it then.
 * A secret or a change reported by cause alone carries no comparable values,
 * so it counts.
 */
function overwritesRemoteChange (change: DiffChange): boolean {
  if (change.origin === 'remote') {
    return true
  }
  if (change.origin !== 'both') {
    return false
  }
  return change.secret === true || change.cause !== undefined || !isDeepStrictEqual(change.after, change.remote?.after)
}

/**
 * The list of its check or group a relation is an element of: Checkly folds
 * a relation's change onto that list as `/alertChannels/<key>`, besides
 * reporting it on the relation's own entry.
 */
export const RELATION_LISTS: Readonly<Record<string, 'alertChannels' | 'privateLocations'>> = {
  [AlertChannelSubscription.__checklyType]: 'alertChannels',
  [PrivateLocationCheckAssignment.__checklyType]: 'privateLocations',
  [PrivateLocationGroupAssignment.__checklyType]: 'privateLocations',
}

/** A path as a reader knows it: a relation folded onto its owner's list (`/alertChannels/<key>`) is the list. */
function namedPath (path: string): string {
  const list = Object.values(RELATION_LISTS).find(list => path.startsWith(`/${list}/`))
  return list === undefined ? path : `/${list}`
}

/**
 * The resources the plan reports as changed in Checkly, one per check, group
 * or other declared resource: a relation's drift (an alert channel
 * subscription removed in Checkly, say) is reported on the resource it is
 * folded into, named by the owner's list (`/alertChannels`) once, however
 * many of its elements changed and whether Checkly reported the change on
 * the relation's entry, on the owner, or both. Relations the project does
 * not manage are not drift here: the deploy adds the private locations it
 * prunes (see {@link findDeployDrift}).
 *
 * Blind to a resource without a baseline (`basis: 'live'`): Checkly compares
 * it with what is deployed, so code changes and edits made in Checkly look
 * the same. {@link unbaselinedResources} counts those. Also blind to a
 * resource the code removes: Checkly reports no changes on a deletion.
 */
export function findDrift (diff: readonly DiffEntry[], { foldedTypes }: PlanSummaryOptions): DriftedResource[] {
  const byResource = new Map<string, DriftedResource>()
  for (const entry of diff) {
    const remotePaths = (entry.changes ?? [])
      .filter(overwritesRemoteChange)
      .map(change => change.path)
    // Checkly marks a creation `remote` when the resource the last deploy
    // wrote was deleted in Checkly since.
    const recreated = entry.action === 'CREATE' && entry.origin === 'remote'
    if (remotePaths.length === 0 && !recreated) {
      continue
    }
    const owner = entry.foldedInto ?? entry
    const key = `${owner.type}:${owner.logicalId}`
    const resource = byResource.get(key)
      ?? { type: owner.type, logicalId: owner.logicalId, deleted: false, paths: [] }
    byResource.set(key, resource)
    if (!isFolded(entry, foldedTypes)) {
      resource.deleted ||= recreated
      resource.paths.push(...remotePaths.map(namedPath))
    } else {
      // A relation removed (`recreated`) or switched off in Checkly: its own
      // paths mean nothing on the owner, whose list it belongs to.
      const list = RELATION_LISTS[entry.type]
      resource.paths.push(list === undefined ? entry.type : `/${list}`)
    }
  }
  return [...byResource.values()]
    .map(resource => ({ ...resource, paths: [...new Set(resource.paths)] }))
    .sort((a, b) => a.type.localeCompare(b.type) || a.logicalId.localeCompare(b.logicalId))
}

/**
 * What a deploy would overwrite of the changes made in Checkly: {@link findDrift}'s
 * resources, and the checks and groups whose private locations the deploy
 * prunes, on `/privateLocations`. A private location the code does not
 * declare was assigned in Checkly, and the deploy reverts that, whatever the
 * flags. Kept apart from {@link findDrift}, which `checkly pull` shares: a pull
 * writes such a location into the code instead.
 */
export function findDeployDrift (diff: readonly DiffEntry[], options: PlanSummaryOptions): DriftedResource[] {
  const drift = findDrift(diff, options)
  for (const entry of diff) {
    const owner = entry.foldedInto
    if (owner === undefined || !isPrunedPrivateLocation(entry)) {
      continue
    }
    const known = drift.find(resource => resource.type === owner.type && resource.logicalId === owner.logicalId)
    if (known === undefined) {
      drift.push({ type: owner.type, logicalId: owner.logicalId, deleted: false, paths: ['/privateLocations'] })
    } else if (!known.paths.includes('/privateLocations')) {
      known.paths.push('/privateLocations')
    }
  }
  return drift.sort((a, b) => a.type.localeCompare(b.type) || a.logicalId.localeCompare(b.logicalId))
}

/**
 * How many declared resources Checkly had no earlier planned deploy to
 * compare with (`basis: 'live'`), which {@link findDrift} cannot check.
 */
export function unbaselinedResources (diff: readonly DiffEntry[], { foldedTypes }: PlanSummaryOptions): number {
  return diff.filter(entry =>
    entry.basis === 'live' && !isFolded(entry, foldedTypes),
  ).length
}

/** One line per drifted resource, saying what changed in Checkly and what the deploy would do about it. */
export function driftLines (drift: readonly DriftedResource[], options: PlanSummaryOptions): string[] {
  return drift.map(resource => {
    const name = `${options.prettyTypes[resource.type] ?? resource.type}: ${resource.logicalId}`
    return resource.deleted
      ? `${name} was deleted in Checkly; this deploy would create it again`
      : `${name} was changed in Checkly (${resource.paths.join(', ')}); this deploy would overwrite it`
  })
}

/**
 * A value small enough to carry, or `{ $omitted: <length> }` in its place.
 */
function reduceValue (value: unknown): unknown {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') {
    return value
  }
  // Not only strings: a leaf can be a whole collection (a check group's
  // environment variables, a status page's cards), and one of those holding a
  // large value would otherwise go into the envelope in full.
  const size = typeof value === 'string' ? value.length : JSON.stringify(value)?.length ?? 0
  return size > MAX_INLINE_VALUE ? { $omitted: size } : value
}

function reduceChange (change: DiffChange): DiffChange {
  return {
    ...change,
    ...'before' in change ? { before: reduceValue(change.before) } : {},
    ...'after' in change ? { after: reduceValue(change.after) } : {},
    ...change.remote !== undefined
      ? {
          remote: {
            ...'before' in change.remote ? { before: reduceValue(change.remote.before) } : {},
            ...'after' in change.remote ? { after: reduceValue(change.remote.after) } : {},
          },
        }
      : {},
  }
}

/**
 * The plan as the agent envelope carries it: every entry and every changed
 * property, but without the resources' full current state and without the
 * large values the rendered diff needs. Rendering happens in the terminal
 * output; the envelope is there to be read, and it is the same plan, pinned by
 * the same `planToken`.
 */
export function reducePlanForAgent (diff: DiffEntry[]): DiffEntry[] {
  return diff.map(entry => {
    const reduced: DiffEntry = { ...entry }
    // The rule table is applied to `before`; without the state, it is dead weight.
    delete reduced.before
    delete reduced.redactions
    if (entry.changes !== undefined) {
      reduced.changes = entry.changes.map(reduceChange)
    }
    return reduced
  })
}
