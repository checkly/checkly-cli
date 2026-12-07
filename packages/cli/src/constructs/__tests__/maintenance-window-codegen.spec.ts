import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { MaintenanceWindowCodegen, type MaintenanceWindowResource } from '../maintenance-window-codegen.js'
import { Context } from '../internal/codegen/index.js'
import { Program } from '../../sourcegen/index.js'

describe('MaintenanceWindowCodegen', () => {
  let rootDirectory: string

  beforeEach(async () => {
    rootDirectory = await mkdtemp(path.join(tmpdir(), 'maintenance-window-codegen-'))
  })

  afterEach(async () => {
    await rm(rootDirectory, { recursive: true, force: true })
  })

  async function generate (resource: MaintenanceWindowResource): Promise<string> {
    const program = new Program({
      rootDirectory,
      constructFileSuffix: '.check',
      specFileSuffix: '.spec',
      language: 'typescript',
    })
    const codegen = new MaintenanceWindowCodegen(program)
    const context = new Context()

    codegen.prepare('maintenance-window', resource, context)
    codegen.gencode('maintenance-window', resource, context)
    await program.realize()

    const [filePath] = program.paths
    if (filePath === undefined) {
      throw new Error('Codegen did not register a generated file')
    }
    return readFile(filePath, 'utf8')
  }

  const baseResource: MaintenanceWindowResource = {
    name: 'Weekly database maintenance',
    tags: ['database'],
    startsAt: '2030-01-01T09:00:00.000Z',
    endsAt: '2030-01-01T10:00:00.000Z',
  }

  it('emits the timezone and the pause and silence scope', async () => {
    const source = await generate({
      ...baseResource,
      timezone: 'Europe/Berlin',
      pauseAllChecks: true,
      silenceAlertsTags: ['api'],
      silenceAllAlerts: true,
    })

    expect(source).toContain(`timezone: 'Europe/Berlin'`)
    expect(source).toContain(`pauseAllChecks: true`)
    expect(source).toContain(`silenceAlertsTags: [`)
    expect(source).toContain(`silenceAllAlerts: true`)
  })

  it('emits the cron expression between the repeat unit and the repeat end', async () => {
    const source = await generate({
      ...baseResource,
      repeatCron: '0 22 * * 6',
      repeatEndsAt: '2030-06-01T00:00:00.000Z',
      timezone: 'Europe/Berlin',
    })

    expect(source).toContain(`repeatCron: '0 22 * * 6'`)
    const order = ['endsAt', 'repeatCron', 'repeatEndsAt', 'timezone'].map(key => source.indexOf(`  ${key}: `))
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(order).not.toContain(-1)
  })

  it.each([undefined, null, ''])('omits a repeatCron of %o', async repeatCron => {
    const source = await generate({ ...baseResource, repeatInterval: 1, repeatUnit: 'WEEK', repeatCron })

    expect(source).toContain(`repeatUnit: 'WEEK'`)
    expect(source).not.toContain('repeatCron')
  })

  it('emits the description right after the name', async () => {
    const source = await generate({ ...baseResource, description: 'Upgrade the database' })

    expect(source).toContain(`description: 'Upgrade the database'`)
    const order = ['name', 'description', 'tags'].map(key => source.indexOf(`  ${key}: `))
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(order).not.toContain(-1)
  })

  it.each([undefined, null, ''])('omits a description of %o', async description => {
    const source = await generate({ ...baseResource, description })

    expect(source).not.toContain('description')
  })

  it('omits unset and default values', async () => {
    const source = await generate({
      ...baseResource,
      timezone: null,
      pauseAllChecks: false,
      silenceAlertsTags: [],
      silenceAllAlerts: false,
    })

    expect(source).toContain(`tags: [`)
    expect(source).not.toContain('timezone')
    expect(source).not.toContain('pauseAllChecks')
    expect(source).not.toContain('silenceAlertsTags')
    expect(source).not.toContain('silenceAllAlerts')
  })

  it('omits the UTC timezone, which is what an omitted timezone means', async () => {
    const source = await generate({ ...baseResource, timezone: 'UTC' })

    expect(source).not.toContain('timezone')
  })

  it('omits an empty tag list', async () => {
    const source = await generate({ ...baseResource, tags: [], pauseAllChecks: true })

    expect(source).not.toContain('tags')
    expect(source).toContain(`pauseAllChecks: true`)
  })
})
