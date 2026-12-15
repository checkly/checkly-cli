import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AlertChannel } from '../../../constructs/alert-channel.js'
import { CheckGroupRef } from '../../../constructs/check-group-ref.js'
import { CheckGroupV2 } from '../../../constructs/check-group-v2.js'
import { EmailAlertChannel } from '../../../constructs/email-alert-channel.js'
import { PrivateLocation } from '../../../constructs/private-location.js'
import { StatusPageV3 } from '../../../constructs/status-page-v3.js'
import { StatusPageV3Component } from '../../../constructs/status-page-v3-component.js'
import { Project } from '../../../constructs/project.js'
import { Session } from '../../../constructs/session.js'
import { StatusPageService } from '../../../constructs/status-page-service.js'
import { valueForStatusPageServiceReference } from '../../../constructs/status-page-service-codegen.js'
import type { DiffEntry } from '../../../rest/projects.js'
import type { GeneratedFile } from '../../../sourcegen/index.js'
import type { Context } from '../../../constructs/internal/codegen/index.js'
import { applyEdits } from '../apply-edits.js'
import { WriteBackReferences } from '../references.js'
import { findConstructOptions, findDeclarationOf, parseSource, WriteBackSkipped } from '../source-file.js'
import { valueForCheckGroupFromId } from '../../../constructs/check-group-codegen.js'

/**
 * The project's referenceable constructs as the write-back sees them
 * (`references.ts`): which are exported and by what name, the codegen
 * context each edited construct gets, and how a referenced id is
 * classified, with the exact reason when it cannot be written.
 */

let dir: string
let project: Project

/** Writes a source file into the temp project and declares the constructs it holds while `Session` points at it. */
async function declare (name: string, source: string, build: () => void): Promise<string> {
  const file = path.join(dir, name)
  await fs.writeFile(file, source, 'utf8')
  Session.checkFileAbsolutePath = file
  try {
    build()
  } finally {
    Session.checkFileAbsolutePath = undefined
  }
  return file
}

/** The plan entry that gives a construct its physical id. */
const entry = (type: string, logicalId: string, physicalId: string | number): DiffEntry =>
  ({ type, logicalId, physicalId, action: 'UPDATE' }) as DiffEntry

const GROUPS = `import { CheckGroupV2 } from 'checkly/constructs'

export const backendGroup = new CheckGroupV2('backend', { name: 'Backend' })
const frontend = new CheckGroupV2('frontend', { name: 'Frontend' })
export { frontend as frontendGroup }
const hidden = new CheckGroupV2('hidden', { name: 'Hidden' })
export function make () {
  return new CheckGroupV2('made', { name: 'Made Here' })
}
`

const SERVICES = `import { StatusPageService } from 'checkly/constructs'

const service = new StatusPageService('service', { name: 'Service' })
module.exports = { checkout: service }
`

const CYCLIC = `import { CheckGroupV2 } from 'checkly/constructs'
import { api } from './api.check'

export const cyclicGroup = new CheckGroupV2('cyclic', { name: 'Cyclic' })
`

const API = `import { ApiCheck, CheckGroupV2 } from 'checkly/constructs'

const local = new CheckGroupV2('local', { name: 'Local' })

new ApiCheck('api', {
  name: 'API',
  group: null,
})

export const later = new CheckGroupV2('later', { name: 'Later' })
groups.push(new CheckGroupV2('inline', { name: 'Inline' }))
`

let apiFile: string
let references: WriteBackReferences

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'write-back-references-')))
  Session.reset()
  Session.project = new Project('proj', { name: 'Project' })
  project = Session.project
  const groups = ['backend', 'frontend', 'hidden', 'made']
  await declare('groups.ts', GROUPS, () => {
    groups.forEach(id => new CheckGroupV2(id, { name: id }))
  })
  // Made in a check file that exports it the CommonJS way, which only
  // loading the file sees.
  const services = await declare('services.check.ts', SERVICES, () => {
    new StatusPageService('service', { name: 'Service' })
  })
  Session.constructExports.push({ type: 'status-page-service', logicalId: 'service', filePath: services, exportName: 'checkout' })
  await declare('cyclic.ts', CYCLIC, () => {
    new CheckGroupV2('cyclic', { name: 'Cyclic' })
  })
  apiFile = await declare('api.check.ts', API, () => {
    for (const id of ['local', 'later', 'inline']) {
      new CheckGroupV2(id, { name: id })
    }
  })
  // A reference to a group of the account, not of the project.
  CheckGroupV2.fromId(99)
  references = new WriteBackReferences({
    diff: [
      ...[...groups, 'cyclic', 'local', 'later', 'inline'].map((id, index) => entry('check-group', id, index + 1)),
      entry('check-group', 'check-group-99', 99),
      entry('status-page-service', 'service', 'svc-uuid'),
    ],
    project,
    cwd: dir,
  })
})

afterEach(async () => {
  Session.reset()
  await fs.rm(dir, { recursive: true, force: true })
})

/** The edited construct's file, parsed, and the offset of its options. */
function edited () {
  const source = parseSource(apiFile, API)
  const options = findConstructOptions(source, 'api', new Set(['ApiCheck']))
  return { source, options }
}

const classify = (id: string | number, type = 'check-group') => {
  const { source, options } = edited()
  return references.classify(type, id, source, options.range[0])
}

describe('WriteBackReferences', () => {
  it('names a construct of another file by the name its file exports it by', () => {
    const { source, options } = edited()
    const { friends } = references.forConstruct(source, options)
    expect(friends.map(({ type, logicalId, filePath, exportName, className }) =>
      [type, logicalId, path.relative(dir, filePath), exportName, className])).toEqual([
      ['check-group', 'backend', 'groups.ts', 'backendGroup', 'CheckGroupV2'],
      ['check-group', 'frontend', 'groups.ts', 'frontendGroup', 'CheckGroupV2'],
      ['check-group', 'local', 'api.check.ts', 'local', 'CheckGroupV2'],
      ['status-page-service', 'service', 'services.check.ts', 'checkout', 'StatusPageService'],
    ])
  })

  it('leaves a resource the project does not declare to fromId, even one it references by id', () => {
    expect(classify(1234)).toEqual({ kind: 'fromId' })
    expect(classify(99)).toEqual({ kind: 'fromId' })
    // A physical id of another type is another resource.
    expect(classify(1, 'alert-channel')).toEqual({ kind: 'fromId' })
  })

  it('refers to a construct another file exports by its export name', () => {
    expect(classify(1)).toMatchObject({ kind: 'variable', friend: { logicalId: 'backend', exportName: 'backendGroup' } })
    expect(classify(2)).toMatchObject({ kind: 'variable', friend: { logicalId: 'frontend', exportName: 'frontendGroup' } })
    expect(classify('svc-uuid', 'status-page-service'))
      .toMatchObject({ kind: 'variable', friend: { logicalId: 'service', exportName: 'checkout' } })
  })

  it('refers to a reference construct another file exports by its export name, and never counts it a member', async () => {
    await declare('locations.ts', `import { PrivateLocation } from 'checkly/constructs'

export const atticLocation = PrivateLocation.fromId('pl-attic')
const hiddenLocation = PrivateLocation.fromId('pl-hidden')
`, () => {
      PrivateLocation.fromId('pl-attic')
      PrivateLocation.fromId('pl-hidden')
    })
    const withReferences = new WriteBackReferences({ diff: [], project, cwd: dir })
    const { source, options } = edited()
    const classifyLocation = (id: string) => withReferences.classify('private-location', id, source, options.range[0])
    expect(classifyLocation('pl-attic')).toMatchObject({
      kind: 'variable',
      friend: { logicalId: 'private-location-pl-attic', exportName: 'atticLocation', className: 'PrivateLocationRef' },
    })
    // Not exported: written as the reference, not refused.
    expect(classifyLocation('pl-hidden')).toEqual({ kind: 'fromId' })
    expect(withReferences.isMember('private-location', 'pl-attic')).toBe(false)
    expect(withReferences.forConstruct(source, options).friends.map(({ exportName }) => exportName))
      .toContain('atticLocation')
  })

  it('refers to a construct declared above in the edited file by its variable, exported or not', () => {
    expect(classify(6)).toMatchObject({ kind: 'variable', friend: { logicalId: 'local', exportName: 'local', filePath: apiFile } })
  })

  it('refuses what it cannot refer to, saying what to change', () => {
    expect(classify(7)).toEqual({
      kind: 'refused',
      reason: 'CheckGroupV2 \'later\' is declared after this construct in api.check.ts; move it above to write this change',
    })
    expect(classify(3)).toEqual({
      kind: 'refused',
      reason: 'the CheckGroupV2 \'hidden\' in groups.ts is not exported; export it'
        + ' (`export const hidden = new CheckGroupV2(...)`) and deploy again to write this change',
    })
    // Without a variable to name, the name is the one checkly import would give it.
    expect(classify(4)).toEqual({
      kind: 'refused',
      reason: 'the CheckGroupV2 \'made\' in groups.ts is not exported; export it'
        + ' (`export const madeGroup = new CheckGroupV2(...)`) and deploy again to write this change',
    })
    expect(classify(5)).toEqual({
      kind: 'refused',
      reason: 'cyclic.ts imports this file; importing the CheckGroupV2 \'cyclic\' from it would make the two import'
        + ' each other, so edit the reference by hand',
    })
    expect(classify(8)).toEqual({
      kind: 'refused',
      reason: 'the CheckGroupV2 \'inline\' is not a top-level variable in api.check.ts; declare it as one'
        + ' (`const inlineGroup = new CheckGroupV2(...)`) above this construct to write this change',
    })
  })

  it('gives each construct a fresh context with what its code spells out and the friends it can name', () => {
    const { source, options } = edited()
    const forApi = references.forConstruct(source, options)
    const { context, friends } = forApi
    expect(context.spelledOut('group')).toBe(true)
    expect(context.spelledOut('frequency')).toBe(false)
    // Exactly what `classify` lets the construct refer to by variable: not
    // the group of a file that imports this one, nor one declared below.
    expect(friends.map(friend => [friend.logicalId, friend.exportName])).toEqual([
      ['backend', 'backendGroup'],
      ['frontend', 'frontendGroup'],
      ['local', 'local'],
      ['service', 'checkout'],
    ])
    expect(() => context.lookupFriendCheckGroup(5)).toThrow()
    expect(context.lookupFriendCheckGroup(6).id.value).toBe('local')
    // A construct of the edited file further down is not one the code can name.
    expect(() => context.lookupFriendCheckGroup(7)).toThrow()
    expect(forApi.classify('check-group', 7)).toMatchObject({ kind: 'refused' })
    expect(forApi.classify('check-group', 6)).toMatchObject({ kind: 'variable' })
    expect(references.forConstruct(source, options).context).not.toBe(context)
  })

  it('refuses the edit when the codegen looks up a construct of the project it may not name, even if it falls back', () => {
    const { source, options } = edited()
    const { context, friends } = references.forConstruct(source, options)
    // Like every reference codegen: a friend, or else `fromId`.
    const build = (genfile: GeneratedFile, context: Context, value: unknown) => {
      try {
        return context.importFriendVariable(context.lookupFriendCheckGroup(value as number), genfile)
      } catch {
        return valueForCheckGroupFromId(genfile, value as number)
      }
    }
    const edit = (value: number) => ({ path: ['group'], value, helper: 'reference' as const, reference: { context, friends, build } })
    expect(() => context.lookupFriendCheckGroup(7)).toThrow(WriteBackSkipped)
    const later = applyEdits(source, options, [edit(7)])
    expect(later.applied).toEqual([])
    expect(later.skipped.map(skipped => skipped.reason)).toEqual([
      'CheckGroupV2 \'later\' is declared after this construct in api.check.ts; move it above to write this change',
    ])
    // The refusal is not carried over to the next edit.
    expect(applyEdits(source, options, [edit(1)]).text).toContain('  group: backendGroup,\n')
    // A group the project does not declare is the `fromId` it always was.
    expect(applyEdits(source, options, [edit(1234)]).text).toContain('  group: CheckGroupV2.fromId(1234),\n')
  })

  it('lets the codegen write the reference, importing it from the file that exports it', () => {
    const { source, options } = edited()
    const { context, friends } = references.forConstruct(source, options)
    const build = (genfile: GeneratedFile, context: Context, value: unknown) =>
      valueForStatusPageServiceReference(genfile, value as string, context)
    const result = applyEdits(source, options, [
      { path: ['group'], value: 'svc-uuid', helper: 'reference', reference: { context, friends, build } },
    ])
    expect(result.skipped).toEqual([])
    expect(result.imports).toEqual([{ name: 'checkout', from: './services.check' }])
    expect(result.text).toContain(`import { ApiCheck, CheckGroupV2 } from 'checkly/constructs'
import { checkout } from './services.check'
`)
    expect(result.text).toContain('  group: checkout,\n')
    const fromId = applyEdits(source, options, [
      { path: ['group'], value: 'other-uuid', helper: 'reference', reference: { context, friends, build } },
    ])
    expect(fromId.text).toContain('import { ApiCheck, CheckGroupV2, StatusPageService } from \'checkly/constructs\'')
    expect(fromId.text).toContain('  group: StatusPageService.fromId(\'other-uuid\'),\n')
  })
})

describe('WriteBackReferences import cycles', () => {
  /** References built again, after a test has declared more constructs; ids follow `ids`. */
  const rebuild = (ids: Record<string, number>) => new WriteBackReferences({
    diff: Object.entries(ids).map(([id, physicalId]) => entry('check-group', id, physicalId)),
    project,
    cwd: dir,
  })

  it('refuses a construct whose file imports the edited one through other files', async () => {
    await declare('middle.ts', `export * from './api.check'\n`, () => {})
    await declare('far.ts', `import { CheckGroupV2 } from 'checkly/constructs'
import { thing } from './middle.js'
export const farGroup = new CheckGroupV2('far', { name: 'Far' })
`, () => {
      new CheckGroupV2('far', { name: 'Far' })
    })
    const { source, options } = edited()
    expect(rebuild({ far: 50 }).classify('check-group', 50, source, options.range[0])).toEqual({
      kind: 'refused',
      reason: 'far.ts imports this file (through middle.ts); importing the CheckGroupV2 \'far\' from it would make the two'
        + ' import each other, so edit the reference by hand',
    })
  })

  it('sees an import this write-back added to a file earlier in the run', () => {
    const { source, options } = edited()
    const groups = path.join(dir, 'groups.ts')
    expect(references.classify('check-group', 1, source, options.range[0])).toMatchObject({ kind: 'variable' })
    references.setText(groups, `${GROUPS}import { api } from './api.check'\n`)
    expect(references.classify('check-group', 1, source, options.range[0])).toEqual({
      kind: 'refused',
      reason: 'groups.ts imports this file; importing the CheckGroupV2 \'backend\' from it would make the two'
        + ' import each other, so edit the reference by hand',
    })
    // A module the write-back edited reads as edited when it lies further along the chain, too.
    references.setText(groups, `${GROUPS}import './hop'\n`)
    references.setText(path.join(dir, 'hop.ts'), `import './api.check.js'\n`)
    expect(references.classify('check-group', 1, source, options.range[0])).toMatchObject({
      kind: 'refused',
      reason: expect.stringContaining('groups.ts imports this file (through hop.ts);'),
    })
  })

  it('refuses when an import it cannot follow could lead back, and passes over an installed package', async () => {
    const far = (imports: string) => declare('far.ts', `import { CheckGroupV2 } from 'checkly/constructs'
${imports}
export const farGroup = new CheckGroupV2('far', { name: 'Far' })
`, () => {
      new CheckGroupV2('far', { name: 'Far' })
    })
    const classify = () => {
      const { source, options } = edited()
      return rebuild({ far: 50 }).classify('check-group', 50, source, options.range[0])
    }
    await far(`import { groups } from '#groups'`)
    expect(classify()).toEqual({
      kind: 'refused',
      reason: 'could not resolve \'#groups\' in far.ts to rule out an import cycle; edit the reference by hand',
    })
    // A tsconfig `paths` alias is not followed; nothing installed goes by its name.
    await far(`import { groups } from '@/groups'`)
    expect(classify()).toMatchObject({ kind: 'refused', reason: expect.stringContaining('could not resolve \'@/groups\'') })
    await fs.mkdir(path.join(dir, 'node_modules', '@acme', 'lib'), { recursive: true })
    await fs.writeFile(path.join(dir, 'node_modules', '@acme', 'lib', 'package.json'), '{}')
    await far(`import { x } from '@acme/lib/sub'\nimport fs from 'node:fs'\nimport path from 'path'`)
    expect(classify()).toMatchObject({ kind: 'variable' })
  })

  it('refuses when a file it has to read to rule out a cycle cannot be read', async () => {
    const broken = await declare('broken.check.ts', 'export const = nothing\n', () => {
      new CheckGroupV2('broken', { name: 'Broken' })
    })
    Session.constructExports.push({ type: 'check-group', logicalId: 'broken', filePath: broken, exportName: 'brokenGroup' })
    const { source, options } = edited()
    expect(rebuild({ broken: 60 }).classify('check-group', 60, source, options.range[0])).toEqual({
      kind: 'refused',
      reason: 'could not read broken.check.ts to rule out an import cycle; edit the reference by hand',
    })
  })
})

describe('WriteBackReferences exports', () => {
  const rebuild = (ids: Record<string, number>) => new WriteBackReferences({
    diff: Object.entries(ids).map(([id, physicalId]) => entry('check-group', id, physicalId)),
    project,
    cwd: dir,
  })

  it('refuses a construct whose declaring file is not known', () => {
    const group = new CheckGroupV2('nowhere', { name: 'Nowhere' })
    group.checkFileAbsolutePath = undefined
    const { source, options } = edited()
    expect(rebuild({ nowhere: 70 }).classify('check-group', 70, source, options.range[0])).toEqual({
      kind: 'refused',
      reason: 'the file that declares the CheckGroupV2 \'nowhere\' is not known; edit the reference by hand',
    })
  })

  it('takes of several names its file exports a construct by the one its declaration uses, else the first', async () => {
    const file = await declare('multi.check.ts', `import { CheckGroupV2 } from 'checkly/constructs'
export const primary = new CheckGroupV2('multi', { name: 'Multi' })
export { primary as alias }
export const other = new CheckGroupV2('other', { name: 'Other' })
`, () => {
      new CheckGroupV2('multi', { name: 'Multi' })
      new CheckGroupV2('other', { name: 'Other' })
    })
    for (const [logicalId, exportName] of [['multi', 'alias'], ['multi', 'primary'], ['other', 'z'], ['other', 'y']]) {
      Session.constructExports.push({ type: 'check-group', logicalId, filePath: file, exportName })
    }
    const { source, options } = edited()
    const { friends } = rebuild({ multi: 80, other: 81 }).forConstruct(source, options)
    expect(friends.map(friend => [friend.logicalId, friend.exportName])).toEqual([
      ['multi', 'primary'],
      // Neither is the declaration's own name.
      ['other', 'z'],
    ])
  })

  it('reads the exports of a CommonJS module, and gives CommonJS advice for one it lacks', async () => {
    await declare('shared.js', `const { CheckGroupV2 } = require('checkly/constructs')
const shared = new CheckGroupV2('shared', { name: 'Shared' })
const assigned = new CheckGroupV2('assigned', { name: 'Assigned' })
const nested = new CheckGroupV2('nested', { name: 'Nested' })
const kept = new CheckGroupV2('kept', { name: 'Kept' })
module.exports = { sharedGroup: shared }
exports.assignedGroup = assigned
module.exports.nested = nested
`, () => {
      for (const id of ['shared', 'assigned', 'nested', 'kept', 'made-cjs']) {
        new CheckGroupV2(id, { name: id === 'made-cjs' ? 'Made' : id })
      }
    })
    const references = rebuild({ 'shared': 90, 'assigned': 91, 'nested': 92, 'kept': 93, 'made-cjs': 94 })
    const { source, options } = edited()
    const { friends } = references.forConstruct(source, options)
    expect(friends.map(friend => [friend.logicalId, friend.exportName])).toEqual([
      ['shared', 'sharedGroup'],
      ['assigned', 'assignedGroup'],
      ['nested', 'nested'],
    ])
    expect(references.classify('check-group', 93, source, options.range[0])).toEqual({
      kind: 'refused',
      reason: 'the CheckGroupV2 \'kept\' in shared.js is not exported; export it'
        + ' (`module.exports.kept = kept`) and deploy again to write this change',
    })
    expect(references.classify('check-group', 94, source, options.range[0])).toEqual({
      kind: 'refused',
      reason: 'the CheckGroupV2 \'made-cjs\' in shared.js is not exported; export it'
        + ' (`const madeGroup = new CheckGroupV2(...)` and `module.exports.madeGroup = madeGroup`)'
        + ' and deploy again to write this change',
    })
  })

  it('registers a friend of every referenceable type on the context', async () => {
    const text = `import * as c from 'checkly/constructs'\n`
    const file = await declare('all.check.ts', text, () => {
      new EmailAlertChannel('email', { address: 'ops@example.com' })
      new PrivateLocation('rack', { name: 'Rack', slugName: 'rack' })
      new StatusPageV3('page', { name: 'Page' } as any)
      new StatusPageService('svc', { name: 'Svc' })
      new StatusPageV3Component('component', { name: 'Component' } as any)
      new CheckGroupV2('group', { name: 'Group' })
    })
    const ids: [string, string, string | number][] = [
      ['alert-channel', 'email', 1001], ['private-location', 'rack', 'pl-1'], ['status-page', 'page', 'sp-1'],
      ['status-page-service', 'svc', 'svc-1'], ['status-page-component', 'component', 'co-1'], ['check-group', 'group', 1002],
    ]
    for (const [type, logicalId] of ids) {
      Session.constructExports.push({ type, logicalId, filePath: file, exportName: `${logicalId}Export` })
    }
    const references = new WriteBackReferences({
      diff: ids.map(([type, logicalId, id]) => entry(type, logicalId, id)), project, cwd: dir,
    })
    const { source, options } = edited()
    const { context } = references.forConstruct(source, options)
    expect([
      context.lookupFriendAlertChannel(1001),
      context.lookupFriendPrivateLocation('pl-1'),
      context.lookupFriendStatusPage('sp-1'),
      context.lookupFriendStatusPageService('svc-1'),
      context.lookupFriendStatusPageComponent('co-1'),
      context.lookupFriendCheckGroup(1002),
    ].map(locator => locator.id.value)).toEqual([
      'emailExport', 'rackExport', 'pageExport', 'svcExport', 'componentExport', 'groupExport',
    ])
  })
})

describe('WriteBackReferences default exports', () => {
  /** Declares a group in `name`, which loading saw export it by each of `exportNames`. */
  const declareExported = async (name: string, text: string, logicalId: string, exportNames: string[]) => {
    const file = await declare(name, text, () => {
      new CheckGroupV2(logicalId, { name: logicalId === 'fallback' ? 'Fallback' : logicalId })
    })
    for (const exportName of exportNames) {
      Session.constructExports.push({ type: 'check-group', logicalId, filePath: file, exportName })
    }
    return file
  }
  const rebuild = (ids: Record<string, number>) => new WriteBackReferences({
    diff: Object.entries(ids).map(([id, physicalId]) => entry('check-group', id, physicalId)),
    project,
    cwd: dir,
  })
  const build = (genfile: GeneratedFile, context: Context, value: unknown) =>
    context.importFriendVariable(context.lookupFriendCheckGroup(value as number), genfile)
  /** Edits the group of the `api` check in `text` (as the file `name`) to the group with id `value`. */
  const editGroup = (references: WriteBackReferences, text: string, value: number, name = apiFile) => {
    const source = parseSource(name, text)
    const options = findConstructOptions(source, 'api', new Set(['ApiCheck']))
    const { context, friends } = references.forConstruct(source, options)
    return applyEdits(source, options, [{ path: ['group'], value, helper: 'reference', reference: { context, friends, build } }])
  }

  beforeEach(async () => {
    await declareExported('fallback.ts', `import { CheckGroupV2 } from 'checkly/constructs'

export default new CheckGroupV2('fallback', { name: 'Fallback' })
`, 'fallback', ['default'])
    await declareExported('kept.ts', `import { CheckGroupV2 } from 'checkly/constructs'

const keptGroup = new CheckGroupV2('kept', { name: 'Kept' })
export default keptGroup
`, 'kept', ['default'])
    // Exported by name and as the default: the name wins.
    await declareExported('both.ts', `import { CheckGroupV2 } from 'checkly/constructs'

export const bothGroup = new CheckGroupV2('both', { name: 'Both' })
export default bothGroup
`, 'both', ['default', 'bothGroup'])
    // Loading saw only the default export, but the source exports the
    // variable by name too: the name still wins.
    await declareExported('declared.ts', `import { CheckGroupV2 } from 'checkly/constructs'

export const declaredGroup = new CheckGroupV2('declared', { name: 'Declared' })
export default declaredGroup
`, 'declared', ['default'])
  })

  it('refers to a construct its file exports only as the default, bound to its variable or a derived name', () => {
    const { source, options } = edited()
    const { friends } = rebuild({ fallback: 60, kept: 61, both: 62, declared: 63 }).forConstruct(source, options)
    expect(friends.map(({ logicalId, exportName, local }) => [logicalId, exportName, local])).toEqual([
      ['fallback', 'default', 'fallbackGroup'],
      ['kept', 'default', 'keptGroup'],
      ['both', 'bothGroup', undefined],
      ['declared', 'declaredGroup', undefined],
    ])
  })

  it('adds a default import, or reuses an existing one under its local', () => {
    const references = rebuild({ fallback: 60, kept: 61 })
    const added = editGroup(references, API, 60)
    expect(added.skipped).toEqual([])
    expect(added.text).toContain(`import { ApiCheck, CheckGroupV2 } from 'checkly/constructs'
import fallbackGroup from './fallback'
`)
    expect(added.text).toContain('  group: fallbackGroup,\n')
    const existing = `import myGroup from './kept'\n${API}`
    const reused = editGroup(references, existing, 61)
    expect(reused.skipped).toEqual([])
    expect(reused.imports).toEqual([])
    expect(reused.text).toBe(existing.replace('  group: null,\n', '  group: myGroup,\n'))
    // `import { default as … }` binds the default export too.
    const aliased = editGroup(references, `import { default as other } from './kept'\n${API}`, 61)
    expect(aliased.text).toContain('  group: other,\n')
  })

  it('adds a default import in front of the braces of an existing import of the module', () => {
    const text = `import { helper } from './kept'\n${API}`
    const result = editGroup(rebuild({ kept: 61 }), text, 61)
    expect(result.skipped).toEqual([])
    expect(result.text).toContain('import keptGroup, { helper } from \'./kept\'\n')
    expect(result.text).toContain('  group: keptGroup,\n')
  })

  it('refuses a default export in a CommonJS file, which would have to require it', () => {
    const text = `const { ApiCheck } = require('checkly/constructs')

new ApiCheck('api', {
  name: 'API',
  group: null,
})
`
    const result = editGroup(rebuild({ kept: 61 }), text, 61, path.join(dir, 'api.check.js'))
    expect(result.applied).toEqual([])
    expect(result.skipped.map(skipped => skipped.reason)).toEqual([
      'CheckGroupV2 \'kept\' is the default export of \'./kept\', which this CommonJS file would have to require;'
      + ' export it by name from \'./kept\' too and deploy again to write this change, or edit the reference by hand',
    ])
  })
})

describe('findDeclarationOf', () => {
  const declarationIn = (text: string, construct: Parameters<typeof findDeclarationOf>[1]) =>
    findDeclarationOf(parseSource(path.join(dir, 'refs.ts'), text), construct)

  it('finds a reference declared by its own constructor with its logical id', () => {
    const reference = new CheckGroupRef('shared-ref', 4242)
    expect(declarationIn(`import { CheckGroupRef } from 'checkly/constructs'
export const shared = new CheckGroupRef('shared-ref', 4242)
`, reference)).toMatchObject({ variable: 'shared', exported: true })
  })

  it('finds a reference declared by fromId() on any class of its type, by a number or a string id', () => {
    const channel = AlertChannel.fromId(5)
    expect(declarationIn(`import { EmailAlertChannel } from 'checkly/constructs'
const onCall = EmailAlertChannel.fromId(5)
`, channel)).toMatchObject({ variable: 'onCall', exported: false })
    expect(declarationIn(`import { AlertChannel, CheckGroupV2 } from 'checkly/constructs'
const other = AlertChannel.fromId(6)
const group = CheckGroupV2.fromId(5)
`, channel)).toBeUndefined()
    const location = PrivateLocation.fromId('pl-uuid')
    expect(declarationIn(`import { PrivateLocation } from 'checkly/constructs'
export const attic = PrivateLocation.fromId('pl-uuid')
`, location)).toMatchObject({ variable: 'attic', exported: true })
  })
})
