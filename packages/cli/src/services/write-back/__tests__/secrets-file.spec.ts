import { describe, expect, it } from 'vitest'

import { mergeSecretsFile } from '../secrets-file.js'

const IMPORT = 'import { secret } from \'checkly/util\'\n'
const line = (name: string) => `\nexport const ${name} = secret('${name}')\n`

describe('mergeSecretsFile()', () => {
  it.each([
    ['as generated', IMPORT + line('A')],
    ['with another value', 'export const A = process.env.MY_A!\n'],
    ['in an export list', `${IMPORT}\nconst A = secret('A')\nexport { A, B as C }\n`],
    ['under another local name', `const token = '1'\nexport { token as A }\n`],
    ['second in a declaration', `${IMPORT}\nexport const B = secret('B'),\n  A = secret('A')\n`],
    ['by destructuring', 'export const { B, x: [A], ...rest } = values\n'],
    ['as a function', 'export function A () {}\n'],
    ['from another file', 'export { A } from \'../vault\'\n'],
  ])('leaves a file alone that exports the secret %s', (_, existing) => {
    expect(mergeSecretsFile(existing, IMPORT + line('A'))).toBe(existing)
  })

  it('adds the missing secrets after the ones it has', () => {
    expect(mergeSecretsFile(IMPORT + line('B') + line('A'), IMPORT + line('A') + line('C') + line('D')))
      .toBe(IMPORT + line('B') + line('A') + line('C') + line('D'))
  })

  it.each([
    ['in a comment', '/*\nexport const TOKEN = 1\n*/\n'],
    ['as part of another name', line('TOKEN_2')],
    ['inside a function', 'function f () { const TOKEN = 1 }\n'],
  ])('adds a secret that the file only has %s', (_, text) => {
    expect(mergeSecretsFile(IMPORT + text, IMPORT + line('TOKEN'))).toBe(IMPORT + text + line('TOKEN'))
  })

  it('exports a constant that the file already has', () => {
    const existing = `${IMPORT}\nconst A = secret('A')\n`
    expect(mergeSecretsFile(existing, IMPORT + line('A'))).toBe(`${existing}\nexport { A }\n`)
  })

  it.each([
    ['imported from another file', 'import { secret } from \'../vault\'\n'],
    ['declared as a function', 'function secret (name: string) { return name }\n'],
    ['declared as a constant', 'export const secret = (name: string) => name\n'],
  ])('uses the secret() of the project, %s', (_, existing) => {
    expect(mergeSecretsFile(existing, IMPORT + line('A'))).toBe(existing + line('A'))
  })

  it.each([
    ['nothing', 'export const A = process.env.A!\n'],
    ['it under another name', 'import { secret as s } from \'checkly/util\'\n\nexport const A = s(\'A\')\n'],
  ])('imports secret() when the file imports %s', (_, existing) => {
    expect(mergeSecretsFile(existing, IMPORT + line('B'))).toBe(`${IMPORT}\n${existing}${line('B')}`)
  })

  it('keeps Windows line endings', () => {
    const windows = (text: string) => text.replaceAll('\n', '\r\n')
    expect(mergeSecretsFile(windows(IMPORT + line('A')), IMPORT + line('B')))
      .toBe(windows(IMPORT + line('A') + line('B')))
  })
})
