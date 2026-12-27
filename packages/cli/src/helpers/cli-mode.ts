import { existsSync } from 'node:fs'
import { isCI } from 'ci-info'

export type CliMode = 'interactive' | 'ci' | 'agent'

const VALID_CLI_MODES: ReadonlySet<string> = new Set(['interactive', 'ci', 'agent'])

const AGENT_OPERATORS: ReadonlySet<string> = new Set([
  'claude-code', 'grok-build', 'cursor', 'windsurf', 'aider', 'github-copilot',
  'cline', 'codex-cli', 'gemini-cli', 'opencode', 'claude-cowork',
  'vscode-agent', 'github-copilot-cli', 'amp', 'goose', 'antigravity',
  'augment-cli', 'android-studio-agent', 'kiro-agent', 'trae', 'devin', 'jules',
  'github-agentic-workflow', 'pi', 'agent',
])

const CI_OPERATORS: ReadonlySet<string> = new Set([
  'github-actions', 'gitlab-ci', 'ci',
])

const EXPLICIT_AGENT_ALIASES: Readonly<Record<string, string>> = {
  'claude': 'claude-code',
  'cowork': 'claude-cowork',
  'codex': 'codex-cli',
  'openai-codex': 'codex-cli',
  'cursor-cli': 'cursor',
  'gemini': 'gemini-cli',
  'copilot': 'github-copilot',
  'copilot-cli': 'github-copilot-cli',
  'github-copilot-vscode-agent': 'vscode-agent',
  'github_copilot_vscode_agent': 'vscode-agent',
  'augment': 'augment-cli',
}

const DISABLED_AGENT_VALUES: ReadonlySet<string> = new Set(['0', 'false', 'no', 'off'])
const GENERIC_AGENT_VALUES: ReadonlySet<string> = new Set(['1', 'true', 'yes', 'on'])
const RESERVED_OPERATOR_NAMES: ReadonlySet<string> = new Set(['manual'])
const VALID_OPERATOR_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/

/**
 * Reads an environment flag: false for an explicit off (0, false, no, off),
 * true for any other value, undefined when unset or empty.
 */
export function readEnvFlag (value: string | undefined): boolean | undefined {
  const normalized = value?.trim().toLowerCase()
  if (!normalized) return undefined
  return !DISABLED_AGENT_VALUES.has(normalized)
}

/** True for a set environment flag: any value except empty or an explicit off (0, false, no, off). */
export function isEnvFlagSet (value: string | undefined): boolean {
  return readEnvFlag(value) === true
}

function normalizeExplicitAgent (value: string | undefined): string | undefined {
  if (!isEnvFlagSet(value)) return undefined
  const normalized = value!.trim().toLowerCase()
  if (GENERIC_AGENT_VALUES.has(normalized)) return 'agent'
  if (RESERVED_OPERATOR_NAMES.has(normalized) || !VALID_OPERATOR_NAME.test(normalized)) return 'agent'
  return EXPLICIT_AGENT_ALIASES[normalized] ?? normalized.replaceAll('_', '-')
}

function detectExplicitAgent (): string | undefined {
  return normalizeExplicitAgent(process.env.AI_AGENT)
    ?? normalizeExplicitAgent(process.env.AGENT)
}

export function detectOperator (fileExists: (path: string) => boolean = existsSync): string {
  const explicitAgent = detectExplicitAgent()
  // Named generic markers identify wrappers that would otherwise look like their underlying agent.
  if (explicitAgent && explicitAgent !== 'agent') return explicitAgent

  // Cowork uses Claude Code's runtime too, so this more specific marker must win.
  if (process.env.CLAUDE_CODE_IS_COWORK) return 'claude-cowork'
  if (process.env.AMP_CURRENT_THREAD_ID) return 'amp'
  if (process.env.CLAUDECODE || process.env.CLAUDE_CODE) return 'claude-code'
  // Grok Build's terminal app sets exactly 1 on the commands its agent runs. Any other value is a
  // user's own setting (the agent definition `grok` starts with). It comes before the CURSOR_*
  // variables because the desktop app's terminal, where people run `grok`, sets CURSOR_TRACE_ID.
  if (process.env.GROK_AGENT === '1') return 'grok-build'
  if (
    process.env.CURSOR_TRACE_ID
    || process.env.CURSOR_AGENT
    || process.env.CURSOR_EXTENSION_HOST_ROLE === 'agent-exec'
  ) return 'cursor'
  if (process.env.VSCODE_AGENT || process.env.COPILOT_AGENT) return 'vscode-agent'
  if (process.env.COPILOT_CLI) return 'github-copilot-cli'
  if (
    process.env.GITHUB_COPILOT
    || process.env.COPILOT_MODEL
    || process.env.COPILOT_ALLOW_ALL
    || process.env.COPILOT_GITHUB_TOKEN
  ) return 'github-copilot'
  if (process.env.AIDER) return 'aider'
  if (process.env.WINDSURF || process.env.WINDSURF_AGENT || process.env.CODEIUM_ENV) return 'windsurf'
  if (process.env.CLINE_ACTIVE) return 'cline'
  if (process.env.CODEX_SANDBOX || process.env.CODEX_CI || process.env.CODEX_THREAD_ID) return 'codex-cli'
  if (process.env.GEMINI_CLI) return 'gemini-cli'
  if (process.env.OPENCODE) return 'opencode'
  if (process.env.ANTIGRAVITY_AGENT) return 'antigravity'
  if (process.env.AUGMENT_AGENT) return 'augment-cli'
  if (process.env.ANDROID_STUDIO_AGENT) return 'android-studio-agent'
  if (process.env.KIRO_AGENT_PATH) return 'kiro-agent'
  if (process.env.TRAE_AI_SHELL_ID) return 'trae'
  if (process.env.GOOSE_TERMINAL) return 'goose'
  if (process.env.GITHUB_AW === 'true') return 'github-agentic-workflow'
  if (fileExists('/opt/.devin')) return 'devin'
  if (process.env.HOME === '/home/jules' && fileExists('/opt/environment_summary.sh')) return 'jules'
  if (process.env.PATH?.includes('/.pi/agent') || process.env.PATH?.includes('\\.pi\\agent')) return 'pi'

  // Boolean generic markers are deliberately checked after specific signals such as OPENCODE=1.
  if (explicitAgent === 'agent') return 'agent'

  // CI wins over broad IDE/workspace signals; strong agent signals above still win over CI.
  // An explicit CI=false opts out of every CI signal, vendor variables included.
  const ciFlag = readEnvFlag(process.env.CI)
  if (ciFlag !== false) {
    if (process.env.GITHUB_ACTIONS) return 'github-actions'
    if (process.env.GITLAB_CI) return 'gitlab-ci'
    // ci-info also knows vendors that set no CI variable (Jenkins, TeamCity, ...), but
    // reads the environment only at import, so CI is still read live as well.
    if (ciFlag || isCI) return 'ci'
  }

  if (process.env.TERM_PROGRAM === 'vscode') return 'vscode'
  if (process.env.TERM_PROGRAM === 'kiro') return 'kiro'
  // REPL_ID identifies the whole workspace, not specifically Replit Agent, so it stays interactive.
  if (process.env.REPL_ID) return 'replit'
  // Firebase Studio markers identify the environment, not specifically an agent invocation.
  if (process.env.MONOSPACE_ENV || fileExists('/google/idx')) return 'firebase-studio'
  return 'manual'
}

export const OPERATOR_TO_PLATFORM: Record<string, string> = {
  'claude-code': 'claude',
  // Cursor is now Grok Build. What its own CURSOR_* variables and names identify keeps the operator
  // name `cursor` for telemetry; `grok-build` is the terminal app.
  'cursor': 'grok-build',
  'grok-build': 'grok-build',
  'windsurf': 'windsurf',
  'github-copilot': 'github-copilot',
  'github-copilot-cli': 'github-copilot',
  'vscode-agent': 'github-copilot',
  'vscode': 'github-copilot',
  'cline': 'cline',
  'codex-cli': 'codex',
  'gemini-cli': 'gemini-cli',
  'aider': 'claude',
  'opencode': 'opencode',
  'claude-cowork': 'claude',
  'amp': 'amp',
  'goose': 'goose',
  'kiro-agent': 'kiro',
  'kiro': 'kiro',
  'antigravity': 'antigravity',
  'devin': 'devin',
}

// Explicit agent markers may carry a suffix: Claude Code sets
// AI_AGENT=claude-code_<version>_agent, which normalizes to an operator such as
// "claude-code-2-1-273-agent". The raw name is kept for telemetry, but for the
// skill target such wrappers still identify their underlying agent by prefix.
export function platformForOperator (operator: string): string | undefined {
  const direct = OPERATOR_TO_PLATFORM[operator]
  if (direct) return direct

  const prefix = Object.keys(OPERATOR_TO_PLATFORM)
    .filter(known => operator.startsWith(`${known}-`))
    .sort((a, b) => b.length - a.length)[0]

  return prefix ? OPERATOR_TO_PLATFORM[prefix] : undefined
}

// Interactive mode is the fallback when no agent or CI is detected, so it also
// covers cron jobs and scripts. Two checks tell whether a person is there:

/**
 * For commands a person runs directly, such as `checkly login` showing its
 * code or `checkly logout` asking for confirmation: terminals on stdin and on
 * stderr, where questions and instructions render (stdout may still be piped,
 * e.g. into `tee`), or CHECKLY_CLI_MODE=interactive set explicitly, for
 * terminals Node does not recognise as one (e.g. mintty) and for wrappers and
 * tests that answer through pipes.
 */
export function isPersonAtTerminal (): boolean {
  return Boolean(process.stdin.isTTY && process.stderr.isTTY) || process.env.CHECKLY_CLI_MODE === 'interactive'
}

/**
 * For a login an authenticated command starts on its own: only with terminals
 * on stdin and on stderr, where an inline login prints everything it shows.
 * Anything less (pipes, redirects, an explicit mode included) fails fast with
 * the hint to log in, so an unattended run never waits on a code nobody sees.
 */
export function canLogInInline (): boolean {
  return Boolean(process.stdin.isTTY && process.stderr.isTTY)
}

export function detectCliMode (fileExists: (path: string) => boolean = existsSync): CliMode {
  const envMode = process.env.CHECKLY_CLI_MODE
  if (envMode && VALID_CLI_MODES.has(envMode)) {
    return envMode as CliMode
  }

  const operator = detectOperator(fileExists)

  if (AGENT_OPERATORS.has(operator)) return 'agent'
  if (detectExplicitAgent()) return 'agent'
  if (CI_OPERATORS.has(operator)) return 'ci'
  return 'interactive'
}
