import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { Parser } from '../parser.js'

describe('require() with a computed path', () => {
  let root: string

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'computed-require-')))
    await fs.mkdir(path.join(root, 'locales'))
    await fs.writeFile(path.join(root, 'locales', 'en.json'), '{}')
    await fs.writeFile(path.join(root, 'helper.js'), '')
  })

  afterEach(() => fs.rm(root, { recursive: true, force: true }))

  async function parse (fileName: string, content: string) {
    const entrypoint = path.join(root, fileName)
    await fs.writeFile(entrypoint, content)
    const { dependencies } = await new Parser({
      supportedNpmModules: [],
      checkUnsupportedModules: true,
    }).parse(entrypoint)
    return dependencies.map(({ filePath }) => path.basename(filePath))
  }

  it.each(['check.js', 'check.ts'])('does not report a part of the path as missing in %s', async fileName => {
    expect(await parse(fileName, [
      'const name = "en"',
      'require(`./locales/${name}.json`)',
      'require(`${name}-package`)',
      'require(`package-${name}`)',
      'require(`./helper`)',
    ].join('\n'))).toEqual(['helper.js'])
  })

  it.each([
    './locales/*.json',
    'some-package/*',
  ])('does not report a part of an alias for %s as missing', async target => {
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ imports: { '#locales/*': target } }))

    expect(await parse('check.js', 'require(`#locales/${name}`); require(`./helper`)')).toEqual(['helper.js'])
  })

  it('still bundles what the known part of the path leads to', async () => {
    await fs.writeFile(path.join(root, 'locales', 'index.js'), 'require("./en.json")')

    expect(await parse('check.js', 'require(`./locales/${name}`); require(`./helper${extension}`)'))
      .toEqual(expect.arrayContaining(['index.js', 'helper.js']))
  })
})
