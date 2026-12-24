import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const skillPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'skill.md')

// Parsed as YAML, as skill installers do: they skip a skill whose frontmatter
// does not parse, for example over an unquoted `: ` in the description.
async function readFrontmatter (): Promise<Record<string, unknown>> {
  const content = (await readFile(skillPath, 'utf8')).replace(/\r\n/g, '\n')
  const match = content.match(/^---\n([\s\S]*?)\n---\n/)
  expect(match, 'skill.md has no frontmatter').not.toBeNull()
  return parse(match![1])
}

describe('skill.md frontmatter', () => {
  it('is valid YAML with a name and a description', async () => {
    const fields = await readFrontmatter()
    expect(fields.name).toBe('checkly')
    expect(fields.description).toBeTypeOf('string')
  })

  it('has no wildcard in allowed-tools', async () => {
    // The Claude plugin directory refuses a skill whose allowed-tools line
    // approves any command: bare Bash, or a wildcard on a runner such as
    // `Bash(npx checkly:*)`. Every other command must ask first.
    const fields = await readFrontmatter()
    expect(fields['allowed-tools']).not.toContain('*')
  })

  it('pre-approves only the read-only commands the skill always asks for', async () => {
    // Entries match one exact command. Commands that run checks, use quota or
    // change something (test, trigger, deploy, skills install) must ask first.
    const fields = await readFrontmatter()
    expect((fields['allowed-tools'] as string).split(', ')).toEqual([
      'Bash(npx checkly whoami)',
      'Bash(npx checkly skills)',
      'Bash(npx checkly account plan --output json)',
    ])
  })

  it('keeps the description within the 1024 character skill limit', async () => {
    const fields = await readFrontmatter()
    const description = fields.description
    expect(description).toBeTypeOf('string')
    expect((description as string).length).toBeLessThanOrEqual(1024)
  })

  it('describes routing to the Checkly MCP server in the description', async () => {
    // Chat apps without a shell must still pick the skill up.
    const fields = await readFrontmatter()
    expect(fields.description).toMatch(/Checkly MCP server/)
  })
})
