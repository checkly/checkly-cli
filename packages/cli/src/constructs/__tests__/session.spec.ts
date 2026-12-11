import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { EmailAlertChannel, Project } from '../index.js'
import { Session } from '../session.js'
import { FileLoader } from '../../loader/index.js'

describe('Session.relativeCheckFilePath', () => {
  afterEach(() => {
    Session.reset()
  })

  it('is relative to the parse directory, with posix separators', () => {
    Session.checkFilesDirectory = path.resolve('/proj')
    expect(Session.relativeCheckFilePath(path.resolve('/proj/src/a.check.ts'))).toBe('src/a.check.ts')
  })

  it('walks up for a declaring file outside the parse directory', () => {
    Session.checkFilesDirectory = path.resolve('/repo/apps/web')
    expect(Session.relativeCheckFilePath(path.resolve('/repo/packages/checks/index.ts')))
      .toBe('../../packages/checks/index.ts')
  })

  it('is unset without a parse directory or a file', () => {
    expect(Session.relativeCheckFilePath(path.resolve('/proj/src/a.check.ts'))).toBeUndefined()
    Session.checkFilesDirectory = path.resolve('/proj')
    expect(Session.relativeCheckFilePath(undefined)).toBeUndefined()
  })
})

describe('Session.loadFile construct exports', () => {
  const checkFile = path.resolve('/proj/src/a.check.ts')
  const barrel = path.resolve('/proj/src/shared/index.ts')
  const alerts = path.resolve('/proj/src/shared/alerts.ts')
  const missing = path.resolve('/proj/src/gone.ts')

  /** A loader serving each file's exports from `modules`, run once per call. */
  class FakeLoader extends FileLoader {
    modules: Record<string, () => Record<string, unknown>>
    loaded: string[] = []

    constructor (modules: Record<string, () => Record<string, unknown>>) {
      super()
      this.modules = modules
    }

    loadFile<T> (filePath: string): Promise<T> {
      this.loaded.push(filePath)
      const module = this.modules[filePath]
      if (module === undefined) {
        return Promise.reject(new Error(`Cannot find module '${filePath}'`))
      }
      return Promise.resolve(module() as T)
    }
  }

  const loader = Session.loader

  beforeEach(() => {
    Session.project = new Project('project', { name: 'Project' })
  })

  afterEach(() => {
    Session.loader = loader
    Session.reset()
  })

  /** A construct created by `alerts`, while `checkFile` loads through the barrel. */
  function createOps () {
    const ops = new EmailAlertChannel('ops', { address: 'ops@example.com' })
    // Stack capture skips the CLI's own files, this spec among them.
    Session.noteDeclaringFiles(ops, [alerts, barrel, checkFile])
    return ops
  }

  it('lists the exports of the files on a construct\'s stack, nearest to its declaration first', async () => {
    let ops: EmailAlertChannel
    const fake = new FakeLoader({
      [checkFile]: () => {
        ops = createOps()
        return { checkOps: ops }
      },
      [barrel]: () => ({ ops, opsChannel: ops, unrelated: 'value' }),
      [alerts]: () => ({ ops }),
    })
    Session.loader = fake

    await Session.loadFile(checkFile)

    expect(Session.constructExports).toEqual([
      { type: 'alert-channel', logicalId: 'ops', filePath: alerts, exportName: 'ops' },
      { type: 'alert-channel', logicalId: 'ops', filePath: barrel, exportName: 'ops' },
      { type: 'alert-channel', logicalId: 'ops', filePath: barrel, exportName: 'opsChannel' },
      { type: 'alert-channel', logicalId: 'ops', filePath: checkFile, exportName: 'checkOps' },
    ])
    // The loaded file itself is not imported again.
    expect(fake.loaded).toEqual([checkFile, alerts, barrel])
  })

  it('lists an export once when a later file exports the construct again', async () => {
    let ops: EmailAlertChannel
    const second = path.resolve('/proj/src/b.check.ts')
    Session.loader = new FakeLoader({
      [checkFile]: () => {
        ops = createOps()
        return {}
      },
      [second]: () => ({ ops }),
      [barrel]: () => ({}),
      [alerts]: () => ({ ops }),
    })

    await Session.loadFile(checkFile)
    await Session.loadFile(second)
    await Session.loadFile(second)

    expect(Session.constructExports).toEqual([
      { type: 'alert-channel', logicalId: 'ops', filePath: alerts, exportName: 'ops' },
      { type: 'alert-channel', logicalId: 'ops', filePath: second, exportName: 'ops' },
    ])
  })

  it('skips a file that fails to import again, or that would declare its constructs again', async () => {
    Session.loader = new FakeLoader({
      [checkFile]: () => {
        const ops = new EmailAlertChannel('ops', { address: 'ops@example.com' })
        Session.noteDeclaringFiles(ops, [alerts, missing, checkFile])
        return { ops }
      },
      // Evaluating the module again creates a second construct.
      [alerts]: () => ({ ops: new EmailAlertChannel('ops', { address: 'ops@example.com' }) }),
    })

    await Session.loadFile(checkFile)

    expect(Session.constructExports).toEqual([
      { type: 'alert-channel', logicalId: 'ops', filePath: checkFile, exportName: 'ops' },
    ])
    expect(Object.keys(Session.project!.data['alert-channel'])).toEqual(['ops'])
    expect(Session.project!.earlyDiagnostics.observations).toEqual([])
  })

  it('does not import the files further out than the loaded file', async () => {
    const runner = path.resolve('/proj/scripts/run-checkly.mjs')
    const fake = new FakeLoader({
      [checkFile]: () => {
        const ops = new EmailAlertChannel('ops', { address: 'ops@example.com' })
        Session.noteDeclaringFiles(ops, [alerts, checkFile, runner])
        return {}
      },
      [alerts]: () => ({}),
    })
    Session.loader = fake

    await Session.loadFile(checkFile)

    expect(fake.loaded).toEqual([checkFile, alerts])
  })

  it('does not look for constructs created while no file loads', async () => {
    const ops = new EmailAlertChannel('ops', { address: 'ops@example.com' })
    Session.noteDeclaringFiles(ops, [alerts])
    Session.loader = new FakeLoader({
      [checkFile]: () => ({}),
      [alerts]: () => ({ ops }),
    })

    await Session.loadFile(checkFile)

    expect(Session.constructExports).toEqual([])
  })
})
