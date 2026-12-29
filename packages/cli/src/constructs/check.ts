import { Ref } from './ref.js'
import { Frequency } from './frequency.js'
import { Construct } from './construct.js'
import { AlertChannel, AlertChannelRef } from './alert-channel.js'
import { EnvironmentVariable } from './environment-variable.js'
import { AlertChannelSubscription } from './alert-channel-subscription.js'
import { Session } from './session.js'
import type { Region } from '../index.js'
import type { CheckGroupV1, CheckGroupV2, CheckGroupRef } from './check-group.js'
import { PrivateLocation, PrivateLocationRef } from './private-location.js'
import { PrivateLocationCheckAssignment } from './private-location-check-assignment.js'
import {
  ExponentialRetryStrategy,
  FixedRetryStrategy,
  LinearRetryStrategy,
  NoRetriesRetryStrategy,
  RetryStrategy,
  SingleRetryRetryStrategy,
} from './retry-strategy.js'
import { AlertEscalation } from './alert-escalation-policy.js'
import { IncidentTrigger } from './incident.js'
import { ConfigDefaultsGetter, makeConfigDefaultsGetter } from './check-config.js'
import { Diagnostics } from './diagnostics.js'
import { validateRemovedDoubleCheck, validateRetiredLocations } from './internal/common-diagnostics.js'
import {
  alertChannelsOf,
  privateLocationsOf,
  validateAlertChannels,
  validatePrivateLocations,
} from './internal/construct-lists.js'
import { SINGLE_RETRY_ELSEWHERE } from './internal/default-retry-strategy.js'
import {
  InvalidPropertyValueDiagnostic,
  MissingRunLocationDiagnostic,
  DeprecatedPropertyDiagnostic,
  RemovedPropertyDiagnostic,
  UnsupportedPropertyDiagnostic,
} from './construct-diagnostics.js'
import { CheckConfigDefaults } from '../services/checkly-config-loader.js'
import {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  type StatusPageV3AutomationRule, // Used for @links in comments.
} from './status-page-v3-automation-rule.js'

type FrequencyLike = {
  frequency: number
  frequencyOffset?: number
}

type RunLocations = {
  locations?: unknown[]
  privateLocations?: unknown[]
}

function hasRunLocation ({ locations, privateLocations }: RunLocations): boolean {
  return Boolean(locations?.length || privateLocations?.length)
}

function isFrequencyLike (value: unknown): value is FrequencyLike {
  if (typeof value !== 'object' || value === null) {
    return false
  }

  const maybeFrequency = value as Partial<FrequencyLike>
  return typeof maybeFrequency.frequency === 'number'
    && (maybeFrequency.frequencyOffset === undefined || typeof maybeFrequency.frequencyOffset === 'number')
}

/**
 * Retry strategies supported by checks.
 */
export type CheckRetryStrategy =
  | LinearRetryStrategy
  | ExponentialRetryStrategy
  | FixedRetryStrategy
  | SingleRetryRetryStrategy
  | NoRetriesRetryStrategy

/**
 * The kind of durable guidance expressed by a check intent constraint.
 */
export type CheckIntentConstraintType = 'REQUIRED_OUTCOME' | 'MUST_PRESERVE'

/**
 * A typed statement that refines a check's goal.
 *
 * New constraint types can be added without changing the overall intent shape.
 */
export interface CheckIntentConstraint {
  /**
   * How root cause analysis and check repair should interpret the statement.
   */
  type: CheckIntentConstraintType

  /**
   * The durable guidance for this constraint.
   * Leading and trailing whitespace is removed during synthesis.
   *
   * @minLength 1
   * @maxLength 1000
   */
  statement: string
}

/**
 * Durable guidance describing what a check is intended to verify.
 *
 * Intent is used by Checkly's root cause analysis and check repair features.
 * It is separate from the check description and from executable assertions.
 */
export interface CheckIntent {
  /**
   * The user-visible outcome the check should verify.
   * Leading and trailing whitespace is removed during synthesis.
   *
   * @minLength 1
   * @maxLength 2000
   */
  goal: string

  /**
   * Typed outcomes and guardrails that refine the goal.
   * Omitted values are synthesized as empty backend constraint sections.
   * At most 20 constraints of each supported type may be provided.
   */
  constraints?: CheckIntentConstraint[]
}

/**
 * Intent authoring properties shared by checks and monitors that support RCA
 * and check repair.
 */
export interface CheckIntentProps {
  /**
   * Durable guidance for root cause analysis and check repair.
   *
   * Provide an object to set the intent. Left unset, or set to `null`, the
   * check has no intent.
   *
   * @defaultValue null
   * @example
   * ```typescript
   * intent: {
   *   goal: 'Verify that authenticated users can open the dashboard.',
   *   constraints: [
   *     {
   *       type: 'REQUIRED_OUTCOME',
   *       statement: 'Authentication succeeds for a valid user.',
   *     },
   *     {
   *       type: 'MUST_PRESERVE',
   *       statement: 'Do not remove or weaken the authentication assertion.',
   *     },
   *   ],
   * }
   * ```
   */
  intent?: CheckIntent | null
}

export interface AutomaticCheckRepairProps {
  /**
   * Determines whether automatic check repair is enabled for this check.
   *
   * Set it to `true` or `false` to override the account default for this
   * check. Left unset, or set to `null`, the check inherits the account-level
   * setting.
   *
   * @defaultValue null (inherit the account setting)
   */
  aiAutoRepairEnabled?: boolean | null
}

export interface ShouldFailProps {
  /**
   * Allows to invert the behaviour of when a check is considered to fail.
   * Useful for validating error status codes like 404 or 500.
   * When set to true, the check passes when it would normally fail, and
   * fails when it would normally pass.
   *
   * Only available in ApiCheck, UrlMonitor and TcpMonitor.
   *
   * @defaultValue false
   * @example
   * ```typescript
   * // Check that expects a 404 status - must set shouldFail: true
   * shouldFail: true,
   * request: {
   *   method: 'GET',
   *   url: 'https://api.example.com/nonexistent',
   *   assertions: [AssertionBuilder.statusCode().equals(404)]
   * }
   * ```
   */
  shouldFail?: boolean
}

/**
 * Base configuration properties for all check types.
 * These properties are inherited by ApiCheck, BrowserCheck, and other check types.
 */
export interface CheckProps {
  /**
   * The display name of the check. This will be shown in the Checkly dashboard.
   *
   * @example "User API Health Check"
   */
  name: string

  /**
   * A description of the check. Supports markdown.
   * Maximum 500 characters.
   *
   * @example "Validates the /users endpoint returns correct data and responds within SLA limits."
   */
  description?: string | null

  /**
   * Determines whether the check will run periodically after being deployed.
   * Set to `false` to pause a check without deleting it.
   *
   * @defaultValue true
   */
  activated?: boolean

  /**
   * Determines if any notifications will be sent out when a check fails and/or recovers.
   * Useful for temporarily silencing alerts during maintenance.
   *
   * @defaultValue false
   */
  muted?: boolean

  /**
   * An array of one or more data center locations where to run this check.
   *
   * A deployed check without any location or private location, on the
   * check, its group, or in the `checks` defaults of checkly.config.ts,
   * runs in a location chosen by Checkly, and deploying it reports a
   * warning. Test-only checks and heartbeat monitors are exempt.
   *
   * @example ['us-east-1', 'eu-west-1', 'ap-southeast-1']
   * @see {@link https://www.checklyhq.com/docs/concepts/locations/ | Global Locations}
   */
  locations?: Array<keyof Region>

  /**
   * An array of one or more private locations where to run the check.
   * PrivateLocation instances or slug name strings are allowed.
   *
   * `string` slug names are **only** allowed for private locations that **not** belong to the project. Use
   * PrivateLocation instances references for private locations created within the project.
   *
   * @example
   * ```typescript
   * // Using private location instances
   * privateLocations: [myPrivateLocation, anotherPrivateLocation]
   *
   * // Using existing private location slugs
   * privateLocations: ['my-datacenter-1', 'office-location']
   * ```
   */
  privateLocations?: Array<string | PrivateLocation | PrivateLocationRef>

  /**
   * Tags for organizing and filtering checks in the dashboard.
   *
   * @example ['production', 'api', 'critical']
   */
  tags?: Array<string>

  /**
   * How often the check should run. Can be specified in minutes or using Frequency constants.
   *
   * @example
   * ```typescript
   * frequency: Frequency.EVERY_5M // Every 5 minutes
   * ```
   */
  frequency?: number | Frequency

  /**
   * The CheckGroup that this check is part of.
   * Groups allow you to organize related checks and apply common settings.
   *
   * @example
   * ```typescript
   * // Create a new check group
   * const apiGroup = new CheckGroupV2('api-group', {
   *   name: 'API Checks'
   * })
   *
   * // Reference an existing check group by ID
   * const existingGroup = CheckGroupV2.fromId(123)
   *
   * // Use in check configuration
   * group: apiGroup  // or existingGroup
   * ```
   */
  group?: CheckGroupV1 | CheckGroupV2 | CheckGroupRef

  /**
   * List of alert channels to notify when the check fails or recovers.
   * If you don't set at least one, we won't be able to alert you in case something goes wrong with your check.
   *
   * @example
   * ```typescript
   * // Create alert channels once at the project level
   * const emailChannel = new EmailAlertChannel('team-email', {
   *   address: 'team@example.com'
   * })
   * const slackChannel = new SlackAppAlertChannel('team-slack', {
   *   slackChannels: ['#alerts']
   * })
   *
   * // Reference the channels in your check
   * alertChannels: [emailChannel, slackChannel]
   * ```
   * @see {@link https://www.checklyhq.com/docs/communicate/alerts/channels/ | Alert Channels}
   */
  alertChannels?: Array<AlertChannel | AlertChannelRef>

  /**
   * Determines the alert escalation policy for that particular check.
   * Controls when and how alerts are escalated based on failure patterns.
   *
   * @example
   * ```typescript
   * alertEscalationPolicy: AlertEscalationBuilder.runBasedEscalation(3, {
   *   amount: 2,
   *   interval: 10
   * })
   * ```
   */
  alertEscalationPolicy?: AlertEscalation

  /**
   * Determines if the check is available only when 'test' runs (not included when 'deploy' is executed).
   * Useful for development and testing scenarios.
   *
   * @defaultValue false
   */
  testOnly?: boolean

  /**
   * Sets a retry policy for the check. Use RetryStrategyBuilder to create a retry policy.
   *
   * If neither the check nor a project or group default sets one, the check
   * retries once, immediately, in a different location:
   * `RetryStrategyBuilder.singleRetry({ baseBackoffSeconds: 0, sameRegion: false })`.
   *
   * @example
   * ```typescript
   * retryStrategy: RetryStrategyBuilder.fixedStrategy({
   *   maxRetries: 3,
   *   baseBackoffSeconds: 30,
   *   sameRegion: false
   * })
   * ```
   */
  retryStrategy?: CheckRetryStrategy

  /**
   * Determines whether the check should run on all selected locations in parallel or round-robin.
   *
   * @defaultValue false (round-robin)
   * @see {@link https://www.checklyhq.com/docs/concepts/scheduling/ | Scheduling Strategies}
   */
  runParallel?: boolean

  /**
   * Determines whether the check should create and resolve an incident based on its alert configuration.
   * Incident triggers only work with v2 status pages.
   *
   * @see {@link https://www.checklyhq.com/docs/communicate/status-pages/v2-deprecated/#incident-automation-with-check-triggers | Incident automation with check triggers}
   * @deprecated Use a {@link StatusPageV3AutomationRule} on a v3 status page instead.
   */
  triggerIncident?: IncidentTrigger
}

export abstract class Check extends Construct {
  name: string
  description?: string | null
  activated?: boolean
  muted?: boolean
  /**
   * Not part of the props type, since `retryStrategy` replaces it. Plain
   * JavaScript or a type assertion can still pass it, which validation
   * reports as an error.
   */
  doubleCheck?: boolean
  shouldFail?: boolean
  locations?: Array<keyof Region>
  privateLocations?: Array<string | PrivateLocation | PrivateLocationRef>
  tags?: Array<string>
  frequency?: number
  frequencyOffset?: number
  groupId?: Ref
  alertChannels?: Array<AlertChannel | AlertChannelRef>
  testOnly?: boolean
  retryStrategy?: CheckRetryStrategy
  alertSettings?: AlertEscalation
  useGlobalAlertSettings?: boolean
  runParallel?: boolean
  /** @deprecated Use a {@link StatusPageV3AutomationRule} on a v3 status page instead. */
  triggerIncident?: IncidentTrigger
  /**
   * The declaring file relative to the directory the project is parsed
   * from; `checkly test <file>` filters on it and reporters group by it.
   * Internal.
   */
  __checkFilePath?: string
  #intent?: CheckIntent | null
  #aiAutoRepairEnabled?: boolean | null
  #removedGroupIdSet: boolean
  #group?: CheckGroupV1 | CheckGroupV2 | CheckGroupRef

  static readonly __checklyType = 'check'

  protected constructor (logicalId: string, props: CheckProps & ShouldFailProps) {
    super(Check.__checklyType, logicalId)
    this.recordProps(props)
    // Properties that are still missing after the defaults are applied are
    // reported by validate().
    const config = this.applyConfigDefaults(props)
    this.name = config.name
    this.description = config.description
    this.activated = config.activated
    this.muted = config.muted
    this.doubleCheck = (props as { doubleCheck?: boolean }).doubleCheck
    this.shouldFail = config.shouldFail
    this.locations = config.locations
    this.privateLocations = config.privateLocations
    this.tags = config.tags
    if (isFrequencyLike(config.frequency)) {
      this.frequency = config.frequency.frequency
      this.frequencyOffset = config.frequency.frequencyOffset
    } else {
      this.frequency = config.frequency
    }
    // Alert channel subscriptions will be synthesized separately in the Project construct.
    // This is due to the way things are organized on the BE.
    this.alertChannels = config.alertChannels ?? []
    this.#group = config.group
    this.groupId = config.group?.ref()
    // The props types no longer have `groupId`, but plain JavaScript or a
    // type assertion can still pass it; validate() reports it.
    this.#removedGroupIdSet = (props as { groupId?: unknown }).groupId !== undefined

    this.testOnly = config.testOnly ?? false
    this.retryStrategy = config.retryStrategy
    this.alertSettings = config.alertEscalationPolicy
    this.useGlobalAlertSettings = !this.alertSettings
    this.runParallel = config.runParallel ?? false
    this.triggerIncident = config.triggerIncident
    this.__checkFilePath = Session.relativeCheckFilePath(this.checkFileAbsolutePath)
  }

  protected async validateDoubleCheck (diagnostics: Diagnostics): Promise<void> {
    await validateRemovedDoubleCheck(diagnostics, this)
  }

  // eslint-disable-next-line require-await
  protected async validateRetryStrategyOnlyOn (diagnostics: Diagnostics): Promise<void> {
    if (this.retryStrategy) {
      const retryStrategy = this.retryStrategy as RetryStrategy
      if (retryStrategy.onlyOn) {
        if (retryStrategy.onlyOn === 'NETWORK_ERROR') {
          if (!(this.constructor as typeof Check).supportsOnlyOnNetworkError()) {
            diagnostics.add(new InvalidPropertyValueDiagnostic(
              'retryStrategy',
              new Error(
                `Using "NETWORK_ERROR" with "onlyOn" is only supported in the `
                + `ApiCheck and UrlMonitor constructs.`,
              ),
            ))
          }
        } else {
          diagnostics.add(new InvalidPropertyValueDiagnostic(
            'retryStrategy',
            new Error(
              `Unsupported value "${retryStrategy.onlyOn}" for "onlyOn".`,
            ),
          ))
        }
      }
    }
  }

  /**
   * Whether the check's retry strategy may say `onlyOn: 'NETWORK_ERROR'`.
   * Checkly applies the condition only when retrying checks of the classes
   * that return true; the others reject it. Codegen and deploy write-back
   * read it too, to leave the condition out of code for the others.
   *
   * @internal
   */
  static supportsOnlyOnNetworkError (): boolean {
    return false
  }

  protected supportsShouldFail (): boolean {
    return false
  }

  // The props types of the check types without `shouldFail` leave it out,
  // but plain JavaScript or a type assertion can still set it.
  protected validateShouldFail (diagnostics: Diagnostics): void {
    if (this.shouldFail !== undefined && !this.supportsShouldFail()) {
      diagnostics.add(new UnsupportedPropertyDiagnostic(
        'shouldFail',
        new Error(`This property is only available in the ApiCheck, UrlMonitor and TcpMonitor constructs.`),
      ))
    }
  }

  protected validateRemovedGroupId (diagnostics: Diagnostics): void {
    if (this.#removedGroupIdSet) {
      diagnostics.add(new RemovedPropertyDiagnostic(
        'groupId',
        new Error(
          `Use the "group" property with the group construct instead, e.g. `
          + `replace "groupId: myGroup.ref()" with "group: myGroup".`,
        ),
      ))
    }
  }

  // Without any location, deploy still accepts a check and it silently runs
  // in a location Checkly picks. A group's locations apply to its checks,
  // and test-only checks are never deployed.
  protected validateRunLocations (diagnostics: Diagnostics): void {
    /** A retired location is always an error, also on a test-only check. */
    validateRetiredLocations(diagnostics, this.locations)

    if (!Session.warnOnMissingCheckLocations || this.testOnly || hasRunLocation(this)) {
      return
    }

    // A group the project only references, such as CheckGroupV2.fromId(),
    // may have locations the CLI cannot see.
    const group = this.#group
    if (group && (!group.member || hasRunLocation(group as RunLocations))) {
      return
    }

    diagnostics.add(new MissingRunLocationDiagnostic())
  }

  protected get checkIntent (): CheckIntent | null | undefined {
    return this.#intent
  }

  protected set checkIntent (intent: CheckIntent | null | undefined) {
    this.#intent = intent
  }

  protected get checkAiAutoRepairEnabled (): boolean | null | undefined {
    return this.#aiAutoRepairEnabled
  }

  protected set checkAiAutoRepairEnabled (aiAutoRepairEnabled: boolean | null | undefined) {
    this.#aiAutoRepairEnabled = aiAutoRepairEnabled
  }

  protected validateTriggerIncident (diagnostics: Diagnostics): void {
    if (this.triggerIncident) {
      diagnostics.add(new DeprecatedPropertyDiagnostic(
        'triggerIncident',
        new Error(
          'Incident triggers only work with v2 status pages. '
          + 'Use a StatusPageV3AutomationRule on a v3 status page instead.'
          + '\n\n'
          + 'For more information, please see:\n'
          + '  https://www.checklyhq.com/docs/communicate/status-pages/v2-deprecated/#incident-automation-with-check-triggers',
        ),
      ))
    }
  }

  protected validateIntent (diagnostics: Diagnostics): void {
    if (this.#intent === undefined || this.#intent === null) {
      return
    }

    if (typeof this.#intent !== 'object' || Array.isArray(this.#intent)) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'intent',
        new Error('"intent" must be an object or null.'),
      ))
      return
    }

    const intent = this.#intent as unknown as Record<string, unknown>
    const supportedFields = new Set(['goal', 'constraints'])
    for (const field of Object.keys(intent)) {
      if (!supportedFields.has(field)) {
        diagnostics.add(new InvalidPropertyValueDiagnostic(
          'intent',
          new Error(
            `"intent" contains unknown field "${field}". `
            + 'Supported fields are "goal" and "constraints".',
          ),
        ))
      }
    }

    this.validateIntentStatement(diagnostics, 'intent.goal', 'goal', intent.goal, 2_000)
    this.validateIntentConstraints(diagnostics, intent.constraints)
  }

  private validateIntentConstraints (
    diagnostics: Diagnostics,
    value: unknown,
  ): void {
    if (value === undefined) {
      return
    }

    if (!Array.isArray(value)) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'intent.constraints',
        new Error('"intent.constraints" must be an array of constraint objects.'),
      ))
      return
    }

    const counts: Record<CheckIntentConstraintType, number> = {
      REQUIRED_OUTCOME: 0,
      MUST_PRESERVE: 0,
    }

    for (const [index, constraint] of value.entries()) {
      const property = `intent.constraints[${index}]`
      if (typeof constraint !== 'object' || constraint === null || Array.isArray(constraint)) {
        diagnostics.add(new InvalidPropertyValueDiagnostic(
          property,
          new Error(`"${property}" must be a constraint object.`),
        ))
        continue
      }

      const fields = constraint as Record<string, unknown>
      const supportedFields = new Set(['type', 'statement'])
      for (const field of Object.keys(fields)) {
        if (!supportedFields.has(field)) {
          diagnostics.add(new InvalidPropertyValueDiagnostic(
            property,
            new Error(
              `"${property}" contains unknown field "${field}". `
              + 'Supported fields are "type" and "statement".',
            ),
          ))
        }
      }

      const type = fields.type
      if (type !== 'REQUIRED_OUTCOME' && type !== 'MUST_PRESERVE') {
        diagnostics.add(new InvalidPropertyValueDiagnostic(
          `${property}.type`,
          new Error(
            `The intent constraint type must be "REQUIRED_OUTCOME" or "MUST_PRESERVE", got ${JSON.stringify(type)}.`,
          ),
        ))
      } else {
        counts[type] += 1
      }

      const statementLabel = type === 'REQUIRED_OUTCOME'
        ? 'required-outcome constraint statement'
        : type === 'MUST_PRESERVE'
          ? 'must-preserve constraint statement'
          : 'constraint statement'
      this.validateIntentStatement(
        diagnostics,
        `${property}.statement`,
        statementLabel,
        fields.statement,
        1_000,
      )
    }

    const constraintLabels: Record<CheckIntentConstraintType, string> = {
      REQUIRED_OUTCOME: 'required-outcome constraints',
      MUST_PRESERVE: 'must-preserve constraints',
    }
    for (const type of ['REQUIRED_OUTCOME', 'MUST_PRESERVE'] as const) {
      if (counts[type] > 20) {
        diagnostics.add(new InvalidPropertyValueDiagnostic(
          'intent.constraints',
          new Error(
            `"intent.constraints" may contain at most 20 ${constraintLabels[type]}, got ${counts[type]}.`,
          ),
        ))
      }
    }
  }

  private validateIntentStatement (
    diagnostics: Diagnostics,
    property: string,
    label: string,
    value: unknown,
    maximumLength: number,
  ): void {
    if (typeof value !== 'string') {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        property,
        new Error(`The intent ${label} must be a string.`),
      ))
      return
    }

    const trimmed = value.trim()
    if (trimmed.length === 0) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        property,
        new Error(`The intent ${label} must not be blank.`),
      ))
    } else if (trimmed.length > maximumLength) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        property,
        new Error(
          `The intent ${label} must be at most ${maximumLength} characters after trimming, `
          + `got ${trimmed.length}.`,
        ),
      ))
    }
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)
    await this.validateDoubleCheck(diagnostics)
    await this.validateRetryStrategyOnlyOn(diagnostics)
    this.validateShouldFail(diagnostics)
    this.validateRemovedGroupId(diagnostics)
    this.validateRunLocations(diagnostics)
    validatePrivateLocations(diagnostics, this.privateLocations)
    // A test-only check is never subscribed to its alert channels.
    if (!this.testOnly) {
      validateAlertChannels(diagnostics, this.alertChannels)
    }
    this.validateIntent(diagnostics)
    this.validateTriggerIncident(diagnostics)
  }

  protected configDefaultsGetter (props: CheckProps): ConfigDefaultsGetter<CheckConfigDefaults> {
    return makeConfigDefaultsGetter(
      props.group?.getCheckDefaults(),
      Session.checkDefaults,
    )
  }

  protected applyConfigDefaults<T extends CheckProps & ShouldFailProps> (props: T): T {
    const config = Object.assign({}, props)

    const defaults = this.configDefaultsGetter(props)

    config.activated ??= defaults('activated')
    config.alertChannels ??= defaults('alertChannels')
    config.alertEscalationPolicy ??= defaults('alertEscalationPolicy')
    config.frequency ??= defaults('frequency')
    config.locations ??= defaults('locations')
    config.muted ??= defaults('muted')
    config.privateLocations ??= defaults('privateLocations')
    config.retryStrategy ??= defaults('retryStrategy')
    // A project-wide `shouldFail` default only reaches the check types that
    // support the property; the others never take it.
    if (this.supportsShouldFail()) {
      config.shouldFail ??= defaults('shouldFail')
    }
    config.tags ??= defaults('tags')

    return config
  }

  /**
   * Creates alert channel subscriptions for this check.
   * Links the check to its configured alert channels to send notifications.
   * Only creates subscriptions if alert channels are configured and check is not test-only.
   */
  addSubscriptions () {
    if (this.testOnly) {
      return
    }
    for (const alertChannel of alertChannelsOf(this.alertChannels)) {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const subscription = new AlertChannelSubscription(`check-alert-channel-subscription#${this.logicalId}#${alertChannel.logicalId}`, {
        alertChannelId: Ref.from(alertChannel.logicalId),
        checkId: Ref.from(this.logicalId),
        activated: true,
      })
    }
  }

  /**
   * Creates private location assignments for this check.
   * Links the check to its configured private locations so it can run on them.
   * Only processes PrivateLocation instances, not string slugs.
   * Creates none for a test-only check: a deploy leaves the check out, and
   * Checkly refuses an assignment that refers to a check it does not contain.
   */
  addPrivateLocationCheckAssignments () {
    if (this.testOnly) {
      return
    }
    for (const privateLocation of privateLocationsOf(this.privateLocations)) {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const assignment = new PrivateLocationCheckAssignment(`private-location-check-assignment#${this.logicalId}#${privateLocation.logicalId}`, {
        privateLocationId: Ref.from(privateLocation.logicalId),
        checkId: Ref.from(this.logicalId),
      })
    }
  }

  /**
   * Gets the source file path where this check was defined.
   * Used for filtering and debugging purposes.
   *
   * @returns The absolute path to the check file, or undefined if not set
   */
  getSourceFile () {
    return this.__checkFilePath
  }

  /**
   * The retry strategy the check gets when neither its code nor a project or
   * group default sets one; `undefined` for a check type without retries.
   */
  protected defaultRetryStrategy (): CheckRetryStrategy | undefined {
    return { ...SINGLE_RETRY_ELSEWHERE }
  }

  synthesize () {
    const retryStrategy = this.retryStrategy ?? this.defaultRetryStrategy()
    const triggerIncident = (() => {
      if (this.triggerIncident) {
        const { service, ...triggerIncident } = this.triggerIncident
        return {
          ...triggerIncident,
          serviceId: service.ref(),
        }
      }
    })()

    // Both are sent for every check class, at `null` when the code leaves them
    // unset, so that a deploy owns them like every other property: the payload
    // is a complete description of the check, and a value set in Checkly on a
    // property the code does not set is cleared by the deploy (the plan lists
    // it first). A class that does not expose the property sends `null` too.
    const intent = this.#intent == null
      ? null
      : {
          goal: this.#intent.goal.trim(),
          constraints: (this.#intent.constraints ?? []).map(constraint => ({
            type: constraint.type,
            statement: constraint.statement.trim(),
          })),
        }

    return {
      name: this.name,
      description: this.description ?? null,
      intent,
      aiAutoRepairEnabled: this.#aiAutoRepairEnabled ?? null,
      activated: this.activated,
      muted: this.muted,
      shouldFail: this.shouldFail,
      locations: this.locations,

      // private-location instances are assigned with loadAllPrivateLocations()
      privateLocations: undefined,

      tags: this.tags,
      frequency: this.frequency,
      frequencyOffset: this.frequencyOffset,
      // If the check does not belong to a group, we still need to send null
      // to make sure that the group gets unassigned from any group it may
      // already have belonged to.
      groupId: this.groupId ?? null,
      // The backend doesn't actually support the `NO_RETRIES` type, it uses `null` instead. A check type
      // without retries sends `null` too: deploy only updates the fields present in the payload, so leaving
      // the key out would keep whatever strategy is already stored.
      retryStrategy: retryStrategy === undefined || retryStrategy.type === 'NO_RETRIES'
        ? null
        : retryStrategy,
      // The legacy flag the backend still takes defaults to `true`, and retries once beside a null strategy.
      // The retry strategy alone decides, so the flag is always off.
      doubleCheck: false,
      alertSettings: this.alertSettings,
      useGlobalAlertSettings: this.useGlobalAlertSettings,
      runParallel: this.runParallel,
      triggerIncident,
    }
  }
}

export interface RuntimeCheckProps extends CheckProps, CheckIntentProps {
  /**
   * The runtime version, i.e. fixed set of runtime dependencies, used to execute this check.
   *
   * @example "2024.09"
   * @see {@link https://www.checklyhq.com/docs/runtimes/ | Runtime Documentation}
   */
  runtimeId?: string

  /**
   * Environment variables available to the check script.
   * Maximum of 50 environment variables per check.
   *
   * @maxItems 50
   * @example
   * ```typescript
   * environmentVariables: [
   *   { key: 'API_TOKEN', value: '{{API_TOKEN}}', secret: true },
   *   { key: 'BASE_URL', value: 'https://api.example.com' }
   * ]
   * ```
   */
  environmentVariables?: EnvironmentVariable[]
}

export abstract class RuntimeCheck extends Check {
  runtimeId?: string
  environmentVariables?: EnvironmentVariable[]

  get intent (): CheckIntent | null | undefined {
    return this.checkIntent
  }

  set intent (intent: CheckIntent | null | undefined) {
    this.checkIntent = intent
  }

  protected constructor (logicalId: string, props: RuntimeCheckProps) {
    super(logicalId, props)
    const config = this.applyConfigDefaults(props)
    this.intent = props.intent
    this.runtimeId = config.runtimeId
    this.environmentVariables = config.environmentVariables ?? []
  }

  protected applyConfigDefaults<T extends RuntimeCheckProps> (props: T): T {
    const config = super.applyConfigDefaults(props)
    const defaults = this.configDefaultsGetter(props)

    config.environmentVariables ??= defaults('environmentVariables')
    config.runtimeId ??= defaults('runtimeId')

    return config
  }

  synthesize () {
    return {
      ...super.synthesize(),
      runtimeId: this.runtimeId,
      environmentVariables: this.environmentVariables,
    }
  }
}

/**
 * Base class for runtime checks that support automatic check repair.
 *
 * API and Playwright checks intentionally remain on `RuntimeCheck` until the
 * platform supports automatic repair for those check types.
 */
export abstract class RepairableRuntimeCheck extends RuntimeCheck {
  get aiAutoRepairEnabled (): boolean | null | undefined {
    return this.checkAiAutoRepairEnabled
  }

  set aiAutoRepairEnabled (aiAutoRepairEnabled: boolean | null | undefined) {
    this.checkAiAutoRepairEnabled = aiAutoRepairEnabled
  }

  protected constructor (logicalId: string, props: RuntimeCheckProps & AutomaticCheckRepairProps) {
    super(logicalId, props)
    this.aiAutoRepairEnabled = props.aiAutoRepairEnabled
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)
    if (this.aiAutoRepairEnabled !== undefined && this.aiAutoRepairEnabled !== null
      && typeof this.aiAutoRepairEnabled !== 'boolean') {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'aiAutoRepairEnabled',
        new Error('"aiAutoRepairEnabled" must be a boolean or null (inherit the account setting).'),
      ))
    }
  }
}
