import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { Session } from '../session.js'

describe('Session.loadPlaywrightConfig()', () => {
  let directory: string

  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(tmpdir(), 'load-playwright-config-'))
    await fs.writeFile(path.join(directory, 'dir.ts'), 'export const testDir: string = "./e2e"')
  })

  afterEach(() => fs.rm(directory, { recursive: true, force: true }))

  async function load (type: string, content: string, fileName = 'playwright.config.js') {
    await fs.writeFile(path.join(directory, 'package.json'), JSON.stringify({ type }))
    await fs.writeFile(path.join(directory, fileName), content)
    return await Session.loadPlaywrightConfig(path.join(directory, fileName))
  }

  it.each([
    ['commonjs', 'module.exports = { testDir: "./e2e" }'],
    ['module', 'export default { testDir: "./e2e" }'],
    ['commonjs', 'export default { testDir: "./e2e" }'],
    ['commonjs', 'import { testDir } from "./dir"\nexport default { testDir }'],
  ])('loads a JavaScript config in a "%s" package: %s', async (type, content) => {
    expect(await load(type, content)).toEqual({ testDir: './e2e' })
  })

  it('reports a syntax error in the config', async () => {
    await expect(load('commonjs', 'export default { testDir: }')).rejects.toThrow('Error loading file')
  })

  it('reports a missing import of the config', async () => {
    await expect(load('module', 'import "./missing.js"')).rejects.toThrow('missing.js')
  })
})
