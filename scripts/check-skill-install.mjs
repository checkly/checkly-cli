#!/usr/bin/env node
// Installs the published skill from this checkout with the skills CLI
// (https://github.com/vercel-labs/skills), as `npx skills add
// checkly/checkly-cli` does for users, and fails when it does not arrive.
//
// Users install the skill from the default branch, not from a release, so a
// skill the installer rejects breaks for them as soon as it is merged. The
// installer skips such a skill, for example over invalid YAML frontmatter.
//
// Usage: node scripts/check-skill-install.mjs
//
// The skills CLI is a pinned devDependency and the install needs no network
// access. It writes to a temporary directory only.
//
// Exit codes: 0 the skill installs, 1 it does not.

import { execFile } from 'node:child_process'
import { realpathSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify, stripVTControlCharacters } from 'node:util'

const execFileAsync = promisify(execFile)

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const SKILLS_CLI = path.join(REPO_ROOT, 'node_modules/skills/bin/cli.mjs')
const SKILL = 'checkly'
const TIMEOUT_MS = 60_000

export class CheckError extends Error {}

/** Installs the skill from the repository at `source`; throws a CheckError when it does not arrive intact. */
export async function checkSkillInstall (source) {
  const published = await fs.readFile(path.join(source, 'skills', SKILL, 'SKILL.md')).catch(err => {
    throw new CheckError(`Cannot read the published skill: ${err.message}`)
  })

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'check-skill-install-'))
  try {
    const project = path.join(tmp, 'project')
    const home = path.join(tmp, 'home')
    await fs.mkdir(project)
    await fs.mkdir(home)
    // No --skill: users do not pass it, and it also installs a skill that is
    // hidden from them.
    const args = [
      SKILLS_CLI, 'add', source, '--agent', 'claude-code', '--project', '--copy', '--yes',
      '--no-config', '--no-lockfile', '--no-telemetry',
    ]
    let output
    try {
      const { stdout, stderr } = await execFileAsync(process.execPath, args, {
        cwd: project,
        // A home of its own, so no user-level configuration has a say.
        env: { ...process.env, HOME: home, USERPROFILE: home, DISABLE_TELEMETRY: '1' },
        timeout: TIMEOUT_MS,
      })
      output = stdout + stderr
    } catch (err) {
      const reason = err.killed ? `timed out after ${TIMEOUT_MS / 1000}s` : `failed (${err.code ?? err.signal})`
      throw new CheckError(`The skills CLI ${reason}:\n${clean(`${err.stdout ?? ''}${err.stderr ?? ''}`)}`)
    }

    // The exit code alone is not proof: when the published copy is rejected,
    // the CLI can fall back to another file in the repository and exit 0.
    const installed = await fs.readFile(path.join(project, '.claude/skills', SKILL, 'SKILL.md')).catch(() => undefined)
    if (!installed) {
      throw new CheckError(`The skills CLI exited 0 but did not install skills/${SKILL}/SKILL.md:\n${clean(output)}`)
    }
    if (!installed.equals(published)) {
      throw new CheckError(`The installed '${SKILL}' skill differs from skills/${SKILL}/SKILL.md`)
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true })
  }
}

function clean (output) {
  return stripVTControlCharacters(output).trim()
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  checkSkillInstall(REPO_ROOT).then(
    () => console.log(`The '${SKILL}' skill installs with the skills CLI.`),
    err => {
      console.error(err instanceof CheckError ? `Error: ${err.message}` : err)
      process.exitCode = 1
    },
  )
}
