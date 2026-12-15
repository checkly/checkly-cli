import { ValidationError } from '../../rest/errors.js'
import type { DeployResourceSync, ProjectSync } from '../../rest/projects.js'
import { stripContentHashes } from '../snapshot-service.js'

/**
 * The deploy payload as a Checkly API without the preview endpoint accepts it.
 *
 * `sourceFile`, each snapshot's `sha256` and a Playwright check's
 * `codeBundleSha256` were all added alongside that endpoint, and
 * `constructVariable` after it. Older deploy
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
  return {
    ...payload,
    resources: payload.resources.map(resource => {
      const stripped: DeployResourceSync = { ...resource }
      delete stripped.sourceFile
      delete stripped.constructVariable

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

/** The payload without any resource's `constructVariable`; a copy, the rest as it is. */
export function stripConstructVariables (payload: ProjectSync): ProjectSync {
  return {
    ...payload,
    resources: payload.resources.map(resource => {
      if (!('constructVariable' in resource)) {
        return resource
      }
      const stripped: DeployResourceSync = { ...resource }
      delete stripped.constructVariable
      return stripped
    }),
  }
}

/**
 * Sends payloads with each resource's `constructVariable` until an API
 * refuses the field, and without it from then on.
 *
 * An API older than the field rejects it as an unknown key, and one that
 * knows it may still refuse a value the CLI sends (a name or path it does
 * not take). Either way the bindings are a convenience the deploy can do
 * without: a 400 whose message names `constructVariable` at all has the
 * refused request sent once more without it, and every later one, so that
 * a deploy applies the payload its preview planned. Only this field goes:
 * unlike the older form `stripUnsupportedDeployFields` makes, the content
 * hashes stay, and the next deploy does not report every check that has
 * them as changed. A refusal that names another field is the caller's to
 * handle, also when it answers the resent request.
 */
export class ConstructVariableFallback {
  #refused = false

  /** `payload` as it goes out: without `constructVariable` once the field was refused. */
  #payload (payload: ProjectSync): ProjectSync {
    return this.#refused ? stripConstructVariables(payload) : payload
  }

  /**
   * `send(payload())`, and when that is refused because of
   * `constructVariable`, once more without it. `payload` is called for each
   * attempt, so it can build the payload afresh.
   */
  async send<T> (payload: () => ProjectSync, send: (payload: ProjectSync) => Promise<T>): Promise<T> {
    try {
      return await send(this.#payload(payload()))
    } catch (err) {
      if (this.#refused || !refusalMessage(err)?.includes('constructVariable')) {
        throw err
      }
      this.#refused = true
      return await send(this.#payload(payload()))
    }
  }
}
