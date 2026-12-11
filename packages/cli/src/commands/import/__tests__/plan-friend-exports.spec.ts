import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { addFriendExport, type FriendExports, projectExportsFirst } from '../plan.js'
import type { ConstructExport } from '../../../constructs/session.js'
import type { Project } from '../../../constructs/project.js'

function friendExports (): FriendExports {
  return {
    'alert-channel': new Map(),
    'check-group': new Map(),
    'private-location': new Map(),
    'status-page-service': new Map(),
    'status-page': new Map(),
    'status-page-component': new Map(),
  }
}

const ops = (filePath: string, exportName: string): ConstructExport => ({
  type: 'alert-channel',
  logicalId: 'ops',
  filePath,
  exportName,
})

describe('addFriendExport', () => {
  it('picks the first export, the one nearest to the declaration', () => {
    const exports = friendExports()
    const picked = [
      ops('src/shared/alerts.ts', 'ops'),
      ops('src/shared/index.ts', 'opsChannel'),
      ops('src/a.check.ts', 'checkOps'),
    ].map(e => addFriendExport(exports, e))

    expect(picked).toEqual([true, false, false])
    expect(exports['alert-channel'].get('ops')).toEqual(ops('src/shared/alerts.ts', 'ops'))
  })

  it('skips exports that cannot be imported by name', () => {
    const exports = friendExports()
    addFriendExport(exports, ops('src/shared/alerts.cjs', 'ops-channel'))
    addFriendExport(exports, ops('src/shared/index.ts', 'opsChannel'))

    expect(exports['alert-channel'].get('ops')).toEqual(ops('src/shared/index.ts', 'opsChannel'))
  })

  it('picks a default export, named after the construct the project holds', () => {
    const exports = friendExports()
    const defaultExport = ops('src/shared/alerts.ts', 'default')
    const project = { data: { 'alert-channel': { ops: { name: 'Ops Email' } } } } as unknown as Pick<Project, 'data'>

    expect(addFriendExport(exports, defaultExport, project)).toBe(true)
    expect(exports['alert-channel'].get('ops')).toEqual({ ...defaultExport, local: 'opsEmailAlert' })
    // The session's own entry is left as it was.
    expect(defaultExport).toEqual(ops('src/shared/alerts.ts', 'default'))
  })

  it('derives the local name of a default export from the logical id when the project does not hold the construct', () => {
    const exports = friendExports()
    addFriendExport(exports, ops('src/shared/alerts.ts', 'default'), { data: { 'alert-channel': {} } } as unknown as Pick<Project, 'data'>)

    expect(exports['alert-channel'].get('ops')?.local).toEqual('opsAlert')
  })

  it('prefers an export inside the project to one outside it', () => {
    const exports = friendExports()
    const outside = ops(path.resolve('/repo/packages/shared/dist/alerts.js'), 'ops')
    const inside = ops(path.resolve('/repo/apps/web/src/a.check.ts'), 'ops')
    for (const e of projectExportsFirst([outside, inside], path.resolve('/repo/apps/web'))) {
      addFriendExport(exports, e)
    }

    expect(exports['alert-channel'].get('ops')).toEqual(inside)
  })

  it('prefers a named export to a default export', () => {
    const exports = friendExports()
    const byDefault = ops(path.resolve('/repo/apps/web/src/alerts.ts'), 'default')
    const named = ops(path.resolve('/repo/apps/web/src/index.ts'), 'opsAlert')
    for (const e of projectExportsFirst([byDefault, named], path.resolve('/repo/apps/web'))) {
      addFriendExport(exports, e)
    }

    expect(exports['alert-channel'].get('ops')).toEqual(named)
  })

  it('prefers a default export inside the project to a named export outside it', () => {
    const exports = friendExports()
    const outside = ops(path.resolve('/repo/packages/shared/dist/alerts.js'), 'opsAlert')
    const inside = ops(path.resolve('/repo/apps/web/src/alerts.ts'), 'default')
    for (const e of projectExportsFirst([outside, inside], path.resolve('/repo/apps/web'))) {
      addFriendExport(exports, e)
    }

    expect(exports['alert-channel'].get('ops')).toEqual({ ...inside, local: 'opsAlert' })
  })

  it('orders named then default exports inside the project, then outside it, keeping the order within each', () => {
    const at = (file: string, exportName: string) => ops(path.resolve('/repo', file), exportName)
    const exports = [
      at('packages/shared/dist/index.js', 'default'),
      at('apps/web/src/alerts.ts', 'default'),
      at('packages/shared/dist/alerts.js', 'opsAlert'),
      at('apps/web/src/index.ts', 'ops'),
      at('apps/web/src/b.check.ts', 'default'),
      at('apps/web/src/a.check.ts', 'opsChannel'),
    ]

    expect(projectExportsFirst(exports, path.resolve('/repo/apps/web'))).toEqual([
      exports[3], exports[5], exports[1], exports[4], exports[2], exports[0],
    ])
  })

  it('ignores constructs generated code does not import', () => {
    const exports = friendExports()
    const check = { type: 'check', logicalId: 'a', filePath: 'src/a.check.ts', exportName: 'a' }

    expect(addFriendExport(exports, check)).toBe(false)
  })
})
