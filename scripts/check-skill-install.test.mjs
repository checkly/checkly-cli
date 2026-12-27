import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'

import { CheckError, checkSkillInstall } from './check-skill-install.mjs'

// Run the real, pinned skills CLI: a version that stopped rejecting a broken
// skill, or changed its options, would otherwise leave the check passing.
describe('checkSkillInstall', () => {
  let source

  beforeEach(async () => {
    source = await fs.mkdtemp(path.join(os.tmpdir(), 'check-skill-install-test-'))
  })

  afterEach(async () => {
    await fs.rm(source, { recursive: true, force: true })
  })

  async function writeSkill (frontmatter) {
    const dir = path.join(source, 'skills/checkly')
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'SKILL.md'), `---\n${frontmatter}\n---\n\n# Checkly\n`)
  }

  it('accepts a valid skill', async () => {
    await writeSkill('name: checkly\ndescription: Use without a shell; routes to the server.')
    await checkSkillInstall(source)
  })

  it('rejects a description that is not valid YAML', async () => {
    await writeSkill('name: checkly\ndescription: Use without a shell: routes to the server.')
    await assert.rejects(checkSkillInstall(source), err => err instanceof CheckError && /YAML/.test(err.message))
  })

  it('rejects a skill without a description', async () => {
    await writeSkill('name: checkly')
    await assert.rejects(checkSkillInstall(source), CheckError)
  })

  it('rejects a skill published under another name', async () => {
    await writeSkill('name: other\ndescription: Another skill.')
    await assert.rejects(checkSkillInstall(source), CheckError)
  })

  it('rejects a skill that is hidden from users who do not name it', async () => {
    await writeSkill('name: checkly\ndescription: A skill.\nmetadata:\n  internal: true')
    await assert.rejects(checkSkillInstall(source), CheckError)
  })

  it('rejects a missing skill', async () => {
    await assert.rejects(checkSkillInstall(source), CheckError)
  })
})
