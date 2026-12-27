import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { HeartbeatMonitorCodegen, type HeartbeatMonitorResource } from '../heartbeat-monitor-codegen.js'
import { Context } from '../internal/codegen/index.js'
import { Program } from '../../sourcegen/index.js'

describe('HeartbeatMonitorCodegen', () => {
  let rootDirectory: string

  beforeEach(async () => {
    rootDirectory = await mkdtemp(path.join(tmpdir(), 'heartbeat-monitor-codegen-'))
  })

  afterEach(async () => {
    await rm(rootDirectory, { recursive: true, force: true })
  })

  async function generate (heartbeat: HeartbeatMonitorResource['heartbeat']): Promise<string> {
    const program = new Program({
      rootDirectory,
      constructFileSuffix: '.check',
      specFileSuffix: '.spec',
      language: 'typescript',
    })
    const codegen = new HeartbeatMonitorCodegen(program)
    const resource = { checkType: 'HEARTBEAT', name: 'Weekday report', heartbeat } as HeartbeatMonitorResource

    codegen.gencode('heartbeat-monitor', resource, new Context())
    await program.realize()

    const [filePath] = program.paths
    if (filePath === undefined) {
      throw new Error('Codegen did not register a generated file')
    }
    return readFile(filePath, 'utf8')
  }

  it('emits the period of a period heartbeat', async () => {
    const source = await generate({
      period: 1, periodUnit: 'days', expression: null, timezone: null, grace: 1, graceUnit: 'hours',
    })

    expect(source).toContain(`period: 1,\n  periodUnit: 'days',\n  grace: 1,\n  graceUnit: 'hours',`)
    expect(source).not.toContain('expression')
    expect(source).not.toContain('timezone')
  })

  it('emits the expression and timezone of a cron heartbeat', async () => {
    const source = await generate({
      period: null, periodUnit: null, expression: '0 15 * * 1-5', timezone: 'Europe/Berlin', grace: 30, graceUnit: 'minutes',
    })

    expect(source).toContain(`expression: '0 15 * * 1-5',\n  timezone: 'Europe/Berlin',\n  grace: 30,`)
    expect(source).not.toContain('period')
  })

  it('omits the UTC timezone, the default of a cron heartbeat', async () => {
    const source = await generate({ expression: '*/15 * * * *', timezone: 'UTC', grace: 5, graceUnit: 'minutes' })

    expect(source).toContain(`expression: '*/15 * * * *',\n  grace: 5,`)
    expect(source).not.toContain('timezone')
  })
})
