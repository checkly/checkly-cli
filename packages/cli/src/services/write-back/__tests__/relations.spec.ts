import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AlertChannel } from '../../../constructs/alert-channel.js'
import { AlertChannelSubscription } from '../../../constructs/alert-channel-subscription.js'
import { ApiCheck } from '../../../constructs/api-check.js'
import { CheckGroupV2 } from '../../../constructs/check-group-v2.js'
import { EmailAlertChannel } from '../../../constructs/email-alert-channel.js'
import { PrivateLocation } from '../../../constructs/private-location.js'
import { Project } from '../../../constructs/project.js'
import { Ref } from '../../../constructs/ref.js'
import { Session } from '../../../constructs/session.js'
import type { AuxiliaryResourceSync, DiffChange, DiffEntry } from '../../../rest/projects.js'
import { detectStyle, listText } from '../literal-edit.js'
import {
  hasWritableChanges, planWriteBack, setIdentityDigest, WriteBackFiles, type WriteBackSkip,
} from '../plan.js'
import { findConstructOptions, type ListMember, parseSource } from '../source-file.js'
import type { ReferencedNames } from '../../../constructs/internal/codegen/index.js'
import type { TSESTree } from '@typescript-eslint/types'

/**
 * The write-back of a check's or group's alert channel subscriptions and
 * private location assignments: which folded relation changes become an
 * edit of the `alertChannels` or `privateLocations` list, what is refused
 * and why, and how the list's text is edited.
 */

let dir: string
let project: Project

async function declare<T> (name: string, source: string, build: () => T): Promise<T> {
  const file = path.join(dir, name)
  await fs.writeFile(file, source, 'utf8')
  Session.checkFileAbsolutePath = file
  try {
    return build()
  } finally {
    Session.checkFileAbsolutePath = undefined
  }
}

const describeSkip = ({ type, logicalId, property, reason }: WriteBackSkip): string =>
  `${type} ${logicalId}${property === undefined ? '' : ` ${property}`}: ${reason}`

type Identity = { $ref: string } | { $id: string }

/** The key the plan folds a relation onto its owner under. */
const keyOf = (identity: Identity) => setIdentityDigest(identity).slice(0, 6)

/** A subscription folded onto its owner: `/alertChannels/<key>`. */
const channel = (identity: Identity, activated = true) => ({ alertChannel: identity, activated })
const location = (identity: Identity) => ({ privateLocation: identity })

const unmanaged = (list: string, identity: Identity, value: unknown): DiffChange =>
  ({ path: `/${list}/${keyOf(identity)}`, origin: 'unmanaged', before: value })
const removedRemotely = (list: string, identity: Identity, value: unknown): DiffChange =>
  ({ path: `/${list}/${keyOf(identity)}`, origin: 'remote', before: value })
const switchedOff = (identity: Identity): DiffChange => ({
  path: `/alertChannels/${keyOf(identity)}`, origin: 'remote', before: channel(identity), after: channel(identity, false),
})
const byCode = (list: string, identity: Identity, value: unknown): DiffChange =>
  ({ path: `/${list}/${keyOf(identity)}`, origin: 'code', after: value })

const request = { url: 'https://example.com', method: 'GET' }

/**
 * The check `api` with folded relation changes; `live` lists the physical
 * ids of the channels (and `locations` of the private locations) Checkly
 * holds, or leaves `before` out when undefined.
 */
function checkEntry (
  changes: DiffChange[], live?: { channels?: number[], locations?: string[] },
): DiffEntry {
  return {
    type: 'check',
    logicalId: 'api',
    physicalId: 'c1',
    action: 'UPDATE',
    changes,
    ...live === undefined
      ? {}
      : {
          before: {
            checkType: 'API',
            name: 'API',
            request,
            alertChannelSubscriptions: (live.channels ?? [])
              .map((id, index) => ({ id: index + 1, alertChannelId: id, checkId: 'c1', activated: true })),
            privateLocationAssignments: (live.locations ?? [])
              .map((id, index) => ({ id: `a${index}`, privateLocationId: id, checkId: 'c1' })),
          },
          redactions: [],
        },
  }
}

/** The plan entry that gives a construct its physical id, without changes of its own. */
const known = (type: string, logicalId: string, physicalId: string | number): DiffEntry =>
  ({ type, logicalId, physicalId, action: 'UNCHANGED' })

const CHANNELS = `import { EmailAlertChannel } from 'checkly/constructs'

export const emailChannel = new EmailAlertChannel('email', { address: 'a@example.com' })
export const pagerChannel = new EmailAlertChannel('pager', { address: 'p@example.com' })
`
const KNOWN = [known('alert-channel', 'email', 11), known('alert-channel', 'pager', 12)]

let email: EmailAlertChannel
let pager: EmailAlertChannel

/** A check file whose options hold `list` (the text after `request`), declared with `props`. */
const checkSource = (list: string, imports = 'import { ApiCheck } from \'checkly/constructs\'\n'
  + 'import { emailChannel, pagerChannel } from \'./channels\'') => `${imports}

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },${list}
})
`

type CheckProps = Partial<ConstructorParameters<typeof ApiCheck>[1]>

async function declareCheck (list: string, props: CheckProps, imports?: string) {
  await declare('api.check.ts', checkSource(list, imports), () => {
    new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' }, ...props })
  })
}

const plan = (diff: DiffEntry[]) => planWriteBack({ diff: [...diff, ...KNOWN], project, cwd: dir })

/** The edited text of the one list the plan wrote, on one line. */
const written = (result: Awaited<ReturnType<typeof plan>>) =>
  result.applied.map(line => [line.property, line.previous, line.rendered, line.note])

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'write-back-relations-')))
  Session.reset()
  Session.project = new Project('proj', { name: 'Project' })
  project = Session.project
  ;[email, pager] = await declare('channels.ts', CHANNELS, () => [
    new EmailAlertChannel('email', { address: 'a@example.com' }),
    new EmailAlertChannel('pager', { address: 'p@example.com' }),
  ])
})

afterEach(async () => {
  Session.reset()
  await fs.rm(dir, { recursive: true, force: true })
})

describe('alert channels', () => {
  it('adds a channel the project exports from another file, for an owner without before', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] }, `import { ApiCheck } from 'checkly/constructs'
import { emailChannel } from './channels'`)
    const diff = [checkEntry([unmanaged('alertChannels', { $ref: 'pager' }, channel({ $ref: 'pager' }))])]
    expect(hasWritableChanges([...diff, ...KNOWN], project)).toBe(true)
    const result = await plan(diff)
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([['alertChannels', '[emailChannel]', '[emailChannel, pagerChannel]', undefined]])
    expect(result.imports).toEqual([{
      file: 'api.check.ts',
      before: 'import { ApiCheck } from \'checkly/constructs\'\nimport { emailChannel } from \'./channels\'',
      after: 'import { ApiCheck } from \'checkly/constructs\'\nimport { emailChannel, pagerChannel } from \'./channels\'',
    }])
  })

  it('adds a channel the project does not know as AlertChannel.fromId(), importing AlertChannel', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await plan([checkEntry([unmanaged('alertChannels', { $id: '99' }, channel({ $id: '99' }))], {
      channels: [11, 99],
    })])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([['alertChannels', '[emailChannel]', '[emailChannel, AlertChannel.fromId(99)]', undefined]])
    expect(result.files[0].text).toContain('import { ApiCheck, AlertChannel } from \'checkly/constructs\'')
  })

  it('adds channels in id order, numbers by value, as the deploy preview shows them', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await plan([checkEntry([
      unmanaged('alertChannels', { $id: '4615' }, channel({ $id: '4615' })),
      unmanaged('alertChannels', { $id: '5' }, channel({ $id: '5' })),
    ], { channels: [11, 4615, 5] })])
    expect(written(result)).toEqual([[
      'alertChannels', '[emailChannel]', '[emailChannel, AlertChannel.fromId(5), AlertChannel.fromId(4615)]', undefined,
    ]])
  })

  it('removes a channel removed in Checkly, and every element naming it', async () => {
    await declareCheck('\n  alertChannels: [emailChannel, pagerChannel, emailChannel],', { alertChannels: [email, pager, email] })
    const result = await plan([checkEntry([removedRemotely('alertChannels', { $ref: 'email' }, channel({ $ref: 'email' }))], {
      channels: [12],
    })])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([
      ['alertChannels', '[emailChannel, pagerChannel, emailChannel]', '[pagerChannel]', undefined],
    ])
  })

  it('removes a channel switched off in Checkly, and says so', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await plan([checkEntry([switchedOff({ $ref: 'email' })], { channels: [] })])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([[
      'alertChannels', '[emailChannel]', '[]',
      'the alert channel \'email\' was switched off in Checkly, so it is removed',
    ]])
  })

  it('removes a fromId() channel by its id', async () => {
    await declareCheck('\n  alertChannels: [AlertChannel.fromId(7), emailChannel],', {
      alertChannels: [AlertChannel.fromId(7), email],
    }, 'import { AlertChannel, ApiCheck } from \'checkly/constructs\'\nimport { emailChannel } from \'./channels\'')
    const result = await plan([checkEntry([removedRemotely('alertChannels', { $id: '7' }, channel({ $id: '7' }))], {
      channels: [11],
    })])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([['alertChannels', '[AlertChannel.fromId(7), emailChannel]', '[emailChannel]', undefined]])
  })

  it('creates a missing list from the config defaults', async () => {
    Session.checkDefaults = { alertChannels: [email] }
    await declareCheck('', {})
    const result = await plan([checkEntry([unmanaged('alertChannels', { $ref: 'pager' }, channel({ $ref: 'pager' }))])])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([[
      'alertChannels', undefined, '[\n    emailChannel,\n    pagerChannel,\n  ]', undefined,
    ]])
  })

  it('writes the remote side of a change both sides made, and marks it', async () => {
    await declareCheck('\n  alertChannels: [emailChannel, pagerChannel],', { alertChannels: [email, pager] })
    const result = await plan([checkEntry([{
      path: `/alertChannels/${keyOf({ $ref: 'pager' })}`,
      origin: 'both',
      after: channel({ $ref: 'pager' }),
      remote: { before: channel({ $ref: 'pager' }) },
    }], { channels: [11] })])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(result.applied).toMatchObject([{ property: 'alertChannels', rendered: '[emailChannel]', replacesLocalEdit: true }])
  })

  it('writes nothing and refuses nothing for relation changes only the code made', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const diff = [checkEntry([
      byCode('alertChannels', { $ref: 'email' }, channel({ $ref: 'email' })),
      byCode('privateLocations', { $id: 'pl-1' }, location({ $id: 'pl-1' })),
    ], { channels: [11] })]
    expect(hasWritableChanges([...diff, ...KNOWN], project)).toBe(false)
    const result = await plan(diff)
    expect(result.skipped).toEqual([])
    expect(result.files).toEqual([])
  })

  it('writes nothing for a channel added in Checkly switched off, or one the code already names', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await plan([checkEntry([
      unmanaged('alertChannels', { $ref: 'pager' }, channel({ $ref: 'pager' }, false)),
      unmanaged('alertChannels', { $ref: 'email' }, channel({ $ref: 'email' })),
    ])])
    expect(result.skipped).toEqual([])
    expect(result.files).toEqual([])
  })

  it('refuses a change before disagrees with, a channel the project lacks, and a value naming none', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await plan([checkEntry([
      // Checkly's live rows do not hold it.
      unmanaged('alertChannels', { $ref: 'pager' }, channel({ $ref: 'pager' })),
      unmanaged('alertChannels', { $ref: 'gone' }, channel({ $ref: 'gone' })),
      unmanaged('alertChannels', { $id: '5' }, { activated: true }),
      // Checkly's live rows still hold it.
      removedRemotely('alertChannels', { $ref: 'email' }, channel({ $ref: 'email' })),
    ], { channels: [11] })])
    expect(result.skipped.map(describeSkip)).toEqual([
      'check api alertChannels: Checkly reported two different current values',
      'check api alertChannels: Checkly names the alert channel \'gone\', which the project does not declare; '
      + 'edit alertChannels by hand',
      'check api alertChannels: Checkly did not report which alert channel it is; edit alertChannels by hand',
      'check api alertChannels: Checkly reported two different current values',
    ])
    expect(result.files).toEqual([])
  })

  it('refuses a list that is not a literal it can edit, naming what it is', async () => {
    const cases: [string, string][] = [
      ['\n  alertChannels: [...base],', 'a spread'],
      ['\n  alertChannels: base,', 'the variable base'],
      ['\n  alertChannels: pick(),', 'a function call'],
    ]
    for (const [list, what] of cases) {
      await declareCheck(list, { alertChannels: [email] })
      const result = await plan([checkEntry([unmanaged('alertChannels', { $ref: 'pager' }, channel({ $ref: 'pager' }))])])
      expect(result.skipped.map(describeSkip)).toEqual([
        `check api alertChannels: alertChannels is not a literal list this tool can edit (${what}); edit it by hand`,
      ])
      Session.project = project = new Project('proj', { name: 'Project' })
      ;[email, pager] = await declare('channels.ts', CHANNELS, () => [
        new EmailAlertChannel('email', { address: 'a@example.com' }),
        new EmailAlertChannel('pager', { address: 'p@example.com' }),
      ])
    }
  })

  it('refuses a project channel the edited file cannot import', async () => {
    await declare('hidden.ts', `import { EmailAlertChannel } from 'checkly/constructs'

const hidden = new EmailAlertChannel('hidden', { address: 'h@example.com' })
`, () => new EmailAlertChannel('hidden', { address: 'h@example.com' }))
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await plan([
      checkEntry([unmanaged('alertChannels', { $ref: 'hidden' }, channel({ $ref: 'hidden' }))]),
      known('alert-channel', 'hidden', 13),
    ])
    expect(result.skipped.map(describeSkip)).toEqual([
      'check api alertChannels: the EmailAlertChannel \'hidden\' in hidden.ts is not exported; '
      + 'export it (`export const hidden = new EmailAlertChannel(...)`) and deploy again to write this change',
    ])
    expect(result.files).toEqual([])
  })
})

describe('a list as checkly import writes it', () => {
  it('removes the middle element of a multi-line list with name comments, and the import it alone read', async () => {
    await declare('api.check.ts', `import { AlertChannel, ApiCheck } from 'checkly/constructs'
import { emailChannel, pagerChannel } from './channels'

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },
  alertChannels: [
    emailChannel,
    AlertChannel.fromId(7), // Ops email
    pagerChannel,
  ],
})
`, () => {
      new ApiCheck('api', {
        name: 'API',
        request: { url: 'https://example.com', method: 'GET' },
        alertChannels: [email, AlertChannel.fromId(7), pager],
      })
    })
    const result = await plan([checkEntry([removedRemotely('alertChannels', { $id: '7' }, channel({ $id: '7' }))], {
      channels: [11, 12],
    })])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(result.files[0].text).toBe(`import { ApiCheck } from 'checkly/constructs'
import { emailChannel, pagerChannel } from './channels'

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },
  alertChannels: [
    emailChannel,
    pagerChannel,
  ],
})
`)
    expect(result.imports).toEqual([{
      file: 'api.check.ts',
      before: 'import { AlertChannel, ApiCheck } from \'checkly/constructs\'\n'
        + 'import { emailChannel, pagerChannel } from \'./channels\'',
      after: 'import { ApiCheck } from \'checkly/constructs\'\nimport { emailChannel, pagerChannel } from \'./channels\'',
    }])
  })

  it('keeps an import another reader still needs', async () => {
    await declare('api.check.ts', `import { AlertChannel, ApiCheck } from 'checkly/constructs'
import { emailChannel } from './channels'

const fallback = AlertChannel.fromId(8)

new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },
  alertChannels: [AlertChannel.fromId(7), emailChannel],
})
`, () => {
      new ApiCheck('api', {
        name: 'API',
        request: { url: 'https://example.com', method: 'GET' },
        alertChannels: [AlertChannel.fromId(7), email],
      })
    })
    const result = await plan([checkEntry([removedRemotely('alertChannels', { $id: '7' }, channel({ $id: '7' }))], {
      channels: [11],
    })])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(result.files[0].text).toContain('import { AlertChannel, ApiCheck } from \'checkly/constructs\'')
    expect(result.files[0].text).toContain('  alertChannels: [emailChannel],')
    expect(result.imports).toEqual([])
  })

  it('leaves the import of a project channel alone, which may be what loads its file', async () => {
    await declareCheck('\n  alertChannels: [emailChannel, pagerChannel],', { alertChannels: [email, pager] })
    const result = await plan([checkEntry([removedRemotely('alertChannels', { $ref: 'pager' }, channel({ $ref: 'pager' }))], {
      channels: [11],
    })])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(result.files[0].text).toContain('import { emailChannel, pagerChannel } from \'./channels\'\n')
    expect(result.files[0].text).toContain('  alertChannels: [emailChannel],')
    expect(result.imports).toEqual([])
  })

  /** Removes `AlertChannel.fromId(7)` from the check `api` declared in `name` as `source`. */
  async function removeFromId (name: string, source: string) {
    await declare(name, source, () => {
      new ApiCheck('api', {
        name: 'API',
        request: { url: 'https://example.com', method: 'GET' },
        alertChannels: [AlertChannel.fromId(7), email],
      })
    })
    const result = await plan([checkEntry([removedRemotely('alertChannels', { $id: '7' }, channel({ $id: '7' }))], {
      channels: [11],
    })])
    expect(result.skipped.map(describeSkip)).toEqual([])
    return result.files[0].text
  }
  const CHECK_BODY = `
new ApiCheck('api', {
  name: 'API',
  request: { url: 'https://example.com', method: 'GET' },
  alertChannels: [AlertChannel.fromId(7), emailChannel],
})
`

  it('takes the class out of a destructuring require', async () => {
    const text = await removeFromId('api.check.js', `const { AlertChannel, ApiCheck } = require('checkly/constructs')
const { emailChannel } = require('./channels')
${CHECK_BODY}`)
    expect(text).toContain('const { ApiCheck } = require(\'checkly/constructs\')\nconst { emailChannel } = require(\'./channels\')\n')
  })

  it('keeps the default import beside the only named one it takes out', async () => {
    const text = await removeFromId('api.check.ts', `import checkly, { AlertChannel } from 'checkly/constructs'
import { ApiCheck } from 'checkly/constructs'
import { emailChannel } from './channels'
${CHECK_BODY}`)
    expect(text.startsWith(`import checkly from 'checkly/constructs'
import { ApiCheck } from 'checkly/constructs'
`)).toBe(true)
  })

  it('removes a statement that binds nothing else, and leaves a type-only one', async () => {
    const text = await removeFromId('api.check.ts', `import { AlertChannel } from 'checkly/constructs'
import type { AlertChannel as Channel } from 'checkly/constructs'
import { ApiCheck } from 'checkly/constructs'
import { emailChannel } from './channels'
${CHECK_BODY}`)
    expect(text.startsWith(`import type { AlertChannel as Channel } from 'checkly/constructs'
import { ApiCheck } from 'checkly/constructs'
import { emailChannel } from './channels'
`)).toBe(true)
  })

  it('keeps the class a shorthand member still reads', async () => {
    const text = await removeFromId('api.check.ts', `import { AlertChannel, ApiCheck } from 'checkly/constructs'
import { emailChannel } from './channels'

export const classes = { AlertChannel }
${CHECK_BODY}`)
    expect(text.startsWith('import { AlertChannel, ApiCheck } from \'checkly/constructs\'\n')).toBe(true)
  })
})

describe('what is refused or offered', () => {
  it('refuses a code list that does not line up with the construct\'s', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email, pager] })
    const result = await plan([checkEntry([unmanaged('alertChannels', { $id: '99' }, channel({ $id: '99' }))])])
    expect(result.skipped.map(describeSkip)).toEqual([
      'check api alertChannels: alertChannels in the code does not line up with the list the construct was loaded '
      + 'with; edit it by hand',
    ])
    expect(result.files).toEqual([])
  })

  it('refuses a channel Checkly reports both added and removed, and writes nothing', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await plan([checkEntry([
      unmanaged('alertChannels', { $id: '12' }, channel({ $id: '12' })),
      removedRemotely('alertChannels', { $ref: 'pager' }, channel({ $ref: 'pager' })),
    ])])
    expect(result.skipped.map(describeSkip)).toEqual([
      'check api alertChannels: Checkly reported two different current values',
    ])
    expect(result.files).toEqual([])
  })

  it('adds a channel switched on in Checkly', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await plan([checkEntry([{
      path: `/alertChannels/${keyOf({ $ref: 'pager' })}`,
      origin: 'remote',
      before: channel({ $ref: 'pager' }, false),
      after: channel({ $ref: 'pager' }),
    }], { channels: [11, 12] })])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([['alertChannels', '[emailChannel]', '[emailChannel, pagerChannel]', undefined]])
  })

  it('refuses a change both sides made when Checkly did not report its side', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await plan([checkEntry([{
      path: `/alertChannels/${keyOf({ $ref: 'pager' })}`, origin: 'both', after: channel({ $ref: 'pager' }),
    }], { channels: [11] })])
    expect(result.skipped.map(describeSkip)).toEqual([
      'check api alertChannels: Checkly did not report the value it holds',
    ])
    expect(result.files).toEqual([])
  })

  it('refuses a missing list whose defaults name a channel it cannot tell', async () => {
    const created = await declare('new.ts', 'export {}\n', () => new EmailAlertChannel('new', { address: 'n@example.com' }))
    Session.checkDefaults = { alertChannels: [created] }
    await declareCheck('', {})
    const result = await plan([checkEntry([unmanaged('alertChannels', { $ref: 'pager' }, channel({ $ref: 'pager' }))])])
    expect(result.skipped.map(describeSkip)).toEqual([
      'check api alertChannels: alertChannels is not set in the code, and not every alert channel the check has '
      + 'from its defaults is known; set alertChannels in the code by hand',
    ])
    expect(result.files).toEqual([])
  })

  it('refuses to remove a channel or location the list declares, which would delete it', async () => {
    await declareCheck(`
  alertChannels: [emailChannel, new EmailAlertChannel('inline', { address: 'i@example.com' })],
  privateLocations: [new PrivateLocation('dc', { name: 'DC', slugName: 'dc', icon: 'location' })],`, {
      alertChannels: [email, new EmailAlertChannel('inline', { address: 'i@example.com' })],
      privateLocations: [new PrivateLocation('dc', { name: 'DC', slugName: 'dc', icon: 'location' })],
    })
    const result = await plan([checkEntry([
      removedRemotely('alertChannels', { $ref: 'inline' }, channel({ $ref: 'inline' })),
      removedRemotely('privateLocations', { $ref: 'dc' }, location({ $ref: 'dc' })),
    ], { channels: [11] }), known('alert-channel', 'inline', 13), known('private-location', 'dc', 'pl-dc')])
    expect(result.skipped.map(describeSkip)).toEqual([
      'check api alertChannels: alertChannels declares the alert channel \'inline\' in the list; move it to its own '
      + 'variable or remove it by hand',
      'check api privateLocations: privateLocations declares the private location \'dc\' in the list; move it to its '
      + 'own variable or remove it by hand',
    ])
    expect(result.files).toEqual([])
  })

  it('writes the relations of an owner without before, and skips its properties', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await plan([checkEntry([
      { path: '/name', origin: 'remote', before: 'API', after: 'Renamed' },
      unmanaged('alertChannels', { $ref: 'pager' }, channel({ $ref: 'pager' })),
    ])])
    expect(result.skipped.map(describeSkip)).toEqual(['check api: Checkly did not report its current state'])
    expect(written(result)).toEqual([['alertChannels', '[emailChannel]', '[emailChannel, pagerChannel]', undefined]])
  })

  it('reports a relation whose folded changes it handled, and not one the code declares outside the list', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    await declare('subscription.ts', 'export {}\n', () => new AlertChannelSubscription('pager-sub', {
      alertChannelId: Ref.from('pager'), checkId: Ref.from('api'), activated: true,
    }))
    const owner = { type: 'check', logicalId: 'api' }
    const result = await plan([
      checkEntry([
        switchedOff({ $ref: 'email' }),
        removedRemotely('alertChannels', { $ref: 'pager' }, channel({ $ref: 'pager' })),
      ], { channels: [] }),
      {
        type: 'alert-channel-subscription', logicalId: 'check-alert-channel-subscription#api#email', action: 'UPDATE',
        changes: [{ path: '/activated', origin: 'remote', before: true, after: false }], foldedInto: owner,
      },
      { type: 'alert-channel-subscription', logicalId: 'pager-sub', action: 'CREATE', origin: 'remote', foldedInto: owner },
    ])
    expect(written(result)).toEqual([[
      'alertChannels', '[emailChannel]', '[]', 'the alert channel \'email\' was switched off in Checkly, so it is removed',
    ]])
    expect(result.handledRelations).toEqual(new Set(['alert-channel-subscription:check-alert-channel-subscription#api#email']))
  })

  it('offers a slug name removed in Checkly, and nothing for an id the list spells by slug', async () => {
    Session.privateLocations = [{ id: 'pl-office', slugName: 'office' }] as typeof Session.privateLocations
    await declareCheck('\n  privateLocations: [\'office\'],', { privateLocations: ['office'] })
    expect(hasWritableChanges([
      checkEntry([removedRemotely('privateLocations', { $id: 'pl-office' }, location({ $id: 'pl-office' }))]),
    ], project)).toBe(true)
    expect(hasWritableChanges([
      checkEntry([unmanaged('privateLocations', { $id: 'pl-office' }, location({ $id: 'pl-office' }))]),
    ], project)).toBe(false)
  })

  it('offers a channel added in Checkly, and nothing for one added switched off', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    expect(hasWritableChanges([
      checkEntry([unmanaged('alertChannels', { $id: '99' }, channel({ $id: '99' }))]), ...KNOWN,
    ], project)).toBe(true)
    expect(hasWritableChanges([
      checkEntry([unmanaged('alertChannels', { $id: '99' }, channel({ $id: '99' }, false))]), ...KNOWN,
    ], project)).toBe(false)
  })

  it('offers nothing for a refused change or one the list already holds', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    expect(hasWritableChanges([
      checkEntry([unmanaged('alertChannels', { $ref: 'gone' }, channel({ $ref: 'gone' }))]), ...KNOWN,
    ], project)).toBe(false)
    expect(hasWritableChanges([
      checkEntry([unmanaged('alertChannels', { $ref: 'email' }, channel({ $ref: 'email' }))]), ...KNOWN,
    ], project)).toBe(false)
  })
})

describe('private locations', () => {
  beforeEach(() => {
    Session.privateLocations = [{ id: 'pl-office', slugName: 'office' }] as typeof Session.privateLocations
  })

  it('keeps a slug name and adds a location the project does not know as PrivateLocation.fromId()', async () => {
    await declareCheck('\n  privateLocations: [\'office\'],', { privateLocations: ['office'] })
    const result = await plan([checkEntry([
      unmanaged('privateLocations', { $id: 'pl-new' }, location({ $id: 'pl-new' })),
    ], { locations: ['pl-office', 'pl-new'] })])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([[
      'privateLocations', '[\'office\']', '[\'office\', PrivateLocation.fromId(\'pl-new\')]', undefined,
    ]])
  })

  it('removes a slug name and a location by variable', async () => {
    await declare('locations.ts', `import { PrivateLocation } from 'checkly/constructs'

export const dc = new PrivateLocation('dc', { name: 'DC', slugName: 'dc', icon: 'location' })
`, () => new PrivateLocation('dc', { name: 'DC', slugName: 'dc', icon: 'location' }))
    const dc = project.data['private-location'].dc
    await declareCheck(`
  privateLocations: [
    'office',
    dc,
  ],`, { privateLocations: ['office', dc as PrivateLocation] })
    const result = await plan([checkEntry([
      removedRemotely('privateLocations', { $id: 'pl-office' }, location({ $id: 'pl-office' })),
    ], { locations: ['pl-dc'] }), known('private-location', 'dc', 'pl-dc')])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(result.files[0].text).toContain(`  privateLocations: [
    dc,
  ],`)
  })

  it('refuses a removal while an element names a location it cannot tell, and still adds', async () => {
    await declareCheck('\n  privateLocations: [\'unknown\', \'office\'],', { privateLocations: ['unknown', 'office'] })
    const result = await plan([checkEntry([
      removedRemotely('privateLocations', { $id: 'pl-office' }, location({ $id: 'pl-office' })),
      unmanaged('privateLocations', { $id: 'pl-new' }, location({ $id: 'pl-new' })),
    ], { locations: ['pl-new'] })])
    expect(result.skipped.map(describeSkip)).toEqual([
      'check api privateLocations: privateLocations has an element whose private location this tool cannot tell, '
      + 'which may be the one removed in Checkly; remove the private location pl-office by hand',
    ])
    expect(written(result)).toEqual([[
      'privateLocations', '[\'unknown\', \'office\']', '[\'unknown\', \'office\', PrivateLocation.fromId(\'pl-new\')]',
      undefined,
    ]])
  })

  it('creates a missing list from a default that holds a slug name', async () => {
    Session.checkDefaults = { privateLocations: ['office'] }
    await declareCheck('', {})
    const result = await plan([checkEntry([
      unmanaged('privateLocations', { $id: 'pl-new' }, location({ $id: 'pl-new' })),
    ])])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([[
      'privateLocations', undefined, '[\n    \'office\',\n    PrivateLocation.fromId(\'pl-new\'),\n  ]', undefined,
    ]])
  })

  it('removes a slug name only the defaults hold, writing the list without it', async () => {
    Session.checkDefaults = { privateLocations: ['office'] }
    await declareCheck('', {})
    const result = await plan([checkEntry([
      removedRemotely('privateLocations', { $id: 'pl-office' }, location({ $id: 'pl-office' })),
    ], { locations: [] })])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([[
      'privateLocations', undefined, '[]', undefined,
    ]])
  })

  it('writes a group\'s list', async () => {
    await declare('group.ts', `import { CheckGroupV2 } from 'checkly/constructs'

new CheckGroupV2('group', {
  name: 'Group',
  privateLocations: ['office'],
})
`, () => new CheckGroupV2('group', { name: 'Group', privateLocations: ['office'] }))
    const result = await plan([{
      type: 'check-group',
      logicalId: 'group',
      action: 'UPDATE',
      changes: [unmanaged('privateLocations', { $id: 'pl-new' }, location({ $id: 'pl-new' }))],
    }])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([[
      'privateLocations', '[\'office\']', '[\'office\', PrivateLocation.fromId(\'pl-new\')]', undefined,
    ]])
  })
})

describe('a group', () => {
  it('adds a list it does not set', async () => {
    await declare('group.ts', `import { CheckGroupV2 } from 'checkly/constructs'

new CheckGroupV2('group', {
  name: 'Group',
})
`, () => new CheckGroupV2('group', { name: 'Group' }))
    const result = await plan([{
      type: 'check-group',
      logicalId: 'group',
      action: 'UPDATE',
      changes: [unmanaged('alertChannels', { $id: '99' }, channel({ $id: '99' }))],
    }])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([['alertChannels', undefined, '[\n    AlertChannel.fromId(99),\n  ]', undefined]])
  })
})

describe('the names of fromId() elements', () => {
  const NAMES = {
    'alert-channel': { 5: 'Ops email', 99: 'On-call Slack' },
    'private-location': { 'pl-new': 'Office DC' },
  }

  /** The preview's auxiliary entries naming the resources in `names`, shaped as Checkly returns them. */
  const auxiliaryOf = (names: ReferencedNames): AuxiliaryResourceSync[] => [
    ...Object.entries(names['alert-channel'] ?? {}).map(([id, name]) => ({
      type: 'alert-channel', physicalId: Number(id), payload: { id: Number(id), name },
    })),
    ...Object.entries(names['private-location'] ?? {}).map(([id, name]) => ({
      type: 'private-location', physicalId: id, payload: { id, name, slugName: `slug-${id}` },
    })),
  ]

  /** A plan that names its `fromId()` elements from `auxiliary`, the entries naming `NAMES` by default. */
  function named (diff: DiffEntry[], auxiliary: AuxiliaryResourceSync[] = auxiliaryOf(NAMES)) {
    return planWriteBack({ diff: [...diff, ...KNOWN], project, cwd: dir, auxiliary, nameReferences: true })
  }

  const addChannel = (id: string) => checkEntry([unmanaged('alertChannels', { $id: id }, channel({ $id: id }))])

  it('names an element added to a multi-line list, with and without a trailing comma', async () => {
    await declareCheck('\n  alertChannels: [\n    emailChannel,\n  ],', { alertChannels: [email] })
    const result = await named([addChannel('99')])
    expect(result.nameable).toEqual({ 'alert-channel': ['99'], 'private-location': [] })
    expect(written(result)).toEqual([['alertChannels', '[\n    emailChannel,\n  ]',
      '[\n    emailChannel,\n    AlertChannel.fromId(99), // On-call Slack\n  ]', undefined]])

    await declareCheck('\n  alertChannels: [\n    emailChannel\n  ],', { alertChannels: [email] })
    const bare = await named([addChannel('99')])
    expect(bare.files[0].text).toContain(
      '  alertChannels: [\n    emailChannel,\n    AlertChannel.fromId(99) // On-call Slack\n  ],')
  })

  it('writes no name into a one-line list, though the id is nameable', async () => {
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await named([addChannel('99')])
    expect(result.nameable).toEqual({ 'alert-channel': ['99'], 'private-location': [] })
    expect(written(result)).toEqual([
      ['alertChannels', '[emailChannel]', '[emailChannel, AlertChannel.fromId(99)]', undefined],
    ])
  })

  it('names every fromId() element of a new list, and never a construct of the project', async () => {
    Session.checkDefaults = { alertChannels: [email, AlertChannel.fromId(5)] }
    await declareCheck('', {})
    const result = await named([addChannel('99')])
    expect(result.nameable).toEqual({ 'alert-channel': ['99', '5'], 'private-location': [] })
    expect(result.skipped.map(describeSkip)).toEqual([])
    const list = '[\n    emailChannel,\n    AlertChannel.fromId(5), // Ops email\n'
      + '    AlertChannel.fromId(99), // On-call Slack\n  ]'
    expect(written(result)).toEqual([['alertChannels', undefined, list, undefined]])
  })

  it('writes a new list in a one-line object on one line, without names', async () => {
    Session.checkDefaults = { alertChannels: [email] }
    await declare('api.check.ts', `import { ApiCheck } from 'checkly/constructs'
import { emailChannel } from './channels'

new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
`, () => new ApiCheck('api', { name: 'API', request }))
    const result = await named([addChannel('99')])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([
      ['alertChannels', undefined, '[emailChannel, AlertChannel.fromId(99)]', undefined],
    ])
  })

  it('writes a private location the preview gives a slug for by that slug, as pull does', async () => {
    Session.privateLocations = [{ id: 'pl-office', slugName: 'office' }] as typeof Session.privateLocations
    await declareCheck('\n  privateLocations: [\n    \'office\',\n  ],', { privateLocations: ['office'] })
    const result = await named([checkEntry([
      unmanaged('privateLocations', { $id: 'pl-new' }, location({ $id: 'pl-new' })),
    ])])
    expect(result.nameable).toEqual({ 'alert-channel': [], 'private-location': ['pl-new'] })
    expect(result.files[0].text).toContain(
      '  privateLocations: [\n    \'office\',\n    \'slug-pl-new\',\n  ],')
  })

  it('names a private location the preview gives no slug for', async () => {
    Session.privateLocations = [{ id: 'pl-office', slugName: 'office' }] as typeof Session.privateLocations
    await declareCheck('\n  privateLocations: [\n    \'office\',\n  ],', { privateLocations: ['office'] })
    const result = await named([checkEntry([
      unmanaged('privateLocations', { $id: 'pl-new' }, location({ $id: 'pl-new' })),
    ])], [{ type: 'private-location', physicalId: 'pl-new', payload: { id: 'pl-new', name: 'Office DC' } }])
    expect(result.files[0].text).toContain(
      '  privateLocations: [\n    \'office\',\n    PrivateLocation.fromId(\'pl-new\'), // Office DC\n  ],')
  })

  it('writes an element without a name no auxiliary entry gives', async () => {
    await declareCheck('\n  alertChannels: [\n    emailChannel,\n  ],', { alertChannels: [email] })
    const unknown = await named([addChannel('77')])
    expect(unknown.files[0].text).toContain('    AlertChannel.fromId(77),\n  ],')
    // A preview without auxiliary resources, as an API that does not name them returns.
    const none = await planWriteBack({ diff: [addChannel('99'), ...KNOWN], project, cwd: dir, nameReferences: true })
    expect(none.files[0].text).toContain('    AlertChannel.fromId(99),\n  ],')
  })

  it('writes an element without a name when nameReferences is not set', async () => {
    await declareCheck('\n  alertChannels: [\n    emailChannel,\n  ],', { alertChannels: [email] })
    const result = await planWriteBack({
      diff: [addChannel('99'), ...KNOWN], project, cwd: dir, auxiliary: auxiliaryOf(NAMES),
    })
    expect(result.nameable).toEqual({ 'alert-channel': ['99'], 'private-location': [] })
    expect(result.files[0].text).toContain('    AlertChannel.fromId(99),\n  ],')
  })

  it('skips malformed auxiliary entries without failing', async () => {
    await declareCheck('\n  alertChannels: [\n    emailChannel,\n  ],', { alertChannels: [email] })
    const malformed = [
      null,
      { type: 'alert-channel', physicalId: 99 },
      { type: 'alert-channel', physicalId: 99, payload: null },
      { type: 'alert-channel', physicalId: 99, payload: { id: 99, name: '' } },
      { type: 'alert-channel', physicalId: 99, payload: { id: 99, name: 42 } },
      { type: 'alert-channel', payload: { id: { nested: 99 }, name: 'Object id' } },
      { type: 'private-location', physicalId: 99, payload: { id: 99, name: 'Wrong type' } },
      { type: 'status-page', physicalId: '99', payload: { id: 99, name: 'Status page' } },
    ] as unknown as AuxiliaryResourceSync[]
    const result = await named([addChannel('99')], malformed)
    expect(result.files[0].text).toContain('    AlertChannel.fromId(99),\n  ],')
  })

  it('asks for nothing when no element is written as fromId()', async () => {
    await declareCheck('\n  alertChannels: [\n    emailChannel,\n  ],', { alertChannels: [email] })
    const result = await named([checkEntry([
      unmanaged('alertChannels', { $ref: 'pager' }, channel({ $ref: 'pager' })),
    ])])
    expect(result.nameable).toEqual({ 'alert-channel': [], 'private-location': [] })
    expect(result.files[0].text).toContain('    emailChannel,\n    pagerChannel,\n  ],')
  })

  it('writes a name holding line breaks on the element\'s line', async () => {
    await declareCheck('\n  alertChannels: [\n    emailChannel,\n  ],', { alertChannels: [email] })
    const result = await named([addChannel('99')], auxiliaryOf({ 'alert-channel': { 99: 'On-call\nSlack */' } }))
    expect(result.files[0].text).toContain('    AlertChannel.fromId(99), // On-call Slack */\n  ],')
  })

  it('plans again from the texts an earlier plan given the same files read', async () => {
    await declareCheck('\n  alertChannels: [\n    emailChannel,\n  ],', { alertChannels: [email] })
    const files = new WriteBackFiles()
    const options = { diff: [addChannel('99'), ...KNOWN], project, cwd: dir, files }
    const first = await planWriteBack(options)
    const file = first.files[0].path
    await fs.writeFile(file, first.files[0].original.replace('name: \'API\'', 'name: \'Edited\''), 'utf8')
    const second = await planWriteBack({ ...options, auxiliary: auxiliaryOf(NAMES), nameReferences: true })
    expect(second.files[0].original).toBe(first.files[0].original)
    expect(second.files[0].text).toBe(first.files[0].text.replace('fromId(99),', 'fromId(99), // On-call Slack'))
  })

  it('drops the name with the element a later removal takes out', async () => {
    await declareCheck('\n  alertChannels: [\n    emailChannel,\n    AlertChannel.fromId(99), // On-call Slack\n  ],', {
      alertChannels: [email, AlertChannel.fromId(99)],
    }, 'import { AlertChannel, ApiCheck } from \'checkly/constructs\'\nimport { emailChannel } from \'./channels\'')
    const result = await named([checkEntry([removedRemotely('alertChannels', { $id: '99' }, channel({ $id: '99' }))], {
      channels: [11],
    })])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(result.files[0].text).toContain('  alertChannels: [\n    emailChannel,\n  ],')
  })
})

describe('a resource the code holds in a fromId() variable', () => {
  const ATTIC: AuxiliaryResourceSync[] = [
    { type: 'private-location', physicalId: 'pl-attic', payload: { id: 'pl-attic', name: 'Attic', slugName: 'attic' } },
  ]
  const addAttic = () => checkEntry([
    unmanaged('privateLocations', { $id: 'pl-attic' }, location({ $id: 'pl-attic' })),
  ], { locations: ['pl-office', 'pl-attic'] })
  const addOnCall = () => checkEntry([unmanaged('alertChannels', { $id: '99' }, channel({ $id: '99' }))])

  beforeEach(() => {
    Session.privateLocations = [{ id: 'pl-office', slugName: 'office' }] as typeof Session.privateLocations
  })

  it('adds a private location by the variable another file exports it in, importing it, before its slug', async () => {
    await declare('groups.check.ts', `import { PrivateLocation } from 'checkly/constructs'

export const atticLocation = PrivateLocation.fromId('pl-attic')
`, () => PrivateLocation.fromId('pl-attic'))
    await declareCheck('\n  privateLocations: [\'office\'],', { privateLocations: ['office'] })
    const result = await planWriteBack({ diff: [addAttic(), ...KNOWN], project, cwd: dir, auxiliary: ATTIC })
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([['privateLocations', '[\'office\']', '[\'office\', atticLocation]', undefined]])
    expect(result.files[0].text).toContain('import { atticLocation } from \'./groups.check\'\n')
  })

  it('adds an alert channel by the variable another file exports it in, importing it', async () => {
    await declare('on-call.ts', `import { AlertChannel } from 'checkly/constructs'

export const onCall = AlertChannel.fromId(99)
`, () => AlertChannel.fromId(99))
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await plan([addOnCall()])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([['alertChannels', '[emailChannel]', '[emailChannel, onCall]', undefined]])
    expect(result.files[0].text).toContain('import { onCall } from \'./on-call\'\n')
  })

  it('falls back to the slug for a variable another file does not export, refusing nothing', async () => {
    await declare('groups.check.ts', `import { PrivateLocation } from 'checkly/constructs'

const atticLocation = PrivateLocation.fromId('pl-attic')
`, () => PrivateLocation.fromId('pl-attic'))
    await declareCheck('\n  privateLocations: [\'office\'],', { privateLocations: ['office'] })
    const unexported = await planWriteBack({ diff: [addAttic(), ...KNOWN], project, cwd: dir, auxiliary: ATTIC })
    expect(unexported.skipped.map(describeSkip)).toEqual([])
    expect(written(unexported)).toEqual([['privateLocations', '[\'office\']', '[\'office\', \'attic\']', undefined]])
  })

  it('falls back to fromId() for a variable the edited file declares below the construct', async () => {
    await declare('api.check.ts', `${checkSource('\n  alertChannels: [emailChannel],',
      'import { AlertChannel, ApiCheck } from \'checkly/constructs\'\nimport { emailChannel } from \'./channels\'')}
export const onCall = AlertChannel.fromId(99)
`, () => {
      new ApiCheck('api', { name: 'API', request, alertChannels: [email] })
      AlertChannel.fromId(99)
    })
    const below = await plan([addOnCall()])
    expect(below.skipped.map(describeSkip)).toEqual([])
    expect(written(below)).toEqual([['alertChannels', '[emailChannel]', '[emailChannel, AlertChannel.fromId(99)]', undefined]])
  })

  it('adds by the variable another file exports when the project kept an inline fromId() of the resource', async () => {
    // Loaded first, the inline reference is the one the project keeps.
    await declare('other.check.ts', `import { AlertChannel, ApiCheck } from 'checkly/constructs'

new ApiCheck('other', {
  name: 'Other',
  request: { url: 'https://example.com', method: 'GET' },
  alertChannels: [AlertChannel.fromId(99)],
})
`, () => AlertChannel.fromId(99))
    await declare('on-call.ts', `import { AlertChannel } from 'checkly/constructs'

export const onCall = AlertChannel.fromId(99)
`, () => AlertChannel.fromId(99))
    // What loading the files sees: the export of the reference the project did not keep.
    Session.constructExports.push({
      type: 'alert-channel', logicalId: 'alert-channel-99', filePath: path.join(dir, 'on-call.ts'), exportName: 'onCall',
    })
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await plan([addOnCall()])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([['alertChannels', '[emailChannel]', '[emailChannel, onCall]', undefined]])
  })

  it('adds by a fromId() variable the edited file declares above the construct, though the project kept another', async () => {
    // Loaded first, the inline reference is the one the project keeps.
    await declare('other.check.ts', `import { AlertChannel, ApiCheck } from 'checkly/constructs'

new ApiCheck('other', {
  name: 'Other',
  request: { url: 'https://example.com', method: 'GET' },
  alertChannels: [AlertChannel.fromId(99)],
})
`, () => AlertChannel.fromId(99))
    await declare('api.check.ts', `import { AlertChannel, ApiCheck } from 'checkly/constructs'
import { emailChannel } from './channels'

const onCall = AlertChannel.fromId(99)
${checkSource('\n  alertChannels: [emailChannel],', '').trimStart()}`, () => {
      AlertChannel.fromId(99)
      new ApiCheck('api', { name: 'API', request, alertChannels: [email] })
    })
    const result = await plan([addOnCall()])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([['alertChannels', '[emailChannel]', '[emailChannel, onCall]', undefined]])
    expect(result.imports).toEqual([])
  })

  it('adds by the edited file\'s own fromId() variable before another file\'s export of the same name', async () => {
    // Loaded first, the exported reference is the one the project keeps.
    await declare('on-call.ts', `import { AlertChannel } from 'checkly/constructs'

export const onCall = AlertChannel.fromId(99)
`, () => AlertChannel.fromId(99))
    await declare('api.check.ts', `import { AlertChannel, ApiCheck } from 'checkly/constructs'
import { emailChannel } from './channels'

const onCall = AlertChannel.fromId(99)
${checkSource('\n  alertChannels: [emailChannel],', '').trimStart()}`, () => {
      AlertChannel.fromId(99)
      new ApiCheck('api', { name: 'API', request, alertChannels: [email] })
    })
    const result = await plan([addOnCall()])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([['alertChannels', '[emailChannel]', '[emailChannel, onCall]', undefined]])
    expect(result.imports).toEqual([])
  })

  it('falls back to fromId() for a variable whose name the edited file already uses for something else', async () => {
    await declare('on-call.ts', `import { AlertChannel } from 'checkly/constructs'

export const onCall = AlertChannel.fromId(99)
`, () => AlertChannel.fromId(99))
    await declare('api.check.ts', `import { ApiCheck } from 'checkly/constructs'
import { emailChannel } from './channels'

const onCall = 'pager duty'
${checkSource('\n  alertChannels: [emailChannel],', '').trimStart()}`, () => {
      new ApiCheck('api', { name: 'API', request, alertChannels: [email] })
    })
    const result = await plan([addOnCall()])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([['alertChannels', '[emailChannel]', '[emailChannel, AlertChannel.fromId(99)]', undefined]])
  })

  it('falls back to fromId() for a variable whose file imports the edited one', async () => {
    await declare('on-call.ts', `import { AlertChannel } from 'checkly/constructs'
import './api.check'

export const onCall = AlertChannel.fromId(99)
`, () => AlertChannel.fromId(99))
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await plan([addOnCall()])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([['alertChannels', '[emailChannel]', '[emailChannel, AlertChannel.fromId(99)]', undefined]])
  })

  it('adds a resource the project declares by its construct, not by a reference to it', async () => {
    await declare('on-call.ts', `import { AlertChannel } from 'checkly/constructs'

export const onCall = AlertChannel.fromId(12)
`, () => AlertChannel.fromId(12))
    await declareCheck('\n  alertChannels: [emailChannel],', { alertChannels: [email] })
    const result = await plan([checkEntry([unmanaged('alertChannels', { $id: '12' }, channel({ $id: '12' }))])])
    expect(result.skipped.map(describeSkip)).toEqual([])
    expect(written(result)).toEqual([['alertChannels', '[emailChannel]', '[emailChannel, pagerChannel]', undefined]])
  })
})

describe('listText', () => {
  /** The `items` array of `new ApiCheck('x', { items: … })` in `text`. */
  function edit (list: string, removed: number[], added: (string | ListMember)[]): string {
    const text = `import { ApiCheck } from 'checkly/constructs'\nnew ApiCheck('x', {\n  items: ${list},\n})\n`
    const source = parseSource('x.ts', text)
    const options = findConstructOptions(source, 'x', new Set(['ApiCheck']))
    const array = (options.properties[0] as TSESTree.Property).value as TSESTree.ArrayExpression
    const members = added.map(item => typeof item === 'string' ? { text: item } : item)
    return listText(source, array, new Set(removed), members, detectStyle(source, options), 'items')
  }

  it('appends to an inline array, with and without a trailing comma, and to an empty one', () => {
    expect(edit('[a]', [], ['b'])).toBe('[a, b]')
    expect(edit('[ a, ]', [], ['b'])).toBe('[ a, b, ]')
    expect(edit('[]', [], ['b', 'c'])).toBe('[b, c]')
  })

  it('appends to a multi-line array, with and without a trailing comma, keeping comments', () => {
    expect(edit('[\n    a, // first\n  ]', [], ['b'])).toBe('[\n    a, // first\n    b,\n  ]')
    expect(edit('[\n    a\n  ]', [], ['b'])).toBe('[\n    a,\n    b\n  ]')
  })

  it('removes elements keeping the rest and the layout', () => {
    expect(edit('[ a, b, c ]', [1], [])).toBe('[ a, c ]')
    expect(edit('[a, b]', [0, 1], [])).toBe('[]')
    expect(edit('[\n    a,\n    b,\n    c,\n  ]', [0], ['d'])).toBe('[\n    b,\n    c,\n    d,\n  ]')
    expect(edit('[\n    a,\n    b\n  ]', [1], [])).toBe('[\n    a\n  ]')
  })

  it('keeps a comment behind an element with it, and drops it with the element', () => {
    expect(edit('[\n    a, // first\n    b, // second\n  ]', [1], [])).toBe('[\n    a, // first\n  ]')
    expect(edit('[\n    a, // first\n    b, // second\n  ]', [0], ['c'])).toBe('[\n    b, // second\n    c,\n  ]')
    // Without a trailing comma the last element's comment keeps the bracket on a line of its own.
    expect(edit('[\n    a /* x */,\n    b // second\n  ]', [1], [])).toBe('[\n    a /* x */\n  ]')
  })

  it('adds to an empty array that holds only a comment, ahead of it', () => {
    expect(edit('[\n    // none yet\n  ]', [], ['b'])).toBe('[\n    b,\n    // none yet\n  ]')
    expect(edit('[ /* none */ ]', [], ['b', 'c'])).toBe('[ b, c, /* none */ ]')
  })

  it('writes an added element\'s comment after its comma where the element ends a line', () => {
    const b = { text: 'b', comment: 'Bee' }
    expect(edit('[\n    a,\n  ]', [], [b])).toBe('[\n    a,\n    b, // Bee\n  ]')
    expect(edit('[\n    a // first\n  ]', [], [b, 'c'])).toBe('[\n    a, // first\n    b, // Bee\n    c\n  ]')
    expect(edit('[\n    a,\n    x,\n  ]', [0], [b])).toBe('[\n    x,\n    b, // Bee\n  ]')
    expect(edit('[\n    a,\n    x\n  ]', [0], [b])).toBe('[\n    x,\n    b // Bee\n  ]')
    expect(edit('[\n    // none yet\n  ]', [], [b])).toBe('[\n    b, // Bee\n    // none yet\n  ]')
  })

  it('writes a comment on one line, whatever its text holds', () => {
    const b = { text: 'b', comment: 'On-call\n  Slack */ \u2028 end' }
    expect(edit('[\n    a,\n  ]', [], [b])).toBe('[\n    a,\n    b, // On-call Slack */ end\n  ]')
    expect(edit('[\n    a,\n    x,\n  ]', [0], [b])).toBe('[\n    x,\n    b, // On-call Slack */ end\n  ]')
  })

  it('leaves an added element\'s comment out where it would swallow the code after it', () => {
    const b = { text: 'b', comment: 'Bee' }
    expect(edit('[a]', [], [b])).toBe('[a, b]')
    expect(edit('[a, x]', [0], [b])).toBe('[x, b]')
    expect(edit('[\n    a]', [], [b])).toBe('[\n    a,\n    b]')
    expect(edit('[ // none yet\n  ]', [], [b])).toBe('[\n    b, // none yet\n  ]')
  })

  it('refuses a removal from an array with a comment no element owns', () => {
    expect(() => edit('[\n    a,\n    // the pager\n    b,\n  ]', [1], [])).toThrow(
      'items has comments between its elements, which this tool would lose; edit it by hand')
    expect(() => edit('[a, /* b */ b]', [0], [])).toThrow(
      'items has comments between its elements, which this tool would lose; edit it by hand')
  })
})
