import path, { dirname } from 'node:path'

import { CaseFormat, GeneratedFile, IdentifierValue, cased } from '../../../sourcegen/index.js'
import { ProgramFile, StaticAuxiliaryFile } from '../../../sourcegen/program.js'
import { isSafeSnippetFilename, parseSnippetDependencies } from './snippet.js'
import type { ConstructExport } from '../../session.js'
import type { CheckConfigDefaults } from '../../../services/checkly-config-loader.js'
import type { FriendResourceSync } from '../../../rest/projects.js'

export class MissingContextVariableMappingError extends Error {}

export abstract class VariableLocator {
  id: IdentifierValue
  filePath: string

  constructor (id: IdentifierValue, filePath: string) {
    this.id = id
    this.filePath = filePath
  }
}

export class GeneratedVariableLocator extends VariableLocator {
  file: GeneratedFile

  constructor (id: IdentifierValue, file: GeneratedFile) {
    super(id, file.path)
    this.file = file
  }
}

/**
 * A construct another file of the project exports. `id` is the local name
 * generated code binds it to; `imported` is the name the file exports it by,
 * `'default'` for a default export.
 */
export class FriendVariableLocator extends VariableLocator {
  imported: string

  constructor (id: IdentifierValue, filePath: string, imported: string) {
    super(id, filePath)
    this.imported = imported
  }
}

const CHECKLY_IMPORT_FILENAME_TAG_PREFIX = 'checkly-import-filename:'

export interface FilenameOptions {
  tags?: string[]
  isolate?: boolean
  unique?: boolean
  contentKey?: string
  case?: CaseFormat
}

/**
 * A file name taken from a resource's tag, with `/` separators, or
 * `undefined` if it would not stay below the directory it is joined to. It
 * may name subdirectories (`team/orders`), but not an absolute path (`/x`,
 * `C:x`, `\\server\share`), a `..` segment, an empty segment, or a NUL.
 */
function relativeFilename (name: string): string | undefined {
  const normalized = name.replace(/\\/g, '/')
  if (normalized.includes('\0') || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    return undefined
  }
  const segments = normalized.split('/')
  if (segments.some(segment => segment === '' || segment === '..')) {
    return undefined
  }
  return normalized
}

const splitExt = (filePath: string): [string, string] => {
  const { dir, base } = path.parse(filePath)
  // Remove all extensions even if there are multiple.
  const index = base.indexOf('.')
  return index !== -1
    ? [path.join(dir, base.slice(0, index)), base.slice(index)]
    : [filePath, '']
}

export class FilePath {
  fullPath: string
  readonly #supportDirectory: string | undefined

  /**
   * @param supportDirectory Where the construct's own support files go; see
   * `supportDirectory`. Absent, they go next to the construct file.
   */
  constructor (fullPath: string, supportDirectory?: string) {
    this.fullPath = fullPath
    this.#supportDirectory = supportDirectory
  }

  get extless (): string {
    const [value] = splitExt(this.fullPath)
    return value
  }

  /**
   * The directory a construct's own support files (scripts, local snippet
   * aliases, a dashboard's style) go to: the construct file's directory,
   * unless the path came from `ContextOptions.constructFilePath`, which gives
   * every construct a directory of its own (see `Context.constructFilePath`).
   */
  get supportDirectory (): string {
    return this.#supportDirectory ?? path.dirname(this.fullPath)
  }

  /**
   * The path, without extensions, of the construct's spec file: next to the
   * construct file and named after it, or inside its own support directory
   * when it has one (`foo/foo` for `foo.check.ts`). Its name may hold dots
   * (`api.v1/api.v1`); `Program.staticSpecFile` adds the suffix whatever
   * the name looks like.
   */
  get specPath (): string {
    return this.#supportDirectory === undefined
      ? this.extless
      : path.join(this.#supportDirectory, path.basename(this.#supportDirectory))
  }
}

// Where the codegen puts what resources share, lower-cased for
// `Context.constructFilePath`'s comparisons: the snippets (`snippetFilePath`),
// the `secrets` file of `secret()` references (`key-value-pair-codegen.ts`)
// and the project's config (`generateChecklyConfigFile`).
const SHARED_SNIPPETS = 'snippets'
const SHARED_FILES = ['secrets.ts', 'checkly.config.ts']

/**
 * The support directory of a construct file named by the caller (see
 * `Context.constructFilePath`): the file's path without its extension and a
 * `.check` suffix, so `checks/foo.check.ts` gets `checks/foo`, and a name
 * with dots of its own (`a.b.check.ts`) keeps them (`a.b`).
 */
function supportDirectoryOf (filePath: string): string {
  const { dir, name } = path.parse(filePath)
  return path.join(dir, name.endsWith('.check') ? name.slice(0, -'.check'.length) : name)
}

/**
 * Creates a usable variable name from a fixed base component and a variable
 * name component.
 *
 * In order to keep variable names short and sensible, the base component
 * may or may not be included in the final result if its value is deemed
 * redundant.
 *
 * @example
 * formatVariable('group', 'Website Group') === 'websiteGroup'
 * formatVariable('group', 'Production') === 'productionGroup'
 * formatVariable('alert', 'ops email') === 'opsEmailAlert'
 * formatVariable('location', 'Office Rack #12') === 'officeRack12Location'
 * @param base Fixed base component
 * @param name Variable component
 * @returns Formatted variable name
 */
export function formatVariable (base: string, name: string): string {
  let prefix = cased(name, 'camelCase')

  // Even camelcased, the prefix may start with a number. Get rid of it.
  if (/^[0-9]+/.test(prefix)) {
    prefix = prefix.replace(/^[0-9]+/, '')
    prefix = cased(prefix, 'camelCase')
  }

  // Allow pretty long variables but set a hard limit. Limit does not include
  // the suffix.
  if (prefix.length > 64) {
    prefix = prefix.slice(0, 64)
  }

  // The name might consist of characters that all get stripped out. If so,
  // just use the base.
  if (prefix === '') {
    return cased(base, 'camelCase')
  }

  // Maybe the resource name already starts with the base. Can happen if the
  // resource name is "Group #123" and base is "group", which would result in
  // "group123Group" if the normal suffix was added. Instead, don't add the
  // suffix.
  if (prefix.startsWith(base)) {
    return prefix
  }

  const suffix = cased(base, 'PascalCase')

  // Maybe the resource name already includes the base. For example,
  // if the resource name is "My Group" and the base "group", that would
  // then result in "myGroupGroup" which is weird. If so skip the suffix.
  if (prefix.endsWith(suffix)) {
    return prefix
  }

  return prefix + suffix
}

/**
 * The base each referenceable resource type's variable is named after
 * (`formatVariable(base, name)`): a group named "Production" becomes
 * `productionGroup`.
 */
export const VARIABLE_BASES = {
  'check-group': 'group',
  'alert-channel': 'alert',
  'private-location': 'location',
  'status-page': 'page',
  'status-page-service': 'service',
  'status-page-component': 'component',
} as const satisfies Readonly<Record<string, string>>

/**
 * The variable name `checkly import` gives a construct that has none in the
 * user's code: derived from its name, else from its logical id.
 */
export function constructVariableName (
  type: keyof typeof VARIABLE_BASES,
  name: unknown,
  logicalId: string,
): string {
  return formatVariable(VARIABLE_BASES[type], typeof name === 'string' && name !== '' ? name : logicalId)
}

/**
 * The name a registered construct's variable gets: a resource name to derive
 * an identifier from, or an identifier to use as it is, such as the name the
 * construct already has in the user's code.
 */
export type VariableName = string | { identifier: string }

function variableFor (base: string, name: VariableName): string {
  return typeof name === 'string' ? formatVariable(base, name) : name.identifier
}

/**
 * What a masked value prints as: never an empty string, which could pass for
 * a value. Only a string the preview itself wrote (`ContextOptions.maskedValues`)
 * is ever printed back for a secret; a value that merely looks masked is not.
 */
export const MASKED_VALUE = '********'

export interface ContextOptions {
  /**
   * Set by the deploy preview's renderer, never by an import: the exact
   * strings the preview wrote over masked values. A `secret: true` variable
   * then prints such a value as a string literal beside `secret: true`,
   * instead of a generated `secret()` reference, so the two sides of a
   * preview can differ where the secret moved. Any other value prints as the
   * plain mask, never as itself.
   */
  maskedValues?: ReadonlySet<string>
  /**
   * Set when the code being rendered already exists (a deploy preview, the
   * write-back), never by an import: the properties that code spells out,
   * as dotted paths from the construct's options (`muted`,
   * `request.skipSSL`, `retryStrategy.maxRetries`, and for a list element
   * with a literal key, `headers[Authorization].locked`, the key taken as
   * it is). A codegen writes
   * such a property even when its value is the default it would otherwise
   * leave out, so that a property the author wrote down does not vanish
   * from a rendering, or read as added or removed in a diff, because its
   * value happens to be the default.
   */
  spelledOut?: ReadonlySet<string>
  /**
   * The `checks` defaults of the project the generated code will live in,
   * which a generated check falls back to for a property it leaves out (see
   * `projectDefaultsFor` in `check-codegen.ts`). `{}` stands for a project
   * that sets none, where an omitted property means the backend default.
   *
   * Absent, the project is unknown, so a codegen cannot tell which omissions
   * are safe: every check property a project default could fill in is then
   * written out even at its default value, and an empty relation or variable
   * list is written as `[]`.
   */
  projectDefaults?: ProjectDefaults
  /**
   * The names of resources a generated construct refers to by ID because the
   * code being generated does not declare them, keyed by resource type and
   * then by physical ID (as a string). A `fromId()` reference to a named
   * resource carries the name in a trailing comment, so that a reader can
   * tell what the ID stands for.
   */
  referencedNames?: ReferencedNames
  /**
   * The slug names of the private locations the project the code is
   * generated for declares, whether it exports them or not. A slug string in
   * a check's or group's `privateLocations` fails the deploy when the project
   * declares a private location with that slug, so a reference to such a
   * location is never written as its slug (see
   * `lookupAuxiliaryPrivateLocationSlug`). Absent, the project is taken to
   * declare none.
   */
  declaredPrivateLocationSlugs?: ReadonlySet<string>
  /**
   * Set by the export entries (`generateConstructFiles`,
   * `generateConstructDiff`), never by the deploy preview or `checkly
   * import`: where a Playwright check suite's `playwrightConfigPath` is
   * rebased to, with a placeholder when the suite names no config. Absent,
   * the stored path is written as it is. The rule is explained at
   * `PlaywrightCheckCodegen` (`constructs/playwright-check-codegen.ts`).
   */
  playwrightConfigRelativeTo?: PlaywrightConfigRelativeTo
  /**
   * Set by `generateConstructFiles` from `GenerateOptions.constructFilePath`,
   * never by `checkly import` or the deploy preview: the construct file a
   * resource is written to, relative to the root of the generated code and
   * with its extension. It must answer for every resource that has a
   * construct file of its own. See `Context.constructFilePath`.
   */
  constructFilePath?: (resource: CodegenResource) => string | undefined
  /**
   * Set by `generateConstructFiles` from `GenerateOptions.blankSecrets`,
   * never by `checkly import`: a secret variable, header or query parameter,
   * and a locked one whose value the reader may not see, is written with an
   * empty string as its value (`{ key, value: '', secret: true }`), instead
   * of a `secret('KEY')` reference from a generated `secrets` file, which
   * fails to load unless `CHECKLY_SECRET_<KEY>` is set.
   */
  blankSecrets?: boolean
  /**
   * Set by `generateConstructFiles` from
   * `GenerateOptions.secretEnvironmentVariables`, never by `checkly import`:
   * the environment variable a resource's credential field is read from in
   * the generated code instead of being written as a literal, or
   * `undefined` to write the value. Asked only about alert channels; see
   * `GenerateOptions.secretEnvironmentVariables`.
   */
  secretEnvironmentVariables?: (type: string, physicalId: string | number, field: string) => string | undefined
}

/**
 * A resource as `generateIntoProgram` hands it to the codegens: what
 * `ContextOptions.constructFilePath` is asked about.
 */
export interface CodegenResource {
  type: string
  logicalId: string
  physicalId?: string | number
  payload: unknown
}

/**
 * Where an export rebases a Playwright check suite's config path to: the
 * directory of the file being written, or a given directory relative to the
 * root of the generated code with `/` separators. See
 * `ContextOptions.playwrightConfigRelativeTo`.
 */
export type PlaywrightConfigRelativeTo = 'generated-file' | { directory: string }

/**
 * The project-level check defaults of a `checkly.config`: the shared `checks`
 * section and the sections for browser and multi-step checks.
 */
export interface ProjectDefaults {
  checks?: CheckConfigDefaults
  browserChecks?: CheckConfigDefaults
  multiStepChecks?: CheckConfigDefaults
}

/**
 * The resource types a generated construct can refer to with `fromId()`: the
 * same types an import plan can name as friends.
 */
export type ReferencedResourceType = FriendResourceSync['type']

export type ReferencedNames = Partial<Record<ReferencedResourceType, Readonly<Record<string, string>>>>

/**
 * The child keys under a prefix among dotted paths: `retryStrategy` picks
 * `maxRetries` out of `retryStrategy.maxRetries`. A bracketed element key
 * (`headers[x.trace].locked`) is opaque: the dots inside it do not separate
 * segments, so `request` has the child `headers[x.trace]`.
 */
export function pathsUnder (paths: ReadonlySet<string>, prefix: string): string[] {
  const children: string[] = []
  for (const path of paths) {
    if (!path.startsWith(`${prefix}.`)) {
      continue
    }
    const rest = path.slice(prefix.length + 1)
    let end = 0
    let depth = 0
    while (end < rest.length && (depth > 0 || rest[end] !== '.')) {
      depth += rest[end] === '[' ? 1 : rest[end] === ']' ? -1 : 0
      end += 1
    }
    const child = rest.slice(0, end)
    if (!children.includes(child)) {
      children.push(child)
    }
  }
  return children
}

function snippetFilenameCase (name: string): CaseFormat {
  return isSafeSnippetFilename(name) ? 'identity' : 'kebab-case'
}

/**
 * For each file `content` requires as a snippet, the names a snippet file
 * may be registered under for it: with or without an extension.
 */
function requiredSnippetCandidates (content: string, sameFolder: boolean): string[][] {
  return parseSnippetDependencies(content, sameFolder ? './' : undefined).map(filename => {
    const { name } = path.parse(filename)
    return [
      name,
      filename,
      `${name}.ts`,
      `${name}.js`,
      `${filename}.ts`,
      `${filename}.js`,
    ]
  })
}

/** The generation of a status page: v2 (`StatusPage`) or v3 (`StatusPageV3`). */
export type StatusPageVersion = 2 | 3

export class Context {
  readonly maskedValues: ReadonlySet<string> | undefined
  readonly #spelledOut: ReadonlySet<string>
  /** See `ContextOptions.projectDefaults`; `undefined` when the project is unknown. */
  readonly projectDefaults: ProjectDefaults | undefined
  readonly #referencedNames: ReferencedNames
  readonly #declaredPrivateLocationSlugs: ReadonlySet<string>
  /** See `ContextOptions.playwrightConfigRelativeTo`; `undefined` outside an export. */
  readonly playwrightConfigRelativeTo: PlaywrightConfigRelativeTo | undefined

  readonly #constructFilePath: ((resource: CodegenResource) => string | undefined) | undefined
  /** See `ContextOptions.blankSecrets`. */
  readonly blankSecrets: boolean
  readonly #secretEnvironmentVariables: ContextOptions['secretEnvironmentVariables']
  #currentResource: CodegenResource | undefined
  // The construct file and support directory `constructFilePath` gave each
  // resource (`type:logicalId`), normalized and in lower case, so that paths
  // differing only in case, which meet on a case-insensitive file system,
  // count as the same.
  #claims = new Map<string, { file: string, directory: string }>()

  constructor (options: ContextOptions = {}) {
    this.#constructFilePath = options.constructFilePath
    this.blankSecrets = options.blankSecrets ?? false
    this.#secretEnvironmentVariables = options.secretEnvironmentVariables
    this.maskedValues = options.maskedValues
    this.playwrightConfigRelativeTo = options.playwrightConfigRelativeTo
    this.#spelledOut = options.spelledOut ?? new Set()
    this.projectDefaults = options.projectDefaults
    this.#referencedNames = options.referencedNames ?? {}
    this.#declaredPrivateLocationSlugs = options.declaredPrivateLocationSlugs ?? new Set()
  }

  /**
   * The name of a resource referenced by ID, if known: from
   * `ContextOptions.referencedNames`, or else as registered with
   * `registerReferencedName`.
   */
  referencedName (type: ReferencedResourceType, physicalId: string | number): string | undefined {
    const names = this.#referencedNames[type]
    const key = String(physicalId)
    return names !== undefined && Object.hasOwn(names, key)
      ? names[key]
      : this.#registeredNames.get(`${type}\0${key}`)
  }

  /**
   * Records the name of a resource the code may refer to by ID, such as an
   * auxiliary status page. A name `ContextOptions.referencedNames` gives
   * takes precedence, and the first registration of a resource wins.
   */
  registerReferencedName (type: ReferencedResourceType, physicalId: string | number, name: string): void {
    const key = `${type}\0${String(physicalId)}`
    if (!this.#registeredNames.has(key)) {
      this.#registeredNames.set(key, name)
    }
  }

  /** Whether the code being rendered spells out the property at `path` (see `ContextOptions.spelledOut`). */
  spelledOut (path: string): boolean {
    return this.#spelledOut.has(path)
  }

  /** The spelled-out properties directly under `prefix`, for a codegen that takes a list rather than a context. */
  spelledOutUnder (prefix: string): string[] {
    return pathsUnder(this.#spelledOut, prefix)
  }

  /**
   * Whether a value is one of the stand-ins the preview wrote over a secret.
   * Such a value is unknown to the codegen: it is never parsed for a
   * credential inside it and never held against an import-safety rule.
   * Where a codegen would derive a prop from the real value, it prints the
   * stand-in as that prop instead, so the preview shows the mask, and its
   * change note, in the prop's place. Under an import no value is ever
   * masked.
   */
  isMasked (value: unknown): boolean {
    return typeof value === 'string' && this.maskedValues !== undefined && this.maskedValues.has(value)
  }

  #alertChannelVariablesByPhysicalId = new Map<number, GeneratedVariableLocator>()
  #alertChannelFriendVariablesByPhysicalId = new Map<number, FriendVariableLocator>()

  #checkAlertChannelPhysicalIdsByPhysicalId = new Map<string, number[]>()
  #checkPrivateLocationPhysicalIdsByPhysicalId = new Map<string, string[]>()

  #checkGroupAlertChannelPhysicalIdsByPhysicalId = new Map<number, number[]>()
  #checkGroupPrivateLocationPhysicalIdsByPhysicalId = new Map<number, string[]>()
  #checkGroupVariablesByPhysicalId = new Map<number, GeneratedVariableLocator>()
  #checkGroupFriendVariablesByPhysicalId = new Map<number, FriendVariableLocator>()

  #privateLocationVariablesByPhysicalId = new Map<string, GeneratedVariableLocator>()
  #privateLocationFriendVariablesByPhysicalId = new Map<string, FriendVariableLocator>()
  #auxiliaryPrivateLocationSlugsByPhysicalId = new Map<string, string>()

  #statusPageServiceVariablesByPhysicalId = new Map<string, GeneratedVariableLocator>()
  #statusPageServiceFriendVariablesByPhysicalId = new Map<string, FriendVariableLocator>()

  #statusPageVariablesByPhysicalId = new Map<string, GeneratedVariableLocator>()
  #statusPageFriendVariablesByPhysicalId = new Map<string, FriendVariableLocator>()
  #statusPageVersionsByPhysicalId = new Map<string, StatusPageVersion>()
  #registeredNames = new Map<string, string>()

  #statusPageComponentVariablesByPhysicalId = new Map<string, GeneratedVariableLocator>()
  #statusPageComponentFriendVariablesByPhysicalId = new Map<string, FriendVariableLocator>()

  #knownSecrets = new Set<string>()

  #knownFilePaths = new Map<string, number>()
  #filePathContentKeys = new Map<string, string>()

  #auxiliarySnippetFilesByPhysicalId = new Map<number, ProgramFile>()
  #auxiliarySnippetFilesByFilename = new Map<string, ProgramFile>()
  #usedAuxiliarySnippetFiles = new Set<ProgramFile>()
  #refusedSnippetsByPhysicalId = new Map<number, Error>()
  #refusedSnippetsByFilename = new Map<string, Error>()

  #reservedIdentifiersByFilePath = new Map<string, Map<string, VariableLocator>>()

  #reserveIdentifierForLocator (
    filePath: string,
    locator: VariableLocator,
  ): IdentifierValue {
    const fileVariables = this.#reservedIdentifiersByFilePath.get(filePath)
      ?? new Map<string, VariableLocator>()

    this.#reservedIdentifiersByFilePath.set(filePath, fileVariables)

    const name = locator.id.value

    // First use? Let it through.
    const existingLocator = fileVariables.get(name)
    if (existingLocator === undefined) {
      fileVariables.set(name, locator)
      return locator.id
    }

    // If we're reserving an identifier for the same locator as earlier, let
    // it through. The same identifier will work for our purposes.
    if (existingLocator === locator) {
      return locator.id
    }

    // Nth use? Try to find the next available number, keeping in mind the
    // possibility that someone may have separately reserved a variable with
    // the same counter value at the end, which can happen if the base
    // variable name includes a number.
    //
    // Starts counting from 2 (first use has no counter appended).
    for (let nth = 2; ; nth += 1) {
      const newName = `${name}${nth}`

      const existingLocator = fileVariables.get(newName)
      if (existingLocator === undefined) {
        fileVariables.set(newName, locator)
        return new IdentifierValue(newName)
      }

      if (existingLocator === locator) {
        return new IdentifierValue(newName)
      }
    }
  }

  filePath (parent: string, hint: string, options?: FilenameOptions): FilePath {
    let filename = cased(hint, options?.case ?? 'kebab-case')

    if (options?.tags !== undefined) {
      for (const tag of options.tags) {
        if (tag.startsWith(CHECKLY_IMPORT_FILENAME_TAG_PREFIX)) {
          // A name that would leave `parent` is ignored, and the file is
          // named after the hint instead.
          const tagged = relativeFilename(tag.slice(CHECKLY_IMPORT_FILENAME_TAG_PREFIX.length))
          if (tagged !== undefined) {
            filename = tagged
          }
          break
        }
      }
    }

    const [base, ext] = splitExt(filename)

    const parts = [parent]
    if (options?.isolate) {
      parts.push(base)
    }

    parts.push(filename)

    let candidate = path.join(...parts)

    do {
      let counter = this.#knownFilePaths.get(candidate) ?? 0

      let satisfied = true

      // If we wanted a unique match and this isn't the first time we've seen
      // the candidate, we're not satisfied.
      if (counter !== 0 && options?.unique) {
        satisfied = false
      }

      // A content key attempts to differentiate between files based on a
      // representative value of their contents. If we've previously found
      // the candidate path but it had a different content key, we're
      // not satisfied, even if a unique match was not requested.
      if (options?.contentKey !== undefined) {
        const currentKey = this.#filePathContentKeys.get(candidate)
        if (currentKey !== undefined) {
          if (currentKey !== options.contentKey) {
            satisfied = false
          }
        } else {
          this.#filePathContentKeys.set(candidate, options.contentKey)
        }
      }

      if (!satisfied || counter === 0) {
        counter += 1
      }

      this.#knownFilePaths.set(candidate, counter)

      if (satisfied) {
        return new FilePath(candidate)
      }

      parts.pop()

      const nthBase = base + '-' + counter

      if (options?.isolate) {
        parts.pop()
        parts.push(nthBase)
      }

      parts.push(nthBase + ext)

      candidate = path.join(...parts)
    // eslint-disable-next-line no-constant-condition
    } while (true)
  }

  /**
   * Runs `fn` with `resource` as the resource being generated, which
   * `constructFilePath` asks `ContextOptions.constructFilePath` about.
   */
  generating<T> (resource: CodegenResource, fn: () => T): T {
    const previous = this.#currentResource
    this.#currentResource = resource
    try {
      return fn()
    } catch (err) {
      // A resource that fails, in `prepare` or in `gencode`, gives back the
      // path it claimed, for the resources judged after it.
      this.#claims.delete(`${resource.type}:${resource.logicalId}`)
      throw err
    } finally {
      this.#currentResource = previous
    }
  }

  /**
   * The file a resource's construct is written to. Without
   * `ContextOptions.constructFilePath`, the codegen's own choice
   * (`filePath`). With it, the path it gives for the resource being
   * generated (see `generating`), and the construct's own support files go
   * to a directory named after the file (`FilePath.supportDirectory`:
   * `checks/foo/setup-script.ts` for `checks/foo.check.ts`), so that two
   * constructs written to one directory never share a support file.
   * Snippets the account shares stay where `snippetFilePath` puts them.
   *
   * @throws Error if the option gives no path for the resource, or one that
   * is absolute, leaves the root (`..`), has no extension or no name before
   * it, or meets another resource's files or the shared ones (see
   * `GenerateOptions.constructFilePath`).
   */
  constructFilePath (parent: string, hint: string, options?: FilenameOptions): FilePath {
    const resource = this.#currentResource
    if (this.#constructFilePath === undefined || resource === undefined) {
      return this.filePath(parent, hint, options)
    }
    const owner = `${resource.type}:${resource.logicalId}`

    const chosen = this.#constructFilePath(resource)
    if (chosen === undefined) {
      throw new Error(`No construct file path was given for resource '${owner}'.`)
    }
    const relative = relativeFilename(chosen)
    if (relative === undefined || path.extname(relative) === '') {
      throw new Error(`Invalid construct file path '${chosen}': it must be relative to the root, `
        + `stay below it and have an extension.`)
    }
    const fullPath = path.normalize(relative)
    const supportDirectory = supportDirectoryOf(fullPath)
    if (path.basename(supportDirectory) === '' || supportDirectory === path.dirname(fullPath)) {
      throw new Error(`Invalid construct file path '${chosen}': it needs a name before its extension.`)
    }

    const file = fullPath.toLowerCase()
    const directory = supportDirectory.toLowerCase()
    const within = (candidate: string, folder: string) =>
      candidate === folder || candidate.startsWith(folder + path.sep)

    // The shared snippets (and their `snippets/snippets/` aliases), the
    // shared `secrets` file and the project's config belong to no resource,
    // and neither file can also be a directory.
    if (within(file, SHARED_SNIPPETS) || within(directory, SHARED_SNIPPETS)
      || SHARED_FILES.some(shared => within(file, shared) || directory === shared)) {
      throw new Error(`Construct file path '${chosen}' collides with the shared snippets, secrets or project config.`)
    }
    for (const [other, claim] of this.#claims) {
      // `within` the other's file as well: a file name used as a directory.
      if (other !== owner && (within(file, claim.file)
        || within(claim.file, file)
        || within(file, claim.directory)
        || within(directory, claim.directory)
        || within(directory, claim.file)
        || within(claim.file, directory)
        || within(claim.directory, file))) {
        throw new Error(`Construct file path '${chosen}' collides with the files of resource '${other}'.`)
      }
    }
    this.#claims.set(owner, { file, directory })

    return new FilePath(fullPath, supportDirectory)
  }

  /** See `ContextOptions.secretEnvironmentVariables`. */
  secretEnvironmentVariable (type: string, physicalId: string | number, field: string): string | undefined {
    return this.#secretEnvironmentVariables?.(type, physicalId, field)
  }

  importVariable (locator: GeneratedVariableLocator, file: GeneratedFile): IdentifierValue {
    const reservedVariable = this.#reserveIdentifierForLocator(file.path, locator)

    file.namedImport(locator.id.value, locator.file.path, {
      relativeTo: dirname(file.path),
      alias: reservedVariable === locator.id ? undefined : reservedVariable.value,
    })

    return reservedVariable
  }

  importFriendVariable (locator: FriendVariableLocator, file: GeneratedFile): IdentifierValue {
    const reservedVariable = this.#reserveIdentifierForLocator(file.path, locator)

    if (locator.imported === 'default') {
      const bound = file.defaultImport(reservedVariable.value, locator.filePath, {
        relativeTo: dirname(file.path),
      })
      return bound === reservedVariable.value ? reservedVariable : new IdentifierValue(bound)
    } else {
      file.namedImport(locator.imported, locator.filePath, {
        relativeTo: dirname(file.path),
        alias: reservedVariable === locator.id ? undefined : reservedVariable.value,
      })
    }

    return reservedVariable
  }

  /**
   * A locator for a friend `type` construct, bound under its export name, or
   * for a default export under `friend.local`, else a name derived from its
   * logical id.
   */
  #friendLocator (type: keyof typeof VARIABLE_BASES, friend: ConstructExport): FriendVariableLocator {
    const local = friend.exportName === 'default'
      ? friend.local ?? constructVariableName(type, undefined, friend.logicalId)
      : friend.exportName
    return new FriendVariableLocator(new IdentifierValue(local), friend.filePath, friend.exportName)
  }

  /**
   * Give up the identifier reserved for a registered variable, for a caller
   * about to register the same construct again under another name: the new
   * name is then free to be the one the old registration held.
   */
  releaseVariable (locator: GeneratedVariableLocator): void {
    const reserved = this.#reservedIdentifiersByFilePath.get(locator.file.path)
    if (reserved?.get(locator.id.value) === locator) {
      reserved.delete(locator.id.value)
    }
  }

  registerCheckGroup (physicalId: number, name: VariableName, file: GeneratedFile): GeneratedVariableLocator {
    const preferredId = new IdentifierValue(variableFor(VARIABLE_BASES['check-group'], name))
    const locator = new GeneratedVariableLocator(preferredId, file)
    locator.id = this.#reserveIdentifierForLocator(file.path, locator)
    this.#checkGroupVariablesByPhysicalId.set(physicalId, locator)
    return locator
  }

  lookupCheckGroup (physicalId: number): GeneratedVariableLocator {
    const locator = this.#checkGroupVariablesByPhysicalId.get(physicalId)
    if (locator === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return locator
  }

  registerFriendCheckGroup (physicalId: number, friend: ConstructExport): FriendVariableLocator {
    const locator = this.#friendLocator('check-group', friend)
    this.#checkGroupFriendVariablesByPhysicalId.set(physicalId, locator)
    return locator
  }

  lookupFriendCheckGroup (physicalId: number): FriendVariableLocator {
    const locator = this.#checkGroupFriendVariablesByPhysicalId.get(physicalId)
    if (locator === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return locator
  }

  registerAlertChannel (physicalId: number, name: VariableName, file: GeneratedFile): GeneratedVariableLocator {
    const preferredId = new IdentifierValue(variableFor(VARIABLE_BASES['alert-channel'], name))
    const locator = new GeneratedVariableLocator(preferredId, file)
    locator.id = this.#reserveIdentifierForLocator(file.path, locator)
    this.#alertChannelVariablesByPhysicalId.set(physicalId, locator)
    return locator
  }

  lookupAlertChannel (physicalId: number): GeneratedVariableLocator {
    const locator = this.#alertChannelVariablesByPhysicalId.get(physicalId)
    if (locator === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return locator
  }

  registerFriendAlertChannel (physicalId: number, friend: ConstructExport): FriendVariableLocator {
    const locator = this.#friendLocator('alert-channel', friend)
    this.#alertChannelFriendVariablesByPhysicalId.set(physicalId, locator)
    return locator
  }

  lookupFriendAlertChannel (physicalId: number): FriendVariableLocator {
    const locator = this.#alertChannelFriendVariablesByPhysicalId.get(physicalId)
    if (locator === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return locator
  }

  registerPrivateLocation (physicalId: string, name: VariableName, file: GeneratedFile): GeneratedVariableLocator {
    const preferredId = new IdentifierValue(variableFor(VARIABLE_BASES['private-location'], name))
    const locator = new GeneratedVariableLocator(preferredId, file)
    locator.id = this.#reserveIdentifierForLocator(file.path, locator)
    this.#privateLocationVariablesByPhysicalId.set(physicalId, locator)
    return locator
  }

  lookupPrivateLocation (physicalId: string): GeneratedVariableLocator {
    const locator = this.#privateLocationVariablesByPhysicalId.get(physicalId)
    if (locator === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return locator
  }

  registerFriendPrivateLocation (physicalId: string, friend: ConstructExport): FriendVariableLocator {
    const locator = this.#friendLocator('private-location', friend)
    this.#privateLocationFriendVariablesByPhysicalId.set(physicalId, locator)
    return locator
  }

  lookupFriendPrivateLocation (physicalId: string): FriendVariableLocator {
    const locator = this.#privateLocationFriendVariablesByPhysicalId.get(physicalId)
    if (locator === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return locator
  }

  /**
   * Records the slug name of a private location of the account that the
   * generated code may refer to by slug: one an import plan lists as
   * auxiliary data because a resource of the plan is assigned to it.
   */
  registerAuxiliaryPrivateLocationSlug (physicalId: string, slugName: string): void {
    this.#auxiliaryPrivateLocationSlugsByPhysicalId.set(physicalId, slugName)
  }

  /**
   * The slug name to refer to an auxiliary private location by, if any: not
   * one the project declares (see `ContextOptions.declaredPrivateLocationSlugs`).
   */
  lookupAuxiliaryPrivateLocationSlug (physicalId: string): string | undefined {
    const slugName = this.#auxiliaryPrivateLocationSlugsByPhysicalId.get(physicalId)
    if (slugName === undefined || this.#declaredPrivateLocationSlugs.has(slugName)) {
      return undefined
    }
    return slugName
  }

  registerPrivateLocationGroupAssignment (privateLocationPhysicalId: string, groupPhysicalId: number) {
    const all = this.#checkGroupPrivateLocationPhysicalIdsByPhysicalId.get(groupPhysicalId) ?? []
    all.push(privateLocationPhysicalId)

    this.#checkGroupPrivateLocationPhysicalIdsByPhysicalId.set(groupPhysicalId, all)
  }

  lookupCheckGroupPrivateLocations (groupPhysicalId: number): string[] {
    const ids = this.#checkGroupPrivateLocationPhysicalIdsByPhysicalId.get(groupPhysicalId)
    if (ids === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return ids
  }

  registerPrivateLocationCheckAssignment (privateLocationPhysicalId: string, checkPhysicalId: string) {
    const all = this.#checkPrivateLocationPhysicalIdsByPhysicalId.get(checkPhysicalId) ?? []
    all.push(privateLocationPhysicalId)

    this.#checkPrivateLocationPhysicalIdsByPhysicalId.set(checkPhysicalId, all)
  }

  lookupCheckPrivateLocations (checkPhysicalId: string): string[] {
    const ids = this.#checkPrivateLocationPhysicalIdsByPhysicalId.get(checkPhysicalId)
    if (ids === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return ids
  }

  registerAlertChannelCheckSubscription (alertChannelPhysicalId: number, checkPhysicalId: string) {
    const all = this.#checkAlertChannelPhysicalIdsByPhysicalId.get(checkPhysicalId) ?? []
    all.push(alertChannelPhysicalId)

    this.#checkAlertChannelPhysicalIdsByPhysicalId.set(checkPhysicalId, all)
  }

  lookupCheckAlertChannels (checkPhysicalId: string): number[] {
    const ids = this.#checkAlertChannelPhysicalIdsByPhysicalId.get(checkPhysicalId)
    if (ids === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return ids
  }

  registerAlertChannelGroupSubscription (alertChannelPhysicalId: number, groupPhysicalId: number) {
    const all = this.#checkGroupAlertChannelPhysicalIdsByPhysicalId.get(groupPhysicalId) ?? []
    all.push(alertChannelPhysicalId)

    this.#checkGroupAlertChannelPhysicalIdsByPhysicalId.set(groupPhysicalId, all)
  }

  lookupCheckGroupAlertChannels (groupPhysicalId: number): number[] {
    const ids = this.#checkGroupAlertChannelPhysicalIdsByPhysicalId.get(groupPhysicalId)
    if (ids === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return ids
  }

  registerStatusPageService (physicalId: string, name: VariableName, file: GeneratedFile): GeneratedVariableLocator {
    const preferredId = new IdentifierValue(variableFor(VARIABLE_BASES['status-page-service'], name))
    const locator = new GeneratedVariableLocator(preferredId, file)
    locator.id = this.#reserveIdentifierForLocator(file.path, locator)
    this.#statusPageServiceVariablesByPhysicalId.set(physicalId, locator)
    return locator
  }

  lookupStatusPageService (physicalId: string): GeneratedVariableLocator {
    const locator = this.#statusPageServiceVariablesByPhysicalId.get(physicalId)
    if (locator === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return locator
  }

  registerFriendStatusPageService (physicalId: string, friend: ConstructExport): FriendVariableLocator {
    const locator = this.#friendLocator('status-page-service', friend)
    this.#statusPageServiceFriendVariablesByPhysicalId.set(physicalId, locator)
    return locator
  }

  lookupFriendStatusPageService (physicalId: string): FriendVariableLocator {
    const locator = this.#statusPageServiceFriendVariablesByPhysicalId.get(physicalId)
    if (locator === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return locator
  }

  registerStatusPage (physicalId: string, name: VariableName, file: GeneratedFile): GeneratedVariableLocator {
    const preferredId = new IdentifierValue(variableFor(VARIABLE_BASES['status-page'], name))
    const locator = new GeneratedVariableLocator(preferredId, file)
    locator.id = this.#reserveIdentifierForLocator(file.path, locator)
    this.#statusPageVariablesByPhysicalId.set(physicalId, locator)
    return locator
  }

  lookupStatusPage (physicalId: string): GeneratedVariableLocator {
    const locator = this.#statusPageVariablesByPhysicalId.get(physicalId)
    if (locator === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return locator
  }

  registerFriendStatusPage (physicalId: string, friend: ConstructExport): FriendVariableLocator {
    const locator = this.#friendLocator('status-page', friend)
    this.#statusPageFriendVariablesByPhysicalId.set(physicalId, locator)
    return locator
  }

  lookupFriendStatusPage (physicalId: string): FriendVariableLocator {
    const locator = this.#statusPageFriendVariablesByPhysicalId.get(physicalId)
    if (locator === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return locator
  }

  /**
   * Records the generation of a status page, for a `fromId()` reference to
   * it: v2 and v3 pages share one resource type, and the reference must name
   * the right class. The first registration of a page wins, so a source that
   * knows the page's class (its own codegen, a construct of the project) is
   * registered first and cannot be overridden by a later, weaker one.
   */
  registerStatusPageVersion (physicalId: string, version: StatusPageVersion): void {
    if (!this.#statusPageVersionsByPhysicalId.has(physicalId)) {
      this.#statusPageVersionsByPhysicalId.set(physicalId, version)
    }
  }

  /** The generation registered for a status page, if any (see `registerStatusPageVersion`). */
  statusPageVersion (physicalId: string): StatusPageVersion | undefined {
    return this.#statusPageVersionsByPhysicalId.get(physicalId)
  }

  registerStatusPageComponent (physicalId: string, name: VariableName, file: GeneratedFile): GeneratedVariableLocator {
    const preferredId = new IdentifierValue(variableFor(VARIABLE_BASES['status-page-component'], name))
    const locator = new GeneratedVariableLocator(preferredId, file)
    locator.id = this.#reserveIdentifierForLocator(file.path, locator)
    this.#statusPageComponentVariablesByPhysicalId.set(physicalId, locator)
    return locator
  }

  lookupStatusPageComponent (physicalId: string): GeneratedVariableLocator {
    const locator = this.#statusPageComponentVariablesByPhysicalId.get(physicalId)
    if (locator === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return locator
  }

  registerFriendStatusPageComponent (physicalId: string, friend: ConstructExport): FriendVariableLocator {
    const locator = this.#friendLocator('status-page-component', friend)
    this.#statusPageComponentFriendVariablesByPhysicalId.set(physicalId, locator)
    return locator
  }

  lookupFriendStatusPageComponent (physicalId: string): FriendVariableLocator {
    const locator = this.#statusPageComponentFriendVariablesByPhysicalId.get(physicalId)
    if (locator === undefined) {
      throw new MissingContextVariableMappingError()
    }
    return locator
  }

  registerKnownSecret (name: string): boolean {
    if (this.#knownSecrets.has(name)) {
      return false
    }

    this.#knownSecrets.add(name)
    return true
  }

  registerAuxiliarySnippetFile (physicalId: number, snippetFile: ProgramFile) {
    this.#auxiliarySnippetFilesByPhysicalId.set(physicalId, snippetFile)
    this.#auxiliarySnippetFilesByFilename.set(snippetFile.basename, snippetFile)
  }

  /**
   * The snippet file a script names by ID. Recorded as used by the generated
   * code (`usedAuxiliarySnippetFiles`).
   *
   * @throws Error if the snippet, or a snippet it reaches, was refused
   * (`registerRefusedSnippet`).
   */
  lookupAuxiliarySnippetFile (physicalId: number): ProgramFile | undefined {
    const refused = this.#refusedSnippetsByPhysicalId.get(physicalId)
    if (refused !== undefined) {
      throw refused
    }
    const file = this.#auxiliarySnippetFilesByPhysicalId.get(physicalId)
    if (file !== undefined) {
      this.#useSnippetFile(file)
    }
    return file
  }

  /**
   * The snippet files a check's script requires through `./snippets/`.
   * Recorded as used by the generated code (`usedAuxiliarySnippetFiles`).
   *
   * @throws Error if the script, or a snippet it reaches, requires a refused
   * snippet (`registerRefusedSnippet`).
   */
  findScriptSnippetFiles (content: string): ProgramFile[] {
    this.#throwIfRequiresRefused(content, false)
    const files = this.snippetFilesRequiredBy(content)
    for (const file of files) {
      this.#useSnippetFile(file)
    }
    return files
  }

  /**
   * The snippet files `content` requires, without recording them as used:
   * through `./snippets/` only, or with `sameFolder` also as a sibling
   * (`./other-snippet`), which is how a snippet that is itself required may
   * require another.
   */
  snippetFilesRequiredBy (content: string, options?: { sameFolder?: boolean }): ProgramFile[] {
    const files = new Set<ProgramFile>()
    for (const candidates of requiredSnippetCandidates(content, options?.sameFolder ?? false)) {
      for (const candidate of candidates) {
        const match = this.#auxiliarySnippetFilesByFilename.get(candidate)
        if (match !== undefined) {
          files.add(match)
          break
        }
      }
    }
    return [...files]
  }

  /**
   * Remembers a snippet the codegen cannot convert, instead of failing every
   * resource for it: only a resource that names it by ID, or whose script
   * reaches it through requires, fails, with `cause` as the reason.
   *
   * @param name The snippet's name, by which a script requires it (see
   * `snippetFilename`); absent if it has none.
   */
  registerRefusedSnippet (physicalId: number, name: string | undefined, cause: Error) {
    const refused = new Error(`Snippet #${physicalId} cannot be converted: ${cause.message}`, { cause })
    this.#refusedSnippetsByPhysicalId.set(physicalId, refused)
    if (name !== undefined) {
      this.#refusedSnippetsByFilename.set(this.snippetFilename(name), refused)
    }
  }

  /**
   * The path of a snippet's file: `snippets/<name>`, the name kept as it is
   * when it is one the backend allows in a file name (`isSafeSnippetFilename`),
   * else in kebab-case. Snippets with the same name but different IDs get
   * numbered paths.
   */
  snippetFilePath (physicalId: number, name: string): FilePath {
    return this.filePath('snippets', name, {
      unique: false,
      contentKey: `snippet::${physicalId}`,
      case: snippetFilenameCase(name),
    })
  }

  /**
   * The file name, without an extension, that a snippet's file is named
   * after (see `snippetFilePath`), by which a script requires it.
   */
  snippetFilename (name: string): string {
    return cased(name, snippetFilenameCase(name))
  }

  // A used snippet counts only once nothing it reaches is refused.
  #useSnippetFile (file: ProgramFile) {
    if (this.#refusedSnippetsByFilename.size > 0) {
      const seen = new Set<ProgramFile>()
      const queue = [file]
      for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
        if (seen.has(next) || !(next instanceof StaticAuxiliaryFile)) {
          continue
        }
        seen.add(next)
        const content = next.content.toString()
        this.#throwIfRequiresRefused(content, true)
        queue.push(...this.snippetFilesRequiredBy(content, { sameFolder: true }))
      }
    }
    this.#usedAuxiliarySnippetFiles.add(file)
  }

  #throwIfRequiresRefused (content: string, sameFolder: boolean) {
    if (this.#refusedSnippetsByFilename.size === 0) {
      return
    }
    for (const candidates of requiredSnippetCandidates(content, sameFolder)) {
      // A converted snippet of the same name takes precedence, as a lookup
      // of the files would find that one.
      if (candidates.some(candidate => this.#auxiliarySnippetFilesByFilename.has(candidate))) {
        continue
      }
      for (const candidate of candidates) {
        const refused = this.#refusedSnippetsByFilename.get(candidate)
        if (refused !== undefined) {
          throw refused
        }
      }
    }
  }

  /** Every registered snippet file. */
  get auxiliarySnippetFiles (): ProgramFile[] {
    return [...this.#auxiliarySnippetFilesByPhysicalId.values()]
  }

  /**
   * The snippet files the generated code itself uses: those a script names
   * by ID or requires, not counting what the snippets require in turn.
   */
  get usedAuxiliarySnippetFiles (): ReadonlySet<ProgramFile> {
    return this.#usedAuxiliarySnippetFiles
  }
}
