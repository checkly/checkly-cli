import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AlertChannel } from '../../../constructs/alert-channel.js'
import { ApiCheck } from '../../../constructs/api-check.js'
import { CheckGroupRef } from '../../../constructs/check-group-ref.js'
import { CheckGroupV1 } from '../../../constructs/check-group-v1.js'
import { CheckGroupV2 } from '../../../constructs/check-group-v2.js'
import { EmailAlertChannel } from '../../../constructs/email-alert-channel.js'
import { PrivateLocation } from '../../../constructs/private-location.js'
import { Project } from '../../../constructs/project.js'
import { type ConstructExport, Session } from '../../../constructs/session.js'
import { idKey } from '../import-shape.js'
import { SourceIndex } from '../source-index.js'
import { constructVariableNames, constructVariables, deployConstructVariables } from '../variable-names.js'

/**
 * The name each referenceable construct has in the user's code
 * (`variable-names.ts`): the export name, else the declaration in the file
 * that creates the construct, else none.
 */

let project: Project
let directory: string

beforeEach(() => {
  Session.reset()
  Session.project = new Project('proj', { name: 'Project' })
  project = Session.project
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'variable-names-'))
})

afterEach(() => {
  fs.rmSync(directory, { recursive: true, force: true })
})

/** A group with the logical id `grp`, attributed to a file holding `source`. */
function groupDeclaredIn (fileName: string, source: string): { group: CheckGroupV2, filePath: string } {
  const filePath = path.join(directory, fileName)
  fs.writeFileSync(filePath, source)
  const group = new CheckGroupV2('grp', { name: 'Website Group' })
  group.checkFileAbsolutePath = filePath
  return { group, filePath }
}

const nameOfGroup = (exports: ConstructExport[]) =>
  constructVariableNames(project, exports).get(idKey('check-group', 'grp'))

describe('constructVariableNames', () => {
  it('reads the name of an exported declaration in a module that is not a check file', () => {
    groupDeclaredIn('groups.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      export const websiteTeam = new CheckGroupV2('grp', { name: 'Website Group' })
    `)
    expect(nameOfGroup([])).toBe('websiteTeam')
  })

  it('reads the name of a declaration that is not exported', () => {
    groupDeclaredIn('api.check.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      const local = new CheckGroupV2('grp', { name: 'Website Group' })
    `)
    expect(nameOfGroup([])).toBe('local')
  })

  it('reads a JavaScript file, and a class imported under another name', () => {
    groupDeclaredIn('groups.js', `
      const { CheckGroupV2: Group } = require('checkly/constructs')
      const websiteTeam = new Group('grp', { name: 'Website Group' })
      module.exports = { websiteTeam }
    `)
    expect(nameOfGroup([])).toBe('websiteTeam')
  })

  it('tells the constructs of one file apart by logical id', () => {
    const { filePath } = groupDeclaredIn('groups.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      export const first = new CheckGroupV2('grp', { name: 'Website Group' })
      export const second = new CheckGroupV2('other', { name: 'Other' })
    `)
    const other = new CheckGroupV2('other', { name: 'Other' })
    other.checkFileAbsolutePath = filePath
    const names = constructVariableNames(project, [])
    expect(names.get(idKey('check-group', 'grp'))).toBe('first')
    expect(names.get(idKey('check-group', 'other'))).toBe('second')
  })

  it('reads a declaration that uses another name checkly exports the class by', () => {
    const filePath = path.join(directory, 'groups.ts')
    fs.writeFileSync(filePath, `
      import { CheckGroup } from 'checkly/constructs'
      export const legacy = new CheckGroup('legacy', { name: 'Legacy' })
    `)
    const group = new CheckGroupV1('legacy', { name: 'Legacy' })
    group.checkFileAbsolutePath = filePath
    expect(constructVariableNames(project, []).get(idKey('check-group', 'legacy'))).toBe('legacy')
  })

  it('prefers the declaration to a name another check file passes the construct on by', () => {
    groupDeclaredIn('groups.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      export const websiteTeam = new CheckGroupV2('grp', { name: 'Website Group' })
    `)
    const elsewhere = path.join(directory, 'api.check.ts')
    expect(nameOfGroup([{ type: 'check-group', logicalId: 'grp', filePath: elsewhere, exportName: 'team' }]))
      .toBe('websiteTeam')
  })

  it('prefers the name the construct is exported by', () => {
    const { filePath } = groupDeclaredIn('api.check.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      const local = new CheckGroupV2('grp', { name: 'Website Group' })
      export { local as websiteTeam }
    `)
    const exports = [{ type: 'check-group', logicalId: 'grp', filePath, exportName: 'websiteTeam' }]
    expect(nameOfGroup(exports)).toBe('websiteTeam')
  })

  it('settles several exports of the declaring file with the name the declaration uses', () => {
    const { filePath } = groupDeclaredIn('api.check.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      export const websiteTeam = new CheckGroupV2('grp', { name: 'Website Group' })
      export { websiteTeam as group }
    `)
    expect(nameOfGroup([
      { type: 'check-group', logicalId: 'grp', filePath, exportName: 'group' },
      { type: 'check-group', logicalId: 'grp', filePath, exportName: 'websiteTeam' },
    ])).toBe('websiteTeam')
  })

  it('uses an export name where no declaration can be read: a construct made by a function', () => {
    const { filePath } = groupDeclaredIn('api.check.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      const make = (id: string) => new CheckGroupV2(id, { name: 'Website Group' })
      export const websiteTeam = make('grp')
    `)
    expect(nameOfGroup([])).toBeUndefined()
    const exports = [{ type: 'check-group', logicalId: 'grp', filePath, exportName: 'websiteTeam' }]
    expect(nameOfGroup(exports)).toBe('websiteTeam')
  })

  it('does not take a default export or another type\'s export for a name', () => {
    const { filePath } = groupDeclaredIn('api.check.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      export default make()
    `)
    expect(nameOfGroup([
      { type: 'check-group', logicalId: 'grp', filePath, exportName: 'default' },
      { type: 'alert-channel', logicalId: 'grp', filePath, exportName: 'channel' },
    ])).toBeUndefined()
  })

  it.each([
    ['inside a function', `
      import { CheckGroupV2 } from 'checkly/constructs'
      export function make () {
        const inner = new CheckGroupV2('grp', { name: 'Website Group' })
        return inner
      }
    `],
    ['declared twice', `
      import { CheckGroupV2 } from 'checkly/constructs'
      const one = new CheckGroupV2('grp', { name: 'Website Group' })
      const two = new CheckGroupV2('grp', { name: 'Website Group' })
    `],
    ['destructured', `
      import { CheckGroupV2 } from 'checkly/constructs'
      const { logicalId } = new CheckGroupV2('grp', { name: 'Website Group' })
    `],
    ['of a class that is not checkly\'s', `
      import { CheckGroupV2 } from './my-constructs'
      const mine = new CheckGroupV2('grp', { name: 'Website Group' })
    `],
    ['in a file that does not parse', `
      const broken = new CheckGroupV2('grp', {
    `],
  ])('names nothing for a construct %s', (_case, source) => {
    groupDeclaredIn('groups.ts', source)
    expect(nameOfGroup([])).toBeUndefined()
  })

  it('names nothing for a construct whose file cannot be read, or that has none', () => {
    const group = new CheckGroupV2('grp', { name: 'Website Group' })
    group.checkFileAbsolutePath = path.join(directory, 'missing.ts')
    const email = new EmailAlertChannel('email', { address: 'ops@example.com' })
    email.checkFileAbsolutePath = undefined
    expect(constructVariableNames(project, []).size).toBe(0)
  })

  it('names a reference construct by the variable its file holds it in, exported or not', () => {
    const filePath = path.join(directory, 'groups.ts')
    fs.writeFileSync(filePath, `
      import { AlertChannel, CheckGroupV2, PrivateLocation } from 'checkly/constructs'
      export const existing = CheckGroupV2.fromId(4242)
      const onCall = AlertChannel.fromId(5)
      export const atticLocation = PrivateLocation.fromId('pl-uuid')
    `)
    const group = CheckGroupV2.fromId(4242)
    const channel = AlertChannel.fromId(5)
    const location = PrivateLocation.fromId('pl-uuid')
    for (const reference of [group, channel, location]) {
      reference.checkFileAbsolutePath = filePath
    }
    const names = constructVariableNames(project, [])
    expect(names.get(idKey('check-group', group.logicalId))).toBe('existing')
    expect(names.get(idKey('alert-channel', channel.logicalId))).toBe('onCall')
    expect(names.get(idKey('private-location', location.logicalId))).toBe('atticLocation')
  })

  it('leaves out a reference construct the code holds in no variable', () => {
    const filePath = path.join(directory, 'api.check.ts')
    fs.writeFileSync(filePath, `
      import { ApiCheck, CheckGroupV2 } from 'checkly/constructs'
      new ApiCheck('api', { name: 'API', group: CheckGroupV2.fromId(4242) })
      const other = CheckGroupV2.fromId(17)
    `)
    const reference = CheckGroupV2.fromId(4242)
    reference.checkFileAbsolutePath = filePath
    expect(constructVariableNames(project, []).size).toBe(0)
  })

  it('names an inline reference by the name another file exports a fromId() of the resource by', () => {
    // The project keeps the first `fromId()` of a resource: here an inline one.
    const inline = path.join(directory, 'api.check.ts')
    fs.writeFileSync(inline, `
      import { ApiCheck, CheckGroupV2 } from 'checkly/constructs'
      new ApiCheck('api', { name: 'API', group: CheckGroupV2.fromId(4242) })
    `)
    const reference = CheckGroupV2.fromId(4242)
    reference.checkFileAbsolutePath = inline
    const exports = [{ type: 'check-group', logicalId: reference.logicalId, filePath: path.join(directory, 'groups.ts'), exportName: 'existing' }]
    expect(constructVariableNames(project, exports).get(idKey('check-group', reference.logicalId))).toBe('existing')
  })

  it('names every reference construct of one resource by the first by logical id that has a name', () => {
    const filePath = path.join(directory, 'groups.ts')
    fs.writeFileSync(filePath, '')
    const unnamed = new CheckGroupRef('a-ref', 4242)
    const second = new CheckGroupRef('c-ref', 4242)
    const first = new CheckGroupRef('b-ref', 4242)
    const exports = [
      { type: 'check-group', logicalId: 'c-ref', filePath, exportName: 'second' },
      { type: 'check-group', logicalId: 'b-ref', filePath, exportName: 'first' },
    ]
    const names = constructVariableNames(project, exports)
    expect([unnamed, first, second].map(({ logicalId }) => names.get(idKey('check-group', logicalId))))
      .toEqual(['first', 'first', 'first'])
  })
})

/**
 * The variable each referenceable construct is bound to, with the file and
 * how other files reach it (`constructVariables`), which a deploy sends.
 */
describe('constructVariables', () => {
  const groupKey = idKey('check-group', 'grp')
  const variableOfGroup = (exports: ConstructExport[]) => constructVariables(project, exports).get(groupKey)

  it('binds a construct its declaring file exports to that export, without reading the file', () => {
    const { filePath } = groupDeclaredIn('groups.ts', 'this file is not read')
    expect(variableOfGroup([{ type: 'check-group', logicalId: 'grp', filePath, exportName: 'websiteTeam' }]))
      .toEqual({ name: 'websiteTeam', filePath, kind: 'named' })
  })

  it('binds an `export const` declaration the exports did not list as named', () => {
    const { filePath } = groupDeclaredIn('groups.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      export const websiteTeam = new CheckGroupV2('grp', { name: 'Website Group' })
    `)
    expect(variableOfGroup([])).toEqual({ name: 'websiteTeam', filePath, kind: 'named' })
  })

  it('binds a declaration its file exports as the default export as default, by the variable', () => {
    const { filePath } = groupDeclaredIn('groups.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      const websiteTeam = new CheckGroupV2('grp', { name: 'Website Group' })
      export default websiteTeam
    `)
    expect(variableOfGroup([{ type: 'check-group', logicalId: 'grp', filePath, exportName: 'default' }]))
      .toEqual({ name: 'websiteTeam', filePath, kind: 'default' })
  })

  it('binds a declaration its file does not export as local', () => {
    const { filePath } = groupDeclaredIn('api.check.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      const local = new CheckGroupV2('grp', { name: 'Website Group' })
    `)
    // Another file's default export is not the declaring file's.
    const elsewhere = path.join(directory, 'index.ts')
    expect(variableOfGroup([{ type: 'check-group', logicalId: 'grp', filePath: elsewhere, exportName: 'default' }]))
      .toEqual({ name: 'local', filePath, kind: 'local' })
  })

  it('binds a construct only another file exports to that file\'s nearest export', () => {
    groupDeclaredIn('groups.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      const make = (id: string) => new CheckGroupV2(id, { name: 'Website Group' })
      make('grp')
    `)
    const index = path.join(directory, 'index.ts')
    const barrel = path.join(directory, 'barrel.ts')
    expect(variableOfGroup([
      { type: 'check-group', logicalId: 'grp', filePath: index, exportName: 'default' },
      { type: 'check-group', logicalId: 'grp', filePath: index, exportName: 'team' },
      { type: 'check-group', logicalId: 'grp', filePath: barrel, exportName: 'websiteTeam' },
    ])).toEqual({ name: 'team', filePath: index, kind: 'named' })
  })

  it('passes over a name Checkly does not accept for another file\'s export, or else none', () => {
    const { filePath } = groupDeclaredIn('groups.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      const café = new CheckGroupV2('grp', { name: 'Website Group' })
    `)
    const index = path.join(directory, 'index.ts')
    expect(variableOfGroup([])).toBeUndefined()
    expect(variableOfGroup([
      { type: 'check-group', logicalId: 'grp', filePath, exportName: 'équipe' },
      { type: 'check-group', logicalId: 'grp', filePath: index, exportName: 'websiteTeam' },
    ])).toEqual({ name: 'websiteTeam', filePath: index, kind: 'named' })
    // The preview still names the construct as the code does.
    expect(nameOfGroup([])).toBe('café')
  })

  it('passes over a name longer than 255 characters', () => {
    const long = `team${'x'.repeat(252)}`
    groupDeclaredIn('groups.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      export const ${long} = new CheckGroupV2('grp', { name: 'Website Group' })
    `)
    expect(variableOfGroup([])).toBeUndefined()
    expect(nameOfGroup([])).toBe(long)
  })

  it('carries the variable an own export aliases as local, which the declaring file knows it by', () => {
    const { filePath } = groupDeclaredIn('groups.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      const backendGroup = new CheckGroupV2('grp', { name: 'Website Group' })
      export { backendGroup as backend }
    `)
    const own = { type: 'check-group', logicalId: 'grp', filePath, exportName: 'backend' }
    expect(variableOfGroup([own])).toEqual({ name: 'backend', filePath, kind: 'named', local: 'backendGroup' })
    // The preview still names it by the export.
    expect(nameOfGroup([own])).toBe('backend')
  })

  it.each([
    ['is the export name', `
      export const backend = new CheckGroupV2('grp', { name: 'Website Group' })
    `, 'backend'],
    ['cannot be sent', `
      const équipe = new CheckGroupV2('grp', { name: 'Website Group' })
      export { équipe as team }
    `, 'team'],
    ['cannot be read', `
      const make = (id: string) => new CheckGroupV2(id, { name: 'Website Group' })
      export const websiteTeam = make('grp')
    `, 'websiteTeam'],
  ])('leaves local out when the variable %s', (_, declaration, exportName) => {
    const { filePath } = groupDeclaredIn('groups.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      ${declaration}
    `)
    expect(variableOfGroup([{ type: 'check-group', logicalId: 'grp', filePath, exportName }]))
      .toEqual({ name: exportName, filePath, kind: 'named' })
  })

  it('makes the file of an export absolute', () => {
    const { filePath } = groupDeclaredIn('groups.ts', '')
    const relative = path.relative(process.cwd(), filePath)
    expect(variableOfGroup([{ type: 'check-group', logicalId: 'grp', filePath: relative, exportName: 'team' }]))
      .toEqual({ name: 'team', filePath, kind: 'named' })
  })

  it('leaves out a construct with no binding', () => {
    groupDeclaredIn('groups.ts', `
      import { CheckGroupV2 } from 'checkly/constructs'
      new CheckGroupV2('grp', { name: 'Website Group' })
    `)
    expect(constructVariables(project, []).size).toBe(0)
  })

  it('binds a reference construct to its own variable only, not to that of another reference to the resource', () => {
    const filePath = path.join(directory, 'alerts.ts')
    fs.writeFileSync(filePath, `
      import { AlertChannel } from 'checkly/constructs'
      export const onCall = AlertChannel.fromId(5)
      const backup = AlertChannel.fromId(6)
    `)
    const exported = AlertChannel.fromId(5)
    const local = AlertChannel.fromId(6)
    exported.checkFileAbsolutePath = filePath
    local.checkFileAbsolutePath = filePath
    // Reference constructs of the resource with logical ids of their own.
    const named = new CheckGroupRef('b-ref', 4242)
    const unnamed = new CheckGroupRef('a-ref', 4242)
    const exports = [{ type: 'check-group', logicalId: 'b-ref', filePath, exportName: 'existing' }]

    const variables = constructVariables(project, exports)
    expect(variables.get(idKey('alert-channel', exported.logicalId))).toEqual({ name: 'onCall', filePath, kind: 'named' })
    expect(variables.get(idKey('alert-channel', local.logicalId))).toEqual({ name: 'backup', filePath, kind: 'local' })
    expect(variables.get(idKey('check-group', named.logicalId))).toEqual({ name: 'existing', filePath, kind: 'named' })
    expect(variables.has(idKey('check-group', unnamed.logicalId))).toBe(false)
    // The names the preview uses do share it.
    expect(constructVariableNames(project, exports).get(idKey('check-group', unnamed.logicalId))).toBe('existing')
  })

  it('covers every referenceable type, and only those', () => {
    const filePath = path.join(directory, 'resources.ts')
    fs.writeFileSync(filePath, `
      import { ApiCheck, EmailAlertChannel, PrivateLocation } from 'checkly/constructs'
      export const email = new EmailAlertChannel('email', { address: 'ops@example.com' })
      export const location = new PrivateLocation('location', { name: 'Attic', slugName: 'attic' })
      export const check = new ApiCheck('check', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
    `)
    for (const construct of [
      new EmailAlertChannel('email', { address: 'ops@example.com' }),
      new PrivateLocation('location', { name: 'Attic', slugName: 'attic' }),
      new ApiCheck('check', { name: 'API', request: { url: 'https://example.com', method: 'GET' } }),
    ]) {
      construct.checkFileAbsolutePath = filePath
    }
    expect([...constructVariables(project, []).keys()].sort())
      .toEqual([idKey('alert-channel', 'email'), idKey('private-location', 'location')])
  })

  it('degrades to no bindings for a deploy when reading them fails', () => {
    groupDeclaredIn('groups.ts', '')
    const sources = new SourceIndex()
    vi.spyOn(sources, 'source').mockImplementation(() => {
      throw new Error('unreadable')
    })
    expect(() => constructVariables(project, [], sources)).toThrow('unreadable')
    expect(deployConstructVariables(project, sources).size).toBe(0)
  })
})
