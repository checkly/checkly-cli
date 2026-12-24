import fs from 'node:fs/promises'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { FixtureSandbox } from '../../testing/fixture-sandbox.js'

// Runs the CLI, as Vitest would compile the configs that Node cannot load.
describe('Session.loadPlaywrightConfig()', { timeout: 45_000 }, () => {
  let sandbox: FixtureSandbox

  beforeAll(async () => {
    sandbox = await FixtureSandbox.create({ template: 'playwright' })
    await fs.mkdir(sandbox.abspath('e2e'), { recursive: true })
    await fs.writeFile(sandbox.abspath('e2e', 'a.spec.js'), '')
    await fs.writeFile(sandbox.abspath('dir.js'), 'export const testDir = "./e2e"')
  }, 180_000)

  afterAll(async () => {
    await sandbox?.destroy()
  })

  async function parse (type: string, config: string) {
    const packageJson = JSON.parse(await fs.readFile(sandbox.abspath('package.json'), 'utf8'))
    await fs.writeFile(sandbox.abspath('package.json'), JSON.stringify({ ...packageJson, type }))
    await fs.writeFile(sandbox.abspath('playwright.config.js'), config)
    return await sandbox.run('pnpm', [
      'checkly', 'debug', 'parse-playwright-config', '--file', sandbox.abspath('playwright.config.js'),
    ], { reject: false })
  }

  it.each([
    ['commonjs', 'module.exports = { testDir: "./e2e" }'],
    ['module', 'export default { testDir: "./e2e" }'],
    ['commonjs', 'export default { testDir: "./e2e" }'],
    ['commonjs', 'import { testDir } from "./dir.js"\nexport default { testDir }'],
  ])('loads a JavaScript config in a "%s" package: %s', async (type, config) => {
    const { exitCode, stdout } = await parse(type, config)

    expect(exitCode).toBe(0)
    expect(stdout).toContain('a.spec.js')
  })

  it.each([
    ['a syntax error', 'export default { testDir: }', 'playwright.config.js'],
    ['an error the config throws', 'throw new Error("MISSING ENV"); export default {}', 'Error: MISSING ENV'],
    ['a missing import', 'import "./missing.js"; export default {}', 'missing.js'],
  ])('reports %s', async (_, config, message) => {
    const { exitCode, stderr } = await parse('commonjs', config)

    expect(exitCode).not.toBe(0)
    expect(stderr).toContain(message)
    expect(stderr).not.toContain('outside a module')
  })
})
