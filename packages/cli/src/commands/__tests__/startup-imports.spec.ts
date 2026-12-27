import { afterEach, describe, expect, it, vi } from 'vitest'

// Every authenticated command imports authCommand.ts before it does anything.
// What that module imports is paid for by `whoami` as much as by `deploy`.
const NOT_NEEDED_AT_STARTUP = [
  'execa',
  'prompts',
  'yaml',
  '../../constructs/index.js',
  '../../constructs/session.js',
  '../../services/check-parser/package-files/package-manager.js',
  '../login.js',
]

describe('command startup', () => {
  afterEach(() => {
    NOT_NEEDED_AT_STARTUP.forEach(id => vi.doUnmock(id))
    vi.resetModules()
  })

  async function modulesLoadedBy (load: () => Promise<unknown>): Promise<string[]> {
    vi.resetModules()
    const loaded: string[] = []
    for (const id of NOT_NEEDED_AT_STARTUP) {
      vi.doMock(id, async importOriginal => {
        loaded.push(id)
        return await importOriginal<object>()
      })
    }
    await load()
    return loaded
  }

  it('loads no parser, bundler, construct or prompt code for a command that needs none', async () => {
    expect(await modulesLoadedBy(() => import('../whoami.js'))).toEqual([])
  })

  it('notices those modules when a command does load them', async () => {
    expect((await modulesLoadedBy(() => import('../deploy.js'))).sort()).toEqual(
      expect.arrayContaining(['../../constructs/session.js', 'execa']),
    )
  })

  it('shares the authenticated account with Session, whichever loads first', async () => {
    vi.resetModules()
    const { sessionAccount } = await import('../../constructs/session-account.js')
    const account = { id: 'acc-1', name: 'Acme' } as any
    sessionAccount.current = account

    const { Session } = await import('../../constructs/session.js')
    expect(Session.account).toBe(account)

    Session.reset()
    expect(Session.account).toBeUndefined()
    expect(sessionAccount.current).toBeUndefined()
  })
})
