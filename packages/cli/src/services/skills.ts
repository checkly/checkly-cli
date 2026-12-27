import chalk from 'chalk'
import { existsSync } from 'fs'
import { mkdir, readFile, writeFile } from 'fs/promises'
import { join, dirname, resolve } from 'path'
import { fileURLToPath } from 'node:url'
import { prompt } from '../helpers/prompts.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

export const SKILL_FILE_PATH = join(__dirname, '../ai-context/public-skills/checkly/SKILL.md')
const SKILL_FILENAME = 'SKILL.md'

export const PLATFORM_TARGETS: Record<string, string> = {
  'amp': '.agents/skills/checkly',
  'antigravity': '.agents/skills/checkly',
  'claude': '.claude/skills/checkly',
  'cline': '.agents/skills/checkly',
  'codex': '.agents/skills/checkly',
  'continue': '.continue/skills/checkly',
  'devin': '.agents/skills/checkly',
  'gemini-cli': '.agents/skills/checkly',
  'github-copilot': '.agents/skills/checkly',
  'goose': '.goose/skills/checkly',
  // Formerly Cursor. The desktop app, Cloud Agents and Automations read project
  // skills from .cursor/skills/, and so does the terminal app (`grok`), unless
  // the user turns that off (compat.cursor.skills).
  'grok-build': '.cursor/skills/checkly',
  'kilo-code': '.agents/skills/checkly',
  'kiro': '.kiro/skills/checkly',
  'mistral-vibe': '.agents/skills/checkly',
  'opencode': '.agents/skills/checkly',
  'roo': '.roo/skills/checkly',
  'windsurf': '.windsurf/skills/checkly',
  'zed': '.agents/skills/checkly',
}

// Former platform names. --target still accepts them, so existing scripts and
// agent instructions keep working. Help no longer lists them as targets.
export const PLATFORM_ALIASES: Record<string, string> = {
  cursor: 'grok-build',
}

// Returns the current platform name for a name or a former alias.
export function canonicalPlatform (platform: string): string {
  return PLATFORM_ALIASES[platform] ?? platform
}

// Returns the install directory for a platform name or a former alias.
export function resolvePlatformTarget (platform: string): string | undefined {
  return PLATFORM_TARGETS[canonicalPlatform(platform)]
}

// Multiple platforms share the same target dir (e.g. .agents/skills/checkly),
// so dedupe before comparing to avoid reporting the same file twice.
const SKILL_DIRECTORIES = [...new Set(Object.values(PLATFORM_TARGETS))]

export async function readSkillFile (): Promise<string> {
  try {
    return await readFile(SKILL_FILE_PATH, 'utf8')
  } catch {
    throw new Error(`Failed to read skill file at ${SKILL_FILE_PATH}`)
  }
}

export async function writeSkillToTarget (targetDir: string, content: string): Promise<string> {
  const absoluteDir = resolve(process.cwd(), targetDir)
  const targetPath = join(absoluteDir, SKILL_FILENAME)

  try {
    await mkdir(absoluteDir, { recursive: true })
  } catch {
    throw new Error(`Failed to create directory ${absoluteDir}`)
  }

  try {
    await writeFile(targetPath, content, 'utf8')
  } catch {
    throw new Error(`Failed to write skill file to ${targetPath}`)
  }

  return targetPath
}

export function formatPlatformName (platform: string): string {
  return platform
    .split('-')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

// Adds the former name, for people who still know the agent by it.
function platformTitle (platform: string): string {
  const name = formatPlatformName(platform)
  const former = Object.keys(PLATFORM_ALIASES).find(alias => PLATFORM_ALIASES[alias] === platform)
  return former ? `${name}, formerly ${formatPlatformName(former)}` : name
}

export async function promptForPlatformTarget (
  onCancel?: () => void,
): Promise<string | undefined> {
  const choices = [
    ...Object.entries(PLATFORM_TARGETS).map(([platform, dir]) => ({
      title: `${platformTitle(platform)} ${chalk.dim(`(${dir}/)`)}`,
      value: platform,
    })),
    {
      title: 'Custom path',
      value: '__custom__',
    },
  ]

  const promptOptions = onCancel ? { onCancel } : {}

  const { platform } = await prompt({
    type: 'select',
    name: 'platform',
    message: 'Which AI coding agent do you use?',
    choices,
    initial: 0,
  }, promptOptions)

  if (platform === undefined) return undefined

  if (platform === '__custom__') {
    const { customPath } = await prompt({
      type: 'text',
      name: 'customPath',
      message: 'Enter the target directory:',
    }, promptOptions)
    return customPath || undefined
  }

  return PLATFORM_TARGETS[platform]
}

// Returns the SKILL.md path for every agent directory that has one installed.
// A project can carry the skill in several dirs at once (e.g. one per agent),
// so this returns all of them rather than the first match.
export function findInstalledSkills (projectDir: string): string[] {
  return SKILL_DIRECTORIES
    .map(dir => join(projectDir, dir, SKILL_FILENAME))
    .filter(targetPath => existsSync(targetPath))
}

export interface StaleSkill {
  dir: string
  targetPath: string
}

// Compares each installed SKILL.md against the skill bundled with this CLI
// version. Any byte difference means the installed skill is out of date (the
// install path writes the bundled file verbatim, so a fresh install matches
// exactly). Mirrors playwright-cli's content-based staleness check.
export async function findStaleSkills (projectDir: string): Promise<StaleSkill[]> {
  let bundled: string
  try {
    bundled = await readSkillFile()
  } catch {
    // No bundled skill to compare against — nothing we can assert.
    return []
  }

  const stale: StaleSkill[] = []
  for (const dir of SKILL_DIRECTORIES) {
    const targetPath = join(projectDir, dir, SKILL_FILENAME)

    let installed: string
    try {
      installed = await readFile(targetPath, 'utf8')
    } catch {
      // Not installed in this dir — don't nag about skills the user never added.
      continue
    }

    if (installed !== bundled) {
      stale.push({ dir, targetPath })
    }
  }

  return stale
}
