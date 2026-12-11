import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { addFriendExport, type FriendExports, projectExportsFirst } from '../plan.js'
import type { ConstructExport } from '../../../constructs/session.js'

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
    addFriendExport(exports, ops('src/shared/alerts.ts', 'default'))
    addFriendExport(exports, ops('src/shared/alerts.cjs', 'ops-channel'))
    addFriendExport(exports, ops('src/shared/index.ts', 'opsChannel'))

    expect(exports['alert-channel'].get('ops')).toEqual(ops('src/shared/index.ts', 'opsChannel'))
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

  it('ignores constructs generated code does not import', () => {
    const exports = friendExports()
    const check = { type: 'check', logicalId: 'a', filePath: 'src/a.check.ts', exportName: 'a' }

    expect(addFriendExport(exports, check)).toBe(false)
  })
})
