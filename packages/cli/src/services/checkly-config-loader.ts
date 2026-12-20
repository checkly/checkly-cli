import * as path from 'path'
import fs from 'node:fs/promises'
import { findPlaywrightConfigPath, getDefaultChecklyConfig, writeChecklyConfigFile } from './util.js'
import { CheckProps, RuntimeCheckProps, ShouldFailProps } from '../constructs/check.js'
import { PlaywrightCheckProps } from '../constructs/playwright-check.js'
import { Session } from '../constructs/index.js'
import { Construct } from '../constructs/construct.js'
import { Diagnostics } from '../constructs/diagnostics.js'
import {
  InvalidPropertyValueDiagnostic,
  RemovedPropertyDiagnostic,
  RequiredPropertyDiagnostic,
  UnsupportedPropertyDiagnostic,
} from '../constructs/construct-diagnostics.js'
import { ConfigFileDiagnostics, InvalidConfigError } from './config-diagnostics.js'
import { validateRemovedDoubleCheck } from '../constructs/internal/common-diagnostics.js'
import { recordEngineDeclaringFile } from '../constructs/internal/engine-declaring-file.js'
import type { Region } from '../index.js'
import { ReporterType } from '../reporters/reporter.js'
import { PlaywrightConfig } from '../constructs/playwright-config.js'
import { FileLoader } from '../loader/index.js'
import { normalizeDependencyCacheVersion } from './check-parser/cache-hash.js'
import { BundlePackagesPrune, collectPackagePruneIssues } from './check-parser/package-prune.js'
import { parseEmbeddedPackageSpec } from './embedded-packages/spec.js'
import { Registries, collectRegistriesIssues } from './runner/registries.js'

export type CheckConfigDefaults =
  Pick<CheckProps,
  | 'activated'
  | 'alertChannels'
  | 'alertEscalationPolicy'
  | 'frequency'
  | 'locations'
  | 'muted'
  | 'privateLocations'
  | 'retryStrategy'
  | 'tags'
  >
  // Applies only to the check types that support it (see ShouldFailProps).
  & ShouldFailProps
  & Pick<RuntimeCheckProps,
  | 'environmentVariables'
  | 'runtimeId'
  >
  // This is used by BrowserChecks and MultiStepChecks.
  & { playwrightConfig?: PlaywrightConfig }

export type PlaywrightSlimmedProp = Pick<PlaywrightCheckProps, 'name' | 'activated'
  | 'muted' | 'locations' | 'tags' | 'frequency' | 'environmentVariables'
  | 'alertChannels' | 'privateLocations' | 'alertEscalationPolicy'
  | 'pwProjects' | 'pwTags' | 'installCommand' | 'testCommand' | 'group' | 'runParallel'
  | 'engine'> & { logicalId: string, playwrightConfigPath?: string }

export type ChecklyConfig<UpstreamName extends string = string> = {
  /**
   * Friendly name for your project.
   */
  projectName: string
  /**
   * Unique project identifier.
   */
  logicalId: string
  /**
   * Git repository URL.
   */
  repoUrl?: string
  /**
   * Checks default configuration properties.
   */
  checks?: CheckConfigDefaults & {
    /**
     * Glob pattern where the CLI looks for files containing Check constructs, i.e. all `.checks.ts` files
     */
    checkMatch?: string | string[]
    /**
     * List of glob patterns with directories to ignore.
     */
    ignoreDirectoriesMatch?: string[]

    playwrightConfig?: PlaywrightConfig

    /**
     * Browser checks default configuration properties.
     */
    browserChecks?: Omit<CheckConfigDefaults, 'shouldFail'> & {
      /**
       * Glob pattern where the CLI looks for Playwright test files, i.e. all `.spec.ts` files
       */
      testMatch?: string | string[]
    }
    /**
     * Multistep checks default configuration properties.
     */
    multiStepChecks?: Omit<CheckConfigDefaults, 'shouldFail'> & {
      /**
       * Glob pattern where the CLI looks for Playwright test files, i.e. all `.spec.ts` files
       */
      testMatch?: string | string[]
    }
    /**
     * Playwright config path to be used during bundling and playwright config parsing
     */
    playwrightConfigPath?: string

    /**
     * Extra files to be included into the playwright bundle
     */
    include?: string | string[]
    /**
     * List of playwright checks that use the defined playwright config path
     */
    playwrightChecks?: PlaywrightSlimmedProp[]
  }
  /**
   * Code-bundle configuration properties.
   */
  bundle?: {
    /**
     * Configuration for npm packages shipped inside the code bundle.
     */
    packages?: {
      /**
       * Dependencies to embed into the code bundle, letting Checkly runners
       * install packages they cannot fetch themselves — e.g. packages from a
       * private registry that is only reachable from your own network.
       * Applies to Playwright Check Suites only.
       *
       * Each entry is a package name (`'@acme/private-utils'`), which embeds
       * every version of that package found in the workspace lockfile, or an
       * exact `name@version` pin (`'legacy-private-pkg@2.1.0'`). A runner
       * installs an embedded package only in the versions that were
       * embedded, so a pin suits a package the lockfile holds in that one
       * version; the CLI warns when the lockfile also uses versions an
       * entry left out, which npm installs on Checkly cannot resolve. Names may
       * contain `*` wildcards (`'@acme/*'`, `'acme-*'`); a single `*` never
       * crosses the `/` scope separator, while a `**` does — `'**'` matches
       * every package, and `'**-foo'` matches names ending in `-foo` in any
       * scope or none. Directly before a `/`, a `**` may together with that
       * `/` also match nothing, glob-style: `'**' + '/utils'` (one string;
       * split here only because `*` followed by `/` would end this comment)
       * matches both `utils` and `@acme/utils`. (Earlier CLI releases
       * treated a run of stars as a single `*`.) List every package the
       * runner
       * cannot fetch, including private packages that only appear as
       * transitive dependencies of other private packages — dependencies of
       * listed packages are not embedded automatically.
       *
       * A `!` prefix turns an entry into an exclusion, which removes the
       * packages it matches from what the entries *before* it selected.
       * Entries therefore apply in order: `['@acme/*', '!@acme/legacy']`
       * embeds the whole scope except `@acme/legacy`, while the reverse
       * order embeds the whole scope, because the exclusion runs before
       * anything has been selected. An exclusion that removes nothing is a
       * no-op rather than an error. Removing every package an entry
       * selected also silences that entry: no "not found" error, and no
       * "cannot be embedded" warning even for packages it matched but did
       * not exclude — run with `DEBUG='checkly:cli:services:embedded-packages'`
       * to see what it reached. Since exclusions only subtract, a list of
       * nothing but exclusions selects nothing; a configuration whose
       * entries select no packages at all is reported as a warning.
       *
       * Only npm, pnpm, bun and Yarn Berry are supported at this time:
       * packages are resolved against the workspace lockfile
       * (`pnpm-lock.yaml`, `package-lock.json`, the text `bun.lock` —
       * bun's binary `bun.lockb` is not supported — or a Yarn Berry
       * `yarn.lock`; Yarn Classic v1 lockfiles are not) and always
       * verified against its recorded integrity hashes. Yarn Berry
       * lockfiles record no npm tarball integrity, so it is resolved from
       * the registry's package metadata instead — one small metadata
       * request per embedded package on every deploy, even with a warm
       * cache. Downloads read registry credentials from `npm_config_*`
       * environment variables, the project, workspace-root and user
       * `.npmrc` files, and pnpm's global `auth.ini` (where `pnpm login`
       * writes tokens on pnpm 11 and later), including the
       * scope-qualified keys `pnpm login --scope` writes. bun or yarn
       * users whose credentials live solely in `bunfig.toml` or
       * `.yarnrc.yml` must duplicate them into `.npmrc` or set
       * `npm_config_*` — referencing a token through an environment
       * variable (`${NPM_TOKEN}`), never as plaintext, because `.npmrc`
       * is uploaded with the code bundle. When the bundled lockfile is pruned to the code
       * bundle's contents, the embedded set follows it: packages the pruned
       * lockfile no longer references — dependencies of workspace members
       * that are not part of the bundle — are neither embedded nor
       * downloaded, even if an entry matches them. That usually means the
       * runner does not need the package at all; if the checks genuinely
       * need it, make the depending workspace member part of the bundle
       * rather than disabling pruning (`CHECKLY_LOCKFILE_PRUNE=0` restores
       * the unfiltered set, as a last resort). Changing the resolved set of
       * embedded packages invalidates the runner's dependency cache.
       */
      embed?: string[]
      /**
       * Dependencies to remove from the `package.json` files shipped inside
       * the code bundle — the workspace root's and every bundled workspace
       * member's. Applies to Playwright Check Suites only. The files on
       * disk are never modified; only the bundled copies are rewritten.
       *
       * The manifests are rewritten before the bundled lockfile is pruned
       * to the code bundle's contents, so the removed dependencies fall out
       * of the bundled lockfile too. This is the escape hatch for
       * dependencies that lockfile pruning alone cannot drop: with pnpm's
       * `auto-install-peers`, a bundled member's unused `peerDependencies`
       * are resolved as real dependencies of the regenerated lockfile even
       * though the bundled code never imports them. Because the rewritten
       * manifests only make sense next to a matching lockfile, the option
       * requires lockfile pruning: if the bundled lockfile cannot be pruned
       * in the same run — an unsupported package manager, a failed
       * regeneration, or `CHECKLY_LOCKFILE_PRUNE=0` — the original
       * manifests ship unchanged, with a warning. A bundle that ships no
       * lockfile has nothing to fall out of sync with, so the pruned
       * manifests always ship there.
       *
       * Accepts either an array of entries, or an object keyed
       * by dependency class (`dependencies`, `devDependencies`,
       * `peerDependencies` and `optionalDependencies`) whose values are
       * `true` (remove the whole class) or a pattern array (remove
       * matching entries from that class only). An array entry is a
       * package name pattern — removed from every dependency class of
       * every bundled manifest — or a member-scoped object (below).
       * Names may contain `*` wildcards (`'@acme/*'`, `'acme-*'`);
       * a single `*` never crosses the `/` scope separator, so a bare
       * `'*'` matches only unscoped names, while a `**` does cross it —
       * to remove a whole class, use `true` or `['**']`, not `['*']`.
       * Wildcards follow `bundle.packages.embed`'s rules, including the
       * glob-style zero-segment match of a `**` directly before a `/`.
       * (Earlier CLI releases treated a run of stars as a single `*`.)
       * A `!` prefix turns an entry into an exclusion that
       * removes what it matches from the entries *before* it selected,
       * with `bundle.packages.embed`'s order-sensitive semantics:
       * `['@acme/*', '!@acme/keep']` removes the scope except
       * `@acme/keep`, while the reverse order removes the whole scope
       * because the exclusion runs before anything has been selected. To
       * remove a whole class *except* some packages, select everything
       * first: `['**', '!@acme/keep']`.
       * In the class-keyed form `true` cannot be combined with
       * exclusions. Unlike `bundle.packages.embed` there are no
       * `name@version` pins; they are rejected at config load. Removed
       * `peerDependencies` take their `peerDependenciesMeta` entries with
       * them, and `peerDependencies: true` clears `peerDependenciesMeta`
       * entirely.
       *
       * A member-scoped entry — `{ member, remove }` or `{ member, keep }`
       * — applies only to the workspace members whose manifest `name` the
       * `member` pattern list selects, with the same wildcard and
       * `!`-exclusion grammar and ordering as the name patterns
       * (`['@acme/**', '!@acme/e2e']`). `'.'` selects the workspace root
       * (`'!.'` excludes it), and is the only selector for a root
       * manifest that has no `name` field.
       * `remove` subtracts like the global patterns and composes
       * with the other entries in listed order: a pattern list applies to
       * every dependency class, a class-keyed object to the mentioned
       * classes only, and inside these entries `true` is exactly the
       * `['**']` catch-all — a later exclusion can still spare entries
       * from it, and only the meta entries of actually-removed peers go
       * with it. `keep` inverts the reading: it declares the member's
       * entire remaining dependency set. Entries it does not select are
       * removed, classes a class-keyed `keep` does not mention are
       * emptied, and no other entry can remove a kept name — one `keep`
       * entry fully determines the member's bundled manifest regardless
       * of entry order, and multiple `keep` entries matching the same
       * member combine. An empty `keep` (`[]` or `{}`) is the explicit
       * spelling for "keep nothing": it empties every dependency class
       * of the matched members, deliberately without a warning. An
       * entry carries exactly one of `remove` and
       * `keep`. Prefer exact member names with `keep`: a wildcard can
       * sweep a future member into a keep set written for another
       * package. As a safety net, a `member` selector that matches no
       * member of the workspace at all warns at bundling time — a
       * selector for a real member the current run merely did not
       * bundle stays quiet, visible only in the `DEBUG` reach log —
       * and so does a keep pattern (exclusions and the bare `'**'`
       * catch-all aside) that ends up keeping nothing in a matched
       * member this run bundled — members outside the bundle are not
       * inspected. When one keep list serves several members and keeps
       * warning about members that legitimately do not declare some of
       * the kept packages, split it into per-member entries with
       * tailored lists.
       *
       * Pruning is not validated against the code: you are responsible for
       * not removing anything the bundled code actually needs at runtime.
       * A pattern that matches nothing is not an error. Changing the
       * pruned output invalidates the runner's dependency cache.
       *
       * These entries come on top of the CLI's built-in default removals
       * (see `defaultPrune`): the default is applied before your entries,
       * so a `'!checkly'` exclusion spares `checkly`, and a member-scoped
       * `keep` entry governs its members alone, default included.
       */
      prune?: BundlePackagesPrune
      /**
       * Whether the CLI's built-in default removals apply to the
       * `package.json` files shipped in the code bundle. Defaults to
       * `true`; set it to `false` to ship them with only your own `prune`
       * entries applied. Applies to Playwright Check Suites only.
       *
       * Currently the only default removal is the `checkly` package
       * itself: Checkly runners run your tests with their own reporter, so
       * unless the bundled code loads `checkly` at run time, installing it
       * (the CLI and its whole dependency tree) on every check run is
       * wasted work. It is kept whenever a file the CLI parses for the
       * bundle — the Playwright config, test files and everything they
       * import — imports `checkly` (`import type` declarations do not
       * count).
       * Usage the CLI cannot see from those imports needs
       * `defaultPrune: false`: files that only reach the bundle through
       * `include` (such as a custom reporter), a dynamic
       * `import('checkly')`, `require.resolve('checkly')`, a TypeScript
       * `import x = require('checkly')`, or a `testCommand`,
       * `installCommand` or `package.json` script that runs the `checkly`
       * command.
       *
       * The default removals only ship when the bundled lockfile can be
       * pruned to match in the same run; otherwise the bundle is built
       * exactly as it would be without them, silently. That can add a
       * lockfile-only install of up to 10 seconds to a deploy or test run
       * (`CHECKLY_LOCKFILE_PRUNE=0` disables it along with all other
       * pruning). Not applied to bun projects. Changing the pruned output
       * invalidates the runner's dependency cache.
       */
      defaultPrune?: boolean
    }
  }
  /**
   * Configuration applied on the Checkly runner when it executes checks.
   */
  runner?: {
    /**
     * Registry routing for the dependency install of a Playwright Check
     * Suite code bundle. Use this when the registries your `.npmrc` (or
     * `pnpm-workspace.yaml` / `.yarnrc.yml`) points at resolve fine on
     * the machine running the CLI but are unreachable from Checkly
     * runners — e.g. a VPN-only mirror. When set, the runner installs
     * packages through a local registry that selects upstreams according
     * to these rules instead of the registries named in bundled config
     * files; embedded packages (`bundle.packages.embed`) always take
     * priority regardless of the rules. Applies to Playwright Check
     * Suites only, and only on the runner: operations on the machine
     * running the CLI — embedded-package downloads, lockfile pruning —
     * still read `.npmrc` and `npm_config_*` credentials.
     *
     * `upstreams` names the registries the runner may fetch from. Each
     * needs a base `url` (an absolute http(s) URL without query,
     * fragment or inline credentials, since package paths are appended
     * to it) and may carry bearer `auth`. An auth token must be exactly
     * one environment variable reference in `${VAR}` syntax (e.g.
     * `'${NPM_TOKEN}'`, in single quotes so the shell-like syntax is not
     * expanded locally): the value is resolved from the check's
     * environment variables on the runner, so the secret value appears
     * in neither the config nor the uploaded code bundle. Any literal
     * token content is rejected at config load.
     *
     * `packages` routes package names to upstreams, first match wins,
     * top-down. Patterns use the same wildcard syntax as
     * `bundle.packages.embed` (a single `*` never crosses the `/` scope
     * separator, `**` does), but no `!` exclusions and no
     * `name@version` pins. Each rule lists one or more upstream names
     * tried in order — the first upstream that serves the package wins,
     * and a 404 or unreachable upstream falls through to the next
     * upstream in the same rule, never to a later rule (a broader rule
     * as fallback would leak private package names to its upstreams).
     * The last rule must be the match-all rule
     * (`{ pattern: '**', ... }`) so every package has a route; a rule
     * placed after a match-all could never apply and is rejected.
     * Changing this configuration invalidates the runner's dependency
     * cache.
     *
     * `defineConfig` type-checks that every upstream name used in
     * `packages` is defined under `upstreams`; define the registries
     * object inline in the config literal, since the check relies on
     * type inference from the `upstreams` keys. The same rules are also
     * enforced at config load for plain-JS configs.
     */
    registries?: Registries<UpstreamName>
    /**
     * Cache-related configuration for the Checkly runner.
     */
    cache?: {
      /**
       * Controls the dependency-install cache used by Checkly runners when
       * executing the Playwright Check Suite code bundle. Has no effect on
       * browser or multistep checks.
       */
      install?: {
        /**
         * Optional value mixed into the code bundle's cache hash in addition
         * to its usual inputs — the workspace's dependency-install inputs.
         * The exhaustive input list lives with the hash itself; see
         * `ComposeCacheHashInput` in
         * `services/check-parser/cache-hash.ts`.
         * Change the value to force runners to reinstall the bundle's
         * dependencies. Setting it for the first time invalidates the cache
         * once. Numbers must be safe integers; unset and empty string leave
         * the hash unchanged, so a dynamic value such as
         * `process.env.DEPENDENCY_CACHE_VERSION` behaves sanely when the
         * environment variable is missing.
         *
         * Unlike the `--refresh-cache` flag available on the run/test
         * commands, which forces a reinstall for a single ad-hoc run, this
         * value is persistent and also applies to deployed, scheduled
         * checks.
         */
        version?: string | number
      }
    }
  }
  /**
   * CLI default configuration properties.
   */
  cli?: {
    runLocation?: keyof Region
    privateRunLocation?: string
    verbose?: boolean
    reporters?: ReporterType[]
    retries?: number
    /**
     * Stop waiting for the remaining checks once this many checks have
     * failed, and exit with an error. Checks that passed after a retry do
     * not count. The `--max-failures` flag of `checkly test` and
     * `checkly trigger` overrides this value.
     *
     * The CLI asks Checkly to cancel the remaining checks, but only some
     * check types (currently Playwright) can be cancelled once running;
     * other checks may still run to completion in Checkly.
     */
    maxFailures?: number
    /**
     * Make `checkly test` leave out checks that are deactivated, or that
     * belong to a deactivated check group. Deploying is not affected: every
     * check is still deployed. `checkly trigger` never runs deactivated
     * checks, with or without this option. The `--[no-]skip-deactivated`
     * flag of `checkly test` overrides this value.
     *
     * If not set, the default is `false`.
     */
    skipDeactivated?: boolean
    loader?: FileLoader
  }
}

function isString (obj: any) {
  return (Object.prototype.toString.call(obj) === '[object String]')
}

export async function getChecklyConfigFile (): Promise<{ checklyConfig: string, fileName: string } | undefined> {
  const filenames = [
    'checkly.config.ts',
    'checkly.config.mts',
    'checkly.config.cts',
    'checkly.config.js',
    'checkly.config.mjs',
    'checkly.config.cjs',
  ]
  let config
  for (const configFile of filenames) {
    const dir = path.resolve(path.dirname(configFile))
    const configFilePath = path.resolve(dir, configFile)
    try {
      await fs.access(configFilePath, fs.constants.R_OK)
    } catch {
      continue
    }
    const file = await fs.readFile(configFilePath)
    if (file) {
      config = {
        checklyConfig: file.toString(),
        fileName: configFile,
      }
      break
    }
  }
  return config
}

export class ConfigNotFoundError extends Error {
  searchPaths: string[]
  configFiles: string[]

  constructor (searchPaths: string[], configFiles: string[], options?: ErrorOptions) {
    const message = `Unable to detect a Checkly configuration file in any of the following paths:`
      + `\n\n`
      + `${searchPaths.map(searchPath => `  ${searchPath}`).join('\n')}`
      + `\n\n`
      + `Configuration files we looked for:`
      + `\n\n`
      + `${configFiles.map(lockfile => `  ${lockfile}`).join('\n')}`
    super(message, options)
    this.name = 'ConfigNotFoundError'
    this.searchPaths = searchPaths
    this.configFiles = configFiles
  }
}

export const defaultFilenames = [
  'checkly.config.ts',
  'checkly.config.mts',
  'checkly.config.cts',
  'checkly.config.js',
  'checkly.config.mjs',
  'checkly.config.cjs',
]

/**
 * Loads and validates the Checkly config file.
 *
 * All validation issues are collected as diagnostics attributed to the
 * config file. When any of them is fatal, loading fails with an
 * {@link InvalidConfigError} carrying the diagnostics. The returned
 * diagnostics therefore only ever contain non-fatal observations; callers
 * that render diagnostics should seed their collector with them ahead of
 * project-level diagnostics so that config issues render first.
 */
export async function loadChecklyConfig (
  dir: string,
  filenames = defaultFilenames,
  writeChecklyConfig: boolean = true,
  playwrightConfigPath?: string,
): Promise<{ config: ChecklyConfig, constructs: Construct[], diagnostics: Diagnostics }> {
  Session.loadingChecklyConfigFile = true
  try {
    let config: ChecklyConfig | undefined
    // When no config file exists, a default config may be generated in
    // memory without ever being written to disk, in which case there is no
    // file to attribute diagnostics to.
    let configFileName = '<generated config>'
    Session.checklyConfigFileConstructs = []
    for (const filename of filenames) {
      const filePath = path.join(dir, filename)
      try {
        await fs.access(filePath, fs.constants.R_OK)
      } catch {
        continue
      }
      // Constructs read their declaring file off the call stack; the
      // session's current file is the fallback for constructs created
      // without user code on the stack, and while the config loads that is
      // the config file itself. Deploys report it as the construct's
      // sourceFile, and relative paths on config-declared constructs (a
      // check group's testMatch, a setup script entrypoint) resolve against
      // the config file's directory.
      const previousCheckFileAbsolutePath = Session.checkFileAbsolutePath
      // Loaded by its physical path, so the path constructs read off the
      // call stack and the fallback agree.
      const physicalPath = await fs.realpath(filePath)
      Session.checkFileAbsolutePath = physicalPath
      try {
        config = await Session.loadFile<ChecklyConfig>(physicalPath)
      } finally {
        Session.checkFileAbsolutePath = previousCheckFileAbsolutePath
      }
      // An engine written here as a plain object has no `Engine.node()` call
      // to record the file it came from.
      const playwrightChecks = config?.checks?.playwrightChecks
      for (const check of Array.isArray(playwrightChecks) ? playwrightChecks : []) {
        recordEngineDeclaringFile(check?.engine, physicalPath)
      }
      configFileName = path.relative(process.cwd(), filePath)
      break
    }
    if (!config) {
      config = await handleMissingConfig(dir, filenames, writeChecklyConfig, playwrightConfigPath)
      if (writeChecklyConfig) {
        // handleMissingConfig() wrote the generated default config to disk.
        configFileName = path.relative(process.cwd(), path.join(dir, 'checkly.config.ts'))
      }
    }

    const diagnostics = new ConfigFileDiagnostics(configFileName)
    validateConfigFields(config, ['logicalId', 'projectName'] as const, diagnostics)
    validateRemovedCaching(config, diagnostics)
    validateBundle(config, diagnostics)
    validateRunner(config, diagnostics)
    validateCheckTypeDefaults(config, diagnostics)
    await validateRemovedDoubleCheckDefaults(config, diagnostics)

    if (diagnostics.isFatal()) {
      throw new InvalidConfigError(diagnostics)
    }

    const constructs = Session.checklyConfigFileConstructs

    Session.checklyConfigFileConstructs = []
    if (config.cli?.loader) {
      Session.loader = config.cli.loader
    }
    return { config, constructs, diagnostics }
  } finally {
    Session.loadingChecklyConfigFile = false
  }
}

async function handleMissingConfig (
  dir: string,
  filenames: string[],
  shouldWriteConfig: boolean = true,
  pwPath?: string,
): Promise<ChecklyConfig> {
  const baseName = path.basename(dir)
  const playwrightConfigPath = pwPath ?? findPlaywrightConfigPath(dir)
  if (playwrightConfigPath) {
    const checklyConfig = getDefaultChecklyConfig(baseName, `./${path.relative(dir, playwrightConfigPath)}`)
    if (shouldWriteConfig) {
      await writeChecklyConfigFile(dir, checklyConfig)
    }
    return checklyConfig
  }
  throw new ConfigNotFoundError([dir], filenames)
}

function validateConfigFields (
  config: ChecklyConfig,
  fields: (keyof ChecklyConfig)[],
  diagnostics: Diagnostics,
): void {
  for (const field of fields) {
    const value = config?.[field]
    if (value === undefined || value === null || value === '') {
      diagnostics.add(new RequiredPropertyDiagnostic(
        field,
        new Error(`Value must be a non-empty string.`),
      ))
    } else if (!isString(value)) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        field,
        new Error(`Value must be a non-empty string.`),
      ))
    }
  }
}

/**
 * Resolves the dependency cache version from `runner.cache.install.version`.
 */
export function resolveDependencyCacheVersion (config: ChecklyConfig): string | number | undefined {
  return config.runner?.cache?.install?.version
}

function validateCacheVersionValue (property: string, version: unknown, diagnostics: Diagnostics): void {
  try {
    normalizeDependencyCacheVersion(version as string | number | undefined)
  } catch (cause) {
    diagnostics.add(new InvalidPropertyValueDiagnostic(
      property,
      cause as Error,
    ))
  }
}

// `caching.dependencyCache.version` was replaced by
// `runner.cache.install.version` and is absent from the ChecklyConfig type,
// but plain-JS configs (or type casts) can still declare it. Reject it so the
// version is not silently dropped from the cache hash.
function validateRemovedCaching (config: ChecklyConfig, diagnostics: Diagnostics): void {
  if ((config as { caching?: unknown }).caching === undefined) {
    return
  }

  diagnostics.add(new RemovedPropertyDiagnostic(
    'caching',
    new Error(
      `Use "runner.cache.install.version" instead of "caching.dependencyCache.version".`,
    ),
  ))
}

function validateBundle (config: ChecklyConfig, diagnostics: Diagnostics): void {
  const { bundle } = config
  if (bundle === undefined) {
    return
  }

  // A misshapen `bundle` block would otherwise read as `embed: undefined`
  // and silently disable embedding, surfacing only as an install failure on
  // the runner. Plain-JS configs bypass the TypeScript type, so the shape
  // must be enforced at runtime.
  if (bundle === null || typeof bundle !== 'object' || Array.isArray(bundle)) {
    diagnostics.add(new InvalidPropertyValueDiagnostic(
      'bundle',
      new Error(`Value must be an object if set.`),
    ))
    return
  }

  const { packages } = bundle
  if (packages === undefined) {
    return
  }

  if (packages === null || typeof packages !== 'object' || Array.isArray(packages)) {
    diagnostics.add(new InvalidPropertyValueDiagnostic(
      'bundle.packages',
      new Error(`Value must be an object if set.`),
    ))
    return
  }

  collectPackagePruneIssues(packages.prune, issue => {
    diagnostics.add(new InvalidPropertyValueDiagnostic('bundle.packages.prune', issue))
  })

  if (packages.defaultPrune !== undefined && typeof packages.defaultPrune !== 'boolean') {
    diagnostics.add(new InvalidPropertyValueDiagnostic(
      'bundle.packages.defaultPrune',
      new Error(`Value must be a boolean if set.`),
    ))
  }

  const embeddedPackages = packages.embed
  if (embeddedPackages === undefined) {
    return
  }

  if (!Array.isArray(embeddedPackages)) {
    diagnostics.add(new InvalidPropertyValueDiagnostic(
      'bundle.packages.embed',
      new Error(`Value must be an array of strings if set.`),
    ))
    return
  }

  for (const spec of embeddedPackages) {
    try {
      parseEmbeddedPackageSpec(spec)
    } catch (cause) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'bundle.packages.embed',
        cause as Error,
      ))
    }
  }
}

/**
 * Validates that a config block is a plain object (when set) and reports any
 * keys outside `knownKeys` as unsupported, returning the block for further
 * validation or undefined when it is absent or misshapen. Plain-JS configs
 * bypass the TypeScript type, so a misshapen block or misspelled key would
 * otherwise be silently ignored — e.g. a `runner` typo would read as
 * `registries: undefined` and silently disable routing, surfacing only as an
 * install failure on the runner.
 */
function validateObjectBlock (
  path: string,
  value: unknown,
  knownKeys: string[],
  diagnostics: Diagnostics,
): Record<string, unknown> | undefined {
  if (value === undefined) {
    return
  }

  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    diagnostics.add(new InvalidPropertyValueDiagnostic(
      path,
      new Error(`Value must be an object if set.`),
    ))
    return
  }

  const expected = knownKeys.map(key => `'${key}'`).join(' and ')
  for (const key of Object.keys(value)) {
    if (!knownKeys.includes(key)) {
      diagnostics.add(new UnsupportedPropertyDiagnostic(
        `${path}.${key}`,
        new Error(`Only ${expected} ${knownKeys.length === 1 ? 'is' : 'are'} supported in the '${path}' block.`),
      ))
    }
  }

  return value as Record<string, unknown>
}

// The browser and multistep check defaults are typed without `shouldFail`,
// but a plain-JS config or a type assertion can still set it there, where
// no check would ever take it.
function validateCheckTypeDefaults (config: ChecklyConfig, diagnostics: Diagnostics): void {
  for (const section of ['browserChecks', 'multiStepChecks'] as const) {
    const defaults = config.checks?.[section] as ShouldFailProps | undefined
    if (defaults?.shouldFail !== undefined) {
      diagnostics.add(new UnsupportedPropertyDiagnostic(
        `checks.${section}.shouldFail`,
        new Error(`"shouldFail" is only available in the ApiCheck, UrlMonitor and TcpMonitor constructs.`),
      ))
    }
  }
}

// `doubleCheck` is not part of the check defaults types, since `retryStrategy`
// replaces it, but a plain-JS config or a type assertion can still set it.
async function validateRemovedDoubleCheckDefaults (config: ChecklyConfig, diagnostics: Diagnostics): Promise<void> {
  const sections = [
    ['checks', config.checks],
    ['checks.browserChecks', config.checks?.browserChecks],
    ['checks.multiStepChecks', config.checks?.multiStepChecks],
  ] as const
  for (const [path, defaults] of sections) {
    if (defaults) {
      await validateRemovedDoubleCheck(diagnostics, defaults, `${path}.doubleCheck`)
    }
  }
}

function validateRunner (config: ChecklyConfig, diagnostics: Diagnostics): void {
  const runner = validateObjectBlock('runner', config.runner, ['registries', 'cache'], diagnostics)
  if (runner === undefined) {
    return
  }

  const cache = validateObjectBlock('runner.cache', runner.cache, ['install'], diagnostics)
  const install = validateObjectBlock('runner.cache.install', cache?.install, ['version'], diagnostics)
  if (install !== undefined) {
    validateCacheVersionValue('runner.cache.install.version', install.version, diagnostics)
  }

  const { registries } = runner
  if (registries === undefined) {
    return
  }

  collectRegistriesIssues(registries, issue => {
    diagnostics.add(new InvalidPropertyValueDiagnostic('runner.registries', issue))
  })
}
