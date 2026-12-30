import path, { dirname } from 'node:path'

import { CaseFormat, DeclarationBuilder, GeneratedFile, IdentifierValue, Value, cased, decl } from '../../../sourcegen/index.js'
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
  /**
   * How its file exports the variable, when the project declares it in a
   * form other code must import accordingly (see `Context.importVariable`);
   * absent for `export const <id>`.
   */
  exported?: OwnVariable

  constructor (id: IdentifierValue, file: GeneratedFile) {
    super(id, file.path)
    this.file = file
  }
}

/**
 * A construct another file of the project exports. `id` is the local name
 * generated code binds it to; `imported` is the name the file exports it by,
 * `'default'` for a default export; `own` is the variable its own file
 * binds it to, which code generated for that file refers to it by. A
 * construct `sameFileOnly` is a top-level variable its file does not
 * export: only code generated for that same file can refer to it.
 */
export class FriendVariableLocator extends VariableLocator {
  imported: string
  own: IdentifierValue
  sameFileOnly: boolean

  constructor (id: IdentifierValue, filePath: string, imported: string, own = id, sameFileOnly = false) {
    super(id, filePath)
    this.imported = imported
    this.own = own
    this.sameFileOnly = sameFileOnly
  }
}

/**
 * The construct a project exports for a friend resource, as the codegens
 * take it. `local` is the variable its own file binds it to, for a named
 * export too when that differs from the export name. With `sameFileOnly`,
 * it is a top-level variable its file does not export (see
 * `FriendVariableLocator.sameFileOnly`), bound to `local`.
 */
export type FriendExport = ConstructExport & { sameFileOnly?: boolean }

/**
 * A path relative to a project's root as paths are compared and imported
 * from: `/` separators, `.` and `..` segments resolved.
 */
const normalizedFilePath = (filePath: string): string => path.posix.normalize(filePath.replace(/\\/g, '/'))

/**
 * File systems allow 255 bytes per name. A resource name can be as long, and
 * the file still needs its extension and a counter that makes it unique.
 */
const MAX_FILENAME_LENGTH = 240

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

  constructor (fullPath: string) {
    this.fullPath = fullPath
  }

  get extless (): string {
    const [value] = splitExt(this.fullPath)
    return value
  }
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
   * The files, relative to the program's root, that a new construct may not
   * be generated into, because the project's code already uses them. A
   * construct that would be named like one gets a numbered name instead, as
   * for two resources with the same name.
   */
  takenFilePaths?: ReadonlySet<string>
  /**
   * Set by the export entries (`generateConstructFiles`,
   * `generateConstructDiff`), never by the deploy preview or `checkly
   * import`: where a Playwright check suite's `playwrightConfigPath` is
   * rebased to, with a placeholder when the suite names no config. Absent,
   * the stored path is written as it is. The rule is explained at
   * `PlaywrightCheckCodegen` (`constructs/playwright-check-codegen.ts`).
   */
  playwrightConfigRelativeTo?: PlaywrightConfigRelativeTo
}

/**
 * Where an export rebases a Playwright check suite's config path to: the
 * directory of the file being written, or a given directory relative to the
 * root of the generated code with `/` separators. See
 * `ContextOptions.playwrightConfigRelativeTo`.
 */
export type PlaywrightConfigRelativeTo = 'generated-file' | { directory: string }

/**
 * The variable the project's code binds a construct to in its own file:
 * `named`, declared as `export const <name>`, or with `local` as
 * `const <local>` exported by `export { <local> as <name> }`; `default`,
 * declared as `const <name>` and exported by `export default <name>`;
 * `local`, declared as `const <name>` and not exported.
 */
export interface OwnVariable {
  name: string
  kind: 'named' | 'default' | 'local'
  /** Only where it differs from `name`. */
  local?: string
}

/**
 * The files of the construct being generated that hold one of its scripts
 * (see `Context.supportFilePath`): each a path relative to the root of the
 * generated code, with `/` separators.
 */
export type SupportFileKind = 'script' | 'setupScript' | 'tearDownScript' | 'customCSS'

/**
 * Where the files of the construct being generated go when its project
 * declares it: the scripts' stored paths (`script`, `setupScript`,
 * `tearDownScript`), used as they are, and otherwise a file named after
 * `stem` in `directory` (see `Context.supportFilePath`).
 */
export interface SupportFiles {
  directory: string
  stem: string
  script?: string
  setupScript?: string
  tearDownScript?: string
}

/** A variable `Context.reserveDeclaredVariable` reserved for a construct no other generated code refers to. */
class DeclaredVariableLocator extends VariableLocator {}

/**
 * How the project declares the construct being generated, set per resource
 * with `Context.setDeclaration`. Paths are relative to the root of the
 * generated code, with `/` separators.
 */
export interface ConstructDeclaration {
  /**
   * The file the construct is generated into, as it is, which friend
   * imports are resolved from (see `Context.importFriendVariable`); absent,
   * the codegen's own path, and no friend is used.
   */
  file?: string
  /** The variable the construct is declared as (see `Context.exportConstruct`); absent, the codegen's own. */
  variable?: OwnVariable
  /** Where its script and style files go (see `Context.supportFilePath`); absent, the codegen's own paths. */
  support?: SupportFiles
  /**
   * The folder a Playwright check suite's stored config path is relative
   * to, relative to the root of the generated code: the deploying project's
   * base path joined with the suite's working directory when the base path
   * is known, else inferred only for a check whose `sourceFile` is one of
   * its own files, from the part of that path its stored path leaves out.
   * Joined with the suite's config path (see `Context.storedPathPrefix`);
   * absent, the root.
   */
  storedPathPrefix?: string
}

/** The name and extension of a file `Context.supportFilePath` names after a construct's stem. */
const SUPPORT_FILE_NAMES: Readonly<Record<SupportFileKind, { suffix: string, extension: string }>> = {
  script: { suffix: '', extension: '.spec.ts' },
  setupScript: { suffix: '-setup', extension: '.ts' },
  tearDownScript: { suffix: '-teardown', extension: '.ts' },
  customCSS: { suffix: '', extension: '.css' },
}

/** The variable a construct's own file refers to it by. */
export const ownLocalOf = (variable: OwnVariable): string => variable.local ?? variable.name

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

  constructor (options: ContextOptions = {}) {
    this.maskedValues = options.maskedValues
    this.playwrightConfigRelativeTo = options.playwrightConfigRelativeTo
    this.#spelledOut = options.spelledOut ?? new Set()
    this.projectDefaults = options.projectDefaults
    this.#referencedNames = options.referencedNames ?? {}
    this.#declaredPrivateLocationSlugs = options.declaredPrivateLocationSlugs ?? new Set()
    for (const filePath of options.takenFilePaths ?? []) {
      this.#knownFilePaths.set(filePath, 1)
    }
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

  /** The identifiers reserved in the generated file at `filePath`, by name; created empty on first use. */
  #reservedIdentifiersOf (filePath: string): Map<string, VariableLocator> {
    let fileVariables = this.#reservedIdentifiersByFilePath.get(filePath)
    if (fileVariables === undefined) {
      fileVariables = new Map<string, VariableLocator>()
      this.#reservedIdentifiersByFilePath.set(filePath, fileVariables)
    }
    return fileVariables
  }

  /**
   * Reserves `name`, the locator's own identifier by default, or the next
   * numbered one free in the file. A name `taken` answers true for counts as
   * held by something else.
   */
  #reserveIdentifierForLocator (
    filePath: string,
    locator: VariableLocator,
    name = locator.id.value,
    taken: (name: string) => boolean = () => false,
  ): IdentifierValue {
    const fileVariables = this.#reservedIdentifiersOf(filePath)

    const identifier = name === locator.id.value ? locator.id : new IdentifierValue(name)

    // First use? Let it through.
    const existingLocator = fileVariables.get(name)
    if (existingLocator === undefined && !taken(name)) {
      fileVariables.set(name, locator)
      return identifier
    }

    // If we're reserving an identifier for the same locator as earlier, let
    // it through. The same identifier will work for our purposes.
    if (existingLocator === locator) {
      return identifier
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
      if (existingLocator === undefined && !taken(newName)) {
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
    // Files with a content key are snippets, which scripts require by name.
    if (options?.contentKey === undefined) {
      filename = filename.slice(0, MAX_FILENAME_LENGTH).replace(/-+$/, '')
    }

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

  /** Unset until `setDeclaration` is called, for a context that resolves friends from the generated file. */
  #declaration: ConstructDeclaration | undefined

  /**
   * Sets how the project declares the construct of the resource being
   * generated, or with `undefined` that it declares none, for a caller that
   * generates code standing in for the project's own (the export entries,
   * never `checkly import`). A caller generating several resources sets it
   * around each one's `prepare` and `gencode` and resets it after.
   *
   * `file` is the file the code stands for, relative to the root friends'
   * files are relative to, which friend imports are resolved from (see
   * `importFriendVariable`); without one, no friend is referred to by its
   * variable. Never called, as by `checkly import`, whose friends' files
   * and generated files share one root, friends are resolved from the
   * generated file itself. `file`, `variable` and `support` place the
   * construct and its files and name its variable (`constructFilePath`,
   * `exportConstruct`, `supportFilePath`).
   *
   * The declaration belongs to the context, not to a generated file: it
   * holds because a resource's construct is prepared and rendered
   * synchronously in its own `prepare` and `gencode`. A codegen that
   * generated one resource's code while another's runs would place and
   * resolve it from the wrong declaration.
   */
  setDeclaration (declaration: ConstructDeclaration | undefined): void {
    this.#declaration = declaration ?? {}
  }

  /** The file friend imports in `file` are resolved from: the declared one, `file` itself with `setDeclaration` never called, or none. */
  #importBaseFor (file: GeneratedFile): string | undefined {
    return this.#declaration === undefined ? file.path : this.#declaration.file
  }

  /** The declared `storedPathPrefix` (`setDeclaration`), or `''`. */
  get storedPathPrefix (): string {
    return this.#declaration?.storedPathPrefix ?? ''
  }

  /** The path of the construct file being generated: the declared one (`setDeclaration`), else `generated`. */
  constructFilePath (generated: string): string {
    return this.#declaration?.file ?? generated
  }

  /**
   * The content each support file path `supportFilePath` handed out holds,
   * by normalized path; `undefined` for one whose content is not known,
   * which no other file may share.
   */
  #supportFileContents = new Map<string, string | undefined>()

  /**
   * The path of a file holding one of the construct's scripts or its
   * stylesheet: with a declaration (`setDeclaration`) that has `support`,
   * the stored path of the script, unless `options.stored` is false (a
   * script taken from a snippet has none), else a file named after the
   * stem in the declared directory (`<stem>.spec.ts`, `<stem>-setup.ts`,
   * `<stem>-teardown.ts`, `<stem>.css`), with a counter before the
   * extension (`<stem>-2.spec.ts`) where this method handed that path out
   * already or it would be the construct file itself. Without one,
   * `generated()`, the codegen's own path.
   *
   * Every path it hands out is recorded with `options.content`, the text
   * the file will hold: a stored path another check's file already takes
   * is used again only for the same content (two checks sharing one setup
   * script), and the check falls back to a file named after its own stem
   * otherwise, so that neither file overwrites the other.
   */
  supportFilePath (
    kind: SupportFileKind,
    generated: () => string,
    options: { stored?: boolean, content?: string } = {},
  ): string {
    const declaration = this.#declaration
    const support = declaration?.support
    if (support === undefined) {
      return generated()
    }
    const { content } = options
    const stored = kind === 'customCSS' || options.stored === false ? undefined : support[kind]
    if (stored !== undefined) {
      const key = normalizedFilePath(stored)
      const held = this.#supportFileContents
      if (!held.has(key) || (content !== undefined && held.get(key) === content)) {
        held.set(key, content)
        return stored
      }
    }
    const { suffix, extension } = SUPPORT_FILE_NAMES[kind]
    for (let nth = 1; ; nth += 1) {
      const name = `${support.stem}${suffix}${nth === 1 ? '' : `-${nth}`}${extension}`
      const candidate = normalizedFilePath(path.posix.join(support.directory, name))
      const isConstructFile = declaration?.file !== undefined && candidate === normalizedFilePath(declaration.file)
      if (!isConstructFile && !this.#supportFileContents.has(candidate)) {
        this.#supportFileContents.set(candidate, content)
        return candidate
      }
    }
  }

  /** The pointer each file holds, by normalized path; `null` for a file recorded with more than one. */
  #propertiesByFilePath = new Map<string, string | null>()

  /**
   * Records that the file at `filePath` holds the property of the resource
   * at `pointer` (an RFC 6901 pointer into its payload, such as `/script`),
   * for a caller that tells a resource's files apart (see `propertyOfFile`).
   */
  registerPropertyFile (filePath: string, pointer: string): void {
    const key = normalizedFilePath(filePath)
    const recorded = this.#propertiesByFilePath.get(key)
    this.#propertiesByFilePath.set(key, recorded === undefined || recorded === pointer ? pointer : null)
  }

  /**
   * The pointer of the property the file at `filePath` holds, if registered
   * (`registerPropertyFile`): none for a file shared by properties under
   * different pointers (one script serving as a check's setup and
   * another's teardown), which holds no single property.
   */
  propertyOfFile (filePath: string): string | undefined {
    return this.#propertiesByFilePath.get(normalizedFilePath(filePath)) ?? undefined
  }

  /**
   * The name a construct's variable is registered under: the declared
   * variable's (`setDeclaration`), as its own file refers to it, else
   * `name`. Called by the `register*` methods of the construct types a
   * declaration names a variable of.
   */
  #ownVariableName (name: VariableName): VariableName {
    const variable = this.#declaration?.variable
    return variable === undefined ? name : { identifier: ownLocalOf(variable) }
  }

  /**
   * Records how the declared variable (`setDeclaration`) is exported on the
   * locator registered under its name, for other generated files to import
   * it accordingly (see `importVariable`). A locator that did not get the
   * declared name is exported as `export const <id>` (see `exportConstruct`).
   */
  #markExported (locator: GeneratedVariableLocator): void {
    const variable = this.#declaration?.variable
    if (variable !== undefined && locator.id.value === ownLocalOf(variable)
      && !(variable.kind === 'named' && variable.local === undefined)) {
      locator.exported = variable
    }
  }

  /**
   * Makes the declaration of the construct bound to `id` export it as the
   * project's code does (`setDeclaration`): `export const <name>`, or
   * `const <name>` followed by `export default <name>` or
   * `export { <local> as <name> }`, or not at all for a variable its file
   * does not export. A variable not bound to the declared name, and any
   * without a declaration, is exported as `export const <id>`.
   */
  exportConstruct (builder: DeclarationBuilder, id: IdentifierValue): void {
    const variable = this.#declaration?.variable
    if (variable === undefined || id.value !== ownLocalOf(variable)) {
      builder.export()
      return
    }
    switch (variable.kind) {
      case 'named':
        if (variable.local === undefined) {
          builder.export()
        } else {
          builder.followedBy(`export { ${variable.local} as ${variable.name} }`)
        }
        return
      case 'default':
        builder.followedBy(`export default ${variable.name}`)
        return
      case 'local':
        return
    }
  }

  /** The variables `reserveDeclaredVariable` reserved, by the declaration they were reserved for. */
  #declaredVariables = new WeakMap<ConstructDeclaration, DeclaredVariableLocator>()

  /**
   * Reserves in the file at `filePath` the variable the current declaration
   * (`setDeclaration`) names, for `declareConstruct` to declare the
   * construct under, before any construct is generated: the declaration of
   * a construct no other generated code refers to then keeps its name
   * against a reference that another resource generated into the same file
   * earlier would bind, which is imported under an alias instead. Called
   * while preparing, as the `register*` methods reserve the variables of
   * the constructs other code refers to.
   */
  reserveDeclaredVariable (filePath: string): void {
    const declaration = this.#declaration
    const variable = declaration?.variable
    if (declaration === undefined || variable === undefined) {
      return
    }
    this.releaseDeclaredVariable(declaration)
    const locator = new DeclaredVariableLocator(new IdentifierValue(ownLocalOf(variable)), filePath)
    locator.id = this.#reserveIdentifierForLocator(filePath, locator)
    this.#declaredVariables.set(declaration, locator)
  }

  /** Gives up what `reserveDeclaredVariable` reserved for `declaration`, for a resource that failed to generate. */
  releaseDeclaredVariable (declaration: ConstructDeclaration): void {
    const locator = this.#declaredVariables.get(declaration)
    if (locator !== undefined) {
      this.#releaseIdentifier(locator)
      this.#declaredVariables.delete(declaration)
    }
  }

  /**
   * Adds to `file` the construct `value` builds, for a construct type no
   * other generated code refers to (a check, a dashboard, a maintenance
   * window, a status page automation rule). With a declared variable
   * (`setDeclaration`), the construct is declared under it and exported as
   * the project's code does (`exportConstruct`), its identifier reserved by
   * `reserveDeclaredVariable` or, without that, before `value` is built: a
   * reference to another construct that would take the same name is
   * imported under an alias instead. A name the file holds already, or that
   * one of its imports binds (a class or helper from `checkly/constructs`, a
   * secret), cannot be aliased: the construct then takes the next numbered
   * name and is exported under it. Should building `value` fail, the
   * reservation is given up. Without a declared variable the construct is
   * added as a bare expression statement, as `checkly import` writes it.
   *
   * A known limit: a construct generated into the same file later that
   * imports a class or helper of `checkly/constructs` by this construct's
   * name binds it a second time, since those imports take no alias. Code
   * declaring a construct under such a name would have to import the
   * package by namespace, which generated code does not.
   */
  declareConstruct (file: GeneratedFile, value: () => Value): void {
    const declaration = this.#declaration
    const variable = declaration?.variable
    if (declaration === undefined || variable === undefined) {
      file.section(value())
      return
    }
    const name = ownLocalOf(variable)
    const importBinds = (candidate: string) => file.importBinds(candidate)
    let locator = this.#declaredVariables.get(declaration)
    if (locator === undefined || locator.filePath !== file.path) {
      this.releaseDeclaredVariable(declaration)
      locator = new DeclaredVariableLocator(new IdentifierValue(name), file.path)
      locator.id = this.#reserveIdentifierForLocator(file.path, locator, name, importBinds)
      this.#declaredVariables.set(declaration, locator)
    }
    let built: Value
    try {
      built = value()
    } catch (err) {
      this.releaseDeclaredVariable(declaration)
      throw err
    }
    // An import the construct needed may bind the name by now.
    if (importBinds(locator.id.value)) {
      this.#releaseIdentifier(locator)
      locator.id = this.#reserveIdentifierForLocator(file.path, locator, name, importBinds)
    }
    const id = locator.id
    file.section(decl(id, builder => {
      builder.variable(built)
      this.exportConstruct(builder, id)
    }))
  }

  /**
   * A reference from `file` to a construct generated in this run: the
   * variable as it is when `file` declares it, else an import of it from
   * its file, as that file exports it (`GeneratedVariableLocator.exported`):
   * its default export, or its export name for one exported under another
   * name, bound to that name or an alias where `file` holds it already. A
   * variable its file does not export cannot be imported:
   * `MissingContextVariableMappingError`, which the callers answer with the
   * next way to refer to the resource.
   */
  importVariable (locator: GeneratedVariableLocator, file: GeneratedFile): IdentifierValue {
    if (locator.file === file) {
      return this.#reserveExactIdentifier(file.path, locator.id, locator)
    }
    const exported = locator.exported
    if (exported?.kind === 'local') {
      throw new MissingContextVariableMappingError()
    }
    const importBase = this.#importBaseFor(file)
    if (importBase !== undefined) {
      this.#reserveImportBaseFriends(file.path, importBase)
    }
    const importedName = exported === undefined ? locator.id.value : exported.name
    const reservedVariable = this.#reserveIdentifierForLocator(file.path, locator, importedName)

    if (exported?.kind === 'default') {
      const bound = file.defaultImport(reservedVariable.value, locator.file.path, {
        relativeTo: dirname(file.path),
      })
      return bound === reservedVariable.value ? reservedVariable : new IdentifierValue(bound)
    }

    file.namedImport(importedName, locator.file.path, {
      relativeTo: dirname(file.path),
      alias: reservedVariable.value === importedName ? undefined : reservedVariable.value,
    })

    return reservedVariable
  }

  /**
   * A reference to a friend construct from `file`, resolved from the import
   * base (`setDeclaration`, else `file` itself): an import relative to the base's directory, or,
   * for a friend declared in the base itself, its variable as it is, with no
   * import. Such a variable cannot be renamed, so when `file` binds its name
   * to something else already, when the friend is a variable only its own
   * file can use but the base is another file, and when the base is set to
   * none, there is no reference: `MissingContextVariableMappingError`, which the
   * callers answer with the next way to refer to the resource.
   */
  importFriendVariable (locator: FriendVariableLocator, file: GeneratedFile): IdentifierValue {
    const importBase = this.#importBaseFor(file)
    if (importBase === undefined) {
      throw new MissingContextVariableMappingError()
    }
    this.#reserveImportBaseFriends(file.path, importBase)

    if (normalizedFilePath(locator.filePath) === normalizedFilePath(importBase)) {
      return this.#reserveExactIdentifier(file.path, locator.own, locator)
    }
    if (locator.sameFileOnly) {
      throw new MissingContextVariableMappingError()
    }

    const reservedVariable = this.#reserveIdentifierForLocator(file.path, locator)

    if (locator.imported === 'default') {
      const bound = file.defaultImport(reservedVariable.value, locator.filePath, {
        relativeTo: dirname(importBase),
      })
      return bound === reservedVariable.value ? reservedVariable : new IdentifierValue(bound)
    } else {
      file.namedImport(locator.imported, locator.filePath, {
        relativeTo: dirname(importBase),
        alias: reservedVariable === locator.id ? undefined : reservedVariable.value,
      })
    }

    return reservedVariable
  }

  /** Reserves `identifier` in the file as it is; `MissingContextVariableMappingError` when something else holds it. */
  #reserveExactIdentifier (filePath: string, identifier: IdentifierValue, locator: VariableLocator): IdentifierValue {
    const fileVariables = this.#reservedIdentifiersOf(filePath)
    const existing = fileVariables.get(identifier.value)
    if (existing !== undefined && existing !== locator) {
      throw new MissingContextVariableMappingError()
    }
    fileVariables.set(identifier.value, locator)
    return identifier
  }

  /** The generated files and import bases `#reserveImportBaseFriends` has reserved for. */
  #importBaseFriendsReserved = new Set<string>()

  /**
   * Reserves in the generated file the variables of every friend declared in
   * the import base, before anything is imported into it: code standing in
   * for the base refers to those by their names as they are, so an import
   * that would bind one of them takes an alias instead (`slack as slack2`),
   * whichever reference renders first. A name the file holds already stays
   * with its holder.
   */
  #reserveImportBaseFriends (filePath: string, importBase: string): void {
    const base = normalizedFilePath(importBase)
    const key = `${filePath}\0${base}`
    if (this.#importBaseFriendsReserved.has(key)) {
      return
    }
    this.#importBaseFriendsReserved.add(key)
    const fileVariables = this.#reservedIdentifiersOf(filePath)
    for (const locator of this.#friendLocators()) {
      if (normalizedFilePath(locator.filePath) === base && !fileVariables.has(locator.own.value)) {
        fileVariables.set(locator.own.value, locator)
      }
    }
  }

  * #friendLocators (): Iterable<FriendVariableLocator> {
    yield* this.#alertChannelFriendVariablesByPhysicalId.values()
    yield* this.#checkGroupFriendVariablesByPhysicalId.values()
    yield* this.#privateLocationFriendVariablesByPhysicalId.values()
    yield* this.#statusPageServiceFriendVariablesByPhysicalId.values()
    yield* this.#statusPageFriendVariablesByPhysicalId.values()
    yield* this.#statusPageComponentFriendVariablesByPhysicalId.values()
  }

  /**
   * A locator for a friend `type` construct, bound under its export name, or
   * for a default export under `friend.local`, else a name derived from its
   * logical id. Its own file knows it by `friend.local` where given.
   */
  #friendLocator (type: keyof typeof VARIABLE_BASES, friend: FriendExport): FriendVariableLocator {
    const local = friend.exportName === 'default'
      ? friend.local ?? constructVariableName(type, undefined, friend.logicalId)
      : friend.exportName
    const id = new IdentifierValue(local)
    return new FriendVariableLocator(
      id,
      friend.filePath,
      friend.exportName,
      friend.local !== undefined && friend.local !== local ? new IdentifierValue(friend.local) : id,
      friend.sameFileOnly ?? false,
    )
  }

  /**
   * Give up the identifier reserved for a registered variable, for a caller
   * about to register the same construct again under another name: the new
   * name is then free to be the one the old registration held.
   */
  releaseVariable (locator: GeneratedVariableLocator): void {
    this.#releaseIdentifier(locator)
  }

  /** Gives up the identifier the locator holds in its file, if it still holds it. */
  #releaseIdentifier (locator: VariableLocator): void {
    const reserved = this.#reservedIdentifiersByFilePath.get(locator.filePath)
    if (reserved?.get(locator.id.value) === locator) {
      reserved.delete(locator.id.value)
    }
  }

  registerCheckGroup (physicalId: number, name: VariableName, file: GeneratedFile): GeneratedVariableLocator {
    const preferredId = new IdentifierValue(variableFor(VARIABLE_BASES['check-group'], this.#ownVariableName(name)))
    const locator = new GeneratedVariableLocator(preferredId, file)
    locator.id = this.#reserveIdentifierForLocator(file.path, locator)
    this.#markExported(locator)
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

  registerFriendCheckGroup (physicalId: number, friend: FriendExport): FriendVariableLocator {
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
    const preferredId = new IdentifierValue(variableFor(VARIABLE_BASES['alert-channel'], this.#ownVariableName(name)))
    const locator = new GeneratedVariableLocator(preferredId, file)
    locator.id = this.#reserveIdentifierForLocator(file.path, locator)
    this.#markExported(locator)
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

  registerFriendAlertChannel (physicalId: number, friend: FriendExport): FriendVariableLocator {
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
    const preferredId = new IdentifierValue(variableFor(VARIABLE_BASES['private-location'], this.#ownVariableName(name)))
    const locator = new GeneratedVariableLocator(preferredId, file)
    locator.id = this.#reserveIdentifierForLocator(file.path, locator)
    this.#markExported(locator)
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

  registerFriendPrivateLocation (physicalId: string, friend: FriendExport): FriendVariableLocator {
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
    const preferredId = new IdentifierValue(variableFor(VARIABLE_BASES['status-page-service'], this.#ownVariableName(name)))
    const locator = new GeneratedVariableLocator(preferredId, file)
    locator.id = this.#reserveIdentifierForLocator(file.path, locator)
    this.#markExported(locator)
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

  registerFriendStatusPageService (physicalId: string, friend: FriendExport): FriendVariableLocator {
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
    const preferredId = new IdentifierValue(variableFor(VARIABLE_BASES['status-page'], this.#ownVariableName(name)))
    const locator = new GeneratedVariableLocator(preferredId, file)
    locator.id = this.#reserveIdentifierForLocator(file.path, locator)
    this.#markExported(locator)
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

  registerFriendStatusPage (physicalId: string, friend: FriendExport): FriendVariableLocator {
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

  registerFriendStatusPageComponent (physicalId: string, friend: FriendExport): FriendVariableLocator {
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
