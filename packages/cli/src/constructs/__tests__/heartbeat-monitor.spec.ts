import { beforeEach, describe, expect, it } from 'vitest'

import { Diagnostics, HeartbeatMonitor, HeartbeatMonitorProps } from '../index.js'
import { Project } from '../project.js'
import { Session } from '../session.js'

const periodProps: HeartbeatMonitorProps = {
  name: 'Nightly backup',
  period: 1,
  periodUnit: 'days',
  grace: 1,
  graceUnit: 'hours',
}

const cronProps: HeartbeatMonitorProps = {
  name: 'Weekday report',
  expression: '0 15 * * 1-5',
  grace: 30,
  graceUnit: 'minutes',
}

const PERIOD_AND_EXPRESSION = (property: string) =>
  `Property "expression" cannot be set when "${property}" is set.`
  + '\n\nHint: A heartbeat takes either period and periodUnit or a cron expression, not both.'

function errorMessages (diagnostics: Diagnostics): string[] {
  return diagnostics.observations.map(observation => observation.message)
}

async function validate (props: HeartbeatMonitorProps): Promise<Diagnostics> {
  const monitor = new HeartbeatMonitor('heartbeat', props)
  const diagnostics = new Diagnostics()
  await monitor.validate(diagnostics)
  return diagnostics
}

describe('HeartbeatMonitor', () => {
  beforeEach(() => {
    Session.project = new Project('project-id', {
      name: 'Test Project',
      repoUrl: 'https://github.com/checkly/checkly-cli',
    })
  })

  describe('synthesize', () => {
    it('sends only the period of a period heartbeat', () => {
      const monitor = new HeartbeatMonitor('heartbeat', periodProps)
      expect(monitor.synthesize().heartbeat).toStrictEqual({
        period: 1, periodUnit: 'days', grace: 1, graceUnit: 'hours',
      })
    })

    it('sends only the expression of a cron heartbeat, in UTC when no timezone is set', () => {
      const monitor = new HeartbeatMonitor('heartbeat', cronProps)
      expect(monitor.synthesize().heartbeat).toStrictEqual({
        expression: '0 15 * * 1-5', timezone: 'UTC', grace: 30, graceUnit: 'minutes',
      })
    })

    it('sends the configured timezone', () => {
      const monitor = new HeartbeatMonitor('heartbeat', { ...cronProps, timezone: 'Europe/Berlin' })
      expect(monitor.synthesize().heartbeat).toHaveProperty('timezone', 'Europe/Berlin')
    })
  })

  describe('validate', () => {
    it('accepts a period heartbeat and a cron heartbeat', async () => {
      expect((await validate(periodProps)).isFatal()).toBe(false)
      expect((await validate({ ...cronProps, timezone: 'Asia/Kolkata' })).isFatal()).toBe(false)
    })

    it('accepts an expression with extra whitespace and names', async () => {
      expect((await validate({ ...cronProps, expression: '  0  9 * JAN-MAR MON ' })).isFatal()).toBe(false)
    })

    it('rejects a period next to an expression', async () => {
      const props = { ...cronProps, period: 1, periodUnit: 'days' } as unknown as HeartbeatMonitorProps
      expect(errorMessages(await validate(props))).toEqual([
        PERIOD_AND_EXPRESSION('period'),
        PERIOD_AND_EXPRESSION('periodUnit'),
      ])
    })

    it('rejects a timezone without an expression', async () => {
      const props = { ...periodProps, timezone: 'Europe/Berlin' } as unknown as HeartbeatMonitorProps
      expect(errorMessages(await validate(props))).toEqual([
        'Property "timezone" cannot be set when "period" is set.'
        + '\n\nHint: A timezone is taken only with a cron expression.',
      ])
    })

    it.each([
      ['0 15 * *', 'A cron expression has five fields: minute, hour, day of month, month and day of week.'],
      ['0 0 15 * * 1-5', 'A cron expression has five fields: minute, hour, day of month, month and day of week.'],
      ['@daily', 'A cron expression has five fields: minute, hour, day of month, month and day of week.'],
      ['0 9 1 * 1', 'A cron expression restricts the day of month or the day of week, not both: one of them must be *.'],
      [`0 9 ${'1,'.repeat(130)}1 * *`, 'A cron expression has at most 255 characters.'],
    ])('rejects the expression %s', async (expression, reason) => {
      expect(errorMessages(await validate({ ...cronProps, expression }))).toEqual([
        `The value provided for property "expression" is not valid.\n\nReason: ${reason}`,
      ])
    })

    it.each(['+05:00', 'Mars/Olympus'])('rejects the timezone %s', async timezone => {
      expect(errorMessages(await validate({ ...cronProps, timezone }))).toEqual([
        'The value provided for property "timezone" is not valid.'
        + `\n\nReason: "timezone" must be a named IANA time zone such as "Europe/Berlin", got "${timezone}".`,
      ])
    })

    it('rejects a grace of 0 with an expression', async () => {
      expect(errorMessages(await validate({ ...cronProps, grace: 0 }))).toEqual([
        'The value provided for property "grace" is not valid.'
        + '\n\nReason: A heartbeat with a cron expression needs a grace greater than 0.',
      ])
    })

    it('treats an expression of null as no expression', async () => {
      const props = { ...periodProps, expression: null } as unknown as HeartbeatMonitorProps
      expect((await validate(props)).isFatal()).toBe(false)
      expect(new HeartbeatMonitor('heartbeat', props).synthesize().heartbeat).toStrictEqual({
        period: 1, periodUnit: 'days', grace: 1, graceUnit: 'hours',
      })
    })

    it('still accepts a grace of 0 with a period', async () => {
      expect((await validate({ ...periodProps, grace: 0 })).isFatal()).toBe(false)
    })
  })
})
