import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { parse } from 'dotenv'
import { afterEach, beforeEach, describe, it, expect } from 'vitest'

import {
  dotenvValue,
  getEnvs,
  getGitInformation,
  getGitRepoRoot,
  getRepoUrlFromGit,
  normalizeGitRemoteUrl,
  pathToPosix,
  isFileSync,
} from '../util.js'

const ENV_KEYS = [
  'CHECKLY_REPO_SHA',
  'CHECKLY_TEST_REPO_SHA',
  'CHECKLY_REPO_URL',
  'CHECKLY_TEST_REPO_URL',
  'GITHUB_SERVER_URL',
  'GITHUB_REPOSITORY',
  'CHECKLY_REPO_BRANCH',
  'CHECKLY_TEST_REPO_BRANCH',
  'CHECKLY_REPO_COMMIT_OWNER',
  'CHECKLY_TEST_REPO_COMMIT_OWNER',
  'CHECKLY_REPO_COMMIT_MESSAGE',
  'CHECKLY_TEST_REPO_COMMIT_MESSAGE',
  'CHECKLY_GITHUB_REPORT',
  'CHECKLY_GITHUB_SOURCE',
  'CHECKLY_GITHUB_CHECK_NAME',
  'CHECKLY_GITHUB_PULL_REQUEST_NUMBER',
  'CHECKLY_GITHUB_ENVIRONMENT_URL',
  'CHECKLY_GITHUB_REPOSITORY',
  'CHECKLY_GITHUB_SHA',
  'CHECKLY_GITHUB_RUN_ID',
  'CHECKLY_GITHUB_RUN_ATTEMPT',
  'CHECKLY_GITHUB_WORKFLOW',
  'CHECKLY_GITHUB_JOB',
  'CHECKLY_GITHUB_JOB_ID',
  'CHECKLY_GITHUB_EVENT_NAME',
  'CHECKLY_GITHUB_REF',
  'CHECKLY_GITHUB_HEAD_REF',
  'CHECKLY_GITHUB_BASE_REF',
  'CHECKLY_GITHUB_SERVER_URL',
  'CHECKLY_GITHUB_RERUN',
] as const

describe('util', () => {
  const originalEnv: Record<string, string | undefined> = {}

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      originalEnv[key] = process.env[key]
      delete process.env[key]
    }
  })

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = originalEnv[key]
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })

  describe('pathToPosix()', () => {
    it('should convert Windows paths', () => {
      expect(pathToPosix('src\\__checks__\\my_check.spec.ts', '\\'))
        .toEqual('src/__checks__/my_check.spec.ts')
    })

    it('should have no effect on linux paths', () => {
      expect(pathToPosix('src/__checks__/my_check.spec.ts'))
        .toEqual('src/__checks__/my_check.spec.ts')
    })
  })

  describe('isFileSync()', () => {
    it('should determine if a file is present at a given path', () => {
      expect(isFileSync(path.join(__dirname, '/fixtures/this-is-a-file.ts'))).toBeTruthy()
    })
    it('should determine if a file is not present at a given path', () => {
      expect(isFileSync('some random string')).toBeFalsy()
    })
  })

  describe('getGitRepoRoot()', () => {
    let tmpDir: string

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'checkly-git-root-'))
    })

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    })

    it('returns the absolute root of the enclosing git repository', () => {
      const root = getGitRepoRoot()
      expect(root).toBeDefined()
      expect(path.isAbsolute(root!)).toBe(true)
      expect(isFileSync(path.join(root!, '.git'))).toBe(true)
    })

    it('walks up from a nested directory to the `.git` directory', () => {
      fs.mkdirSync(path.join(tmpDir, '.git'))
      const nested = path.join(tmpDir, 'src', '__checks__')
      fs.mkdirSync(nested, { recursive: true })
      expect(getGitRepoRoot(nested)).toBe(tmpDir)
    })

    it('treats a linked worktree as its own root, not the main checkout', () => {
      // Layout git produces for `git worktree add .claude/worktrees/feat`:
      // the worktree holds a `.git` *file* pointing at a gitdir inside the
      // main checkout's `.git`, which in turn carries a `commondir`.
      const mainGitDir = path.join(tmpDir, '.git')
      const worktreeGitDir = path.join(mainGitDir, 'worktrees', 'feat')
      fs.mkdirSync(worktreeGitDir, { recursive: true })
      fs.writeFileSync(path.join(worktreeGitDir, 'commondir'), '../..\n')
      const worktree = path.join(tmpDir, '.claude', 'worktrees', 'feat')
      const checksDir = path.join(worktree, 'src')
      fs.mkdirSync(checksDir, { recursive: true })
      fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${worktreeGitDir}\n`)

      expect(getGitRepoRoot(checksDir)).toBe(worktree)
    })

    it('returns undefined outside a git repository', () => {
      expect(getGitRepoRoot(tmpDir)).toBeUndefined()
    })

    it('is not part of the git information sent to the API', () => {
      process.env.CHECKLY_REPO_SHA = 'abc123'
      // Exact key set: any new field on repoInfo must be a deliberate choice,
      // since the object goes to the API verbatim.
      expect(Object.keys(getGitInformation()!).sort()).toEqual([
        'branchName', 'commitId', 'commitMessage', 'commitOwner', 'repoUrl',
      ])
    })
  })

  describe('getGitInformation()', () => {
    it('should not include GitHub metadata by default', () => {
      process.env.CHECKLY_REPO_SHA = 'abc123'
      process.env.CHECKLY_REPO_URL = 'https://github.com/checkly/demo'
      process.env.CHECKLY_REPO_BRANCH = 'main'

      expect(getGitInformation()).toEqual(expect.objectContaining({
        commitId: 'abc123',
        repoUrl: 'https://github.com/checkly/demo',
        branchName: 'main',
      }))
      expect(getGitInformation()).not.toHaveProperty('github')
    })

    it('should accept common truthy values for CHECKLY_GITHUB_REPORT', () => {
      process.env.CHECKLY_GITHUB_SHA = 'abc123def456'
      for (const value of ['true', 'TRUE', 'True', '1', ' true ']) {
        process.env.CHECKLY_GITHUB_REPORT = value
        expect(getGitInformation()).toHaveProperty('github')
      }
      for (const value of ['false', '0', 'yes', 'on', '']) {
        process.env.CHECKLY_GITHUB_REPORT = value
        expect(getGitInformation()).not.toHaveProperty('github')
      }
    })

    it('should include GitHub Actions metadata when Checkly GitHub reporting is enabled', () => {
      process.env.CHECKLY_GITHUB_REPORT = 'true'
      process.env.CHECKLY_GITHUB_SOURCE = 'checkly-action'
      process.env.CHECKLY_GITHUB_CHECK_NAME = 'Checkly PR code checks'
      process.env.CHECKLY_GITHUB_PULL_REQUEST_NUMBER = '5'
      process.env.CHECKLY_GITHUB_ENVIRONMENT_URL = 'https://preview.example.com'
      process.env.CHECKLY_GITHUB_REPOSITORY = 'checkly/playwright-reporter-demo'
      process.env.CHECKLY_GITHUB_SHA = 'abc123def456'
      process.env.CHECKLY_GITHUB_RUN_ID = '123456'
      process.env.CHECKLY_GITHUB_RUN_ATTEMPT = '2'
      process.env.CHECKLY_GITHUB_WORKFLOW = 'Checkly'
      process.env.CHECKLY_GITHUB_JOB = 'validate'
      process.env.CHECKLY_GITHUB_JOB_ID = '42424242'
      process.env.CHECKLY_GITHUB_EVENT_NAME = 'pull_request'
      process.env.CHECKLY_GITHUB_REF = 'refs/pull/4/merge'
      process.env.CHECKLY_GITHUB_HEAD_REF = 'herve/test-checkly-action'
      process.env.CHECKLY_GITHUB_BASE_REF = 'main'
      process.env.CHECKLY_GITHUB_SERVER_URL = 'https://github.com'
      process.env.CHECKLY_GITHUB_RERUN = 'repository-dispatch'

      expect(getGitInformation()).toEqual(expect.objectContaining({
        commitId: 'abc123def456',
        repoUrl: 'https://github.com/checkly/playwright-reporter-demo',
        github: {
          reporting: true,
          source: 'checkly-action',
          githubCheckName: 'Checkly PR code checks',
          pullRequestNumber: '5',
          environmentUrl: 'https://preview.example.com',
          repository: 'checkly/playwright-reporter-demo',
          sha: 'abc123def456',
          runId: '123456',
          runAttempt: '2',
          workflow: 'Checkly',
          job: 'validate',
          jobId: '42424242',
          eventName: 'pull_request',
          ref: 'refs/pull/4/merge',
          headRef: 'herve/test-checkly-action',
          baseRef: 'main',
          serverUrl: 'https://github.com',
          rerun: 'repository-dispatch',
        },
      }))
    })

    it('should trim the GitHub job id and re-run mode', () => {
      process.env.CHECKLY_GITHUB_REPORT = 'true'
      process.env.CHECKLY_GITHUB_SHA = 'abc123def456'
      process.env.CHECKLY_GITHUB_JOB_ID = ' 42424242\n'
      process.env.CHECKLY_GITHUB_RERUN = '  repository-dispatch '

      expect(getGitInformation()?.github).toEqual(expect.objectContaining({
        jobId: '42424242',
        rerun: 'repository-dispatch',
      }))
    })

    it.each([
      ['unset', undefined],
      ['empty', ''],
      ['whitespace only', '  '],
    ])('should leave the GitHub job id and re-run mode out of the payload when %s', (_, value) => {
      process.env.CHECKLY_GITHUB_REPORT = 'true'
      process.env.CHECKLY_GITHUB_SHA = 'abc123def456'
      if (value !== undefined) {
        process.env.CHECKLY_GITHUB_JOB_ID = value
        process.env.CHECKLY_GITHUB_RERUN = value
      }

      const payload = JSON.parse(JSON.stringify(getGitInformation()))
      expect(payload.github).not.toHaveProperty('jobId')
      expect(payload.github).not.toHaveProperty('rerun')
    })
  })

  describe('getGitInformation() outside a git repository', () => {
    let tmpDir: string

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'checkly-git-info-'))
    })

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    })

    // What the API receives: JSON leaves out the undefined fields.
    const payload = () => JSON.parse(JSON.stringify(getGitInformation(undefined, tmpDir)))

    it('returns null when nothing is declared', () => {
      expect(getGitInformation(undefined, tmpDir)).toBeNull()
    })

    it('sends the declared branch, owner and message without a commit or repo URL', () => {
      process.env.CHECKLY_REPO_BRANCH = 'release/1'
      process.env.CHECKLY_REPO_COMMIT_OWNER = 'Release Manager'
      process.env.CHECKLY_REPO_COMMIT_MESSAGE = 'Release 1'

      expect(payload()).toEqual({
        branchName: 'release/1',
        commitOwner: 'Release Manager',
        commitMessage: 'Release 1',
      })
    })

    it.each([
      ['CHECKLY_REPO_BRANCH', 'branchName'],
      ['CHECKLY_TEST_REPO_BRANCH', 'branchName'],
      ['CHECKLY_REPO_COMMIT_OWNER', 'commitOwner'],
      ['CHECKLY_TEST_REPO_COMMIT_OWNER', 'commitOwner'],
      ['CHECKLY_REPO_COMMIT_MESSAGE', 'commitMessage'],
      ['CHECKLY_TEST_REPO_COMMIT_MESSAGE', 'commitMessage'],
    ])('sends %s on its own', (key, field) => {
      process.env[key] = 'declared'
      expect(payload()).toEqual({ [field]: 'declared' })
    })

    it('leaves out empty values next to a declared one', () => {
      process.env.CHECKLY_REPO_BRANCH = 'release/1'
      process.env.CHECKLY_REPO_COMMIT_OWNER = ''
      process.env.CHECKLY_REPO_COMMIT_MESSAGE = ''
      expect(payload()).toEqual({ branchName: 'release/1' })
    })

    it('returns null when every declared value is empty', () => {
      process.env.CHECKLY_REPO_BRANCH = ''
      process.env.CHECKLY_REPO_COMMIT_OWNER = ''
      process.env.CHECKLY_REPO_COMMIT_MESSAGE = ''
      expect(getGitInformation(undefined, tmpDir)).toBeNull()
    })
  })

  describe('normalizeGitRemoteUrl()', () => {
    it.each([
      ['git@github.com:acme/app.git', 'https://github.com/acme/app'],
      ['ssh://git@github.com/acme/app.git', 'https://github.com/acme/app'],
      ['ssh://git@gitlab.example.com:2222/group/sub/app.git', 'https://gitlab.example.com/group/sub/app'],
      ['https://gitlab-ci-token:s3cr3t@gitlab.com/acme/app.git', 'https://gitlab.com/acme/app'],
      ['https://x-access-token@github.com/acme/app/', 'https://github.com/acme/app'],
      ['https://github.com/acme/app', 'https://github.com/acme/app'],
      ['http://git.internal:8080/acme/app.git\n', 'http://git.internal:8080/acme/app'],
    ])('normalizes %s', (remote, expected) => {
      expect(normalizeGitRemoteUrl(remote)).toBe(expected)
    })

    it.each([
      [''],
      ['/srv/git/app.git'],
      ['../app'],
      ['file:///srv/git/app.git'],
      ['C:\\repos\\app'],
      ['git@github-work:acme/app.git'],
      ['ssh://git@gitalias/acme/app.git'],
      ['git@ssh.dev.azure.com:v3/acme/project/app'],
      ['acme@vs-ssh.visualstudio.com:v3/acme/project/app'],
    ])('returns undefined for %s', remote => {
      expect(normalizeGitRemoteUrl(remote)).toBeUndefined()
    })
  })

  describe('git remote detection', () => {
    let tmpDir: string

    const git = (...args: string[]) => execFileSync('git', args, { cwd: tmpDir, stdio: 'ignore' })

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'checkly-git-remote-'))
      git('init', '-q')
    })

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    })

    it('reads and cleans the origin remote', () => {
      git('remote', 'add', 'origin', 'https://ci-token:abc@github.com/acme/app.git')
      expect(getRepoUrlFromGit(tmpDir)).toBe('https://github.com/acme/app')
    })

    it('returns undefined without an origin remote', () => {
      expect(getRepoUrlFromGit(tmpDir)).toBeUndefined()
    })

    it('returns undefined outside a git repository', () => {
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'checkly-no-git-'))
      try {
        expect(getRepoUrlFromGit(outside)).toBeUndefined()
      } finally {
        fs.rmSync(outside, { recursive: true, force: true })
      }
    })

    it('sends the repo URL without commitId for a repository with no commits', () => {
      git('remote', 'add', 'origin', 'git@github.com:acme/app.git')
      const info = getGitInformation(undefined, tmpDir)
      expect(info).toEqual(expect.objectContaining({ repoUrl: 'https://github.com/acme/app' }))
      expect(info).not.toHaveProperty('commitId')
    })

    it('returns null for a repository with no commits and no remote', () => {
      expect(getGitInformation(undefined, tmpDir)).toBeNull()
    })

    it('resolves the repo URL in fallback order', () => {
      git('remote', 'add', 'origin', 'git@github.com:acme/from-git.git')
      const resolve = (configRepoUrl?: string) => getGitInformation(configRepoUrl, tmpDir)?.repoUrl

      expect(resolve()).toBe('https://github.com/acme/from-git')

      process.env.GITHUB_SERVER_URL = 'https://github.com'
      process.env.GITHUB_REPOSITORY = 'acme/from-actions'
      expect(resolve()).toBe('https://github.com/acme/from-actions')

      process.env.CHECKLY_GITHUB_REPOSITORY = 'acme/from-checkly-github'
      expect(resolve()).toBe('https://github.com/acme/from-checkly-github')

      expect(resolve('https://github.com/acme/from-config')).toBe('https://github.com/acme/from-config')

      process.env.CHECKLY_TEST_REPO_URL = 'https://github.com/acme/from-test-env'
      expect(resolve('https://github.com/acme/from-config')).toBe('https://github.com/acme/from-test-env')

      process.env.CHECKLY_REPO_URL = 'https://github.com/acme/from-env'
      expect(resolve('https://github.com/acme/from-config')).toBe('https://github.com/acme/from-env')
    })
  })
})

describe('getEnvs()', () => {
  const pem = '-----BEGIN PRIVATE KEY-----\nMIIabc\nxyz==\n-----END PRIVATE KEY-----'

  it.each([
    ['a # in a password', 'p#ss', 'p#ss'],
    ['a # in a URL', 'https://example.com/#/login', 'https://example.com/#/login'],
    ['a value that starts with #', '#fff', '#fff'],
    ['a # inside JSON', '{"color":"#fff"}', '{"color":"#fff"}'],
    ['several lines of JSON', '{\n  "a": 1,\n  "b": 2\n}', '{\n  "a": 1,\n  "b": 2\n}'],
    ['a PEM key, whose padding looks like a variable', pem, pem],
    ['a certificate chain', `${pem}\n${pem}`, `${pem}\n${pem}`],
    ['several lines of text', 'one\r\ntwo', 'one\r\ntwo'],
  ])('keeps %s in an --env value', async (_, value, expected) => {
    expect(await getEnvs(undefined, ['BEFORE=1', `NAME=${value}`, 'AFTER=2']))
      .toEqual({ BEFORE: '1', NAME: expected, AFTER: '2' })
  })

  it.each([
    ['NAME=plain', { NAME: 'plain' }],
    ['NAME= outer space ', { NAME: 'outer space' }],
    ['NAME=', { NAME: '' }],
    ['NAME=a=b', { NAME: 'a=b' }],
    ['NAME="quoted # value"', { NAME: 'quoted # value' }],
    ['NAME="line\\nbreak"', { NAME: 'line\nbreak' }],
    ['NAME=\'quoted\' # comment', { NAME: 'quoted' }],
    ['NAME=value # comment', { NAME: 'value' }],
    ['NAME=value # comment\n', { NAME: 'value' }],
    ['export NAME=value', { NAME: 'value' }],
    ['NAME: value', { NAME: 'value' }],
    ['NAME', {}],
    ['A=1\n# comment\nexport B=2\n\nC="3"\n', { A: '1', B: '2', C: '3' }],
    ['A=1 # one\nB=', { A: '1', B: '' }],
    ['A=\nB=2', { A: '', B: '2' }],
    ['A=\r\nB=2\r\n', { A: '', B: '2' }],
    [
      'A=-----BEGIN KEY-----\\nMII==\\n-----END KEY-----\nB=2\nC=-----BEGIN KEY-----\\nMII==\\n-----END KEY-----',
      {
        A: '-----BEGIN KEY-----\\nMII==\\n-----END KEY-----',
        B: '2',
        C: '-----BEGIN KEY-----\\nMII==\\n-----END KEY-----',
      },
    ],
  ])('still reads %j as dotenv does', async (arg, expected) => {
    expect(await getEnvs(undefined, [arg])).toEqual(expected)
  })
})

describe('dotenvValue()', () => {
  const pem = '-----BEGIN PRIVATE KEY-----\nMIIabc==\n-----END PRIVATE KEY-----\n'

  it.each([
    ['a plain value', 'testvalue', 'testvalue'],
    ['an empty value', '', ''],
    ['a URL', 'https://example.com/?a=1&b=2', 'https://example.com/?a=1&b=2'],
    ['quotes and spaces inside', 'it\'s a "test"', 'it\'s a "test"'],
    ['JSON', '{"a": 1}', '{"a": 1}'],
    ['a Windows path', 'C:\\new\\', 'C:\\new\\'],
    ['a #', 'abc#123', '\'abc#123\''],
    ['a # in a URL', 'https://example.com/#/login', '\'https://example.com/#/login\''],
    ['spaces around it', ' x ', '\' x \''],
    ['quotes around it', '"hi"', '\'"hi"\''],
    ['a # and a single quote', 'it\'s #1', '"it\'s #1"'],
    ['a #, a single quote and a \\n', 'it\'s #1\\n', '`it\'s #1\\n`'],
    ['a PEM key', pem, '"-----BEGIN PRIVATE KEY-----\\nMIIabc==\\n-----END PRIVATE KEY-----\\n"'],
    ['Windows line breaks', 'one\r\ntwo', '"one\\r\\ntwo"'],
    ['several lines of JSON', '{\n  "color": "#fff"\n}', '\'{\n  "color": "#fff"\n}\''],
    ['JSON with Windows line breaks', '{\r\n  "a": 1\r\n}', '"{\\r\\n  "a": 1\\r\\n}"'],
    ['a quote that is not closed', '\'abc', '"\'abc"'],
  ])('writes %s so that dotenv reads it back', (_, value, expected) => {
    const written = dotenvValue(value)
    expect(written).toEqual(expected)
    // Quotes on the lines around it must not change how it is read.
    expect(parse(`A='a'\nNAME=${written}\nB=b'\nC=c"`)).toEqual({ A: 'a', NAME: value, B: 'b\'', C: 'c"' })
  })

  it.each([
    ['a # and all three kinds of quotes', '#\'"`'],
    ['a # and a backslash at the end', 'a#\\'],
  ])('returns undefined for %s', (_, value) => {
    expect(dotenvValue(value)).toBeUndefined()
  })
})
