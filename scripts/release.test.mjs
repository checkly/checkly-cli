import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  checkNotes,
  findSignals,
  isBreakingTitle,
  parseGeneratedNotes,
  parseVersion,
  previousTag,
  publishState,
  renderSkeleton,
  selectRun,
  unlistedCommits,
  UsageError,
  versionWarning,
} from './release.mjs'

const url = number => `https://github.com/checkly/checkly-cli/pull/${number}`

const GENERATED = [
  '## What\'s Changed',
  '### Other Changes',
  `* feat(cli): add by the hour by @alice in ${url(1)}`,
  `* fix(cli): stop crashing [RED-1] by @bob in ${url(2)}`,
  '',
  '## New Contributors',
  `* @bob made their first contribution in ${url(2)}`,
  '',
  '**Full Changelog**: https://github.com/checkly/checkly-cli/compare/1.0.0...1.1.0',
].join('\n')

const RELEASE = {
  version: '1.1.0',
  distTag: 'latest',
  previous: '1.0.0',
  ...parseGeneratedNotes(GENERATED),
}

const finished = release => renderSkeleton(release)
  .replace(/^.*TODO: keep one.*$/m, 'This release has no breaking changes.')
  .replaceAll('TODO:', '')

describe('parseVersion', () => {
  it('accepts stable versions and release candidates', () => {
    assert.equal(parseVersion('10.12.0').distTag, 'latest')
    assert.equal(parseVersion('11.0.0-rc.1').distTag, 'next')
  })

  it('refuses tags the release workflow refuses', () => {
    for (const value of [undefined, 'v10.12.0', '10.12', '10.12.0-rc1', '10.12.0-rc.01', '10.12.0-beta.1']) {
      assert.throws(() => parseVersion(value), UsageError)
    }
  })
})

describe('previousTag', () => {
  const releases = ['9.5.0', '9.10.0', '10.0.0']

  it('picks the highest stable release below the version', () => {
    assert.equal(previousTag(releases, '10.1.0'), '10.0.0')
    assert.equal(previousTag(releases, '10.0.0'), '9.10.0')
  })

  it('compares a release candidate with the last stable release', () => {
    assert.equal(previousTag(releases, '10.0.0-rc.5'), '9.10.0')
  })
})

describe('parseGeneratedNotes', () => {
  it('separates pull requests from first-time contributors', () => {
    assert.deepEqual(RELEASE.pulls.map(({ number, title }) => ({ number, title })), [
      { number: 1, title: 'feat(cli): add by the hour' },
      { number: 2, title: 'fix(cli): stop crashing [RED-1]' },
    ])
    assert.equal(RELEASE.newContributors.length, 1)
  })
})

describe('unlistedCommits', () => {
  it('returns direct pushes and pull requests the notes leave out', () => {
    const commits = ['feat: a (#1)\n\nbody (#9)', 'chore: direct', 'chore: ignored (#3)']
      .map(message => ({ sha: 'abc', commit: { message } }))
    assert.deepEqual(
      unlistedCommits(commits, RELEASE.pulls).map(({ subject }) => subject),
      ['chore: direct', 'chore: ignored (#3)'],
    )
  })
})

describe('findSignals', () => {
  it('finds the ways pull requests word a release gate', () => {
    for (const line of [
      '**Do not merge or release yet.** The API support is not released.',
      '- **Release gate:** wait for the backend.',
      'Must not be released before the API is.',
      'It needs example/backend#1 deployed to production first.',
      '- **Release only after example/backend#2 is deployed.**',
      '**Depends on example/backend#3**, which must be deployed first.',
      '(example/backend#4, **merge and deploy first**)',
      'Two backend PRs must be **deployed** before a CLI release that includes this PR.',
      'Counterpart of checkly/monorepo#5.',
      'Uses the new endpoint (monorepo #6).',
    ]) {
      assert.deepEqual(findSignals(`Intro.\r\n${line}\r\n`).gates, [line])
    }
  })

  it('finds adopted work and breaking changes', () => {
    const signals = findSignals('Adopts #7 by @carol.\nThis is a breaking change.')
    assert.deepEqual(signals.credits, ['Adopts #7 by @carol.'])
    assert.deepEqual(signals.breaking, ['This is a breaking change.'])
  })

  it('accepts an empty description', () => {
    assert.deepEqual(findSignals(null), { gates: [], breaking: [], credits: [] })
  })
})

describe('isBreakingTitle', () => {
  it('recognises the conventional commit marker', () => {
    assert.equal(isBreakingTitle('feat(cli)!: a'), true)
    assert.equal(isBreakingTitle('fix!: a'), true)
    assert.equal(isBreakingTitle('fix(cli): stop it!: a'), false)
  })
})

describe('versionWarning', () => {
  it('accepts a version step that covers the titles', () => {
    assert.equal(versionWarning('10.1.0', '10.1.1', ['fix(cli): a', 'chore: b']), undefined)
    assert.equal(versionWarning('10.1.0', '10.2.0', ['feat(cli): a']), undefined)
    assert.equal(versionWarning('10.1.0', '10.2.0', ['fix(cli): a']), undefined)
  })

  it('keeps patch versions for bug fixes and unnoticeable changes', () => {
    for (const title of ['feat: a', 'perf(cli): a', 'revert: a', 'Add a thing']) {
      assert.match(versionWarning('10.1.0', '10.1.1', ['fix: b', title]), /minor version: at least 10\.2\.0/)
    }
  })

  it('asks for approval of every major version', () => {
    for (const version of ['11.0.0', '11.0.0-rc.1']) {
      assert.match(versionWarning('10.1.0', version, ['feat(cli)!: a']), /MAJOR.*explicit approval/)
    }
    assert.match(versionWarning('10.1.0', '10.2.0', ['feat(cli)!: a']), /at least 11\.0\.0.*explicit approval/)
  })

  it('reports a version step that is too small', () => {
    assert.match(versionWarning('10.1.0', '10.1.1', ['fix: a', 'feat(cli): b']), /at least 10\.2\.0/)
    assert.match(versionWarning('10.1.0', '10.2.0', ['fix(cli)!: a']), /at least 11\.0\.0/)
  })
})

describe('checkNotes', () => {
  const problemsOf = notes => checkNotes(notes, RELEASE).join('\n')

  it('accepts a finished skeleton', () => {
    assert.equal(problemsOf(finished(RELEASE)), '')
  })

  it('refuses an unfinished skeleton', () => {
    assert.match(problemsOf(renderSkeleton(RELEASE)), /Unfinished/)
  })

  it('reports missing, foreign and repeated pull requests', () => {
    const [first, second] = RELEASE.pulls.map(pull => pull.line)
    const notes = finished(RELEASE)
    assert.match(problemsOf(notes.replace(`${second}\n`, '')), /Missing pull request: .*\/pull\/2/)
    assert.match(problemsOf(notes.replace(first, `${first}\n* other by @x in ${url(8)}`)), /#8 is not part/)
    assert.match(problemsOf(notes.replace(first, `${first}\n${first}`)), /listed twice/)
  })

  it('does not count a pull request mentioned only outside the list', () => {
    const { line } = RELEASE.pulls[0]
    const notes = finished(RELEASE).replace(`${line}\n`, '').replace('## Features', `${line}\n\n## Features`)
    assert.match(problemsOf(notes), /Missing pull request: .*\/pull\/1/)
  })

  it('allows a credit after a listed pull request', () => {
    const { line } = RELEASE.pulls[0]
    assert.equal(problemsOf(finished(RELEASE).replace(line, `${line} (adopts ${url(7)} by @carol)`)), '')
  })

  it('reports a private link, a wrong dist-tag and a wrong count', () => {
    const notes = finished(RELEASE)
    assert.match(problemsOf(`${notes}\nhttps://linear.app/x`), /linear\.app/)
    assert.match(problemsOf(notes.replace('checkly@latest', 'checkly@next')), /install command/)
    assert.match(problemsOf(notes.replace('the 2 pull', 'the 3 pull')), /summary should read/)
  })

  it('reports a missing list, changelog link and breaking changes statement', () => {
    const problems = problemsOf('**Checkly CLI version 1.1.0** is out.')
    assert.match(problems, /All pull requests/)
    assert.match(problems, /changelog link/)
    assert.match(problems, /breaking changes/)
    assert.match(problems, /first-time contributor/)
  })
})

describe('selectRun', () => {
  const runs = [
    { id: 3, head_branch: '1.2.0', created_at: '2026-01-02T13:00:00Z' },
    { id: 2, head_branch: '1.1.0', created_at: '2026-01-02T12:00:05Z' },
    { id: 1, head_branch: '1.1.0', created_at: '2026-01-02T11:00:00Z' },
  ]

  it('ignores other versions and runs of a deleted release', () => {
    assert.equal(selectRun(runs, '1.1.0', '2026-01-02T12:00:00Z').id, 2)
    assert.equal(selectRun(runs, '1.1.0', '2026-01-02T12:30:00Z'), undefined)
  })
})

describe('publishState', () => {
  const html_url = 'https://github.com/run'
  const out = { exists: true, tagged: '1.1.0' }
  const old = { exists: false, tagged: '1.0.0' }
  const state = (packages, run) => publishState('1.1.0', packages, run && { html_url, ...run })

  it('is published only when every package is out', () => {
    assert.equal(state([out, out]).status, 'published')
    assert.equal(state([out, old], { status: 'in_progress' }).status, 'pending')
    assert.equal(state([out, { exists: true, tagged: '1.0.0' }], { status: 'in_progress' }).status, 'pending')
  })

  it('is published when a newer version has taken over the dist-tag', () => {
    assert.equal(state([out, out].map(entry => ({ ...entry, tagged: '1.2.0' }))).status, 'published')
  })

  it('is blocked by a manual approval or a failed run', () => {
    const waiting = state([out, old], { status: 'waiting' })
    assert.equal(waiting.status, 'blocked')
    assert.match(waiting.message, /MANUAL APPROVAL: https/)
    assert.equal(state([old, old], { status: 'completed', conclusion: 'failure' }).status, 'blocked')
  })

  it('is pending while the version can still appear', () => {
    for (const run of [undefined, { status: 'in_progress' }, { status: 'completed', conclusion: 'success' }]) {
      assert.equal(state([old, old], run).status, 'pending')
    }
  })
})
