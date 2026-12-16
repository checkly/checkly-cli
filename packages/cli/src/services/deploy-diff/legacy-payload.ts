import { ValidationError } from '../../rest/errors.js'
import type { DeployResourceSync, ProjectSync } from '../../rest/projects.js'
import { stripContentHashes } from '../snapshot-service.js'

/**
 * The deploy payload as a Checkly API without the preview endpoint accepts it.
 *
 * `sourceFile`, each snapshot's `sha256` and a Playwright check's
 * `codeBundleSha256` were all added alongside that endpoint, and
 * `constructVariable` and the project's `basePath` after it. Older deploy
 * schemas reject a key they do not know rather than ignoring it, so a CLI
 * talking to one has to take them back out — otherwise every deploy against
 * such an API fails validation.
 *
 * A snapshot with no storage key is dropped: it describes a file that has not
 * been uploaded, which only a preview accepts, and an older API has no
 * preview. Dropping the entry leaves the check's snapshots as they are rather
 * than failing the deploy.
 *
 * Returns a copy, so the caller can still send the full payload to an API that
 * does support the endpoint.
 *
 * Temporary by design: once every API a supported CLI talks to accepts these
 * fields, this function and its call site go away.
 */
export function stripUnsupportedDeployFields (payload: ProjectSync): ProjectSync {
  const withoutLater = stripLaterDeployFields(payload)
  return {
    ...withoutLater,
    resources: withoutLater.resources.map(resource => {
      const stripped: DeployResourceSync = { ...resource }
      delete stripped.sourceFile

      if (stripped.payload === null || typeof stripped.payload !== 'object') {
        return stripped
      }

      // The content hashes go the same way they do on a run request.
      stripped.payload = stripContentHashes(stripped.payload)

      const snapshots = stripped.payload.snapshots
      if (Array.isArray(snapshots)) {
        const uploaded = snapshots.filter((snapshot: { key?: string }) => typeof snapshot.key === 'string')
        if (uploaded.length || snapshots.length === 0) {
          // An empty array is meaningful — "this check has no snapshots" — and
          // has always been sent, so it is kept as it is. The key is dropped
          // only when every entry had to go, which would otherwise turn "none
          // of these are uploaded yet" into "this check has none".
          stripped.payload.snapshots = uploaded
        } else {
          delete stripped.payload.snapshots
        }
      }

      return stripped
    }),
  }
}

/**
 * The message of a 400 refusal of the payload; undefined for any other
 * error. A refusal whose body the client recognises arrives as a
 * {@link ValidationError}; one it does not arrives as the raw HTTP error.
 */
function refusalMessage (err: any): string | undefined {
  const status = err instanceof ValidationError ? 400 : err?.response?.status ?? err?.data?.statusCode
  if (status !== 400) {
    return undefined
  }
  return String(err?.data?.message ?? err?.response?.data?.message ?? err?.message ?? '')
}

/**
 * Whether the API refused a payload because of a field its schema does not
 * know: a 400 whose message names one of `fields` as not allowed. Any other
 * 400, including a bad value for one of these very fields, describes a
 * problem leaving the field out would not fix, or would hide.
 */
export function rejectsUnknownField (err: any, fields: readonly string[]): boolean {
  const message = refusalMessage(err)
  return message !== undefined && message.includes('is not allowed') && fields.some(field => message.includes(field))
}

/** The project without its `basePath`; the project itself when it has none. */
function withoutBasePath (project: ProjectSync['project']): ProjectSync['project'] {
  if (!('basePath' in project)) {
    return project
  }
  const rest = { ...project }
  delete rest.basePath
  return rest
}

/**
 * The deploy-only fields that came after the preview endpoint, as a refusal
 * names them: each resource's `constructVariable` and the project's
 * `basePath`.
 */
const LATER_DEPLOY_FIELDS = ['constructVariable', 'project.basePath'] as const

type LaterDeployField = typeof LATER_DEPLOY_FIELDS[number]

/**
 * The payload without the later deploy `fields` (by default all of
 * `LATER_DEPLOY_FIELDS`): no resource's `constructVariable`, no project
 * `basePath`; a copy, the rest as it is.
 */
export function stripLaterDeployFields (
  payload: ProjectSync,
  fields: Iterable<LaterDeployField> = LATER_DEPLOY_FIELDS,
): ProjectSync {
  const strip = new Set(fields)
  if (strip.size === 0) {
    return payload
  }
  return {
    ...payload,
    project: strip.has('project.basePath') ? withoutBasePath(payload.project) : payload.project,
    resources: payload.resources.map(resource => {
      if (!strip.has('constructVariable') || !('constructVariable' in resource)) {
        return resource
      }
      const stripped: DeployResourceSync = { ...resource }
      delete stripped.constructVariable
      return stripped
    }),
  }
}

/**
 * Sends payloads with the deploy-only fields that came after the preview
 * endpoint (each resource's `constructVariable`, the project's `basePath`),
 * leaving out each one an API has refused, from then on.
 *
 * An API older than the fields rejects them as unknown keys, and one that
 * knows them may still refuse a value the CLI sends (a name or path it does
 * not take). Either way they are a convenience for code Checkly generates
 * later, which the deploy can do without: a 400 whose message names one of
 * them has the refused request sent once more without the field(s) it
 * names, and every later one, so that a deploy applies the payload its
 * preview planned. Only the named field goes, since the backend clears a
 * field a deploy omits (Export to Code then infers the folder or uses no
 * variable) until a later deploy sends it again: a refused value of one
 * must not clear the other. An API that knows neither and reports one
 * unknown key at a time refuses the resent request for the other, which is
 * then left out too and the request sent a second time. Unlike the older
 * form `stripUnsupportedDeployFields` makes, the content hashes stay, and
 * the next deploy does not report every check that has them as changed. A
 * refusal that names another field, or only fields already left out, is
 * the caller's to handle.
 */
export class LaterDeployFieldsFallback {
  readonly #refused = new Set<LaterDeployField>()

  /**
   * `send(payload())` without the later fields refused so far; when that is
   * refused because of a later field not yet left out, once more without
   * it, at most once per field. `payload` is called for each attempt, so it
   * can build the payload afresh.
   */
  async send<T> (payload: () => ProjectSync, send: (payload: ProjectSync) => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await send(stripLaterDeployFields(payload(), this.#refused))
      } catch (err) {
        const message = refusalMessage(err)
        const named = LATER_DEPLOY_FIELDS.filter(field => !this.#refused.has(field) && message?.includes(field))
        if (named.length === 0) {
          throw err
        }
        for (const field of named) {
          this.#refused.add(field)
        }
      }
    }
  }
}
