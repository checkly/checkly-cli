import { Construct } from './construct.js'
import {
  IntegrationNotEntitledDiagnostic,
  InvalidPropertyValueDiagnostic,
  RequiredPropertyDiagnostic,
  UnsupportedPropertyDiagnostic,
} from './construct-diagnostics.js'
import { Diagnostics } from './diagnostics.js'
import type { AlertChannelIntegration } from './internal/integrations.js'
import { validatePhysicalIdIsNumeric } from './internal/common-diagnostics.js'
import { Session } from './session.js'

/**
 * Configuration properties for alert channels.
 * These properties control when and how alerts are sent.
 *
 * @example
 * ```typescript
 * // Alert channel with custom settings
 * {
 *   sendRecovery: true,      // Alert when check recovers (default)
 *   sendFailure: true,       // Alert when check fails (default)
 *   sendDegraded: false,     // Don't alert for degraded performance (default)
 *   sslExpiry: true,         // Alert for SSL certificate expiration
 *   sslExpiryThreshold: 7    // Alert 7 days before SSL expiry
 * }
 * ```
 */
export interface AlertChannelProps {
  /**
   * Determines if an alert should be sent for check recoveries.
   * When a failing check starts passing again, recovery alerts notify that the issue is resolved.
   *
   * @defaultValue true
   */
  sendRecovery?: boolean

  /**
   * Determines if an alert should be sent for check failures.
   * When a check fails, failure alerts notify that there's an issue requiring attention.
   *
   * @defaultValue true
   */
  sendFailure?: boolean

  /**
   * Determines if an alert should be sent when a check is degraded.
   * Degraded alerts are triggered when response times exceed the degraded threshold.
   *
   * @defaultValue false
   */
  sendDegraded?: boolean

  /**
   * Determines if an alert should be sent for expiring SSL certificates.
   * SSL expiry alerts help prevent certificate-related outages.
   *
   * @defaultValue false
   */
  sslExpiry?: boolean

  /**
   * At what moment in time to start alerting on SSL certificates.
   * Specifies how many days before expiration to send the first SSL alert.
   *
   * @defaultValue 30
   * @minimum 1
   * @maximum 30
   * @example
   * ```typescript
   * sslExpiryThreshold: 7  // Alert 7 days before SSL certificate expires
   * sslExpiryThreshold: 30 // Alert 30 days before expiration (default)
   * ```
   */
  sslExpiryThreshold?: number
}

/**
 * Which Errors events notify an alert channel. Every alert channel type
 * accepts these except SMS and phone call, which never receive Errors
 * notifications.
 */
export interface ErrorsNotificationProps {
  /**
   * Determines if an Errors notification should be sent when a new error is
   * created.
   *
   * When unset, Checkly applies its default: on for every channel.
   */
  sendErrorCreated?: boolean

  /**
   * Determines if an Errors notification should be sent when a resolved error
   * occurs again.
   *
   * When unset, Checkly applies its default: on for every channel.
   */
  sendErrorRegression?: boolean

  /**
   * Determines if an Errors notification should be sent when an error is
   * resolved.
   *
   * When unset, Checkly applies its default: on for PagerDuty and Opsgenie
   * channels, and for webhook channels whose Errors template reads
   * `{{ALERT_STATUS}}`; off for every other channel.
   */
  sendErrorResolved?: boolean

  /**
   * @deprecated Use {@link ErrorsNotificationProps.sendErrorCreated}. When
   * both are set, `sendErrorCreated` is used.
   */
  sendErrorGroupCreated?: boolean

  /**
   * @deprecated Use {@link ErrorsNotificationProps.sendErrorRegression}. When
   * both are set, `sendErrorRegression` is used.
   */
  sendErrorGroupRegression?: boolean

  /**
   * @deprecated Use {@link ErrorsNotificationProps.sendErrorResolved}. When
   * both are set, `sendErrorResolved` is used.
   */
  sendErrorGroupResolved?: boolean
}

// Each Errors notification prop with its first name.
const ERRORS_NOTIFICATION_RENAMES = [
  ['sendErrorCreated', 'sendErrorGroupCreated'],
  ['sendErrorRegression', 'sendErrorGroupRegression'],
  ['sendErrorResolved', 'sendErrorGroupResolved'],
] as const satisfies readonly (readonly [keyof ErrorsNotificationProps, keyof ErrorsNotificationProps])[]

type ErrorsNotificationProp = typeof ERRORS_NOTIFICATION_RENAMES[number][0]

/**
 * Creates a reference to an existing Alert Channel.
 *
 * References link existing resources to a project without managing them.
 *
 * Use {@link AlertChannel.fromId()} instead of instantiating this class directly.
 */
export class AlertChannelRef extends Construct {
  constructor (logicalId: string, physicalId: number) {
    super(AlertChannel.__checklyType, logicalId, physicalId, false)
    Session.registerConstruct(this)
  }

  describe (): string {
    return `AlertChannelRef:${this.logicalId}`
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)
    await validatePhysicalIdIsNumeric(diagnostics, 'AlertChannel', this.physicalId)
  }

  allowInChecklyConfig () {
    return true
  }

  synthesize () {
    return null
  }
}

/**
 * Base class for creating alert channels that notify when checks fail or recover.
 *
 * Alert channels define how and when to send notifications when monitoring checks
 * fail, recover, or enter a degraded state. Checkly supports multiple alert channel types
 * including email, SMS, Slack, webhooks, and third-party integrations.
 *
 * **Plan Limitations:**
 * - **Hobby**: Up to 50 alert channels
 * - **Trial**: Up to 200 alert channels
 * - **Pay-as-you-go**: Up to 200 alert channels
 * - **Contract**: Up to 500 alert channels
 *
 * @example
 * ```typescript
 * // Email alert channel
 * const emailAlert = new EmailAlertChannel('team-email', {
 *   address: 'alerts@example.com',
 *   sendFailure: true,
 *   sendRecovery: true,
 *   sendDegraded: false
 * })
 *
 * // Slack App alert channel with SSL monitoring
 * const slackAlert = new SlackAppAlertChannel('team-slack', {
 *   slackChannels: ['#alerts'],
 *   sslExpiry: true,
 *   sslExpiryThreshold: 7  // Alert 7 days before SSL expiry
 * })
 * ```
 *
 * @see {@link https://www.checklyhq.com/docs/communicate/alerts/channels/ | Alert Channels Documentation}
 */
export abstract class AlertChannel extends Construct {
  sendRecovery?: boolean
  sendFailure?: boolean
  sendDegraded?: boolean
  sslExpiry?: boolean
  sslExpiryThreshold?: number
  sendErrorCreated?: boolean
  sendErrorRegression?: boolean
  sendErrorResolved?: boolean

  // The name the code gave each Errors notification prop it set, for its
  // diagnostics.
  readonly #errorsPropNames = new Map<ErrorsNotificationProp, string>()

  /** @deprecated Use {@link AlertChannel.sendErrorCreated}, which holds the same value. */
  get sendErrorGroupCreated (): boolean | undefined {
    return this.sendErrorCreated
  }

  set sendErrorGroupCreated (value: boolean | undefined) {
    this.sendErrorCreated = value
    this.#errorsPropNames.set('sendErrorCreated', 'sendErrorGroupCreated')
  }

  /** @deprecated Use {@link AlertChannel.sendErrorRegression}, which holds the same value. */
  get sendErrorGroupRegression (): boolean | undefined {
    return this.sendErrorRegression
  }

  set sendErrorGroupRegression (value: boolean | undefined) {
    this.sendErrorRegression = value
    this.#errorsPropNames.set('sendErrorRegression', 'sendErrorGroupRegression')
  }

  /** @deprecated Use {@link AlertChannel.sendErrorResolved}, which holds the same value. */
  get sendErrorGroupResolved (): boolean | undefined {
    return this.sendErrorResolved
  }

  set sendErrorGroupResolved (value: boolean | undefined) {
    this.sendErrorResolved = value
    this.#errorsPropNames.set('sendErrorResolved', 'sendErrorGroupResolved')
  }

  static readonly __checklyType = 'alert-channel'

  /**
   * Constructs the Alert Channel instance
   *
   * @param logicalId unique project-scoped resource name identification
   * @param props alert channel configuration properties
   */
  constructor (logicalId: string, props: AlertChannelProps & ErrorsNotificationProps) {
    super(AlertChannel.__checklyType, logicalId)
    this.sendRecovery = props.sendRecovery
    this.sendFailure = props.sendFailure
    this.sendDegraded = props.sendDegraded
    this.sslExpiry = props.sslExpiry
    this.sslExpiryThreshold = props.sslExpiryThreshold
    // The new name wins when both are set.
    for (const [prop, firstName] of ERRORS_NOTIFICATION_RENAMES) {
      const name = props[prop] !== undefined ? prop : firstName
      this[prop] = props[name]
      this.#errorsPropNames.set(prop, name)
    }
  }

  /**
   * @param id - The numeric ID of the existing alert channel
   */
  static fromId (id: number) {
    return new AlertChannelRef(`alert-channel-${id}`, id)
  }

  allowInChecklyConfig () {
    return true
  }

  /**
   * Reports each secret, API key, token or webhook URL, given as
   * `[property, value]` pairs, that is not set, blank or not a string (a URL
   * object counts as set). Such a value usually
   * comes from an environment variable that has no value where the CLI runs:
   * TypeScript's `!` hides an unset one, and CI systems such as GitHub
   * Actions expand an unknown secret to an empty string. Call it from the
   * constructor; the problems go to `earlyDiagnostics`.
   *
   * Skipped when `Session.checkAlertChannelSecrets` is off, as it is for
   * commands that never send alert channels.
   *
   * @internal Used by the built-in alert channel constructs. Not part of the
   * public constructs API.
   */
  protected earlyValidateSecrets (secrets: Array<[string, unknown]>): void {
    if (!Session.checkAlertChannelSecrets) {
      return
    }
    const hint = `\n\n`
      + `Hint: If it comes from an environment variable, make sure the variable has a value`
      + ` wherever you deploy, such as in CI.`
    for (const [property, value] of secrets) {
      if (value instanceof URL) {
        continue
      } else if (value === undefined || value === null) {
        this.earlyDiagnostics.add(new RequiredPropertyDiagnostic(
          property,
          new Error(`The value of "${property}" is not set.` + hint),
        ))
      } else if (typeof value !== 'string') {
        this.earlyDiagnostics.add(new InvalidPropertyValueDiagnostic(
          property,
          new Error(`The value of "${property}" must be a string.`),
        ))
      } else if (value.trim() === '') {
        this.earlyDiagnostics.add(new InvalidPropertyValueDiagnostic(
          property,
          new Error(`The value of "${property}" must not be empty.` + hint),
        ))
      }
    }
  }

  /**
   * The integration the channel delivers its alerts through, or undefined
   * when it uses none the account reports (e.g. email).
   *
   * @internal Overridden by the built-in alert channel constructs. Not part of
   * the public constructs API.
   */
  protected integration (): AlertChannelIntegration | undefined {
    return undefined
  }

  /**
   * @internal Overridden by the SMS and phone call channels, which never
   * receive Errors notifications. Not part of the public constructs API.
   */
  protected supportsErrorsNotifications (): boolean {
    return true
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)

    this.#validateIntegrationEntitlement(diagnostics)
    this.#validateErrorsNotificationProps(diagnostics)
  }

  // The props types of channels without Errors notifications leave the
  // flags out, but plain JavaScript, a type assertion or a loader that skips
  // type checking can still set them.
  #validateErrorsNotificationProps (diagnostics: Diagnostics): void {
    if (this.supportsErrorsNotifications()) {
      return
    }
    for (const [prop] of ERRORS_NOTIFICATION_RENAMES) {
      if (this[prop] !== undefined) {
        diagnostics.add(new UnsupportedPropertyDiagnostic(
          this.#errorsPropNames.get(prop) ?? prop,
          new Error('This alert channel type does not receive Errors notifications.'),
        ))
      }
    }
  }

  /**
   * Refuses the channel when the account reports its integration as not
   * included in the plan: its alerts would never be sent, whether the channel
   * is new or was deployed before. Skipped when the API does not report the
   * integration or whether the account may use it.
   */
  #validateIntegrationEntitlement (diagnostics: Diagnostics): void {
    const integration = this.integration()
    if (integration === undefined) {
      return
    }
    const reported = Session.account?.integrations?.find(({ type }) => type === integration.type)
    if (reported?.entitled !== false) {
      return
    }
    diagnostics.add(new IntegrationNotEntitledDiagnostic(integration.name, Session.account?.id))
  }

  synthesize (): any | null {
    // Every flag is sent with its documented default when unset: a deploy
    // writes only the keys the payload carries, so an omitted flag would leave
    // a stored value in place instead of the default the code implies.
    return {
      sendRecovery: this.sendRecovery ?? true,
      sendFailure: this.sendFailure ?? true,
      sendDegraded: this.sendDegraded ?? false,
      sslExpiry: this.sslExpiry ?? false,
      sslExpiryThreshold: this.sslExpiryThreshold ?? 30,
      // The Errors defaults depend on the channel type and configuration, so
      // an unset flag is sent as null, which Checkly resolves to its default.
      // Sent under their first names, which every Checkly version accepts.
      sendErrorGroupCreated: this.sendErrorCreated ?? null,
      sendErrorGroupRegression: this.sendErrorRegression ?? null,
      sendErrorGroupResolved: this.sendErrorResolved ?? null,
    }
  }
}
