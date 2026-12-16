import { describe, expect, it } from 'vitest'

import { checklyBindings, findConstructDeclaration, isConstructCall, parseSource } from '../source-file.js'

/**
 * `findConstructDeclaration`: the one top-level variable a file initialises
 * with `new <Class>('<logicalId>', …)` of a class bound from a checkly
 * package. Each file's declarations are gathered once and then looked up,
 * so every lookup of one parsed file must answer as a pass over it would.
 */
describe('findConstructDeclaration', () => {
  const API = new Set(['ApiCheck'])
  const source = parseSource('/project/api.check.ts', `
    import { ApiCheck as Api, EmailAlertChannel } from 'checkly/constructs'
    import { ApiCheck as Other } from './elsewhere'
    export const first = new Api('first', {})
    const second = new Api(\`second\`, {}), alsoSecond = 1
    const notOurs = new Other('third', {})
    const channel = new EmailAlertChannel('first', {})
    const twice = new Api('twice', {})
    export const twiceAgain = new Api('twice', {})
    function made () { const inner = new Api('inner', {}) }
    const { destructured } = new Api('destructured', {})
    const computed = new Api(id, {})
  `)

  it('finds the declaration of each construct of one file, exported or not, and where it ends', () => {
    expect(findConstructDeclaration(source, 'first', API)).toMatchObject({ variable: 'first', exported: true })
    expect(findConstructDeclaration(source, 'second', API)).toMatchObject({ variable: 'second', exported: false })
    const { end } = findConstructDeclaration(source, 'second', API)!
    expect(source.text.slice(0, end).endsWith('new Api(`second`, {})')).toBe(true)
  })

  it('tells the classes of one logical id apart by the names given', () => {
    expect(findConstructDeclaration(source, 'first', new Set(['EmailAlertChannel'])))
      .toMatchObject({ variable: 'channel', exported: false })
    expect(findConstructDeclaration(source, 'first', new Set(['ApiCheck', 'EmailAlertChannel']))).toBeUndefined()
  })

  it('finds none for a class not bound from checkly, several declarations, or one not made at the top level by name', () => {
    for (const logicalId of ['third', 'twice', 'inner', 'destructured', 'missing']) {
      expect(findConstructDeclaration(source, logicalId, API), logicalId).toBeUndefined()
    }
  })

  it('answers a lookup again the same way', () => {
    expect(findConstructDeclaration(source, 'first', API)).toEqual(findConstructDeclaration(source, 'first', API))
    expect(findConstructDeclaration(source, 'second', new Set(['ApiCheck']))).toMatchObject({ variable: 'second' })
  })
})

/**
 * `findConstructDeclaration` looks a construct up by the logical id its
 * call spells; a pass over the top-level declarators with `isConstructCall`
 * must find the same declaration for every shape a first argument or a
 * callee can take.
 */
describe('findConstructDeclaration against isConstructCall', () => {
  const text = `
    import { ApiCheck, EmailAlertChannel as Email } from 'checkly/constructs'
    import * as constructs from 'checkly/constructs'
    const { UrlMonitor, BrowserCheck: Browser } = require('checkly/constructs')
    const id = 'identifier'
    export const plain = new ApiCheck('plain', {})
    const template = new ApiCheck(\`template\`, {})
    const interpolated = new ApiCheck(\`inter\${id}\`, {})
    const concatenated = new ApiCheck('con' + 'cat', {})
    const byIdentifier = new ApiCheck(id, {})
    const byNumber = new ApiCheck(42, {})
    const noArgument = new ApiCheck()
    const member = new constructs.ApiCheck('member', {})
    const aliased = new Email('aliased', {})
    const required = new UrlMonitor('required', {})
    const requiredAlias = new Browser('required-alias', {})
    const spread = new ApiCheck(...args)
  `
  const source = parseSource('/project/shapes.check.ts', text)
  const ids = ['plain', 'template', 'interinterpolated', 'inter${id}', 'concat', 'con', 'identifier', 'id', '42',
    'member', 'aliased', 'required', 'required-alias', 'undefined', '']
  const nameSets = [['ApiCheck'], ['EmailAlertChannel'], ['UrlMonitor'], ['BrowserCheck'], ['ApiCheck', 'UrlMonitor'], []]

  /** The one top-level declaration `isConstructCall` matches, found by a pass of its own. */
  function throughIsConstructCall (logicalId: string, names: ReadonlySet<string>) {
    const locals = checklyBindings(source.program, names)
    const found = []
    for (const statement of source.program.body) {
      const exported = statement.type === 'ExportNamedDeclaration'
      const declaration = exported ? statement.declaration : statement
      if (declaration?.type !== 'VariableDeclaration') {
        continue
      }
      for (const { id, init, range } of declaration.declarations) {
        if (id.type === 'Identifier' && isConstructCall(init, locals, logicalId)) {
          found.push({ variable: id.name, exported, end: range[1] })
        }
      }
    }
    return found.length === 1 ? found[0] : undefined
  }

  it('finds what a pass with isConstructCall finds, for every logical id and class', () => {
    let found = 0
    for (const names of nameSets) {
      for (const logicalId of ids) {
        const expected = throughIsConstructCall(logicalId, new Set(names))
        found += expected === undefined ? 0 : 1
        expect(findConstructDeclaration(source, logicalId, new Set(names)), `${logicalId} of ${names}`).toEqual(expected)
      }
    }
    // The fixture finds something, so the comparison is not of nothing with nothing.
    expect(found).toBe(8)
  })
})
