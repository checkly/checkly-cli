import { join } from 'path'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import Init from '../init.js'

vi.mock('../../services/skills', () => {
  const targets: Record<string, string> = {
    'claude': '.claude/skills/checkly',
    'codex': '.agents/skills/checkly',
    'grok-build': '.cursor/skills/checkly',
  }
  const canonical = (platform: string) => platform === 'cursor' ? 'grok-build' : platform
  return {
    PLATFORM_TARGETS: targets,
    canonicalPlatform: canonical,
    resolvePlatformTarget: (platform: string) => targets[canonical(platform)],
    readSkillFile: vi.fn(),
    writeSkillToTarget: vi.fn(),
    findStaleSkills: vi.fn(),
  }
})
vi.mock('../../helpers/onboarding/detect-project', () => ({
  detectProjectContext: vi.fn(),
}))
vi.mock('../../helpers/onboarding/skill-install', () => ({
  runSkillInstallStep: vi.fn(),
  refreshSkill: vi.fn(),
}))
vi.mock('../../helpers/onboarding/boilerplate', () => ({
  runDepsInstall: vi.fn(),
  createConfig: vi.fn(),
  copyChecks: vi.fn(),
}))
vi.mock('../../helpers/onboarding/template-prompt', () => ({
  loadPromptTemplate: vi.fn(),
}))
vi.mock('../../helpers/onboarding/prompt-display', () => ({
  displayStarterPrompt: vi.fn(),
}))
vi.mock('../../helpers/onboarding/messages', () => ({
  greeting: vi.fn(() => 'greeting'),
  footer: vi.fn(() => 'footer'),
  agentFooter: vi.fn(() => 'agent-footer'),
  noSkillWarning: vi.fn(() => 'no-skill-warning'),
  existingProjectFooter: vi.fn(() => 'existing-footer'),
  localCliNote: vi.fn(() => 'local-cli-note'),
}))
vi.mock('../../helpers/cli-mode', () => ({ detectCliMode: vi.fn() }))
vi.mock('../../helpers/onboarding/prompts-helpers', () => ({
  makeOnCancel: vi.fn(() => vi.fn()),
  successMessage: vi.fn((msg: string) => `OK ${msg}`),
}))
vi.mock('prompts', () => ({ default: vi.fn() }))
vi.mock('fs', async importOriginal => {
  const actual = await importOriginal<typeof import('fs')>()
  return { ...actual, writeFileSync: vi.fn() }
})

import { writeFileSync } from 'fs'
import {
  readSkillFile,
  writeSkillToTarget,
} from '../../services/skills.js'
import { detectProjectContext } from '../../helpers/onboarding/detect-project.js'
import {
  runSkillInstallStep,
  refreshSkill,
} from '../../helpers/onboarding/skill-install.js'
import {
  runDepsInstall,
  createConfig,
  copyChecks,
} from '../../helpers/onboarding/boilerplate.js'
import { loadPromptTemplate } from '../../helpers/onboarding/template-prompt.js'
import { displayStarterPrompt } from '../../helpers/onboarding/prompt-display.js'
import {
  greeting,
  existingProjectFooter,
} from '../../helpers/onboarding/messages.js'
import { detectCliMode } from '../../helpers/cli-mode.js'
import prompts from 'prompts'

const mockConfig = {
  version: '1.0.0',
  runHook: vi.fn().mockResolvedValue({ successes: [], failures: [] }),
} as any

function createCommand (...args: string[]) {
  const cmd = new Init(args, mockConfig)
  cmd.log = vi.fn() as any
  cmd.logToStderr = vi.fn() as any
  cmd.exit = vi.fn((code: number) => {
    throw new Error(`EXIT_${code}`)
  }) as any
  return cmd
}

const pristineContext = {
  isExistingProject: true,
  hasPlaywrightConfig: false,
  playwrightConfigPath: null,
  hasChecklyConfig: false,
  hasChecksDir: false,
  hasSkillInstalled: false,
  skillPaths: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(detectCliMode).mockReturnValue('interactive')
  vi.mocked(detectProjectContext).mockImplementation(() => ({
    ...pristineContext,
  }))
  vi.mocked(readSkillFile).mockResolvedValue('# checkly skill')
  vi.mocked(writeSkillToTarget).mockResolvedValue(
    '/project/.claude/skills/checkly/SKILL.md',
  )
  vi.mocked(runSkillInstallStep).mockResolvedValue({
    installed: false,
    platform: null,
    targetPath: null,
  })
  vi.mocked(refreshSkill).mockResolvedValue({
    installed: false,
    targetPath: null,
  })
  vi.mocked(runDepsInstall).mockResolvedValue({
    ok: true,
    packageJsonUpdated: true,
    installed: true,
  })
  vi.mocked(createConfig).mockReturnValue({
    ok: true,
    created: true,
  })
  vi.mocked(copyChecks).mockReturnValue(undefined)
  vi.mocked(loadPromptTemplate).mockResolvedValue('prompt-text')
  vi.mocked(displayStarterPrompt).mockResolvedValue(undefined)
  vi.mocked(prompts).mockResolvedValue({})
})

describe('Init command', () => {
  it('sanitizes generated package names when creating package.json', async () => {
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue('/tmp/My App')
    try {
      vi.mocked(detectProjectContext)
        .mockReturnValueOnce({
          ...pristineContext,
          isExistingProject: false,
        })
        .mockReturnValueOnce(pristineContext)
      vi.mocked(prompts)
        .mockResolvedValueOnce({ createPkg: true })
        .mockResolvedValueOnce({ wantAgent: false })
        .mockResolvedValueOnce({ wantExamples: false })

      const cmd = createCommand()
      await cmd.run()

      expect(vi.mocked(writeFileSync)).toHaveBeenCalledWith(
        join('/tmp/My App', 'package.json'),
        expect.stringContaining('"name": "my-app"'),
      )
    } finally {
      cwdSpy.mockRestore()
    }
  })

  it('exits when no package.json and user declines creation', async () => {
    vi.mocked(detectProjectContext).mockReturnValue({
      ...pristineContext,
      isExistingProject: false,
    })
    vi.mocked(prompts).mockResolvedValue({ createPkg: false })
    const cmd = createCommand()
    await cmd.run()
    expect(runSkillInstallStep).not.toHaveBeenCalled()
  })

  it('creates package.json when missing and user accepts', async () => {
    vi.mocked(detectProjectContext)
      .mockReturnValueOnce({
        ...pristineContext,
        isExistingProject: false,
      })
      .mockReturnValueOnce(pristineContext) // re-detect after creation
    vi.mocked(prompts)
      .mockResolvedValueOnce({ createPkg: true })
      .mockResolvedValueOnce({ wantAgent: false }) // manual path
      .mockResolvedValueOnce({ wantExamples: false }) // no demo checks
    const cmd = createCommand()
    await cmd.run()

    // The interactive wizard has no result to print: all of it is chatter on stderr.
    const logged = vi.mocked(cmd.logToStderr).mock.calls.map(([msg]) => String(msg))
    expect(logged.some(m => m.includes('Created package.json'))).toBe(true)
    expect(greeting).toHaveBeenCalled()
    expect(cmd.log).not.toHaveBeenCalled()
  })

  describe('agent mode', () => {
    const noPackageJson = { ...pristineContext, isExistingProject: false }

    it('creates package.json without prompting when it is missing', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      vi.mocked(detectProjectContext)
        .mockReturnValueOnce(noPackageJson)
        .mockReturnValueOnce(pristineContext) // re-detect after creation
        .mockReturnValueOnce({ ...pristineContext, hasChecklyConfig: true })
        .mockReturnValueOnce({ ...pristineContext, hasChecklyConfig: true })
      const cmd = createCommand()
      await cmd.run()

      expect(prompts).not.toHaveBeenCalled()
      expect(vi.mocked(writeFileSync)).toHaveBeenCalledWith(
        expect.stringMatching(/package\.json$/),
        expect.stringContaining('"private": true'),
      )
      expect(createConfig).toHaveBeenCalled()
      expect(runDepsInstall).toHaveBeenCalled()

      // Agent mode must print exactly one line, and it must be JSON.
      const logged = vi.mocked(cmd.log).mock.calls.map(([msg]) => msg)
      expect(logged).toHaveLength(1)
      const result = JSON.parse(logged[0] as string)
      expect(result.status).toBe('success')
      expect(result.hasChecklyConfig).toBe(true)
      expect(cmd.exit).not.toHaveBeenCalled()
      // The project has its own checkly copy now; the agent must keep using it.
      expect(result.note).toBe('local-cli-note')
    })

    it('prints a JSON error when package.json cannot be created', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      vi.mocked(detectProjectContext).mockReturnValue(noPackageJson)
      vi.mocked(writeFileSync).mockImplementationOnce(() => {
        throw new Error('EACCES: permission denied')
      })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(createConfig).not.toHaveBeenCalled()
      expect(runSkillInstallStep).not.toHaveBeenCalled()
      const logged = vi.mocked(cmd.log).mock.calls.map(([msg]) => msg)
      expect(logged).toHaveLength(1)
      const result = JSON.parse(logged[0] as string)
      expect(result.status).toBe('error')
      expect(result.message).toContain('Could not create package.json')
      expect(result.message).toContain('EACCES')
    })

    it('outputs JSON, no greeting', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      vi.mocked(detectProjectContext)
        .mockReturnValueOnce(pristineContext)
        .mockReturnValueOnce({
          ...pristineContext,
          hasChecklyConfig: true,
        })
        .mockReturnValueOnce({
          ...pristineContext,
          hasChecklyConfig: true,
        })
      vi.mocked(runSkillInstallStep).mockResolvedValue({
        installed: true,
        platform: 'claude',
        targetPath: '/t',
      })
      const cmd = createCommand()
      await cmd.run()
      expect(greeting).not.toHaveBeenCalled()
      const jsonCall = vi.mocked(cmd.log).mock.calls.find(
        ([msg]) =>
          typeof msg === 'string' && msg.includes('"status":"success"'),
      )
      expect(jsonCall).toBeDefined()
      expect(jsonCall?.[0]).toContain('"hasChecklyConfig":true')
    })

    it('skips config and deps if already configured', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      vi.mocked(detectProjectContext).mockReturnValue({
        ...pristineContext,
        hasChecklyConfig: true,
      })
      const cmd = createCommand()
      await cmd.run()
      expect(createConfig).not.toHaveBeenCalled()
      expect(runDepsInstall).not.toHaveBeenCalled()
    })

    it('prints a JSON error and exits 1 when the config cannot be created', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      vi.mocked(createConfig).mockReturnValue({
        ok: false,
        created: false,
      })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(runDepsInstall).not.toHaveBeenCalled()
      expect(cmd.log).toHaveBeenCalledTimes(1)
      expect(JSON.parse(vi.mocked(cmd.log).mock.calls[0][0] as string)).toEqual({
        status: 'error',
        message: 'Could not create checkly.config.ts',
      })
    })

    it('prints a JSON error and exits 1 when dependencies cannot be installed', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      vi.mocked(runDepsInstall).mockResolvedValue({
        ok: false,
        packageJsonUpdated: false,
        installed: false,
      })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(cmd.log).toHaveBeenCalledTimes(1)
      expect(JSON.parse(vi.mocked(cmd.log).mock.calls[0][0] as string)).toEqual({
        status: 'error',
        message: 'Could not install dependencies',
      })
    })

    it('prints a JSON error and exits 1 when the --target skill cannot be installed', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      vi.mocked(writeSkillToTarget).mockRejectedValue(new Error('EACCES: permission denied'))
      const cmd = createCommand('--target', 'claude')
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(cmd.log).toHaveBeenCalledTimes(1)
      const result = JSON.parse(vi.mocked(cmd.log).mock.calls[0][0] as string)
      expect(result.status).toBe('error')
      expect(result.message).toContain('EACCES')
    })

    it('prints one JSON error and exits 1 when a step throws', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      vi.mocked(runSkillInstallStep).mockRejectedValue(new Error('boom'))
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(cmd.log).toHaveBeenCalledTimes(1)
      expect(JSON.parse(vi.mocked(cmd.log).mock.calls[0][0] as string)).toEqual({
        status: 'error',
        message: 'boom',
      })
    })

    it('still succeeds when the automatic skill install finds nothing to install', async () => {
      // The automatic install is best-effort, unlike an explicit --target.
      vi.mocked(detectCliMode).mockReturnValue('agent')
      const cmd = createCommand()
      await cmd.run()

      expect(cmd.exit).not.toHaveBeenCalled()
      const result = JSON.parse(vi.mocked(cmd.log).mock.calls[0][0] as string)
      expect(result.status).toBe('success')
      expect(result.skillInstalled).toBe(false)
    })

    it('rejects an unknown --target without printing JSON', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      const cmd = createCommand('--target', 'nope')
      await expect(cmd.run()).rejects.toThrow('Unknown target "nope"')

      expect(cmd.log).not.toHaveBeenCalled()
    })

    it('reuses the explicit --target install instead of auto-installing again', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      vi.mocked(detectProjectContext)
        .mockReturnValueOnce(pristineContext)
        .mockReturnValueOnce({
          ...pristineContext,
          hasSkillInstalled: true,
          skillPaths: ['/project/.claude/skills/checkly/SKILL.md'],
        })
        .mockReturnValueOnce({
          ...pristineContext,
          hasSkillInstalled: true,
          skillPaths: ['/project/.claude/skills/checkly/SKILL.md'],
          hasChecklyConfig: true,
        })

      const cmd = createCommand('--target', 'claude')
      await cmd.run()

      expect(runSkillInstallStep).not.toHaveBeenCalled()
      const jsonCall = vi.mocked(cmd.log).mock.calls.find(
        ([msg]) =>
          typeof msg === 'string' && msg.includes('"status":"success"'),
      )
      expect(jsonCall?.[0]).toContain('"skillPlatform":"claude"')
      // The explicit install's status line is chatter; stdout holds only the JSON.
      expect(cmd.log).toHaveBeenCalledTimes(1)
      expect(vi.mocked(cmd.logToStderr).mock.calls.map(([msg]) => String(msg)))
        .toContainEqual(expect.stringContaining('Installed Checkly skill'))
    })

    it('installs the former --target cursor for Grok Build and reports the current name', async () => {
      const installed = {
        ...pristineContext,
        hasSkillInstalled: true,
        skillPaths: ['/project/.cursor/skills/checkly/SKILL.md'],
      }
      vi.mocked(detectCliMode).mockReturnValue('agent')
      vi.mocked(detectProjectContext)
        .mockReturnValueOnce(pristineContext)
        .mockReturnValueOnce(installed)
        .mockReturnValueOnce({ ...installed, hasChecklyConfig: true })

      const cmd = createCommand('--target', 'cursor')
      await cmd.run()

      expect(writeSkillToTarget).toHaveBeenCalledWith('.cursor/skills/checkly', expect.anything())
      const jsonCall = vi.mocked(cmd.log).mock.calls.find(
        ([msg]) => typeof msg === 'string' && msg.includes('"status":"success"'),
      )
      expect(jsonCall?.[0]).toContain('"skillPlatform":"grok-build"')
    })
  })

  describe('CI mode', () => {
    it('creates package.json without prompting when it is missing', async () => {
      vi.mocked(detectCliMode).mockReturnValue('ci')
      vi.mocked(detectProjectContext)
        .mockReturnValueOnce({ ...pristineContext, isExistingProject: false })
        .mockReturnValue(pristineContext)
      const cmd = createCommand()
      await cmd.run()

      expect(prompts).not.toHaveBeenCalled()
      expect(vi.mocked(writeFileSync)).toHaveBeenCalledWith(
        expect.stringMatching(/package\.json$/),
        expect.stringContaining('"private": true'),
      )
      expect(createConfig).toHaveBeenCalled()
      expect(runDepsInstall).toHaveBeenCalledWith(
        expect.any(String), expect.any(Function), { skipPrompts: true },
      )
      expect(greeting).not.toHaveBeenCalled()
      const logged = vi.mocked(cmd.logToStderr).mock.calls.map(([msg]) => String(msg))
      expect(logged.some(m => m.includes('Created package.json'))).toBe(true)
      expect(logged.some(m => m.includes('local-cli-note'))).toBe(true)
      expect(logged.some(m => m.includes('npx checkly skills install'))).toBe(true)
      expect(cmd.log).not.toHaveBeenCalled()
    })

    it('does not create package.json when one exists', async () => {
      vi.mocked(detectCliMode).mockReturnValue('ci')
      const cmd = createCommand()
      await cmd.run()
      expect(vi.mocked(writeFileSync)).not.toHaveBeenCalled()
      expect(createConfig).toHaveBeenCalled()
      expect(cmd.exit).not.toHaveBeenCalled()
    })

    it('exits 1 when setup fails', async () => {
      vi.mocked(detectCliMode).mockReturnValue('ci')
      vi.mocked(runDepsInstall).mockResolvedValue({
        ok: false,
        packageJsonUpdated: false,
        installed: false,
      })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(cmd.log).not.toHaveBeenCalled()
      expect(vi.mocked(cmd.logToStderr).mock.calls.map(([msg]) => String(msg)))
        .toContainEqual(expect.stringContaining('Could not install dependencies'))
    })

    it('exits 1 when the --target skill cannot be installed', async () => {
      vi.mocked(detectCliMode).mockReturnValue('ci')
      vi.mocked(writeSkillToTarget).mockRejectedValue(new Error('EACCES: permission denied'))
      const cmd = createCommand('--target', 'claude')
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(cmd.log).not.toHaveBeenCalled()
      expect(vi.mocked(cmd.logToStderr).mock.calls.map(([msg]) => String(msg)))
        .toContainEqual(expect.stringContaining('Could not install skill: EACCES'))
    })
  })

  describe('existing Checkly project', () => {
    const existingContext = {
      ...pristineContext,
      hasChecklyConfig: true,
      hasChecksDir: true,
    }

    it('has skill: refreshes silently, shows footer, no prompt', async () => {
      vi.mocked(detectProjectContext).mockReturnValue({
        ...existingContext,
        hasSkillInstalled: true,
        skillPaths: ['/p/.claude/skills/checkly/SKILL.md'],
      })
      const cmd = createCommand()
      await cmd.run()
      expect(refreshSkill).toHaveBeenCalled()
      expect(existingProjectFooter).toHaveBeenCalled()
      expect(displayStarterPrompt).not.toHaveBeenCalled()
      expect(loadPromptTemplate).not.toHaveBeenCalled()
    })

    it('has multiple skills: refreshes and reports each installed directory', async () => {
      vi.mocked(detectProjectContext).mockReturnValue({
        ...existingContext,
        hasSkillInstalled: true,
        skillPaths: [
          '/p/.agents/skills/checkly/SKILL.md',
          '/p/.continue/skills/checkly/SKILL.md',
        ],
      })
      vi.mocked(refreshSkill)
        .mockResolvedValueOnce({ installed: true, targetPath: '/p/.agents/skills/checkly/SKILL.md' })
        .mockResolvedValueOnce({ installed: true, targetPath: '/p/.continue/skills/checkly/SKILL.md' })

      const cmd = createCommand()
      await cmd.run()

      expect(refreshSkill).toHaveBeenCalledTimes(2)
      expect(refreshSkill).toHaveBeenCalledWith('/p/.agents/skills/checkly/SKILL.md', expect.anything())
      expect(refreshSkill).toHaveBeenCalledWith('/p/.continue/skills/checkly/SKILL.md', expect.anything())

      const logged = vi.mocked(cmd.logToStderr).mock.calls.map(([msg]) => msg)
      expect(logged.some(m => typeof m === 'string' && m.includes('/p/.agents/skills/checkly/SKILL.md'))).toBe(true)
      expect(logged.some(m => typeof m === 'string' && m.includes('/p/.continue/skills/checkly/SKILL.md'))).toBe(true)
    })

    it('no skill + installs: shows footer, no prompt', async () => {
      vi.mocked(detectProjectContext).mockReturnValue(existingContext)
      vi.mocked(runSkillInstallStep).mockResolvedValue({
        installed: true,
        platform: 'windsurf',
        targetPath: '/t',
      })
      const cmd = createCommand()
      await cmd.run()
      expect(existingProjectFooter).toHaveBeenCalled()
      // No starter prompt for existing projects
      expect(displayStarterPrompt).not.toHaveBeenCalled()
      expect(loadPromptTemplate).not.toHaveBeenCalled()
    })

    it('no skill + declines: shows footer', async () => {
      vi.mocked(detectProjectContext).mockReturnValue(existingContext)
      const cmd = createCommand()
      await cmd.run()
      expect(existingProjectFooter).toHaveBeenCalled()
      expect(displayStarterPrompt).not.toHaveBeenCalled()
    })

    it('explicit --target skips the follow-up skill step', async () => {
      vi.mocked(detectProjectContext)
        .mockReturnValueOnce(existingContext)
        .mockReturnValueOnce({
          ...existingContext,
          hasSkillInstalled: true,
          skillPaths: ['/project/.claude/skills/checkly/SKILL.md'],
        })
      const cmd = createCommand('--target', 'claude')
      await cmd.run()

      expect(runSkillInstallStep).not.toHaveBeenCalled()
      expect(refreshSkill).not.toHaveBeenCalled()
      expect(existingProjectFooter).toHaveBeenCalled()
    })
  })
})
