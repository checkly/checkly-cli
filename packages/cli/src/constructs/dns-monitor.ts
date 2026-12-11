import { CheckTypes } from '../constants.js'
import { Monitor, MonitorProps } from './monitor.js'
import { Session } from './session.js'
import { Diagnostics } from './diagnostics.js'
import { validateResponseTimes } from './internal/common-diagnostics.js'
import { validateNumericAssertions } from './internal/assertion-validation.js'
import { numericBuilderForDnsAssertion } from './internal/numeric-assertion.js'
import { DnsRequest } from './dns-request.js'
import { RequiredPropertyDiagnostic } from './construct-diagnostics.js'
import { responseTimeLimits } from './internal/account-features.js'
import { CheckIntent, CheckIntentProps } from './check.js'

// Sent for a limit the code leaves unset. Must equal the default the API
// applies to this check type: a change of the API default has to be made
// here too.
const DEFAULT_DEGRADED_RESPONSE_TIME = 500
const DEFAULT_MAX_RESPONSE_TIME = 1000

export interface DnsMonitorProps extends MonitorProps, CheckIntentProps {
  /**
   * Determines the request that the monitor is going to run.
   */
  request: DnsRequest

  /**
   * The response time in milliseconds where the monitor should be considered
   * degraded.
   *
   * DNS monitors have lower thresholds than most other checks and monitors.
   *
   * @defaultValue 500
   * @minimum 0
   * @maximum 5000
   * @example
   * ```typescript
   * degradedResponseTime: 200  // Alert when DNS request takes longer than 400 milliseconds
   * ```
   */
  degradedResponseTime?: number

  /**
   * The response time in milliseconds where the monitor should be considered
   * failing.
   *
   * DNS monitors have lower thresholds than most other checks and monitors.
   *
   * @defaultValue 1000
   * @minimum 0
   * @maximum 5000
   * @example
   * ```typescript
   * maxResponseTime: 200  // Fail if DNS request takes longer than 200 milliseconds
   * ```
   */
  maxResponseTime?: number
}

/**
 * Creates a DNS Monitor
 */
export class DnsMonitor extends Monitor {
  static readonly __checkType = CheckTypes.DNS

  request: DnsRequest
  degradedResponseTime?: number
  maxResponseTime?: number

  get intent (): CheckIntent | null | undefined {
    return this.checkIntent
  }

  set intent (intent: CheckIntent | null | undefined) {
    this.checkIntent = intent
  }

  /**
   * Constructs the DNS Monitor instance
   *
   * @param logicalId unique project-scoped resource name identification
   * @param props configuration properties
   *
   * {@link https://www.checklyhq.com/docs/constructs/dns-monitor/ Read more in the docs}
   */

  constructor (logicalId: string, props: DnsMonitorProps) {
    super(logicalId, props)

    this.intent = props.intent
    this.request = props.request
    this.degradedResponseTime = props.degradedResponseTime
    this.maxResponseTime = props.maxResponseTime

    Session.registerConstruct(this)
    this.addSubscriptions()
    this.addPrivateLocationCheckAssignments()
  }

  describe (): string {
    return `DnsMonitor:${this.logicalId}`
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)

    if (this.request.nameServer && this.request.port === undefined) {
      diagnostics.add(new RequiredPropertyDiagnostic(
        'port',
        new Error(
          `A value for "port" is required when "nameServer" is set.`,
        ),
      ))
    }

    if (!this.request.nameServer && this.request.port !== undefined) {
      diagnostics.add(new RequiredPropertyDiagnostic(
        'nameServer',
        new Error(
          `A value for "nameServer" is required when "port" is set.`,
        ),
      ))
    }

    await validateResponseTimes(diagnostics, this, {
      ...responseTimeLimits(5_000),
    })

    validateNumericAssertions(diagnostics, this.request.assertions, numericBuilderForDnsAssertion)
  }

  synthesize () {
    return {
      ...super.synthesize(),
      checkType: DnsMonitor.__checkType,
      request: this.request,
      degradedResponseTime: this.degradedResponseTime ?? DEFAULT_DEGRADED_RESPONSE_TIME,
      maxResponseTime: this.maxResponseTime ?? DEFAULT_MAX_RESPONSE_TIME,
    }
  }
}
