import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../services/skills.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../services/skills.js')>(),
  readSkillFile: () => Promise.resolve('the skill'),
}))
vi.mock('../../../helpers/cli-mode.js', () => ({ detectCliMode: () => 'ci' }))

import SkillsInstall from '../install.js'

describe('skills install --path', () => {
  let root: string
  let project: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'skills-install-'))
    project = join(root, 'project')
    await mkdir(project)
    vi.spyOn(process, 'cwd').mockReturnValue(project)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })

  async function install (path: string) {
    const command = new SkillsInstall(['--path', path], { runHook: () => Promise.resolve({}) } as any)
    vi.spyOn(command, 'log').mockReturnValue()
    vi.spyOn(command, 'logToStderr').mockReturnValue()
    await command.run()
  }

  it.each(['skills', './skills', '../skills'])('installs to %s, relative to the current folder', async path => {
    await install(path)
    expect(await readFile(join(project, path, 'SKILL.md'), 'utf8')).toBe('the skill')
  })

  it('installs to an absolute path', async () => {
    await install(join(root, 'home', 'skills'))
    expect(await readFile(join(root, 'home', 'skills', 'SKILL.md'), 'utf8')).toBe('the skill')
    expect(await readdir(project)).toEqual([])
  })

  it('does not overwrite an existing skill at an absolute path', async () => {
    await writeFile(join(root, 'SKILL.md'), 'edited by hand')
    await install(root)
    expect(await readFile(join(root, 'SKILL.md'), 'utf8')).toBe('edited by hand')
  })
})
