import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  appendModuleImports,
  importLines,
  loadedModules,
  type ModuleImport,
  moduleBinding,
  resolvesTo,
  specifierFor,
} from '../imports.js'
import { JitiFileLoader, MixedFileLoader, NativeFileLoader } from '../../../loader/index.js'
import { parseSource } from '../source-file.js'

/**
 * Imports of constructs from the user's own files (`imports.ts`): when a
 * specifier names a file, which name a file already binds a construct to,
 * what is refused, the specifier a new import gets, and where it goes.
 * Nothing here reads the disk: every decision is made on paths and text.
 */

const ROOT = path.resolve('/project')
const at = (...segments: string[]) => path.join(ROOT, ...segments)

const GROUPS = at('src', 'groups.ts')
const FILE_TS = at('src', 'api.check.ts')

const need = (overrides: Partial<ModuleImport> = {}): ModuleImport =>
  ({ name: 'backendGroup', from: GROUPS, label: 'CheckGroupV2 \'backend\'', ...overrides })

const ESM = `import { ApiCheck } from 'checkly/constructs'\n`
const CJS = `const { ApiCheck } = require('checkly/constructs')\n`

describe('resolvesTo', () => {
  const file = at('src', 'api.check.ts')

  it('names a file as it is, with an extension added, or as a directory index', () => {
    expect(resolvesTo(file, './groups', GROUPS)).toBe(true)
    expect(resolvesTo(file, './groups.ts', GROUPS)).toBe(true)
    expect(resolvesTo(at('src', 'checks', 'api.check.ts'), '../groups', GROUPS)).toBe(true)
    expect(resolvesTo(file, './shared', at('src', 'shared', 'index.ts'))).toBe(true)
    expect(resolvesTo(file, './groups.mjs', at('src', 'groups.mjs'))).toBe(true)
  })

  it('takes a .js-style specifier for the TypeScript file it stands for', () => {
    expect(resolvesTo(file, './groups.js', GROUPS)).toBe(true)
    expect(resolvesTo(file, './groups.mjs', at('src', 'groups.mts'))).toBe(true)
    expect(resolvesTo(file, './groups.cjs', at('src', 'groups.cts'))).toBe(true)
  })

  it('never takes a package, another file, or another extension', () => {
    expect(resolvesTo(file, 'groups', GROUPS)).toBe(false)
    expect(resolvesTo(file, '@acme/groups', GROUPS)).toBe(false)
    expect(resolvesTo(file, './group', GROUPS)).toBe(false)
    expect(resolvesTo(file, './index', GROUPS)).toBe(false)
    expect(resolvesTo(file, './groups.mjs', GROUPS)).toBe(false)
  })
})

describe('loadedModules', () => {
  it('lists the modules an import, a require or a re-export loads at the top level, packages too', () => {
    const text = [
      'import { x } from \'./a\'',
      'import \'./b.js\'',
      'export * from \'./c\'',
      'export { y } from \'#d\'',
      'import { z } from \'lib\'',
      'function f () { return require(\'./inner\') }',
      '',
    ].join('\n')
    expect(loadedModules(parseSource(GROUPS, text))).toEqual(['./a', './b.js', './c', '#d', 'lib'])
    expect(loadedModules(parseSource(at('src', 'groups.js'), 'const api = require(\'./api.check\')\n')))
      .toEqual(['./api.check'])
  })

  it('finds every require a top-level statement runs, and `import x = require(…)`', () => {
    const text = [
      'const api = require(\'./api.check\')',
      'const { y } = require(\'./member\').nested',
      'require(\'./bare\')',
      'module.exports = require(\'./reexported\')',
      'export const later = () => require(\'./lazy\')',
      'const helpers = { load () { return require(\'./method\') } }',
      '',
    ].join('\n')
    expect(loadedModules(parseSource(at('src', 'groups.js'), text)))
      .toEqual(['./api.check', './member', './bare', './reexported'])
    expect(loadedModules(parseSource(GROUPS, 'import api = require(\'./api.check\')\nimport type T = require(\'./types\')\n')))
      .toEqual(['./api.check'])
  })

  it('leaves out an import or re-export of types only, which loads nothing', () => {
    const text = [
      'import type { A } from \'./a\'',
      'import { type B, type C } from \'#b\'',
      'import { type D, e } from \'./d\'',
      'export type { F } from \'@/f\'',
      'export { type G } from \'./g\'',
      'export type * from \'./h\'',
      'import {} from \'./empty\'',
      '',
    ].join('\n')
    expect(loadedModules(parseSource(GROUPS, text))).toEqual(['./d', './empty'])
  })
})

describe('moduleBinding', () => {
  const file = at('src', 'api.check.ts')
  const binding = (text: string, overrides?: Partial<ModuleImport>, name = file) =>
    moduleBinding(parseSource(name, text), need(overrides))

  it('reuses the name an import of the module binds the construct to, however the specifier spells it', () => {
    expect(binding(`${ESM}import { backendGroup } from './groups'\n`)).toEqual({ kind: 'bound', local: 'backendGroup' })
    expect(binding(`${ESM}import { backendGroup } from './groups.js'\n`)).toEqual({ kind: 'bound', local: 'backendGroup' })
    expect(binding(`${ESM}import { backendGroup as backend } from './groups.ts'\n`)).toEqual({ kind: 'bound', local: 'backend' })
    expect(binding(`${CJS}const { backendGroup: backend } = require('./groups')\n`, {}, at('src', 'api.check.js')))
      .toEqual({ kind: 'bound', local: 'backend' })
    // The name the codegen would have used does not matter when the file binds the construct already.
    expect(binding(`${ESM}import { backendGroup } from './groups'\n`, { alias: 'backendGroup2' }))
      .toEqual({ kind: 'bound', local: 'backendGroup' })
  })

  it('adds a construct the file does not import, under the name the expression uses', () => {
    expect(binding(ESM)).toEqual({ kind: 'missing', specifier: './groups' })
    expect(binding(`${ESM}import { otherGroup } from './groups'\n`)).toEqual({ kind: 'missing', specifier: './groups' })
  })

  it('refuses a name another module\'s import binds, such as a barrel that re-exports the construct', () => {
    expect(binding(`${ESM}import { backendGroup } from './index'\n`)).toEqual({
      kind: 'refused',
      reason: 'backendGroup is imported from \'./index\' in this file; import CheckGroupV2 \'backend\' from \'./groups\' by hand',
    })
    expect(binding(`${ESM}import backendGroup from './legacy'\n`)).toEqual({
      kind: 'refused',
      reason: 'backendGroup is imported from \'./legacy\' in this file; import CheckGroupV2 \'backend\' from \'./groups\' by hand',
    })
    // A type-only import of the construct's module binds no value, but takes the name.
    expect(binding(`${ESM}import type { backendGroup } from './groups'\n`)).toEqual({
      kind: 'refused',
      reason: 'backendGroup is imported from \'./groups\' in this file; import CheckGroupV2 \'backend\' from \'./groups\' by hand',
    })
  })

  it('refuses a name the file uses for something else', () => {
    expect(binding(`${ESM}const backendGroup = 1\n`)).toEqual({
      kind: 'refused',
      reason: 'backendGroup is already used for something else in this file',
    })
    expect(binding(`${ESM}const group = 1\n`, { alias: 'group' })).toEqual({
      kind: 'refused',
      reason: 'group is already used for something else in this file',
    })
  })

  it('reuses a require only when it runs before the construct reads the name', () => {
    const text = `${CJS}new ApiCheck('api', { group: backendGroup })\nconst { backendGroup } = require('./groups')\n`
    const file = at('src', 'api.check.js')
    const source = parseSource(file, text)
    const offset = text.indexOf('{ group')
    expect(moduleBinding(source, need(), offset)).toEqual({
      kind: 'refused',
      reason: 'backendGroup is required after this construct in this file;'
        + ' move the require of \'./groups\' above it to write this change',
    })
    // An import is hoisted, wherever it stands.
    const esm = `${ESM}new ApiCheck('api', {})\nimport { backendGroup } from './groups'\n`
    expect(moduleBinding(parseSource(FILE_TS, esm), need(), esm.indexOf('{})'))).toEqual({ kind: 'bound', local: 'backendGroup' })
  })

  it('refuses every import in a file without a checkly/constructs declaration to take the module style from', () => {
    expect(binding(`import * as checkly from 'checkly/constructs'\n`)).toEqual({
      kind: 'refused',
      reason: 'add `import { backendGroup } from \'./groups\'` by hand',
    })
    expect(binding(`import * as checkly from 'checkly/constructs'\n`, { alias: 'backend' })).toEqual({
      kind: 'refused',
      reason: 'add `import { backendGroup as backend } from \'./groups\'` by hand',
    })
  })
})

describe('moduleBinding of a default export', () => {
  const file = at('src', 'api.check.ts')
  const defaultNeed = need({ name: 'default', alias: 'backendGroup' })
  const binding = (text: string, name = file) => moduleBinding(parseSource(name, text), defaultNeed)

  it('reuses a default import of the module under its local, and never a named or namespace one', () => {
    expect(binding(`${ESM}import backend from './groups'\n`)).toEqual({ kind: 'bound', local: 'backend' })
    expect(binding(`${ESM}import { default as backend } from './groups'\n`)).toEqual({ kind: 'bound', local: 'backend' })
    expect(binding(`${ESM}import { other } from './groups'\n`)).toEqual({ kind: 'missing', specifier: './groups' })
    expect(binding(`${ESM}import * as groups from './groups'\n`)).toEqual({ kind: 'missing', specifier: './groups' })
  })

  it('refuses one in a CommonJS file, where what a require returns for it depends on how the module was compiled', () => {
    const reason = 'CheckGroupV2 \'backend\' is the default export of \'./groups\', which this CommonJS file would'
      + ' have to require; export it by name from \'./groups\' too and deploy again to write this change,'
      + ' or edit the reference by hand'
    expect(binding(CJS, at('src', 'api.check.js'))).toEqual({ kind: 'refused', reason })
    // A CommonJS module's default export is `module.exports` itself, which has no name to export it by.
    const cjsNeed = need({ name: 'default', alias: 'backendGroup', from: at('src', 'groups.cjs') })
    expect(moduleBinding(parseSource(at('src', 'api.check.js'), CJS), cjsNeed)).toEqual({
      kind: 'refused',
      reason: 'CheckGroupV2 \'backend\' is the default export of \'./groups\', which this CommonJS file would'
        + ' have to require; require it and edit the reference by hand',
    })
    expect(binding(`const groups = require('./groups')\n${CJS}`, at('src', 'api.check.js')))
      .toEqual({ kind: 'refused', reason })
    expect(binding('const c = require(\'checkly/constructs\')\n', at('src', 'api.check.cjs')))
      .toEqual({ kind: 'refused', reason })
  })

  it('spells the import to add by hand as a default import', () => {
    expect(binding(`import * as checkly from 'checkly/constructs'\n`)).toEqual({
      kind: 'refused',
      reason: 'add `import backendGroup from \'./groups\'` by hand',
    })
  })
})

describe('specifierFor', () => {
  const specifier = (file: string, text: string, target = GROUPS) => specifierFor(parseSource(file, text), target)

  it('copies the extension style of the file\'s other relative imports', () => {
    const file = at('src', 'api.check.ts')
    expect(specifier(file, `${ESM}import { x } from './util.js'\n`)).toBe('./groups.js')
    expect(specifier(file, `${ESM}import { x } from './util.ts'\n`)).toBe('./groups.ts')
    expect(specifier(file, `${ESM}import { x } from '../util'\n`)).toBe('./groups')
    expect(specifier(file, `${ESM}import { x } from './util.js'\n`, at('src', 'groups.mts'))).toBe('./groups.mjs')
    // A file that is not a module says nothing about the style.
    expect(specifier(file, `${ESM}import data from './data.json'\nimport { x } from './util.js'\n`)).toBe('./groups.js')
    expect(specifier(at('src', 'api.check.mjs'), `${ESM}import { x } from './util'\n`, at('src', 'groups.mjs')))
      .toBe('./groups')
  })

  it('without a precedent, leaves the extension out of a TypeScript or CommonJS file', () => {
    expect(specifier(at('src', 'api.check.ts'), ESM)).toBe('./groups')
    expect(specifier(at('src', 'api.check.mts'), ESM)).toBe('./groups')
    expect(specifier(at('src', 'api.check.js'), CJS, at('src', 'groups.js'))).toBe('./groups')
    expect(specifier(at('src', 'api.check.cjs'), CJS, at('src', 'groups.cjs'))).toBe('./groups')
  })

  it('without a precedent, names the file as it is from an ES module in JavaScript', () => {
    expect(specifier(at('src', 'api.check.mjs'), ESM, at('src', 'groups.mjs'))).toBe('./groups.mjs')
    expect(specifier(at('src', 'api.check.js'), ESM, at('src', 'groups.js'))).toBe('./groups.js')
  })

  it('leaves the extension out only where the loader that loads the file resolves it', () => {
    const ts = at('src', 'api.check.ts')
    const mjs = at('src', 'api.check.mjs')
    const target = at('src', 'groups.mjs')
    // jiti loads TypeScript, and with the default loaders JavaScript goes to Node's own import().
    const mixed = new MixedFileLoader(new NativeFileLoader(), new JitiFileLoader())
    expect(specifierFor(parseSource(ts, ESM), GROUPS, mixed)).toBe('./groups')
    expect(specifierFor(parseSource(mjs, ESM), target, mixed)).toBe('./groups.mjs')
    expect(specifierFor(parseSource(ts, ESM), GROUPS, new JitiFileLoader())).toBe('./groups')
    // A runtime that loads TypeScript natively resolves no specifier without its extension either.
    expect(specifierFor(parseSource(ts, ESM), GROUPS, new NativeFileLoader())).toBe('./groups.ts')
    // `require` resolves it under any loader.
    expect(specifierFor(parseSource(at('src', 'api.check.js'), CJS), at('src', 'groups.js'), new NativeFileLoader()))
      .toBe('./groups')
    // What the file already does wins.
    expect(specifierFor(parseSource(ts, `${ESM}import { x } from './util'\n`), GROUPS, new NativeFileLoader()))
      .toBe('./groups')
  })

  it('is relative to the edited file, with forward slashes', () => {
    expect(specifier(at('src', 'checks', 'api.check.ts'), ESM)).toBe('../groups')
    expect(specifier(at('api.check.ts'), ESM, at('src', 'shared', 'groups.ts'))).toBe('./src/shared/groups')
    // A directory whose name starts with a dot is still below this one.
    expect(specifier(at('api.check.ts'), ESM, at('.shared', 'groups.ts'))).toBe('./.shared/groups')
    expect(specifier(at('src', 'api.check.ts'), ESM, at('groups.ts'))).toBe('../groups')
  })
})

describe('importLines', () => {
  it('keeps the whole lines of top-level imports and requires, in order, without the code between them', () => {
    const text = [
      '// a comment',
      'import { ApiCheck } from \'checkly/constructs\'; import { a } from \'./a\'',
      'import type { B } from \'./b\'',
      '',
      'const x = 1',
      'const { backendGroup } = require(\'./groups\'), y = 2',
      'function load () { return require(\'./lazy\') }',
      'new ApiCheck(\'api\', {})',
      'import \'./side-effect\'',
    ].join('\n')
    expect(importLines(parseSource(at('api.check.ts'), text))).toBe([
      'import { ApiCheck } from \'checkly/constructs\'; import { a } from \'./a\'',
      'import type { B } from \'./b\'',
      'const { backendGroup } = require(\'./groups\'), y = 2',
      'import \'./side-effect\'',
    ].join('\n'))
  })
})

describe('appendModuleImports', () => {
  const append = (file: string, text: string, needs: Parameters<typeof appendModuleImports>[1]) => {
    const source = parseSource(file, text)
    return [...appendModuleImports(source, needs)].sort((a, b) => b.start - a.start)
      .reduce((result, splice) => result.slice(0, splice.start) + splice.text + result.slice(splice.end), text)
  }

  it('adds one statement per module after the last import, in the file\'s quotes and semicolons', () => {
    const text = [
      'import { ApiCheck } from "checkly/constructs";',
      'import { helper } from "./util"; // shared helpers',
      '',
      'new ApiCheck("api", {})',
      '',
    ].join('\n')
    expect(append(at('src', 'api.check.ts'), text, [
      { name: 'backendGroup', specifier: './groups' },
      { name: 'service', alias: 'service2', specifier: './services' },
      { name: 'frontendGroup', specifier: './groups' },
    ])).toBe([
      'import { ApiCheck } from "checkly/constructs";',
      'import { helper } from "./util"; // shared helpers',
      'import { backendGroup, frontendGroup } from "./groups";',
      'import { service as service2 } from "./services";',
      '',
      'new ApiCheck("api", {})',
      '',
    ].join('\n'))
  })

  it('adds a require after the last top-level require of a CommonJS file, with the declaration\'s keyword', () => {
    const text = [
      'const { ApiCheck } = require(\'checkly/constructs\')',
      'const util = require(\'./util\')',
      'const local = 1',
      '',
      'new ApiCheck(\'api\', {})',
      '',
    ].join('\n')
    expect(append(at('src', 'api.check.js'), text, [
      { name: 'backendGroup', specifier: './groups' },
      { name: 'service', alias: 'service2', specifier: './services' },
    ])).toBe([
      'const { ApiCheck } = require(\'checkly/constructs\')',
      'const util = require(\'./util\')',
      'const { backendGroup } = require(\'./groups\')',
      'const { service: service2 } = require(\'./services\')',
      'const local = 1',
      '',
      'new ApiCheck(\'api\', {})',
      '',
    ].join('\n'))
  })

  it('adds a require before the construct that reads it, after the last require that runs before it', () => {
    const text = [
      'const { ApiCheck } = require(\'checkly/constructs\')',
      'const util = require(\'./util\')',
      'new ApiCheck(\'api\', {})',
      'const late = require(\'./late\')',
      '',
    ].join('\n')
    const file = at('src', 'api.check.js')
    const source = parseSource(file, text)
    const [splice] = appendModuleImports(source, [{ name: 'backendGroup', specifier: './groups' }], text.indexOf('{})'))
    expect(text.slice(0, splice.start) + splice.text + text.slice(splice.end)).toBe([
      'const { ApiCheck } = require(\'checkly/constructs\')',
      'const util = require(\'./util\')',
      'const { backendGroup } = require(\'./groups\')',
      'new ApiCheck(\'api\', {})',
      'const late = require(\'./late\')',
      '',
    ].join('\n'))
  })

  it('keeps the line ending, and goes before a comment that runs on past the line', () => {
    const text = 'import { ApiCheck } from \'checkly/constructs\' /* a\r\ncomment */\r\nnew ApiCheck(\'api\', {})\r\n'
    expect(append(at('src', 'api.check.ts'), text, [{ name: 'backendGroup', specifier: './groups' }])).toBe(
      'import { ApiCheck } from \'checkly/constructs\'\r\nimport { backendGroup } from \'./groups\' /* a\r\ncomment */\r\n'
      + 'new ApiCheck(\'api\', {})\r\n',
    )
  })

  it('adds nothing without needs or a checkly/constructs declaration', () => {
    expect(appendModuleImports(parseSource(at('a.ts'), ESM), [])).toEqual([])
    expect(appendModuleImports(parseSource(at('a.ts'), 'import * as c from \'checkly/constructs\'\n'),
      [{ name: 'x', specifier: './x' }])).toEqual([])
  })

  it('adds a default import on a line of its own, or with the named imports of the same module', () => {
    const text = 'import { ApiCheck } from \'checkly/constructs\';\n'
    expect(append(at('src', 'api.check.ts'), text, [
      { name: 'default', alias: 'backendGroup', specifier: './groups' },
      { name: 'default', alias: 'service', specifier: './services' },
      { name: 'frontendGroup', specifier: './groups' },
    ])).toBe([
      'import { ApiCheck } from \'checkly/constructs\';',
      'import backendGroup, { frontendGroup } from \'./groups\';',
      'import service from \'./services\';',
      '',
    ].join('\n'))
  })

  it('adds a default import in front of the braces of a value import of the module', () => {
    expect(append(at('src', 'api.check.ts'), [
      'import { ApiCheck } from \'checkly/constructs\'',
      'import { page } from \'./pages\'',
      'import type { Group } from \'./groups\'',
      '',
    ].join('\n'), [
      { name: 'default', alias: 'mainPage', specifier: './pages' },
      { name: 'api', specifier: './pages' },
      { name: 'default', alias: 'backendGroup', specifier: './groups' },
    ])).toBe([
      'import { ApiCheck } from \'checkly/constructs\'',
      'import mainPage, { page, api } from \'./pages\'',
      'import type { Group } from \'./groups\'',
      'import backendGroup from \'./groups\'',
      '',
    ].join('\n'))
  })

  it('adds a name to the braces of a module the file already imports from, or requires before the construct', () => {
    expect(append(at('src', 'api.check.ts'), [
      'import { ApiCheck } from \'checkly/constructs\'',
      'import { page } from \'./pages\'',
      'import type { Api } from \'./groups\'',
      '',
    ].join('\n'), [
      { name: 'api', specifier: './pages' },
      { name: 'service', alias: 'service2', specifier: './pages' },
      { name: 'backendGroup', specifier: './groups' },
    ])).toBe([
      'import { ApiCheck } from \'checkly/constructs\'',
      'import { page, api, service as service2 } from \'./pages\'',
      'import type { Api } from \'./groups\'',
      'import { backendGroup } from \'./groups\'',
      '',
    ].join('\n'))
    const text = [
      'const { ApiCheck } = require(\'checkly/constructs\')',
      'const {',
      '  page,',
      '} = require(\'./pages\')',
      'new ApiCheck(\'api\', {})',
      'const { late } = require(\'./late\')',
      '',
    ].join('\n')
    const source = parseSource(at('src', 'api.check.js'), text)
    const splices = appendModuleImports(source, [
      { name: 'service', alias: 'service2', specifier: './pages' }, { name: 'other', specifier: './late' },
    ], text.indexOf('{})'))
    expect(splices.sort((a, b) => b.start - a.start)
      .reduce((result, splice) => result.slice(0, splice.start) + splice.text + result.slice(splice.end), text)).toBe([
      'const { ApiCheck } = require(\'checkly/constructs\')',
      'const {',
      '  page,',
      '  service: service2,',
      '} = require(\'./pages\')',
      'const { other } = require(\'./late\')',
      'new ApiCheck(\'api\', {})',
      'const { late } = require(\'./late\')',
      '',
    ].join('\n'))
  })
})
