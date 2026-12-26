import { isAxiosError } from 'axios'
import { Readable } from 'node:stream'
import type { GitInformation } from '../services/util.js'
import { compressJSONPayload } from './util.js'
import { SharedFile } from '../constructs/index.js'
import {
  ConflictError, ForbiddenError, handleErrorResponse, isAccountNotAccessible, NotFoundError, RequestTimeoutError,
} from './errors.js'
import { parseRetryAfter } from './retry.js'
import { RestResource } from './rest-resource.js'

export interface Project {
  name: string
  logicalId: string
  repoUrl?: string
  /**
   * Sent by a deploy only: the project's base path (the folder a check's
   * stored script paths and a Playwright check suite's working directory are
   * relative to) relative to the git repository root, with posix separators,
   * `''` for the root. Absent outside a git repository, when the base path
   * lies outside the repository, or when an API refused the field; omitted,
   * the backend clears it and Export to Code infers the folder.
   */
  basePath?: string
}

type ProjectResponse = Project & { id: string, created_at: string }

export interface Change {
  logicalId: string
  physicalId?: string | number
  type: string
  action: string
}

/** The API's stand-in for a sensitive value in a reported change. */
export interface DiffMaskedMarker {
  $masked: 'same' | 'changed'
}

/**
 * One property of one resource that a deploy would change, or has changed.
 *
 * `origin` says which side moved since the last deploy: `code` for a local
 * edit, `remote` for one made outside the CLI (the web app, the API), `both`
 * when the property moved on both sides — in which case `remote` carries the
 * movement the deploy is about to overwrite. A value too large to inline is
 * reported as a `{ $hash }` object rather than in the clear; under
 * `detail: 'full'` the deployed text is in the entry's `before`, at the path
 * the import format gives it (the same one for a script or a request body).
 * A secret change (`secret: true`) carries its values with every sensitive
 * position replaced by a `DiffMaskedMarker`, `changed` on the element whose
 * secret moved on that side; never a value or a hash. A list holding an
 * unmoved secret carries `same` markers without the flag.
 * `cause` names the reason for a change with no user-facing property behind
 * it, such as a new code bundle.
 */
export interface DiffChange {
  path: string
  /**
   * `unmanaged` marks an alert channel or private location attached to this
   * project's check or group from outside the project: reported on the resource
   * it belongs to. The deploy deletes it only when the plan holds a pruned
   * entry for it (a `DELETE` relation entry with `origin: 'unmanaged'`).
   */
  origin: 'code' | 'remote' | 'both' | 'unmanaged'
  before?: unknown
  after?: unknown
  remote?: { before?: unknown, after?: unknown }
  cause?: string
  /** Set when a sensitive value moved or a sensitive list element could not be matched; see `DiffMaskedMarker`. */
  secret?: true
}

/**
 * One rule of the redaction table the API applies to an entry's `before`, as
 * a JSON Pointer pattern (`*` for every list position) and the flag test on
 * the holding element that decides it. The API reports the resource type's
 * whole table, whatever the deployed row held, so the local side blanks by
 * the same rules — a credential the code adds included.
 */
export interface DiffRedaction {
  path: string
  /** What the rule blanks to: a `value` becomes the empty string, an `object` becomes null. */
  kind: 'value' | 'object'
  when?: 'locked' | 'lockedOrSecret'
}

/**
 * A resource in a deploy plan or an applied deploy. `action` is CREATE,
 * UPDATE, DELETE, DETACH (removed from code but kept in the account) or
 * UNCHANGED.
 */
export interface DiffEntry extends Change {
  origin?: 'code' | 'remote' | 'unmanaged'
  /** Absent under `detail: 'summary'`. */
  changes?: DiffChange[]
  /**
   * The resource as currently deployed, in the import format: the payload the
   * import plan returns for it, references as physical ids, a check's or
   * group's subscription and assignment rows on it, credential values blanked.
   * Only under `detail: 'full'`, and only for a retained resource with a
   * change to show.
   */
  before?: Record<string, unknown>
  /** With `before`: the type's redaction rule table, applied to it. */
  redactions?: DiffRedaction[]
  /**
   * Set on a relation (an alert channel subscription, a private location
   * assignment) whose change is reported as part of the check or group it
   * belongs to, so a renderer can fold it into that resource instead of
   * listing it separately.
   */
  foldedInto?: { type: string, logicalId: string }
  /**
   * Set on the entry of a reference: a resource the project points at by id
   * (`AlertChannel.fromId()`, `CheckGroupV2.fromId()` and the like, sent
   * with `member: false`), which the deploy never writes or deletes. A
   * DELETE or DETACH of such an entry drops only the project's reference;
   * the resource stays in Checkly. Absent from an API that predates it.
   */
  member?: false
  /** The file Checkly has recorded for the resource, or null if none. */
  sourceFile?: string | null
  /**
   * `live` when Checkly had no usable state from an earlier planned deploy to
   * compare the resource with (the project's first plan, the first after a
   * deploy without one, a resource added with `checkly import`, or a stored
   * state a Checkly update made unusable) and compared the code with the
   * deployed resource instead. The deploy
   * writes such a resource whatever the comparison found, to set the baseline
   * for later plans, and `changes` is not exhaustive: a value the deployed
   * resource holds on a property the code does not set is left out, although
   * the write may reset it.
   */
  basis?: 'live'
  /**
   * On a check the deploy created, updated or kept, other than a heartbeat
   * monitor: whether Checkly selected it to run right after the deploy. Only on
   * a deploy's result, never on a preview or a dry run, and absent from an API
   * that predates it.
   */
  scheduled?: boolean
  /**
   * Why `scheduled` is false: the deploy did not ask for scheduling, it had
   * more checks than the scheduling threshold allows, it left the check
   * unchanged while scheduling changed checks only, or the check runs more
   * often than the minimum frequency for scheduling on deploy.
   */
  scheduleSkippedReason?: 'NOT_REQUESTED' | 'THRESHOLD' | 'UNCHANGED' | 'MIN_FREQUENCY'
  /**
   * On a Playwright check in a preview or a deploy's result: the exact Node.js
   * release Checkly resolved the check's requested version to, or null when it
   * reports none. Absent from an API that predates it.
   */
  resolvedEngineVersion?: string | null
}

/**
 * Which checks a deploy schedules: the ones it created or updated, or every
 * check it deployed, the unchanged ones included.
 */
export type ScheduleOnDeployScope = 'changed' | 'all'

/** How much of each change a preview reports. */
export type ProjectPreviewDetail = 'summary' | 'changes' | 'full'

export interface ProjectPreviewResponse {
  /** The project as currently deployed; absent before its first deploy. */
  project?: DeployedProject | null
  /**
   * Opaque fingerprint of the Checkly-side state this plan was computed
   * against. Passing it to a deploy makes that deploy refuse, rather than
   * apply a different plan than the one that was reviewed, if anything moved
   * in between.
   */
  planToken: string
  diff: DiffEntry[]
  /**
   * Under `detail: 'full'`, the account data the plan refers to, one entry
   * per resource of each requested type (absent from an API that predates a
   * type):
   * - `status-page`: the pages the maintenance windows' `before` payloads
   *   link, payload `{ id, name, version }`, so a rendering refers to each
   *   with the class of its version;
   * - `alert-channel`: the channels the plan names by id, payload
   *   `{ id, name }` with the name Checkly shows for the channel;
   * - `private-location`: the locations the plan names by id, payload
   *   `{ id, name, slugName }`.
   */
  auxiliary?: AuxiliaryResourceSync[]
  /**
   * The checks the deploy would leave with no location at all, because the
   * plan prunes the private locations they run from; absent when there are
   * none, and from an API that predates the check. Checkly refuses to deploy
   * such a plan.
   */
  stranded?: StrandedCheck[]
}

/**
 * A check a deploy would leave with no location. A check of the project is
 * named by its logical id; one outside the project (a member of one of its
 * groups) by its name and id. Private locations are named by their slug, or
 * their id without one.
 */
export interface StrandedCheck {
  /** `check`. */
  type: string
  logicalId?: string
  physicalId?: string
  name?: string
  /** The pruned private locations that were the check's own. */
  privateLocations: string[]
  /** The check's group, when the group's pruned private locations are what the check would run from. */
  group?: { logicalId: string, privateLocations: string[] }
}

export interface ResourceSync {
  logicalId: string
  physicalId?: string | number
  type: string
  member: boolean
  payload: any
}

/**
 * A resource as sent by `checkly deploy`. The import plan API returns plain
 * ResourceSync entries and never carries `sourceFile`.
 */
export interface DeployResourceSync extends ResourceSync {
  /**
   * The file that declares the construct, relative to the git repository
   * root with posix separators. Absent outside a git repository or when the
   * file lives outside the repository. A hint: constructs instantiated in a
   * module imported by a check file or checkly.config.ts report the
   * importing file, so the backend should verify before editing.
   */
  sourceFile?: string
  /**
   * The variable the user's code binds the construct to: for a
   * referenceable construct (an alert channel, a group, a private location,
   * a status page, service or component), for code Checkly generates to
   * refer to it by; for a check, dashboard, maintenance window or status page
   * automation rule, for code Checkly generates to declare it under. Absent
   * when the construct has none, or outside a git repository. Unlike `sourceFile`,
   * an absent value tells Checkly the construct has no variable.
   */
  constructVariable?: DeployConstructVariable
}

/** A construct's variable as the deploy envelope carries it (`DeployResourceSync.constructVariable`). */
export interface DeployConstructVariable {
  /** A JavaScript identifier: the export name for `named`, else the variable's own name. */
  name: string
  /**
   * The file that exports the variable (`named`, `default`) or declares it
   * (`local`), relative to the git repository root with posix separators.
   */
  file: string
  /**
   * How other files reach it: import `name`, import the default export, or
   * not at all. The one declaration of the kinds the CLI uses.
   */
  kind: 'named' | 'default' | 'local'
  /**
   * For `named` only, and only when it differs from `name`: the variable
   * the exporting file itself binds the construct to
   * (`const backendGroup = …; export { backendGroup as backend }`). Code in
   * that file refers to the construct by `local`, other files import `name`.
   */
  local?: string
}

export interface AlertChannelFriendResource {
  type: 'alert-channel'
  logicalId: string
  physicalId: number
}

export interface CheckGroupFriendResource {
  type: 'check-group'
  logicalId: string
  physicalId: number
}

export interface PrivateLocationFriendResource {
  type: 'private-location'
  logicalId: string
  physicalId: string
}

export interface StatusPageServiceFriendResource {
  type: 'status-page-service'
  logicalId: string
  physicalId: string
}

export interface StatusPageFriendResource {
  type: 'status-page'
  logicalId: string
  physicalId: string
}

export interface StatusPageComponentFriendResource {
  type: 'status-page-component'
  logicalId: string
  physicalId: string
}

export type FriendResourceSync =
  AlertChannelFriendResource
  | CheckGroupFriendResource
  | PrivateLocationFriendResource
  | StatusPageServiceFriendResource
  | StatusPageFriendResource
  | StatusPageComponentFriendResource

export interface AuxiliaryResourceSync {
  physicalId?: string | number
  type: string
  payload: any
}

export interface ProjectSync {
  project: Project
  sharedFiles?: SharedFile[]
  resources: Array<DeployResourceSync>
  repoInfo: GitInformation | null
}

// The project echoed back in a deploy result: identity fields + timestamps. The
// timestamps are camelCase to match the deployment envelope (the project CRUD
// endpoints return snake_case — see ProjectResponse).
export interface DeployedProject extends Project {
  id: string
  createdAt: string
  updatedAt: string | null
}

export interface ProjectDeployResponse {
  project: DeployedProject
  diff: Array<DiffEntry>
  /**
   * Whether Checkly scheduled the deployed checks to run. Set by `deploy()`
   * from the deployment; false when it was asked not to, and when the deploy
   * had more checks than the scheduling threshold allows. Absent from an API
   * that predates the threshold.
   */
  scheduled?: boolean
}

export type ProjectDeploymentStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED'

export interface ProjectDeployment {
  id: string
  logicalId: string
  status: ProjectDeploymentStatus
  dryRun: boolean
  /** Opaque progress percentage (0-100). */
  progress: number
  error: { code: string, message: string } | null
  /** The applied { project, diff }; present once the deployment has succeeded. */
  result: ProjectDeployResponse | null
  /**
   * Whether the deploy schedules its checks. False when it was sent with
   * scheduleOnDeploy=false, and when it had more checks than the scheduling
   * threshold allows, which is decided from the applied diff: until the
   * deployment has finished it is the request. Absent from an API that
   * predates the threshold.
   */
  scheduleOnDeploy?: boolean
  createdAt: string
  startedAt: string | null
  endedAt: string | null
  /** When cancellation was requested for this deployment, or null if it was not. */
  cancelRequestedAt: string | null
}

export class ProjectDeployFailedError extends Error {
  constructor (message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ProjectDeployFailedError'
  }
}

/** The deployment was cancelled before it finished (e.g. superseded by a newer deploy). */
export class ProjectDeployCancelledError extends Error {
  constructor (message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ProjectDeployCancelledError'
  }
}

/** Internal: the SSE stream ended before a terminal event (eligible for reconnect). */
class DeploymentStreamInterruptedError extends Error {
  constructor () {
    super('The deployment event stream ended before completion.')
    this.name = 'DeploymentStreamInterruptedError'
  }
}

interface SseFrame {
  event: string
  data: any
}

function streamToString (stream: Readable): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    stream.on('data', chunk => chunks.push(Buffer.from(chunk)))
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    stream.on('error', reject)
  })
}

/** Parse one SSE frame ("event: x\ndata: {...}"), assuming LF line endings.
 * Returns null for keep-alive comments or frames without parseable JSON data. */
function parseSseFrame (raw: string): SseFrame | null {
  let event = 'message'
  const dataLines: string[] = []
  for (const line of raw.split('\n')) {
    if (line.startsWith(':')) {
      continue // keep-alive comment
    }
    if (line.startsWith('event:')) {
      event = line.slice('event:'.length).trim()
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).trim())
    }
  }
  if (dataLines.length === 0) {
    return null
  }
  try {
    return { event, data: JSON.parse(dataLines.join('\n')) }
  } catch {
    return null
  }
}

export interface ImportPlanFilter {
  type: 'include' | 'exclude'
  resource?: {
    type: string
    physicalId?: string | number
  }
}

export interface ImportPlanFriend {
  type: string
  logicalId: string
}

export interface ImportPlanOptions {
  preview?: boolean
  filters?: ImportPlanFilter[]
  friends?: ImportPlanFriend[]
  /**
   * The auxiliary resource types the client can generate code for besides
   * snippets, which the plan then lists in `changes.auxiliary`:
   * `private-location`, the private locations the plan's checks and groups
   * are assigned to that are neither in the plan nor friends, and
   * `status-page`, the status pages the plan's maintenance windows link that
   * are neither in the plan nor friends, with their name and version.
   */
  auxiliaryTypes?: Array<'private-location' | 'status-page'>
}

export interface ImportPlanChanges {
  resources: ResourceSync[]
  friends?: FriendResourceSync[]
  auxiliary?: AuxiliaryResourceSync[]
}

export interface ImportPlan {
  id: string
  createdAt: string
  appliedAt?: string
  committedAt?: string
  changes?: ImportPlanChanges
}

export class ProjectNotFoundError extends Error {
  logicalId: string

  constructor (logicalId: string, options?: ErrorOptions) {
    super(`Project "${logicalId}" does not exist.`, options)
    this.name = 'ProjectNotFoundError'
    this.logicalId = logicalId
  }
}

export class ProjectAlreadyExistsError extends Error {
  logicalId: string

  constructor (logicalId: string, options?: ErrorOptions) {
    super(`You are already using the logicalId "${logicalId}" for a different project.`, options)
    this.name = 'ProjectAlreadyExistsError'
    this.logicalId = logicalId
  }
}

export class NoImportableResourcesFoundError extends Error {
  constructor (options?: ErrorOptions) {
    super(`No importable resources were found.`, options)
    this.name = 'NoImportableResourcesFoundError'
  }
}

/**
 * The plan a deploy was pinned to no longer describes Checkly's state: a
 * change landed between the preview and the deploy, so the deploy applied
 * nothing. `diff` is the plan as it looks now.
 */
export class ProjectPlanStaleError extends Error {
  readonly diff: DiffEntry[]

  constructor (message: string, diff: DiffEntry[], options?: ErrorOptions) {
    super(message, options)
    this.name = 'ProjectPlanStaleError'
    this.diff = diff
  }
}

/**
 * A deployment that was already running finished while this one waited for it.
 * Whatever it wrote, it moved the state the plan was computed against, so the
 * plan is stale before the deploy is even attempted — reported here rather
 * than after re-sending the whole payload for a refusal that is certain.
 *
 * A subtype of {@link ProjectPlanStaleError}: callers recover from both the
 * same way, by planning again. It carries no diff, because no new plan has
 * been computed yet.
 */
export class ProjectPlanSupersededError extends ProjectPlanStaleError {
  constructor (options?: ErrorOptions) {
    super(
      'Another deployment of this project finished while this one was waiting for it, '
      + 'so the plan this deploy was pinned to no longer describes your Checkly account.',
      [],
      options,
    )
    this.name = 'ProjectPlanSupersededError'
  }
}

/**
 * There is no preview to work with: another operation is holding the project
 * (transient: it finishes), or the answer was not a plan.
 */
export class ProjectPreviewUnavailableError extends Error {
  constructor (message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ProjectPreviewUnavailableError'
  }
}

/**
 * The account's Checkly API does not have the preview endpoint yet (a
 * self-hosted or not-yet-updated backend). Callers fall back to the older,
 * coarser deploy preview.
 */
export class ProjectPreviewNotSupportedError extends Error {
  constructor (options?: ErrorOptions) {
    super('This Checkly API does not support deploy previews.', options)
    this.name = 'ProjectPreviewNotSupportedError'
  }
}

/**
 * The account's Checkly API has deploy plans switched off at the moment. Unlike
 * an API without the preview endpoint, it knows every payload field a planned
 * deploy sends, so callers fall back to a deploy without a plan and leave the
 * payload as it is.
 */
export class ProjectPlanDisabledError extends Error {
  constructor (options?: ErrorOptions) {
    super('Checkly has deploy plans switched off at the moment.', options)
    this.name = 'ProjectPlanDisabledError'
  }
}

/**
 * `code` of what the API answers with while plans are switched off: the 404 of
 * the preview endpoint, and the 400 a deploy that needs a plan is refused with.
 */
export const DEPLOY_PLAN_DISABLED = 'DEPLOY_PLAN_DISABLED'

export class ImportPlanNotFoundError extends Error {
  constructor (options?: ErrorOptions) {
    super(`Import plan does not exist.`, options)
    this.name = 'ImportPlanNotFoundError'
  }
}

export class InvalidImportPlanStateError extends Error {
  constructor (options?: ErrorOptions) {
    super(`Invalid state for import plan.`, options)
    this.name = 'InvalidImportPlanStateError'
  }
}

// How long deploy() and deleteProject() will keep waiting-and-retrying behind an
// in-progress operation before giving up and surfacing the 409. Generous, since a
// large predecessor deploy or delete can legitimately run for many minutes.
const DEPLOY_CONFLICT_WAIT_DEADLINE_MS = 30 * 60_000

// A preview, or a dry-run deploy, conflicts only while something else holds
// the project, which is measured in seconds, so it is retried a few times
// rather than waited out like a deploy's predecessor. The cap keeps a server
// asking for an unreasonable wait from stalling the command instead of
// failing it.
const BUSY_PROJECT_ATTEMPTS = 3
const BUSY_PROJECT_RETRY_AFTER_DEFAULT_MS = 2_000
const BUSY_PROJECT_RETRY_AFTER_MAX_MS = 10_000
const BUSY_PROJECT_STATUS = 'Another operation is holding the project, retrying...'

/** Waits as long as a busy-project 409 asked, within the cap. */
function waitOutBusyProject (err: ConflictError): Promise<void> {
  const retryAfterMs = Math.min(
    parseRetryAfter(err.data.retryAfter) ?? BUSY_PROJECT_RETRY_AFTER_DEFAULT_MS,
    BUSY_PROJECT_RETRY_AFTER_MAX_MS,
  )
  return new Promise(resolve => setTimeout(resolve, retryAfterMs))
}

class Projects extends RestResource {
  getAll () {
    return this.api.get<Array<ProjectResponse>>('/next/projects')
  }

  /**
   * @throws {ProjectNotFoundError} If the project does not exist.
   */
  async get (logicalId: string) {
    try {
      const logicalIdParam = encodeURIComponent(logicalId)
      return await this.api.get<ProjectResponse>(`/next/projects/${logicalIdParam}`)
    } catch (err) {
      if (err instanceof NotFoundError) {
        throw new ProjectNotFoundError(logicalId)
      }

      throw err
    }
  }

  /**
   * @throws {ProjectAlreadyExistsError} If the project already exists.
   */
  async create (project: Project) {
    try {
      return await this.api.post('/next/projects', project)
    } catch (err) {
      if (err instanceof ConflictError) {
        throw new ProjectAlreadyExistsError(project.logicalId)
      }

      throw err
    }
  }

  /**
   * Delete a project. The deletion runs asynchronously on the backend: this
   * submits it, then follows its progress stream to completion, so large projects
   * are no longer bound by the API gateway request timeout. A project that does
   * not exist is treated as already deleted (the endpoint is idempotent).
   *
   * @throws {ProjectDeployFailedError} If the deletion finishes unsuccessfully.
   */
  async deleteProject (
    logicalId: string,
    { preserveResources = false, cancelInProgress = false, onProgress, onStatus }: {
      preserveResources?: boolean
      /**
       * On a 409 (a deploy or delete is already in progress), cancel that
       * operation instead of waiting for it to finish, then retry.
       */
      cancelInProgress?: boolean
      onProgress?: (progress: number) => void
      /** Human-readable status updates (e.g. while waiting on a predecessor). */
      onStatus?: (message: string) => void
    } = {},
  ): Promise<void> {
    // On a 409 the project already has an operation (deploy or delete) in
    // progress. By default we wait for it to reach a final state then retry; with
    // cancelInProgress we cancel it first. Bounded by an overall deadline so a
    // stuck predecessor can't make us wait forever.
    const deadlineAt = Date.now() + DEPLOY_CONFLICT_WAIT_DEADLINE_MS
    for (;;) {
      try {
        await this.submitDeletion(logicalId, { preserveResources, onProgress })
        return
      } catch (err) {
        if (
          !(err instanceof ConflictError)
          || typeof err.data.deploymentId !== 'string'
          || Date.now() >= deadlineAt
        ) {
          throw err
        }
        await this.resolveInProgressDeployment(logicalId, err.data.deploymentId, {
          cancel: cancelInProgress,
          onStatus,
          deadlineAt,
        })
        // loop → re-submit, now that the predecessor has reached a final state
      }
    }
  }

  /**
   * Submit the async delete and follow it to completion. The endpoint responds
   * either with a deployment to follow (202), or — when there is nothing to delete
   * (the project does not exist) — a plain result with no deployment to follow.
   */
  private async submitDeletion (
    logicalId: string,
    { preserveResources, onProgress }: { preserveResources: boolean, onProgress?: (progress: number) => void },
  ): Promise<void> {
    const { data } = await this.api.delete<ProjectDeployResponse | ProjectDeployment>(
      `/v1/projects/${encodeURIComponent(logicalId)}`,
      { params: { preserveResources, dryRun: false } },
    )

    // A missing project completes synchronously with a plain result body and no
    // deployment to follow — already deleted (idempotent).
    if (!('status' in data)) {
      return
    }

    const completed = await this.streamDeploymentEvents(logicalId, data.id, { onProgress })

    if (completed.status === 'CANCELLED') {
      throw new ProjectDeployCancelledError(
        'The deletion was cancelled before it finished. A newer operation may have superseded it.',
      )
    }

    if (completed.status !== 'SUCCEEDED') {
      throw new ProjectDeployFailedError(completed.error?.message ?? 'The deletion did not complete successfully.')
    }
  }

  /**
   * What deploying this payload would change, per resource and per property,
   * without writing anything.
   *
   * The returned `planToken` pins the plan: pass it to {@link deploy} and the
   * deploy refuses if Checkly's state moved in between. A code-side edit
   * between the two is not such a move — the token describes Checkly's state,
   * not the payload — so previewing, editing and deploying still works.
   *
   * @throws {ProjectPreviewNotSupportedError} If the API has no preview endpoint.
   * @throws {ProjectPlanDisabledError} If the API has deploy plans switched off.
   * @throws {ProjectPreviewUnavailableError} If the project stayed busy, or the answer has no list of changes.
   */
  async preview (
    resources: ProjectSync,
    {
      detail = 'changes',
      preserveResources = false,
      pruneRelations = false,
      onStatus,
    }: {
      detail?: ProjectPreviewDetail
      preserveResources?: boolean
      pruneRelations?: boolean
      /** Human-readable status updates (e.g. while retrying behind another operation). */
      onStatus?: (message: string) => void
    } = {},
  ): Promise<ProjectPreviewResponse> {
    const query = new URLSearchParams({ detail })
    // The code owns a check's or group's whole set of private locations, so
    // the plan removes the assignments the code doesn't declare. The deploy
    // asks for the same pruning (see submitDeployment): the plan token covers
    // the flag, so a preview and the deploy applying it must agree. An API
    // that does not know the flag refuses the request.
    // Only sent when opted in, like deploy's: false is the default and the
    // endpoint's contract is easier to keep stable if the CLI omits defaults.
    if (preserveResources) {
      query.set('preserveResources', 'true')
    }
    if (pruneRelations) {
      query.set('pruneRelations', 'true')
    }
    query.set('prunePrivateLocations', 'true')
    // The deployed side a full preview renders refers to the status pages its
    // maintenance windows link; their versions pick the construct to name them by.
    // The alert channels and private locations it refers to by id come with
    // their names, which code written from the preview shows beside `fromId()`.
    if (detail === 'full') {
      for (const type of ['status-page', 'alert-channel', 'private-location']) {
        query.append('auxiliaryTypes', type)
      }
    }

    for (let attempt = 1; ; attempt++) {
      try {
        const { data } = await this.api.post<ProjectPreviewResponse>(
          `/v1/projects/preview?${query.toString()}`,
          resources,
          { transformRequest: compressJSONPayload },
        )
        // Something other than the preview endpoint can answer with a 200, a
        // proxy in between for one. Every caller reads the changes, so an
        // answer without them is no plan, least of all an empty one.
        if (!Array.isArray(data?.diff)) {
          throw new ProjectPreviewUnavailableError('The Checkly API answered without a list of changes.')
        }
        return data
      } catch (err) {
        if (err instanceof NotFoundError) {
          // Both are a 404: only the body tells an API that has plans switched
          // off from one that never had the endpoint.
          throw err.data.code === DEPLOY_PLAN_DISABLED
            ? new ProjectPlanDisabledError({ cause: err })
            : new ProjectPreviewNotSupportedError({ cause: err })
        }
        if (!(err instanceof ConflictError)) {
          throw err
        }
        if (attempt >= BUSY_PROJECT_ATTEMPTS) {
          throw new ProjectPreviewUnavailableError(err.data.message, { cause: err })
        }
        onStatus?.(BUSY_PROJECT_STATUS)
        await waitOutBusyProject(err)
      }
    }
  }

  /**
   * Deploy a project. The deployment runs asynchronously on the backend: this
   * submits it, then follows its progress stream to completion, so large projects
   * are no longer bound by the API gateway request timeout. A dry run returns the
   * preview diff synchronously without starting a deployment.
   *
   * @throws {ProjectDeployFailedError} If the deployment finishes unsuccessfully.
   */
  async deploy (
    resources: ProjectSync,
    {
      dryRun = false,
      scheduleOnDeploy = false,
      scheduleOnDeployScope = 'changed',
      scheduleOnDeployThreshold,
      scheduleOnDeployMinFrequency,
      preserveResources = false,
      plan = false,
      pruneRelations = false,
      planToken,
      cancelInProgress = false,
      onProgress,
      onStatus,
    }: {
      dryRun?: boolean
      scheduleOnDeploy?: boolean
      /** Which checks to schedule: the changed ones, or every deployed check. */
      scheduleOnDeployScope?: ScheduleOnDeployScope
      /**
       * Schedule no checks if the deploy would schedule more than this many,
       * not counting the ones the scope and the minimum frequency leave out.
       * Without it Checkly applies its own threshold.
       */
      scheduleOnDeployThreshold?: number
      /**
       * Leave out of scheduling the checks that run more often than every this
       * many minutes. Without it Checkly applies its own minimum.
       */
      scheduleOnDeployMinFrequency?: number
      /**
       * Keep resources removed from code (and their run history) in the account
       * instead of deleting them.
       */
      preserveResources?: boolean
      /**
       * Apply a plan: compare every resource with what was last deployed and
       * with its current state, and write only the ones that differ. Without
       * it the deploy writes every resource. `pruneRelations` and `planToken`
       * are refused by the API unless this is set. A planned deploy also
       * removes the private location assignments the code does not declare.
       */
      plan?: boolean
      /**
       * Delete the alert channel subscriptions and private location assignments
       * on this project's checks and groups that the project does not manage.
       */
      pruneRelations?: boolean
      /**
       * The `planToken` of the preview this deploy was reviewed against. The
       * deploy is refused with {@link ProjectPlanStaleError}, having written
       * nothing, if Checkly's state moved since that preview.
       */
      planToken?: string
      /**
       * On a 409 (another deployment is already in progress), cancel that
       * deployment instead of waiting for it to finish, then retry.
       */
      cancelInProgress?: boolean
      onProgress?: (progress: number) => void
      /** Human-readable status updates (e.g. while waiting on a predecessor). */
      onStatus?: (message: string) => void
    } = {},
  ): Promise<{ data: ProjectDeployResponse }> {
    const logicalId = resources.project.logicalId

    // On a 409 the project already has a deployment in progress. By default we
    // wait for it to finish then retry; with cancelInProgress we cancel it first.
    // resolveInProgressDeployment only returns once the predecessor has reached a
    // final state, so we re-POST the (potentially large) payload exactly once per
    // predecessor — never while it is still running. Bound by an overall deadline
    // so a stuck predecessor can't make us wait forever.
    //
    // A dry run never waits on a predecessor: it reads the project without
    // locking it. Its 409 names no deployment and means only that something
    // holds the project for a moment, such as a migration, so it is retried
    // a few times like a preview.
    const deadlineAt = Date.now() + DEPLOY_CONFLICT_WAIT_DEADLINE_MS
    for (let busyAttempt = 1; ; busyAttempt++) {
      try {
        return await this.submitDeployment(resources, {
          dryRun,
          scheduleOnDeploy,
          scheduleOnDeployScope,
          scheduleOnDeployThreshold,
          scheduleOnDeployMinFrequency,
          preserveResources,
          plan,
          pruneRelations,
          planToken,
          onProgress,
        })
      } catch (err) {
        if (
          dryRun
          && err instanceof ConflictError
          && typeof err.data.deploymentId !== 'string'
          && busyAttempt < BUSY_PROJECT_ATTEMPTS
        ) {
          onStatus?.(BUSY_PROJECT_STATUS)
          await waitOutBusyProject(err)
          continue
        }
        if (
          dryRun
          || !(err instanceof ConflictError)
          || typeof err.data.deploymentId !== 'string'
          || Date.now() >= deadlineAt
        ) {
          throw err
        }
        const finished = await this.resolveInProgressDeployment(logicalId, err.data.deploymentId, {
          cancel: cancelInProgress,
          onStatus,
          deadlineAt,
        })
        // A predecessor that ran to completion is what invalidates a plan
        // token, so re-POSTing with this one would spend the whole payload on a
        // refusal nobody can act on. Two cases are not that: one we cancelled
        // ourselves (the caller asked to deploy instead of it, and it may well
        // have written nothing), and one still running when the wait gave up —
        // nothing has changed, and the re-POST surfaces the conflict the caller
        // needs to hear about.
        if (planToken !== undefined && !cancelInProgress && finished) {
          throw new ProjectPlanSupersededError({ cause: err })
        }
        // loop → re-POST, now that the predecessor has reached a final state
      }
    }
  }

  private async submitDeployment (
    resources: ProjectSync,
    {
      dryRun,
      scheduleOnDeploy,
      scheduleOnDeployScope,
      scheduleOnDeployThreshold,
      scheduleOnDeployMinFrequency,
      preserveResources,
      plan,
      pruneRelations,
      planToken,
      onProgress,
    }: {
      dryRun: boolean
      scheduleOnDeploy: boolean
      scheduleOnDeployScope: ScheduleOnDeployScope
      scheduleOnDeployThreshold?: number
      scheduleOnDeployMinFrequency?: number
      preserveResources: boolean
      plan: boolean
      pruneRelations: boolean
      planToken?: string
      onProgress?: (progress: number) => void
    },
  ): Promise<{ data: ProjectDeployResponse }> {
    // Only send preserveResources when the user opted in. The endpoint rejects
    // unknown query params, and preserveResources=false is the default (delete)
    // behavior, so omitting it keeps default deploys backwards compatible.
    // plan, pruneRelations, planToken, scheduleOnDeployThreshold and
    // scheduleOnDeployMinFrequency are omitted for the same reason: an older
    // API knows none of them. The scope is always sent: it decides which
    // checks run after the deploy, whatever the API's own default.
    const scopeParam = `&scheduleOnDeployScope=${scheduleOnDeployScope}`
    const thresholdParam = scheduleOnDeployThreshold === undefined
      ? ''
      : `&scheduleOnDeployThreshold=${scheduleOnDeployThreshold}`
    const minFrequencyParam = scheduleOnDeployMinFrequency === undefined
      ? ''
      : `&scheduleOnDeployMinFrequency=${scheduleOnDeployMinFrequency}`
    const preserveParam = preserveResources ? '&preserveResources=true' : ''
    const planParam = plan ? '&plan=true' : ''
    const pruneParam = pruneRelations ? '&pruneRelations=true' : ''
    // The code owns a check's or group's whole set of private locations, so a
    // planned deploy asks the API to remove the assignments the code doesn't
    // declare, as every preview does. The API refuses the flag without a plan,
    // and an API that does not know it refuses the request, so an unplanned
    // deploy leaves it out.
    const prunePrivateLocationsParam = plan ? '&prunePrivateLocations=true' : ''
    const tokenParam = planToken ? `&planToken=${encodeURIComponent(planToken)}` : ''
    const { data } = await this.api.post<ProjectDeployResponse | ProjectDeployment>(
      `/v1/projects/deploy?dryRun=${dryRun}&scheduleOnDeploy=${scheduleOnDeploy}`
      + `${scopeParam}${thresholdParam}${minFrequencyParam}${preserveParam}${planParam}${pruneParam}`
      + `${prunePrivateLocationsParam}${tokenParam}`,
      resources,
      { transformRequest: compressJSONPayload },
    )

    // A dry run responds synchronously with the preview diff. Without one, the
    // answer is not a dry run's (see `preview`), and must not read as an empty one.
    if (dryRun) {
      const result = data as ProjectDeployResponse
      if (!Array.isArray(result?.diff)) {
        throw new Error('The Checkly API answered without a list of changes.')
      }
      return { data: result }
    }

    // A real deploy responds with a deployment to follow to completion.
    const deployment = data as ProjectDeployment
    if (!deployment?.id) {
      throw new Error('The Checkly API answered without a deployment to follow.')
    }
    const completed = await this.streamDeploymentEvents(resources.project.logicalId, deployment.id, { onProgress })

    if (completed.status === 'CANCELLED') {
      throw new ProjectDeployCancelledError(
        'A newer deployment may have cancelled yours. Try deploying again if you still need to apply your changes.',
      )
    }

    // A refused plan is not a failed deploy: nothing was written, and the
    // deployment carries the plan as it looks now so the caller can show what
    // moved instead of a bare error.
    if (completed.error?.code === 'PLAN_STALE') {
      throw new ProjectPlanStaleError(completed.error.message, completed.result?.diff ?? [])
    }

    if (completed.status !== 'SUCCEEDED' || completed.result === null) {
      throw new ProjectDeployFailedError(completed.error?.message ?? 'The deployment did not complete successfully.')
    }

    // An API from before the scheduling threshold does not report the outcome;
    // it scheduled as asked.
    return { data: { ...completed.result, scheduled: completed.scheduleOnDeploy ?? scheduleOnDeploy } }
  }

  /**
   * Resolve a collision with an in-progress deployment so the caller can retry:
   * optionally cancel it, then wait until it reaches a final state (or is gone)
   * before returning — so the caller re-POSTs only when the slot is actually
   * free, never re-uploading the payload while the predecessor is still running.
   *
   * @returns Whether the predecessor was observed to reach a final state.
   * `false` means the wait hit its deadline with the predecessor still running,
   * which is a different situation for the caller: nothing has changed, so a
   * plan computed before the wait still stands, and re-POSTing surfaces the
   * conflict the caller needs to hear about.
   */
  private async resolveInProgressDeployment (
    logicalId: string,
    deploymentId: string,
    { cancel, onStatus, deadlineAt }: { cancel: boolean, onStatus?: (message: string) => void, deadlineAt: number },
  ): Promise<boolean> {
    if (cancel) {
      onStatus?.('Cancelling an in-progress deployment...')
      try {
        await this.cancelDeployment(logicalId, deploymentId)
      } catch (err) {
        // Already gone → nothing to cancel; proceed to retry.
        if (!(err instanceof NotFoundError)) {
          throw err
        }
        return true
      }
    } else {
      onStatus?.('Waiting for an in-progress deployment to finish...')
    }

    // Poll the completion endpoint until the predecessor is final. Pacing comes
    // from the server-side long-poll (~maxWaitSeconds per call), so this is not a
    // busy loop; the deadline bounds the total wait.
    for (;;) {
      try {
        await this.awaitDeploymentCompletion(logicalId, deploymentId)
        return true // reached a final state → slot free
      } catch (err) {
        if (err instanceof NotFoundError) {
          return true // gone → slot free
        }
        // 408 = still running after the long-poll window. Keep waiting unless the
        // overall deadline has passed, in which case return and let the caller
        // re-POST once and surface the conflict.
        if (err instanceof RequestTimeoutError) {
          if (Date.now() >= deadlineAt) {
            return false
          }
          continue
        }
        throw err
      }
    }
  }

  getDeployment (logicalId: string, deploymentId: string) {
    return this.api.get<ProjectDeployment>(
      `/v1/projects/${encodeURIComponent(logicalId)}/deployments/${encodeURIComponent(deploymentId)}`,
    )
  }

  /** Request cancellation of an in-flight deployment (idempotent on the server). */
  cancelDeployment (logicalId: string, deploymentId: string) {
    return this.api.post<ProjectDeployment>(
      `/v1/projects/${encodeURIComponent(logicalId)}/deployments/${encodeURIComponent(deploymentId)}/cancel`,
    )
  }

  /**
   * Long-poll the completion endpoint once: the server blocks up to
   * `maxWaitSeconds` and returns the deployment when it reaches a final state, or
   * 408 (`RequestTimeoutError`) if it is still running when that window elapses.
   * The retry cadence lives in the caller, not here.
   */
  async awaitDeploymentCompletion (
    logicalId: string,
    deploymentId: string,
    { maxWaitSeconds = 30 }: { maxWaitSeconds?: number } = {},
  ): Promise<ProjectDeployment> {
    const { data } = await this.api.get<ProjectDeployment>(
      `/v1/projects/${encodeURIComponent(logicalId)}/deployments/${encodeURIComponent(deploymentId)}/completion`,
      { params: { maxWaitSeconds } },
    )
    return data
  }

  /**
   * Follow a deployment to completion over its Server-Sent Events stream,
   * invoking `onProgress` as progress frames arrive and resolving with the final
   * deployment on the terminal `complete` frame. If the stream drops before a
   * terminal frame (a transient network blip), it reconnects up to `maxReconnects`
   * times — the server is stateless and re-reads current state, so resuming needs
   * no cursor.
   */
  async streamDeploymentEvents (
    logicalId: string,
    deploymentId: string,
    { onProgress, maxReconnects = 5 }: { onProgress?: (progress: number) => void, maxReconnects?: number } = {},
  ): Promise<ProjectDeployment> {
    let reconnects = 0
    for (;;) {
      try {
        return await this.consumeEventStream(logicalId, deploymentId, onProgress)
      } catch (err) {
        if (err instanceof DeploymentStreamInterruptedError && reconnects < maxReconnects) {
          reconnects += 1
          continue
        }
        throw err
      }
    }
  }

  private async openEventStream (logicalId: string, deploymentId: string): Promise<Readable> {
    try {
      const { data } = await this.api.get<Readable>(
        `/v1/projects/${encodeURIComponent(logicalId)}/deployments/${encodeURIComponent(deploymentId)}/events`,
        { responseType: 'stream', headers: { Accept: 'text/event-stream' } },
      )
      return data
    } catch (err) {
      // On an HTTP error the body arrives as an unparsed stream (responseType
      // 'stream'), so the response interceptor couldn't classify it. Buffer it and
      // re-run the classifier to surface the typed error (NotFoundError, etc.).
      if (isAxiosError(err) && err.response && err.response.data instanceof Readable) {
        err.response.data = await streamToString(err.response.data)
        handleErrorResponse(err)
      }
      throw err
    }
  }

  private async consumeEventStream (
    logicalId: string,
    deploymentId: string,
    onProgress?: (progress: number) => void,
  ): Promise<ProjectDeployment> {
    const stream = await this.openEventStream(logicalId, deploymentId)

    return new Promise<ProjectDeployment>((resolve, reject) => {
      let buffer = ''
      let settled = false
      const settle = (action: () => void) => {
        if (settled) {
          return
        }
        settled = true
        stream.destroy()
        action()
      }

      stream.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8')
        let boundary = buffer.indexOf('\n\n')
        while (boundary !== -1) {
          const frame = parseSseFrame(buffer.slice(0, boundary))
          buffer = buffer.slice(boundary + 2)
          if (frame?.event === 'progress') {
            if (onProgress !== undefined && typeof frame.data?.progress === 'number') {
              onProgress(frame.data.progress)
            }
          } else if (frame?.event === 'complete') {
            settle(() => resolve(frame.data as ProjectDeployment))
          } else if (frame?.event === 'error') {
            const message = typeof frame.data?.message === 'string'
              ? frame.data.message
              : 'The deployment event stream reported an error.'
            settle(() => reject(new ProjectDeployFailedError(message)))
          }
          boundary = buffer.indexOf('\n\n')
        }
      })
      // Both a clean EOF before a terminal frame and a socket error (the common
      // mid-deploy drop, e.g. ECONNRESET) are interruptions eligible for reconnect.
      stream.on('end', () => settle(() => reject(new DeploymentStreamInterruptedError())))
      stream.on('error', () => settle(() => reject(new DeploymentStreamInterruptedError())))
    })
  }

  /**
   * @throws {ProjectNotFoundError} If the project does not exist.
   * @throws {NoImportableResourcesFoundError} If no importable resources were found.
   */
  async createImportPlan (logicalId: string, options?: ImportPlanOptions) {
    const payload = {
      filters: options?.filters,
      friends: options?.friends,
      auxiliaryTypes: options?.auxiliaryTypes,
    }
    try {
      const logicalIdParam = encodeURIComponent(logicalId)
      return await this.api.post<ImportPlan>(`/next/projects/${logicalIdParam}/imports`, payload, {
        params: {
          preview: options?.preview ?? false,
        },
      })
    } catch (err) {
      if (err instanceof NotFoundError) {
        if (/No importable resources were found/i.test(err.data.message)) {
          throw new NoImportableResourcesFoundError()
        }

        throw new ProjectNotFoundError(logicalId)
      }

      throw err
    }
  }

  /**
   * @throws {ProjectNotFoundError} If the project does not exist.
   */
  async findImportPlans (logicalId: string, { onlyUnapplied = false, onlyUncommitted = false } = {}) {
    try {
      const logicalIdParam = encodeURIComponent(logicalId)
      return await this.api.get<ImportPlan[]>(`/next/projects/${logicalIdParam}/imports`, {
        params: {
          onlyUnapplied,
          onlyUncommitted,
        },
      })
    } catch (err) {
      if (err instanceof NotFoundError) {
        throw new ProjectNotFoundError(logicalId)
      }

      throw err
    }
  }

  listImportPlans ({ onlyUnapplied = false, onlyUncommitted = false } = {}) {
    return this.api.get<ImportPlan[]>('/next/projects/imports', {
      params: {
        onlyUnapplied,
        onlyUncommitted,
      },
    })
  }

  /**
   * @throws {ImportPlanNotFoundError} If the import plan does not exist.
   * @throws {InvalidImportPlanStateError} If the operation is performed out of order.
   */
  async cancelImportPlan (importPlanId: string) {
    try {
      return await this.api.delete<void>(`/next/projects/imports/${importPlanId}`)
    } catch (err) {
      if (err instanceof ForbiddenError && !isAccountNotAccessible(err)) {
        throw new InvalidImportPlanStateError()
      }

      if (err instanceof NotFoundError) {
        throw new ImportPlanNotFoundError()
      }

      throw err
    }
  }

  /**
   * @throws {ImportPlanNotFoundError} If the import plan does not exist.
   * @throws {InvalidImportPlanStateError} If the operation is performed out of order.
   */
  async applyImportPlan (importPlanId: string) {
    try {
      return await this.api.post<void>(`/next/projects/imports/${importPlanId}/apply`)
    } catch (err) {
      if (err instanceof ForbiddenError && !isAccountNotAccessible(err)) {
        throw new InvalidImportPlanStateError()
      }

      if (err instanceof NotFoundError) {
        throw new ImportPlanNotFoundError()
      }

      throw err
    }
  }

  /**
   * @throws {ImportPlanNotFoundError} If the import plan does not exist.
   * @throws {InvalidImportPlanStateError} If the operation is performed out of order.
   */
  async commitImportPlan (importPlanId: string) {
    try {
      return await this.api.post<void>(`/next/projects/imports/${importPlanId}/commit`)
    } catch (err) {
      if (err instanceof ForbiddenError && !isAccountNotAccessible(err)) {
        throw new InvalidImportPlanStateError()
      }

      if (err instanceof NotFoundError) {
        throw new ImportPlanNotFoundError()
      }

      throw err
    }
  }
}

export default Projects
