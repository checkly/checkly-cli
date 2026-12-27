import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import chalk from 'chalk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiCheck } from '../../../constructs/api-check.js'
import { AlertChannel, AlertChannelRef } from '../../../constructs/alert-channel.js'
import { CheckGroupV2 } from '../../../constructs/check-group-v2.js'
import { EmailAlertChannel } from '../../../constructs/email-alert-channel.js'
import { MaintenanceWindow } from '../../../constructs/maintenance-window.js'
import { PrivateLocation } from '../../../constructs/private-location.js'
import { Project } from '../../../constructs/project.js'
import { Session } from '../../../constructs/session.js'
import { StatusPageService } from '../../../constructs/status-page-service.js'
import type { DeployResourceSync, DiffEntry } from '../../../rest/projects.js'
import { idKey, physicalIdsFromPlan } from '../import-shape.js'
import { formatPreview, renderPreview } from '../preview-output.js'
import { renderResourceDiff, type RenderedLine } from '../render.js'

// The construct diff has its own spec; here it is a fixed set of typed lines
// so the styling of every kind can be asserted. The predicate that decides
// which entries reach the renderer stays real.
vi.mock('../render.js', async importOriginal => ({
  ...await importOriginal<typeof import('../render.js')>(),
  renderResourceDiff: vi.fn(() => []),
}))

/**
 * What `checkly deploy` prints for a plan (`preview-output.ts`): the overview
 * table, the diff blocks, the totals. Asserted without colour, which chalk
 * drops under a test runner anyway.
 */

// eslint-disable-next-line no-control-regex
const uncoloured = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, '')

let project: Project

/** A project with a group, a channel and two checks, plus the local payload the deploy sends; with `testOnly`, a third check that is never deployed. */
function scenario ({ testOnly = false } = {}) {
  const group = new CheckGroupV2('grp', { name: 'Website Group' })
  const email = new EmailAlertChannel('email', { address: 'ops@example.com' })
  const api = new ApiCheck('api-health', {
    name: 'API health',
    group,
    alertChannels: [email],
    request: { url: 'https://api.example.com/v2/health', method: 'GET' },
  })
  const signup = new ApiCheck('signup', { name: 'Signup', request: { url: 'https://example.com/signup', method: 'GET' } })
  if (testOnly) {
    new ApiCheck('smoke', { name: 'Smoke', testOnly: true, request: { url: 'https://example.com', method: 'GET' } })
  }
  const local: DeployResourceSync[] = [
    { type: 'check-group', logicalId: 'grp', member: true, payload: group.synthesize() },
    { type: 'alert-channel', logicalId: 'email', member: true, payload: email.synthesize() },
    { type: 'check', logicalId: 'api-health', member: true, payload: api.synthesize(), sourceFile: 'src/api-health.check.ts' },
    { type: 'check', logicalId: 'signup', member: true, payload: signup.synthesize(), sourceFile: 'src/signup.check.ts' },
  ]
  return { local }
}

const unchangedEntries: DiffEntry[] = [
  { type: 'check-group', logicalId: 'grp', physicalId: 42, action: 'UNCHANGED' },
  { type: 'alert-channel', logicalId: 'email', physicalId: 7, action: 'UNCHANGED' },
]

const updateEntry: DiffEntry = {
  type: 'check',
  logicalId: 'api-health',
  physicalId: 'a1',
  action: 'UPDATE',
  sourceFile: 'src/api-health.check.ts',
  changes: [{ path: '/request/url', origin: 'code', before: 'https://api.example.com/v1/health', after: 'https://api.example.com/v2/health' }],
  before: { id: 'a1', checkType: 'API', name: 'API health' },
  redactions: [],
}

beforeEach(() => {
  Session.reset()
  Session.project = new Project('proj', { name: 'Website' })
  project = Session.project
  vi.mocked(renderResourceDiff).mockReturnValue([])
})

describe('formatPreview', () => {
  it('prints the heading, one row per touched resource, the unchanged count and the totals', () => {
    const { local } = scenario({ testOnly: true })
    const diff: DiffEntry[] = [
      ...unchangedEntries,
      updateEntry,
      { type: 'check', logicalId: 'signup', action: 'CREATE' },
      { type: 'check', logicalId: 'legacy-login', physicalId: 'c9', action: 'DELETE' },
      { type: 'dashboard', logicalId: 'old-dashboard', physicalId: 3, action: 'DETACH' },
    ]
    const text = uncoloured(formatPreview({
      heading: { title: 'Deploy preview', projectName: 'Website', accountName: 'Acme' },
      diff,
      project,
      rendering: { plan: diff, local },
      planToken: 'v1.token',
    }))
    expect(text).toBe([
      'Deploy preview · Website → account Acme',
      '',
      '  + ApiCheck   signup         src/signup.check.ts',
      '  ~ ApiCheck   api-health     src/api-health.check.ts',
      '  - Check      legacy-login   permanently deleted, run history lost',
      '  - Dashboard  old-dashboard  kept in your Checkly account, now managed from the Checkly web app',
      '  · ApiCheck   smoke          skipped (testOnly)',
      '    2 unchanged',
      '',
      '1 to create, 1 to update, 1 to delete, 1 kept in your account, 1 skipped (testOnly), 2 unchanged',
      'Deploy exactly this plan: checkly deploy --plan-token v1.token',
      '',
    ].join('\n'))
  })

  it('names the checks Checkly would refuse to leave with no location, in place of the token', () => {
    scenario()
    const diff: DiffEntry[] = [
      { type: 'check', logicalId: 'api-health', physicalId: 'a1', action: 'UNCHANGED', changes: [
        { path: '/privateLocations/k1', origin: 'unmanaged', before: { privateLocation: { $id: 'pl-1' } } },
      ] },
      {
        type: 'private-location-check-assignment', logicalId: 'unmanaged:pa1', physicalId: 'pa1', action: 'DELETE',
        origin: 'unmanaged', foldedInto: { type: 'check', logicalId: 'api-health' },
      },
    ]
    const text = uncoloured(formatPreview({
      diff,
      project,
      planToken: 'v1.token',
      stranded: [
        { type: 'check', logicalId: 'api-health', privateLocations: ['basement'] },
        { type: 'check', physicalId: '1234', name: 'Legacy\nping', privateLocations: ['basement', '7f1c0c1e'] },
        { type: 'check', logicalId: 'signup', privateLocations: [], group: { logicalId: 'grp', privateLocations: ['attic'] } },
        {
          type: 'check', logicalId: 'other', privateLocations: ['cellar'],
          group: { logicalId: 'grp', privateLocations: ['attic', 'loft'] },
        },
      ],
    }))
    expect(text).toContain([
      '1 to update, 0 unchanged',
      '',
      'Removing the private locations that are not in the code would leave 4 checks with no location.',
      '  - ApiCheck api-health would lose private location \'basement\'',
      '  - Check "Legacy ping" (1234, not in your code) would lose private locations \'basement\', \'7f1c0c1e\'',
      '  - ApiCheck signup would lose private location \'attic\' of its group grp',
      '  - Check other would lose private location \'cellar\', and private locations \'attic\', \'loft\' of its group grp',
      'A check with no location would run from Checkly\'s default public location, so Checkly refuses such a deploy. '
      + 'To keep the private locations, run `npx checkly pull`, which adds them to your code. '
      + 'Or give each check a location in your code.',
      '',
    ].join('\n'))
    expect(text).not.toContain('Deploy exactly this plan')
  })

  it('leaves out the heading, the token and the file column when it has none of them', () => {
    scenario({ testOnly: true })
    const text = uncoloured(formatPreview({
      diff: [{ type: 'check', logicalId: 'signup', action: 'CREATE' }],
      project,
    }))
    expect(text).toBe([
      '  + ApiCheck  signup',
      '  · ApiCheck  smoke   skipped (testOnly)',
      '',
      '1 to create, 1 skipped (testOnly), 0 unchanged',
      '',
    ].join('\n'))
  })

  it('takes the file from the plan entry when the local payload is not at hand', () => {
    scenario()
    // The stale-plan output has the plan and nothing else.
    const text = uncoloured(formatPreview({
      diff: [{ type: 'check', logicalId: 'api-health', physicalId: 'a1', action: 'UPDATE', sourceFile: 'src/api-health.check.ts' }],
      project,
    }))
    expect(text).toContain('  ~ ApiCheck  api-health  src/api-health.check.ts\n')
  })

  it('names the file relative to the working directory outside a git repository', () => {
    scenario()
    // Outside a git repository the plan names no file.
    project.data.check['api-health'].checkFileAbsolutePath = path.join(process.cwd(), 'src', 'api-health.check.ts')
    const text = uncoloured(formatPreview({
      diff: [{ type: 'check', logicalId: 'api-health', physicalId: 'a1', action: 'UPDATE' }],
      project,
    }))
    expect(text).toContain('  ~ ApiCheck  api-health  src/api-health.check.ts\n')
  })

  it('names the project alone when the account is unknown', () => {
    scenario()
    const text = uncoloured(formatPreview({
      heading: { title: 'Current plan', projectName: 'Website' },
      diff: [{ type: 'check', logicalId: 'signup', action: 'CREATE' }],
      project,
    }))
    expect(text.split('\n')[0]).toBe('Current plan · Website')
  })

  it('prints the name and id under a row with verbose', () => {
    scenario()
    const text = uncoloured(formatPreview({
      diff: [{ type: 'check', logicalId: 'api-health', physicalId: 'a1', action: 'UPDATE' }],
      project,
      verbose: true,
    }))
    expect(text).toContain('  ~ ApiCheck  api-health\n      name: API health\n      id: a1\n')
  })

  it('shows a check that just gained testOnly once, as deleted', () => {
    scenario({ testOnly: true })
    const text = uncoloured(formatPreview({
      diff: [{ type: 'check', logicalId: 'smoke', physicalId: 's1', action: 'DELETE' }],
      project,
    }))
    expect(text).toContain('  - Check  smoke  permanently deleted, run history lost')
    expect(text).not.toContain('skipped')
    expect(text).toContain('1 to delete, 0 unchanged')
  })

  it('lists a relation the deploy prunes, and warns about one it leaves alone', () => {
    scenario()
    const check: DiffEntry = {
      type: 'check',
      logicalId: 'api-health',
      physicalId: 'a1',
      action: 'UNCHANGED',
      changes: [{ path: '/alertChannels/k7', origin: 'unmanaged', before: { alertChannel: { $id: 77 }, activated: true } }],
    }
    const relation: DiffEntry = {
      type: 'alert-channel-subscription',
      logicalId: 'unmanaged:7',
      physicalId: 7,
      action: 'DELETE',
      origin: 'unmanaged',
      foldedInto: { type: 'check', logicalId: 'api-health' },
    }
    const pruning = uncoloured(formatPreview({ diff: [check, relation], project }))
    expect(pruning).toContain(
      '  - alert-channel-subscription  unmanaged:7  alert channel subscription on Check api-health not managed by this project, '
      + 'deleted by --prune-unmanaged-relations',
    )
    // The check that loses the relation is updated: a plain update row, with no `!`.
    expect(pruning).toMatch(/^ {2}~ ApiCheck +api-health$/m)
    expect(pruning).not.toContain('! ')
    expect(pruning).not.toContain('alertChannels:')
    expect(pruning).not.toContain('Deploys keep them')
    expect(pruning).toContain('1 to update, 0 unchanged')

    // Left alone, the relation is no change: the row still warns about it, and
    // the plan reads as having nothing to apply.
    const leaving = uncoloured(formatPreview({ diff: [check], project }))
    // A resource that differs by such a relation does not match the code, so
    // the sentence counts nothing.
    expect(leaving).toBe([
      '  ! ApiCheck  api-health  keeps alert channel subscriptions added in Checkly',
      '      ! alertChannels: AlertChannel.fromId(77)',
      '',
      'The alert channel subscriptions marked ! exist in Checkly only. Deploys keep them: '
      + '`npx checkly pull` adds them to your code, or pass --prune-unmanaged-relations to delete them.',
      '',
      'No changes.',
      '',
    ].join('\n'))
  })

  describe('relations the project does not manage', () => {
    const key = (n: number) => `k${n}`
    const subscription = (n: number, alertChannel: unknown, activated = true) =>
      ({ path: `/alertChannels/${key(n)}`, origin: 'unmanaged' as const, before: { alertChannel, activated } })
    const assignment = (n: number, privateLocation: unknown) =>
      ({ path: `/privateLocations/${key(n)}`, origin: 'unmanaged' as const, before: { privateLocation } })

    /** The scenario with a private location of the project, its channel and location exported by name. */
    function withExports () {
      const { local } = scenario()
      new PrivateLocation('office', { name: 'Office', slugName: 'office' })
      Session.constructExports.push(
        { type: 'alert-channel', logicalId: 'email', filePath: 'src/alerts.check.ts', exportName: 'onCall' },
        { type: 'private-location', logicalId: 'office', filePath: 'src/locations.check.ts', exportName: 'officeLocation' },
      )
      return { local }
    }

    it('counts the one resource without a `!` row as the other one that matches the code', () => {
      const check: DiffEntry = { ...updateEntry, action: 'UNCHANGED', changes: [subscription(3, { $id: 99 })] }
      const text = uncoloured(formatPreview({ diff: [unchangedEntries[0], check], project }))
      expect(text).toContain('\nNo changes. The other resource matches your code.\n')
    })

    it('names each under its `!` row as the code would spell it', () => {
      const { local } = withExports()
      const check: DiffEntry = {
        type: 'check',
        logicalId: 'api-health',
        physicalId: 'a1',
        action: 'UNCHANGED',
        changes: [
          // A construct of the project, by its variable.
          subscription(1, { $ref: 'email' }),
          // Named by the id of a construct of the project (a string here,
          // the number 7 in the plan), by its variable too.
          subscription(2, { $id: '7' }),
          // One the project does not declare.
          subscription(3, { $id: 99 }),
          subscription(4, { $id: 98 }, false),
          assignment(5, { $ref: 'office' }),
          assignment(6, { $id: 'pl-elsewhere' }),
          // A value that names nothing gets no line.
          subscription(7, {}),
        ],
      }
      const diff = [...unchangedEntries, check]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).toBe([
        '  ! ApiCheck  api-health  src/api-health.check.ts  keeps alert channel subscriptions and private location assignments added in Checkly',
        '      ! alertChannels: onCall',
        '      ! alertChannels: onCall',
        '      ! alertChannels: AlertChannel.fromId(99)',
        '      ! alertChannels: AlertChannel.fromId(98) (switched off)',
        '      ! privateLocations: officeLocation',
        '      ! privateLocations: PrivateLocation.fromId(\'pl-elsewhere\')',
        '',
        'The alert channel subscriptions and private location assignments marked ! exist in Checkly only. '
        + 'Deploys keep them: `npx checkly pull` adds them to your code, '
        + 'or pass --prune-unmanaged-relations to delete the alert channel subscriptions.',
        '',
        'No changes. The other 2 resources match your code.',
        '',
      ].join('\n'))
    })

    it('never takes the id the rendering makes up for a resource not deployed yet for a construct\'s', () => {
      const { local } = withExports()
      const pager = new EmailAlertChannel('pager', { address: 'pager@example.com' })
      Session.constructExports.push(
        { type: 'alert-channel', logicalId: 'pager', filePath: 'src/alerts.check.ts', exportName: 'pagerChannel' },
      )
      const withPager = [...local, { type: 'alert-channel', logicalId: 'pager', member: true, payload: pager.synthesize() }]
      const synthetic = physicalIdsFromPlan(unchangedEntries, withPager).get(idKey('alert-channel', 'pager'))!
      const check: DiffEntry = {
        type: 'check',
        logicalId: 'api-health',
        physicalId: 'a1',
        action: 'UNCHANGED',
        changes: [subscription(1, { $id: synthetic })],
      }
      const diff = [...unchangedEntries, check]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local: withPager } }))
      expect(text).toContain(`      ! alertChannels: AlertChannel.fromId(${synthetic})\n`)
    })

    it('names a construct of the project by its noun without the rendering', () => {
      withExports()
      const check: DiffEntry = {
        type: 'check',
        logicalId: 'api-health',
        physicalId: 'a1',
        action: 'UNCHANGED',
        changes: [subscription(1, { $ref: 'email' }), assignment(2, { $ref: 'office' })],
      }
      // Without the plan in full the variable names are not read.
      const text = uncoloured(formatPreview({ diff: [check], project }))
      expect(text).toContain([
        '      ! alertChannels: alert channel \'email\'',
        '      ! privateLocations: private location \'office\'',
      ].join('\n'))
    })

    it('marks them under an update that has other changes too, with the hint below the overview', () => {
      const { local } = withExports()
      const mixed: DiffEntry = { ...updateEntry, changes: [...updateEntry.changes!, subscription(1, { $id: 99 })] }
      const diff = [...unchangedEntries, mixed]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).toContain([
        '  ~ ApiCheck  api-health  src/api-health.check.ts',
        '      ! alertChannels: AlertChannel.fromId(99)',
        '    2 unchanged',
        '',
        'The alert channel subscriptions marked ! exist in Checkly only. Deploys keep them: '
        + '`npx checkly pull` adds them to your code, or pass --prune-unmanaged-relations to delete them.',
        '',
      ].join('\n'))
      expect(text).toContain('1 to update, 2 unchanged')
    })

    it('names them once, with the hint once, after the deploy', () => {
      const { local } = withExports()
      const mixed: DiffEntry = { ...updateEntry, changes: [...updateEntry.changes!, subscription(1, { $id: 99 })] }
      const diff = [...unchangedEntries, mixed]
      const text = uncoloured(formatPreview({ done: true, diff, project, rendering: { plan: diff, local } }))
      expect(text).toContain('  ~ ApiCheck  api-health  src/api-health.check.ts\n      ! alertChannels: AlertChannel.fromId(99)\n')
      expect(text.split('AlertChannel.fromId(99)')).toHaveLength(2)
      expect(text.split('Deploys keep them:')).toHaveLength(2)
      expect(text).toContain('1 updated, 2 unchanged')
    })

    it('names an element spelled by id as Checkly names it, from the plan\'s auxiliary resources', () => {
      const { local } = withExports()
      const check: DiffEntry = {
        type: 'check',
        logicalId: 'api-health',
        physicalId: 'a1',
        action: 'UNCHANGED',
        changes: [
          subscription(1, { $ref: 'email' }),
          subscription(2, { $id: 99 }),
          subscription(3, { $id: 98 }, false),
          assignment(4, { $id: 'pl-elsewhere' }),
          // Checkly names it, but the code has no spelling for it but the noun.
          subscription(5, { $id: 'not-a-number' }),
        ],
      }
      const diff = [...unchangedEntries, check]
      const auxiliary = [
        // The project's own channel goes by its variable, whatever Checkly calls it.
        { type: 'alert-channel', physicalId: 7, payload: { id: 7, name: 'Ops email' } },
        { type: 'alert-channel', physicalId: 99, payload: { id: 99, name: 'On-call\nSlack' } },
        { type: 'alert-channel', physicalId: 98, payload: { id: 98, name: 'Old \u001b[31mpager' } },
        { type: 'alert-channel', physicalId: 'not-a-number', payload: { id: 'not-a-number', name: 'Odd' } },
        { type: 'private-location', physicalId: 'pl-elsewhere', payload: { id: 'pl-elsewhere', name: 'Elsewhere', slugName: 'elsewhere' } },
      ]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local, auxiliary } }))
      expect(text).toContain([
        '      ! alertChannels: onCall',
        '      ! alertChannels: AlertChannel.fromId(99) // On-call Slack',
        '      ! alertChannels: AlertChannel.fromId(98) (switched off) // Old [31mpager',
        '      ! privateLocations: PrivateLocation.fromId(\'pl-elsewhere\') // Elsewhere',
        '      ! alertChannels: alert channel not-a-number',
        '',
      ].join('\n'))
    })

    it('shows the check that loses them in a diff of its own when the deploy prunes them', () => {
      const { local } = withExports()
      vi.mocked(renderResourceDiff).mockReturnValue([{ kind: 'remove', text: '  alertChannels: [AlertChannel.fromId(99)],' }])
      const check: DiffEntry = {
        type: 'check',
        logicalId: 'api-health',
        physicalId: 'a1',
        action: 'UNCHANGED',
        sourceFile: 'src/api-health.check.ts',
        changes: [subscription(1, { $id: 99 })],
        before: {
          id: 'a1',
          checkType: 'API',
          name: 'API health',
          alertChannelSubscriptions: [{ id: 5, alertChannelId: 99, checkId: 'a1', activated: true }],
        },
        redactions: [],
      }
      const relation: DiffEntry = {
        type: 'alert-channel-subscription',
        logicalId: 'unmanaged:5',
        physicalId: 5,
        action: 'DELETE',
        origin: 'unmanaged',
        foldedInto: { type: 'check', logicalId: 'api-health' },
      }
      const diff = [...unchangedEntries, relation, check]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).toBe([
        '  ~ ApiCheck  api-health  src/api-health.check.ts',
        '    2 unchanged',
        '',
        '1 to update',
        '  - live in Checkly   replaced or removed by this deploy',
        '  + in your code      added or changed by this deploy',
        '',
        '~ ApiCheck api-health  src/api-health.check.ts',
        '  -   alertChannels: [AlertChannel.fromId(99)],',
        '',
        '1 to update, 2 unchanged',
        '',
      ].join('\n'))
      expect(vi.mocked(renderResourceDiff).mock.lastCall?.[0]).toMatchObject({ entry: check })

      // Without the deployed state there is no diff, and the relation keeps
      // its row under the check's update row.
      const bare = { ...check, before: undefined }
      const withoutState = [...unchangedEntries, relation, bare]
      const listed = uncoloured(formatPreview({
        diff: withoutState, project, rendering: { plan: withoutState, local },
      }))
      expect(listed).toContain('  ~ ApiCheck                    api-health   src/api-health.check.ts\n'
        + '  - alert-channel-subscription  unmanaged:5  alert channel subscription on Check api-health')
      expect(listed).not.toContain('resource to update')
      expect(listed).toContain('\n1 to update, 2 unchanged\n')
    })

    it('keeps the row of a pruned relation the diff of its check does not show', () => {
      const { local } = withExports()
      vi.mocked(renderResourceDiff).mockReturnValue([{ kind: 'remove', text: '  alertChannels: [AlertChannel.fromId(99)],' }])
      const relation = (id: number): DiffEntry => ({
        type: 'alert-channel-subscription',
        logicalId: `unmanaged:${id}`,
        physicalId: id,
        action: 'DELETE',
        origin: 'unmanaged',
        foldedInto: { type: 'check', logicalId: 'api-health' },
      })
      // An update of its own, and two pruned subscriptions: one the deployed
      // side renders, and one switched off, which it never does.
      const check: DiffEntry = {
        ...updateEntry,
        changes: [...updateEntry.changes!, subscription(1, { $id: 99 }), subscription(2, { $id: 98 }, false)],
        before: {
          ...updateEntry.before as object,
          alertChannelSubscriptions: [
            { id: 5, alertChannelId: 99, checkId: 'a1', activated: true },
            { id: 6, alertChannelId: 98, checkId: 'a1', activated: false },
          ],
        },
      }
      const diff = [...unchangedEntries, relation(5), relation(6), check]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).not.toContain('unmanaged:5')
      expect(text).toContain('  - alert-channel-subscription  unmanaged:6  alert channel subscription on Check api-health')
      expect(text).toContain('\n1 to update, 2 unchanged')

      // A check whose only change they are, with a diff that removes
      // nothing, is still an update; the relation keeps its row.
      vi.mocked(renderResourceDiff).mockReturnValue([{ kind: 'note', text: 'alertChannels/k1: changed' }])
      const only: DiffEntry = { ...check, action: 'UNCHANGED', changes: [subscription(1, { $id: 99 })] }
      const quiet = [...unchangedEntries, relation(5), only]
      const listed = uncoloured(formatPreview({
        diff: quiet, project, rendering: { plan: quiet, local },
      }))
      expect(listed).toContain('  ~ ApiCheck                    api-health   src/api-health.check.ts\n'
        + '  - alert-channel-subscription  unmanaged:5  alert channel subscription on Check api-health')
      expect(listed).toContain('\n1 to update, 2 unchanged\n')
    })

    it('shows them in a diff of the check that keeps them, with only what the diff cannot show under the row', () => {
      const { local } = withExports()
      vi.mocked(renderResourceDiff).mockReturnValue([
        { kind: 'hunk', text: '' },
        { kind: 'context', text: '  group: grp,' },
        { kind: 'kept', text: '  alertChannels: [' },
        { kind: 'kept', text: '    AlertChannel.fromId(99), // On-call Slack' },
        { kind: 'kept', text: '  ],' },
        { kind: 'add', text: '  privateLocations: [AlertChannel.fromId(97)],' },
      ])
      const check: DiffEntry = {
        type: 'check',
        logicalId: 'api-health',
        physicalId: 'a1',
        action: 'UNCHANGED',
        sourceFile: 'src/api-health.check.ts',
        changes: [subscription(1, { $id: 99 }), subscription(2, { $id: 98 }, false), subscription(3, { $id: 97 })],
        before: { id: 'a1', checkType: 'API', name: 'API health' },
        redactions: [],
      }
      const diff = [...unchangedEntries, check]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).toBe([
        '  ! ApiCheck  api-health  src/api-health.check.ts  keeps alert channel subscriptions added in Checkly',
        // Switched off, no diff shows it; and the diff shows the last as added.
        '      ! alertChannels: AlertChannel.fromId(98) (switched off)',
        '      ! alertChannels: AlertChannel.fromId(97)',
        '',
        '1 keeps alert channel subscriptions added in Checkly',
        '  - live in Checkly   replaced or removed by this deploy',
        '  + in your code      added or changed by this deploy',
        '  ! in Checkly only   not in your code, kept by this deploy',
        '',
        '! ApiCheck api-health  src/api-health.check.ts',
        '      group: grp,',
        '  !   alertChannels: [',
        '  !     AlertChannel.fromId(99), // On-call Slack',
        '  !   ],',
        '  +   privateLocations: [AlertChannel.fromId(97)],',
        '',
        // After the diffs, which show what it is about.
        'The alert channel subscriptions marked ! exist in Checkly only. Deploys keep them: '
        + '`npx checkly pull` adds them to your code, or pass --prune-unmanaged-relations to delete them.',
        '',
        'No changes. The other 2 resources match your code.',
        '',
      ].join('\n'))

      // Under an update, the diff takes the place of the `! ` lines, and the hint stays.
      const mixed: DiffEntry = { ...updateEntry, changes: [...updateEntry.changes!, subscription(1, { $id: 99 })] }
      const updating = [...unchangedEntries, mixed]
      const updated = uncoloured(formatPreview({ diff: updating, project, rendering: { plan: updating, local } }))
      expect(updated).toContain('  ~ ApiCheck  api-health  src/api-health.check.ts\n    2 unchanged\n')
      expect(updated).toContain('Deploys keep them:')
      expect(updated).toContain('  !     AlertChannel.fromId(99), // On-call Slack')
      // One resource, counted once: as the update it is, which keeps them.
      expect(updated).toContain('\n1 to update\n')
      expect(updated).toContain('1 to update, 2 unchanged')
    })

    it('prints one legend for all the diffs, above the first', () => {
      const { local } = withExports()
      vi.mocked(renderResourceDiff).mockImplementation(({ entry }) => entry.logicalId === 'signup'
        ? [{ kind: 'kept', text: '    AlertChannel.fromId(99),' }]
        : [{ kind: 'remove', text: '  muted: false,' }, { kind: 'add', text: '  muted: true,' }])
      const keeping: DiffEntry = {
        type: 'check',
        logicalId: 'signup',
        physicalId: 's1',
        action: 'UNCHANGED',
        changes: [subscription(1, { $id: 99 })],
        before: { id: 's1', checkType: 'API', name: 'Signup' },
        redactions: [],
      }
      const diff = [...unchangedEntries, updateEntry, keeping]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).toContain([
        '1 to update, 1 keeps alert channel subscriptions added in Checkly',
        '  - live in Checkly   replaced or removed by this deploy',
        '  + in your code      added or changed by this deploy',
        '  ! in Checkly only   not in your code, kept by this deploy',
        '',
        '~ ApiCheck api-health  src/api-health.check.ts',
      ].join('\n'))
      expect(text.split('live in Checkly')).toHaveLength(2)
      // Listed only for what the deploy keeps, the check is no update: marked as its `!` row is.
      expect(text).toMatch(/^! ApiCheck signup {2}src\/signup.check.ts$/m)
    })

    it('says above the diffs what they hold, naming only the kinds of relation present', () => {
      const { local } = withExports()
      vi.mocked(renderResourceDiff).mockReturnValue([{ kind: 'kept', text: '    PrivateLocation.fromId(\'pl-elsewhere\'),' }])
      const keeping = (logicalId: string, physicalId: string): DiffEntry => ({
        type: 'check',
        logicalId,
        physicalId,
        action: 'UNCHANGED',
        changes: [assignment(1, { $id: 'pl-elsewhere' })],
        before: { id: physicalId, checkType: 'API', name: logicalId },
        redactions: [],
      })
      const diff = [unchangedEntries[0], keeping('api-health', 'a1'), keeping('signup', 's1')]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).toContain('\n2 keep private location assignments added in Checkly\n')
      expect(text).toContain('  ! ApiCheck  signup      src/signup.check.ts  keeps private location assignments added in Checkly')
      expect(text).toContain('The private location assignments marked ! exist in Checkly only.')

      const done = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local }, done: true }))
      expect(done).toContain('\n2 kept private location assignments added in Checkly\n')
    })

    it('names the kind of the kept rows a diff shows when the plan does not report them', () => {
      const { local } = withExports()
      vi.mocked(renderResourceDiff).mockReturnValue([
        { kind: 'add', text: '    onCall,' },
        { kind: 'kept', text: '    AlertChannel.fromId(99),' },
      ])
      // The deployed subscription the code does not declare, which the plan
      // holds back while another of the check's relations cannot be named yet.
      const check: DiffEntry = {
        ...updateEntry,
        before: {
          ...updateEntry.before as object,
          alertChannelSubscriptions: [{ id: 5, alertChannelId: 99, checkId: 'a1', activated: true }],
        },
      }
      const diff = [...unchangedEntries, check]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).toContain('\n1 to update\n')
      expect(text).toContain('The alert channel subscriptions marked ! exist in Checkly only.')
    })

    it('counts updates that keep them as updates, whether or not each keeps some', () => {
      const { local } = withExports()
      vi.mocked(renderResourceDiff).mockImplementation(({ entry }) => entry.logicalId === 'signup'
        ? [{ kind: 'remove', text: '  muted: false,' }, { kind: 'add', text: '  muted: true,' }]
        : [{ kind: 'add', text: '  muted: true,' }, { kind: 'kept', text: '    AlertChannel.fromId(99),' }])
      const keeping: DiffEntry = { ...updateEntry, changes: [...updateEntry.changes!, subscription(1, { $id: 99 })] }
      const other: DiffEntry = { ...updateEntry, logicalId: 'signup', physicalId: 's1' }
      const diff = [unchangedEntries[0], keeping, other]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).toContain('\n2 to update\n')
      expect(text).not.toContain('keeping')
      const done = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local }, done: true }))
      expect(done).toContain('\n2 updated\n')
    })

    it('counts the check that loses pruned relations as an update, once', () => {
      const relation = (type: string, id: number): DiffEntry => ({
        type,
        logicalId: `unmanaged:${id}`,
        physicalId: id,
        action: 'DELETE',
        origin: 'unmanaged',
        foldedInto: { type: 'check', logicalId: 'api-health' },
      })
      scenario()
      // The check's own entry reports nothing: what changes is its relations.
      const owner: DiffEntry = { type: 'check', logicalId: 'api-health', physicalId: 'c1', action: 'UNCHANGED' }
      const diff = [
        owner,
        relation('alert-channel-subscription', 1),
        relation('private-location-check-assignment', 2),
        relation('private-location-check-assignment', 3),
      ]
      const text = uncoloured(formatPreview({ diff, project }))
      expect(text).toMatch(/^ {2}~ ApiCheck +api-health/m)
      expect(text).toContain(
        '  - private-location-check-assignment  unmanaged:2  private location assignment on Check api-health',
      )
      expect(text).toContain('\n1 to update, 0 unchanged')
    })

    it('names none of them, and gives no hint, when the deploy prunes them', () => {
      const { local } = withExports()
      const mixed: DiffEntry = { ...updateEntry, changes: [...updateEntry.changes!, subscription(1, { $id: 99 })] }
      const relation: DiffEntry = {
        type: 'alert-channel-subscription',
        logicalId: 'unmanaged:5',
        physicalId: 5,
        action: 'DELETE',
        origin: 'unmanaged',
        foldedInto: { type: 'check', logicalId: 'api-health' },
      }
      const diff = [...unchangedEntries, relation, mixed]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).toContain('  - alert-channel-subscription  unmanaged:5  alert channel subscription on Check api-health '
        + 'not managed by this project, deleted by --prune-unmanaged-relations\n    2 unchanged')
      expect(text).not.toContain('alertChannels:')
      expect(text).not.toContain('Deploys keep them')
    })

    describe('a private location the code does not declare', () => {
      /** The pruned entry of the check's assignment `id`, as Checkly reports one it removes. */
      const prunedAssignment = (id: string): DiffEntry => ({
        type: 'private-location-check-assignment',
        logicalId: `unmanaged:${id}`,
        physicalId: id,
        action: 'DELETE',
        origin: 'unmanaged',
        foldedInto: { type: 'check', logicalId: 'api-health' },
      })
      const prunedSubscription: DiffEntry = {
        type: 'alert-channel-subscription',
        logicalId: 'unmanaged:5',
        physicalId: 5,
        action: 'DELETE',
        origin: 'unmanaged',
        foldedInto: { type: 'check', logicalId: 'api-health' },
      }
      /** The check, unchanged but for the private location `pl-basement` and, with `channel`, alert channel 99. */
      const owner = (channel = false): DiffEntry => ({
        type: 'check',
        logicalId: 'api-health',
        physicalId: 'a1',
        action: 'UNCHANGED',
        changes: [
          ...channel ? [subscription(1, { $id: 99 })] : [],
          assignment(2, { $id: 'pl-basement' }),
        ],
      })

      it('lists it as removed without --prune-unmanaged-relations, with no `!` row and no hint', () => {
        scenario()
        const diff = [...unchangedEntries, owner(), prunedAssignment('pa1')]
        const text = uncoloured(formatPreview({ diff, project }))
        expect(text).toBe([
          '  ~ ApiCheck                           api-health',
          '  - private-location-check-assignment  unmanaged:pa1  private location assignment on Check api-health '
          + 'not in the code, removed by this deploy',
          '    2 unchanged',
          '',
          '1 to update, 2 unchanged',
          '',
        ].join('\n'))
      })

      it('is kept, as before, when the plan does not prune it', () => {
        // An API that does not remove private locations on its own.
        scenario()
        const text = uncoloured(formatPreview({ diff: [...unchangedEntries, owner()], project }))
        expect(text).toContain([
          '  ! ApiCheck  api-health  keeps private location assignments added in Checkly',
          '      ! privateLocations: PrivateLocation.fromId(\'pl-basement\')',
          '',
          'The private location assignments marked ! exist in Checkly only. Deploys keep them: '
          + '`npx checkly pull` adds them to your code.',
        ].join('\n'))
        expect(text).not.toContain('--prune-unmanaged-relations')
      })

      it('is removed while an alert channel subscription on the same check is kept', () => {
        scenario()
        const diff = [...unchangedEntries, owner(true), prunedAssignment('pa1')]
        const text = uncoloured(formatPreview({ diff, project }))
        expect(text).toBe([
          '  ~ ApiCheck                           api-health',
          '      ! alertChannels: AlertChannel.fromId(99)',
          '  - private-location-check-assignment  unmanaged:pa1  private location assignment on Check api-health '
          + 'not in the code, removed by this deploy',
          '    2 unchanged',
          '',
          'The alert channel subscriptions marked ! exist in Checkly only. Deploys keep them: '
          + '`npx checkly pull` adds them to your code, or pass --prune-unmanaged-relations to delete them.',
          '',
          '1 to update, 2 unchanged',
          '',
        ].join('\n'))
      })

      it('is removed with the subscriptions --prune-unmanaged-relations deletes, each in its own words', () => {
        scenario()
        const diff = [...unchangedEntries, owner(true), prunedAssignment('pa1'), prunedSubscription]
        const text = uncoloured(formatPreview({ diff, project }))
        expect(text).toContain('  - alert-channel-subscription         unmanaged:5    alert channel subscription on '
          + 'Check api-health not managed by this project, deleted by --prune-unmanaged-relations\n')
        expect(text).toContain('  - private-location-check-assignment  unmanaged:pa1  private location assignment on '
          + 'Check api-health not in the code, removed by this deploy\n')
        expect(text).not.toContain('! ')
        expect(text).toMatch(/^ {2}~ ApiCheck +api-health$/m)
        expect(text).toContain('\n1 to update, 2 unchanged')
      })

      it('is listed as removed from a group too', () => {
        scenario()
        const group: DiffEntry = {
          type: 'check-group',
          logicalId: 'grp',
          physicalId: 42,
          action: 'UNCHANGED',
          changes: [assignment(1, { $id: 'pl-basement' })],
        }
        const groupAssignment: DiffEntry = {
          type: 'private-location-group-assignment',
          logicalId: 'unmanaged:ga1',
          physicalId: 'ga1',
          action: 'DELETE',
          origin: 'unmanaged',
          foldedInto: { type: 'check-group', logicalId: 'grp' },
        }
        const text = uncoloured(formatPreview({ diff: [group, groupAssignment, unchangedEntries[1]], project }))
        expect(text).toBe([
          '  ~ CheckGroupV2                       grp',
          '  - private-location-group-assignment  unmanaged:ga1  private location assignment on CheckGroup grp '
          + 'not in the code, removed by this deploy',
          '    1 unchanged',
          '',
          '1 to update, 1 unchanged',
          '',
        ].join('\n'))
      })

      it('lists a check that loses a location and keeps a subscription once, with one diff', () => {
        const { local } = withExports()
        vi.mocked(renderResourceDiff).mockReturnValue([
          { kind: 'kept', text: '  alertChannels: [AlertChannel.fromId(99)],' },
          { kind: 'remove', text: '  privateLocations: [PrivateLocation.fromId(\'pl-basement\')],' },
        ])
        const check: DiffEntry = {
          ...owner(true),
          sourceFile: 'src/api-health.check.ts',
          before: {
            id: 'a1',
            checkType: 'API',
            name: 'API health',
            alertChannelSubscriptions: [{ id: 5, alertChannelId: 99, checkId: 'a1', activated: true }],
            privateLocationAssignments: [{ id: 'pa1', privateLocationId: 'pl-basement', checkId: 'a1' }],
          },
          redactions: [],
        }
        const diff = [...unchangedEntries, prunedAssignment('pa1'), check]
        const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
        expect(text).toBe([
          '  ~ ApiCheck  api-health  src/api-health.check.ts',
          '    2 unchanged',
          '',
          '1 to update',
          '  - live in Checkly   replaced or removed by this deploy',
          '  + in your code      added or changed by this deploy',
          '  ! in Checkly only   not in your code, kept by this deploy',
          '',
          '~ ApiCheck api-health  src/api-health.check.ts',
          '  !   alertChannels: [AlertChannel.fromId(99)],',
          '  -   privateLocations: [PrivateLocation.fromId(\'pl-basement\')],',
          '',
          'The alert channel subscriptions marked ! exist in Checkly only. Deploys keep them: '
          + '`npx checkly pull` adds them to your code, or pass --prune-unmanaged-relations to delete them.',
          '',
          '1 to update, 2 unchanged',
          '',
        ].join('\n'))
        expect(renderPreview({ diff, project, rendering: { plan: diff, local } }).keptKinds)
          .toBe('alert channel subscriptions')
      })

      it('counts a check that loses both kinds above the diffs as one update', () => {
        const { local } = withExports()
        vi.mocked(renderResourceDiff).mockReturnValue([{ kind: 'remove', text: '  privateLocations: [],' }])
        const check: DiffEntry = {
          ...owner(true),
          before: { id: 'a1', checkType: 'API', name: 'API health' },
          redactions: [],
        }
        const diff = [...unchangedEntries, prunedAssignment('pa1'), prunedSubscription, check]
        const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
        expect(text).toContain('\n1 to update\n')
        expect(text).toContain('\n1 to update, 2 unchanged\n')
      })

      it('shows in the diff of the check that loses it, said to be not in the code', () => {
        const { local } = withExports()
        vi.mocked(renderResourceDiff).mockReturnValue([{ kind: 'remove', text: '  privateLocations: [PrivateLocation.fromId(\'pl-basement\')],' }])
        const check: DiffEntry = {
          ...owner(),
          sourceFile: 'src/api-health.check.ts',
          before: {
            id: 'a1',
            checkType: 'API',
            name: 'API health',
            privateLocationAssignments: [{ id: 'pa1', privateLocationId: 'pl-basement', checkId: 'a1' }],
          },
          redactions: [],
        }
        const diff = [...unchangedEntries, prunedAssignment('pa1'), check]
        const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
        expect(text).toContain([
          '1 to update',
          '  - live in Checkly   replaced or removed by this deploy',
          '  + in your code      added or changed by this deploy',
          '',
          '~ ApiCheck api-health  src/api-health.check.ts',
          '  -   privateLocations: [PrivateLocation.fromId(\'pl-basement\')],',
        ].join('\n'))
        expect(text).not.toContain('unmanaged:pa1')
        expect(text).toContain('1 to update, 2 unchanged')
        // After the deploy, the same.
        const done = uncoloured(formatPreview({ done: true, diff, project, rendering: { plan: diff, local } }))
        expect(done).toContain('\n1 updated\n')
        expect(done).toContain('\n1 updated, 2 unchanged\n')
      })
    })
  })

  it('says in one sentence that a plan has nothing to apply, with no overview, totals or token', () => {
    const { local } = scenario()
    const diff: DiffEntry[] = [
      ...unchangedEntries,
      { type: 'check', logicalId: 'api-health', physicalId: 'a1', action: 'UNCHANGED' },
      { type: 'check', logicalId: 'signup', physicalId: 'a2', action: 'UNCHANGED' },
      // A relation the project manages is part of its check, not a resource to count.
      { type: 'alert-channel-subscription', logicalId: 'api-health#email', physicalId: 9, action: 'UNCHANGED' },
    ]
    const text = uncoloured(formatPreview({
      heading: { title: 'Deploy preview', projectName: 'Website', accountName: 'Acme' },
      diff,
      project,
      rendering: { plan: diff, local },
      planToken: 'v1.token',
    }))
    expect(text).toBe('No changes. All 4 resources in account "Acme" match your code.\n')
  })

  it('keeps the rows that announce no write above that sentence', () => {
    scenario({ testOnly: true })
    const text = uncoloured(formatPreview({
      heading: { title: 'Deploy preview', projectName: 'Website', accountName: 'Acme' },
      diff: unchangedEntries,
      project,
    }))
    expect(text).toBe([
      'Deploy preview · Website → account Acme',
      '',
      '  · ApiCheck  smoke  skipped (testOnly)',
      '',
      'No changes. All 2 resources in account "Acme" match your code.',
      '',
    ].join('\n'))
  })

  it('still reports a finished deploy that wrote nothing with its totals', () => {
    scenario()
    const text = uncoloured(formatPreview({ done: true, diff: unchangedEntries, project }))
    expect(text).toContain('    2 unchanged')
    expect(text).not.toContain('No changes.')
  })

  it('counts a change to a resource this CLI version cannot render as a change', () => {
    scenario()
    const text = uncoloured(formatPreview({
      diff: [...unchangedEntries, { type: 'check', logicalId: 'declared-elsewhere', physicalId: 'z1', action: 'UPDATE' }],
      project,
    }))
    expect(text).not.toContain('No changes.')
    expect(text).toContain('2 unchanged')
  })

  it('prints the construct diff under its resource header, one style per line kind', () => {
    const { local } = scenario()
    const lines: RenderedLine[] = [
      { kind: 'hunk', text: '@@ -1,3 +1,3 @@' },
      { kind: 'context', text: '  name: \'API health\',' },
      { kind: 'remove', text: '  url: \'https://api.example.com/v1/health\',' },
      { kind: 'add', text: '  url: \'https://api.example.com/v2/health\',' },
      { kind: 'hunk', text: '@@ -9,2 +9,2 @@' },
      { kind: 'context', text: '  tags: [],' },
      { kind: 'note', text: '/codeBundle: changed (code bundle)' },
      { kind: 'note', text: '/script:' },
      { kind: 'nested', line: { kind: 'hunk', text: '@@ -1 +1 @@' } },
      { kind: 'nested', line: { kind: 'remove', text: 'console.log(1)' } },
      { kind: 'nested', line: { kind: 'add', text: 'console.log(2)' } },
      { kind: 'reason', text: '(could not render this resource: boom)' },
    ]
    vi.mocked(renderResourceDiff).mockReturnValue(lines)
    const diff = [...unchangedEntries, updateEntry]
    const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
    expect(text).toContain([
      '  - live in Checkly   replaced or removed by this deploy',
      '  + in your code      added or changed by this deploy',
      '',
      '~ ApiCheck api-health  src/api-health.check.ts',
      '      name: \'API health\',',
      '  -   url: \'https://api.example.com/v1/health\',',
      '  +   url: \'https://api.example.com/v2/health\',',
      '    ⋯',
      '      tags: [],',
      '  ~ /codeBundle: changed (code bundle)',
      '  ~ /script:',
      '    - console.log(1)',
      '    + console.log(2)',
      '    (could not render this resource: boom)',
      '',
      '1 to update, 2 unchanged',
    ].join('\n'))
    expect(vi.mocked(renderResourceDiff)).toHaveBeenCalledWith(expect.objectContaining({ entry: updateEntry }))
  })

  it('renders an update with the names the project\'s constructs are exported by', () => {
    const { local } = scenario()
    Session.constructExports.push(
      { type: 'alert-channel', logicalId: 'email', filePath: 'src/alerts.check.ts', exportName: 'onCall' },
    )
    const diff = [...unchangedEntries, updateEntry]
    formatPreview({ diff, project, rendering: { plan: diff, local } })
    const [{ variableNames }] = vi.mocked(renderResourceDiff).mock.lastCall ?? []
    expect([...variableNames ?? []]).toEqual([['alert-channel:email', 'onCall']])
  })

  describe('what the resource\'s source file tells the renderer', () => {
    let directory: string

    beforeEach(() => {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'preview-output-'))
    })

    afterEach(() => {
      fs.rmSync(directory, { recursive: true, force: true })
    })

    it('passes the properties the construct\'s declaration spells out', () => {
      const { local } = scenario()
      const filePath = path.join(directory, 'api-health.check.ts')
      fs.writeFileSync(filePath, `import { ApiCheck, RetryStrategyBuilder } from 'checkly/constructs'
new ApiCheck('api-health', {
  name: 'API health',
  muted: false,
  request: { url: 'https://api.example.com/v2/health', method: 'GET' },
  retryStrategy: RetryStrategyBuilder.linearStrategy({ baseBackoffSeconds: 60 }),
})
`)
      project.data.check['api-health'].checkFileAbsolutePath = filePath
      const diff = [...unchangedEntries, updateEntry]
      formatPreview({ diff, project, rendering: { plan: diff, local } })
      const [{ spelledOut }] = vi.mocked(renderResourceDiff).mock.lastCall ?? []
      expect([...spelledOut ?? []]).toEqual([
        'name', 'muted', 'request', 'request.url', 'request.method', 'retryStrategy', 'retryStrategy.baseBackoffSeconds',
      ])
    })

    const API_HEALTH = `new ApiCheck('api-health', {
  name: 'API health',
  request: { url: 'https://api.example.com/v2/health', method: 'GET' },
})`

    it.each([
      ['an exported variable', `export const apiHealth = ${API_HEALTH}`, 'export const apiHealth = '],
      ['a variable', `const apiHealth = ${API_HEALTH}`, 'const apiHealth = '],
      ['a let', `let apiHealth = ${API_HEALTH}`, 'let apiHealth = '],
      ['an exported let', `export let apiHealth = ${API_HEALTH}`, 'export let apiHealth = '],
      ['a typed variable', `export const apiHealth: ApiCheck = ${API_HEALTH}`, 'export const apiHealth: ApiCheck = '],
      ['a declaration split over lines', `export const apiHealth =\n  ${API_HEALTH}`, 'export const apiHealth = '],
      ['one of several variables', `const other = 1, apiHealth = ${API_HEALTH}`, 'const apiHealth = '],
      ['the default export', `export default ${API_HEALTH}`, 'export default '],
      ['a wrapped call', `export const apiHealth = ${API_HEALTH} as ApiCheck`, ''],
      ['a declaration with a line comment before the call', `export const apiHealth = // the API\n  ${API_HEALTH}`, ''],
      ['a declaration with a block comment', `export const /* the API */ apiHealth = ${API_HEALTH}`, ''],
      ['a parenthesised call', `export const apiHealth = (${API_HEALTH})`, ''],
      ['a parenthesised default export', `export default (${API_HEALTH})`, ''],
      // Exported separately, the variable reads as the file declares it.
      ['a variable exported by a list', `const apiHealth = ${API_HEALTH}\nexport { apiHealth as health }`, 'const apiHealth = '],
      ['a bare call', API_HEALTH, ''],
      ['an array element', `export const checks = [${API_HEALTH}]`, ''],
      ['a call in a function', `function make () {\n  return ${API_HEALTH}\n}\nmake()`, ''],
    ])('passes how the code declares a construct made by %s', (_case, code, declaredAs) => {
      const { local } = scenario()
      const filePath = path.join(directory, 'api-health.check.ts')
      fs.writeFileSync(filePath, `import { ApiCheck } from 'checkly/constructs'\n${code}\n`)
      project.data.check['api-health'].checkFileAbsolutePath = filePath
      const diff = [...unchangedEntries, updateEntry]
      formatPreview({ diff, project, rendering: { plan: diff, local } })
      const [input] = vi.mocked(renderResourceDiff).mock.lastCall ?? []
      expect(input?.declaredAs).toBe(declaredAs)
    })

    it.each([
      ['makes it with a logical id that is not a literal', `const id = 'api-health'\n${API_HEALTH.replace('\'api-health\'', 'id')}`],
      ['does not make it', ''],
      ['makes it twice', `${API_HEALTH}\n${API_HEALTH}`],
      ['makes it through a namespace', `import * as constructs from 'checkly/constructs'\nexport const apiHealth = ${API_HEALTH.replace('new ApiCheck', 'new constructs.ApiCheck')}`],
    ])('passes no declaration for a construct whose file %s', (_case, code) => {
      const { local } = scenario()
      const filePath = path.join(directory, 'api-health.check.ts')
      fs.writeFileSync(filePath, `import { ApiCheck } from 'checkly/constructs'\n${code}\n`)
      project.data.check['api-health'].checkFileAbsolutePath = filePath
      const diff = [...unchangedEntries, updateEntry]
      formatPreview({ diff, project, rendering: { plan: diff, local } })
      const [input] = vi.mocked(renderResourceDiff).mock.lastCall ?? []
      expect(input?.declaredAs).toBeUndefined()
    })

    it('passes nothing for a construct whose declaration cannot be read', () => {
      const { local } = scenario()
      project.data.check['api-health'].checkFileAbsolutePath = path.join(directory, 'missing.ts')
      const diff = [...unchangedEntries, updateEntry]
      formatPreview({ diff, project, rendering: { plan: diff, local } })
      const [{ spelledOut, declaredAs }] = vi.mocked(renderResourceDiff).mock.lastCall ?? []
      expect(spelledOut).toBeUndefined()
      expect(declaredAs).toBeUndefined()
    })
  })

  it('prints no diff block for an update with nothing to render', () => {
    const { local } = scenario()
    const diff = [...unchangedEntries, updateEntry]
    const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
    expect(text).not.toContain('~ ApiCheck api-health  ')
    expect(text).toContain('  ~ ApiCheck  api-health  src/api-health.check.ts\n    2 unchanged\n\n1 to update, 2 unchanged')
  })

  it('reads as what happened once the plan was carried out', () => {
    scenario()
    const text = uncoloured(formatPreview({
      diff: [
        { type: 'check', logicalId: 'signup', action: 'CREATE' },
        { type: 'check', logicalId: 'api-health', physicalId: 'a1', action: 'UPDATE' },
        { type: 'check', logicalId: 'legacy-login', physicalId: 'c9', action: 'DELETE' },
      ],
      project,
      done: true,
    }))
    expect(text).toContain('\n1 created, 1 updated, 1 deleted, 0 unchanged\n')
  })

  it('labels the sides of a diff in the past tense once the plan was carried out', () => {
    const { local } = scenario()
    vi.mocked(renderResourceDiff).mockReturnValue([{ kind: 'add', text: '  muted: true,' }])
    const diff = [...unchangedEntries, updateEntry]
    const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local }, done: true }))
    expect(text).toContain([
      '  - was live in Checkly   replaced or removed by the deploy',
      '  + now live in Checkly   added or changed by the deploy',
      '',
      '~ ApiCheck api-health  src/api-health.check.ts',
      '  +   muted: true,',
    ].join('\n'))
  })

  /**
   * References: resources the project points at by id (`fromId()`), sent
   * with `member: false`. Checkly flags their entries `member: false`; adding
   * one adds the project's reference, removing one drops it and leaves the
   * resource in Checkly.
   */
  describe('references', () => {
    const LOCATION = '7f1c0c1e-5c4d-4b0a-9f2e-0123456789ab'
    const auxiliary = [
      { type: 'alert-channel', physicalId: 5, payload: { id: 5, name: 'Email to on-call@example.com' } },
      { type: 'alert-channel', physicalId: 4625, payload: { id: 4625, name: 'Email to throwaway@example.com' } },
      { type: 'private-location', physicalId: LOCATION, payload: { id: LOCATION, name: 'Basement', slugName: 'basement' } },
    ]
    const removed: DiffEntry = {
      type: 'alert-channel', logicalId: 'alert-channel-5', physicalId: 5, action: 'DELETE', member: false,
      sourceFile: 'src/api-health.check.ts',
    }

    it('names an added and a removed alert channel reference by fromId() and the name Checkly gives the channel', () => {
      const { local } = scenario()
      AlertChannel.fromId(4625)
      const diff: DiffEntry[] = [
        ...unchangedEntries,
        updateEntry,
        { type: 'check', logicalId: 'signup', physicalId: 'a2', action: 'UNCHANGED' },
        { type: 'alert-channel', logicalId: 'alert-channel-4625', physicalId: 4625, action: 'CREATE', member: false },
        removed,
      ]
      const text = uncoloured(formatPreview({
        diff,
        project,
        rendering: {
          plan: diff,
          local: [...local, {
            type: 'alert-channel', logicalId: 'alert-channel-4625', member: false, payload: null,
            sourceFile: 'src/api-health.check.ts',
          }],
          auxiliary,
        },
      }))
      expect(text).toBe([
        '  + AlertChannelRef  fromId(4625)  → Email to throwaway@example.com  src/api-health.check.ts',
        '  ~ ApiCheck         api-health                                      src/api-health.check.ts',
        '  - AlertChannelRef  fromId(5)     → Email to on-call@example.com    '
        + 'reference removed, the alert channel stays in Checkly',
        '    3 unchanged',
        '',
        '1 to create, 1 to update, 1 reference to remove, 3 unchanged',
        '',
      ].join('\n'))
    })

    it('leaves out the arrow when Checkly names no resource', () => {
      scenario()
      const text = uncoloured(formatPreview({ diff: [...unchangedEntries, removed], project }))
      expect(text).toContain('  - AlertChannelRef  fromId(5)  reference removed, the alert channel stays in Checkly\n')
    })

    it('recognises an added reference by its construct from an API that does not flag it', () => {
      const { local } = scenario()
      AlertChannel.fromId(4625)
      const diff: DiffEntry[] = [
        ...unchangedEntries,
        { type: 'alert-channel', logicalId: 'alert-channel-4625', physicalId: 4625, action: 'CREATE' },
      ]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local, auxiliary } }))
      expect(text).toContain('  + AlertChannelRef  fromId(4625)  → Email to throwaway@example.com\n')
    })

    it('keeps the logical id of a reference constructed with one of its own', () => {
      scenario()
      new AlertChannelRef('primary', 4625)
      const diff: DiffEntry[] = [
        ...unchangedEntries,
        { type: 'alert-channel', logicalId: 'primary', physicalId: 4625, action: 'CREATE', member: false },
      ]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local: [], auxiliary } }))
      expect(text).toContain('  + AlertChannelRef  primary  → Email to throwaway@example.com\n')
    })

    const locationReference: DiffEntry = {
      type: 'private-location', logicalId: `private-location-${LOCATION}`, physicalId: LOCATION, action: 'DELETE',
      member: false,
    }

    it('names a private location reference by its slug, quoted, and its name', () => {
      scenario()
      const diff: DiffEntry[] = [...unchangedEntries, locationReference]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local: [], auxiliary } }))
      expect(text).toContain('  - PrivateLocationRef  \'basement\'  → Basement  '
        + 'reference removed, the private location stays in Checkly\n')
    })

    it('dims the quotes around a private location reference\'s slug as it dims fromId()', () => {
      const level = chalk.level
      chalk.level = 1
      try {
        scenario()
        const diff: DiffEntry[] = [...unchangedEntries, locationReference, removed]
        const text = formatPreview({ diff, project, rendering: { plan: diff, local: [], auxiliary } })
        expect(text).toContain(`${chalk.dim('\'')}${chalk.bold('basement')}${chalk.dim('\'')}`)
        expect(text).toContain(`${chalk.dim('fromId(')}${chalk.bold('5')}${chalk.dim(')')}`)
      } finally {
        chalk.level = level
      }
    })

    it('shortens the id of a private location reference without a slug', () => {
      scenario()
      const unslugged = [{ type: 'private-location', physicalId: LOCATION, payload: { id: LOCATION, name: 'Basement' } }]
      const diff: DiffEntry[] = [...unchangedEntries, locationReference]
      const text = uncoloured(formatPreview({
        diff, project, rendering: { plan: diff, local: [], auxiliary: unslugged },
      }))
      expect(text).toContain('  - PrivateLocationRef  fromId(\'7f1c0c1e…\')  → Basement  '
        + 'reference removed, the private location stays in Checkly\n')
    })

    it('names an alert channel reference whose id fromId() cannot take by its logical id', () => {
      scenario()
      const diff: DiffEntry[] = [
        ...unchangedEntries,
        { type: 'alert-channel', logicalId: 'alert-channel-abc', physicalId: 'abc', action: 'DELETE', member: false },
      ]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local: [], auxiliary } }))
      expect(text).toContain('  - AlertChannelRef  alert-channel-abc  '
        + 'reference removed, the alert channel stays in Checkly\n')
      expect(text).not.toContain('fromId(')
    })

    it('lists a reference removed under --preserve-resources as removed, not as kept in the account', () => {
      scenario()
      const text = uncoloured(formatPreview({
        diff: [...unchangedEntries, { ...removed, action: 'DETACH' }],
        project,
        done: true,
      }))
      expect(text).toContain('  - AlertChannelRef  fromId(5)  reference removed, the alert channel stays in Checkly\n')
      expect(text).toContain('1 reference removed, 2 unchanged')
      expect(text).not.toContain('kept in your account')
    })

    it('names a removed reference of another type by its logical id', () => {
      scenario()
      const text = uncoloured(formatPreview({
        diff: [
          ...unchangedEntries,
          { type: 'check-group', logicalId: 'shared-group', physicalId: 12, action: 'DELETE', member: false },
        ],
        project,
      }))
      expect(text).toContain('  - CheckGroupRef  shared-group  reference removed, the check group stays in Checkly\n')
      expect(text).not.toContain('permanently deleted')
    })

    it('lists a plan whose only change is a removed reference as a change', () => {
      scenario()
      const text = uncoloured(formatPreview({ diff: [...unchangedEntries, removed], project }))
      expect(text).not.toContain('No changes.')
      expect(text).not.toContain('No checks were detected')
      expect(text).toContain('1 reference to remove, 2 unchanged')
    })

    it('lists a removed reference in a project with nothing else in it', () => {
      const text = uncoloured(formatPreview({ diff: [removed, { ...removed, logicalId: 'alert-channel-6', physicalId: 6 }], project }))
      expect(text).not.toContain('No checks were detected')
      expect(text).toContain('2 references to remove, 0 unchanged')
    })
  })

  it('says so when the plan is empty', () => {
    expect(formatPreview({ diff: [], project })).toContain('No checks were detected')
  })

  /**
   * Resources Checkly had no earlier planned deploy to compare with: it
   * compared the code with what is deployed, marks the entry `basis: 'live'`,
   * and the deploy writes each of them whatever that found, to set the
   * baseline for later plans.
   */
  describe('a plan that sets the baseline', () => {
    const baseline: DiffEntry[] = [
      { type: 'check-group', logicalId: 'grp', physicalId: 42, action: 'UPDATE', basis: 'live' },
      { type: 'alert-channel', logicalId: 'email', physicalId: 7, action: 'UPDATE', basis: 'live' },
      { type: 'check', logicalId: 'signup', physicalId: 's1', action: 'UPDATE', basis: 'live' },
      // A relation is part of its check and counts for nothing here.
      {
        type: 'alert-channel-subscription',
        logicalId: 'api-health#email',
        physicalId: 9,
        action: 'UPDATE',
        basis: 'live',
        foldedInto: { type: 'check', logicalId: 'api-health' },
      },
    ]
    const NOTE = (count: number, done = false): string => {
      const one = count === 1
      return `= ${one ? '1 resource' : `${count} resources`} ${done ? 'showed' : one ? 'shows' : 'show'} no difference `
        + `from what ${done ? 'was' : 'is'} live and ${done ? (one ? 'was' : 'were') : (one ? 'is' : 'are')} `
        + 'written once to set the baseline later deploys compare with.'
    }

    it('lists every resource with the baseline marker and counts them apart from the updates', () => {
      const { local } = scenario()
      const diff: DiffEntry[] = [
        ...baseline,
        { type: 'check', logicalId: 'api-health', physicalId: 'a1', action: 'UPDATE', basis: 'live' },
      ]
      const text = uncoloured(formatPreview({
        heading: { title: 'Deploy preview', projectName: 'Website', accountName: 'Acme' },
        diff,
        project,
        rendering: { plan: diff, local },
        planToken: 'v1.token',
      }))
      expect(text).toBe([
        'Deploy preview · Website → account Acme',
        '',
        '  = EmailAlertChannel  email',
        '  = ApiCheck           api-health  src/api-health.check.ts',
        '  = ApiCheck           signup      src/signup.check.ts',
        '  = CheckGroupV2       grp',
        '',
        NOTE(4),
        '',
        '4 to set a baseline, 0 unchanged',
        'Deploy exactly this plan: checkly deploy --plan-token v1.token',
        '',
      ].join('\n'))
      expect(text).not.toContain('No changes.')
    })

    it('lists the baseline rows after the updates, and renders the diff of an update as usual', () => {
      const { local } = scenario()
      vi.mocked(renderResourceDiff).mockReturnValue([
        { kind: 'remove', text: '  name: \'Edited in Checkly\',' },
        { kind: 'add', text: '  name: \'API health\',' },
      ])
      const diff: DiffEntry[] = [...baseline, updateEntry]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).toContain([
        '  ~ ApiCheck           api-health  src/api-health.check.ts',
        '  = EmailAlertChannel  email',
        '  = ApiCheck           signup      src/signup.check.ts',
        '  = CheckGroupV2       grp',
        '',
        NOTE(3),
        '',
        '1 to update',
        '  - live in Checkly   replaced or removed by this deploy',
        '  + in your code      added or changed by this deploy',
        '',
        '~ ApiCheck api-health  src/api-health.check.ts',
        '  -   name: \'Edited in Checkly\',',
        '  +   name: \'API health\',',
      ].join('\n'))
      expect(text).toContain('\n1 to update, 3 to set a baseline, 0 unchanged\n')

      const after = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local }, done: true }))
      expect(after).toContain(`\n${NOTE(3, true)}\n`)
      expect(after).toContain('\n1 updated, 3 set a baseline, 0 unchanged\n')
    })

    it('lists one whose only reported changes are relations the project does not manage as a baseline, next to the warning', () => {
      const { local } = scenario()
      // What the diff of such a resource would show: its relation as removed,
      // which the deploy does not do without --prune-unmanaged-relations.
      vi.mocked(renderResourceDiff).mockReturnValue([{ kind: 'note', text: '/alertChannels/7: {"ref":"ops"} -> (absent) (not managed by this project)' }])
      const diff: DiffEntry[] = [{
        type: 'check',
        logicalId: 'signup',
        physicalId: 's1',
        action: 'UPDATE',
        basis: 'live',
        before: { id: 's1', checkType: 'API', name: 'Signup' },
        changes: [{ path: '/alertChannels/7', origin: 'unmanaged', before: { ref: 'ops' } }],
      }, unchangedEntries[0]]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).toContain('  = ApiCheck  signup  src/signup.check.ts\n')
      expect(text).toContain('  ! ApiCheck  signup  src/signup.check.ts  keeps alert channel subscriptions added in Checkly')
      expect(text).toContain(`\n${NOTE(1)}\n`)
      expect(text).not.toContain('(absent)')
      expect(text).toContain('\n1 to set a baseline, 1 keeps alert channel subscriptions added in Checkly, 1 unchanged\n')
      expect(text).not.toContain('No changes.')
    })

    it('updates, not baselines, a check whose relations --prune-unmanaged-relations deletes', () => {
      const { local } = scenario()
      const diff: DiffEntry[] = [
        {
          type: 'check',
          logicalId: 'signup',
          physicalId: 's1',
          action: 'UPDATE',
          basis: 'live',
          before: { id: 's1', checkType: 'API', name: 'Signup' },
          changes: [{ path: '/alertChannels/7', origin: 'unmanaged', before: { ref: 'ops' } }],
        },
        {
          type: 'alert-channel-subscription',
          logicalId: 'signup#ops',
          physicalId: 7,
          action: 'DELETE',
          origin: 'unmanaged',
          foldedInto: { type: 'check', logicalId: 'signup' },
        },
      ]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).toMatch(/^ {2}~ ApiCheck +signup +src\/signup\.check\.ts$/m)
      expect(text).not.toContain('= ApiCheck')
      expect(text).toMatch(/^ {2}- alert-channel-subscription +signup#ops +alert channel subscription on Check signup/m)
      expect(text).toContain('not managed by this project, deleted by --prune-unmanaged-relations')
      expect(text).not.toContain('!')
      expect(text).toContain('\n1 to update, 0 unchanged\n')
      expect(text).not.toContain('baseline')
    })

    it('speaks in the past tense once the plan was carried out', () => {
      const { local } = scenario()
      const diff = [baseline[0], updateEntry]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local }, done: true }))
      expect(text).toContain([
        '  ~ ApiCheck      api-health  src/api-health.check.ts',
        '  = CheckGroupV2  grp',
        '',
        NOTE(1, true),
        '',
        '1 updated, 1 set a baseline, 0 unchanged',
      ].join('\n'))
      const all = uncoloured(formatPreview({ diff: [baseline[0], unchangedEntries[1]], project, done: true }))
      expect(all).toContain(`\n${NOTE(1, true)}\n`)
    })

    it('says nothing of the kind for a plan compared with an earlier one', () => {
      const { local } = scenario()
      const diff = [...unchangedEntries, updateEntry]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).not.toContain('baseline')
    })
  })

  describe('an update the plan reports without the deployed state', () => {
    it('prints the header and the one-line notice of an update changed by cause alone', () => {
      const { local } = scenario()
      const causeOnly: DiffEntry = {
        ...updateEntry,
        before: undefined,
        changes: [
          { path: '/codeBundle', origin: 'code', cause: 'code bundle' },
          { path: '/playwrightVersion', origin: 'code', cause: 'playwright version' },
        ],
      }
      vi.mocked(renderResourceDiff).mockReturnValue([{ kind: 'note', text: 'changed: code bundle, playwright version' }])
      const diff = [...unchangedEntries, causeOnly]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).toContain('~ ApiCheck api-health  src/api-health.check.ts\n  ~ changed: code bundle, playwright version\n')
      expect(text).not.toContain('live in Checkly')
      expect(vi.mocked(renderResourceDiff)).toHaveBeenCalledWith(expect.objectContaining({ entry: causeOnly }))
    })

    it('keeps an update with a property change to its overview row', () => {
      const { local } = scenario()
      const withoutState: DiffEntry = {
        ...updateEntry,
        before: undefined,
        changes: [...updateEntry.changes!, { path: '/codeBundle', origin: 'code', cause: 'code bundle' }],
      }
      vi.mocked(renderResourceDiff).mockReturnValue([{ kind: 'note', text: '/request/url: changed' }])
      const diff = [...unchangedEntries, withoutState]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).not.toContain('~ ApiCheck api-health  ')
      expect(text).toContain('  ~ ApiCheck  api-health  src/api-health.check.ts\n    2 unchanged\n\n1 to update, 2 unchanged')
      expect(vi.mocked(renderResourceDiff)).not.toHaveBeenCalledWith(expect.objectContaining({ entry: withoutState }))
    })

    it('keeps an update whose only changes are a cause and a secret to its overview row', () => {
      const { local } = scenario()
      const withSecret: DiffEntry = {
        ...updateEntry,
        before: undefined,
        changes: [
          { path: '/codeBundle', origin: 'code', cause: 'code bundle' },
          { path: '/environmentVariables/0/value', origin: 'code', secret: true },
        ],
      }
      const diff = [...unchangedEntries, withSecret]
      const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
      expect(text).not.toContain('~ ApiCheck api-health  ')
      expect(vi.mocked(renderResourceDiff)).not.toHaveBeenCalledWith(expect.objectContaining({ entry: withSecret }))
    })
  })

  it('prints the legend of the two sides only above a diff that has sides', () => {
    const { local } = scenario()
    vi.mocked(renderResourceDiff).mockReturnValue([{ kind: 'note', text: '/codeBundle: changed (code bundle)' }])
    const diff = [...unchangedEntries, updateEntry]
    const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local } }))
    expect(text).toContain('~ ApiCheck api-health  src/api-health.check.ts\n  ~ /codeBundle: changed (code bundle)\n')
    expect(text).not.toContain('live in Checkly')
  })

  it('names a status page the deployed side links by the plan\'s auxiliary entry', async () => {
    const actual = await vi.importActual<typeof import('../render.js')>('../render.js')
    vi.mocked(renderResourceDiff).mockImplementation(actual.renderResourceDiff)
    const V2_PAGE_ID = '55555555-5555-4555-8555-555555555555'
    const SERVICE_ID = '44444444-4444-4444-8444-444444444444'
    const service = StatusPageService.fromId(SERVICE_ID)
    const window = new MaintenanceWindow('mw', {
      name: 'MW',
      tags: ['prod'],
      startsAt: new Date('2026-01-01T00:00:00.000Z'),
      endsAt: new Date('2026-01-02T00:00:00.000Z'),
      statusPageVisibility: { enabled: true, services: [service] },
    })
    const local: DeployResourceSync[] = [
      { type: 'maintenance-window', logicalId: 'mw', member: true, payload: window.synthesize() },
      { type: 'status-page-service', logicalId: service.logicalId, physicalId: SERVICE_ID, member: false, payload: null },
    ]
    const entry: DiffEntry = {
      type: 'maintenance-window',
      logicalId: 'mw',
      physicalId: 'mw-uuid',
      action: 'UPDATE',
      // Linked in Checkly only: the code does not reference the page.
      changes: [{ path: '/statusPageVisibility/statusPageIds/k1', origin: 'remote', after: { $id: V2_PAGE_ID } }],
      before: {
        id: 'mw-uuid',
        name: 'MW',
        tags: ['prod'],
        startsAt: '2026-01-01T00:00:00.000Z',
        endsAt: '2026-01-02T00:00:00.000Z',
        statusPageVisibility: { enabled: true, statusPageIds: [V2_PAGE_ID], serviceIds: [SERVICE_ID] },
      },
      redactions: [],
    }
    const diff = [entry]
    const auxiliary = [{ type: 'status-page', physicalId: V2_PAGE_ID, payload: { id: V2_PAGE_ID, name: 'Legacy', version: 2 } }]
    const text = uncoloured(formatPreview({ diff, project, rendering: { plan: diff, local, auxiliary } }))
    expect(text).toContain(`StatusPage.fromId('${V2_PAGE_ID}'), // Legacy`)
  })
})
