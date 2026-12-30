import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../rest/api.js', () => ({
  projects: { get: vi.fn() },
  runtimes: { getAll: vi.fn().mockResolvedValue([]) },
}))
vi.mock('../../services/project-parser.js', () => ({ parseProject: vi.fn() }))
vi.mock('../../services/checkly-config-loader.js', async importOriginal => ({
  ...await importOriginal<object>(),
  loadChecklyConfig: vi.fn(),
}))

import { Diagnostics } from '../../constructs/diagnostics.js'
import { loadChecklyConfig } from '../../services/checkly-config-loader.js'
import { parseProject } from '../../services/project-parser.js'
import Deploy from '../deploy.js'
import ImportPlanCommand from '../import/plan.js'
import Pull from '../pull.js'
import Test from '../test.js'
import Validate from '../validate.js'
import { createCommandContext } from './helpers/command-context.js'

describe('check type defaults of the Checkly config', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it.each([
    ['deploy', Deploy],
    ['import plan', ImportPlanCommand],
    ['pull', Pull],
    ['test', Test],
    ['validate', Validate],
  ])('are all used by `%s`', async (_, command) => {
    const checks = {
      tags: ['shared'],
      browserChecks: { tags: ['browser'] },
      multiStepChecks: { tags: ['multistep'] },
    }
    vi.mocked(loadChecklyConfig).mockResolvedValue({
      config: { projectName: 'p', logicalId: 'p', checks },
      constructs: [],
      diagnostics: new Diagnostics(),
    })
    // The options are all this is about; the command stops here.
    vi.mocked(parseProject).mockRejectedValue(new Error('parsed'))

    const context = createCommandContext({
      parsed: { flags: { 'env': [], 'plan': true, 'schedule-on-deploy': true }, argv: [] },
      members: { account: { runtimeId: '2025.04' } },
    })
    // A real instance, since `import plan` has private methods.
    const instance = Object.defineProperties(new command([], {} as any), Object.getOwnPropertyDescriptors(context))
    await expect(instance.run()).rejects.toThrow('parsed')

    expect(parseProject).toHaveBeenCalledWith(expect.objectContaining({
      checkDefaults: checks,
      browserCheckDefaults: checks.browserChecks,
      multiStepCheckDefaults: checks.multiStepChecks,
    }))
  })
})
