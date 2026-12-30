import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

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
  const createCheck = (config?: string) => PwTestCommand.prototype.run.call(createCommandContext({
    command: PwTestCommand,
    parsed: { flags: { config, 'create-check': true } },
    members: { argv: ['--', '--project', 'chromium'] },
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

  it.each([
    ['has no checks section', CONFIG.replace('  checks: {},\n', '')],
    ['takes its checks from a variable', `const checks = {}\n${CONFIG.replace('checks: {}', 'checks')}`],
    ['takes its Playwright checks from a variable',
      `const list = []\n${CONFIG.replace('checks: {}', 'checks: { playwrightChecks: list }')}`],
    ['already has a check with that logical ID',
      CONFIG.replace('{}', '{ playwrightChecks: [{ logicalId: \'playwright-check-project-chromium\', name: \'a\' }] }')],
  ])('fails and leaves the config alone when it %s', async (_, config) => {
    await fs.writeFile(file('checkly.config.mjs'), config)
    await fs.writeFile(file('playwright.config.mjs'), 'export default {}')
    const context = createCommandContext({
      command: PwTestCommand,
      parsed: { flags: { 'create-check': true } },
      members: { argv: ['--', '--project', 'chromium'] },
    })

    await expect(PwTestCommand.prototype.run.call(context as any)).rejects.toThrow('EXIT_1')

    expect(context.style.longError).toHaveBeenCalledOnce()
    // The spinner holds back what is printed while it runs.
    expect(context.style.actionFailure.mock.invocationCallOrder[0])
      .toBeLessThan(context.style.longError.mock.invocationCallOrder[0])
    expect(await fs.readFile(file('checkly.config.mjs'), 'utf8')).toBe(config)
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
})
