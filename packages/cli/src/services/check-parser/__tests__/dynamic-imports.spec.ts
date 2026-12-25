import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { PlaywrightConfig } from '../../playwright-config.js'
import { Err } from '../package-files/result.js'
import { Package, Workspace } from '../package-files/workspace.js'
import { Parser } from '../parser.js'

describe('dynamic imports', () => {
  let dir: string

  beforeEach(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'checkly-dynamic-imports-')))
    await write('package.json', '{}')
    await write('playwright.config.ts', 'export default {}')
    await write('helper.ts', `import './nested'`)
    await write('nested.ts', 'export {}')
  })

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  async function write (file: string, content: string) {
    await fs.writeFile(path.join(dir, file), content)
  }

  async function bundledFiles (workspace?: Workspace) {
    const config = new PlaywrightConfig(path.join(dir, 'playwright.config.ts'), {})
    const { files, errors } = await new Parser({ restricted: false, workspace }).getFilesAndDependencies(config)
    expect(errors).toEqual([])
    return files.map(({ filePath }) => path.basename(filePath))
  }

  it.each([
    ['a.spec.ts', `test('a', async () => { await import('./helper') })`],
    ['a.spec.ts', 'const load = () => import(`./helper`)'],
    ['a.spec.ts', `import helper = require('./helper')`],
    ['a.spec.mjs', `await import('./helper.mjs')`],
  ])('bundles a file loaded in %s with %s', async (file, content) => {
    await write(file, content)
    await write('helper.mjs', `import './nested.mjs'`)
    await write('nested.mjs', 'export {}')

    const extension = file.endsWith('.mjs') ? 'mjs' : 'ts'
    expect(await bundledFiles()).toEqual(expect.arrayContaining([`helper.${extension}`, `nested.${extension}`]))
  })

  it.each([
    `try { await import('./missing') } catch {}`,
    'await import(`./helper-${name}`)',
    'await import(name)',
    `await import('some-package')`,
    `import type helper = require('./helper')`,
  ])('ignores what it cannot find or know in %s', async content => {
    await write('a.spec.ts', content)

    expect(await bundledFiles()).toEqual(['a.spec.ts', 'package.json', 'playwright.config.ts'])
  })

  it.each([
    ['a missing import', `import './secrets'`],
    ['a syntax error', 'const = 1'],
  ])('bundles a dynamically imported file with %s', async (_, content) => {
    await write('a.spec.ts', `if (process.env.LOCAL) await import('./local')`)
    await write('local.ts', `import './broken'`)
    await write('broken.ts', content)

    expect(await bundledFiles()).toEqual(expect.arrayContaining(['local.ts', 'broken.ts']))
  })

  it('ignores an import that cannot be resolved and bundles the others', async () => {
    await write('a.spec.ts', `await import('/'); await import('./helper')`)

    expect(await bundledFiles()).toEqual(expect.arrayContaining(['a.spec.ts', 'helper.ts', 'nested.ts']))
  })

  it.each([
    [`await import('./local'); import './local'`, ''],
    [`await import('./local')`, `import './local'`],
  ])('reports missing files of a file that is also imported statically: %s, %s', async (first, second) => {
    await write('a.spec.ts', first)
    await write('b.spec.ts', second)
    await write('local.ts', `import './secrets'`)

    await expect(bundledFiles()).rejects.toThrow('secrets')
  })

  describe('of a workspace package behind an alias', () => {
    let workspace: Workspace

    beforeEach(async () => {
      await fs.mkdir(path.join(dir, 'shared'))
      await write('package.json', JSON.stringify({ name: 'root', imports: { '#shared': '@org/shared' } }))
      await write('shared/package.json', JSON.stringify({ name: '@org/shared', main: './main.js' }))
      await write('shared/main.js', `require('./generated')`)
      workspace = new Workspace({
        root: new Package({ name: 'root', path: dir }),
        packages: [new Package({ name: '@org/shared', path: path.join(dir, 'shared') })],
        lockfile: Err(new Error('no lockfile')),
        configFile: Err(new Error('no config file')),
      })
    })

    it('ignores what is missing in the package', async () => {
      await write('a.spec.ts', `if (process.env.LOCAL) await import('#shared')`)

      expect(await bundledFiles(workspace)).toContain('main.js')
    })

    it('reports what is missing if the package is also required', async () => {
      await write('a.spec.ts', `require('#shared'); import('@org/shared')`)

      await expect(bundledFiles(workspace)).rejects.toThrow('generated')
    })
  })

  it('leaves dynamic imports of browser checks alone', async () => {
    await write('a.check.ts', `if (process.env.LOCAL) { await import('some-package'); await import('./helper') }`)

    const { dependencies } = await new Parser({ checkUnsupportedModules: true, supportedNpmModules: {} })
      .parse(path.join(dir, 'a.check.ts'))
    expect(dependencies).toEqual([])
  })
})
