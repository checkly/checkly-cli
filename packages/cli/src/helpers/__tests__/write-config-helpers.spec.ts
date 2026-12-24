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
    ['a quoted key', `export default defineConfig({\n  ${CHECKS.replace('checks', '\'checks\'')}\n})\n`],
  ])('changes only the given options with %s', (_, source) => {
    const before = source.includes('\'checks\'') ? CHECKS.replace('checks', '\'checks\'') : CHECKS
    const after = source.includes('\'checks\'') ? EDITED.replace('checks', '\'checks\'') : EDITED
    expect(edit(source)).toBe(source.replace(before, after))
    expect(edit(source.replaceAll('\n', '\r\n'))).toBe(source.replace(before, after))
  })

  it('reports where the config has a syntax error', () => {
    expect(() => edit('export default {{{')).toThrow('Unexpected token (1:16)')
  })
})
