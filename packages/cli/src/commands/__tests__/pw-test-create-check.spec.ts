import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../rest/api.js', () => ({}))

import { Session } from '../../constructs/session.js'
import PwTestCommand from '../pw-test.js'
import { createCommandContext } from './helpers/command-context.js'

const CONFIG = `export default {
  projectName: 'p',
  logicalId: 'p',
  checks: {},
}
`

describe('pw-test --create-check', () => {
  let directory: string

  beforeEach(async () => {
    directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'create-check-')))
    await fs.mkdir(path.join(directory, 'sub'))
    vi.spyOn(process, 'cwd').mockReturnValue(directory)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    Session.reset()
    await fs.rm(directory, { recursive: true, force: true })
  })

  const file = (name: string) => path.join(directory, name)
  const createCheck = (config?: string, playwrightFlags = ['--project', 'chromium']) => PwTestCommand.prototype.run.call(createCommandContext({
    command: PwTestCommand,
    parsed: { flags: { config, 'create-check': true } },
    members: { argv: ['--', ...playwrightFlags] },
  }) as any)

  it.each([
    ['in another folder', 'sub/checkly.config.mjs'],
    ['with another name', 'staging.config.mjs'],
  ])('adds the check to the --config file %s and leaves the default config alone', async (_, config) => {
    await fs.writeFile(file('checkly.config.mjs'), CONFIG)
    await fs.writeFile(file(config), CONFIG)
    await fs.writeFile(path.join(path.dirname(file(config)), 'playwright.config.mjs'), 'export default {}')

    await createCheck(file(config))

    const updated = await fs.readFile(file(config), 'utf8')
    expect(updated).toContain('playwright-check-project-chromium')
    expect(updated).toContain('playwrightConfigPath: "./playwright.config.mjs"')
    expect(await fs.readFile(file('checkly.config.mjs'), 'utf8')).toBe(CONFIG)
  })

  it('extends the existing config when --config names a missing file', async () => {
    await fs.writeFile(file('checkly.config.mjs'), CONFIG)
    await fs.writeFile(file('playwright.config.mjs'), 'export default {}')

    await createCheck(file('stagin.config.mjs'))

    const updated = await fs.readFile(file('checkly.config.mjs'), 'utf8')
    expect(updated).toContain('logicalId: \'p\'')
    expect(updated).toContain('playwright-check-project-chromium')
    expect((await fs.readdir(directory)).sort()).toEqual(['checkly.config.mjs', 'playwright.config.mjs', 'sub'])
  })

  it('adds the check to the default config without --config', async () => {
    await fs.writeFile(file('checkly.config.mjs'), CONFIG)
    await fs.writeFile(file('playwright.config.mjs'), 'export default {}')

    await createCheck()

    expect(await fs.readFile(file('checkly.config.mjs'), 'utf8')).toContain('playwright-check-project-chromium')
  })

  it.each([
    ['a string', 'playwrightConfigPath: \'./playwright.config.mjs\''],
    ['an expression', 'playwrightConfigPath: [\'.\', \'playwright.config.mjs\'].join(\'/\')'],
    ['a spread', '...shared'],
  ])('keeps the Playwright config of existing checks, given as %s, when adding a check for another', async (_, option) => {
    const existing = `${option}, playwrightChecks: [{ logicalId: 'main', name: 'Main' }]`
    await fs.writeFile(file('checkly.config.mjs'), 'const shared = { playwrightConfigPath: \'./playwright.config.mjs\' }\n'
    + CONFIG.replace('checks: {}', `checks: { ${existing} }`))

    await createCheck(undefined, ['--config', 'sub/playwright.config.mjs'])

    const updated = await fs.readFile(file('checkly.config.mjs'), 'utf8')
    expect(updated).toContain(option)
    const { default: { checks } } = await import(`${pathToFileURL(file('checkly.config.mjs'))}?updated`)
    expect(checks).toMatchObject({
      playwrightConfigPath: './playwright.config.mjs',
      playwrightChecks: [
        { logicalId: 'main', name: 'Main' },
        { playwrightConfigPath: 'sub/playwright.config.mjs' },
      ],
    })
    expect(checks.playwrightChecks[0]).not.toHaveProperty('playwrightConfigPath')
  })

  it('does not name the Playwright config on the check when the config already has it', async () => {
    await fs.writeFile(file('checkly.config.mjs'),
      CONFIG.replace('checks: {}', 'checks: { playwrightConfigPath: \'./sub/playwright.config.mjs\' }'))

    await createCheck(undefined, ['--config', 'sub/playwright.config.mjs'])

    const updated = await fs.readFile(file('checkly.config.mjs'), 'utf8')
    expect(updated.match(/playwrightConfigPath/g)).toHaveLength(1)
  })
})
