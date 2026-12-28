import { join } from 'path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('fs/promises', () => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
  access: vi.fn(),
}))

vi.mock('prompts', () => ({
  default: vi.fn(() => Promise.resolve({})),
}))

vi.mock('../../../helpers/cli-mode', async importOriginal => ({
  ...await importOriginal<typeof import('../../../helpers/cli-mode.js')>(),
  detectCliMode: vi.fn(),
  detectOperator: vi.fn(),
  isPersonAtTerminal: vi.fn(),
}))

import { access, mkdir, readFile, writeFile } from 'fs/promises'
import prompts from 'prompts'
import { detectCliMode, detectOperator, isPersonAtTerminal } from '../../../helpers/cli-mode.js'
import SkillsInstall from '../install.js'

const SKILL_CONTENT = '# Test Skill Content\nThis is a test skill.'

const mockConfig = {
  runHook: vi.fn().mockResolvedValue({ successes: [], failures: [] }),
} as any

function createCommand (...args: string[]) {
  const cmd = new SkillsInstall(args, mockConfig)
  cmd.log = vi.fn() as any
  cmd.logToStderr = vi.fn() as any
  return cmd
}

function getLogged (cmd: SkillsInstall): string[] {
  return (cmd.log as ReturnType<typeof vi.fn>).mock.calls.map(
    (call: string[]) => call[0],
  )
}

// Guidance, cancellations, and skips are not the result: they go to stderr.
function getNotes (cmd: SkillsInstall): string[] {
  return (cmd.logToStderr as ReturnType<typeof vi.fn>).mock.calls.map(
    (call: string[]) => call[0],
  )
}

describe('skills install', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(readFile).mockResolvedValue(SKILL_CONTENT)
    vi.mocked(writeFile).mockResolvedValue(undefined)
    vi.mocked(mkdir).mockResolvedValue(undefined)
    // File does not exist by default
    vi.mocked(access).mockRejectedValue(new Error('ENOENT'))
    vi.mocked(detectCliMode).mockReturnValue('interactive')
    vi.mocked(detectOperator).mockReturnValue('manual')
    vi.mocked(isPersonAtTerminal).mockReturnValue(true)
  })

  describe('--target flag', () => {
    it('installs to claude target', async () => {
      const cmd = createCommand('--target', 'claude', '--force')

      await cmd.run()

      const expectedDir = join(process.cwd(), '.claude/skills/checkly')
      expect(mkdir).toHaveBeenCalledWith(expectedDir, { recursive: true })
      expect(writeFile).toHaveBeenCalledWith(
        join(expectedDir, 'SKILL.md'),
        SKILL_CONTENT,
        'utf8',
      )
      expect(getLogged(cmd).some(m => m.includes('Installed Checkly agent skill to:'))).toBe(true)
    })

    it('installs to grok-build target', async () => {
      const cmd = createCommand('--target', 'grok-build', '--force')

      await cmd.run()

      const expectedDir = join(process.cwd(), '.cursor/skills/checkly')
      expect(writeFile).toHaveBeenCalledWith(
        join(expectedDir, 'SKILL.md'),
        SKILL_CONTENT,
        'utf8',
      )
    })

    it('still accepts the former cursor target', async () => {
      const cmd = createCommand('--target', 'cursor', '--force')

      await cmd.run()

      const expectedDir = join(process.cwd(), '.cursor/skills/checkly')
      expect(writeFile).toHaveBeenCalledWith(
        join(expectedDir, 'SKILL.md'),
        SKILL_CONTENT,
        'utf8',
      )
    })

    it('installs to windsurf target', async () => {
      const cmd = createCommand('--target', 'windsurf', '--force')

      await cmd.run()

      const expectedDir = join(process.cwd(), '.windsurf/skills/checkly')
      expect(writeFile).toHaveBeenCalledWith(
        join(expectedDir, 'SKILL.md'),
        SKILL_CONTENT,
        'utf8',
      )
    })

    it('installs to github-copilot target', async () => {
      const cmd = createCommand('--target', 'github-copilot', '--force')

      await cmd.run()

      const expectedDir = join(process.cwd(), '.agents/skills/checkly')
      expect(writeFile).toHaveBeenCalledWith(
        join(expectedDir, 'SKILL.md'),
        SKILL_CONTENT,
        'utf8',
      )
    })

    it('installs to goose target', async () => {
      const cmd = createCommand('--target', 'goose', '--force')

      await cmd.run()

      const expectedDir = join(process.cwd(), '.goose/skills/checkly')
      expect(writeFile).toHaveBeenCalledWith(
        join(expectedDir, 'SKILL.md'),
        SKILL_CONTENT,
        'utf8',
      )
    })

    it('installs to kiro target', async () => {
      const cmd = createCommand('--target', 'kiro', '--force')

      await cmd.run()

      const expectedDir = join(process.cwd(), '.kiro/skills/checkly')
      expect(writeFile).toHaveBeenCalledWith(
        join(expectedDir, 'SKILL.md'),
        SKILL_CONTENT,
        'utf8',
      )
    })

    it('installs to continue target', async () => {
      const cmd = createCommand('--target', 'continue', '--force')

      await cmd.run()

      const expectedDir = join(process.cwd(), '.continue/skills/checkly')
      expect(writeFile).toHaveBeenCalledWith(
        join(expectedDir, 'SKILL.md'),
        SKILL_CONTENT,
        'utf8',
      )
    })

    it('errors on unknown target', async () => {
      const cmd = createCommand('--target', 'unknown', '--force')

      await expect(cmd.run()).rejects.toThrow('Unknown target "unknown"')
    })
  })

  describe('--path flag', () => {
    it('installs to custom directory', async () => {
      const cmd = createCommand('--path', 'custom/dir', '--force')

      await cmd.run()

      const expectedDir = join(process.cwd(), 'custom/dir')
      expect(mkdir).toHaveBeenCalledWith(expectedDir, { recursive: true })
      expect(writeFile).toHaveBeenCalledWith(
        join(expectedDir, 'SKILL.md'),
        SKILL_CONTENT,
        'utf8',
      )
    })
  })

  describe('error paths', () => {
    it('errors when skill source file cannot be read', async () => {
      vi.mocked(readFile).mockRejectedValue(new Error('ENOENT'))
      const cmd = createCommand('--target', 'claude', '--force')

      await expect(cmd.run()).rejects.toMatchObject({
        message: expect.stringContaining('Failed to read skill file'),
        oclif: { exit: 1 },
      })
    })

    it('errors when target directory cannot be created', async () => {
      vi.mocked(mkdir).mockRejectedValue(new Error('EACCES'))
      const cmd = createCommand('--target', 'claude', '--force')

      await expect(cmd.run()).rejects.toThrow('Failed to create directory')
    })

    it('errors when skill file cannot be written', async () => {
      vi.mocked(writeFile).mockRejectedValue(new Error('EACCES'))
      const cmd = createCommand('--target', 'claude', '--force')

      await expect(cmd.run()).rejects.toMatchObject({
        message: expect.stringContaining('Failed to write skill file'),
        oclif: { exit: 1 },
      })
    })
  })

  describe('flag exclusivity', () => {
    it('errors when both --target and --path are provided', async () => {
      const cmd = createCommand('--target', 'claude', '--path', 'custom/dir')

      await expect(cmd.run()).rejects.toThrow(/cannot also be provided when using/)
    })
  })

  describe('overwrite confirmation', () => {
    it('skips writing when user declines overwrite', async () => {
      vi.mocked(access).mockResolvedValue(undefined)
      vi.mocked(prompts).mockResolvedValueOnce({ overwrite: false })

      const cmd = createCommand('--target', 'claude')

      await cmd.run()

      expect(writeFile).not.toHaveBeenCalled()
      expect(getNotes(cmd).some(m => m.includes('Skipped'))).toBe(true)
    })

    it('overwrites when user confirms', async () => {
      vi.mocked(access).mockResolvedValue(undefined)
      vi.mocked(prompts).mockResolvedValueOnce({ overwrite: true })

      const cmd = createCommand('--target', 'claude')

      await cmd.run()

      expect(writeFile).toHaveBeenCalled()
    })

    it('skips confirmation with --force', async () => {
      vi.mocked(access).mockResolvedValue(undefined)

      const cmd = createCommand('--target', 'claude', '--force')

      await cmd.run()

      expect(prompts).not.toHaveBeenCalled()
      expect(writeFile).toHaveBeenCalled()
    })
  })

  describe('non-interactive mode', () => {
    beforeEach(() => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      vi.mocked(detectOperator).mockReturnValue('claude-code')
      vi.mocked(isPersonAtTerminal).mockReturnValue(false)
    })

    it.each([
      ['claude-code', '.claude/skills/checkly'],
      ['claude-code-2-1-273-agent', '.claude/skills/checkly'],
      ['codex-cli', '.agents/skills/checkly'],
      ['grok-build', '.cursor/skills/checkly'],
    ])('installs for the detected agent %s when no flags are provided', async (operator, dir) => {
      vi.mocked(detectOperator).mockReturnValue(operator)

      const cmd = createCommand()

      await cmd.run()

      const expectedPath = join(process.cwd(), dir, 'SKILL.md')
      expect(prompts).not.toHaveBeenCalled()
      expect(writeFile).toHaveBeenCalledExactlyOnceWith(expectedPath, SKILL_CONTENT, 'utf8')
      expect(getLogged(cmd)[0]).toContain(`Installed Checkly agent skill to: ${expectedPath}`)
    })

    it('prefers --target over the detected agent', async () => {
      const cmd = createCommand('--target', 'codex')

      await cmd.run()

      expect(writeFile).toHaveBeenCalledExactlyOnceWith(
        join(process.cwd(), '.agents/skills/checkly', 'SKILL.md'),
        SKILL_CONTENT,
        'utf8',
      )
    })

    it('keeps an existing skill of the detected agent without --force', async () => {
      vi.mocked(access).mockResolvedValue(undefined)

      const cmd = createCommand()

      await cmd.run()

      expect(writeFile).not.toHaveBeenCalled()
      expect(getNotes(cmd).some(m => m.includes('Use --force to overwrite'))).toBe(true)
    })

    it('overwrites an existing skill of the detected agent with --force', async () => {
      vi.mocked(access).mockResolvedValue(undefined)

      const cmd = createCommand('--force')

      await cmd.run()

      expect(writeFile).toHaveBeenCalledOnce()
    })

    it.each([
      ['an agent without a known skill folder', 'agent', 'my-agent'],
      ['ci', 'ci', 'github-actions'],
      ['a script without a terminal', 'interactive', 'manual'],
    ] as const)('lists the targets and fails for %s when no flags are provided', async (_, mode, operator) => {
      vi.mocked(detectCliMode).mockReturnValue(mode)
      vi.mocked(detectOperator).mockReturnValue(operator)

      const cmd = createCommand()

      await expect(cmd.run()).rejects.toMatchObject({
        message: expect.stringContaining('No skill was installed'),
        oclif: { exit: 2 },
      })

      expect(getLogged(cmd)).toEqual([])
      const logged = getNotes(cmd)
      expect(logged.some(m => m.includes('--target claude'))).toBe(true)
      expect(logged.some(m => m.includes('--target grok-build'))).toBe(true)
      expect(logged.some(m => m.includes('--target cursor'))).toBe(false)
      expect(logged.some(m => m.includes('--target windsurf'))).toBe(true)
      expect(logged.some(m => m.includes('--target github-copilot'))).toBe(true)
      expect(logged.some(m => m.includes('--target goose'))).toBe(true)
      expect(logged.some(m => m.includes('--path'))).toBe(true)
      expect(prompts).not.toHaveBeenCalled()
      expect(writeFile).not.toHaveBeenCalled()
    })

    it('installs without prompting when file does not exist', async () => {
      const cmd = createCommand('--target', 'claude')

      await cmd.run()

      const expectedDir = join(process.cwd(), '.claude/skills/checkly')
      expect(prompts).not.toHaveBeenCalled()
      expect(writeFile).toHaveBeenCalledWith(
        join(expectedDir, 'SKILL.md'),
        SKILL_CONTENT,
        'utf8',
      )
      expect(getLogged(cmd).some(m => m.includes('Installed Checkly agent skill to:'))).toBe(true)
    })

    it('skips with warning when file already exists', async () => {
      vi.mocked(access).mockResolvedValue(undefined)

      const cmd = createCommand('--target', 'claude')

      await cmd.run()

      expect(prompts).not.toHaveBeenCalled()
      expect(writeFile).not.toHaveBeenCalled()
      expect(getNotes(cmd).some(m => m.includes('--force'))).toBe(true)
    })
  })

  describe('interactive mode', () => {
    it('cancels when user selects nothing', async () => {
      vi.mocked(prompts).mockResolvedValueOnce({ platform: undefined })

      const cmd = createCommand()

      await cmd.run()

      expect(getNotes(cmd).some(m => m.includes('Cancelled. No skill file written.'))).toBe(true)
      expect(writeFile).not.toHaveBeenCalled()
    })

    it('installs to selected platform directory', async () => {
      vi.mocked(prompts).mockResolvedValueOnce({ platform: 'claude' })

      const cmd = createCommand()

      await cmd.run()

      const expectedDir = join(process.cwd(), '.claude/skills/checkly')
      expect(writeFile).toHaveBeenCalledWith(
        join(expectedDir, 'SKILL.md'),
        SKILL_CONTENT,
        'utf8',
      )
    })

    it('prompts for custom path when selected', async () => {
      vi.mocked(prompts)
        .mockResolvedValueOnce({ platform: '__custom__' })
        .mockResolvedValueOnce({ customPath: 'my/custom/dir' })

      const cmd = createCommand()

      await cmd.run()

      const expectedDir = join(process.cwd(), 'my/custom/dir')
      expect(writeFile).toHaveBeenCalledWith(
        join(expectedDir, 'SKILL.md'),
        SKILL_CONTENT,
        'utf8',
      )
    })

    it('cancels when custom path is empty', async () => {
      vi.mocked(prompts)
        .mockResolvedValueOnce({ platform: '__custom__' })
        .mockResolvedValueOnce({ customPath: '' })

      const cmd = createCommand()

      await cmd.run()

      expect(getNotes(cmd).some(m => m.includes('Cancelled. No skill file written.'))).toBe(true)
      expect(writeFile).not.toHaveBeenCalled()
    })
  })
})
