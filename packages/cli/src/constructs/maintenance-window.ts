import { Construct } from './construct.js'
import { ConflictingPropertyDiagnostic, InvalidPropertyValueDiagnostic } from './construct-diagnostics.js'
import { Diagnostics, WarningDiagnostic } from './diagnostics.js'
import { Ref } from './ref.js'
import { Session } from './session.js'
import { StatusPage, StatusPageRef } from './status-page.js'
import { StatusPageService, StatusPageServiceRef } from './status-page-service.js'
import { StatusPageV3, StatusPageV3Ref } from './status-page-v3.js'
import { StatusPageV3Component, StatusPageV3ComponentRef } from './status-page-v3-component.js'
import { isValidTimeZone, TimeZone } from './time-zone.js'
import { reminderMinutes, REMINDER_UNITS } from './internal/maintenance-window-reminders.js'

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

const SEVERITIES = ['MINOR', 'MEDIUM', 'MAJOR', 'CRITICAL'] as const
const COMPONENT_STATUSES = [
  'OPERATIONAL', 'UNDER_MAINTENANCE', 'DEGRADED_PERFORMANCE', 'PARTIAL_OUTAGE', 'MAJOR_OUTAGE',
] as const

/** The severity a maintenance window shows on status pages. */
export type MaintenanceWindowSeverity = typeof SEVERITIES[number]

/** The status a v3 status page component shows while the maintenance is in progress. */
export type MaintenanceWindowComponentStatus = typeof COMPONENT_STATUSES[number]
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const REMINDER_MIN_MINUTES = 60
const REMINDER_MAX_MINUTES = 10080
const REMINDER_MAX_COUNT = 3

/**
 * How long before a maintenance starts a reminder is sent, as whole days,
 * hours and minutes that add up, e.g. `{ days: 1 }` or `{ hours: 1, minutes: 30 }`.
 */
export interface MaintenanceWindowReminder {
  days?: number
  hours?: number
  minutes?: number
}

// Why a reminder is invalid, if it is: whole non-negative units only, and a
// total the backend accepts.
function reminderProblem (reminder: unknown): string | undefined {
  if (!isObject(reminder)) {
    return 'must be an object such as { hours: 2 }'
  }
  // A unit given as undefined counts as left out, as the type allows.
  const given = Object.entries(reminder).filter(([, value]) => value !== undefined)
  const unknown = given.map(([unit]) => unit).filter(unit => !REMINDER_UNITS.includes(unit))
  if (unknown.length > 0) {
    return `has unknown keys ${unknown.join(', ')}; use days, hours and minutes`
  }
  const whole = ([, value]: [string, unknown]) => Number.isInteger(value) && (value as number) >= 0
  if (given.length === 0 || !given.every(whole)) {
    return 'must give days, hours or minutes as whole numbers'
  }
  const total = reminderMinutes(reminder)
  if (total < REMINDER_MIN_MINUTES || total > REMINDER_MAX_MINUTES) {
    return 'must add up to 1 hour to 7 days'
  }
  return undefined
}

export interface MaintenanceWindowComponentImpact {
  /**
   * A component of the v3 status page this config belongs to.
   */
  component: StatusPageV3Component | StatusPageV3ComponentRef
  /**
   * The status the component shows while the maintenance is in progress.
   *
   * @defaultValue 'UNDER_MAINTENANCE'
   */
  status?: MaintenanceWindowComponentStatus
}

export interface MaintenanceWindowComponentConfig {
  /**
   * A v3 status page, which must also be listed in `statusPages`. At most
   * one config per page.
   */
  statusPage: StatusPageV3 | StatusPageV3Ref
  /**
   * When true, every component of the page is affected, including
   * components added later. Cannot be combined with `components`.
   *
   * @defaultValue false
   */
  affectAllComponents?: boolean
  /**
   * The affected components of the page and the status each one shows.
   * Required unless `affectAllComponents` is true.
   */
  components?: MaintenanceWindowComponentImpact[]
}

/**
 * How a maintenance window appears on status pages. Every field is
 * optional; the settings other than the linked pages, services and
 * components only take effect when `enabled` is true.
 *
 * Leaving out `statusPageVisibility` hides the window from status pages and
 * unlinks it from every page, service and component on the next deploy.
 */
export interface MaintenanceWindowStatusPageVisibility {
  /**
   * Whether the maintenance window appears on its linked status pages.
   *
   * @defaultValue false
   */
  enabled?: boolean
  /**
   * The severity shown on the status pages.
   */
  severity?: MaintenanceWindowSeverity
  /**
   * When true, every service of the linked status pages is affected.
   * Cannot be combined with `services`.
   *
   * @defaultValue false
   */
  affectAllServices?: boolean
  /**
   * Whether subscribers are emailed when the maintenance starts.
   *
   * @defaultValue false
   */
  notifyOnStart?: boolean
  /**
   * Whether subscribers are emailed when the maintenance ends.
   *
   * @defaultValue false
   */
  notifyOnEnd?: boolean
  /**
   * Whether incidents created automatically for the affected services are
   * suppressed during the maintenance.
   *
   * @defaultValue false
   */
  suppressAutoIncidents?: boolean
  /**
   * When subscribers are emailed a reminder before the maintenance starts:
   * at most 3 different times, each from 1 hour to 7 days before.
   *
   * @example [{ days: 1 }, { hours: 2 }]
   */
  notifyBefore?: MaintenanceWindowReminder[]
  /**
   * Whether the maintenance starts automatically at its scheduled time.
   *
   * @defaultValue true
   */
  autoStart?: boolean
  /**
   * Whether the maintenance ends automatically at its scheduled end.
   *
   * @defaultValue true
   */
  autoEnd?: boolean
  /**
   * Whether the status pages show which services the maintenance affects.
   * When false, the maintenance period also counts as regular downtime in
   * the services' uptime.
   *
   * @defaultValue true
   */
  showAffectedServices?: boolean
  /**
   * The status pages the maintenance window is linked to: a
   * {@link StatusPageV3} declared in the project or referenced with
   * {@link StatusPageV3.fromId()}. A linked page needs `services`,
   * `affectAllServices` or an entry in `componentConfigs`.
   *
   * A deprecated v2 {@link StatusPage}, declared in the project or referenced
   * with {@link StatusPage.fromId()}, is also accepted. A v2 page shows
   * services, so it is affected through `services` or `affectAllServices`,
   * never `componentConfigs`.
   */
  statusPages?: Array<StatusPageV3 | StatusPageV3Ref | StatusPage | StatusPageRef>
  /**
   * The affected status page services, declared in the project or
   * referenced with {@link StatusPageService.fromId()}.
   */
  services?: Array<StatusPageService | StatusPageServiceRef>
  /**
   * The affected components of each linked v3 status page.
   */
  componentConfigs?: MaintenanceWindowComponentConfig[]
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
  /**
   * How the maintenance window appears on status pages: whether it is
   * shown, the linked pages, the affected services and components, and the
   * subscriber notifications.
   *
   * Leaving it out hides the window from status pages and unlinks it on the
   * next deploy, replacing settings made in the Checkly app.
   */
  statusPageVisibility?: MaintenanceWindowStatusPageVisibility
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
  statusPageVisibility?: MaintenanceWindowStatusPageVisibility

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
    this.recordProps(props)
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
    this.statusPageVisibility = props.statusPageVisibility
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

    this.validateStatusPageVisibility(diagnostics)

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

  // The rules that need no account data; the backend checks the rest (page
  // versions, which page a service or referenced component belongs to).
  private validateStatusPageVisibility (diagnostics: Diagnostics): void {
    const visibility: unknown = this.statusPageVisibility
    if (visibility === undefined) {
      return
    }
    const invalid = (message: string) => diagnostics.add(new InvalidPropertyValueDiagnostic(
      'statusPageVisibility',
      new Error(message),
    ))
    if (!isObject(visibility)) {
      invalid('Value must be an object.')
      return
    }
    // A list that is not an array is reported and then read as empty.
    const list = (key: string): unknown[] => {
      const value = visibility[key]
      if (value === undefined) {
        return []
      }
      if (!Array.isArray(value)) {
        invalid(`"${key}" must be an array.`)
        return []
      }
      return value
    }

    if (visibility.severity !== undefined && !(SEVERITIES as readonly unknown[]).includes(visibility.severity)) {
      invalid(`"severity" must be one of ${SEVERITIES.join(', ')}.`)
    }

    const reminders = list('notifyBefore')
    if (reminders.length > REMINDER_MAX_COUNT) {
      invalid(`"notifyBefore" holds at most ${REMINDER_MAX_COUNT} reminders.`)
    }
    // `{ hours: 24 }` and `{ days: 1 }` are the same reminder.
    const totals = new Set<number>()
    for (const reminder of reminders) {
      const problem = reminderProblem(reminder)
      if (problem !== undefined) {
        invalid(`"notifyBefore" reminder ${JSON.stringify(reminder)} ${problem}.`)
        continue
      }
      const total = reminderMinutes(reminder as MaintenanceWindowReminder)
      if (totals.has(total)) {
        invalid(`"notifyBefore" lists the same time twice: ${JSON.stringify(reminder)}.`)
      }
      totals.add(total)
    }

    // A page or service is linked once; the account cannot hold it twice.
    const reportRepeated = (key: string, values: unknown[]) => {
      const seen = new Set<string>()
      const repeated = new Set<string>()
      for (const value of values) {
        if (value instanceof Construct) {
          if (seen.has(value.logicalId)) {
            repeated.add(value.logicalId)
          }
          seen.add(value.logicalId)
        }
      }
      for (const logicalId of repeated) {
        invalid(`"${key}" lists "${logicalId}" more than once.`)
      }
    }

    const statusPages = list('statusPages')
    reportRepeated('statusPages', statusPages)
    for (const page of statusPages) {
      if (!(page instanceof StatusPageV3) && !(page instanceof StatusPageV3Ref)
        && !(page instanceof StatusPage) && !(page instanceof StatusPageRef)) {
        invalid('"statusPages" values must be StatusPageV3 constructs or StatusPageV3.fromId() '
          + '(or the deprecated StatusPage constructs or StatusPage.fromId()).')
      }
    }

    const services = list('services')
    reportRepeated('services', services)
    for (const service of services) {
      if (!(service instanceof StatusPageService) && !(service instanceof StatusPageServiceRef)) {
        invalid('"services" values must be StatusPageService constructs or StatusPageService.fromId().')
      }
    }
    if (visibility.affectAllServices === true && services.length > 0) {
      invalid('"affectAllServices" and "services" cannot be combined. Use one or the other.')
    }

    const componentConfigs = list('componentConfigs')
    const linkedPages = new Set(statusPages.map(page => (page as Partial<Construct> | null)?.logicalId))
    const configuredPages = new Set<string>()
    for (const config of componentConfigs) {
      if (!isObject(config)) {
        invalid('"componentConfigs" values must be objects.')
        continue
      }
      const { statusPage, affectAllComponents } = config
      if (statusPage instanceof StatusPage || statusPage instanceof StatusPageRef) {
        invalid(`"componentConfigs": "${statusPage.logicalId}" is a v2 status page, which shows services, not `
          + 'components. Affect it through "services" or "affectAllServices".')
        continue
      }
      if (!(statusPage instanceof StatusPageV3) && !(statusPage instanceof StatusPageV3Ref)) {
        invalid('"componentConfigs" status pages must be StatusPageV3 constructs or StatusPageV3.fromId().')
        continue
      }
      const page = statusPage.logicalId
      if (configuredPages.has(page)) {
        invalid(`"componentConfigs" has more than one config for status page "${page}".`)
      }
      configuredPages.add(page)
      if (!linkedPages.has(page)) {
        invalid(`"componentConfigs" status page "${page}" must also be listed in "statusPages".`)
      }
      let components: unknown[] = []
      if (Array.isArray(config.components)) {
        components = config.components
      } else if (config.components !== undefined) {
        invalid(`"components" of status page "${page}" must be an array.`)
      }
      if (affectAllComponents === true && components.length > 0) {
        invalid(`"affectAllComponents" and "components" cannot be combined (status page "${page}").`)
      }
      if (affectAllComponents !== true && components.length === 0) {
        invalid(`The config for status page "${page}" needs "components" or "affectAllComponents: true".`)
      }
      const seenComponents = new Set<string>()
      for (const entry of components) {
        if (!isObject(entry)) {
          invalid(`"components" of status page "${page}" must hold objects.`)
          continue
        }
        const { component, status } = entry
        if (!(component instanceof StatusPageV3Component) && !(component instanceof StatusPageV3ComponentRef)) {
          invalid('"components" values must be StatusPageV3Component constructs or StatusPageV3Component.fromId().')
          continue
        }
        if (seenComponents.has(component.logicalId)) {
          invalid(`Component "${component.logicalId}" is listed more than once for status page "${page}".`)
        }
        seenComponents.add(component.logicalId)
        if (status !== undefined && !(COMPONENT_STATUSES as readonly unknown[]).includes(status)) {
          invalid(`The status of component "${component.logicalId}" must be one of ${COMPONENT_STATUSES.join(', ')}.`)
        }
        // A referenced component (fromId) can only be checked on the backend.
        if (component instanceof StatusPageV3Component && component.statusPage?.logicalId !== page) {
          invalid(`Component "${component.logicalId}" belongs to another status page than "${page}".`)
        }
      }
    }

    if (statusPages.length > 0 && services.length === 0 && visibility.affectAllServices !== true
      && componentConfigs.length === 0) {
      invalid('"statusPages" needs "services", "componentConfigs" or "affectAllServices: true".')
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
      statusPageVisibility: this.synthesizeStatusPageVisibility(),
    }
  }

  // Always the whole object with its defaults: a removed setting, or a
  // removed `statusPageVisibility`, resets what the account holds.
  private synthesizeStatusPageVisibility () {
    const visibility = this.statusPageVisibility ?? {}
    return {
      enabled: visibility.enabled ?? false,
      severity: visibility.severity ?? null,
      affectAllServices: visibility.affectAllServices ?? false,
      notifyOnStart: visibility.notifyOnStart ?? false,
      notifyOnEnd: visibility.notifyOnEnd ?? false,
      suppressAutoIncidents: visibility.suppressAutoIncidents ?? false,
      reminderMinutesBefore: (visibility.notifyBefore ?? []).map(reminderMinutes),
      autoStart: visibility.autoStart ?? true,
      autoEnd: visibility.autoEnd ?? true,
      showAffectedServices: visibility.showAffectedServices ?? true,
      statusPageIds: (visibility.statusPages ?? []).map(page => Ref.from(page.logicalId)),
      serviceIds: (visibility.services ?? []).map(service => Ref.from(service.logicalId)),
      componentConfigs: (visibility.componentConfigs ?? []).map(config => ({
        statusPageId: Ref.from(config.statusPage.logicalId),
        affectAllComponents: config.affectAllComponents ?? false,
        components: (config.components ?? []).map(({ component, status }) => ({
          componentId: Ref.from(component.logicalId),
          status: status ?? 'UNDER_MAINTENANCE',
        })),
      })),
    }
  }
}
