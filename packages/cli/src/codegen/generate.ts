import path from 'node:path'

import { docComment, Program } from '../sourcegen/index.js'
import { ProgramFile, StaticAuxiliaryFile } from '../sourcegen/program.js'
import { ConstructCodegen, sortResources } from '../constructs/construct-codegen.js'
import { IMPORT_REFUSED_CHECK_TYPES } from '../constructs/check-codegen.js'
import { Context, type ProjectDefaults, type ReferencedNames } from '../constructs/internal/codegen/index.js'
import { isSnippet, parseSnippetDependencies } from '../constructs/internal/codegen/snippet.js'
import type { StatusPageVersion } from '../constructs/internal/codegen/context.js'
import type { ConstructExport } from '../constructs/session.js'
import type { AuxiliaryResourceSync, FriendResourceSync } from '../rest/projects.js'

/** A resource to generate a construct for, as an import plan carries it. */
export interface GenerateResource {
  type: string
  logicalId: string
  physicalId?: string | number
  payload: any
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
export interface GenerateChanges<R extends GenerateResource = GenerateResource> {
  resources: R[]
  auxiliary?: AuxiliaryResourceSync[]
}

/**
 * The changes of an import plan, which also lists the resources the project
 * already declares (`friends`), for the generated code to import from the
 * project's own files.
 */
export interface ImportChanges<R extends GenerateResource = GenerateResource> extends GenerateChanges<R> {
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
   * The construct file each resource is written to, relative to the root
   * of the generated code with `/` separators and with its extension
   * (`checks/orders-api.check.ts`). Absent, the codegen chooses
   * (`resources/<kind>/<name>/<name>.check.ts`). Given, it must answer for
   * every resource that has a construct file of its own: a resource it
   * returns `undefined` for fails, so the caller's paths and the codegen's
   * never mix. A resource without a construct file of its own (an alert
   * channel subscription, a private location assignment) is not asked.
   *
   * Each construct file gets a support directory of its own, named after
   * the file without its extension and `.check` suffix, for the files only
   * it uses: its setup and teardown scripts, its spec file, the aliases its
   * scripts require snippets through, a dashboard's style
   * (`checks/orders-api/setup-script.ts`). Snippets the account shares stay
   * in the root's `snippets/` folder.
   *
   * A path fails its resource when it is absolute, leaves the root, has no
   * extension or no name before it (`checks/.check.ts`), when it or its
   * support directory is or lies in the shared `snippets/` folder, when it
   * or its support directory is the shared `secrets.ts` or the project's
   * `checkly.config.ts` (or lies in a folder of that name), or when it meets another resource's path: the same
   * file, a file or support directory inside the other's support directory,
   * or a support directory holding the other's file. Paths are compared
   * ignoring case, as a case-insensitive file system would, and a file
   * name used as a directory by the other path counts as meeting it. A
   * resource that fails, for whatever reason, releases its path for the
   * resources judged after it in the same round; one already refused for
   * meeting it earlier in that round stays failed.
   */
  constructFilePath?: (resource: GenerateResource) => string | undefined
  /**
   * Whether a secret environment variable, header or query parameter, and a
   * locked one whose value the payload does not carry (`null`), is written
   * with an empty value (`{ key: 'TOKEN', value: '', secret: true }`)
   * instead of `secret('TOKEN')` from a generated `secrets` file, which
   * fails the load of the whole project unless `CHECKLY_SECRET_TOKEN` is
   * set. Off by default.
   *
   * Only one of these blanks is harmless on deploy: a blank `secret: true`
   * environment variable of a check or group keeps the value stored under
   * its key (a new one without a stored value is refused). Every other
   * blank, a locked variable, a locked header or query parameter, or a
   * header or query parameter marked secret (the API keeps no secret
   * values for those), is deployed as written and overwrites the stored
   * value. A caller that turns this on must tell the person who receives
   * the code which values to fill in before they deploy.
   */
  blankSecrets?: boolean
  /**
   * The environment variable a resource's credential field is read from in
   * the generated code, or `undefined` to write the field's value. Asked
   * only about alert channels (`type` `alert-channel`, `physicalId` the
   * channel's ID): `field` `url` for a channel whose URL is written (Slack,
   * webhook, MS Teams, incident.io, Rootly, and a Telegram channel that
   * falls back to a plain webhook), and `field` `apiKey` for a Telegram
   * channel, whose URL carries its bot's API key. The field is then written
   * as `process.env.NAME ?? ''`: the value exactly as set, unparsed, so
   * template variables such as `{{CHECK_NAME}}` stay as they are. With the
   * variable unset the code still loads, and `checkly deploy` and
   * `checkly validate` report the blank as an empty property of that
   * channel; that check first shipped in `BLANK_CREDENTIAL_REPORT_VERSION`
   * (10.7.0), and older releases leave it to the API's validation of the
   * whole deploy. The name must be a valid identifier. A Telegram channel
   * whose URL is neither blank nor a bot URL is written as a plain webhook,
   * asked about its `url`.
   *
   * No other credential is asked about: a Rootly channel's `secret`, an
   * incident.io or Opsgenie `apiKey`, a PagerDuty `serviceKey`, a webhook's
   * headers, query parameters and `webhookSecret` are written as the payload
   * has them, so a caller that must keep them out of the code blanks them
   * in the payload itself.
   */
  secretEnvironmentVariables?: (type: string, physicalId: string | number, field: string) => string | undefined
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
   * Set on a file copied as Checkly stores it (a check's script or spec
   * file, a snippet, a dashboard's stylesheet) rather than written by the
   * codegen. `minimumChecklyVersion` reads only the files without it.
   */
  verbatim?: true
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
   * The context to generate against, for a caller that reads it afterwards.
   * Without it, one is created from `projectDefaults`, `referencedNames` and
   * `declaredPrivateLocationSlugs`, which are then the only options it takes.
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

export type FriendType = FriendResourceSync['type']

export type FriendRegistration<T extends FriendType> = (
  context: Context,
  friend: Extract<FriendResourceSync, { type: T }>,
  constructExport: ConstructExport,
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

  for (const resource of resources) {
    try {
      context.generating(resource, () => codegen.prepare(resource.logicalId, resource as any, context))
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
      const importRefusal = resource.type === 'check' && options.generateImportRefusedCheckTypes !== true
        ? IMPORT_REFUSED_CHECK_TYPES.get(resource.payload?.checkType)
        : undefined
      if (importRefusal !== undefined) {
        throw new Error(importRefusal)
      }
      context.generating(resource, () => codegen.gencode(resource.logicalId, resource as any, context))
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

  return [...failures.values()]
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
 * alone.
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
 * Friends (resources an import plan says the project already declares) are
 * not accepted, since there is no project to import them from: a `friends`
 * field is ignored, and a reference to any resource outside `changes`
 * renders as `fromId()`, with its name from `referencedNames` when given. A
 * private location outside `changes` that `auxiliary` lists renders as its
 * slug name instead, unless its slug is in `declaredPrivateLocationSlugs`.
 *
 * @experimental See the `checkly/codegen` entry: intended for Checkly's own
 * services, and not covered by semver guarantees until stated otherwise.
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
  const {
    projectDefaults,
    referencedNames,
    declaredPrivateLocationSlugs,
    constructFilePath,
    blankSecrets,
    secretEnvironmentVariables,
  } = options
  const failures: GenerateFailure[] = []
  let resources = changes.resources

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
      constructFilePath,
      blankSecrets,
      secretEnvironmentVariables,
    })

    const round = generateIntoProgram(
      { resources, auxiliary: changes.auxiliary },
      program,
      codegen,
      { context, deferRefusedSnippets: true, generateImportRefusedCheckTypes: true },
    )

    if (round.length === 0) {
      const unused = unusedSnippetPaths(context)
      const files = program.render().filter(file => !unused.has(path.normalize(file.path))).map(file => ({
        path: file.path.replace(/\\/g, '/'),
        content: file.content.toString(),
        ...(file.verbatim === true ? { verbatim: true as const } : {}),
      }))
      return { files, failures }
    }

    failures.push(...round)
    const failed = new Set(round.map(failure => failure.resource))
    resources = resources.filter(resource => !failed.has(resource))
  }
}
