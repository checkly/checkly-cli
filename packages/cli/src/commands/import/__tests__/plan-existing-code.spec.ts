import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../../../rest/api.js', () => ({
  projects: { get: vi.fn(), findImportPlans: vi.fn().mockResolvedValue({ data: [] }), createImportPlan: vi.fn() },
  runtimes: { getAll: vi.fn().mockResolvedValue([]) },
}))
vi.mock('../../../services/project-parser.js', () => ({ parseProject: vi.fn() }))
vi.mock('../../../services/checkly-config-loader.js', async importOriginal => ({
  ...await importOriginal<object>(),
  loadChecklyConfig: vi.fn(),
}))
vi.mock('../../../helpers/prompts.js', () => ({ prompt: vi.fn().mockResolvedValue({}) }))

import { UrlMonitor } from '../../../constructs/index.js'
import { Diagnostics } from '../../../constructs/diagnostics.js'
import { Project } from '../../../constructs/project.js'
import { Session } from '../../../constructs/session.js'
import { projects } from '../../../rest/api.js'
import { loadChecklyConfig } from '../../../services/checkly-config-loader.js'
import { parseProject } from '../../../services/project-parser.js'
import { createCommandContext } from '../../__tests__/helpers/command-context.js'
import ImportPlanCommand from '../plan.js'

let root: string

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'import-existing-'))
  Session.reset()
})

afterEach(async () => {
  Session.reset()
  await fs.rm(root, { recursive: true, force: true })
})

it('`import plan` leaves the file of another check with the same name alone', async () => {
  const directory = path.join(root, 'resources', 'url-monitors')
  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(path.join(directory, 'login.check.ts'), '// login-1')

  const project = new Project('p', { name: 'p' })
  Session.project = project
  Session.checkFileAbsolutePath = path.join(directory, 'login.check.ts')
  new UrlMonitor('login-1', { name: 'Login', request: { url: 'https://example.com' } })
  vi.mocked(parseProject).mockResolvedValue(project)
  vi.mocked(loadChecklyConfig).mockResolvedValue({
    config: { projectName: 'p', logicalId: 'p' },
    constructs: [],
    diagnostics: new Diagnostics(),
  })
  const payload = { id: 'x', name: 'Login', checkType: 'URL', frequency: 10, request: { url: 'https://example.com' } }
  vi.mocked(projects.createImportPlan).mockResolvedValue({
    data: {
      id: 'plan',
      createdAt: '',
      changes: { resources: [{ type: 'check', logicalId: 'login-2', physicalId: 'x', payload }] },
    },
  } as any)

  const context = createCommandContext({
    parsed: { argv: ['check:00000000-0000-4000-8000-000000000001'], flags: { root } },
    members: { account: { runtimeId: '2025.04' } },
  })
  // A real instance, for the command's private methods.
  const command = Object.defineProperties(
    new ImportPlanCommand([], {} as any),
    Object.getOwnPropertyDescriptors(context),
  )
  await command.run()

  expect((await fs.readdir(directory)).sort()).toEqual(['login-2.check.ts', 'login.check.ts'])
  expect(await fs.readFile(path.join(directory, 'login.check.ts'), 'utf8')).toBe('// login-1')
})
