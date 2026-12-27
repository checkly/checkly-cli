import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import prompts from 'prompts'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { createCustomBrowserCheck } from '../creates.js'

describe('createCustomBrowserCheck()', () => {
  let projectDirectory: string

  beforeEach(() => {
    projectDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'create-checkly-'))
    fs.mkdirSync(path.join(projectDirectory, '__checks__'))
  })

  afterEach(() => {
    fs.rmSync(projectDirectory, { recursive: true })
  })

  test.each([
    ['https://example.com/a?b=c', `'https://example.com/a?b=c'`],
    [`https://example.com/it's`, `'https://example.com/it\\'s'`],
    ['https://example.com/$&', `'https://example.com/$&'`],
    ['https://example.com/#a\\b', `'https://example.com/#a\\\\b'`],
  ])('writes %s as a valid string', async (url, literal) => {
    prompts.inject([true, url])
    await createCustomBrowserCheck({ projectDirectory, onCancel: () => {} })
    const content = fs.readFileSync(path.join(projectDirectory, '__checks__/custom.spec.ts'), 'utf-8')
    expect(content).toContain(`page.goto(${literal})\n`)
  })
})
