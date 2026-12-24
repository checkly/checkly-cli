import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PlaywrightConfig } from '../../playwright-config.js'
import { PlaywrightConfigExpander } from '../playwright-config-expander.js'

describe('PlaywrightConfigExpander snapshots', () => {
  let root: string

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'pw-snapshots-')))
  })

  afterEach(() => fs.rm(root, { recursive: true, force: true }))

  async function findFiles (config: object, files: string[]): Promise<string[]> {
    for (const file of files) {
      await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true })
      await fs.writeFile(path.join(root, file), '')
    }
    const playwrightConfig = new PlaywrightConfig(path.join(root, 'playwright.config.ts'), config)
    const found = await new PlaywrightConfigExpander().findTestFiles(playwrightConfig, { bundleRoot: root })
    return found.map(file => path.relative(root, file).replaceAll('\\', '/'))
  }

  it.each([
    'a.spec.ts',
    '[id]/a.spec.ts',
    '[slug].spec.ts',
    '(group)/a.spec.ts',
  ])('finds the snapshots of %s', async file => {
    const files = [`tests/${file}`, `tests/${file}-snapshots/a-linux.png`, `tests/${file}-snapshots/menu/open.png`]

    expect(await findFiles({ testDir: 'tests' }, files)).toEqual(expect.arrayContaining(files))
  })

  // The paths are the ones Playwright itself gives the snapshots.
  it.each([
    ['chromium', 'snapshots/chromium/a.spec.ts/a.png'],
    ['Mobile Chrome', 'snapshots/Mobile-Chrome/a.spec.ts/a.png'],
    [undefined, 'snapshots/a.spec.ts/a.png'],
  ])('finds snapshots for a project named %s', async (name, snapshot) => {
    const found = await findFiles({
      testDir: 'tests',
      projects: [{ name, snapshotPathTemplate: 'snapshots{/projectName}/{testFilePath}/{arg}{ext}' }],
    }, ['tests/a.spec.ts', snapshot, 'snapshots/other/a.spec.ts/a.png'])

    expect(found).toContain(snapshot)
    expect(found).not.toContain('snapshots/other/a.spec.ts/a.png')
  })

  it('finds snapshots in the test directory of a project', async () => {
    const files = ['e2e/a.spec.ts', 'e2e/a.spec.ts-snapshots/a.png']

    expect(await findFiles({ projects: [{ name: 'one', testDir: 'e2e' }] }, files)).toEqual(expect.arrayContaining(files))
  })

  it('resolves templates next to a config file that is a symlink', async () => {
    const files = ['a.spec.ts', 'snapshots/a.spec.ts/a.png']
    await fs.mkdir(path.join(root, 'shared'))
    await fs.writeFile(path.join(root, 'shared', 'base.ts'), '')
    await fs.symlink(path.join(root, 'shared', 'base.ts'), path.join(root, 'playwright.config.ts'))

    expect(await findFiles({ snapshotPathTemplate: 'snapshots/{testFilePath}/{arg}{ext}' }, files))
      .toEqual(expect.arrayContaining(files))
  })

  it('does not take the code next to a test for a snapshot', async () => {
    const found = await findFiles({ testDir: 'tests', snapshotPathTemplate: '{testDir}/{testFileDir}/{arg}{ext}' }, [
      'tests/sub/a.spec.ts', 'tests/sub/a.png', 'tests/sub/unused.ts',
    ])

    expect(found).toContain('tests/sub/a.png')
    expect(found).not.toContain('tests/sub/unused.ts')
  })

  it.each([
    [undefined, 'tests/a.spec.ts-snapshots/generated-linux.ts'],
    ['{testFileDir}/__shots__/{arg}{ext}', 'tests/__shots__/generated.js'],
  ])('finds snapshots of generated code with the template %s', async (snapshotPathTemplate, snapshot) => {
    const template = snapshotPathTemplate && `{testDir}/${snapshotPathTemplate}`
    const config = { testDir: 'tests', snapshotPathTemplate: template }

    expect(await findFiles(config, ['tests/a.spec.ts', snapshot])).toContain(snapshot)
  })

  it('warns about snapshots outside the bundle root', async () => {
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const outside = path.join(path.dirname(root), `${path.basename(root)}-outside`)
    try {
      await fs.mkdir(outside)
      await fs.writeFile(path.join(outside, 'a.png'), '')
      const snapshotPathTemplate = `../${path.basename(outside)}/{arg}{ext}`

      expect(await findFiles({ snapshotPathTemplate }, ['a.spec.ts'])).toContain('a.spec.ts')
      expect(write).toHaveBeenCalledWith(expect.stringContaining('skipping 1 snapshot(s)'))
    } finally {
      write.mockRestore()
      await fs.rm(outside, { recursive: true, force: true })
    }
  })

  const template = 'snapshots/{testFileBaseName}/{arg}{ext}'
  it.each([
    ['snapshotPathTemplate', { snapshotPathTemplate: template }],
    ['toHaveScreenshot', { expect: { toHaveScreenshot: { pathTemplate: template } } }],
    ['toMatchAriaSnapshot', { expect: { toMatchAriaSnapshot: { pathTemplate: template } } }],
  ])('uses the %s template of the config, with and without projects', async (_, config) => {
    const files = ['tests/a.spec.ts', 'snapshots/a.spec/a.png', 'snapshots/a.spec/menu/open.png']

    expect(await findFiles({ testDir: 'tests', ...config }, files)).toEqual(expect.arrayContaining(files))
    expect(await findFiles({ testDir: 'tests', ...config, projects: [{ name: 'chromium' }] }, files))
      .toEqual(expect.arrayContaining(files))
  })

  it('finds other snapshots at their default path when only screenshots have a template', async () => {
    const files = ['tests/a.spec.ts', 'tests/a.spec.ts-snapshots/a.txt']
    const config = { testDir: 'tests', expect: { toHaveScreenshot: { pathTemplate: template } } }

    expect(await findFiles(config, files)).toEqual(expect.arrayContaining(files))
  })
})
