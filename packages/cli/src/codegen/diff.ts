import path from 'node:path'

import { validate as isUuid } from 'uuid'

import type { ResourceType } from '../constructs/construct-codegen.js'
import type { ConstructDeclaration } from '../constructs/internal/codegen/context.js'
import type {
  Context,
  PlaywrightConfigRelativeTo,
  ProjectDefaults,
  ReferencedNames,
  ReferencedResourceType,
} from '../constructs/internal/codegen/index.js'
import { playwrightCheckDirectory } from '../constructs/playwright-check-codegen.js'
import type { AuxiliaryResourceSync, DiffChange, DiffEntry } from '../rest/projects.js'
import { importVariableNames, type RenderedLine } from '../services/deploy-diff/construct-diff.js'
import type { DiffLine } from '../services/deploy-diff/diff-lines.js'
import { renderDriftDiff } from '../services/deploy-diff/drift.js'
import { idKey, movedRelationNotes } from '../services/deploy-diff/import-shape.js'
import {
  type GenerateFriend,
  type GenerateResource,
  type FriendBinding,
  constructDeclarationOf,
  projectFilesOf,
  registerFriendVariables,
  type SkippedFriendHandler,
  validFriends,
  registerValidAuxiliaryPrivateLocationSlugs,
  registerValidAuxiliaryStatusPages,
} from './generate.js'

/**
 * One property of the resource that changed since its last deploy, as a
 * deploy plan reports it.
 */
export interface GenerateDiffChange {
  /** An RFC 6901 pointer into the resource as the CLI sends it in a deploy. */
  path: string
  /**
   * The value the last deploy left; absent when the property did not exist.
   * A sensitive position is a `{ $masked: 'same' | 'changed' }` marker, a
   * long text or an aggregate a `{ $hash }`, a reference a `{ $ref: logicalId }`
   * or `{ $id: physicalId }`.
   */
  before?: unknown
  /** The value now, spelled like `before`; absent when the property no longer exists. */
  after?: unknown
  /** The reason for a change with no property behind it, such as a new code bundle. */
  cause?: string
  /** Set when a sensitive value moved. */
  secret?: true
  /** Accepted for compatibility with a deploy plan's changes; every change is taken as made in Checkly. */
  origin?: string
}

/** One rule of the resource type's redaction table, as a deploy plan reports it. */
export interface GenerateDiffRedaction {
  /** A JSON Pointer pattern into the resource, `*` standing for every list position. */
  path: string
  /** What the rule blanks to: a `value` is masked, an `object` becomes null. */
  kind: 'value' | 'object'
  /** The flag of the holding element that decides whether the rule applies. */
  when?: 'locked' | 'lockedOrSecret'
}

/** A resource a change or the deployed resource refers to by logical id. */
export interface GenerateDiffReference {
  /** A referenceable resource type, such as `check-group`. */
  type: string
  logicalId: string
  physicalId: string | number
  /** The resource's name, shown in a comment beside its `fromId()` reference. */
  name?: string
}

export interface GenerateDiffInput {
  /**
   * The resource as Checkly has it now, as an import plan carries it:
   * credentials masked, a check's or group's alert channel subscriptions
   * and private location assignments as rows on the payload. Its
   * `sourceFile` and `variable` decide, as in `generateConstructFiles`, how
   * both sides declare the construct (its variable, and the paths of its
   * scripts, stylesheet and Playwright config relative to the file it is
   * written to: the same paths `generateConstructFiles` writes for a call
   * that holds this resource alone among those with such files, since it
   * picks those paths across the resources of the call), and which friends
   * are declared in the same file and referred to without an import.
   */
  resource: GenerateResource
  /**
   * The resource as its last deploy left it, in the vocabulary of the
   * deploy payload (the pointers of `changes` address it): a reference as
   * `{ ref: logicalId }`, `{ $ref: logicalId }` or `{ $id: physicalId }`,
   * any value known only by its hash as `{ $hash }`, a set's elements in
   * any order. Every position that is sensitive at the deploy or now is
   * `{ $masked: 'same' }`, never a value or a hash: an element of a list
   * (a variable, a header) is judged by its flags on either side, so a
   * variable locked since the deploy is masked too. Where no change reaches,
   * the deployed side shows the current value whatever this holds; where
   * one does, this supplies what the change alone cannot, such as an object
   * removed since the deploy.
   */
  deployed: Record<string, unknown>
  /** What changed since the last deploy: the authority on where the two sides differ. */
  changes: GenerateDiffChange[]
  /**
   * The resource type's whole redaction table, applied to both sides: a
   * value a rule reaches is masked. A rule without a condition (a password,
   * a header value) leaves an empty value (`''`, `null` or absent) as it is,
   * since masking it would invent a credential, so a caller that blanks such
   * credentials itself blanks them to a non-empty placeholder, never to `''`.
   * A conditional rule (a locked or secret variable) masks whatever the value.
   */
  redactions: GenerateDiffRedaction[]
  /**
   * Every resource the changes or `deployed` refer to by logical id. A
   * changed set is shown from its deployed elements, unchanged ones
   * included, so their references must resolve too; a set whose deployed
   * elements hold a reference not given here is noted rather than shown.
   */
  references?: GenerateDiffReference[]
  /**
   * Account data the code refers to, as `GenerateChanges.auxiliary` takes
   * it: the private locations a check or group is assigned to
   * (`private-location`, with the payload `{ id, slugName }`), which both
   * sides then refer to by slug name, as `generateConstructFiles` does, and
   * the status pages a maintenance window links (`status-page`, with the
   * payload `{ id, name, version }`), which both sides refer to with
   * `fromId()` on the class of the page's version, named in a comment. Any
   * other type, and an entry `generateConstructFiles` would refuse, is
   * ignored and leaves the reference as `fromId()` (a status page's on
   * `StatusPageV3`).
   */
  auxiliary?: AuxiliaryResourceSync[]
  /**
   * The resources of the project the code may refer to, with the variable
   * each is bound to, as `GenerateChanges.friends` takes them: both sides
   * refer to one by its variable as `generateConstructFiles` would, given
   * `resource.sourceFile`, so list every resource either side refers to.
   * Without a usable `resource.sourceFile`, none is used. A friend
   * `generateConstructFiles` would skip is skipped here too.
   */
  friends?: GenerateFriend[]
  /**
   * For a check or check group, the alert channels its last deploy left it
   * subscribed to. Given, the deployed side subscribes to these channels and
   * the current side to those of the payload's activated
   * `alertChannelSubscriptions`, each written as `generateConstructFiles`
   * writes a subscription: by a friend's variable (see `friends`), else as
   * `AlertChannel.fromId()` named in a comment from `references` or
   * `referencedNames`. A difference between the two sets is drawn even when
   * `changes` is empty. Absent, or for any other resource type, both sides
   * subscribe to the payload's channels, as before. An entry without a
   * usable id is ignored, and a channel listed twice counts once.
   */
  deployedAlertChannelSubscriptions?: { alertChannelId: number | string }[]
  /**
   * For a check or check group, the private locations its last deploy left
   * it assigned to. Given, the deployed side is assigned to these locations
   * and the current side to those of the payload's
   * `privateLocationAssignments`, each written as `generateConstructFiles`
   * writes an assignment: by a friend's variable (see `friends`), else by
   * its slug name (see `auxiliary` and `declaredPrivateLocationSlugs`), else
   * as `PrivateLocation.fromId()` named in a comment from `references` or
   * `referencedNames`. A difference between the two sets is drawn even when
   * `changes` is empty. Absent, or for any other resource type, both sides
   * are assigned to the payload's locations, as before. An entry whose
   * `privateLocationId` is not a UUID is ignored, and an id listed twice,
   * spelled the same, counts once. Ids are matched exactly, so spell them as
   * the payload's rows do.
   */
  deployedPrivateLocationAssignments?: { privateLocationId: string }[]
}

export interface GenerateDiffOptions {
  /**
   * The check defaults of the project the code lives in. Absent, the
   * project's defaults are unknown and every property is written out, as
   * `generateConstructFiles` does, so both sides read like the code it
   * generates for the resource. Pass `{}` for a project without defaults.
   */
  projectDefaults?: ProjectDefaults
  /**
   * Names of the resources the code refers to by ID, keyed by resource type
   * and physical ID, shown in a comment beside each `fromId()` reference.
   * A name given here wins over a reference's `name`.
   */
  referencedNames?: ReferencedNames
  /**
   * As `GenerateOptions.declaredPrivateLocationSlugs`: an auxiliary private
   * location with one of these slugs is referred to with `fromId()` instead
   * of its slug.
   */
  declaredPrivateLocationSlugs?: ReadonlySet<string>
  /**
   * As `GenerateOptions.onSkippedFriend`: called for each friend of
   * `friends` that is skipped as invalid, with the reason, once per call
   * whatever the number of sides rendered.
   */
  onSkippedFriend?: SkippedFriendHandler
  /**
   * Lines of context around each change, in the construct diff and in the
   * text diff of a script. Defaults to 3; `Infinity` shows the whole construct.
   */
  context?: number
  /** The most lines either side may take before the changes are listed instead. Defaults to 1500. */
  maxLines?: number
}

/**
 * One line of the result. A `DiffLine` (`context`, `add`, `remove`, `hunk`)
 * is a line of the construct diff, a `hunk` starting each changed region; a
 * `note` states a fact in words (a change the diff cannot show, a secret
 * that moved, a listed change); a `reason` says why the listing stands in
 * for the diff; a `nested` line belongs to the text diff of a script or
 * other text kept in a file of its own, printed under its `note`.
 */
export type GenerateDiffLine =
  | GenerateDiffTextLine
  | Extract<RenderedLine, { kind: 'note' | 'reason' }>
  | { kind: 'nested', line: GenerateDiffTextLine }

/**
 * A line of a text diff, as a `GenerateDiffLine` or inside a `nested` one.
 * Never a `kept` line, which only the deploy preview prints.
 */
export type GenerateDiffTextLine = DiffLine & { kind: Exclude<DiffLine['kind'], 'kept'> }

const publicTextLine = (line: DiffLine): GenerateDiffTextLine =>
  line.kind === 'kept' ? { ...line, kind: 'context' } : { ...line, kind: line.kind }

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const pathOf = (change: unknown): string | undefined => {
  const path = (change as { path?: unknown } | null)?.path
  return typeof path === 'string' ? path : undefined
}

/** Only the documented fields of a change, every one taken as made in Checkly. */
function changeOf (change: GenerateDiffChange): DiffChange {
  const picked: DiffChange = { path: change.path, origin: 'remote' }
  if (change.before !== undefined) {
    picked.before = change.before
  }
  if (change.after !== undefined) {
    picked.after = change.after
  }
  if (typeof change.cause === 'string') {
    picked.cause = change.cause
  }
  if (change.secret === true) {
    picked.secret = true
  }
  return picked
}

/**
 * One directory for a suite's config path on both sides, from the suite as
 * it is now: that of the file its construct is written to, its `sourceFile`
 * or a file beside it (see `constructDeclarationOf`), else the generated one
 * (see `PlaywrightCheckCodegen`). Any other resource has no such path.
 */
function playwrightConfigRelativeTo (
  resource: GenerateResource | undefined,
  declaration: ConstructDeclaration,
): PlaywrightConfigRelativeTo {
  if (resource?.type !== 'check' || resource.payload?.checkType !== 'PLAYWRIGHT') {
    return 'generated-file'
  }
  if (declaration.file !== undefined) {
    return { directory: path.posix.dirname(declaration.file) }
  }
  try {
    return { directory: playwrightCheckDirectory(resource.payload) }
  } catch {
    // A payload without a name the file path can be made from fails the
    // rendering on its own, with its reason.
    return 'generated-file'
  }
}

/**
 * Registers the auxiliary private locations' slugs, the auxiliary status
 * pages' versions and names, and the friends' variables on the context of
 * each side, and how the project declares the resource's construct (see
 * `constructDeclarationOf`): the file friends are resolved from, its
 * variable and the paths of its files. One that `generateConstructFiles`
 * would refuse or skip is skipped, since a diff never throws.
 */
function registerOnSides (
  auxiliary: AuxiliaryResourceSync[] | undefined,
  friends: readonly FriendBinding[],
  declaration: ConstructDeclaration,
): (context: Context) => void {
  return context => {
    registerValidAuxiliaryPrivateLocationSlugs(context, auxiliary)
    registerValidAuxiliaryStatusPages(context, auxiliary)
    registerFriendVariables(context, friends)
    context.setDeclaration(declaration)
  }
}

/**
 * The ids of the deployed subscriptions' channels, each once, in the order
 * given; undefined when none are given. An alert channel id is a number:
 * one given as a string of digits is taken as that number, any other entry
 * is skipped.
 */
function deployedChannelIds (subscriptions: unknown): number[] | undefined {
  if (!Array.isArray(subscriptions)) {
    return undefined
  }
  const ids = new Set<number>()
  for (const subscription of subscriptions) {
    const raw = isObject(subscription) ? subscription.alertChannelId : undefined
    const id = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN
    if (Number.isSafeInteger(id)) {
      ids.add(id)
    }
  }
  return [...ids]
}

/**
 * The ids of the deployed assignments' private locations, each once, in the
 * order given and spelled as given; undefined when none are given. A private
 * location id is a UUID: any other entry is skipped.
 */
function deployedPrivateLocationIds (assignments: unknown): string[] | undefined {
  if (!Array.isArray(assignments)) {
    return undefined
  }
  const ids = new Set<string>()
  for (const assignment of assignments) {
    const raw = isObject(assignment) ? assignment.privateLocationId : undefined
    if (typeof raw === 'string' && isUuid(raw)) {
      ids.add(raw)
    }
  }
  return [...ids]
}

function redactionOf (rule: GenerateDiffRedaction): GenerateDiffRedaction {
  const { path, kind, when } = rule
  return when === undefined ? { path, kind } : { path, kind, when }
}

/**
 * Renders a resource's drift — what changed in Checkly since its last
 * deploy — as a diff of its `checkly/constructs` code: the construct as the
 * deploy left it (`remove` lines) against the construct as Checkly has it
 * now (`add` lines), generated by the same codegen as `generateConstructFiles`
 * and compared line by line. Nothing is read from or written to disk, and
 * the result depends on the arguments alone.
 *
 * A private location `auxiliary` lists renders as its slug name on both
 * sides, as `generateConstructFiles` renders it, unless its slug is in
 * `declaredPrivateLocationSlugs`.
 * A status page `auxiliary` lists is referred to on both sides as
 * `generateConstructFiles` refers to it, and so is a resource `friends`
 * lists: by its variable, given `resource.sourceFile`.
 *
 * Given `deployedAlertChannelSubscriptions`, a check's or group's alert
 * channels are drawn as the deploy left them against those it has now;
 * should the construct diff not be shown, a moved set reads as the note
 * `/alertChannels: changed`. Likewise, given
 * `deployedPrivateLocationAssignments`, its private locations are drawn as
 * the deploy left them against those it has now, and a moved set reads as
 * `/privateLocations: changed` when not drawn.
 *
 * The construct is declared, on both sides, as `generateConstructFiles`
 * declares the resource as it is now: as `resource.variable` (with the
 * `export default` or `export { … as … }` line that exports it), and with
 * the `entrypoint` of each script and stylesheet and a Playwright check
 * suite's `playwrightConfigPath` the paths `generateConstructFiles` writes,
 * relative to the same file. A change of the variable or of a stored path
 * since the deploy therefore never shows.
 *
 * The result is empty when nothing changed. Otherwise the construct diff
 * comes first, each region opening with a `hunk` line (a consumer printing
 * one diff per resource can drop the first), then the text diffs of
 * scripts and the notes for what the construct cannot show: a change named
 * only by its cause, a text whose deployed version is reported only by its
 * hash, a change the deployed side cannot show, a secret whose movement it
 * cannot mark inline. A secret is never printed: both sides are masked by
 * `redactions`, and a secret that moved reads `(changed)` beside the mask
 * on the current side. A resource that cannot be rendered at all, or comes
 * without a `deployed` object, is listed change by change after a `reason`;
 * this function does not throw for it.
 *
 * @experimental See the `checkly/codegen` entry: intended for Checkly's own
 * services, and not covered by semver guarantees until stated otherwise.
 */
export function generateConstructDiff (
  input: GenerateDiffInput,
  options: GenerateDiffOptions = {},
): GenerateDiffLine[] {
  // Only the fields the entry documents are passed on, whatever a caller
  // from plain JavaScript hands in.
  const { resource, deployed, changes, redactions, references = [], auxiliary, friends } = input
  const { projectDefaults, referencedNames, declaredPrivateLocationSlugs, context, maxLines, onSkippedFriend } = options
  const valid = Array.isArray(changes) ? changes.filter(change => pathOf(change) !== undefined) : []
  const deployedAlertChannelIds = deployedChannelIds(input.deployedAlertChannelSubscriptions)
  const deployedLocationIds = deployedPrivateLocationIds(input.deployedPrivateLocationAssignments)
  const movedNotes = movedRelationNotes(String(resource?.type), resource?.payload, {
    alertChannelIds: deployedAlertChannelIds,
    privateLocationIds: deployedLocationIds,
  })
  if (valid.length === 0 && movedNotes.length === 0) {
    return []
  }
  const ids = new Map<string, string | number>()
  const names = new Map<string, Record<string, string>>()
  const addNames = (type: string, byId: Record<string, string>) =>
    names.set(type, { ...names.get(type), ...byId })
  for (const reference of Array.isArray(references) ? references.filter(isObject) : []) {
    const { type, logicalId, physicalId, name } = reference
    if (typeof type !== 'string' || typeof logicalId !== 'string'
      || (typeof physicalId !== 'string' && typeof physicalId !== 'number')) {
      continue
    }
    ids.set(idKey(type, logicalId), physicalId)
    if (typeof name === 'string') {
      addNames(type, { [String(physicalId)]: name })
    }
  }
  for (const [type, byId] of Object.entries(isObject(referencedNames) ? referencedNames : {})) {
    if (isObject(byId)) {
      addNames(type, byId as Record<string, string>)
    }
  }
  const ownId = resource?.physicalId ?? resource?.payload?.id
  if (ownId !== undefined && ownId !== null && typeof resource?.type === 'string') {
    ids.set(idKey(resource.type, resource.logicalId), ownId)
  }
  const picked = valid.map(changeOf)
  const entry: DiffEntry = {
    type: String(resource?.type),
    logicalId: String(resource?.logicalId),
    action: 'UPDATE',
    changes: picked,
    before: resource?.payload,
    redactions: Array.isArray(redactions) ? redactions.filter(isObject).map(redactionOf) : undefined,
  }
  try {
    const friendBindings = validFriends(friends, onSkippedFriend)
    const declaration = constructDeclarationOf(resource, projectFilesOf(friendBindings))
    // The drift diff is given no declared relations to tell kept lines by;
    // should one come through, it is a line both sides share.
    const lines = renderDriftDiff({
      entry,
      deployed,
      ids,
      projectDefaults,
      referencedNames: Object.fromEntries(names) as Partial<Record<ReferencedResourceType, Record<string, string>>>,
      context,
      maxLines,
      // Its caller blanks a set credential to a placeholder, so an empty value is one the resource has.
      keepEmpty: true,
      // The construct is declared as `generateConstructFiles` declares the
      // resource as it is now, so the diff reads like the file it stands in
      // for: as the project's variable, else under the name the codegen
      // gives it. One name on both sides: content the name derives from (a
      // group's name) that changed since the deploy shows as that property's
      // change, not as a renamed variable as well.
      // A declared variable replaces this name as the construct is
      // registered under the declaration (see `Context.setDeclaration`).
      variableNames: importVariableNames({
        type: entry.type as ResourceType,
        logicalId: entry.logicalId,
        payload: resource?.payload,
      }),
      playwrightConfigRelativeTo: playwrightConfigRelativeTo(resource, declaration),
      declaredPrivateLocationSlugs,
      register: registerOnSides(auxiliary, friendBindings, declaration),
      deployedAlertChannelIds,
      deployedPrivateLocationIds: deployedLocationIds,
    })
    return lines.map((line): GenerateDiffLine => {
      if (line.kind === 'nested') {
        return { kind: 'nested', line: publicTextLine(line.line) }
      }
      return line.kind === 'note' || line.kind === 'reason' ? line : publicTextLine(line)
    })
  } catch (cause) {
    // The renderer lists what it cannot render; this is the last resort for
    // an input it could not even list, which still names each path.
    return [
      { kind: 'reason', text: `(could not render this resource: ${cause instanceof Error ? cause.message : cause})` },
      ...picked.map((change): GenerateDiffLine => ({ kind: 'note', text: `${change.path}: changed` })),
      ...movedNotes.map((text): GenerateDiffLine => ({ kind: 'note', text })),
    ]
  }
}
