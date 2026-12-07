import { Construct } from './construct.js'
import { ConflictingPropertyDiagnostic, InvalidPropertyValueDiagnostic } from './construct-diagnostics.js'
import { Diagnostics, WarningDiagnostic } from './diagnostics.js'
import { Session } from './session.js'
import { isValidTimeZone, TimeZone } from './time-zone.js'

export type MaintenanceWindowRepeatUnit = 'DAY' | 'WEEK' | 'MONTH'

const REPEAT_CRON_MAX_LENGTH = 100

function normalizeRepeatCron (expression: string): string {
  return expression.trim().replace(/\s+/g, ' ')
}

function isSingleNumberUpTo (field: string | undefined, max: number): boolean {
  return field !== undefined && /^\d{1,2}$/.test(field) && Number(field) <= max
}

// The field messages match the API's. The API parses the expression itself.
// The API measures the length of the trimmed expression as it is sent.
function repeatCronTextError (expression: string): string | undefined {
  const fields = normalizeRepeatCron(expression).split(' ')
  if (fields.length !== 5) {
    return 'A cron expression has five fields: minute, hour, day of month, month and day of week.'
  }
  const [minute, hour] = fields
  if (!isSingleNumberUpTo(minute, 59)) {
    return 'A cron schedule starts at most once a day, so its minute must be a single number from 0 to 59.'
  }
  if (!isSingleNumberUpTo(hour, 23)) {
    return 'A cron schedule starts at most once a day, so its hour must be a single number from 0 to 23.'
  }
  if (expression.trim().length > REPEAT_CRON_MAX_LENGTH) {
    return `A cron expression has at most ${REPEAT_CRON_MAX_LENGTH} characters.`
  }
  return undefined
}

export interface MaintenanceWindowProps {
  /**
   * The name of the maintenance window.
   */
  name: string
  /**
   * A description of the maintenance window.
   *
   * @maxLength 2000
   * @example 'Database upgrade to the next major version'
   */
  description?: string
  /**
   * Tags that select which checks are paused during the maintenance window.
   * A window must set at least one of `tags`, `pauseAllChecks`, `silenceAlertsTags` or `silenceAllAlerts`.
   */
  tags?: Array<string>
  /**
   * The start date and time of the maintenance window in ISO 8601 format, "YYYY-MM-DDTHH:mm:ss.sssZ" as returned by
   * `new Date()`
   */
  startsAt: Date
  /**
   * The end date and time of the maintenance window in ISO 8601 format, "YYYY-MM-DDTHH:mm:ss.sssZ" as returned by
   * `new Date()`
   */
  endsAt: Date
  /**
   * The repeat interval of the maintenance window from the first occurrence.
   */
  repeatInterval?: number
  /**
   * The repeat strategy for the maintenance window. This is mandatory when you specify a repeat interval.
   */
  repeatUnit?: MaintenanceWindowRepeatUnit
  /**
   * A five-field cron expression (minute, hour, day of month, month, day of week) that sets when the
   * maintenance window repeats. The expression is read in `timezone`.
   *
   * The minute and the hour must each be a single number, so the window starts at most once a day.
   * `startsAt` must be an occurrence of the expression. It cannot be combined with `repeatInterval`
   * and `repeatUnit`.
   *
   * @example '0 22 * * 6' // Every Saturday at 22:00
   */
  repeatCron?: string
  /**
   * The end date and time when the maintenance window should stop repeating.
   */
  repeatEndsAt?: Date
  /**
   * The named IANA time zone used to schedule recurring occurrences, e.g. `'America/New_York'`.
   * Occurrences keep the same local time across daylight-saving changes.
   *
   * `startsAt` and `endsAt` remain absolute instants; the time zone does not reinterpret them.
   * UTC offsets such as `'+05:00'` or `'Etc/GMT+5'` are not accepted. Removing a previously set
   * time zone resets the window to UTC on the next deploy. The time zone cannot be changed while a
   * maintenance is active.
   *
   * @defaultValue 'UTC'
   */
  timezone?: TimeZone
  /**
   * When true, checks are paused for every check in the account, regardless of `tags`.
   */
  pauseAllChecks?: boolean
  /**
   * A list of tags that filter which checks have their alerts silenced. Ignored when
   * `silenceAllAlerts` is true.
   */
  silenceAlertsTags?: Array<string>
  /**
   * When true, alerts are silenced for every check in the account, overriding
   * `silenceAlertsTags`.
   */
  silenceAllAlerts?: boolean
}

/**
 * Creates a Maintenance Window
 *
 * @remarks
 *
 * This class make use of the Maintenance Window endpoints.
 */
export class MaintenanceWindow extends Construct {
  name: string
  description?: string
  tags?: Array<string>
  startsAt: Date
  endsAt: Date
  repeatInterval?: number
  repeatUnit?: MaintenanceWindowRepeatUnit
  repeatCron?: string
  repeatEndsAt?: Date
  timezone: TimeZone
  pauseAllChecks?: boolean
  silenceAlertsTags?: Array<string>
  silenceAllAlerts?: boolean

  static readonly __checklyType = 'maintenance-window'

  /**
   * Constructs the Maintenance Window instance
   *
   * @param logicalId unique project-scoped resource name identification
   * @param props maintenance window configuration properties
   *
   * {@link https://www.checklyhq.com/docs/constructs/maintenance-window/ Read more in the docs}
   */
  constructor (logicalId: string, props: MaintenanceWindowProps) {
    super(MaintenanceWindow.__checklyType, logicalId)
    this.name = props.name
    this.description = props.description
    this.tags = props.tags
    this.startsAt = props.startsAt
    this.endsAt = props.endsAt
    this.repeatInterval = props.repeatInterval
    this.repeatUnit = props.repeatUnit
    this.repeatCron = props.repeatCron
    this.repeatEndsAt = props.repeatEndsAt
    this.timezone = props.timezone ?? 'UTC'
    this.pauseAllChecks = props.pauseAllChecks
    this.silenceAlertsTags = props.silenceAlertsTags
    this.silenceAllAlerts = props.silenceAllAlerts
    Session.registerConstruct(this)
  }

  describe (): string {
    return `MaintenanceWindow:${this.logicalId}`
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)

    if (!isValidTimeZone(this.timezone)) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'timezone',
        new Error(
          `"timezone" must be a named IANA time zone such as "America/New_York", got "${this.timezone}".`
          + ` UTC offsets such as "+05:00" or "Etc/GMT+5" are not supported.`,
        ),
      ))
    }

    if (this.repeatCron !== undefined) {
      const textError = repeatCronTextError(this.repeatCron)
      if (textError !== undefined) {
        diagnostics.add(new InvalidPropertyValueDiagnostic('repeatCron', new Error(textError)))
      }

      for (const property of ['repeatInterval', 'repeatUnit'] as const) {
        if (this[property] !== undefined) {
          diagnostics.add(new ConflictingPropertyDiagnostic(
            'repeatCron',
            property,
            new Error('A maintenance window repeats on a cron expression or on an interval, not both.'),
          ))
        }
      }
    }

    const pausesChecks = this.pauseAllChecks || !!this.tags?.length
    const silencesAlerts = this.silenceAllAlerts || !!this.silenceAlertsTags?.length
    if (!pausesChecks && !silencesAlerts) {
      diagnostics.add(new WarningDiagnostic({
        title: 'Maintenance window affects no checks',
        message:
          `Maintenance window "${this.logicalId}" neither pauses checks nor silences alerts. `
          + `Set "tags" or "pauseAllChecks" to pause checks, or "silenceAlertsTags" or "silenceAllAlerts" `
          + `to silence alerts.`,
      }))
    }
  }

  synthesize (): any | null {
    return {
      name: this.name,
      // An omitted description keeps the stored one on update, so null is sent to clear it.
      description: this.description ?? null,
      tags: this.tags,
      startsAt: this.startsAt,
      endsAt: this.endsAt,
      repeatInterval: this.repeatInterval,
      repeatUnit: this.repeatUnit,
      repeatCron: this.repeatCron ?? null,
      // An omitted end date keeps the stored one on update, so null is sent to clear it.
      repeatEndsAt: this.repeatEndsAt ?? null,
      timezone: this.timezone,
      pauseAllChecks: this.pauseAllChecks,
      silenceAlertsTags: this.silenceAlertsTags,
      silenceAllAlerts: this.silenceAllAlerts,
    }
  }
}
