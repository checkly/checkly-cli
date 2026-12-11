import { CheckTypes } from '../constants.js'
import { Monitor, MonitorProps } from './monitor.js'
import { Session } from './session.js'
import { Diagnostics } from './diagnostics.js'
import { SslRequest } from './ssl-request.js'
import { validateResponseTimes } from './internal/common-diagnostics.js'
import { validateSslAssertion } from './ssl-assertion-validation.js'
import { validateNumericAssertion } from './internal/assertion-validation.js'
import { numericBuilderForSslAssertion } from './ssl-assertion-grammar.js'
import { RequiredPropertyDiagnostic } from './construct-diagnostics.js'
import { responseTimeLimits } from './internal/account-features.js'

// Sent for a limit the code leaves unset. Must equal the default the API
// applies to this check type: a change of the API default has to be made
// here too.
const DEFAULT_DEGRADED_RESPONSE_TIME = 3000
const DEFAULT_MAX_RESPONSE_TIME = 10000

export interface SslMonitorProps extends MonitorProps {
  /**
   * Determines the request that the monitor is going to run.
   */
  request: SslRequest

  /**
   * The handshake time in milliseconds above which the monitor is considered
   * degraded.
   *
   * @minimum 0
   * @maximum 30000
   * @defaultValue 3000
   */
  degradedResponseTime?: number

  /**
   * The handshake time in milliseconds above which the monitor is considered
   * failing. Must be greater than or equal to `degradedResponseTime`.
   *
   * @minimum 0
   * @maximum 30000
   * @defaultValue 10000
   */
  maxResponseTime?: number
}

/**
 * Creates an SSL Monitor
 */
export class SslMonitor extends Monitor {
  static readonly __checkType = CheckTypes.SSL

  request: SslRequest
  degradedResponseTime?: number
  maxResponseTime?: number

  /**
   * Constructs the SSL Monitor instance
   *
   * @param logicalId unique project-scoped resource name identification
   * @param props configuration properties
   *
   * {@link https://www.checklyhq.com/docs/constructs/ssl-monitor/ Read more in the docs}
   */

  constructor (logicalId: string, props: SslMonitorProps) {
    super(logicalId, props)

    this.request = props.request
    this.degradedResponseTime = props.degradedResponseTime
    this.maxResponseTime = props.maxResponseTime

    Session.registerConstruct(this)
    this.addSubscriptions()
    this.addPrivateLocationCheckAssignments()
  }

  describe (): string {
    return `SslMonitor:${this.logicalId}`
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)

    const config = this.request.sslConfig

    if (config?.sslClientCertificateId === undefined && config?.clientCertificateMode === 'explicit') {
      diagnostics.add(new RequiredPropertyDiagnostic(
        'sslClientCertificateId',
        new Error(
          `A value for "sslClientCertificateId" is required when "clientCertificateMode" is "explicit".`,
        ),
      ))
    }

    await validateResponseTimes(diagnostics, this, {
      ...responseTimeLimits(30_000),
      defaultMaxResponseTime: DEFAULT_MAX_RESPONSE_TIME,
    })

    for (const [index, assertion] of (this.request.assertions ?? []).entries()) {
      // One problem per assertion: the numeric check runs only when the SSL validator
      // accepted the assertion.
      if (!validateSslAssertion(diagnostics, assertion, index)) {
        validateNumericAssertion(diagnostics, assertion, index, numericBuilderForSslAssertion)
      }
    }
  }

  synthesize () {
    return {
      ...super.synthesize(),
      checkType: SslMonitor.__checkType,
      request: {
        sslConfig: {
          hostname: this.request.hostname,
          port: this.request.port,
          ipFamily: this.request.ipFamily,
          serverName: this.request.sslConfig.serverName,
          skipChainValidation: this.request.sslConfig.skipChainValidation,
          handshakeTimeoutMs: this.request.sslConfig.handshakeTimeout,
          alertDaysBeforeExpiry: this.request.sslConfig.alertDaysBeforeExpiry,
          clientCertificateMode: this.request.sslConfig.clientCertificateMode,
          securityBaseline: this.request.sslConfig.securityBaseline,
        },
        sslClientCertificateId: this.request.sslConfig.sslClientCertificateId,
        assertions: this.request.assertions,
      },
      degradedResponseTime: this.degradedResponseTime ?? DEFAULT_DEGRADED_RESPONSE_TIME,
      maxResponseTime: this.maxResponseTime ?? DEFAULT_MAX_RESPONSE_TIME,
    }
  }
}
