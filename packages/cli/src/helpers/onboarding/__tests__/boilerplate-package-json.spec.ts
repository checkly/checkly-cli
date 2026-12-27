import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const template = `export default { projectName: '{{projectName}}', logicalId: '{{logicalId}}', repoUrl: '{{repoUrl}}' }`

vi.mock('fs', async importOriginal => {
  const actual = await importOriginal<typeof import('fs')>()
  return {
    ...actual,
    // The template only exists in the built CLI.
    readFileSync: (file: string, ...args: [any]) => (
      file.endsWith('checkly-config-template.ts') ? template : actual.readFileSync(file, ...args)
    ),
  }
})
vi.mock('child_process', async importOriginal => ({
  ...await importOriginal<typeof import('child_process')>(),
  execSync: vi.fn(),
}))
vi.mock('../../../services/util.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../services/util.js')>(),
  getRepoUrlFromGit: () => 'https://github.com/acme/web',
}))

import { createConfig, runDepsInstall } from '../boilerplate.js'

describe('setting up a project with an unusual package.json', () => {
  let directory: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'boilerplate-'))
  })

  afterEach(() => rmSync(directory, { recursive: true, force: true }))

  it.each([
    ['web', 'projectName: \'web\', logicalId: \'web\''],
    ['@acme/web', 'projectName: \'@acme/web\', logicalId: \'acme-web\''],
    ['it\'s', 'projectName: "it\'s", logicalId: \'it-s\''],
    ['a$&b', 'projectName: \'a$&b\', logicalId: \'a-b\''],
    ['a\\b', 'projectName: \'a\\\\b\', logicalId: \'a-b\''],
  ])('writes the package name %s as a string', (name, expected) => {
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name }))

    expect(createConfig(directory, vi.fn())).toEqual({ ok: true, created: true })

    expect(readFileSync(join(directory, 'checkly.config.ts'), 'utf8'))
      .toBe(`export default { ${expected}, repoUrl: 'https://github.com/acme/web' }`)
  })

  it('reads a package.json that starts with a byte order mark', async () => {
    writeFileSync(join(directory, 'package.json'), '\uFEFF{"name":"web"}')

    createConfig(directory, vi.fn())
    const result = await runDepsInstall(directory, vi.fn(), { skipPrompts: true })

    expect(readFileSync(join(directory, 'checkly.config.ts'), 'utf8')).toContain('projectName: \'web\'')
    expect(result).toEqual({ ok: true, packageJsonUpdated: true, installed: true })
    expect(JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')))
      .toEqual({ name: 'web', devDependencies: { checkly: 'latest' } })
  })
})
