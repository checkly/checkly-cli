import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { generateIntoProgram } from '../../../codegen/generate.js'
import { BrowserCheck, EmailAlertChannel, UrlMonitor } from '../../../constructs/index.js'
import { ConstructCodegen } from '../../../constructs/construct-codegen.js'
import { Project } from '../../../constructs/project.js'
import { Session } from '../../../constructs/session.js'
import { Program } from '../../../sourcegen/index.js'
import { takenFilePaths } from '../plan.js'

const ROOT = path.resolve('__checks__')

describe('import plan next to the code of an earlier import', () => {
  let project: Project

  beforeEach(() => {
    Session.reset()
    project = new Project('project', { name: 'Project' })
    Session.project = project
  })

  afterEach(() => {
    Session.reset()
  })

  function declareIn (file: string, declare: () => void) {
    Session.checkFileAbsolutePath = path.join(ROOT, file)
    declare()
    Session.checkFileAbsolutePath = undefined
  }

  /** The files a plan for `resources` is written to, relative to the import's root. */
  function filesFor (...resources: any[]): string[] {
    const program = new Program({
      rootDirectory: ROOT,
      constructFileSuffix: '.check',
      specFileSuffix: '.spec',
      language: 'typescript',
    })
    const plan = { id: 'plan', createdAt: '', changes: { resources } }
    const failures = generateIntoProgram(plan.changes, program, new ConstructCodegen(program), {
      takenFilePaths: takenFilePaths(project, ROOT, plan),
    })
    expect(failures).toEqual([])
    return program.paths.map(file => path.relative(ROOT, file).split(path.sep).join('/'))
  }

  const check = (logicalId: string, checkType = 'URL') => ({
    type: 'check',
    logicalId,
    physicalId: logicalId,
    payload: {
      id: logicalId, name: 'Login', checkType, frequency: 10, request: { url: 'https://example.com' }, script: '//',
    },
  })

  const urlMonitor = (logicalId: string) => new UrlMonitor(logicalId, {
    name: 'Login',
    request: { url: 'https://example.com' },
    alertChannels: [new EmailAlertChannel(`${logicalId}-email`, { address: 'ops@example.com' })],
  })

  it('does not write a check over another one with the same name', () => {
    declareIn('resources/url-monitors/login.check.ts', () => urlMonitor('login-1'))

    expect(filesFor(check('login-2'))).toEqual(['resources/url-monitors/login-2.check.ts'])
  })

  it('finds a free name when the numbered one is taken as well', () => {
    declareIn('resources/url-monitors/login.check.ts', () => urlMonitor('login-1'))
    declareIn('resources/url-monitors/login-2.check.ts', () => urlMonitor('login-2'))

    expect(filesFor(check('login-3'), check('login-4'))).toEqual([
      'resources/url-monitors/login-3.check.ts',
      'resources/url-monitors/login-4.check.ts',
    ])
  })

  it('keeps the script of an earlier browser check, too', () => {
    declareIn('resources/browser-checks/login/login.check.ts', () => new BrowserCheck('login-1', {
      name: 'Login',
      code: { content: '//' },
    }))

    expect(filesFor(check('login-2', 'BROWSER'))).toEqual([
      'resources/browser-checks/login-2/login-2.check.ts',
      'resources/browser-checks/login-2/login-2.spec.ts',
    ])
  })

  it('replaces the file of the same check from a cancelled plan', () => {
    declareIn('resources/url-monitors/login.check.ts', () => new UrlMonitor('login-1', {
      name: 'Login',
      request: { url: 'https://example.com' },
      // Subscribes the check, which is a construct of its own.
      alertChannels: [EmailAlertChannel.fromId(1)],
    }))

    expect(filesFor(check('login-1'))).toEqual(['resources/url-monitors/login.check.ts'])
  })
})
