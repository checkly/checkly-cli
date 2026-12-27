#!/usr/bin/env node
// Prepares and verifies a release of the published packages. The process
// around it is described in .claude/commands/checkly-cli-release.md.
//
// Usage:
//   node scripts/release.mjs draft <version> --out <file> [--previous <tag>] [--target <ref>]
//     Reports what the release contains and what needs attention (release
//     gates, breaking changes, credits), and writes a release notes skeleton
//     with the complete pull request list.
//   node scripts/release.mjs check <version> [<file>] [--previous <tag>] [--target <ref>]
//     Checks finished notes for completeness. Without a file it checks the
//     notes of the published GitHub release. Needs --target until the version
//     is tagged.
//   node scripts/release.mjs published <version> [--wait <minutes>]
//     Checks that npm serves the version under the right dist-tag for every
//     published package, optionally waiting for it. Stops waiting, and says so,
//     when the release workflow needs a manual approval or has failed.
//
// --target is the branch or commit to release (draft defaults to main); --previous is
// the release to compare with (default the highest stable one below the
// version). Needs an authenticated `gh`.
//
// Exit codes: 0 success, 1 a check failed or a request failed, 2 invalid
// arguments.

import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { parseArgs, promisify } from 'node:util'

import semver from 'semver'

const execFileAsync = promisify(execFile)

const REPO = 'checkly/checkly-cli'
const PACKAGES = ['checkly', 'create-checkly']
const TODO = 'TODO:'
const POLL_INTERVAL_MS = 20_000

export class UsageError extends Error {}

// Accepts the tags release.yml accepts: X.Y.Z and X.Y.Z-rc.N.
export function parseVersion (value) {
  const match = /^\d+\.\d+\.\d+(-rc\.[1-9]\d*)?$/.exec(value ?? '')
  if (!match || !semver.valid(value)) {
    throw new UsageError(`Expected a version like 10.12.0 or 10.12.0-rc.1, got '${value ?? ''}'`)
  }
  return { version: value, distTag: match[1] ? 'next' : 'latest' }
}

// The notes of a release candidate, and of the stable release after it, cover
// everything since the last stable release, so candidates are never compared with.
export function previousTag (stableTags, version) {
  return semver.maxSatisfying(stableTags, `<${version}`)
}

// Reads the pull request lines and the first-time contributor lines of the
// notes GitHub generates.
export function parseGeneratedNotes (body) {
  const pulls = []
  const newContributors = []
  for (const line of body.split(/\r?\n/)) {
    if (/^\* @\S+ made their first contribution in /.test(line)) {
      newContributors.push(line)
      continue
    }
    const match = /^\* (.*) by @\S+ in https:\/\/\S+\/pull\/(\d+)$/.exec(line)
    if (match) {
      pulls.push({ number: Number(match[2]), title: match[1], line })
    }
  }
  return { pulls, newContributors }
}

// Commits whose pull request the generated notes leave out: direct pushes and
// pull requests labeled ignore-for-release.
export function unlistedCommits (commits, pulls) {
  const listed = new Set(pulls.map(pull => pull.number))
  return commits
    .map(({ sha, commit }) => ({ sha, subject: commit.message.split('\n')[0] }))
    .filter(({ subject }) => !listed.has(Number(/\(#(\d+)\)$/.exec(subject)?.[1])))
}

const SIGNALS = {
  gates: [
    /\b(do not|don't|must not|cannot|can't|not) (yet )?(be )?(merged?|released?|ship(ped)?)\b/i,
    /\brelease gate\b/i,
    /\bblocked\b.*\b(merge|release)/i,
    /\b(before|until|once|after|waits? for|needs?|requires?)\b.*\b(production|deployed|live|backend|API)\b/i,
    /\bwaits? for a release\b/i,
    /\bdepends on\b/i,
    /\b(merged?|deploy(ed)?|released?)\b.{0,20}\bfirst\b/i,
    /\bmust be\W+(merged|deployed|released|live)\b/i,
    /\bmonorepo\s*(#|\/pull\/)\d+/i,
  ],
  breaking: [/\bbreaking\b/i, /\bneeds? a change\b/i],
  credits: [/\b(adopts?|supersedes?|takes over|original(ly)? (work|by|from))\b.*(#\d+|\/pull\/\d+|@\w)/i],
}

// Lines of a pull request description that need a person's judgement. The
// patterns are broad on purpose: a false hit costs a glance, while a missed
// gate ships a feature its backend does not support.
export function findSignals (body) {
  const lines = (body ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  return Object.fromEntries(Object.entries(SIGNALS).map(([name, patterns]) => [
    name,
    lines.filter(line => patterns.some(pattern => pattern.test(line))),
  ]))
}

export function isBreakingTitle (title) {
  return /^\w+(\([^)]*\))?!:/.test(title)
}

// Types of changes that users cannot notice, plus bug fixes.
const PATCH_TITLE = /^(fix|build|chore|ci|docs|refactor|style|test)(\([^)]*\))?:/

// Patch versions are for bug fixes only, and major ones need the approval of
// the person releasing. Returns what is wrong, or needs approval, about the
// version step, judging by the conventional commit titles.
export function versionWarning (previous, version, titles) {
  let step = 'patch'
  if (titles.some(isBreakingTitle)) {
    step = 'major'
  } else if (!titles.every(title => PATCH_TITLE.test(title))) {
    step = 'minor'
  }
  const minimum = semver.inc(previous, step)
  if (semver.lt(version.replace(/-.*/, ''), minimum)) {
    const approval = step === 'major' ? '. Ask the user: a major version needs their explicit approval' : ''
    return `The titles call for a ${step} version: at least ${minimum}, not ${version}${approval}`
  }
  if (semver.major(version) > semver.major(previous)) {
    return `${version} is a MAJOR version: do not release it without the user's explicit approval`
  }
}

function summaryText (count) {
  return count === 1
    ? 'Show the pull request in this release'
    : `Show the ${count} pull requests in this release`
}

function changelogUrl (previous, version) {
  return `https://github.com/${REPO}/compare/${previous}...${version}`
}

export function renderSkeleton ({ version, distTag, previous, pulls, newContributors }) {
  const contributors = newContributors.length > 0
    ? ['## New contributors', '', ...newContributors, '']
    : []
  return [
    `**Checkly CLI version ${version}** ${TODO} one sentence on what the release does for users.`,
    '',
    `- ${TODO} one bullet per change a user would notice, most important first.`,
    '',
    '```bash',
    `npm install --save-dev checkly@${distTag}`,
    '```',
    '',
    `${TODO} keep one: "This release has no breaking changes." or a "## Breaking changes" section.`,
    '',
    '## Features',
    '',
    `### ${TODO} one section per feature, with an example (remove "Features" if there are none)`,
    '',
    '## Fixes',
    '',
    `- ${TODO} one bullet per fix (remove "Fixes" if there are none)`,
    '',
    '## All pull requests',
    '',
    '<details>',
    `<summary>${summaryText(pulls.length)}</summary>`,
    '',
    ...pulls.map(pull => pull.line),
    '',
    '</details>',
    '',
    ...contributors,
    `**Full Changelog**: ${changelogUrl(previous, version)}`,
    '',
  ].join('\n')
}

// Returns a description of everything missing from, or wrong with, the notes.
export function checkNotes (notes, { version, distTag, previous, pulls, newContributors }) {
  const problems = []
  const requireText = (text, what) => {
    if (!notes.includes(text)) {
      problems.push(`Missing ${what}: ${text}`)
    }
  }

  if (notes.includes(TODO)) {
    problems.push(`Unfinished "${TODO}" placeholder`)
  }
  requireText(`npm install --save-dev checkly@${distTag}`, 'install command')
  requireText(`**Full Changelog**: ${changelogUrl(previous, version)}`, 'changelog link')
  if (!/\bbreaking changes?\b/i.test(notes)) {
    problems.push('Nothing says whether the release has breaking changes')
  }
  if (/linear\.app/i.test(notes)) {
    problems.push('Links to linear.app, which the public cannot open')
  }

  const section = /^## All pull requests\s*$([\s\S]*?)(?=^## |^\*\*Full Changelog|(?![\s\S]))/m.exec(notes)?.[1]
  if (section === undefined) {
    problems.push('Missing the "## All pull requests" section')
  } else {
    const found = [...section.matchAll(/^\* .* in https:\/\/\S+\/pull\/(\d+)\b/gm)].map(match => Number(match[1]))
    const expected = pulls.map(pull => pull.number)
    for (const pull of pulls.filter(({ number }) => !found.includes(number))) {
      problems.push(`Missing pull request: ${pull.line}`)
    }
    for (const number of found.filter(number => !expected.includes(number))) {
      problems.push(`Pull request #${number} is not part of this release`)
    }
    if (new Set(found).size !== found.length) {
      problems.push('A pull request is listed twice')
    }
    if (!section.includes(`<summary>${summaryText(pulls.length)}</summary>`)) {
      problems.push(`The list's summary should read "${summaryText(pulls.length)}"`)
    }
  }

  for (const line of newContributors) {
    requireText(line, 'first-time contributor')
  }
  return problems
}

async function gh (args) {
  const { stdout } = await execFileAsync('gh', args, { maxBuffer: 64 * 1024 * 1024 })
  return stdout
}

async function api (endpoint, ...args) {
  return JSON.parse(await gh(['api', `repos/${REPO}/${endpoint}`, ...args]))
}

async function stableTags () {
  const releases = await gh([
    'release', 'list', '-R', REPO, '--exclude-drafts', '--exclude-pre-releases', '-L', '1000', '--json', 'tagName',
  ])
  return JSON.parse(releases).map(release => release.tagName)
}

async function loadRelease (value, { previous, target }) {
  const { version, distTag } = parseVersion(value)
  const base = previous ?? previousTag(await stableTags(), version)
  if (!base) {
    throw new Error(`Found no stable release below ${version}; pass --previous`)
  }
  // A published version is compared by its tag: the branch has moved on since.
  const tags = await api(`git/matching-refs/tags/${version}`)
  const tagged = tags.some(tag => tag.ref === `refs/tags/${version}`)
  if (!tagged && !target) {
    // The default branch may have moved on since the notes were drafted.
    throw new UsageError(`${version} is not tagged yet; pass the commit 'draft' printed as --target`)
  }
  const { sha } = await api(`commits/${encodeURIComponent(tagged ? version : target)}`)
  const generated = await api(
    'releases/generate-notes',
    '-f', `tag_name=${version}`,
    '-f', `previous_tag_name=${base}`,
    '-f', `target_commitish=${sha}`,
  )
  return { version, distTag, previous: base, sha, tagged, ...parseGeneratedNotes(generated.body) }
}

function printLines (heading, lines) {
  if (lines.length > 0) {
    console.log(`\n${heading}`)
    for (const line of lines) {
      console.log(`  ${line}`)
    }
  }
}

async function draft (value, options) {
  if (!options.out) {
    throw new UsageError('draft needs --out <file>')
  }
  const release = await loadRelease(value, { target: 'main', ...options })
  const { version, previous, sha, pulls } = release
  if (pulls.length === 0) {
    throw new Error(`Found no pull requests between ${previous} and ${sha}`)
  }
  const pages = await api(`compare/${previous}...${sha}?per_page=100`, '--paginate', '--slurp')
  const details = await Promise.all(pulls.map(pull => api(`pulls/${pull.number}`)))

  console.log(`${version}: ${pulls.length} pull requests since ${previous}${release.tagged ? ' (already tagged)' : ''}`)
  console.log(`Target commit: ${sha}`)
  printLines('Pull requests', pulls.map(pull => `#${pull.number} ${pull.title}`))
  printLines(
    'Commits without a listed pull request (direct pushes, or labeled ignore-for-release)',
    unlistedCommits(pages.flatMap(page => page.commits), pulls).map(({ sha, subject }) => `${sha.slice(0, 9)} ${subject}`),
  )

  const signals = details.map(pull => ({ number: pull.number, ...findSignals(pull.body) }))
  const linesOf = name => signals.flatMap(signal => signal[name].map(line => `#${signal.number} ${line}`))
  const gates = linesOf('gates')
  printLines(
    'POSSIBLE RELEASE GATES: confirm each is met before releasing',
    gates.length > 0 ? gates : ['None recognised. Read the descriptions: a gate can be worded in other ways.'],
  )
  printLines('Possible breaking changes', [
    ...pulls.filter(pull => isBreakingTitle(pull.title)).map(pull => `#${pull.number} ${pull.title}`),
    ...linesOf('breaking'),
  ])
  printLines('People to credit', [
    ...details
      .filter(pull => pull.user.type !== 'Bot' && !['MEMBER', 'OWNER', 'COLLABORATOR'].includes(pull.author_association))
      .map(pull => `#${pull.number} by @${pull.user.login}`),
    ...linesOf('credits'),
  ])

  const warning = versionWarning(previous, version, pulls.map(pull => pull.title))
  if (warning) {
    console.log(`\nWARNING: ${warning}`)
  }

  // `wx` fails on an existing file, so a rerun cannot discard written notes.
  await fs.writeFile(options.out, renderSkeleton(release), { flag: 'wx' })
  console.log(`\nWrote the notes skeleton to ${options.out}. When it is finished, run:`)
  const compared = options.previous ? ` --previous ${options.previous}` : ''
  console.log(`  node scripts/release.mjs check ${version} ${options.out} --target ${sha}${compared}`)
  return 0
}

async function check (value, file, options) {
  const release = await loadRelease(value, options)
  const notes = file
    ? await fs.readFile(file, 'utf8')
    : (await api(`releases/tags/${release.version}`)).body
  const problems = checkNotes(notes.replaceAll('\r\n', '\n'), release)
  for (const problem of problems) {
    console.error(problem)
  }
  if (problems.length === 0) {
    console.log(`The notes are complete; pull requests since ${release.previous}: ${release.pulls.length}`)
  }
  return problems.length === 0 ? 0 : 1
}

// Reads the registry directly: `npm view` refuses to run in this repository,
// whose devEngines allow only pnpm, and may answer from its cache.
async function registry (path) {
  const response = await fetch(`https://registry.npmjs.org/${path}`, { headers: { 'cache-control': 'no-cache' } })
  if (response.status === 404) {
    return undefined
  }
  if (!response.ok) {
    throw new Error(`npm answered ${response.status} for ${path}`)
  }
  return response.json()
}

// Runs of an earlier release under the same tag, deleted since, do not count.
export function selectRun (runs, version, publishedAt) {
  return runs.find(run => run.head_branch === version && run.created_at >= publishedAt)
}

// Decides from npm's and the workflow's state whether the version is
// 'published', 'pending' (waiting can help) or 'blocked' (it cannot).
export function publishState (version, packages, run) {
  // A dist-tag that has moved on to a newer version does not undo a publish.
  if (packages.every(({ exists, tagged }) => exists && tagged && semver.gte(tagged, version))) {
    return { status: 'published', message: `${version} is published` }
  }
  if (!run) {
    return { status: 'pending', message: 'Not published, and its release workflow has not started' }
  }
  // The publish job starts only once a person approves the `production`
  // deployment, however long that takes.
  if (run.status === 'waiting') {
    return {
      status: 'blocked',
      message: `The prerelease is out and the release is WAITING FOR MANUAL APPROVAL: ${run.html_url}`,
    }
  }
  if (run.status !== 'completed') {
    return { status: 'pending', message: `The release workflow is '${run.status}': ${run.html_url}` }
  }
  return run.conclusion === 'success'
    ? { status: 'pending', message: `The workflow succeeded, but npm does not serve it yet: ${run.html_url}` }
    : { status: 'blocked', message: `The release workflow ended with '${run.conclusion}': ${run.html_url}` }
}

async function loadPublishState (version, distTag, publishedAt) {
  const [{ workflow_runs: runs }, ...packages] = await Promise.all([
    api('actions/workflows/release.yml/runs?event=release&per_page=50'),
    ...PACKAGES.map(async name => {
      const [manifest, tags] = await Promise.all([
        registry(`${name}/${version}`),
        registry(`-/package/${name}/dist-tags`),
      ])
      return { name, exists: manifest !== undefined, tagged: tags?.[distTag] }
    }),
  ])
  return { packages, ...publishState(version, packages, selectRun(runs, version, publishedAt)) }
}

async function published (value, { wait }) {
  const { version, distTag } = parseVersion(value)
  const minutes = Number(wait ?? 0)
  if (!(minutes >= 0)) {
    throw new UsageError(`Expected a number of minutes for --wait, got '${wait}'`)
  }
  // Outside the loop: waiting does not help when there is no release.
  let publishedAt
  try {
    publishedAt = (await api(`releases/tags/${version}`)).published_at
  } catch (err) {
    const reason = (err.stderr || err.message).trim()
    throw new Error(`Could not read the GitHub release ${version}: ${reason}`, { cause: err })
  }
  const deadline = Date.now() + minutes * 60_000
  for (;;) {
    const expired = Date.now() >= deadline
    try {
      const { packages, status, message } = await loadPublishState(version, distTag, publishedAt)
      if (status !== 'pending' || expired) {
        for (const { name, tagged } of packages) {
          console.log(`${name}@${distTag} is ${tagged}`)
        }
        console.log(message)
        return status === 'published' ? 0 : 1
      }
    } catch (err) {
      // One failed request must not end the wait.
      if (expired) {
        throw err
      }
      console.error(`Retrying: ${(err.stderr || err.message).trim()}`)
    }
    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS))
  }
}

function main (argv) {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        out: { type: 'string' },
        previous: { type: 'string' },
        target: { type: 'string' },
        wait: { type: 'string' },
      },
    })
  } catch (err) {
    throw new UsageError(err.message)
  }
  const { values, positionals: [command, version, file] } = parsed
  switch (command) {
    case 'draft': return draft(version, values)
    case 'check': return check(version, file, values)
    case 'published': return published(version, values)
    default: throw new UsageError('Usage: node scripts/release.mjs <draft|check|published> <version>')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (err) {
    console.error(err.stderr || err.message)
    process.exitCode = err instanceof UsageError ? 2 : 1
  }
}
