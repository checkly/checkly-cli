import { describe, expect, it } from 'vitest'

import { Context } from '../internal/codegen/index.js'
import { Program } from '../../sourcegen/index.js'
import type { ConstructExport } from '../session.js'

function setup () {
  const program = new Program({
    rootDirectory: '.',
    constructFileSuffix: '.check',
    specFileSuffix: '.spec',
    language: 'typescript',
  })
  const file = program.generatedConstructFile('src/a')
  const render = () => program.render().find(({ path }) => path.replace(/\\/g, '/') === 'src/a.check.ts')
    ?.content.toString()
  return { context: new Context(), file, render }
}

const alertExport = (exportName: string, extra: Partial<ConstructExport> = {}): ConstructExport => ({
  type: 'alert-channel',
  logicalId: 'ops-email',
  filePath: 'src/alerts.ts',
  exportName,
  ...extra,
})

describe('friend imports', () => {
  it('imports a named export by name', () => {
    const { context, file, render } = setup()
    const locator = context.registerFriendAlertChannel(1, alertExport('opsAlert'))
    expect(context.importFriendVariable(locator, file).value).toEqual('opsAlert')
    expect(render()).toContain(`import { opsAlert } from './alerts'\n`)
  })

  it('imports a default export under its local name', () => {
    const { context, file, render } = setup()
    const locator = context.registerFriendAlertChannel(1, alertExport('default', { local: 'alert' }))
    expect(locator.imported).toEqual('default')
    expect(context.importFriendVariable(locator, file).value).toEqual('alert')
    expect(render()).toContain(`import alert from './alerts'\n`)
  })

  it('derives the local name of a default export from the logical id when it has none', () => {
    const { context, file, render } = setup()
    const locator = context.registerFriendAlertChannel(1, alertExport('default'))
    expect(context.importFriendVariable(locator, file).value).toEqual('opsEmailAlert')
    expect(render()).toContain(`import opsEmailAlert from './alerts'\n`)
  })

  it('binds a default export to another local when its local name is taken', () => {
    const { context, file, render } = setup()
    context.registerAlertChannel(2, { identifier: 'alert' }, file)
    const locator = context.registerFriendAlertChannel(1, alertExport('default', { local: 'alert' }))
    expect(context.importFriendVariable(locator, file).value).toEqual('alert2')
    const content = render()
    expect(content).toContain(`import alert2 from './alerts'\n`)
    expect(content).not.toContain(' as ')
  })

  it('combines a default export with named exports of the same file', () => {
    const { context, file, render } = setup()
    const named = context.registerFriendAlertChannel(1, alertExport('devAlert', { logicalId: 'dev' }))
    const byDefault = context.registerFriendAlertChannel(2, alertExport('default', { local: 'alert' }))
    context.importFriendVariable(named, file)
    context.importFriendVariable(byDefault, file)
    expect(render()).toContain(`import alert, { devAlert } from './alerts'\n`)
  })
})
