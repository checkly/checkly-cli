import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const skillPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'skill.md')

async function readFrontmatter (): Promise<Map<string, string>> {
  const content = (await readFile(skillPath, 'utf8')).replace(/\r\n/g, '\n')
  const match = content.match(/^---\n([\s\S]*?)\n---\n/)
  expect(match, 'skill.md has no frontmatter').not.toBeNull()
  const fields = new Map<string, string>()
  for (const line of match![1].split('\n')) {
    const field = line.match(/^([a-z-]+):\s*(.*)$/)
    if (field) fields.set(field[1], field[2])
  }
  return fields
}

describe('skill.md frontmatter', () => {
  it('pre-approves only `npx checkly whoami`', async () => {
    // The Claude plugin directory refuses a skill whose allowed-tools line
    // approves any command: bare Bash, or a wildcard on a runner such as
    // `Bash(npx checkly:*)`. Every other command must ask first.
    const fields = await readFrontmatter()
    expect(fields.get('allowed-tools')).toBe('Bash(npx checkly whoami)')
  })

  it('keeps the description within the 1024 character skill limit', async () => {
    const fields = await readFrontmatter()
    const description = fields.get('description')
    expect(description).toBeDefined()
    expect(description!.length).toBeLessThanOrEqual(1024)
  })

  it('describes routing to the Checkly MCP server in the description', async () => {
    // Chat apps without a shell must still pick the skill up.
    const fields = await readFrontmatter()
    expect(fields.get('description')).toMatch(/Checkly MCP server/)
  })
})
