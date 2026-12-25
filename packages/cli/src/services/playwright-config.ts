import { existsSync, realpathSync } from 'node:fs'
import * as path from 'node:path'

import { escape } from 'glob'

/**
 * Resolves a config-relative path and canonicalizes it through any symlinks.
 *
 * Canonicalizing here — at construction, for every path the config names — is
 * load-bearing. Test files are found by globbing with testDir as the working
 * directory, and glob returns nothing at all when that directory is a symlink
 * (as it is when testDir points into node_modules under pnpm). Snapshot
 * patterns are then built by mixing testDir, snapshotDir and the discovered
 * file paths; if those lived in different namespaces — one spelled through a
 * link, another resolved — the arithmetic produces `..`-laden glob patterns
 * that match nothing. Everything the config names must therefore resolve into
 * the one canonical namespace.
 *
 * A path that does not exist is kept as spelled; there is nothing to resolve.
 */
function canonicalize (absolute: string) {
  try {
    return realpathSync(absolute)
  } catch {
    return absolute
  }
}

/** `./global-setup` for `global-setup.ts` or `global-setup/index.ts`, which Playwright finds too. */
function withExtension (dir: string, file: string) {
  if (existsSync(path.resolve(dir, file)) && path.extname(file) !== '') {
    return file
  }
  const candidates = ['', path.sep + 'index'].flatMap(suffix =>
    ['.js', '.ts', '.cts', '.tsx', '.jsx'].map(extension => file + suffix + extension))
  return candidates.find(candidate => existsSync(path.resolve(dir, candidate))) ?? file
}

function parseBrowsers (config: any) {
  const browsers = new Set<string>()
  const browserKeywords = ['browserName', 'defaultBrowserType', 'channel']
  for (const browserKeyword of browserKeywords) {
    if (config?.use?.[browserKeyword]) {
      browsers.add(config?.use[browserKeyword])
    }
  }
  return browsers
}

/** The name as Playwright writes it in snapshot paths, e.g. `Mobile-Chrome` for `Mobile Chrome`. */
function sanitizeProjectName (name = '') {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\x00-\x2C\x2E-\x2F\x3A-\x40\x5B-\x60\x7B-\x7F]+/g, '-')
}

/** Stand-ins for the wildcards, as they cannot be part of a path. */
const ANY = '\0'
const ANY_DIRECTORY = '\0\0'

/**
 * Globs that match the snapshots of a test file. The replacements are the ones
 * Playwright makes, except for the parts only known once a test runs.
 */
function buildSnapshotTemplates (config: PlaywrightConfig | PlaywrightProject, filePath: string) {
  const fileRelativePath = path.relative(config.testDir, filePath)
  const parsed = path.parse(fileRelativePath)
  const projectName = sanitizeProjectName(config.projectName)
  return Array.from(config.snapshotTemplates).map(template => {
    const snapshotPath = template
      // A snapshot name can contain directories: `toHaveScreenshot(['menu', 'open.png'])`. Only
      // followed in a directory of the test file, as others may hold more than snapshots.
      .replace(/(\{.?testFile(?:Path|Name|BaseName)\}.*\/)(\{arg\})/, `$1${ANY_DIRECTORY}/$2`)
      .replace(/\{(.)?testDir\}/g, '$1' + config.testDir)
      .replace(/\{(.)?snapshotDir\}/g, '$1' + config.snapshotDir)
      .replace(/\{(.)?testFileDir\}/g, '$1' + parsed.dir)
      .replace(/\{(.)?platform\}/g, '$1' + config.platform)
      .replace(/\{(.)?projectName\}/g, projectName ? '$1' + projectName : '')
      .replace(/\{(.)?testName\}/g, '$1' + ANY)
      .replace(/\{(.)?testFileBaseName\}/g, '$1' + parsed.name)
      .replace(/\{(.)?testFileName\}/g, '$1' + parsed.base)
      .replace(/\{(.)?testFilePath\}/g, '$1' + fileRelativePath)
      .replace(/\{(.)?arg\}/g, '$1' + ANY)
      .replace(/\{(.)?snapshotSuffix\}/g, '$1' + config.platform)
      .replace(/\{(.)?ext\}/g, '$1.' + ANY)
    // Escaped so that a directory such as `[id]` matches only itself; with brackets
    // rather than backslashes, which are path separators on Windows.
    return escape(path.resolve(config.configDir, snapshotPath), { windowsPathsNoEscape: true })
      .replaceAll(ANY_DIRECTORY, '**')
      .replaceAll(ANY, '*')
  })
}

const DEFAULT_SNAPSHOT_TEMPLATE = '{snapshotDir}/{testFilePath}-snapshots/{arg}{ext}'

/** The paths snapshots can have. The `expect` templates only apply to screenshots and ARIA snapshots. */
function collectSnapshotTemplates (snapshotPathTemplate: string | undefined, expect: any) {
  return new Set<string>([
    snapshotPathTemplate || DEFAULT_SNAPSHOT_TEMPLATE,
    expect?.toHaveScreenshot?.pathTemplate,
    expect?.toMatchAriaSnapshot?.pathTemplate,
  ].filter(Boolean))
}

export class PlaywrightConfig {
  projectName?: string
  configFilePath: string
  configDir: string
  platform: string
  testDir: string
  snapshotDir: string
  /** Whether `snapshotDir` was set, rather than derived from `testDir`. */
  hasSnapshotDir: boolean
  testMatch: Set<string | RegExp>
  testIgnore: Array<string | RegExp>
  snapshotPathTemplate?: string
  expect: any
  snapshotTemplates: Set<string>
  browsers: Set<string>
  projects?: PlaywrightProject[]
  files: Set<string>
  /**
   * The paths this config names, keyed by the exact spelling the config uses
   * (resolved against the config directory, but not through symlinks), with the
   * canonical path as the value. The canonicalized properties above are what
   * discovery uses; the spellings are what the config file will still say when
   * it runs from the extracted bundle. Any symlink a spelling traverses must
   * therefore exist in the bundle too, or the reference resolves to nothing
   * there — the bundler walks these to find which links to carry. And when a
   * spelling's canonical path leaves the bundle root, the spelled-to-canonical
   * pair is what lets discovery fall back to bundling at the spelling.
   */
  referencedPaths: Map<string, string>

  constructor (filePath: string, playwrightConfig: any) {
    const dir = path.dirname(filePath)
    this.projectName = playwrightConfig.name
    this.platform = 'linux'
    this.referencedPaths = new Map<string, string>()
    this.testDir = this.reference(dir, playwrightConfig.testDir ?? '.')
    this.hasSnapshotDir = Boolean(playwrightConfig.snapshotDir)
    this.snapshotDir = this.hasSnapshotDir ? this.reference(dir, playwrightConfig.snapshotDir) : this.testDir
    this.files = new Set<string>()
    const testMatch = playwrightConfig.testMatch ?? ['**/*.@(spec|test).?(c|m)[jt]s?(x)']
    this.testMatch = new Set<string | RegExp>(Array.isArray(testMatch) ? testMatch : [testMatch])
    this.testIgnore = [playwrightConfig.testIgnore ?? []].flat()
    // The config's own location is a spelled reference like any other: the
    // check runs it by this spelling, and its content must live in the same
    // canonical namespace as everything the config names — a config reached
    // through a symlink would otherwise be archived beneath a carried link,
    // which forces the link out of the archive.
    this.configFilePath = this.reference(dir, path.basename(filePath))
    // Not that of `configFilePath`, as the file itself may be a symlink.
    this.configDir = canonicalize(dir)
    if (playwrightConfig.tsconfig) {
      this.files.add(this.reference(dir, playwrightConfig.tsconfig))
    }
    for (const file of [playwrightConfig.globalSetup ?? [], playwrightConfig.globalTeardown ?? []].flat()) {
      if (file) {
        this.files.add(this.reference(dir, withExtension(dir, file)))
      }
    }

    this.snapshotPathTemplate = playwrightConfig.snapshotPathTemplate
    this.expect = playwrightConfig.expect
    this.snapshotTemplates = collectSnapshotTemplates(this.snapshotPathTemplate, this.expect)

    this.browsers = parseBrowsers(playwrightConfig)

    if (playwrightConfig.projects?.length) {
      this.projects = playwrightConfig.projects.map((project: any) => new PlaywrightProject(dir, this, project))
    }
  }

  /** Records the spelled path and returns the canonical one. */
  reference (dir: string, file: string): string {
    const spelled = path.resolve(dir, file)
    const canonical = canonicalize(spelled)
    this.referencedPaths.set(spelled, canonical)
    return canonical
  }

  getBrowsers () {
    const browsers = new Set<string>(this.browsers)
    this.projects?.forEach(project => project.browsers.forEach(browser => browsers.add(browser)))
    if (browsers.size === 0) {
      // Add the default browser
      browsers.add('chromium')
    }
    return Array.from(browsers)
  }

  getSnapshotPath (filePath: string) {
    return buildSnapshotTemplates(this, filePath)
  }
}

export class PlaywrightProject {
  projectName?: string
  configDir: string
  platform: string
  testDir: string
  snapshotDir: string
  testMatch: Set<string | RegExp>
  testIgnore: Array<string | RegExp>
  snapshotTemplates: Set<string>
  browsers: Set<string>
  constructor (dir: string, playwrightConfig: PlaywrightConfig, playwrightProject: any) {
    this.projectName = playwrightProject.name ?? playwrightConfig.projectName
    this.configDir = playwrightConfig.configDir
    this.platform = 'linux'
    // Project-specific paths are recorded on the parent config, which is where
    // the bundler collects the spellings from.
    this.testDir = playwrightProject.testDir
      ? playwrightConfig.reference(dir, playwrightProject.testDir)
      : playwrightConfig.testDir
    this.snapshotDir = playwrightProject.snapshotDir
      ? playwrightConfig.reference(dir, playwrightProject.snapshotDir)
      : (playwrightConfig.hasSnapshotDir ? playwrightConfig.snapshotDir : this.testDir)
    const testMatch = playwrightProject.testMatch ?? Array.from(playwrightConfig.testMatch)
    this.testMatch = new Set<string | RegExp>(Array.isArray(testMatch) ? testMatch : [testMatch])
    this.testIgnore = [playwrightProject.testIgnore ?? playwrightConfig.testIgnore].flat()

    this.snapshotTemplates = collectSnapshotTemplates(
      playwrightProject.snapshotPathTemplate ?? playwrightConfig.snapshotPathTemplate,
      // Check if the project overrides the global expect field
      playwrightProject.expect ?? playwrightConfig.expect,
    )

    this.browsers = parseBrowsers(playwrightProject)
  }

  getSnapshotPath (filePath: string) {
    return buildSnapshotTemplates(this, filePath)
  }
}
