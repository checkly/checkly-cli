import { CheckTypes } from '../constants.js'
import { Monitor, MonitorProps } from './monitor.js'
import { Session } from './session.js'
import { Diagnostics } from './diagnostics.js'
import { validateResponseTimes } from './internal/common-diagnostics.js'
import { validateTracerouteAssertion } from './traceroute-assertion-validation.js'
import { validateNumericAssertion } from './internal/assertion-validation.js'
import { numericBuilderForTracerouteAssertion } from './internal/numeric-assertion.js'
import { TracerouteRequest } from './traceroute-request.js'
import { responseTimeLimits } from './internal/account-features.js'

// Backend defaults applied when a limit is omitted.
const DEFAULT_DEGRADED_RESPONSE_TIME = 500
const DEFAULT_MAX_RESPONSE_TIME = 1000

export interface TracerouteMonitorProps extends MonitorProps {
  /**
   * Determines the request that the monitor is going to run.
   */
  request: TracerouteRequest

  /**
   * The final-hop average round-trip time in milliseconds where the monitor
   * should be considered degraded. Without `maxResponseTime`, values above 1000
   * are rejected. A monitor can't show as degraded when the two limits are equal.
   *
   * @defaultValue 500
   * @minimum 0
   * @maximum 30000
   * @example
   * ```typescript
   * degradedResponseTime: 300  // Degrade when the final-hop average reaches 300 ms
   * ```
   */
  degradedResponseTime?: number

  /**
   * The final-hop average round-trip time in milliseconds where the monitor
   * should be considered failing. Set to `0` to never fail on latency; the
   * degraded limit then applies on its own. Without `degradedResponseTime`,
   * values above 0 and below 500 are rejected. A monitor can't show as degraded
   * when the two limits are equal.
   *
   * @defaultValue 1000
   * @minimum 0
   * @maximum 30000
   * @example
   * ```typescript
   * maxResponseTime: 800  // Fail when the final-hop average reaches 800 ms
   * ```
   */
  maxResponseTime?: number
}

/**
 * Creates a Traceroute Monitor
 */
export class TracerouteMonitor extends Monitor {
  static readonly __checkType = CheckTypes.TRACEROUTE

  request: TracerouteRequest
  degradedResponseTime?: number
  maxResponseTime?: number

  /**
   * Constructs the Traceroute Monitor instance
   *
   * @param logicalId unique project-scoped resource name identification
   * @param props configuration properties
   *
   * {@link https://www.checklyhq.com/docs/constructs/traceroute-monitor/ Read more in the docs}
   */

  constructor (logicalId: string, props: TracerouteMonitorProps) {
    super(logicalId, props)

    this.request = props.request
    this.degradedResponseTime = props.degradedResponseTime
    this.maxResponseTime = props.maxResponseTime

    Session.registerConstruct(this)
    this.addSubscriptions()
    this.addPrivateLocationCheckAssignments()
  }

  describe (): string {
    return `TracerouteMonitor:${this.logicalId}`
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)

    await validateResponseTimes(diagnostics, this, {
      ...responseTimeLimits(30_000),
      defaultDegradedResponseTime: DEFAULT_DEGRADED_RESPONSE_TIME,
      defaultMaxResponseTime: DEFAULT_MAX_RESPONSE_TIME,
      zeroMaxResponseTimeDisablesFailure: true,
    })

    for (const [index, assertion] of (this.request.assertions ?? []).entries()) {
      // One problem per assertion: the numeric check only runs when the traceroute
      // validator accepted the assertion.
      if (!validateTracerouteAssertion(diagnostics, assertion, index)) {
        validateNumericAssertion(diagnostics, assertion, index, numericBuilderForTracerouteAssertion)
      }
    }
  }

  synthesize () {
    return {
      ...super.synthesize(),
      checkType: TracerouteMonitor.__checkType,
      request: this.request,
      degradedResponseTime: this.degradedResponseTime ?? DEFAULT_DEGRADED_RESPONSE_TIME,
      maxResponseTime: this.maxResponseTime ?? DEFAULT_MAX_RESPONSE_TIME,
    }
  }
}
