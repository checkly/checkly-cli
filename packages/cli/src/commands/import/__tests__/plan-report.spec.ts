import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../apply', () => ({
  confirmApply: vi.fn(),
  performApplyAction: vi.fn(),
}))

vi.mock('../commit', () => ({
  confirmCommit: vi.fn(),
  performCommitAction: vi.fn(),
}))

import { confirmApply, performApplyAction } from '../apply.js'
import { confirmCommit } from '../commit.js'
import { ImportPlan } from '../../../rest/projects.js'
import ImportPlanCommand from '../plan.js'
import { createCommandContext } from '../../__tests__/helpers/command-context.js'

const plan: ImportPlan = { id: 'plan', createdAt: new Date(0).toISOString() }

describe('import plan result reporting', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  async function report (preview: boolean) {
    const ctx = createCommandContext({ command: ImportPlanCommand })
    await ImportPlanCommand.prototype.reportGeneratedCode.call(ctx as any, plan, '__checks__', preview)
    return ctx
  }

  it('reports preview code without claiming a plan or offering to apply it', async () => {
    const ctx = await report(true)

    const stdout = ctx.logged.join('\n')
    expect(stdout).toContain('Your preview code has been generated!')
    expect(stdout).toContain('__checks__')
    expect(stdout).not.toContain('import plan has been created')

    const stderr = ctx.loggedToStderr.join('\n')
    expect(stderr).toContain('No import plan was created.')
    expect(stderr).toContain('without `--preview`')
    expect(stderr).toContain('If you deploy the preview code, you will end up with duplicate resources!')
    expect(stderr).not.toContain('apply the plan')

    expect(confirmApply).not.toHaveBeenCalled()
    expect(confirmCommit).not.toHaveBeenCalled()
  })

  it('reports the created plan and offers to apply it', async () => {
    vi.mocked(confirmApply).mockResolvedValue(false)

    const ctx = await report(false)

    expect(ctx.logged.join('\n')).toContain('Your import plan has been created!')
    expect(ctx.logged.join('\n')).toContain('__checks__')
    expect(ctx.loggedToStderr.join('\n')).toContain('the next step will be to apply the plan')

    expect(confirmApply).toHaveBeenCalledOnce()
    expect(performApplyAction).not.toHaveBeenCalled()
  })
})
