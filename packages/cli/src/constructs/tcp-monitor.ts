import { CheckTypes } from '../constants.js'
import { Monitor, MonitorProps } from './monitor.js'
import { IPFamily } from './ip.js'
import { Session } from './session.js'
import { Assertion as CoreAssertion, NumericAssertionBuilder, GeneralAssertionBuilder } from './internal/assertion.js'
import { Diagnostics } from './diagnostics.js'
import { responseTimeLimits } from './internal/account-features.js'
import { CheckIntent, CheckIntentProps, ShouldFailProps } from './check.js'
import { validateResponseTimes } from './internal/common-diagnostics.js'
import { validateNumericAssertions } from './internal/assertion-validation.js'
import { numericBuilderForTcpAssertion } from './internal/numeric-assertion.js'

type TcpAssertionSource = 'RESPONSE_DATA' | 'RESPONSE_TIME'

export type TcpAssertion = CoreAssertion<TcpAssertionSource>

/**
 * Builder class for creating TCP monitor assertions.
 * Provides methods to create assertions for TCP connection responses.
 *
 * @example
 * ```typescript
 * // Response time assertions
 * TcpAssertionBuilder.responseTime().lessThan(1000)
 * TcpAssertionBuilder.responseTime().greaterThan(100)
 *
 * // Response data assertions
 * TcpAssertionBuilder.responseData().contains('SMTP')
 * TcpAssertionBuilder.responseData().notContains('error')
 * ```
 */
export class TcpAssertionBuilder {
  /**
   * Creates an assertion builder for TCP response data.
   * @param property Optional property path for response data
   * @returns A general assertion builder for response data content
   */
  static responseData (property?: string) {
    return new GeneralAssertionBuilder<TcpAssertionSource>('RESPONSE_DATA', property)
  }

  /**
   * Creates an assertion builder for TCP response time.
   * @returns A numeric assertion builder for response time in milliseconds
   */
  static responseTime () {
    return new NumericAssertionBuilder<TcpAssertionSource>('RESPONSE_TIME')
  }
}

/**
 * Configuration for TCP connection requests in TCP checks.
 * Defines the connection parameters and validation rules.
 */
export interface TcpRequest {
  /**
   * The hostname the connection should be made to.
   * Do not include a scheme or a port in the hostname.
   *
   * @example 'api.example.com' | '192.168.1.1'
   */
  hostname: string

  /**
   * The port the connection should be made to.
   *
   * @minimum 1
   * @maximum 65535
   * @example 443 | 80 | 22 | 3306
   */
  port: number

  /**
   * Assertions to validate the TCP response.
   * Check the main Checkly documentation on TCP assertions for specific values
   * that you can use in the "property" field.
   */
  assertions?: Array<TcpAssertion>

  /**
   * The IP family to use for the connection.
   *
   * @defaultValue 'IPv4'
   */
  ipFamily?: IPFamily

  /**
   * The data to send to the target host after connection is established.
   * Used for protocol-specific handshakes or commands.
   *
   * @example 'GET / HTTP/1.1\r\nHost: example.com\r\n\r\n'
   */
  data?: string
}

// Sent for a limit the code leaves unset. Must equal the default the API
// applies to this check type: a change of the API default has to be made
// here too.
const DEFAULT_DEGRADED_RESPONSE_TIME = 3000
const DEFAULT_MAX_RESPONSE_TIME = 5000

export interface TcpMonitorProps extends MonitorProps, CheckIntentProps, ShouldFailProps {
  /**
   * Determines the request that the check is going to run.
   */
  request: TcpRequest
  /**
   * The response time in milliseconds where a check should be considered degraded.
   * TCP checks have lower thresholds than HTTP checks due to protocol differences.
   *
   * @defaultValue 3000
   * @minimum 0
   * @maximum 5000
   * @example
   * ```typescript
   * degradedResponseTime: 1000  // Alert when TCP connection takes longer than 1 second
   * ```
   */
  degradedResponseTime?: number

  /**
   * The response time in milliseconds where a check should be considered failing.
   * Maximum allowed value is lower for TCP checks compared to HTTP checks.
   *
   * @defaultValue 5000
   * @minimum 0
   * @maximum 5000
   * @example
   * ```typescript
   * maxResponseTime: 3000  // Fail check if TCP connection takes longer than 3 seconds
   * ```
   */
  maxResponseTime?: number
}

/**
 * Creates a TCP Monitor
 */
export class TcpMonitor extends Monitor {
  static readonly __checkType = CheckTypes.TCP

  request: TcpRequest
  degradedResponseTime?: number
  maxResponseTime?: number

  get intent (): CheckIntent | null | undefined {
    return this.checkIntent
  }

  set intent (intent: CheckIntent | null | undefined) {
    this.checkIntent = intent
  }

  /**
   * Constructs the TCP Monitor instance
   *
   * @param logicalId unique project-scoped resource name identification
   * @param props configuration properties
   *
   * {@link https://www.checklyhq.com/docs/constructs/tcp-monitor/ Read more in the docs}
   */

  constructor (logicalId: string, props: TcpMonitorProps) {
    super(logicalId, props)

    this.intent = props.intent
    this.request = props.request
    this.degradedResponseTime = props.degradedResponseTime
    this.maxResponseTime = props.maxResponseTime

    Session.registerConstruct(this)
    this.addSubscriptions()
    this.addPrivateLocationCheckAssignments()
  }

  protected supportsShouldFail (): boolean {
    return true
  }

  describe (): string {
    return `TcpMonitor:${this.logicalId}`
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)

    await validateResponseTimes(diagnostics, this, responseTimeLimits(5_000))

    validateNumericAssertions(diagnostics, this.request?.assertions, numericBuilderForTcpAssertion)
  }

  synthesize () {
    return {
      ...super.synthesize(),
      checkType: TcpMonitor.__checkType,
      request: this.request,
      degradedResponseTime: this.degradedResponseTime ?? DEFAULT_DEGRADED_RESPONSE_TIME,
      maxResponseTime: this.maxResponseTime ?? DEFAULT_MAX_RESPONSE_TIME,
    }
  }
}
