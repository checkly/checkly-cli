import path from 'node:path'

import { cased, docComment, Program } from '../sourcegen/index.js'
import { ProgramFile, StaticAuxiliaryFile } from '../sourcegen/program.js'
import { ConstructCodegen, sortResources } from '../constructs/construct-codegen.js'
import { IMPORT_REFUSED_CHECK_TYPES } from '../constructs/check-codegen.js'
import { Context, type ProjectDefaults, type ReferencedNames } from '../constructs/internal/codegen/index.js'
import { unfoldTestCommand } from '../constructs/playwright-check-codegen.js'
import { isSnippet, parseSnippetDependencies } from '../constructs/internal/codegen/snippet.js'
import type {
  ConstructDeclaration,
  FriendExport,
  OwnVariable,
  StatusPageVersion,
  SupportFiles,
} from '../constructs/internal/codegen/context.js'
import { NUMERIC_ID_TYPES } from '../services/deploy-diff/import-shape.js'
import { IDENTIFIER } from '../services/write-back/source-file.js'
import type { ConstructExport } from '../constructs/session.js'
import type { AuxiliaryResourceSync, FriendResourceSync } from '../rest/projects.js'

/** A resource to generate a construct for, as an import plan carries it. */
export interface GenerateResource {
  type: string
  logicalId: string
  physicalId?: string | number
  payload: any
  /**
   * The file the project declares the resource's construct in, relative to
   * the root `GenerateFriend` files are relative to, with `/` separators.
   * The construct is generated into this file, as it is, and the files of
   * its scripts beside it (see `generateConstructFiles`); friend imports are
   * resolved from it, and a friend declared in it is referred to by its
   * variable. Friends are used only for a resource with one. One that is
   * not a root-relative path (see `importBaseOf`) counts as absent: the
   * resource is generated as `checkly import` would generate it.
   *
   * A check whose file is one of its own scripts or its Playwright config
   * (see `constructDeclarationOf`) is generated into a file beside it, as
   * that file declares no construct, and its friends are imported relative
   * to the generated file.
   */
  sourceFile?: string
  /**
   * The variable the project binds the resource's construct to in
   * `sourceFile`, as a friend's (`GenerateFriendVariable`): the construct is
   * declared as that variable (`export const <name> = new …`, `const
   * <local> = new …` and `export { <local> as <name> }`, `const <name> =
   * new …` and `export default <name>`, or `const <name> = new …` for a
   * `local` one). Used only for an alert channel, check group, private
   * location, status page, status page service, check, dashboard,
   * maintenance window or status page automation rule, with a usable
   * `sourceFile` that `variable.file` equals, and a variable a friend could
   * have (see `validFriends`); otherwise ignored, and the construct is
   * exported under the name the codegen derives, or for a check, dashboard,
   * maintenance window or automation rule written as a bare `new …`
   * statement. A check whose `sourceFile` is one of its own files declares
   * no variable either. A friend import that would take the same name is
   * imported under an alias instead.
   */
  variable?: GenerateFriendVariable
  /**
   * For a check: the deploying project's base path (the folder its stored
   * `scriptPath`, `setupScriptPath` and `tearDownScriptPath` are relative
   * to) relative to the root `sourceFile` is relative to, with `/`
   * separators, `''` for the root itself; a trailing `/` is ignored. Its
   * stored paths are joined with it (`../shared/x.spec.ts` below
   * `packages/app` is `packages/shared/x.spec.ts`; one that would leave the
   * root gets a file beside the construct instead), and a Playwright check
   * suite's config path with it and the suite's `workingDir`. Used only
   * with a usable `sourceFile`, and only when it is `''` or a root-relative
   * path; otherwise ignored, and the folder is inferred from a `sourceFile`
   * that is one of the check's own files, or taken as the root (see
   * `constructDeclarationOf`).
   */
  basePath?: string
}

/**
 * The variable a friend construct is bound to in the project's code:
 * `named`, exported by `name` from `file`; `default`, the default export of
 * `file`, which generated code binds to `name`; `local`, a top-level
 * variable of `file` that it does not export, which only code standing in
 * for `file` itself can use. `file` is relative to the same root as
 * `GenerateResource.sourceFile`, with `/` separators.
 */
export interface GenerateFriendVariable {
  name: string
  file: string
  kind: 'named' | 'default' | 'local'
  /**
   * For `named` only: the variable `file` itself binds the construct to,
   * when it exports it under another name
   * (`const backendGroup = …; export { backendGroup as backend }`). Code
   * standing in for `file` refers to the construct by `local`, other code
   * imports `name`.
   */
  local?: string
}

/**
 * A resource the project already declares, which generated code refers to by
 * its variable (`variable`) rather than by `fromId()`.
 */
export type GenerateFriend = FriendResourceSync & { variable: GenerateFriendVariable }

/** The resources to generate code for, and the account data they refer to. */
interface ResourceChanges<R extends GenerateResource = GenerateResource> {
  resources: R[]
  auxiliary?: AuxiliaryResourceSync[]
}

/**
 * The resources to generate code for, in the shape of an import plan's
 * `changes`: the resources themselves and the account data they refer to
 * (`auxiliary`): the snippets a check's scripts use (`snippet`, the stored
 * snippet as its payload), and the private locations a check or group is
 * assigned to that are not among the resources (`private-location`, with
 * the payload `{ id, slugName }`; other fields are ignored), which the
 * generated code then refers to by slug name, and the status pages a
 * maintenance window links that are not among the resources (`status-page`,
 * with the payload `{ id, name, version }`), which the generated code refers
 * to with `fromId()` on the class of the page's version, named in a comment.
 */
export interface GenerateChanges<R extends GenerateResource = GenerateResource> extends ResourceChanges<R> {
  /**
   * The resources of the project the resources may refer to, with the
   * variable each is bound to (see `generateConstructFiles`). They are
   * used only for resources with a `sourceFile`.
   */
  friends?: GenerateFriend[]
}

/**
 * The changes of an import plan, which also lists the resources the project
 * already declares (`friends`), for the generated code to import from the
 * project's own files.
 */
export interface ImportChanges<R extends GenerateResource = GenerateResource> extends ResourceChanges<R> {
  friends?: FriendResourceSync[]
}

export interface GenerateOptions {
  /**
   * The check defaults of the project the code is generated for. Absent, the
   * project is unknown and every check property a project default could
   * change is written out, even at its default value (see
   * `ContextOptions.projectDefaults`). Pass `{}` for a project without
   * defaults.
   */
  projectDefaults?: ProjectDefaults
  /**
   * Names of the resources the generated code refers to by ID, keyed by
   * resource type and physical ID. Each such `fromId()` reference carries the
   * name in a trailing comment.
   */
  referencedNames?: ReferencedNames
  /**
   * The slug names of the private locations the project the code is
   * generated for declares, exported or not. An auxiliary private location
   * with one of these slugs is referred to with `fromId()` instead of its
   * slug, which the deploy of such a project refuses. Absent, the project is
   * taken to declare none.
   */
  declaredPrivateLocationSlugs?: ReadonlySet<string>
  /**
   * Called for each friend (`GenerateChanges.friends`) that is skipped as
   * invalid, with the friend as given and the reason. Skipping never fails
   * the generation: a reference to the friend renders as it would without
   * it. Absent, skipped friends go unreported.
   */
  onSkippedFriend?: SkippedFriendHandler
}

/** A resource the codegen could not generate, and why. */
export interface GenerateFailure<R extends GenerateResource = GenerateResource> {
  resource: R
  cause: Error
}

export interface GeneratedConstructFile {
  /** Relative to the root of the generated code, with `/` separators. */
  path: string
  content: string
  /**
   * `construct` for a file that declares constructs, `support` for any
   * other: a script, a spec, a stylesheet, a snippet or an alias of one. A
   * construct file at a resource's `sourceFile` holds only the constructs
   * generated in the call, not the other constructs the project's file
   * declares. One beside a check's own file is at a path the project may
   * have a file at too, and that its `checkMatch` may not match: check both
   * before writing it to a project.
   */
  kind: 'construct' | 'support'
  /**
   * For a support file that holds a property of a resource as it is: the
   * RFC 6901 pointer of that property in the resource's payload. `/script`
   * for a browser or multi-step check's spec, `/localSetupScript` and
   * `/localTearDownScript` for an API check's setup and teardown scripts of
   * its own, `/customCSS` for a dashboard's stylesheet. Absent for every
   * other file, such as a setup script that imports a snippet.
   */
  property?: string
}

export interface GenerateResult {
  files: GeneratedConstructFile[]
  failures: GenerateFailure[]
}

export interface GenerateIntoProgramOptions extends GenerateOptions {
  /**
   * The construct the project exports for a friend resource, looked up by
   * the friend's type and logical ID. Without it, every friend is reported
   * as not requested.
   */
  friendExport?: (type: FriendResourceSync['type'], logicalId: string) => ConstructExport | undefined
  /**
   * Generates each resource as its project declares it (see
   * `constructDeclarationOf`): its construct in its `sourceFile`, declared
   * as its `variable`, the files of its scripts at their stored paths or
   * beside it, and its friends resolved from the file its construct is
   * written to. A resource without a usable `sourceFile` (see
   * `importBaseOf`) is generated at the codegen's own paths and uses no
   * friends. Off, every path and name is the codegen's own and friends are
   * resolved from the generated file, as for `checkly import`, whose
   * friends' files and generated files share one root.
   */
  asDeclared?: boolean
  /**
   * With `asDeclared`, the files the project is known to have
   * (`projectFilesOf`), which the construct of a check is not generated into
   * when it goes beside the check's own file.
   */
  projectFiles?: ReadonlySet<string>
  /** See `ContextOptions.takenFilePaths`. */
  takenFilePaths?: ReadonlySet<string>
  /**
   * The context to generate against, for a caller that reads it afterwards.
   * Without it, one is created from `projectDefaults`, `referencedNames`,
   * `declaredPrivateLocationSlugs` and `takenFilePaths`, which are then the
   * only options it takes.
   */
  context?: Context
  /**
   * Whether a snippet the codegen cannot convert fails only the resources
   * that use it (`Context.registerRefusedSnippet`), instead of the whole
   * generation.
   */
  deferRefusedSnippets?: boolean
  /**
   * Whether a check of a type `checkly import` refuses
   * (`IMPORT_REFUSED_CHECK_TYPES`, such as a Playwright check suite) is
   * generated rather than reported as a failure with the import's reason.
   * Off by default, as `checkly import` needs it; the export entries, which
   * hand the construct to a person rather than write it into a project, turn
   * it on.
   */
  generateImportRefusedCheckTypes?: boolean
}

/**
 * Why the codegen cannot take an auxiliary snippet, if it cannot. With
 * `parse`, a script whose requires cannot be read is refused too, which
 * would otherwise fail the generation as a whole when the snippet's own
 * requires are resolved.
 */
function snippetRefusal (snippet: unknown, parse: boolean): Error | undefined {
  try {
    if (!isSnippet(snippet)) {
      return new Error(`Invalid auxiliary snippet`)
    }
    if (parse) {
      parseSnippetDependencies(snippet.script, './')
    }
    return undefined
  } catch (cause) {
    if (!(cause instanceof Error)) {
      throw cause
    }
    return cause
  }
}

/**
 * The private location an auxiliary `private-location` resource describes.
 * Its ID (the payload's `id`, or the resource's physical ID) and slug name
 * must be strings.
 *
 * @throws Error if the resource does not describe a private location.
 */
export function auxiliaryPrivateLocation (
  resource: AuxiliaryResourceSync,
): { physicalId: string, slugName: string } {
  const payload = resource.payload
  const physicalId = payload?.id ?? resource.physicalId
  const slugName = payload?.slugName
  if (typeof physicalId !== 'string' || typeof slugName !== 'string') {
    throw new Error(`Invalid auxiliary private location`)
  }
  return { physicalId, slugName }
}

/**
 * The status page an auxiliary `status-page` resource describes. Its ID (the
 * payload's `id`, or the resource's physical ID) and name must be strings,
 * and its version 2 or 3.
 *
 * @throws Error if the resource does not describe a status page, or describes
 * one of a version this CLI does not support.
 */
export function auxiliaryStatusPage (
  resource: AuxiliaryResourceSync,
): { physicalId: string, name: string, version: StatusPageVersion } {
  const payload = resource.payload
  const physicalId = payload?.id ?? resource.physicalId
  const name = payload?.name
  const version = payload?.version
  if (typeof physicalId !== 'string' || typeof name !== 'string') {
    throw new Error(`Invalid auxiliary status page`)
  }
  if (version !== 2 && version !== 3) {
    // A page of a later generation is valid in Checkly, only beyond what this
    // CLI release can generate code for.
    throw new Error(typeof version === 'number'
      ? `This version of checkly does not support v${version} status pages.`
      : `Invalid auxiliary status page`)
  }
  return { physicalId, name, version }
}

/**
 * Makes an auxiliary status page known to the codegens: its version picks
 * the class of a `fromId()` reference to it, and its name is the comment
 * beside that reference.
 */
export function registerAuxiliaryStatusPage (
  context: Context,
  page: { physicalId: string, name: string, version: StatusPageVersion },
): void {
  context.registerStatusPageVersion(page.physicalId, page.version)
  context.registerReferencedName('status-page', page.physicalId, page.name)
}

/**
 * Registers every valid auxiliary status page of `auxiliary` (see
 * `registerAuxiliaryStatusPage`), for a rendering that must not throw: a
 * non-object, an entry of another type, and a status page
 * `auxiliaryStatusPage` refuses are skipped, so a reference to such a page
 * stays `StatusPageV3.fromId()` without a name.
 */
export function registerValidAuxiliaryStatusPages (
  context: Context,
  auxiliary: readonly unknown[] | undefined,
): void {
  for (const resource of Array.isArray(auxiliary) ? auxiliary : []) {
    if (typeof resource !== 'object' || resource === null || (resource as { type?: unknown }).type !== 'status-page') {
      continue
    }
    let page: ReturnType<typeof auxiliaryStatusPage>
    try {
      page = auxiliaryStatusPage(resource as AuxiliaryResourceSync)
    } catch {
      continue
    }
    registerAuxiliaryStatusPage(context, page)
  }
}

/**
 * Registers the slug of every valid auxiliary private location of
 * `auxiliary`, for a rendering that must not throw: a non-object, an entry of
 * another type, and a private location `auxiliaryPrivateLocation` refuses are
 * skipped, so a reference to such a location stays `PrivateLocation.fromId()`.
 */
export function registerValidAuxiliaryPrivateLocationSlugs (
  context: Context,
  auxiliary: readonly unknown[] | undefined,
): void {
  for (const resource of Array.isArray(auxiliary) ? auxiliary : []) {
    if (typeof resource !== 'object' || resource === null
      || (resource as { type?: unknown }).type !== 'private-location') {
      continue
    }
    let location: ReturnType<typeof auxiliaryPrivateLocation>
    try {
      location = auxiliaryPrivateLocation(resource as AuxiliaryResourceSync)
    } catch {
      continue
    }
    context.registerAuxiliaryPrivateLocationSlug(location.physicalId, location.slugName)
  }
}

export type FriendType = FriendResourceSync['type']

export type FriendRegistration<T extends FriendType> = (
  context: Context,
  friend: Extract<FriendResourceSync, { type: T }>,
  constructExport: FriendExport,
) => void

// How each type of friend resource is made known to the codegens; a type
// missing here is not supported.
export const registerFriend: { [T in FriendType]: FriendRegistration<T> } = {
  'alert-channel': (context, friend, constructExport) =>
    context.registerFriendAlertChannel(friend.physicalId, constructExport),
  'check-group': (context, friend, constructExport) =>
    context.registerFriendCheckGroup(friend.physicalId, constructExport),
  'private-location': (context, friend, constructExport) =>
    context.registerFriendPrivateLocation(friend.physicalId, constructExport),
  'status-page-service': (context, friend, constructExport) =>
    context.registerFriendStatusPageService(friend.physicalId, constructExport),
  'status-page': (context, friend, constructExport) =>
    context.registerFriendStatusPage(friend.physicalId, constructExport),
  'status-page-component': (context, friend, constructExport) =>
    context.registerFriendStatusPageComponent(friend.physicalId, constructExport),
}

const FRIEND_VARIABLE_KINDS: ReadonlySet<unknown> = new Set(['named', 'default', 'local'])

/**
 * Whether `file` is a path relative to a project's root as generated code
 * can import it: `/` separators, no leading `/` or drive letter, no empty,
 * `.` or `..` segment, and no backslash, control character, quote or
 * backtick.
 */
function isRootRelativePath (file: unknown): file is string {
  return typeof file === 'string'
    && file !== ''
    && !/^[A-Za-z]:/.test(file)
    // eslint-disable-next-line no-control-regex
    && !/[\x00-\x1f\x7f\\'"`]/.test(file)
    && file.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..')
}

/** Called with a friend `validFriends` skips and why, for a caller that reports them. */
export type SkippedFriendHandler = (friend: unknown, reason: string) => void

/** A friend `validFriends` accepted, as the context registers it. */
export interface FriendBinding {
  friend: FriendResourceSync
  friendExport: FriendExport
}

/**
 * The physical ID of a friend of `type` as the codegens look it up: a
 * number for a type whose IDs are numbers (`41` and `'41'` alike), a string
 * for the rest. Undefined when it is not one.
 */
function friendPhysicalId (type: string, physicalId: unknown): string | number | undefined {
  if (typeof physicalId !== 'string' && typeof physicalId !== 'number') {
    return undefined
  }
  if (!NUMERIC_ID_TYPES.has(type)) {
    return String(physicalId)
  }
  const id = typeof physicalId === 'number' ? physicalId : physicalId.trim() === '' ? NaN : Number(physicalId)
  return Number.isFinite(id) ? id : undefined
}

/**
 * Why `variable` is not one generated code can refer to a construct by, if
 * it is not: its name and `local` must be identifiers, `local` only on a
 * `named` variable, its file a root-relative path (`isRootRelativePath`)
 * and its kind a known one.
 */
function variableProblem (variable: unknown): string | undefined {
  if (typeof variable !== 'object' || variable === null) {
    return 'no variable'
  }
  const { name, file, kind, local } = variable as Partial<GenerateFriendVariable>
  if (typeof name !== 'string' || !IDENTIFIER.test(name)) {
    return `variable name ${JSON.stringify(name)} is not an identifier`
  }
  if (!isRootRelativePath(file)) {
    return `variable file ${JSON.stringify(file)} is not a relative path generated code can import`
  }
  if (!FRIEND_VARIABLE_KINDS.has(kind)) {
    return `unknown variable kind ${JSON.stringify(kind)}`
  }
  if (local !== undefined && (kind !== 'named' || typeof local !== 'string' || !IDENTIFIER.test(local))) {
    return `variable local ${JSON.stringify(local)} is not an identifier of a named export`
  }
  return undefined
}

/** The binding of a friend, or why it cannot be registered under its variable. */
function friendBinding (friend: unknown): FriendBinding | string {
  if (typeof friend !== 'object' || friend === null) {
    return 'not an object'
  }
  const { type, logicalId, physicalId, variable } = friend as Partial<GenerateFriend>
  if (typeof type !== 'string' || !Object.hasOwn(registerFriend, type)) {
    return `unsupported type ${JSON.stringify(type)}`
  }
  if (typeof logicalId !== 'string') {
    return 'no logical ID'
  }
  const id = friendPhysicalId(type, physicalId)
  if (id === undefined) {
    return `invalid physical ID ${JSON.stringify(physicalId)}`
  }
  const problem = variableProblem(variable)
  if (problem !== undefined) {
    return problem
  }
  const { name, file, kind, local } = variable as GenerateFriendVariable
  // A default export is bound to the variable's name; so is a variable
  // only its own file can use, which is never imported.
  const friendExport: FriendExport = kind === 'named'
    ? { type, logicalId, filePath: file, exportName: name, ...(local !== undefined ? { local } : {}) }
    : { type, logicalId, filePath: file, exportName: 'default', local: name, sameFileOnly: kind === 'local' }
  return { friend: { type, logicalId, physicalId: id } as FriendResourceSync, friendExport }
}

/**
 * The valid friends of `friends` (`GenerateChanges.friends`). A non-object,
 * a friend of a type the codegens do not refer to, one without a usable
 * physical ID, and one whose `variable` is not a JavaScript identifier, a
 * root-relative file (`isRootRelativePath`) and a known kind are skipped,
 * and handed to `onSkipped` with the reason: a reference to it renders as
 * it would without the friend.
 */
export function validFriends (
  friends: readonly unknown[] | undefined,
  onSkipped?: SkippedFriendHandler,
): FriendBinding[] {
  const valid: FriendBinding[] = []
  for (const friend of Array.isArray(friends) ? friends : []) {
    const binding = friendBinding(friend)
    if (typeof binding === 'string') {
      onSkipped?.(friend, binding)
    } else {
      valid.push(binding)
    }
  }
  return valid
}

/** Registers friends `validFriends` accepted on `context` under their variables. */
export function registerFriendVariables (context: Context, friends: readonly FriendBinding[]): void {
  for (const { friend, friendExport } of friends) {
    const register = registerFriend[friend.type] as FriendRegistration<FriendType>
    register(context, friend, friendExport)
  }
}

/**
 * The import base of a resource (`GenerateResource.sourceFile`), when it is
 * a root-relative path (`isRootRelativePath`); otherwise friend imports are
 * resolved from the generated file.
 */
export function importBaseOf (resource: GenerateResource | undefined): string | undefined {
  const sourceFile = resource?.sourceFile
  return isRootRelativePath(sourceFile) ? sourceFile : undefined
}

/** The resource types whose construct `GenerateResource.variable` names. */
const OWN_VARIABLE_TYPES: ReadonlySet<string> = new Set([
  'alert-channel',
  'check-group',
  'private-location',
  'status-page',
  'status-page-service',
  'check',
  'dashboard',
  'maintenance-window',
  'status-page-automation-rule',
])

/**
 * The resource types whose construct no other generated code refers to and
 * whose codegen declares it with `Context.declareConstruct`.
 */
const DECLARED_ONLY_TYPES: ReadonlySet<string> = new Set([
  'check',
  'dashboard',
  'maintenance-window',
  'status-page-automation-rule',
])

/** A check's stored script paths (`scriptPath`, `setupScriptPath`, `tearDownScriptPath`), each if a string. */
function storedScriptPaths (payload: any): { script?: string, setupScript?: string, tearDownScript?: string } {
  const stored = (value: unknown) => typeof value === 'string' && value !== '' ? value : undefined
  return {
    script: stored(payload?.scriptPath),
    setupScript: stored(payload?.setupScriptPath),
    tearDownScript: stored(payload?.tearDownScriptPath),
  }
}

/** The config path a Playwright check suite's test command names, if it names one (`unfoldTestCommand`). */
function playwrightConfigPathOf (payload: any): string | undefined {
  const testCommand = payload?.checkType === 'PLAYWRIGHT' ? payload?.testCommand : undefined
  return typeof testCommand === 'string' ? unfoldTestCommand(testCommand).playwrightConfigPath : undefined
}

/**
 * Whether a check's `sourceFile` is a file of its own rather than one that
 * declares its construct: a check built from `testMatch` has its spec file
 * as its source file, a Playwright check suite declared in `checkly.config`
 * that config. It is when it names one of the check's stored script paths
 * or its Playwright config path, whole path segments compared from the
 * end, since the stored paths are relative to the project's base path,
 * which may be a folder below the root `sourceFile` is relative to; and for
 * a Playwright check suite, when its name starts with `playwright.config`.
 *
 * @returns The part of `sourceFile` before the stored path it names (the
 * base path's folder with a trailing `/`, or `''`), `''` for a suite named
 * after its config alone, and undefined when it is not a file of its own.
 * The base path's folder is inferred only this way, for a check whose
 * `sourceFile` is one of its own files; every other check's stored paths
 * are taken as relative to the root. The inference stands in for
 * `GenerateResource.basePath` when that is not given, as for a project
 * last deployed by a CLI that did not send its base path.
 */
function checkOwnFilePrefix (payload: any, sourceFile: string): string | undefined {
  const ownFiles = [...Object.values(storedScriptPaths(payload)), playwrightConfigPathOf(payload)]
  for (const ownFile of ownFiles) {
    const normalized = ownFile?.replace(/\\/g, '/')
    if (normalized !== undefined && (sourceFile === normalized || sourceFile.endsWith(`/${normalized}`))) {
      return sourceFile.slice(0, sourceFile.length - normalized.length)
    }
  }
  return isSuiteConfigFile(payload, sourceFile) ? '' : undefined
}

/** Whether `sourceFile` is named `playwright.config…` and `payload` is a Playwright check suite's. */
function isSuiteConfigFile (payload: any, sourceFile: string): boolean {
  return payload?.checkType === 'PLAYWRIGHT' && path.posix.basename(sourceFile).startsWith('playwright.config')
}

/**
 * `storedPath` (a stored script path, config path or `workingDir`) joined
 * with `folder`, relative to the root and `''` for the root itself;
 * undefined when it is absolute (`/x`, `D:/x`, so not relative to `folder`)
 * or the join does not stay below the root.
 */
function joinBelow (folder: string, storedPath: string): string | undefined {
  const normalized = storedPath.replace(/\\/g, '/')
  if (/^(\/|[A-Za-z]:)/.test(normalized)) {
    return undefined
  }
  const joined = path.posix.join(folder, normalized)
  if (joined === '.') {
    return ''
  }
  return isRootRelativePath(joined) ? joined : undefined
}

/**
 * `GenerateResource.basePath` as a folder relative to the root, without a
 * trailing `/`, `''` for the root; undefined when absent, absolute, or not
 * `''` or a root-relative path.
 */
function basePathOf (resource: GenerateResource): string | undefined {
  const { basePath } = resource
  // An absolute path (`/`, `//x`) names no folder below the root, even once
  // its slashes are stripped.
  if (typeof basePath !== 'string' || basePath.startsWith('/')) {
    return undefined
  }
  const folder = basePath.replace(/\/+$/, '')
  return folder === '' || isRootRelativePath(folder) ? folder : undefined
}

/**
 * The folder a Playwright check suite's config path is relative to: the
 * project's base path joined with the suite's `workingDir`, `''` for the
 * root. A `workingDir` that is not a relative path staying below the root
 * (absolute, as `/x` or `D:/x`, or climbing out with `..`) adds nothing.
 */
function playwrightConfigFolderOf (basePath: string, workingDir: unknown): string {
  if (typeof workingDir !== 'string' || workingDir === '') {
    return basePath
  }
  return joinBelow(basePath, workingDir) ?? basePath
}

/**
 * Where a check's stored paths go: `script(storedPath)`, the path relative
 * to the root of a stored script path, undefined for one that cannot be
 * placed below the root; `config`, the folder of a Playwright check suite's
 * config path (see `ConstructDeclaration.storedPathPrefix`); and whether
 * `sourceFile` is one of its own files. From `GenerateResource.basePath`
 * when usable, the script path joined with it as own-file detection joins
 * it (so `../shared/x.spec.ts` below `packages/app` is
 * `packages/shared/x.spec.ts`); else inferred by `checkOwnFilePrefix`, the
 * prefix put before a root-relative stored path.
 */
function checkStoredPathFolders (
  resource: GenerateResource,
  sourceFile: string,
): { script: (storedPath: string) => string | undefined, config: string, ownFile: boolean } {
  const basePath = basePathOf(resource)
  if (basePath === undefined) {
    const inferred = checkOwnFilePrefix(resource.payload, sourceFile)
    return {
      script: storedPath => isRootRelativePath(storedPath) ? `${inferred ?? ''}${storedPath}` : undefined,
      config: inferred ?? '',
      ownFile: inferred !== undefined,
    }
  }
  // A file of the check's own: one of its stored script paths below the
  // base path, its config path below the config folder, or a suite's
  // `playwright.config…`.
  const script = (storedPath: string) => joinBelow(basePath, storedPath) || undefined
  const config = playwrightConfigFolderOf(basePath, resource.payload?.workingDir)
  const configPath = playwrightConfigPathOf(resource.payload)
  const ownFile = Object.values(storedScriptPaths(resource.payload))
    .some(storedPath => storedPath !== undefined && script(storedPath) === sourceFile)
    || (configPath !== undefined && joinBelow(config, configPath) === sourceFile)
    || isSuiteConfigFile(resource.payload, sourceFile)
  return { script, config, ownFile }
}

/** The variable `resource` declares its construct as, if `GenerateResource.variable` names a usable one. */
function ownVariableOf (resource: GenerateResource, sourceFile: string): OwnVariable | undefined {
  const { variable } = resource
  if (!OWN_VARIABLE_TYPES.has(resource.type) || variableProblem(variable) !== undefined
    || variable!.file !== sourceFile) {
    return undefined
  }
  const { name, kind, local } = variable!
  return local !== undefined && local !== name ? { name, kind, local } : { name, kind }
}

/** Where a check's scripts go: their stored paths below its base path, those that stay below the root. None for another resource. */
function placedScriptPaths (
  resource: GenerateResource,
  sourceFile: string,
): Partial<Record<'script' | 'setupScript' | 'tearDownScript', string>> {
  const folders = resource.type === 'check' ? checkStoredPathFolders(resource, sourceFile) : undefined
  if (folders === undefined) {
    return {}
  }
  return Object.fromEntries(Object.entries(storedScriptPaths(resource.payload)).flatMap(([kind, storedPath]) => {
    const placed = storedPath !== undefined ? folders.script(storedPath) : undefined
    return placed !== undefined ? [[kind, placed]] : []
  }))
}

/** The extension of a spec file name: `$1` is what is left without its script extension. */
const SPEC_EXTENSION = /(\.(?:spec|test))\.[cm]?[jt]sx?$/

/**
 * The file the construct of a check whose `sourceFile` is one of its own
 * files is generated into: beside that file, so that its relative paths are
 * those of code in the project's own folder, under the name the codegen
 * gives the check's file (from its name or its filename tag), or under
 * `support.stem` when those give none. It ends in `.check.ts`, as the CLI's
 * default `checkMatch` expects, unless the tag gives a script extension
 * (`smoke.monitor.ts`), which is kept: the project's own `checkMatch` is
 * not known here, and may match another suffix or only some folders. A
 * spec's (`.spec.ts`, `.test.ts`) is not kept, as beside the project's specs
 * its `testMatch` could make a check of the file. Numbered (`<name>-2.check.ts`) where it would be `sourceFile`, one of the
 * check's scripts or one of `projectFiles`, files the project has; compared
 * without case, as file systems may (see `projectFilesOf`).
 */
function fileBesideOwnFile (
  resource: GenerateResource,
  sourceFile: string,
  support: SupportFiles,
  projectFiles: ReadonlySet<string>,
): string {
  const { name, tags } = resource.payload ?? {}
  const { fullPath } = new Context().filePath('', typeof name === 'string' ? name : '', {
    tags: Array.isArray(tags) ? tags.filter(tag => typeof tag === 'string') : undefined,
  })
  // A filename tag may name a folder, or carry an extension.
  const base = path.basename(fullPath)
  // A file whose name starts with a dot is not found by a check glob.
  const named = base === '' || base.startsWith('.') ? support.stem : base.replace(SPEC_EXTENSION, '$1')
  const [, stem, suffix] = /^(.+?)((?:\.[^.]+)?\.[cm]?[jt]sx?)$/.exec(named) ?? [undefined, named, '.check.ts']
  const own = new Set([sourceFile, support.script, support.setupScript, support.tearDownScript]
    .map(file => file?.toLowerCase()))
  for (let nth = 1; ; nth += 1) {
    const file = path.posix.join(support.directory, `${stem}${nth === 1 ? '' : `-${nth}`}${suffix}`)
    const key = file.toLowerCase()
    if (!own.has(key) && !projectFiles.has(key)) {
      return file
    }
  }
}

/**
 * The files the project is known to have, in lower case, for
 * `constructDeclarationOf`: those declaring `friends`, and the `sourceFile`
 * of each of `resources` with, for a check, the scripts placed by it.
 */
export function projectFilesOf (
  friends: readonly FriendBinding[],
  resources: readonly GenerateResource[] = [],
): ReadonlySet<string> {
  return new Set([
    ...friends.map(binding => binding.friendExport.filePath),
    ...resources.flatMap(resource => {
      const sourceFile = importBaseOf(resource)
      return sourceFile === undefined ? [] : [sourceFile, ...Object.values(placedScriptPaths(resource, sourceFile))]
    }),
  ].map(file => file.toLowerCase()))
}

/**
 * How the project declares `resource`'s construct, for
 * `Context.setDeclaration`. Without a usable `sourceFile` (`importBaseOf`),
 * nothing: the codegen's own paths and names, and no friends. With one:
 *
 * - the construct is generated into `sourceFile`, as it is, and friend
 *   imports are resolved from it, unless the resource is a check and it is
 *   one of the check's own files (`checkOwnFilePrefix`), when the construct
 *   is generated into a file beside it (`fileBesideOwnFile`) and friend
 *   imports are resolved from that file;
 * - its variable is `GenerateResource.variable`, when usable and the
 *   construct is generated into `sourceFile`;
 * - a check's scripts go to their stored paths, below its base path (see
 *   below), when the result is a root-relative path (`isRootRelativePath`),
 *   and other script and style files next to
 *   `sourceFile`, named after the resource's logical ID (see
 *   `Context.supportFilePath`), which another resource's cannot share.
 *
 * The stored script paths are relative to the deploying project's base
 * path (its workspace or `package.json` folder), and a Playwright check
 * suite's config path to that folder joined with the suite's `workingDir`;
 * the base path is the root `sourceFile` is relative to only when the
 * project sits at the repository's root. Given `GenerateResource.basePath`,
 * those folders are prepended to the paths, and a `sourceFile` is one of
 * the check's own files when it names one of the joined paths. Without it,
 * for a check whose `sourceFile` is one of its own files the folder is
 * inferred, as the part of `sourceFile` before the stored path, and is
 * prepended to those paths; otherwise they are taken as relative to the
 * root, and below it a path misses that folder.
 */
export function constructDeclarationOf (
  resource: GenerateResource | undefined,
  projectFiles: ReadonlySet<string>,
): ConstructDeclaration {
  const sourceFile = importBaseOf(resource)
  if (resource === undefined || sourceFile === undefined) {
    return {}
  }
  const isCheck = resource.type === 'check'
  const support: SupportFiles = {
    directory: path.posix.dirname(sourceFile),
    stem: cased(resource.logicalId, 'kebab-case') || cased(resource.type, 'kebab-case'),
    ...placedScriptPaths(resource, sourceFile),
  }
  const folders = isCheck ? checkStoredPathFolders(resource, sourceFile) : undefined
  const ownFile = folders?.ownFile === true
  // A check's own file (a spec, a Playwright config) declares no construct,
  // so it has no variable to declare one under.
  const variable = ownFile ? undefined : ownVariableOf(resource, sourceFile)
  return {
    file: ownFile ? fileBesideOwnFile(resource, sourceFile, support, projectFiles) : sourceFile,
    ...(variable !== undefined ? { variable } : {}),
    support,
    ...(folders?.config ? { storedPathPrefix: folders.config } : {}),
  }
}

/**
 * Generates the constructs for `changes` into `program`, which the caller
 * then writes or renders. A resource that fails to generate is returned as a
 * failure, and the files of the other resources are still generated; a
 * friend or auxiliary resource that cannot be processed throws instead,
 * since every resource could depend on it.
 *
 * The program must be new: generated files accumulate in it.
 */
export function generateIntoProgram<R extends GenerateResource> (
  changes: ImportChanges<R>,
  program: Program,
  codegen: ConstructCodegen,
  options: GenerateIntoProgramOptions = {},
): GenerateFailure<R>[] {
  const context = options.context ?? new Context({
    projectDefaults: options.projectDefaults,
    referencedNames: options.referencedNames,
    declaredPrivateLocationSlugs: options.declaredPrivateLocationSlugs,
    takenFilePaths: options.takenFilePaths,
  })

  const failures = new Map<string, GenerateFailure<R>>()

  const { friends, auxiliary } = changes

  if (friends) {
    for (const resource of friends) {
      try {
        const register = Object.hasOwn(registerFriend, resource.type)
          ? registerFriend[resource.type] as FriendRegistration<FriendType>
          : undefined
        if (register === undefined) {
          throw new Error(`Unable to process unsupported friend resource type '${resource.type}'.`)
        }

        const friendExport = options.friendExport?.(resource.type, resource.logicalId)
        if (friendExport === undefined) {
          throw new Error(`Received friend resource '${resource.logicalId}' that was not requested for.`)
        }

        register(context, resource, friendExport)
      } catch (cause) {
        throw new Error(`Failed to process friend resource '${resource.type}:${resource.physicalId}' (${resource.logicalId}): ${cause}`, { cause })
      }
    }
  }

  if (auxiliary) {
    const globalSnippetFiles = new Set<StaticAuxiliaryFile>()

    for (const resource of auxiliary) {
      try {
        switch (resource.type) {
          case 'snippet': {
            const snippet = resource.payload

            const deferred = options.deferRefusedSnippets ?? false
            const refusal = snippetRefusal(snippet, deferred)
            if (refusal !== undefined) {
              if (!deferred) {
                throw refusal
              }
              // One that cannot even be identified cannot be referred to.
              if (typeof snippet?.id === 'number') {
                const name = typeof snippet.name === 'string' ? snippet.name : undefined
                context.registerRefusedSnippet(snippet.id, name, refusal)
              }
              break
            }

            const snippetFilePath = context.snippetFilePath(snippet.id, snippet.name)

            const snippetFile = program.staticSupportFile(
              snippetFilePath.fullPath,
              snippet.script,
            )

            globalSnippetFiles.add(snippetFile)

            context.registerAuxiliarySnippetFile(snippet.id, snippetFile)

            break
          }
          case 'private-location': {
            const { physicalId, slugName } = auxiliaryPrivateLocation(resource)
            context.registerAuxiliaryPrivateLocationSlug(physicalId, slugName)
            break
          }
          case 'status-page': {
            registerAuxiliaryStatusPage(context, auxiliaryStatusPage(resource))
            break
          }
          default:
            throw new Error(`Unable to process unsupported auxiliary resource type '${resource.type}'.`)
        }
      } catch (cause) {
        throw new Error(`Failed to process auxiliary resource '${resource.type}:${resource.physicalId}': ${cause}`, { cause })
      }
    }

    // Due to questionable historical design choices, snippets may
    // reference other snippets in two ways:
    //
    // 1. From the same folder (i.e. `require('./other-snippet')`) if
    //    the requiring snippet is NOT the main entrypoint, but has
    //    itself been required by another snippet or script.
    // 2. From the magic './snippets' folder using
    //    `require('./snippets/other-snippet')` irrespective of whether
    //    the requiring snippet is the main entrypoint or not (works in
    //    either case).
    //
    // To emulate this functionality with a proper file structure, we
    // need to check if any global snippets are using the second method,
    // and create appropriate aliases in the beatifully named
    // './snippets/snippets/' folder so that the paths can resolve
    // without modification.
    for (const globalSnippetFile of globalSnippetFiles) {
      const content = globalSnippetFile.content.toString()
      // Not a use by the generated code: only what a construct's scripts use
      // counts as one (`Context.usedAuxiliarySnippetFiles`).
      const snippetFiles = context.snippetFilesRequiredBy(content)
      for (const snippetFile of snippetFiles) {
        const localSnippetFile = program.generatedSupportFile(`snippets/snippets/${snippetFile.basename}`)
        localSnippetFile.header(docComment(
          `This file has been generated to help resolve cross-snippet imports.\n`
          + `\n`
          + `We recommend rewriting your imports to not reference this file, after which\n`
          + `you may remove it.`,
        ))
        localSnippetFile.plainImport(localSnippetFile.relativePath(snippetFile))
      }
    }
  }

  // Sorted so that a resource is prepared after the resources it refers to.
  // A copy, so the caller's list keeps its order.
  const resources = sortResources([...changes.resources] as any[]) as R[]

  // Set around both phases: `prepare` picks the construct's file and
  // reserves its variable, `gencode` writes it and resolves its imports.
  // One declaration object per resource, which the context keeps what it
  // reserved for the resource by.
  const projectFiles = options.projectFiles ?? new Set<string>()
  const declarations = new Map(
    resources.map(resource => [resource, constructDeclarationOf(resource, projectFiles)]),
  )
  const declare = (resource: R | undefined) => {
    if (options.asDeclared === true) {
      context.setDeclaration(resource === undefined ? undefined : declarations.get(resource))
    }
  }

  for (const resource of resources) {
    try {
      declare(resource)
      try {
        codegen.prepare(resource.logicalId, resource as any, context)
        // The variable of a construct no other code refers to is reserved
        // here too, before any resource's gencode imports into its file.
        const declaration = options.asDeclared === true ? declarations.get(resource) : undefined
        if (declaration?.file !== undefined && DECLARED_ONLY_TYPES.has(resource.type)
          && importRefusalOf(resource, options) === undefined) {
          context.reserveDeclaredVariable(program.constructFilePath(declaration.file))
        }
      } finally {
        declare(undefined)
      }
    } catch (cause) {
      if (!(cause instanceof Error)) {
        throw cause
      }

      failures.set(resource.logicalId, {
        resource,
        cause,
      })
    }
  }

  for (const resource of resources) {
    if (failures.has(resource.logicalId)) {
      continue
    }

    try {
      // A check type `checkly import` refuses must not be written into a
      // project: a suite that reaches a plan (an API without the rule that
      // leaves them out) is reported as not importable instead.
      const importRefusal = importRefusalOf(resource, options)
      if (importRefusal !== undefined) {
        throw new Error(importRefusal)
      }
      declare(resource)
      try {
        codegen.gencode(resource.logicalId, resource as any, context)
      } finally {
        declare(undefined)
      }
    } catch (cause) {
      if (!(cause instanceof Error)) {
        throw cause
      }

      // A failed resource leaves no name taken in its file.
      if (options.asDeclared === true) {
        context.releaseDeclaredVariable(declarations.get(resource)!)
      }
      failures.set(resource.logicalId, {
        resource,
        cause,
      })
    }
  }

  return [...failures.values()]
}

/** Why `checkly import` refuses a check of the resource's type, if it does and the options do not allow it. */
function importRefusalOf (resource: GenerateResource, options: GenerateIntoProgramOptions): string | undefined {
  return resource.type === 'check' && options.generateImportRefusedCheckTypes !== true
    ? IMPORT_REFUSED_CHECK_TYPES.get(resource.payload?.checkType)
    : undefined
}

/**
 * The paths of the snippet files, and of their `snippets/snippets/` aliases,
 * that nothing generated needs: neither a construct's scripts, nor a snippet
 * those reach by requiring it, directly or through further snippets.
 */
function unusedSnippetPaths (context: Context): Set<string> {
  const reached = new Set<ProgramFile>()
  // Snippets required through `./snippets/`, which resolve through an alias.
  const aliased = new Set<ProgramFile>()
  const queue = [...context.usedAuxiliarySnippetFiles]

  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (reached.has(file)) {
      continue
    }
    reached.add(file)
    if (!(file instanceof StaticAuxiliaryFile)) {
      continue
    }
    const content = file.content.toString()
    for (const required of context.snippetFilesRequiredBy(content)) {
      aliased.add(required)
    }
    queue.push(...context.snippetFilesRequiredBy(content, { sameFolder: true }))
  }

  const unused = new Set<string>()
  for (const file of context.auxiliarySnippetFiles) {
    if (!reached.has(file)) {
      unused.add(path.normalize(file.path))
    }
    if (!aliased.has(file)) {
      unused.add(path.join('snippets', 'snippets', file.basename))
    }
  }
  return unused
}

/**
 * Generates `checkly/constructs` code for `changes` in memory: TypeScript
 * construct files (`*.check.ts`), the spec files of browser and multi-step
 * checks (`*.spec.ts`), and their support files (scripts, snippets). Nothing
 * is read from or written to disk, and the result depends on the arguments
 * alone. Each file says whether it declares constructs or supports one
 * (`GeneratedConstructFile.kind`), and a support file that holds a
 * resource's property as it is says which (`GeneratedConstructFile.property`).
 *
 * A resource with a `sourceFile` is generated as its project declares it
 * (see `GenerateResource`): its construct in `sourceFile`, declared as its
 * `variable`, a check's scripts at their stored paths, and its other script
 * and style files next to `sourceFile`. Every relative path its construct
 * holds (an import, a script's `entrypoint`, a suite's
 * `playwrightConfigPath`) is relative to the file the construct is written
 * to. A resource without one is generated as `checkly import` would write
 * it, under `resources/`.
 *
 * A construct file at `sourceFile` holds only the constructs generated in
 * the call, not the other constructs the project's file declares.
 *
 * Support file paths are chosen across the resources of one call: two
 * checks whose stored script paths are the same share the file when their
 * scripts are the same, and the later one falls back to a file of its own
 * otherwise, and fallback names are numbered against those of the other
 * resources. `generateConstructDiff`, which renders one resource, shows the
 * same paths as these files when the call holds that resource alone among
 * the resources with support files (scripts, specs, stylesheets).
 *
 * A resource that cannot be generated is listed in `failures` with the
 * reason, and the files of the other resources are still returned, without
 * anything the failed resource would have contributed. The
 * reason is an `UnsupportedResourceTypeError` for a resource type no codegen
 * covers, an `ImportSafetyViolation` or `UnsupportedScriptError` for a
 * resource whose content cannot be converted, or a plain `Error` otherwise.
 * An error raised while a construct expression is
 * being built reaches `failures` wrapped in a plain `Error` that adds where
 * it happened, so look for these classes along the `cause` chain.
 *
 * `auxiliary` may hold every snippet of the account: only the snippets the
 * generated code uses are returned, with those they require in turn. A
 * snippet the codegen cannot convert fails only a resource that uses it,
 * with the reason (such as an `UnsupportedScriptError`) on the `cause`
 * chain.
 *
 * A Playwright check suite is generated as its `PlaywrightCheck` construct
 * alone, without the Playwright project its code bundle holds (config,
 * tests, dependencies), which cannot be unpacked as source. Its
 * `playwrightConfigPath` assumes the root of the generated code is the
 * project's `package.json` folder (see `PlaywrightCheckCodegen`).
 *
 * A reference to a resource outside `changes` renders as the variable the
 * project binds it to, when `friends` lists the resource with one (see
 * `GenerateFriend`): an import of a `named` or `default` variable, specified
 * relative to the directory of the referring resource's `sourceFile`, or
 * the variable as it is, without an import, when the friend is declared in
 * that very file. A `local` variable is used only that way. A variable the
 * generated file cannot take as it is (another binding of the file, the
 * construct's own variable included, has its name) is not used. Friends are
 * used only for a resource with a `sourceFile`. Any other reference renders
 * as `fromId()`, with its name from `referencedNames` when given; a private
 * location outside `changes` that `auxiliary` lists renders as its slug name
 * instead, unless its slug is in `declaredPrivateLocationSlugs`.
 *
 * A check built from `testMatch` has its spec file as its `sourceFile`, and
 * a Playwright check suite declared in `checkly.config` that config: such a
 * file declares no construct, so the check's construct is generated into a
 * file beside it, which its friend imports are relative to too, while its
 * scripts still go to their stored paths. The stored script paths are
 * taken as relative to the root `sourceFile` is relative to, which holds
 * only for a project at the repository's root.
 *
 * @experimental See the `checkly/codegen` entry: intended for Checkly's own
 * services, and not covered by semver guarantees until stated otherwise.
 *
 * A friend that is not valid (see `validFriends`) is skipped,
 * and handed to `onSkippedFriend` with the reason.
 *
 * A friend declared in the resource's own `sourceFile` is referred to by
 * its variable as if it were declared above the construct: the binding
 * carries no position in the file. Code pasted above that declaration reads
 * the `const` before it is initialized and throws when it runs.
 *
 * @throws Error if an auxiliary resource is of a type other than `snippet`
 * or `private-location`, or an auxiliary private location lacks its ID or
 * slug name.
 */
export function generateConstructFiles (
  changes: GenerateChanges,
  options: GenerateOptions = {},
): GenerateResult {
  // Only the fields the entry documents are passed on, whatever a caller
  // from plain JavaScript hands in.
  const { projectDefaults, referencedNames, declaredPrivateLocationSlugs, onSkippedFriend } = options
  const failures: GenerateFailure[] = []
  let resources = changes.resources
  const friends = validFriends(changes.friends, onSkippedFriend)
  // Of every resource, so that one that fails keeps its file from the others.
  const projectFiles = projectFilesOf(friends, resources)

  // A resource that fails part-way may already have added a file, or an
  // import to a file, so after a failure the remaining resources are
  // generated again into a new program, as `checkly import` does when it
  // retries without the failed ones. A resource that only fails once another
  // is gone is caught by the next round; each round removes at least one.
  for (;;) {
    const program = new Program({
      rootDirectory: '.',
      constructFileSuffix: '.check',
      specFileSuffix: '.spec',
      language: 'typescript',
    })
    const codegen = new ConstructCodegen(program)
    const context = new Context({
      projectDefaults,
      referencedNames,
      declaredPrivateLocationSlugs,
      playwrightConfigRelativeTo: 'generated-file',
    })
    registerFriendVariables(context, friends)

    const round = generateIntoProgram(
      { resources, auxiliary: changes.auxiliary },
      program,
      codegen,
      {
        context,
        deferRefusedSnippets: true,
        generateImportRefusedCheckTypes: true,
        asDeclared: true,
        projectFiles,
      },
    )

    if (round.length === 0) {
      const unused = unusedSnippetPaths(context)
      const constructPaths = new Set(program.generatedConstructFiles.map(file => path.normalize(file.path)))
      const files = program.render().filter(file => !unused.has(path.normalize(file.path))).map(file => {
        const property = context.propertyOfFile(file.path)
        const generated: GeneratedConstructFile = {
          path: file.path.replace(/\\/g, '/'),
          content: file.content.toString(),
          kind: constructPaths.has(path.normalize(file.path)) ? 'construct' : 'support',
        }
        if (property !== undefined && generated.kind === 'support') {
          generated.property = property
        }
        return generated
      })
      return { files, failures }
    }

    failures.push(...round)
    const failed = new Set(round.map(failure => failure.resource))
    resources = resources.filter(resource => !failed.has(resource))
  }
}
