import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { Parser } from '../parser.js'
import { PlaywrightConfig } from '../../playwright-config.js'

describe('Parser.getFilesAndDependencies() imported packages', () => {
  let dir: string

  beforeEach(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'checkly-parser-imports-')))
  })

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  const importedPackages = async (files: Record<string, string>): Promise<string[]> => {
    for (const [name, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true })
      await fs.writeFile(path.join(dir, name), content)
    }
    const parser = new Parser({ checkUnsupportedModules: false, restricted: false })
    const configPath = path.join(dir, 'playwright.config.ts')
    const result = await parser.getFilesAndDependencies(new PlaywrightConfig(configPath, { testDir: './tests' }))
    expect(result.errors).toEqual([])
    return result.importedPackages
  }

  it('lists the bare package names the parsed files import, by every supported form', async () => {
    const packages = await importedPackages({
      'package.json': JSON.stringify({ name: 'fixture', imports: { '#mapped': 'mapped-target' } }),
      'playwright.config.ts': `import { defineConfig } from '@playwright/test'\nexport default defineConfig({})\n`,
      'tests/example.spec.ts': [
        `import { test } from '@playwright/test'`,
        `import { Frequency } from 'checkly/constructs'`,
        `export * from 're-exported'`,
        `import '@checkly/other'`,
        `import 'checkly-lookalike'`,
        `import fs from 'node:fs'`,
        `import { helper } from './helper'`,
        `import mapped from '#mapped'`,
        `const required = require('required-pkg')`,
        `const moduleRequired = module.require('module-required-pkg')`,
        `test('x', () => { helper(fs, mapped, required, moduleRequired, Frequency) })`,
      ].join('\n'),
      'tests/helper.ts': `import { thing } from 'checkly'\nexport const helper = (...args: unknown[]) => thing(args)\n`,
    })

    expect(packages).toEqual([
      '@checkly/other',
      '@playwright/test',
      'checkly',
      'checkly-lookalike',
      'mapped-target',
      'module-required-pkg',
      're-exported',
      'required-pkg',
    ])
  })

  it('does not count type-only import and export declarations', async () => {
    const packages = await importedPackages({
      'package.json': JSON.stringify({ name: 'fixture' }),
      'playwright.config.ts': `export default {}\n`,
      'tests/example.spec.ts': [
        `import type { CheckGroup } from 'checkly/constructs'`,
        `export type { Diagnostics } from 'checkly'`,
        `import { test } from '@playwright/test'`,
        `test('x', () => {})`,
      ].join('\n'),
    })

    expect(packages).toEqual(['@playwright/test'])
  })

  it('counts a declaration whose specifiers are all inline type imports', async () => {
    // Compiled with `verbatimModuleSyntax` it remains a side-effect import.
    const packages = await importedPackages({
      'package.json': JSON.stringify({ name: 'fixture' }),
      'playwright.config.ts': `export default {}\n`,
      'tests/example.spec.ts': `import { type Frequency } from 'checkly'\n`,
    })

    expect(packages).toEqual(['checkly'])
  })
})
