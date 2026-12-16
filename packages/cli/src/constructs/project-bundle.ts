import * as path from 'node:path'
import { Bundle, Construct } from './construct.js'
import { Project, Resources } from './project.js'
import type { ConstructVariables } from '../services/deploy-diff/variable-names.js'
import type { DeployConstructVariable } from '../rest/projects.js'

export type ResourceDataBundle<T> = {
  construct: T
  bundle: Bundle
}

export type ProjectDataBundle = {
  [x in keyof Resources]: Record<string, ResourceDataBundle<Resources[x]>>
}

export interface ProjectSynthesizeOptions {
  /**
   * Absolute path of the git repository root. When set, every resource
   * reports the file that declares it as a `sourceFile` relative to this
   * root, so Checkly can open pull requests against the right file.
   */
  repoRoot?: string
  /**
   * The variable each construct of the `BOUND_TYPES` is bound to in the
   * user's code (`constructVariables`), keyed `<type>:<logicalId>`. With
   * `repoRoot`, each construct that has one reports it as its
   * `constructVariable`, so code Checkly generates can refer to the
   * construct by that variable, or declare it under that variable.
   */
  constructVariables?: ConstructVariables
  /**
   * The project's base path (`Session.basePath`) as an absolute path: the
   * folder a check's stored script paths and a Playwright check suite's
   * working directory are relative to. With `repoRoot`, the project reports
   * it as its `basePath` relative to the repository root (see
   * `pathInRepository`), so code Checkly generates can place those files in
   * the repository. A deploy sets it; nothing else sends it.
   */
  absoluteBasePath?: string
}

/**
 * `target` relative to the repository root, with posix separators, `''` for
 * the root itself; `undefined` when either path is unknown or `target` lies
 * outside the repository: a leading `..` segment, or an absolute result (a
 * different Windows drive). A checkout reached through a symbolic link that
 * the repository root resolves through is outside by this rule. A deploy
 * sends the project's base path this way, so that it and the resources'
 * `sourceFile` (`resolveSourceFile`) are sent or left out together.
 *
 * @param platformPath this is for testing purposes only so we can exercise
 * Windows path handling on Linux / Darwin
 */
export function pathInRepository (
  repoRoot: string | undefined,
  target: string | undefined,
  platformPath: path.PlatformPath = path,
): string | undefined {
  if (!repoRoot || !target) {
    return undefined
  }
  const relativePath = platformPath.relative(repoRoot, target)
  const escapesRoot = relativePath === '..' || relativePath.startsWith(`..${platformPath.sep}`)
  if (escapesRoot || platformPath.isAbsolute(relativePath)) {
    return undefined
  }
  return relativePath.split(platformPath.sep).join(path.posix.sep)
}

/**
 * The construct's declaring file relative to the repository root, with posix
 * separators; `undefined` when either path is unknown or the file lives
 * outside the repository.
 *
 * @param platformPath this is for testing purposes only so we can exercise
 * Windows path handling on Linux / Darwin
 */
export function resolveSourceFile (
  repoRoot: string | undefined,
  checkFileAbsolutePath: string | undefined,
  platformPath: path.PlatformPath = path,
): string | undefined {
  // An empty result means the file is the root itself, which cannot be opened
  // as a file in the repository.
  return pathInRepository(repoRoot, checkFileAbsolutePath, platformPath) || undefined
}

/** The longest `constructVariable.file` Checkly accepts. */
const MAX_CONSTRUCT_VARIABLE_FILE_LENGTH = 4096

/**
 * Whether Checkly takes `file` as a path inside the repository as it is: no
 * longer than it accepts, and without a backslash, a control character or
 * an empty segment, which it refuses or would read as another path.
 */
function isSendableFile (file: string): boolean {
  // eslint-disable-next-line no-control-regex
  return file.length <= MAX_CONSTRUCT_VARIABLE_FILE_LENGTH && !/[\x00-\x1f\x7f\\]/.test(file)
    && !file.split('/').includes('')
}

/**
 * A construct's variable as the deploy envelope carries it, its file relative
 * to the repository root like `sourceFile`; `undefined` when the construct
 * has none, its file cannot be told relative to the root, or Checkly would
 * not take that path (`isSendableFile`).
 */
export function resolveConstructVariable (
  repoRoot: string | undefined,
  variables: ConstructVariables | undefined,
  type: string,
  logicalId: string,
): DeployConstructVariable | undefined {
  const variable = variables?.get(`${type}:${logicalId}`)
  if (variable === undefined) {
    return undefined
  }
  const file = resolveSourceFile(repoRoot, variable.filePath)
  return file === undefined || !isSendableFile(file)
    ? undefined
    : {
        name: variable.name,
        file,
        kind: variable.kind,
        ...(variable.local !== undefined ? { local: variable.local } : {}),
      }
}

export class ProjectBundle implements Bundle {
  project: Project
  data: ProjectDataBundle

  constructor (project: Project, data: ProjectDataBundle) {
    this.project = project
    this.data = data
  }

  private synthesizeRecord (
    record: Record<string, ResourceDataBundle<Construct>>,
    { repoRoot, constructVariables }: ProjectSynthesizeOptions,
  ) {
    return Object.entries(record)
      .map(([key, { construct, bundle }]) => {
        const sourceFile = resolveSourceFile(repoRoot, construct.checkFileAbsolutePath)
        const constructVariable = resolveConstructVariable(repoRoot, constructVariables, construct.type, key)
        return {
          logicalId: key,
          type: construct.type,
          physicalId: construct.physicalId,
          member: construct.member,
          payload: bundle.synthesize(),
          // Only present when known, so older backends see an unchanged
          // envelope.
          ...(sourceFile !== undefined ? { sourceFile } : {}),
          ...(constructVariable !== undefined ? { constructVariable } : {}),
        }
      })
  }

  synthesize (options: ProjectSynthesizeOptions = {}) {
    const synthesized = this.project.synthesize()
    const basePath = pathInRepository(options.repoRoot, options.absoluteBasePath)
    return {
      ...synthesized,
      // Only present when known, so older backends see an unchanged envelope.
      project: basePath !== undefined ? { ...synthesized.project, basePath } : synthesized.project,
      resources: [
        // The order in which resources are defined here is important. If
        // resource A may include references to resource B, it should occur
        // later than resource B.
        ...this.synthesizeRecord(this.data['status-page-service'], options),
        ...this.synthesizeRecord(this.data['status-page'], options),
        // v3: components reference their page (and parent group), rules
        // reference the page and components. Declaration order keeps parents
        // before children within components.
        ...this.synthesizeRecord(this.data['status-page-component'], options),
        ...this.synthesizeRecord(this.data['status-page-automation-rule'], options),
        ...this.synthesizeRecord(this.data['check-group'], options),
        ...this.synthesizeRecord(this.data.check, options),
        ...this.synthesizeRecord(this.data['alert-channel'], options),
        ...this.synthesizeRecord(this.data['alert-channel-subscription'], options),
        ...this.synthesizeRecord(this.data['maintenance-window'], options),
        ...this.synthesizeRecord(this.data['private-location'], options),
        ...this.synthesizeRecord(this.data['private-location-check-assignment'], options),
        ...this.synthesizeRecord(this.data['private-location-group-assignment'], options),
        ...this.synthesizeRecord(this.data.dashboard, options),
      ],
    }
  }
}
