import path from 'node:path'

import chalk from 'chalk'

import {
  AlertChannel, AlertChannelSubscription, Check, CheckGroup, Dashboard,
  MaintenanceWindow, PrivateLocation, PrivateLocationCheckAssignment, PrivateLocationGroupAssignment,
  Project, ProjectData, StatusPage, StatusPageService,
  StatusPageV3AutomationRule, StatusPageV3Component,
} from '../../constructs/index.js'
import { padColumn, visWidth } from '../../formatters/render.js'
import type { AuxiliaryResourceSync, DeployResourceSync, DiffEntry, StrandedCheck } from '../../rest/projects.js'
import {
  isDeployedRelation, physicalIdsFromPlan, relationResourcesForAfter, relationResourcesFromBefore,
} from './import-shape.js'
import {
  isPrunedRelation, onlyUnmanagedChanges, planHasNoChanges, prunedOn, RELATION_LISTS,
  withUnmanagedChanges, writtenForBaseline,
} from './plan-summary.js'
import {
  describedName, fromIdArgument, fromIdOf, isReference, isRemovedReference, referenceKeys, removedReferenceNote,
} from './reference-label.js'
import {
  auxiliaryRelationNames, type ListName, printableName, relationNoun, type RelationNames, unmanagedRelationKinds,
  unmanagedRelations,
} from './relation-spelling.js'
import { changedByCauseAlone, renderResourceDiff, type RenderedLine } from './render.js'
import { pathToPosix } from '../util.js'
import { SourceIndex } from './source-index.js'
import { constructVariableNames, type VariableNames } from './variable-names.js'

/**
 * The text `checkly deploy` prints for a plan: what `--preview` shows, what
 * `--output` prints after a deploy, and what a deploy refused for a stale plan
 * prints in its place. Shaped like a plan: an overview of every touched
 * resource with a marker per action, the construct diff of each updated
 * resource, and the totals. The markers carry the meaning; colour is for a
 * terminal and chalk drops it for a pipe or under `NO_COLOR`.
 */

// eslint-disable-next-line no-restricted-syntax
export enum ResourceDeployStatus {
  UPDATE = 'UPDATE',
  CREATE = 'CREATE',
  DELETE = 'DELETE',
  // Reported for a resource removed from code that is kept in the account
  // (managed from the Checkly web app from then on) instead of deleted.
  DETACH = 'DETACH',
  // What the same case was called before the deploy diff landed. Still
  // accepted so a newer CLI keeps rendering an older API's answer.
  DETACHED = 'DETACHED',
  // A resource the deploy leaves alone because code and account agree.
  UNCHANGED = 'UNCHANGED',
}

/** How a resource type reads when there is no construct to name it by (a deleted resource, a relation). */
export const PRETTY_RESOURCE_TYPES: Record<string, string> = {
  [Check.__checklyType]: 'Check',
  [AlertChannel.__checklyType]: 'AlertChannel',
  [CheckGroup.__checklyType]: 'CheckGroup',
  [MaintenanceWindow.__checklyType]: 'MaintenanceWindow',
  [PrivateLocation.__checklyType]: 'PrivateLocation',
  [Dashboard.__checklyType]: 'Dashboard',
  [StatusPage.__checklyType]: 'StatusPage',
  [StatusPageService.__checklyType]: 'StatusPageService',
  [StatusPageV3Component.__checklyType]: 'StatusPageV3Component',
  [StatusPageV3AutomationRule.__checklyType]: 'StatusPageV3AutomationRule',
}

// Internal resources that users don't create directly. They are reported as
// part of their owning check, so we exclude them from delete previews/guards.
export const NON_REPORTED_TYPES = [
  AlertChannelSubscription.__checklyType,
  PrivateLocationCheckAssignment.__checklyType,
  PrivateLocationGroupAssignment.__checklyType,
]

export interface PreviewOutputInput {
  /** The heading line; none when the lines that follow name the deploy already. */
  heading?: { title: string, projectName: string, accountName?: string }
  diff: DiffEntry[]
  /** The plan was carried out: the totals read as what happened, not what would. */
  done?: boolean
  project: Project
  /** Print each resource's name and id under its row. */
  verbose?: boolean
  /**
   * The preview plan with each changed resource's deployed state, and the
   * local payload it was computed for: with these, every updated resource
   * prints the diff of its construct as deployed against as in code. The
   * plan's auxiliary status pages name the pages the deployed side links.
   */
  rendering?: { plan: DiffEntry[], local: DeployResourceSync[], auxiliary?: AuxiliaryResourceSync[] }
  /** Printed with the command that deploys exactly this plan. */
  planToken?: string
  /**
   * The checks the plan would leave with no location, which Checkly refuses
   * to deploy: named in a block after the totals.
   */
  stranded?: StrandedCheck[]
  /**
   * Print the hint on the relations the project does not manage. Off when
   * the caller says what the deploy does with them itself (see
   * `keptRelationsLine`).
   */
  hint?: boolean
}

/** A rendered preview, and the kinds of relations it shows the deploy keeping. */
export interface PreviewOutput {
  text: string
  /**
   * The kinds of the relations the project does not manage that the preview
   * names and the deploy keeps, as `unmanagedRelationKinds` words them;
   * undefined when it names none, or the deploy deletes them.
   */
  keptKinds?: string
}

interface Row {
  marker: string
  type: string
  logicalId: string
  /** The id column as printed, when it is not the bold logical id: a reference's `fromId(<id>)`. */
  idCell?: string
  /** The dim `→ <name>` of a reference, naming the resource as Checkly does. */
  target?: string
  /** The dim source file, or the note that says what happens to the resource. */
  detail: string
  /** Lines printed under the row with `verbose`. */
  sub: string[]
}

interface Listed {
  resourceType: string
  logicalId: string
  physicalId?: string | number
  construct?: any
  /** For a pruned relation: the check or group it belongs to, as the row names it. */
  owner?: string
  /** For a pruned relation: the `<type>:<logicalId>` key of that check or group. */
  ownerKey?: string
  /** For a check or group that loses relations: it keeps others the project does not manage too. */
  keeps?: boolean
}

const compareEntries = (a: Listed, b: Listed): number =>
  a.resourceType.localeCompare(b.resourceType) || a.logicalId.localeCompare(b.logicalId)

const GAP = chalk.dim('⋯')

/** The kinds of relations a deploy prunes, by list, as the line above the diffs names them. */
const PRUNED_KINDS: ReadonlyArray<[ListName, string]> = [
  ['alertChannels', 'alert channel subscriptions this project does not manage'],
  ['privateLocations', 'private location assignments not in the code'],
]

/**
 * Printed once, after the diffs that show them or else under the overview,
 * when the plan names relations the project does not manage; `kinds` says
 * what they are (see `unmanagedRelationKinds`).
 */
function unmanagedHint (kinds: string): string {
  // Where the deploy asks for confirmation, `keptRelationsLine` says this instead.
  const prune = pruneAdvice(kinds)
  return `The ${kinds} marked ! exist in Checkly only. Deploys keep them: `
    + `\`npx checkly pull\` adds them to your code${prune !== undefined ? `, or ${prune}` : ''}.`
}

/**
 * The advice to pass `--prune-unmanaged-relations`, for the kinds of kept
 * relations it deletes: alert channel subscriptions only. Undefined when the
 * kinds hold none.
 */
function pruneAdvice (kinds: string): string | undefined {
  // Assumes an API that removes undeclared private locations itself; an
  // older one keeps them, and there the flag would delete them too.
  const subscriptions = unmanagedRelationKinds([], [AlertChannelSubscription.__checklyType])
  if (!kinds.includes(subscriptions)) {
    return undefined
  }
  return `pass --prune-unmanaged-relations to delete ${kinds === subscriptions ? 'them' : `the ${subscriptions}`}`
}

export const MARKER = {
  create: chalk.green('+'),
  update: chalk.yellow('~'),
  delete: chalk.red('-'),
  detach: chalk.yellow('-'),
  prune: chalk.red('-'),
  warn: chalk.yellow('!'),
  skip: chalk.dim('·'),
  /** Written once to set the baseline; nothing differs that the comparison can show. */
  baseline: chalk.dim('='),
}

export function formatPreview (input: PreviewOutputInput): string {
  return renderPreview(input).text
}

/**
 * What a deploy does with the relations a preview marks `!`, as a line of
 * the deploy's confirmation ("This will:"), which replaces the preview's own
 * hint there. `marked` names the marker, for a reader who sees the preview.
 */
export function keptRelationsLine (kinds: string, marked: boolean): string {
  const prune = pruneAdvice(kinds)
  const pull = '`npx checkly pull` to add them to your code'
  return `Keep the ${kinds}${marked ? ' marked !' : ''} that exist in Checkly only. `
    + (prune !== undefined ? `${capitalized(prune)} instead, or run ${pull}` : `Run ${pull}`)
}

function capitalized (text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * Why Checkly refuses a plan that leaves checks with no location, one line
 * per check: the title, the checks, and the way out. A check with no
 * location falls back to Checkly's default public location, which would make
 * a private check public, so a deploy that prunes the last private location
 * of a check is refused; `checkly pull`, which works in every mode, writes the
 * locations into the code instead. `codeUpdate` says that the deploy offers
 * its own code update right after, which the way out then names too.
 */
export function strandedReport (
  stranded: readonly StrandedCheck[], project: Project, { codeUpdate = false }: { codeUpdate?: boolean } = {},
): { title: string, checks: string[], fix: string } {
  const count = stranded.length === 1 ? '1 check' : `${stranded.length} checks`
  return {
    title: `Removing the private locations that are not in the code would leave ${count} with no location.`,
    checks: stranded.map(check => `${strandedCheckName(check, project)} would lose `
      + [
        ...check.privateLocations.length > 0 ? [locationList(check.privateLocations)] : [],
        ...check.group !== undefined && check.group.privateLocations.length > 0
          ? [`${locationList(check.group.privateLocations)} of its group ${check.group.logicalId}`]
          : [],
      ].join(', and ')),
    fix: 'A check with no location would run from Checkly\'s default public location, so Checkly refuses such a '
      + 'deploy. To keep the private locations, run `npx checkly pull`, which adds them to your code'
      + `${codeUpdate ? ', or update your code below' : ''}. Or give each check a location in your code.`,
  }
}

/** `private location 'a'`, `private locations 'a', 'b'`. */
function locationList (locations: readonly string[]): string {
  return `${locations.length === 1 ? 'private location' : 'private locations'} `
    + locations.map(location => `'${printableName(location)}'`).join(', ')
}

/**
 * A stranded check by its construct and logical id, or by its name and id
 * when the code does not declare it (a member of one of the project's groups,
 * which may be bound to the project without being deployed from it).
 */
function strandedCheckName (check: StrandedCheck, project: Project): string {
  const pretty = PRETTY_RESOURCE_TYPES[check.type] ?? check.type
  if (check.logicalId !== undefined) {
    const construct = project.data[check.type as keyof ProjectData]?.[check.logicalId]
    return `${construct?.constructor.name ?? pretty} ${check.logicalId}`
  }
  const name = printableName(check.name)
  const id = check.physicalId !== undefined ? `${check.physicalId}, ` : ''
  return `${pretty}${name !== '' ? ` "${name}"` : ''} (${id}not in your code)`
}

/** {@link formatPreview}, with the kinds of the relations the deploy keeps. */
export function renderPreview (input: PreviewOutputInput): PreviewOutput {
  const {
    heading, diff, done = false, project, verbose = false, rendering, planToken, stranded = [],
    hint: hinted = true,
  } = input

  const updating: Listed[] = []
  const creating: Listed[] = []
  const deleting: Listed[] = []
  const detaching: Listed[] = []
  const pruning: Listed[] = []
  // Checks and groups whose only change is the relations the deploy prunes:
  // listed, with their diff, so that the relations show in the construct
  // they are removed from.
  const pruneOwners: Listed[] = []
  const unmanaged: Listed[] = []
  // Written only to set a baseline: compared with what is live, for want of
  // an earlier planned deploy, and found the same. Listed with their own
  // marker and count, so that the overview does not announce updates the
  // reader then looks for a diff of in vain.
  const baselining: Listed[] = []
  // References the code no longer declares: the deploy drops the reference
  // only, so they are listed apart from the resources it deletes.
  const unreferencing: Listed[] = []
  let unchanged = 0
  for (const change of diff) {
    const { type, logicalId, physicalId, action, changes } = change
    if (isRemovedReference(change)) {
      unreferencing.push({ resourceType: type, logicalId, physicalId })
      continue
    }
    if (NON_REPORTED_TYPES.some(t => t === type)) {
      // A relation the project manages is reported as part of the check or
      // group it belongs to, since users do not declare these directly. One
      // the project does NOT manage is only ever reported when the deploy
      // prunes it, and that is worth its own line.
      if (isPrunedRelation(change)) {
        // The relation's own id says nothing to the user; the check or group
        // it hangs off is what tells them what the prune touches.
        const owner = change.foldedInto
        pruning.push({
          resourceType: type,
          logicalId,
          owner: owner ? `${PRETTY_RESOURCE_TYPES[owner.type] ?? owner.type} ${owner.logicalId}` : undefined,
          ownerKey: owner ? `${owner.type}:${owner.logicalId}` : undefined,
          physicalId,
        })
      }
      continue
    }
    // Relations the project does not manage are reported on their owning
    // check or group whether or not they would be deleted. Those the deploy
    // keeps, the `!` row names; those it prunes (the plan holds an entry of
    // their own for them, see `prunedOn`) are listed as removed, so a check
    // can have both.
    // A type this CLI version does not know (a newer CLI deployed it) has no
    // slot in the project. Such an entry has no construct, and a created or
    // updated one is dropped from the overview below rather than crashing it.
    const construct = project.data[type as keyof ProjectData]?.[logicalId]
    const pruned = prunedOn(change, diff)
    const keeps = (withUnmanagedChanges(change, diff, false).changes?.length ?? 0) > 0
    if (onlyUnmanagedChanges(change) && keeps) {
      unmanaged.push({ resourceType: type, logicalId, physicalId, construct })
    }
    if (writtenForBaseline(change)) {
      // Written whatever was found, so it has a row of its own beside any
      // `!` row, as a baseline rather than as an update.
      baselining.push({ resourceType: type, logicalId, physicalId, construct })
    } else if (onlyUnmanagedChanges(change)) {
      // Never an update: what the deploy deletes, if anything, is the
      // relation, not the check or group it hangs off. With the deployed
      // state to render it from, a check or group that loses such relations
      // is listed for its diff, which shows them removed.
      if (pruned.size > 0 && construct !== undefined) {
        pruneOwners.push({ resourceType: type, logicalId, physicalId, construct, keeps })
      }
      continue
    } else if (action === ResourceDeployStatus.UPDATE) {
      updating.push({ resourceType: type, logicalId, physicalId, construct })
    } else if (action === ResourceDeployStatus.UNCHANGED) {
      // A resource whose own properties agree with the account can still have
      // changed alert channels or private locations, which are reported on it
      // rather than as resources of their own; only an entry with nothing at
      // all to report counts as unchanged.
      if ((changes?.length ?? 0) > 0) {
        updating.push({ resourceType: type, logicalId, physicalId, construct })
      } else {
        unchanged++
      }
    } else if (action === ResourceDeployStatus.CREATE) {
      creating.push({ resourceType: type, logicalId, physicalId, construct })
    } else if (action === ResourceDeployStatus.DELETE) {
      // Since the resource is being deleted, the construct isn't in the project.
      deleting.push({ resourceType: type, logicalId })
    } else if (
      action === ResourceDeployStatus.DETACH
      || action === ResourceDeployStatus.DETACHED
    ) {
      // Removed from code but kept in the account, so the construct is not in
      // the project any more.
      detaching.push({ resourceType: type, logicalId })
    }
  }

  // testOnly checks weren't sent to the BE and won't be in the plan.
  // We load them from the `project` instead.
  const skipping: Listed[] = project
    .getTestOnlyConstructs().map(construct => ({
      logicalId: construct.logicalId,
      resourceType: construct.type,
      construct,
    }))
    // A check that already exists in Checkly and just gained `testOnly: true`
    // is both deleted and skipped; it is shown once, as deleted.
    .filter(skip =>
      !deleting.find(
        deletion => deletion.logicalId === skip.logicalId && deletion.resourceType === skip.resourceType,
      ),
    )

  // Resources without constructs are created dynamically on the fly (a
  // non-member private location) and have nothing to show.
  const sortedCreating = creating.filter(({ construct }) => Boolean(construct)).sort(compareEntries)
  const sortedUpdating = updating.filter(({ construct }) => Boolean(construct)).sort(compareEntries)
  const sortedBaselining = baselining.filter(({ construct }) => Boolean(construct)).sort(compareEntries)
  const sortedDeleting = deleting.sort(compareEntries)
  const sortedDetaching = detaching.sort(compareEntries)
  const sortedUnreferencing = unreferencing.sort(compareEntries)
  // Reading the variable names parses source files, so they are read once,
  // and only for what needs them: a diff to render, or a relation to name.
  // Without the rendering the deploy did not plan in full, so the relations
  // are named without them.
  const sources = new SourceIndex()
  let variableNames: VariableNames | undefined
  const namesOf = (): VariableNames => variableNames ??= constructVariableNames(project, undefined, sources)
  // The names Checkly gives the alert channels and private locations
  // referenced by id, from the plan's auxiliary resources.
  const relationNames: RelationNames = auxiliaryRelationNames(rendering?.auxiliary)

  // The construct diff of a resource listed for one, rendered once: what the
  // overview leaves out depends on what the diff shows. Undefined without
  // the plan entry's deployed state, which the diff is rendered from.
  const rendered = new Map<string, RenderedLine[] | undefined>()
  // A listing's entry in the plan the diffs are rendered from.
  const plannedOf = ({ resourceType, logicalId }: Listed): DiffEntry | undefined =>
    rendering?.plan.find(entry => entry.type === resourceType && entry.logicalId === logicalId)
  let ids: ReturnType<typeof physicalIdsFromPlan> | undefined
  const diffOf = (listed: Listed): RenderedLine[] | undefined => {
    const { resourceType, logicalId } = listed
    const key = `${resourceType}:${logicalId}`
    if (rendered.has(key)) {
      return rendered.get(key)
    }
    let lines: RenderedLine[] | undefined
    // The entry to render is the plan's, whether this listing is the plan
    // itself or the deploy that carried it out.
    const planned = plannedOf(listed)
    // The API attaches the deployed state only where the renderer needs it
    // for a diff; an entry that changed by cause alone (a code bundle, a
    // Playwright version, snapshots) comes without it and is rendered as
    // its one-line notice. Any other entry without it (a plan asked for
    // without the state, a type the API could not read) would render as a
    // bare listing, so it keeps its overview row alone.
    if (rendering !== undefined && planned !== undefined
      && (planned.before !== undefined || changedByCauseAlone(planned))) {
      ids ??= physicalIdsFromPlan(rendering.plan, rendering.local)
      lines = renderResourceDiff({
        entry: planned,
        local: rendering.local.find(resource => resource.type === resourceType && resource.logicalId === logicalId),
        localResources: rendering.local,
        diff: rendering.plan,
        project,
        ids,
        variableNames: namesOf(),
        spelledOut: sources.spelledOut(listed.construct),
        auxiliary: rendering.auxiliary,
      })
    }
    rendered.set(key, lines)
    return lines
  }
  const entryOf = ({ resourceType, logicalId }: Listed): DiffEntry | undefined =>
    diff.find(entry => entry.type === resourceType && entry.logicalId === logicalId)
  // The types of the relations a resource's diff shows as kept: the deployed
  // rows its code does not declare, which `renderResourceDiff` renders on
  // `!` lines. The plan need not report them as unmanaged (it holds back
  // while a relation's target cannot be named), so they are read here, as the
  // diff reads them.
  const keptRelationTypes = (listed: Listed): string[] => {
    const planned = plannedOf(listed)
    if (rendering === undefined || planned === undefined || !showsKept(listed)) {
      return []
    }
    ids ??= physicalIdsFromPlan(rendering.plan, rendering.local)
    const { local, plan } = rendering
    return relationResourcesForAfter({ ids, local, entry: planned, diff: plan })
      .filter(isDeployedRelation)
      .map(({ type }) => type)
  }
  // What the relations the project does not manage of these resources that
  // the deploy keeps are, and what those it prunes are.
  const keptKindsOf = (listed: Listed[]): string => unmanagedRelationKinds(
    listed.flatMap(one => entryOf(one) ?? []).map(entry => withUnmanagedChanges(entry, diff, false)),
    listed.flatMap(keptRelationTypes),
  )
  // What the relations the deploy prunes of these resources are, each kind
  // with why it goes: a private location the code does not declare is removed
  // whatever the flags, an alert channel subscription by
  // --prune-unmanaged-relations.
  const prunedKindsOf = (listed: Listed[]): string => {
    const lists = new Set(listed.flatMap(({ resourceType: type, logicalId }) =>
      [...prunedOn({ type, logicalId }, diff)]))
    return PRUNED_KINDS.filter(([list]) => lists.has(list)).map(([, kind]) => kind).join(' and ')
  }
  // A verb agreeing with a count, in the past tense once the deploy is done.
  const verb = (count: number, present: string, plural: string, past: string) =>
    done ? past : count === 1 ? present : plural
  const removesLines = (listed: Listed): boolean => diffOf(listed)?.some(line => sideOf(line) === 'remove') ?? false
  // Whether a resource's diff points out the relations the deploy keeps that
  // the code does not declare (see `diffSides`).
  const showsKept = (listed: Listed): boolean =>
    listed.construct !== undefined && (diffOf(listed)?.some(line => kindOf(line) === 'kept') ?? false)

  // A check or group whose only change is the pruned relations is listed
  // only when its diff shows them removed; otherwise their rows say it.
  const sortedPruneOwners = pruneOwners.filter(removesLines).sort(compareEntries)
  // A pruned relation shows in the diff of its check or group when that
  // diff removes something and the relation is among the deployed rows the
  // diff renders (a subscription switched off never is), so it needs no row
  // of its own there; it is still counted as pruned.
  const shownInDiff = ({ resourceType, physicalId, ownerKey }: Listed): boolean => {
    const owner = [...sortedUpdating, ...sortedPruneOwners]
      .find(({ resourceType: type, logicalId }) => `${type}:${logicalId}` === ownerKey)
    const before = owner !== undefined
      ? rendering?.plan.find(entry => entry.type === owner.resourceType && entry.logicalId === owner.logicalId)?.before
      : undefined
    if (owner === undefined || before === undefined || physicalId === undefined || !removesLines(owner)) {
      return false
    }
    return relationResourcesFromBefore(owner.resourceType, before)
      .some(row => row.type === resourceType && String((row.payload as { id?: unknown }).id) === String(physicalId))
  }
  const sortedPruning = pruning.sort(compareEntries)
  const prunedRows = sortedPruning.filter(listed => !shownInDiff(listed))
  // A check or group listed for its diff, which loses some relations and
  // keeps others, is listed once: the diff marks the kept ones `!`, and its
  // row says it keeps them, in place of a `!` row of its own.
  const keyOf = ({ resourceType, logicalId }: Listed) => `${resourceType}:${logicalId}`
  const keepingPruneOwners = sortedPruneOwners.filter(({ keeps }) => keeps === true)
  const listedForDiff = new Set(keepingPruneOwners.map(keyOf))
  const sortedUnmanaged = unmanaged.filter(listed => !listedForDiff.has(keyOf(listed))).sort(compareEntries)

  if (!sortedCreating.length && !sortedDeleting.length && !sortedDetaching.length && !sortedUnreferencing.length
    && !sortedUpdating.length && !sortedBaselining.length && !sortedPruning.length && !sortedUnmanaged.length
    && !unchanged && !skipping.length) {
    return {
      text: '\nNo checks were detected. More information on how to set up a Checkly CLI project is available at '
        + 'https://checklyhq.com/docs/cli/.\n',
    }
  }

  const sourceFileOf = ({ resourceType, logicalId, construct }: Listed): string | undefined => {
    const local = rendering?.local.find(resource => resource.type === resourceType && resource.logicalId === logicalId)
    const planned = diff.find(entry => entry.type === resourceType && entry.logicalId === logicalId)
    // The plan names the file relative to the git repository, so outside one
    // it is named as `checkly pull` names it, relative to the working directory.
    const declaredIn = construct?.checkFileAbsolutePath
    return local?.sourceFile ?? planned?.sourceFile
      ?? (declaredIn !== undefined ? pathToPosix(path.relative(process.cwd(), declaredIn)) : undefined)
  }
  const subLines = ({ physicalId, construct }: Listed): string[] => {
    if (!verbose) {
      return []
    }
    const lines: string[] = []
    if (construct?.name) {
      lines.push(chalk.dim(`name: ${construct.name}`))
    }
    if (physicalId) {
      lines.push(chalk.dim(`id: ${physicalId}`))
    }
    return lines
  }
  // The keys of the references the deploy sends, for an API that does not
  // flag a reference's entry itself.
  const references = referenceKeys(rendering?.local ?? [])
  // An alert channel reference goes by its `fromId()` and the name Checkly
  // gives the channel; a private location `fromId()` reference by its slug,
  // as the code can spell it, when Checkly gives one; any other is listed as is.
  const referenceCells = (listed: Listed): Pick<Row, 'idCell' | 'target'> => {
    const entry = entryOf(listed)
    const referenced = listed.construct?.member === false || (entry !== undefined && isReference(entry, references))
    const reference = referenced
      ? fromIdOf({ type: listed.resourceType, logicalId: listed.logicalId, physicalId: listed.physicalId },
          relationNames, listed.construct?.physicalId)
      : undefined
    if (reference === undefined) {
      return {}
    }
    if (reference.fromId && reference.slug !== undefined) {
      return {
        idCell: `${chalk.dim('\'')}${chalk.bold(reference.slug)}${chalk.dim('\'')}`,
        ...reference.name !== undefined ? { target: chalk.dim(`→ ${reference.name}`) } : {},
      }
    }
    const name = describedName(reference)
    return {
      ...reference.fromId
        ? { idCell: `${chalk.dim('fromId(')}${chalk.bold(fromIdArgument(reference, { short: true }))}${chalk.dim(')')}` }
        : {},
      ...name !== undefined ? { target: chalk.dim(`→ ${name}`) } : {},
    }
  }
  const withConstruct = (marker: string, listed: Listed): Row => ({
    marker,
    type: listed.construct.constructor.name,
    logicalId: listed.logicalId,
    ...referenceCells(listed),
    detail: chalk.dim(sourceFileOf(listed) ?? ''),
    sub: subLines(listed),
  })
  // A resource that keeps relations added in Checkly: its file, as every
  // row of a construct of the code names it, then what it keeps.
  const keepsDetail = (listed: Listed): string => {
    const file = sourceFileOf(listed)
    const keeps = chalk.yellow(`keeps ${keptKindsOf([listed])} added in Checkly`)
    return file !== undefined ? `${chalk.dim(file)}  ${keeps}` : keeps
  }
  // Named by its construct's class when the code declares it (a `!` row),
  // as the other rows and the diff headers name it; by its type otherwise.
  const withNote = (marker: string, listed: Listed, note: string): Row => ({
    marker,
    type: listed.construct?.constructor.name ?? PRETTY_RESOURCE_TYPES[listed.resourceType] ?? listed.resourceType,
    logicalId: listed.logicalId,
    detail: note,
    sub: [],
  })

  // The relations the project does not manage that an entry reports and the
  // deploy keeps, one line each, as the code would spell them. One the deploy
  // prunes has a `-` row of its own, or shows removed in the diff, instead.
  // A relation the entry's diff points out on kept lines needs no line of its
  // own. One switched off never shows in a diff, so it keeps its line, as
  // does one the diff happens to show as added: the line of the overview is
  // then the only one that says the deploy keeps it. (The diff may spell a
  // construct by another name than the overview, so a relation is matched
  // on the added lines, where it is the exception, not on the kept ones.)
  const relationLines = (listed: Listed): string[] => {
    const entry = entryOf(listed)
    if (entry === undefined) {
      return []
    }
    const pruned = prunedOn(entry, diff)
    const inDiff = showsKept(listed)
    const added = inDiff ? (diffOf(listed) ?? []).filter(line => kindOf(line) === 'add').map(textOf) : []
    const onAddedLine = (spelling: string) => {
      const element = new RegExp(`(^|[\\s[,])${escapeRegExp(spelling)}($|[\\s,\\]])`)
      return added.some(text => element.test(text))
    }
    const relations = unmanagedRelations(entry, {
      project,
      diff: rendering !== undefined ? [...diff, ...rendering.plan] : diff,
      variableNames: rendering !== undefined ? namesOf() : undefined,
      names: relationNames,
    }).filter(({ list, switchedOff, spelling }) =>
      !pruned.has(list) && (!inDiff || switchedOff || onAddedLine(spelling)))
    // Named after the element as `checkly pull` writes it into the code.
    return relations.map(({ list, spelling, switchedOff, name }) =>
      `${chalk.dim(`${list}:`)} ${spelling}${switchedOff ? chalk.dim(' (switched off)') : ''}`
      + (name !== undefined ? chalk.dim(` // ${name}`) : ''))
  }
  let namesUnmanaged = false
  const withRelations = (row: Row, lines: string[], prefix: string): Row => {
    namesUnmanaged ||= lines.length > 0
    return { ...row, sub: [...row.sub, ...lines.map(line => `${prefix}${line}`)] }
  }

  // The construct diff of each resource listed for one, under a header with
  // its marker, after a line that says what the diffs hold and one legend for
  // them all, as `checkly pull` prints its code diffs. A resource listed only
  // for the relations the deploy keeps (`keep`) is no update: its header has
  // the `!` of its row in the overview. One listed for the relations the
  // deploy prunes (`prune`) is marked as changed, and the line above the
  // diffs says what it loses.
  const diffBlocks = (listedBlocks: Array<{ listed: Listed, role: 'update' | 'prune' | 'keep' }>): string[] => {
    const blocks = listedBlocks
      .map(block => ({ ...block, lines: diffOf(block.listed) ?? [] }))
      .filter(({ lines }) => lines.length > 0)
    if (blocks.length === 0) {
      return []
    }
    const all = blocks.flatMap(({ lines }) => lines)
    // Counted as the totals count them: every update, with a diff or not, and
    // a resource once, so an update that also keeps relations is an update.
    const keeping = blocks.filter(({ role }) => role === 'keep').map(({ listed }) => listed)
    const pruned = blocks.filter(({ role }) => role === 'prune').map(({ listed }) => listed)
    const updates = listedBlocks.filter(({ role }) => role === 'update').length
    // Updates, and resources that lose relations, whose diffs show kept
    // lines too: said with their count, so that the line names every kind of
    // line the diffs below hold. All of them: "1 resource to update, keeping
    // …"; some: "2 resources to update (1 keeping …)", which reads as part of
    // that count.
    const keepingToo = (role: 'update' | 'prune', count: number): string => {
      const keepingToo = blocks.filter(block => block.role === role && showsKept(block.listed))
        .map(({ listed }) => listed)
      const keepingWhat = `keeping ${keptKindsOf(keepingToo)} added in Checkly`
      return keepingToo.length === 0
        ? ''
        : keepingToo.length === count ? `, ${keepingWhat}` : ` (${keepingToo.length} ${keepingWhat})`
    }
    // Counts of resources, the first spelled out with its noun: "1 resource
    // to update, 1 keeps …".
    const summary = ([
      [updates, `${done ? 'updated' : 'to update'}${keepingToo('update', updates)}`],
      [pruned.length,
        `${verb(pruned.length, 'loses', 'lose', 'lost')} ${prunedKindsOf(pruned)}${keepingToo('prune', pruned.length)}`],
      [keeping.length, `${verb(keeping.length, 'keeps', 'keep', 'kept')} ${keptKindsOf(keeping)} added in Checkly`],
    ] as const)
      .filter(([count]) => count > 0)
      .map(([count, what], index) => `${index === 0 ? resources(count) : count} ${what}`)
      .join(', ')
    // The legend explains the `-`, `+` and `!` lines, a line for each kind
    // printed: a resource reported by notes alone has none.
    const legend = diffLegend(done, {
      sides: all.some(line => sideOf(line) !== undefined),
      kept: all.some(line => kindOf(line) === 'kept'),
    })
    const output: string[] = [summary, ...legend, '']
    for (const { listed, role, lines } of blocks) {
      const { logicalId } = listed
      const file = sourceFileOf(listed)
      output.push(
        `${role === 'keep' ? MARKER.warn : MARKER.update} ${chalk.bold(listed.construct.constructor.name)} ${chalk.bold(logicalId)}`
        + (file !== undefined ? `  ${chalk.dim(file)}` : ''),
      )
      // A hunk boundary is shown as the gap between two hunks of the same
      // diff, so the first hunk of the construct diff, and the first of a
      // nested text diff (which follows the note naming its property), get
      // none.
      let previous: RenderedLine | undefined
      for (const line of lines) {
        const hunk = line.kind === 'hunk' || (line.kind === 'nested' && line.line.kind === 'hunk')
        const sameDiff = previous !== undefined
          && (line.kind === 'nested' ? previous.kind === 'nested' : previous.kind !== 'note' && previous.kind !== 'reason')
        previous = line
        if (hunk && !sameDiff) {
          continue
        }
        output.push(`  ${styled(line)}`.trimEnd())
      }
      output.push('')
    }
    return output
  }

  const rows: Row[] = [
    ...sortedCreating.map(listed => withConstruct(MARKER.create, listed)),
    // An update can carry relations the project does not manage as well,
    // marked as the `!` row's are.
    ...sortedUpdating.map(listed => withRelations(
      withConstruct(MARKER.update, listed), relationLines(listed), `${MARKER.warn} `,
    )),
    ...sortedDeleting.map(listed => withNote(MARKER.delete, listed, chalk.red('permanently deleted, run history lost'))),
    ...sortedDetaching.map(listed => withNote(
      MARKER.detach, listed, chalk.yellow('kept in your Checkly account, now managed from the Checkly web app'),
    )),
    ...sortedUnreferencing.map(listed => ({
      // Named as the code named it: by the class of the reference construct.
      ...withNote(
        MARKER.detach, listed, chalk.yellow(removedReferenceNote(listed.resourceType, PRETTY_RESOURCE_TYPES)),
      ),
      type: `${PRETTY_RESOURCE_TYPES[listed.resourceType] ?? listed.resourceType}Ref`,
      ...referenceCells(listed),
    })),
    // One that keeps relations too says so, and names those its diff does not
    // show, as an update does.
    ...sortedPruneOwners.map(listed => {
      const row = withConstruct(MARKER.update, listed)
      if (listed.keeps !== true) {
        return row
      }
      return withRelations({ ...row, detail: keepsDetail(listed) }, relationLines(listed), `${MARKER.warn} `)
    }),
    ...prunedRows.map(listed => withNote(
      MARKER.prune, listed,
      chalk.red(`${relationNoun(listed.resourceType)}${listed.owner ? ` on ${listed.owner}` : ''} `
        // Removed whatever the flags; a subscription only under the flag.
        + (RELATION_LISTS[listed.resourceType] === 'privateLocations'
          ? 'not in the code, removed by this deploy'
          : 'not managed by this project, deleted by --prune-unmanaged-relations')),
    )),
    // After what the deploy changes, so that the eye lands on that first.
    ...sortedBaselining.map(listed => withConstruct(MARKER.baseline, listed)),
    ...sortedUnmanaged.map(listed => withRelations(
      withNote(MARKER.warn, listed, keepsDetail(listed)),
      relationLines(listed),
      `${MARKER.warn} `,
    )),
    ...skipping.sort(compareEntries).map(listed => ({
      ...withConstruct(MARKER.skip, listed),
      detail: chalk.dim('skipped (testOnly)'),
    })),
  ]

  // A plan that gives the deploy nothing to write is said in one sentence
  // rather than as an overview of nothing. The rows that inform without
  // announcing a write (relations the project does not manage, testOnly
  // checks) are still listed above it. Decided by the rule that decides
  // whether the deploy asks for confirmation, so the two cannot disagree.
  const nothingToApply = !done
    && planHasNoChanges(diff, { prettyTypes: PRETTY_RESOURCE_TYPES, foldedTypes: NON_REPORTED_TYPES })

  const output: string[] = []
  if (heading !== undefined && (!nothingToApply || rows.length > 0)) {
    const { title, projectName, accountName } = heading
    const account = accountName !== undefined ? ` ${chalk.dim('→')} account ${chalk.bold(accountName)}` : ''
    output.push(`${chalk.bold(title)} ${chalk.dim('·')} ${projectName}${account}`)
    output.push('')
  }

  const typeWidth = Math.max(0, ...rows.map(row => visWidth(row.type)))
  const idCell = (row: Row): string => row.idCell ?? chalk.bold(row.logicalId)
  const idWidth = Math.max(0, ...rows.map(row => visWidth(idCell(row))))
  // The names of references, in a column of their own when any row has one.
  const targetWidth = Math.max(0, ...rows.map(row => visWidth(row.target ?? '')))
  for (const row of rows) {
    const type = padColumn(row.type, typeWidth)
    const logicalId = padColumn(idCell(row), idWidth)
    const target = targetWidth > 0 ? `${padColumn(row.target ?? '', targetWidth)}  ` : ''
    output.push(`  ${row.marker} ${type}  ${logicalId}  ${target}${row.detail}`.trimEnd())
    for (const line of row.sub) {
      output.push(`      ${line}`)
    }
  }
  // Said once for every row that names such a relation; the `!` row alone
  // says so when no relation could be named, and an update's diff when it
  // shows them. Only the relations the deploy keeps: those it prunes have
  // rows of their own, or show removed in a diff.
  // Printed after the diffs when one shows them, so that it follows the
  // `!` lines it is about; otherwise after the rows.
  // A plan with nothing to apply prints the diffs of the `!` rows alone.
  const keptInDiff = (!nothingToApply && [...sortedUpdating, ...keepingPruneOwners].some(showsKept))
    || sortedUnmanaged.some(showsKept)
  const namesAny = keptInDiff || sortedUnmanaged.length > 0 || keepingPruneOwners.length > 0 || namesUnmanaged
  // The kinds of every relation the rows and diffs name: the `!` rows', the
  // updates' and those of the resources that lose others.
  const keptKinds = namesAny ? keptKindsOf([...sortedUnmanaged, ...sortedUpdating, ...keepingPruneOwners]) : undefined
  const hint = keptKinds !== undefined && hinted ? [chalk.dim(unmanagedHint(keptKinds)), ''] : []
  const hintAfterRows = keptInDiff ? [] : hint
  const hintAfterDiffs = keptInDiff ? hint : []
  if (nothingToApply) {
    if (rows.length > 0) {
      output.push('')
    }
    output.push(...hintAfterRows)
    output.push(...diffBlocks(sortedUnmanaged.filter(showsKept).map(listed => ({ listed, role: 'keep' as const }))))
    output.push(...hintAfterDiffs)
    // A resource with relations the project does not manage differs from
    // the code by those relations, so it is not counted as matching it, and
    // the ones that do are "the other" resources rather than "all".
    const matching = unchanged
    const others = sortedUnmanaged.length > 0
    const where = heading?.accountName !== undefined ? ` in account "${heading.accountName}"` : ''
    const matches = matching === 1
      ? ` The ${others ? 'other resource' : '1 resource'}${where} matches your code.`
      : matching > 1 ? ` ${others ? 'The other' : 'All'} ${matching} resources${where} match your code.` : ''
    output.push(`${chalk.bold('No changes.')}${matches}`)
    // No totals and no plan token: there is no plan to pin.
    output.push('')
    return { text: output.join('\n'), keptKinds }
  }
  if (unchanged) {
    output.push(`    ${chalk.dim(`${unchanged} unchanged`)}`)
  }
  output.push('')
  if (sortedBaselining.length > 0) {
    output.push(`${MARKER.baseline} ${chalk.dim(baselineNote(sortedBaselining.length, done))}`, '')
  }
  output.push(...hintAfterRows)

  output.push(...diffBlocks([
    ...sortedUpdating.map(listed => ({ listed, role: 'update' as const })),
    ...sortedPruneOwners.map(listed => ({ listed, role: 'prune' as const })),
    ...sortedUnmanaged.filter(showsKept).map(listed => ({ listed, role: 'keep' as const })),
  ]))
  output.push(...hintAfterDiffs)

  const keepingListed = [...sortedUnmanaged, ...keepingPruneOwners]
  const keepingCount = keepingListed.length
  // Pruned relations are counted by kind; a private location assignment of a
  // check and one of a group are the same kind.
  const prunedByKind = new Map<string, number>()
  for (const { resourceType } of sortedPruning) {
    const noun = relationNoun(resourceType)
    prunedByKind.set(noun, (prunedByKind.get(noun) ?? 0) + 1)
  }
  const counted = (count: number, text: string, colour: (s: string) => string): string[] =>
    count > 0 ? [colour(`${count} ${text}`)] : []
  output.push([
    ...counted(sortedCreating.length, done ? 'created' : 'to create', chalk.green),
    ...counted(sortedUpdating.length, done ? 'updated' : 'to update', chalk.yellow),
    ...counted(sortedDeleting.length, done ? 'deleted' : 'to delete', chalk.red),
    ...counted(sortedBaselining.length, done ? 'set a baseline' : 'to set a baseline', chalk.dim),
    ...counted(sortedDetaching.length, 'kept in your account', chalk.yellow),
    ...counted(
      sortedUnreferencing.length,
      `${sortedUnreferencing.length === 1 ? 'reference' : 'references'} ${done ? 'removed' : 'to remove'}`,
      chalk.yellow,
    ),
    ...[...prunedByKind].flatMap(([noun, count]) => counted(count, `${noun}${count === 1 ? '' : 's'} pruned`, chalk.red)),
    ...counted(skipping.length, 'skipped (testOnly)', chalk.dim),
    // The `!` rows, and the resources that lose some relations and keep
    // others: the totals count each resource once, so an update that keeps
    // relations is counted as an update, and the line above the diffs is the
    // one that says it keeps them.
    ...counted(
      keepingCount,
      `${verb(keepingCount, 'keeps', 'keep', 'kept')} ${keptKindsOf(keepingListed)} added in Checkly`,
      chalk.yellow,
    ),
    chalk.dim(`${unchanged} unchanged`),
  ].join(', '))
  if (stranded.length > 0) {
    // Checkly would refuse the deploy, so no command to deploy it is offered.
    const { title, checks, fix } = strandedReport(stranded, project)
    output.push('', chalk.red.bold(title), ...checks.map(line => `  ${MARKER.delete} ${line}`), fix)
  } else if (planToken !== undefined) {
    output.push(`${chalk.dim('Deploy exactly this plan:')} checkly deploy --plan-token ${planToken}`)
  }
  // A blank line closes the plan, whatever follows it.
  output.push('')
  return { text: output.join('\n'), keptKinds }
}

/**
 * What the `=` rows are. Checkly compares a resource with the state its last
 * planned deploy left; one without such a state (the project's first plan,
 * the first after a deploy with `--no-plan`, a resource added with `checkly
 * import`) is compared with what is live instead and written whatever that
 * finds, so that the next plan has a baseline. The note names no cause: the
 * plan does not say which of these it was, and a sentence about "the first
 * plan" would be wrong for the others.
 */
function baselineNote (count: number, done: boolean): string {
  const one = count === 1
  const showed = done ? 'showed' : one ? 'shows' : 'show'
  const live = done ? 'was' : 'is'
  const written = done ? (one ? 'was' : 'were') : (one ? 'is' : 'are')
  return `${resources(count)} ${showed} no difference from what ${live} live and ${written} written once to set `
    + 'the baseline later deploys compare with.'
}

/**
 * What the lines of the construct diffs are, printed once above them: a
 * `-` line is the account's value, which the deploy replaces or,
 * when no `+` line follows, removes; a `+` line is the code's value, which
 * the deploy adds or, when a `-` line precedes it, changes to; a `!` line is
 * what Checkly has that the code does not declare (an alert channel
 * subscription or private location assignment added there), which the
 * deploy keeps. Once the deploy is
 * done the code's value is the live one, and the legend says so. Each line
 * is printed only when a diff holds its kind.
 */
function diffLegend (done: boolean, shows: { sides: boolean, kept: boolean }): string[] {
  const sides: Array<[string, string, string]> = done
    ? [[MARKER.delete, 'was live in Checkly', 'replaced or removed by the deploy'],
        [MARKER.create, 'now live in Checkly', 'added or changed by the deploy']]
    : [[MARKER.delete, 'live in Checkly', 'replaced or removed by this deploy'],
        [MARKER.create, 'in your code', 'added or changed by this deploy']]
  const kept: [string, string, string] = [MARKER.warn, 'in Checkly only', `not in your code, kept by ${done ? 'the' : 'this'} deploy`]
  const lines = [...shows.sides ? sides : [], ...shows.kept ? [kept] : []]
  const width = Math.max(...[...sides, kept].map(([, label]) => label.length))
  return lines.map(([marker, label, meaning]) => `  ${marker} ${chalk.dim(`${label.padEnd(width)}   ${meaning}`)}`)
}

/** A count of resources, as the line above the diffs reads it. */
function resources (count: number): string {
  return count === 1 ? '1 resource' : `${count} resources`
}

function escapeRegExp (text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The text of a rendered line, of the construct diff or of a nested text. */
function textOf (line: RenderedLine): string {
  return line.kind === 'nested' ? line.line.text : line.text
}

/** The kind of a rendered line, of the construct diff or of a nested text. */
function kindOf (line: RenderedLine): RenderedLine['kind'] {
  return line.kind === 'nested' ? line.line.kind : line.kind
}

/** The side of a diff a rendered line is on, of the construct or of a nested text; undefined for any other line. */
function sideOf (line: RenderedLine): 'add' | 'remove' | undefined {
  const kind = line.kind === 'nested' ? line.line.kind : line.kind
  return kind === 'add' || kind === 'remove' ? kind : undefined
}

/** One rendered line with its marker and colour; a nested line sits two columns further in. */
export function styled (line: RenderedLine): string {
  switch (line.kind) {
    case 'add':
      return chalk.green(`+ ${line.text}`)
    case 'remove':
      return chalk.red(`- ${line.text}`)
    case 'kept':
      return chalk.yellow(`! ${line.text}`)
    case 'context':
      return `  ${chalk.grey(line.text)}`
    case 'hunk':
      return `  ${GAP}`
    case 'note':
      return chalk.yellow(`~ ${line.text}`)
    case 'reason':
      return `  ${chalk.dim(line.text)}`
    case 'nested':
      return `  ${styled(line.line)}`
  }
}
