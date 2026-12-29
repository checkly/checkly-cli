import * as path from 'path'
import * as fs from 'fs/promises'
import * as fsSync from 'fs'
import { execFileSync } from 'child_process'
import { createHash } from 'node:crypto'
import gitRepoInfo from 'git-repo-info'
import { parse } from 'dotenv'

import { glob } from 'glob'
import { ChecklyConfig, PlaywrightSlimmedProp } from './checkly-config-loader.js'
import JSON5 from 'json5'
import { existsSync } from 'fs'
import { LOGICAL_ID_PATTERN } from '../constants.js'

export interface GitInformation {
  /** Absent when no commit is known, e.g. outside a git repository or before the first commit. */
  commitId?: string
  repoUrl?: string | null
  branchName?: string | null
  commitOwner?: string | null
  commitMessage?: string | null
  github?: GitHubActionsInformation
}

export interface GitHubActionsInformation {
  reporting: true
  source?: string
  githubCheckName?: string
  pullRequestNumber?: string
  environmentUrl?: string
  repository?: string
  sha?: string
  runId?: string
  runAttempt?: string
  workflow?: string
  job?: string
  jobId?: string
  eventName?: string
  ref?: string
  headRef?: string
  baseRef?: string
  serverUrl?: string
  rerun?: string
}

export interface CiInformation {
  environment: string | null
}

function getGitHubRepositoryUrl (): string | undefined {
  const repository = process.env.CHECKLY_GITHUB_REPOSITORY
  if (!repository) {
    return undefined
  }

  const serverUrl = process.env.CHECKLY_GITHUB_SERVER_URL ?? 'https://github.com'
  return `${serverUrl.replace(/\/$/, '')}/${repository}`
}

/** The repository URL from GitHub Actions' built-in env vars. */
function getGitHubActionsRepositoryUrl (): string | undefined {
  const serverUrl = process.env.GITHUB_SERVER_URL
  const repository = process.env.GITHUB_REPOSITORY
  if (!serverUrl || !repository) {
    return undefined
  }
  return `${serverUrl.replace(/\/$/, '')}/${repository}`
}

/**
 * Turns a git remote URL into a credential-free web URL, e.g.
 * `git@github.com:acme/app.git` -> `https://github.com/acme/app`.
 * Returns `undefined` for remotes that have no web URL (local paths, file://,
 * SSH config aliases, SSH hosts with a different web path layout).
 */
export function normalizeGitRemoteUrl (remote: string): string | undefined {
  const trimmed = remote.trim()
  if (!trimmed) {
    return undefined
  }

  let host: string
  let repoPath: string
  let protocol = 'https:'
  let isSshRemote = true

  // scp-like syntax: [user@]host:path. A single-letter host is a Windows drive.
  const scpLike = trimmed.match(/^(?:[^@/\s]+@)?([^:/\s]{2,}):(?!\/\/)(.+)$/)
  if (scpLike) {
    host = scpLike[1]
    repoPath = scpLike[2]
  } else {
    let url: URL
    try {
      url = new URL(trimmed)
    } catch {
      return undefined
    }
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      // Keep the port: it is part of the web address. Credentials are dropped.
      protocol = url.protocol
      host = url.host
      isSshRemote = false
    } else if (url.protocol === 'ssh:' || url.protocol === 'git+ssh:' || url.protocol === 'git:') {
      // SSH and git-daemon ports don't carry over to the web URL.
      host = url.hostname
    } else {
      return undefined
    }
    repoPath = url.pathname
  }

  repoPath = repoPath
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .replace(/\/+$/, '')
  if (!host || !repoPath) {
    return undefined
  }
  if (isSshRemote && !isWebHostForSshRemote(host)) {
    return undefined
  }
  return `${protocol}//${host}/${repoPath}`
}

// SSH hosts whose repository paths don't map onto a web URL of the same shape.
const NON_WEB_SSH_HOSTS = new Set(['ssh.dev.azure.com', 'vs-ssh.visualstudio.com'])

/**
 * Whether the host of an SSH remote (converted to https) is also a web host.
 * A host without a dot is an SSH config alias (e.g. `github-work`), not a
 * resolvable web address.
 */
function isWebHostForSshRemote (host: string): boolean {
  const hostname = host.toLowerCase()
  return hostname.includes('.') && !NON_WEB_SSH_HOSTS.has(hostname)
}

/**
 * The web URL of the `origin` remote of the git repository at `cwd`, with
 * credentials stripped. `undefined` when there is no repository, no origin,
 * or git is not installed.
 */
export function getRepoUrlFromGit (cwd: string = process.cwd()): string | undefined {
  let remote: string
  try {
    remote = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return undefined
  }
  return normalizeGitRemoteUrl(remote)
}

function isGitHubReportingEnabled (): boolean {
  const value = (process.env.CHECKLY_GITHUB_REPORT ?? '').trim().toLowerCase()
  return value === 'true' || value === '1'
}

function getTrimmedEnv (name: string): string | undefined {
  return process.env[name]?.trim() || undefined
}

export function findFilesRecursively (directory: string, ignoredPaths: Array<string> = []) {
  if (!fsSync.statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    return []
  }

  const files = []
  const directoriesToVisit = [directory]
  const ignoredPathsSet = new Set(ignoredPaths)
  while (directoriesToVisit.length > 0) {
    const currentDirectory = directoriesToVisit.shift()!
    const contents = fsSync.readdirSync(currentDirectory, { withFileTypes: true })
    for (const content of contents) {
      if (content.isSymbolicLink()) {
        continue
      }
      const fullPath = path.resolve(currentDirectory, content.name)
      if (ignoredPathsSet.has(fullPath)) {
        continue
      }
      if (content.isDirectory()) {
        directoriesToVisit.push(fullPath)
      } else {
        files.push(fullPath)
      }
    }
  }
  return files
}

/**
 * @param relPath the path to be converted
 * @param separator this is for testing purposes only so we can reliably replace the separator on Linux / Darwin
 */
export function pathToPosix (relPath: string, separator?: string): string {
  // Windows uses \ rather than / as a path separator.
  // It's important that logical ID's are consistent across platforms, though.
  // Otherwise, checks will be deleted and recreated when `npx checkly deploy` is run on different machines.
  return path.normalize(relPath).split(separator ?? path.sep).join(path.posix.sep).replace(/^[C|D]:/i, '')
}

export function splitConfigFilePath (configFile?: string): { configDirectory: string, configFilenames?: string[] } {
  if (configFile) {
    const cwd = path.resolve(path.dirname(configFile))
    return {
      configDirectory: cwd,
      configFilenames: [path.basename(configFile)],
    }
  }
  return {
    configDirectory: process.cwd(),
    configFilenames: undefined,
  }
}

export function isFileSync (path: string): boolean {
  // This helper is useful to test paths inside constructors which cannot be async.
  let result
  try {
    result = fsSync.existsSync(path)
  } catch (err: any) {
    throw new Error(`Error parsing file path '${path}': ${err}`, { cause: err })
  }
  return result
}
/**
 * @param repoUrl default repoURL the user can set in their project config.
 * @param cwd directory to read git information from.
 */
export function getGitInformation (repoUrl?: string, cwd: string = process.cwd()): GitInformation | null {
  const repositoryInfo = gitRepoInfo(cwd)

  const commitId = process.env.CHECKLY_REPO_SHA
    ?? process.env.CHECKLY_TEST_REPO_SHA
    ?? process.env.CHECKLY_GITHUB_SHA
    ?? repositoryInfo.sha
    ?? undefined

  // Declared values first; the git remote is only a last resort. Callers must
  // not copy a derived URL into project.repoUrl: the backend only lets it fill
  // a project that has no URL yet.
  const resolvedRepoUrl = process.env.CHECKLY_REPO_URL
    ?? process.env.CHECKLY_TEST_REPO_URL
    ?? repoUrl
    ?? getGitHubRepositoryUrl()
    ?? getGitHubActionsRepositoryUrl()
    ?? getRepoUrlFromGit(cwd)

  const declaredBranchName = process.env.CHECKLY_REPO_BRANCH ?? process.env.CHECKLY_TEST_REPO_BRANCH
  const declaredCommitOwner = process.env.CHECKLY_REPO_COMMIT_OWNER ?? process.env.CHECKLY_TEST_REPO_COMMIT_OWNER
  const declaredCommitMessage = process.env.CHECKLY_REPO_COMMIT_MESSAGE
    ?? process.env.CHECKLY_TEST_REPO_COMMIT_MESSAGE

  // Each of these is worth sending on its own: a repository without commits
  // still has a URL, and a release tool that runs outside a git repository can
  // declare a branch, an owner or a message without knowing the commit. The
  // branch git reports before the first commit doesn't count by itself.
  if (!commitId && !resolvedRepoUrl && !declaredBranchName && !declaredCommitOwner && !declaredCommitMessage) {
    return null
  }

  // safe way to remove the email address
  const committer = (repositoryInfo.committer?.match(/([^<]+)/) || [])[1]?.trim()
  const gitInformation: GitInformation = {
    ...(commitId ? { commitId } : {}),
    repoUrl: resolvedRepoUrl,
    // An empty variable still overrides what git reports, but is left out
    // instead of sent as an empty name.
    branchName: (declaredBranchName ?? repositoryInfo.branch) || undefined,
    commitOwner: (declaredCommitOwner ?? committer) || undefined,
    commitMessage: (declaredCommitMessage ?? repositoryInfo.commitMessage) || undefined,
  }

  if (isGitHubReportingEnabled()) {
    gitInformation.github = {
      reporting: true,
      source: process.env.CHECKLY_GITHUB_SOURCE,
      githubCheckName: process.env.CHECKLY_GITHUB_CHECK_NAME,
      pullRequestNumber: process.env.CHECKLY_GITHUB_PULL_REQUEST_NUMBER,
      environmentUrl: process.env.CHECKLY_GITHUB_ENVIRONMENT_URL,
      repository: process.env.CHECKLY_GITHUB_REPOSITORY,
      sha: process.env.CHECKLY_GITHUB_SHA,
      runId: process.env.CHECKLY_GITHUB_RUN_ID,
      runAttempt: process.env.CHECKLY_GITHUB_RUN_ATTEMPT,
      workflow: process.env.CHECKLY_GITHUB_WORKFLOW,
      job: process.env.CHECKLY_GITHUB_JOB,
      jobId: getTrimmedEnv('CHECKLY_GITHUB_JOB_ID'),
      eventName: process.env.CHECKLY_GITHUB_EVENT_NAME,
      ref: process.env.CHECKLY_GITHUB_REF,
      headRef: process.env.CHECKLY_GITHUB_HEAD_REF,
      baseRef: process.env.CHECKLY_GITHUB_BASE_REF,
      serverUrl: process.env.CHECKLY_GITHUB_SERVER_URL,
      rerun: getTrimmedEnv('CHECKLY_GITHUB_RERUN'),
    }
  }

  return gitInformation
}

/**
 * The absolute path of the git repository root the CLI runs in, or
 * `undefined` outside a repository. Kept separate from GitInformation, which
 * is sent to the API as `repoInfo` verbatim and must not carry local
 * filesystem paths.
 *
 * Walks up from `startDir` to the nearest `.git` entry rather than using
 * `git-repo-info`'s `root`: in a linked worktree that library reports the
 * main checkout, and files would then be attributed relative to the wrong
 * tree. A `.git` *file* (worktree or submodule) counts as a root just like
 * a `.git` directory does.
 */
export function getGitRepoRoot (startDir: string = process.cwd()): string | undefined {
  let current = path.resolve(startDir)
  for (;;) {
    if (fsSync.existsSync(path.join(current, '.git'))) {
      return current
    }
    const parent = path.dirname(current)
    if (parent === current) {
      return undefined
    }
    current = parent
  }
}

export function getCiInformation (): CiInformation {
  return {
    environment: process.env.CHECKLY_TEST_ENVIRONMENT ?? null,
  }
}

export function escapeValue (value: string | null | undefined) {
  return value
    ? value
        .replace(/\n/g, '\\n') // combine newlines (unix) into one line
        .replace(/\r/g, '\\r') // combine newlines (windows) into one line
    : ''
}

/**
 * Spells a value the way a dotenv file has to hold it to be read back as it
 * is. A value that needs no quotes gets none. Others are put in the first
 * quotes that work: dotenv ends a bare value at a `#`, trims it, drops quotes
 * around it, and turns `\n` into a line break only in double quotes. It has
 * no way to escape a quote, so each spelling is tried on dotenv itself.
 *
 * Returns `undefined` for a value no spelling can hold, such as one with a
 * `#` and all three kinds of quotes.
 */
export function dotenvValue (value: string): string | undefined {
  const isMultiLine = /[\r\n]/.test(value)
  // On one line where possible, as other tools that read the file expect.
  const quotes = isMultiLine ? ['"', '\'', '`'] : ['\'', '"', '`']
  const candidates = [
    ...isMultiLine ? [] : [value],
    // dotenv reads some values that contain the quotes around them, but other
    // tools may not, so those come last.
    ...[
      ...quotes.filter(quote => !value.includes(quote)),
      ...quotes.filter(quote => value.includes(quote)),
    ].map(quote => quote + (quote === '"' ? escapeValue(value) : value) + quote),
  ]
  // A quote that a value leaves open, or a backslash before the closing one,
  // makes dotenv read on until a later line that ends in the same quote.
  return candidates.find(candidate =>
    ['\'', '"', '`'].every(quote => parse(`NAME=${candidate}\nNEXT=${quote}`).NAME === value),
  )
}

export async function getEnvs (
  envFile: string | undefined,
  envArgs: Array<string>,
): Promise<Record<string, string>> {
  if (envFile) {
    const envsString = await fs.readFile(envFile, { encoding: 'utf8' })
    return parse(envsString)
  }
  return Object.assign({}, ...envArgs.map(parseEnvArg)) as Record<string, string>
}

/**
 * Reads the value of `--env NAME=value`. The shell has already taken the value
 * apart, so a `#` or a line break in it belongs to the value, unlike in a
 * dotenv file. What only makes sense as dotenv is still read as such: a quoted
 * value, a comment after a space, and an argument that holds several variables
 * (`--env "$(cat .env)"`).
 */
function parseEnvArg (envArg: string): Record<string, string> {
  const [, name, text] = /^\s*(?:export\s+)?([\w.-]+)\s*=([^]*)$/.exec(envArg) ?? []
  const value = text?.trim()
  if (!value || /^['"`]/.test(value)) {
    return parse(envArg)
  }
  const [, ...nextLines] = text.trimEnd().split(/\r\n|\n|\r/)
  if (!nextLines.length) {
    return { [name]: text.trimEnd().replace(/\s#.*$/, '').trim() }
  }
  const isPem = /^-----BEGIN [^-]+-----\s*[\r\n][^]+-----END [^-]+-----$/.test(value)
  const isDotenv = nextLines.some(line => /^\s*#/.test(line) || Object.keys(parse(line)).length > 0)
  return isPem || !isDotenv ? { [name]: value } : parse(envArg)
}

export async function findFilesWithPattern (
  directory: string,
  pattern: string | string[],
  ignorePattern: string[],
): Promise<string[]> {
  // Not using pathToPosix here because it strips the drive letter (e.g. C:) that glob
  // needs to resolve absolute patterns on Windows.
  const posixPattern = Array.isArray(pattern)
    ? pattern.map(p => p.replaceAll('\\', '/'))
    : pattern.replaceAll('\\', '/')
  const files = await glob(posixPattern, {
    nodir: true,
    cwd: directory,
    ignore: ignorePattern,
    absolute: true,
  })
  return files.sort()
}

/**
 * Replaces the characters a logical ID may not contain, such as spaces. A hash
 * of the name keeps folders apart that would otherwise get the same ID, since
 * deploying one project would then replace the other.
 */
function toLogicalId (directoryName: string): string {
  if (LOGICAL_ID_PATTERN.test(directoryName)) {
    return directoryName
  }
  const readable = directoryName.replace(/[^A-Za-z0-9_\-/#.]+/g, '-').replace(/^-+|-+$/g, '') || 'checkly-project'
  return `${readable.slice(0, 200)}-${createHash('sha256').update(directoryName).digest('hex').slice(0, 8)}`
}

export function getDefaultChecklyConfig (
  directoryName: string,
  playwrightConfigPath: string,
  playwrightCheck: PlaywrightSlimmedProp | null = null,
): ChecklyConfig {
  const logicalId = toLogicalId(directoryName)
  const check = playwrightCheck || {
    logicalId,
    name: directoryName,
    frequency: 10,
    locations: ['us-east-1'],
  }
  return {
    logicalId,
    projectName: directoryName,
    checks: {
      playwrightConfigPath,
      playwrightChecks: [check],
      frequency: 10,
      locations: ['us-east-1'],
    },
    cli: {
      runLocation: 'us-east-1',
    },
  }
}

export async function writeChecklyConfigFile (dir: string, config: ChecklyConfig) {
  const configFile = path.join(dir, 'checkly.config.ts')
  const configContent =
    `import { defineConfig } from 'checkly'\n\nconst config = defineConfig(${JSON5.stringify(config, null, 2)})\n\nexport default config`

  await fs.writeFile(configFile, configContent, { encoding: 'utf-8' })
}

export function getPlaywrightConfigPath (
  playwrightCheckProps: PlaywrightSlimmedProp,
  playwrightConfigPath: string | undefined,
  dir: string,
): string {
  if (playwrightCheckProps.playwrightConfigPath) {
    return path.resolve(dir, playwrightCheckProps.playwrightConfigPath)
  } else if (playwrightConfigPath) {
    return path.resolve(dir, playwrightConfigPath)
  } else {
    throw new Error('No Playwright config path provided.')
  }
}

export function findPlaywrightConfigPath (dir: string): string | undefined {
  return ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mts', 'playwright.config.mjs']
    .map(file => path.resolve(dir, file))
    .find(filePath => existsSync(filePath))
}
