import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { Session } from '../../../constructs/session.js'
import ImportPlanCommand from '../plan.js'
import { createCommandContext } from '../../__tests__/helpers/command-context.js'

describe('import plan code generation', () => {
  let directory: string

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'import-plan-defaults-'))
    Session.reset()
  })

  afterEach(async () => {
    Session.reset()
    await rm(directory, { recursive: true, force: true })
  })

  // Runs `checkly import` on a debug import plan file holding `changes` and
  // returns the directory the code is written to.
  async function generateFromPlanFile (changes: unknown): Promise<string> {
    const planFile = path.join(directory, 'plan.json')
    await writeFile(planFile, JSON.stringify({ id: 'plan', changes }))

    const root = path.join(directory, 'out')
    const ctx = createCommandContext({
      command: ImportPlanCommand,
      parsed: {
        argv: [],
        flags: {
          'config': undefined,
          root,
          'preview': false,
          'debug-import-plan': false,
          'debug-import-plan-input-file': planFile,
          'debug-import-plan-output-file': path.join(directory, 'unused.json'),
        },
      },
    })

    // The command keeps private methods, which need a real instance; the
    // context's mocks (parse, output, style) are laid over it.
    const command = new ImportPlanCommand([], {} as any)
    for (const name of ['parse', 'log', 'logToStderr', 'exit', 'error', 'style'] as const) {
      Object.defineProperty(command, name, { value: ctx[name], writable: true })
    }
    await command.run()
    return root
  }

  const homepage = (payload: Record<string, unknown> = {}) => ({
    type: 'check',
    logicalId: 'homepage',
    physicalId: 'homepage',
    payload: {
      id: 'homepage',
      checkType: 'URL',
      name: 'Homepage',
      muted: true,
      activated: true,
      frequency: 10,
      request: { url: 'https://www.example.com' },
      ...payload,
    },
  })

  // `checkly import` generates code to live in the loaded project, so a check
  // prop the project's `checks` defaults supply is left out of the construct.
  it('generates against the loaded project\'s check defaults', async () => {
    Session.checkDefaults = { muted: true }

    const root = await generateFromPlanFile({ resources: [homepage()] })

    const source = await readFile(path.join(root, 'resources/url-monitors/homepage.check.ts'), 'utf8')
    expect(source).toContain('new UrlMonitor(\'homepage\', {')
    // The row's value is the project default: left out.
    expect(source).not.toContain('muted')
    // A project without the default would spell out `activated` only when it
    // differs from the backend's; it does not.
    expect(source).not.toContain('activated')
  })

  // A debug plan file is generated without a project, so no slug counts as
  // declared by it.
  it('refers to an auxiliary private location by slug name', async () => {
    const id = 'bbbbbbbb-0000-4000-8000-000000000002'
    const root = await generateFromPlanFile({
      resources: [
        homepage(),
        {
          type: 'private-location-check-assignment',
          logicalId: 'assignment',
          physicalId: 'assignment',
          payload: { privateLocationId: id, checkId: 'homepage' },
        },
      ],
      auxiliary: [{ type: 'private-location', physicalId: id, payload: { id, name: 'Rack 2', slugName: 'rack-2' } }],
    })

    const source = await readFile(path.join(root, 'resources/url-monitors/homepage.check.ts'), 'utf8')
    expect(source).toContain('  privateLocations: [\n    \'rack-2\',\n  ],\n')
  })

  it('keeps the secrets of an earlier import', async () => {
    const withSecret = (key: string) => ({
      resources: [homepage({
        checkType: 'API',
        name: key,
        request: { url: 'https://www.example.com', method: 'GET' },
        environmentVariables: [{ key, value: null, locked: false, secret: true }],
      })],
    })

    await generateFromPlanFile(withSecret('SHOP_TOKEN'))
    const root = await generateFromPlanFile(withSecret('BLOG_TOKEN'))

    expect(await readFile(path.join(root, 'secrets.ts'), 'utf8')).toBe(`import { secret } from 'checkly/util'

export const SHOP_TOKEN = secret('SHOP_TOKEN')

export const BLOG_TOKEN = secret('BLOG_TOKEN')
`)

    // A file that cannot be read stops the import before it writes anything.
    await writeFile(path.join(root, 'secrets.ts'), 'export const = ')
    await expect(generateFromPlanFile(withSecret('NEWS_TOKEN'))).rejects.toThrow('could not parse')
    expect(await readdir(path.join(root, 'resources/api-checks'))).toEqual(['blog-token', 'shop-token'])
  })
})
