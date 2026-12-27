import type { Context } from '../../constructs/internal/codegen/index.js'
import type { Project } from '../../constructs/project.js'
import { Session } from '../../constructs/session.js'
import { StatusPage, StatusPageRef } from '../../constructs/status-page.js'
import { registerValidAuxiliaryPrivateLocationSlugs, registerValidAuxiliaryStatusPages } from '../../codegen/generate.js'
import type { AuxiliaryResourceSync, DiffChange, DiffEntry, ResourceSync } from '../../rest/projects.js'
import {
  blankRedacted,
  carriesMarker,
  fillUnchangedFromBefore,
  idKey,
  type PhysicalIds,
  UNRENDERED_KEYS,
  registerProject,
  inOrderOf,
  isDeployedRelation,
  relationResourcesForAfter,
  relationResourcesFromBefore,
  toImportResource,
  UnshapeableError,
} from './import-shape.js'
import type { Resource, ResourceType } from '../../constructs/construct-codegen.js'
import { changedByCauseAlone, diffSides, listing, note, ruleReaches, valueAt, type RenderedLine } from './construct-diff.js'
import { auxiliaryRelationNames, type RelationNames } from './relation-spelling.js'
import { isShapeChangePath } from './shape-changes.js'
import type { VariableNames } from './variable-names.js'

export { changedByCauseAlone, type RenderedLine } from './construct-diff.js'

/**
 * The lines printed under one updated resource of a deploy preview: the
 * construct as Checkly has it against the construct as the local code would
 * make it, rendered by the import codegen on both sides and diffed as text
 * (spec 8.5). Everything here is reporting: a failure falls back to a coarser
 * listing of the reported changes, and never to a failed deploy.
 */

export interface RenderResourceInput {
  /** The resource's preview entry, carrying `before`, `changes` and `redactions` under `detail: 'full'`. */
  entry: DiffEntry
  /** The resource's own local payload, as sent in the deploy. */
  local: ResourceSync | undefined
  /** Every resource of the local deploy payload (for the relations of a check or group). */
  localResources: readonly ResourceSync[]
  /** The whole preview (for the relation entries folded into this resource). */
  diff: readonly DiffEntry[]
  project: Project
  ids: PhysicalIds
  /** The variable each construct has in the user's code; one without an entry gets a generated name. */
  variableNames?: VariableNames
  /**
   * The properties the resource's declaration spells out (`ContextOptions.spelledOut`):
   * rendered on both sides whatever their values, so that a value moved to or
   * from a default reads as a change of that line and not as its removal.
   */
  spelledOut?: ReadonlySet<string>
  /** See `RenderSettings.declaredAs`: how the code opens the construct's declaration. */
  declaredAs?: string
  /** The most lines a diff may take before the listing is printed instead. */
  maxLines?: number
  /**
   * The preview's auxiliary resources: the status pages the deployed
   * maintenance windows link, whose versions and names the rendering refers
   * to them by, and the names of the alert channels and private locations
   * it refers to by id.
   */
  auxiliary?: readonly AuxiliaryResourceSync[]
}

/**
 * Register the generation of every status page the project declares or
 * references, by its class, so a `fromId(...)` rendered for the page names
 * that class: the deploy preview and the write-back refer to a page alike.
 * Kept out of `import-shape.ts`, which the `checkly/codegen` entry loads
 * without the construct classes.
 */
export function registerProjectStatusPageVersions (context: Context, project: Project, ids: PhysicalIds): void {
  const pages: Record<string, { physicalId?: string | number }> = project.data['status-page']
  for (const logicalId of Object.keys(pages).sort()) {
    const page = pages[logicalId]
    const id = ids.get(idKey('status-page', logicalId)) ?? page.physicalId
    if (typeof id === 'string') {
      context.registerStatusPageVersion(id, page instanceof StatusPage || page instanceof StatusPageRef ? 2 : 3)
    }
  }
}

const ERROR_TEMPLATE = '/config/errorTemplate'

function originNote (change: DiffChange): string {
  switch (change.origin) {
    case 'remote':
      return ' (changed in Checkly, overwritten by this deploy)'
    case 'both':
      return ' (also changed in Checkly, overwritten by this deploy)'
    case 'unmanaged':
      return ' (not managed by this project)'
    default:
      return ''
  }
}

export function renderResourceDiff (input: RenderResourceInput): RenderedLine[] {
  const { entry, local, localResources, diff, project, ids, ...options } = input
  const { variableNames, spelledOut, declaredAs, maxLines, auxiliary } = options
  const lines: RenderedLine[] = []
  const changes = entry.changes ?? []
  // A secret is shown inline, masked, with `(changed)` on the element the
  // report marks; a secret change whose mark could not be placed (no
  // markers reported, an element the payload does not hold, a position the
  // rules blank to null) is named after the block instead, so a secret's
  // movement is visible exactly once. The block is rendered for a secret
  // change even when nothing else is reported, since the API reports the
  // list holding a moved secret whole, plain siblings' edits included.
  const shown = changes.filter(change => change.secret !== true)
  const marked = new Set<DiffChange>()
  try {
    lines.push(
      ...renderShown(
        shown, marked, entry, local, localResources, diff, project, ids,
        { variableNames, spelledOut, declaredAs, maxLines, auxiliary },
      ),
    )
  } catch (cause) {
    // A payload this CLI cannot shape like an import resource, a codegen that
    // does not cover the type, a script it cannot
    // parse, a construct it refuses: the listing says what changed even when
    // the rendering cannot.
    const reason = cause instanceof UnshapeableError
      ? cause.message
      : `could not render this resource: ${cause instanceof Error ? cause.message : cause}`
    if (shown.length > 0) {
      lines.push(...listing(shown, originNote, reason))
    }
  }
  for (const change of changes) {
    if (change.secret !== true) {
      continue
    }
    if (!marked.has(change)) {
      lines.push(note(`secret changed: ${change.path}${originNote(change)}`))
    } else if (originNote(change) !== '') {
      // The inline mark says which secret moved; the note says the deploy overwrites it.
      lines.push(note(`${change.path}:${originNote(change)}`))
    }
  }
  return lines
}

/** The reported side a mark is read from: the local side follows the code's movement, the deployed side the backend's. */
function reportedFor (change: DiffChange, side: 'local' | 'deployed'): unknown {
  if (side === 'local') {
    return change.origin === 'code' || change.origin === 'both' ? change.after : undefined
  }
  return change.origin === 'both' ? change.remote?.after : change.origin === 'remote' ? change.after : undefined
}

function renderShown (
  shown: readonly DiffChange[],
  marked: Set<DiffChange>,
  entry: DiffEntry,
  local: ResourceSync | undefined,
  localResources: readonly ResourceSync[],
  diff: readonly DiffEntry[],
  project: Project,
  ids: PhysicalIds,
  options: Pick<RenderResourceInput, 'variableNames' | 'spelledOut' | 'declaredAs' | 'maxLines' | 'auxiliary'>,
): RenderedLine[] {
  const { variableNames, spelledOut, declaredAs, maxLines, auxiliary } = options
  // A secret change withholds the list it is in whole, plain siblings' edits
  // included, so the construct diff — both sides blanked — is the only place
  // such an edit shows: an entry with a secret change is rendered even when
  // nothing else is reported, and a cause alone does not stand in for it.
  // Rendered only when a reported rule reaches every secret's path, though:
  // the local side's blanks come from that table, and a gap in it must not
  // print what the API withheld.
  const secrets = (entry.changes ?? []).filter(change => change.secret === true)
  const withSecrets = secrets.length > 0
  if (shown.length === 0 && !withSecrets) {
    return []
  }
  if (changedByCauseAlone(entry)) {
    return [note(`changed: ${[...new Set(shown.map(change => change.cause))].join(', ')}`)]
  }
  // A change that is secret or carries a marker (a reorder of a list holding
  // one) is rendered only when a reported rule reaches its path.
  const guarded = (entry.changes ?? []).filter(
    change => change.secret === true
      || carriesMarker(change.before) || carriesMarker(change.after) || carriesMarker(change.remote),
  )
  if (!guarded.every(change => (entry.redactions ?? []).some(rule => ruleReaches(rule.path, change.path)))) {
    return listing(shown, originNote)
  }
  if (entry.before === undefined || local === undefined || local.payload === null || local.payload === undefined) {
    return listing(shown, originNote)
  }
  const { type, logicalId } = entry
  // The deployed side is the import format already, straight from the API,
  // less what neither side renders — dropped before the local side is filled
  // from it, so the fill cannot copy it across.
  const before = { ...entry.before }
  for (const key of UNRENDERED_KEYS) {
    delete before[key]
  }
  // A webhook channel class without an Errors template (Microsoft Teams, say)
  // leaves the key out of its payload, while WebhookAlertChannel always sends
  // it. The codegen renders a channel that stores a template as a
  // WebhookAlertChannel, so for the other classes the template is kept out of
  // the diff, which then compares one class, and the change is named after it.
  const unheld = type === 'alert-channel' && valueAt(local.payload, ERROR_TEMPLATE) === undefined
    ? shown.filter(change => change.path === ERROR_TEMPLATE)
    : []
  if (unheld.length > 0) {
    before.config = { ...before.config as Record<string, unknown>, errorTemplate: undefined }
  }
  // Both sides masked by the same rules; the deployed side arrives blanked.
  // A copy, since the marks are written in place and `entry.before` is
  // read again for relations and text diffs.
  const deployed: Resource = {
    type: type as ResourceType,
    logicalId,
    payload: blankRedacted(structuredClone(before), entry.redactions),
  }
  // Shaped first, then filled with what the deploy leaves as it is, masked
  // last: the rules are spelled in the import format's vocabulary, which is
  // what the shaped payload is in.
  const shaped = toImportResource(deployed.type, logicalId, local.payload, ids)
  fillUnchangedFromBefore(shaped.payload as Record<string, unknown>, before, entry.changes ?? [])
  const after: Resource = { ...shaped, payload: blankRedacted(shaped.payload, entry.redactions) }
  const afterRelations = relationResourcesForAfter({ ids, local: localResources, entry, diff })
  const beforeRelations = inOrderOf(relationResourcesFromBefore(type, entry.before), afterRelations)
  const lines = diffSides({
    type,
    shown: shown.filter(change => !unheld.includes(change)),
    secrets,
    marked,
    // As `checkly pull` shows the code it changes.
    keepFirstLine: true,
    gapAtEnd: true,
    openOnContent: true,
    before: {
      resource: deployed,
      relations: beforeRelations,
      markFrom: change => reportedFor(change, 'deployed'),
      label: ' (changed in Checkly)',
      textAt: change => valueAt(entry.before, change.path),
    },
    after: {
      resource: after,
      relations: afterRelations,
      // The rows the deploy keeps that the code does not declare are pointed
      // out as such.
      declaredRelations: afterRelations.filter(relation => !isDeployedRelation(relation)),
      markFrom: change => reportedFor(change, 'local'),
      label: ' (changed)',
      textAt: change => valueAt(local.payload, change.path),
    },
    render: {
      variableNames,
      spelledOut,
      declaredAs,
      // The code is compared as it would read in the deployed project, so
      // a property its defaults supply reads as left out.
      projectDefaults: Session.projectDefaults(),
      // An alert channel or private location rendered as `fromId(...)` is
      // named as `checkly pull` names it, on both sides alike: by its name
      // alone, without the slug a plan line adds to a private location's.
      referencedNames: namesByType(auxiliaryRelationNames(auxiliary)),
      register: (context, program) => {
        // The project's own pages first: their classes are certain, and the
        // first version registered for a page is the one kept.
        registerProjectStatusPageVersions(context, project, ids)
        registerValidAuxiliaryStatusPages(context, auxiliary)
        // A private location the code does not hold as a variable reads by
        // its slug, as `checkly pull` writes it.
        registerValidAuxiliaryPrivateLocationSlugs(context, auxiliary)
        registerProject(context, program, project, ids, variableNames)
      },
    },
    originNote,
    maxLines,
    // When every change is a known shape change, agreeing renderings are the
    // CLI upgrade spelling the same construct differently; the paths alone
    // cannot tell an upgrade from a user editing the same property, so a real
    // edit shows up as construct lines and never gets here.
    agreeingNote: changes => changes.length > 0
      && changes.every(change => change.origin === 'code' && isShapeChangePath(change.path, type))
      ? [note('payload format changed (CLI upgrade)')]
      : undefined,
  })
  return [...lines, ...listing(unheld, originNote)]
}

/** The names of `names` by resource type, the only keys the codegen diff reads as types. */
function namesByType (names: RelationNames): Pick<RelationNames, 'alert-channel' | 'private-location'> {
  return { 'alert-channel': names['alert-channel'], 'private-location': names['private-location'] }
}
