import * as recast from 'recast'
import { describe, expect, it } from 'vitest'

import * as acornParser from '../recast-acorn-parser.js'
import { addItemToArray, addOrReplaceItem, findPropertyByName } from '../write-config-helpers.js'

function edit (source: string) {
  const ast = recast.parse(source, { parser: acornParser })
  const checks = findPropertyByName(ast, 'checks')!
  const b = recast.types.builders
  addOrReplaceItem(checks.value, b.property('init', b.identifier('timeout'), b.literal(5)), 'timeout')
  addItemToArray(checks.value, b.literal('new'), 'tags')
  return recast.print(ast, { tabWidth: 2 }).code.replaceAll('\r\n', '\n')
}

const CHECKS = `checks: {
    // the tags
    tags: ['a'],
    timeout: 1,
  },`
const EDITED = CHECKS.replace('[\'a\']', '[\'a\', "new"]').replace('timeout: 1', 'timeout: 5')

describe('editing the Checkly config', () => {
  it.each([
    ['JavaScript', `export default defineConfig({\n  ${CHECKS}\n})\n`],
    ['satisfies', `/* top */\nexport default {\n  ${CHECKS}\n} satisfies Config\n`],
    ['as', `const config = {\n  ${CHECKS}\n} as const // end\n\nexport default config\n`],
    ['type annotations', `import type { A } from 'a'\n\nconst f = (x: number): A<string> => x!\n`
    + `const s = 'é 🎉' as string\n\nexport default defineConfig<A>({\n  name: f(1),\n  ${CHECKS}\n})\n`],
  ])('changes only the given options with %s', (_, source) => {
    expect(edit(source)).toBe(source.replace(CHECKS, EDITED))
    expect(edit(source.replaceAll('\n', '\r\n'))).toBe(source.replace(CHECKS, EDITED))
  })

  it.each([
    ['satisfies', '{ a: 1 } satisfies Checks'],
    ['as', '{ a: 1 } as Checks'],
    ['a type assertion', '<Checks>{ a: 1 }'],
    ['parentheses', '({ a: 1 } as Checks)'],
  ])('adds options to checks with %s', (_, checks) => {
    const code = edit(`export default { checks: ${checks} }\n`)
    expect(code.replace(/\s+/g, ' ')).toContain(checks.replace('a: 1', 'a: 1, timeout: 5, tags: ["new"]'))
  })

  it.each([
    ['JavaScript', ''],
    ['TypeScript', 'const x = 1 as number\n'],
  ])('keeps the code around a new option in %s', (_, start) => {
    const lines = ['a: (1 + 2) * 3,', 'b: (c ?? \'d\').split(\',\'),', 'e: !(f && g),', 'h: x => ({ y: x }),']
    const code = edit(`${start}export default {\n  checks: {\n    ${lines.join('\n    ')}\n  },\n}\n`)
    expect(code).toContain('timeout: 5')
    for (const line of lines) {
      expect(code).toContain(line)
    }
  })

  it.each([
    ['JavaScript', ''],
    ['TypeScript', ' satisfies Config'],
  ])('changes options with quoted names in %s instead of adding them again', (_, end) => {
    const code = edit(`export default { checks: { 'timeout': 1, "tags": ['a'] } }${end}\n`)
    expect(code).toBe(`export default { checks: { 'timeout': 5, "tags": ['a', "new"] } }${end}\n`)
  })

  it('adds options that are only set conditionally', () => {
    const conditional = '...(process.env.CI ? { \'timeout\': 1, \'tags\': [\'a\'] } : {}),'
    const code = edit(`export default {\n  checks: {\n    ${conditional}\n  },\n}\n`)
    expect(code).toContain(conditional)
    expect(code).toMatch(/timeout: 5,\s+tags: \["new"\]/)
  })

  it.each([
    ['JavaScript', 'export default {\n  a: 1 b: 2,\n}\n', '(2:7)'],
    ['TypeScript', 'import type { A } from \'a\'\nexport default {\n  a: 1 b: 2,\n}\n', '(3:7)'],
  ])('reports where a %s config has a syntax error', (_, source, position) => {
    expect(() => edit(source)).toThrow(position)
  })
})
