import { beforeEach, describe, expect, it } from 'vitest'

import { Diagnostics, KNOWN_TIME_ZONES, MaintenanceWindow, MaintenanceWindowProps } from '../index.js'
import { Project } from '../project.js'
import { Session } from '../session.js'

const baseProps: MaintenanceWindowProps = {
  name: 'Weekly database maintenance',
  tags: ['database'],
  startsAt: new Date('2030-01-01T09:00:00.000Z'),
  endsAt: new Date('2030-01-01T10:00:00.000Z'),
  repeatInterval: 1,
  repeatUnit: 'WEEK',
}

const cronProps: MaintenanceWindowProps = {
  name: 'Saturday night maintenance',
  tags: ['database'],
  startsAt: new Date('2030-01-05T22:00:00.000Z'),
  endsAt: new Date('2030-01-05T23:00:00.000Z'),
  repeatCron: '0 22 * * 6',
}

const FIVE_FIELDS = 'A cron expression has five fields: minute, hour, day of month, month and day of week.'
const SINGLE_MINUTE = 'A cron schedule starts at most once a day, so its minute must be a single number from 0 to 59.'
const SINGLE_HOUR = 'A cron schedule starts at most once a day, so its hour must be a single number from 0 to 23.'
const CRON_CONFLICTS_WITH = (property: string) =>
  `Property "repeatCron" cannot be set when "${property}" is set.`
  + '\n\nHint: A maintenance window repeats on a cron expression or on an interval, not both.'

// 100 characters, and 101 with one more digit in the day of month list.
const longestCron = `0 22 ${'1,'.repeat(45)}1 * *`
const tooLongCron = `0 22 ${'1,'.repeat(45)}11 * *`

function errorMessages (diagnostics: Diagnostics): string[] {
  return diagnostics.observations.map(observation => observation.message)
}

async function validate (props: MaintenanceWindowProps): Promise<Diagnostics> {
  const window = new MaintenanceWindow('maintenance-window', props)
  const diagnostics = new Diagnostics()
  await window.validate(diagnostics)
  return diagnostics
}

describe('MaintenanceWindow', () => {
  beforeEach(() => {
    Session.project = new Project('project-id', {
      name: 'Test Project',
      repoUrl: 'https://github.com/checkly/checkly-cli',
    })
  })

  describe('synthesize', () => {
    it('sends UTC when no timezone is set, so a removed timezone resets to UTC', () => {
      const window = new MaintenanceWindow('maintenance-window', baseProps)
      expect(window.synthesize()).toHaveProperty('timezone', 'UTC')
    })

    it('sends the configured timezone', () => {
      const window = new MaintenanceWindow('maintenance-window', { ...baseProps, timezone: 'Europe/Berlin' })
      expect(window.synthesize()).toHaveProperty('timezone', 'Europe/Berlin')
    })

    it('sends a null repeatEndsAt when none is set, so a removed end date is cleared', () => {
      const window = new MaintenanceWindow('maintenance-window', baseProps)
      expect(window.synthesize()).toHaveProperty('repeatEndsAt', null)
    })

    it('sends the description', () => {
      const window = new MaintenanceWindow('maintenance-window', { ...baseProps, description: 'Upgrade the database' })
      expect(window.synthesize()).toHaveProperty('description', 'Upgrade the database')
    })

    it('sends a null description when none is set, so a removed description is cleared', () => {
      const window = new MaintenanceWindow('maintenance-window', baseProps)
      expect(window.synthesize()).toHaveProperty('description', null)
    })

    it('sends the cron expression as written', () => {
      const window = new MaintenanceWindow('maintenance-window', { ...cronProps, repeatCron: ' 0  22 * * 6 ' })
      expect(window.synthesize()).toHaveProperty('repeatCron', ' 0  22 * * 6 ')
    })

    it('sends a null repeatCron when none is set, so a removed expression is cleared', () => {
      const window = new MaintenanceWindow('maintenance-window', baseProps)
      expect(window.synthesize()).toHaveProperty('repeatCron', null)
    })

    it('sends the pause and silence scope', () => {
      const window = new MaintenanceWindow('maintenance-window', {
        ...baseProps,
        tags: undefined,
        pauseAllChecks: true,
        silenceAlertsTags: ['api'],
        silenceAllAlerts: false,
      })
      expect(window.synthesize()).toMatchObject({
        pauseAllChecks: true,
        silenceAlertsTags: ['api'],
        silenceAllAlerts: false,
      })
    })
  })

  describe('validate', () => {
    it.each(['America/New_York', 'UTC', 'Europe/Kyiv', 'Asia/Calcutta', 'Etc/GMT+0', 'Etc/GMT-0'])('accepts %s', async timezone => {
      const diagnostics = await validate({ ...baseProps, timezone })
      expect(diagnostics.isFatal()).toBe(false)
    })

    it.each(['+05:00', '-0300', 'Etc/GMT+5', 'Etc/GMT-14', 'Not/AZone'])('rejects %s', async timezone => {
      const diagnostics = await validate({ ...baseProps, timezone })
      expect(diagnostics.isFatal()).toBe(true)
      expect(diagnostics.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('"timezone" must be a named IANA time zone'),
        }),
      ]))
    })

    it('does not require a timezone', async () => {
      const diagnostics = await validate(baseProps)
      expect(diagnostics.isFatal()).toBe(false)
    })

    it.each([
      '0 22 * * 6',
      '59 23 * * *',
      ' 0  22 *\t* 6 ',
      longestCron,
      ` ${longestCron} `,
    ])('accepts the cron expression "%s"', async repeatCron => {
      const diagnostics = await validate({ ...cronProps, repeatCron })
      expect(diagnostics.observations).toEqual([])
    })

    it.each([
      ['0 22 * *', FIVE_FIELDS],
      ['0 22 * * 6 2030', FIVE_FIELDS],
      ['   ', FIVE_FIELDS],
      ['60 22 * * 6', SINGLE_MINUTE],
      ['*/5 22 * * 6', SINGLE_MINUTE],
      ['0 24 * * 6', SINGLE_HOUR],
      ['0 8,20 * * 6', SINGLE_HOUR],
      // The minute is reported first when both are wrong.
      ['60 24 * * 6', SINGLE_MINUTE],
      [tooLongCron, 'A cron expression has at most 100 characters.'],
      [longestCron.replaceAll(' ', '  '), 'A cron expression has at most 100 characters.'],
    ])('rejects the cron expression "%s"', async (repeatCron, reason) => {
      const diagnostics = await validate({ ...cronProps, repeatCron })
      expect(diagnostics.isFatal()).toBe(true)
      expect(errorMessages(diagnostics)).toEqual([
        `The value provided for property "repeatCron" is not valid.\n\nReason: ${reason}`,
      ])
    })

    it.each<[Partial<MaintenanceWindowProps>, string[]]>([
      [{ repeatInterval: 1, repeatUnit: 'WEEK' }, ['repeatInterval', 'repeatUnit']],
      [{ repeatInterval: 1 }, ['repeatInterval']],
      [{ repeatUnit: 'WEEK' }, ['repeatUnit']],
    ])('rejects a cron expression together with %o', async (repeat, conflicting) => {
      const diagnostics = await validate({ ...cronProps, ...repeat })
      expect(diagnostics.isFatal()).toBe(true)
      expect(errorMessages(diagnostics)).toEqual(conflicting.map(CRON_CONFLICTS_WITH))
    })

    it('warns when the window neither pauses checks nor silences alerts', async () => {
      const diagnostics = await validate({ ...baseProps, tags: undefined })
      expect(diagnostics.isFatal()).toBe(false)
      expect(diagnostics.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({ title: 'Maintenance window affects no checks' }),
      ]))
    })

    it.each<Partial<MaintenanceWindowProps>>([
      { tags: ['database'] },
      { tags: undefined, pauseAllChecks: true },
      { tags: undefined, silenceAlertsTags: ['api'] },
      { tags: undefined, silenceAllAlerts: true },
    ])('does not warn when a scope is set: %o', async scope => {
      const diagnostics = await validate({ ...baseProps, ...scope })
      expect(diagnostics.observations).toEqual([])
    })
  })

  describe('KNOWN_TIME_ZONES', () => {
    // validate() trusts listed names without consulting Intl, so the list itself must be well formed.
    // Whether the running Node recognizes each name is not asserted: older Node releases bundle older
    // tzdata and legitimately lack recently added zones.
    it('is a sorted, duplicate-free list of named zones', () => {
      expect([...KNOWN_TIME_ZONES].sort()).toEqual(KNOWN_TIME_ZONES)
      expect(new Set(KNOWN_TIME_ZONES).size).toBe(KNOWN_TIME_ZONES.length)
      expect(KNOWN_TIME_ZONES).toContain('UTC')
      const malformed = KNOWN_TIME_ZONES.filter(timeZone =>
        timeZone !== 'UTC' && !/^[A-Z][A-Za-z]+(\/[A-Z][A-Za-z0-9_+-]*){1,2}$/.test(timeZone))
      expect(malformed).toEqual([])
    })

    it('contains no names that validate() would reject', async () => {
      const diagnostics = new Diagnostics()
      for (const timezone of KNOWN_TIME_ZONES) {
        await new MaintenanceWindow(`maintenance-window-${timezone}`, { ...baseProps, timezone }).validate(diagnostics)
      }
      expect(diagnostics.isFatal()).toBe(false)
    })
  })
})
