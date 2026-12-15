import { Monitor, MonitorProps } from './monitor.js'
import { Session } from './session.js'
import { DateTime } from 'luxon'
import { CheckTypes } from '../constants.js'
import { Diagnostics } from './diagnostics.js'
import { ConflictingPropertyDiagnostic, InvalidPropertyValueDiagnostic } from './construct-diagnostics.js'
import { KNOWN_TIME_ZONES, TimeZone } from './time-zone.js'

type TimeUnits = 'seconds' | 'minutes' | 'hours' | 'days'

const EXPRESSION_MAX_LENGTH = 255
const PERIOD_AND_EXPRESSION =
  'A heartbeat takes either period and periodUnit or a cron expression, not both.'

export interface HeartbeatGrace {
  /**
   * The grace period to wait for before sending an alert. Between 0 seconds and 365 days.
   * Must be greater than 0 with a cron `expression`.
   */
  grace: number
  /*
    * The unit of time for the grace period.
   */
  graceUnit: TimeUnits
}

/**
 * A heartbeat that expects a ping every period.
 */
export interface HeartbeatPeriodSchedule {
  /**
   * The expected period of time between each ping. Between 30 seconds and 365 days.
   */
  period: number
  /**
   * The unit of time for the period.
   */
  periodUnit: TimeUnits
  expression?: never
  timezone?: never
}

/**
 * A heartbeat that expects a ping each time a cron expression matches.
 */
export interface HeartbeatCronSchedule {
  /**
   * A five-field cron expression (minute, hour, day of month, month, day of week) read in
   * `timezone`. Each time it matches, a ping is expected within the grace period. The day of month
   * or the day of week must be `*`. It cannot be combined with `period` and `periodUnit`.
   *
   * @example '0 15 * * 1-5' // 15:00 on every weekday
   */
  expression: string
  /**
   * The IANA time zone that `expression` is read in, e.g. `'Europe/Berlin'`.
   *
   * @defaultValue 'UTC'
   */
  timezone?: TimeZone
  period?: never
  periodUnit?: never
}

export type Heartbeat = (HeartbeatPeriodSchedule | HeartbeatCronSchedule) & HeartbeatGrace

export type HeartbeatMonitorProps = MonitorProps & Heartbeat

function _customPeriodGraceValidation (heartbeat: Heartbeat) {
  const now = DateTime.now()
  const addedGracePeriod = now.plus({ [heartbeat.graceUnit]: heartbeat.grace })

  const MAX_PERIOD_GRACE_DAYS = 365
  const MIN_PERIOD_SECONDS = 30

  if (heartbeat.period !== undefined || heartbeat.expression === undefined) {
    const addedTimePeriod = now.plus({ [heartbeat.periodUnit!]: heartbeat.period })
    if (
      addedTimePeriod.diff(now, 'days').days > MAX_PERIOD_GRACE_DAYS
      || addedTimePeriod.diff(now, 'seconds').seconds < MIN_PERIOD_SECONDS
    ) {
      throw new Error('Period must be between 30 seconds and 365 days.')
    }
  }

  if (addedGracePeriod.diff(now, 'days').days > MAX_PERIOD_GRACE_DAYS) {
    throw new Error('Grace must be less than 366 days.')
  }
}

function expressionTextError (expression: string): string | undefined {
  if (expression.length > EXPRESSION_MAX_LENGTH) {
    return `A cron expression has at most ${EXPRESSION_MAX_LENGTH} characters.`
  }
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) {
    return 'A cron expression has five fields: minute, hour, day of month, month and day of week.'
  }
  if (fields[2] !== '*' && fields[4] !== '*') {
    return 'A cron expression restricts the day of month or the day of week, not both: one of them must be *.'
  }
  return undefined
}

const knownTimeZones: ReadonlySet<string> = new Set(KNOWN_TIME_ZONES)

function isHeartbeatTimeZone (timeZone: string): boolean {
  if (knownTimeZones.has(timeZone)) {
    return true
  }
  try {
    const resolved = new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone
    return !/^[+-]/.test(resolved)
  } catch {
    return false
  }
}

/**
 * Creates a Heartbeat Monitor
 */
export class HeartbeatMonitor extends Monitor {
  heartbeat: Heartbeat

  /**
   * Constructs the Heartbeat Monitor instance
   *
   * @param logicalId unique project-scoped resource name identification
   * @param props configuration properties
   * {@link https://www.checklyhq.com/docs/constructs/heartbeat-monitor/ Read more in the docs}
   */
  constructor (logicalId: string, props: HeartbeatMonitorProps) {
    super(logicalId, props)

    _customPeriodGraceValidation(props)
    this.heartbeat = {
      period: props.period,
      periodUnit: props.periodUnit,
      expression: props.expression,
      timezone: props.timezone,
      grace: props.grace,
      graceUnit: props.graceUnit,
    } as Heartbeat

    Session.registerConstruct(this)
    this.addSubscriptions()
  }

  // Heartbeat monitors wait for pings instead of running anywhere.
  protected validateRunLocations (): void {}

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)

    const { expression, timezone, grace } = this.heartbeat
    if (expression === undefined) {
      if (timezone !== undefined) {
        diagnostics.add(new ConflictingPropertyDiagnostic(
          'timezone',
          'period',
          new Error('A timezone is taken only with a cron expression.'),
        ))
      }
      return
    }

    for (const property of ['period', 'periodUnit'] as const) {
      if (this.heartbeat[property] !== undefined) {
        diagnostics.add(new ConflictingPropertyDiagnostic('expression', property, new Error(PERIOD_AND_EXPRESSION)))
      }
    }

    const textError = expressionTextError(expression)
    if (textError !== undefined) {
      diagnostics.add(new InvalidPropertyValueDiagnostic('expression', new Error(textError)))
    }

    if (timezone !== undefined && !isHeartbeatTimeZone(timezone)) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'timezone',
        new Error(`"timezone" must be a named IANA time zone such as "Europe/Berlin", got "${timezone}".`),
      ))
    }

    if (grace <= 0) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'grace',
        new Error('A heartbeat with a cron expression needs a grace greater than 0.'),
      ))
    }
  }

  describe (): string {
    return `HeartbeatMonitor:${this.logicalId}`
  }

  synthesize (): any | null {
    const { period, periodUnit, expression, timezone, grace, graceUnit } = this.heartbeat
    return {
      ...super.synthesize(),
      checkType: CheckTypes.HEARTBEAT,
      heartbeat: expression === undefined
        ? { period, periodUnit, grace, graceUnit }
        : { expression, timezone: timezone ?? 'UTC', grace, graceUnit },
    }
  }
}
