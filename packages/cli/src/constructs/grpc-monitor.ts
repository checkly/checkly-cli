import { Monitor, MonitorProps } from './monitor.js'
import { Session } from './session.js'
import { Diagnostics } from './diagnostics.js'
import { validateResponseTimes } from './internal/common-diagnostics.js'
import { validateGrpcAssertion } from './grpc-assertion-validation.js'
import { validateNumericAssertion } from './internal/assertion-validation.js'
import { numericBuilderForGrpcAssertion } from './internal/numeric-assertion.js'
import { GrpcRequest } from './grpc-request.js'
import { responseTimeLimits } from './internal/account-features.js'
import { CheckIntent, CheckIntentProps } from './check.js'
import { InvalidPropertyValueDiagnostic, RequiredPropertyDiagnostic } from './construct-diagnostics.js'

// Sent for a limit the code leaves unset. Must equal the default the API
// applies to this check type: a change of the API default has to be made
// here too.
const DEFAULT_DEGRADED_RESPONSE_TIME = 10000
const DEFAULT_MAX_RESPONSE_TIME = 20000

export interface GrpcMonitorProps extends MonitorProps, CheckIntentProps {
  /**
   * Determines the request that the monitor is going to run.
   */
  request: GrpcRequest

  /**
   * The response time in milliseconds where the monitor should be considered
   * degraded.
   *
   * @defaultValue 10000
   * @minimum 0
   * @maximum 180000
   * @example
   * ```typescript
   * degradedResponseTime: 3000  // Alert when the gRPC call takes longer than 3 seconds
   * ```
   */
  degradedResponseTime?: number

  /**
   * The response time in milliseconds where the monitor should be considered
   * failing.
   *
   * @defaultValue 20000
   * @minimum 0
   * @maximum 180000
   * @example
   * ```typescript
   * maxResponseTime: 10000  // Fail if the gRPC call takes longer than 10 seconds
   * ```
   */
  maxResponseTime?: number
}

/**
 * Creates a gRPC Monitor
 */
export class GrpcMonitor extends Monitor {
  request: GrpcRequest
  degradedResponseTime?: number
  maxResponseTime?: number

  get intent (): CheckIntent | null | undefined {
    return this.checkIntent
  }

  set intent (intent: CheckIntent | null | undefined) {
    this.checkIntent = intent
  }

  /**
   * Constructs the gRPC Monitor instance
   *
   * @param logicalId unique project-scoped resource name identification
   * @param props configuration properties
   *
   * {@link https://www.checklyhq.com/docs/constructs/grpc-monitor/ Read more in the docs}
   */

  constructor (logicalId: string, props: GrpcMonitorProps) {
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
    return `GrpcMonitor:${this.logicalId}`
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)

    await validateResponseTimes(diagnostics, this, {
      // gRPC allows thresholds up to 180s (calls can run to the 180s timeout),
      // matching the backend's gRPC response-time limits.
      ...responseTimeLimits(180_000),
      defaultMaxResponseTime: DEFAULT_MAX_RESPONSE_TIME,
    })

    for (const [index, assertion] of (this.request.assertions ?? []).entries()) {
      // One problem per assertion: the numeric check only runs when the gRPC
      // validator accepted the assertion.
      if (!validateGrpcAssertion(diagnostics, assertion, index)) {
        validateNumericAssertion(diagnostics, assertion, index, numericBuilderForGrpcAssertion)
      }
    }

    const config = this.request.grpcConfig
    if (config === undefined) {
      diagnostics.add(new RequiredPropertyDiagnostic(
        'request.grpcConfig',
        new Error('Set "mode" to "HEALTH" for a health check, or set "method" to call a method.'),
      ))
      return
    }
    const invalid = (property: string, message: string) =>
      diagnostics.add(new InvalidPropertyValueDiagnostic(`request.grpcConfig.${property}`, new Error(message)))
    if (config.mode === 'HEALTH' && (config.messages !== undefined || config.streamTermination != null)) {
      invalid('messages', 'Streaming messages and observation limits cannot be used in HEALTH mode.')
    }
    if (config.messages !== undefined) {
      if (!Array.isArray(config.messages) || config.messages.length < 1 || config.messages.length > 100
        || Buffer.byteLength(JSON.stringify(config.messages), 'utf8') > 65536) {
        invalid('messages', 'Use a non-empty array of at most 100 messages and 64 KiB in total.')
      }
      if (config.message) invalid('message', 'Use either message or messages, not both.')
    }
    const limits = config.streamTermination
    if (limits != null) {
      if (limits.durationSeconds === undefined && limits.maxMessages === undefined) {
        invalid('streamTermination', 'Select a duration or received-message limit.')
      }
      if (limits.durationSeconds !== undefined && (!Number.isFinite(limits.durationSeconds)
        || limits.durationSeconds <= 0 || limits.durationSeconds > 180
        || limits.durationSeconds >= (this.request.timeout ?? 60))) {
        invalid('streamTermination.durationSeconds',
          'Duration must be positive, at most 180 seconds, and below the request timeout.')
      }
      if (limits.maxMessages !== undefined && (!Number.isInteger(limits.maxMessages)
        || limits.maxMessages < 1 || limits.maxMessages > 10000)) {
        invalid('streamTermination.maxMessages', 'Received-message limit must be a whole number between 1 and 10000.')
      }
    }
    if (config.mode === 'HEALTH' && config.encoding === 'FLATBUFFERS') {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'request.grpcConfig.encoding',
        new Error('"FLATBUFFERS" encoding cannot be used in "HEALTH" mode because gRPC health checks use Protobuf.'),
      ))
    } else if (config.encoding === 'FLATBUFFERS') {
      if (!config.bfbsContent) {
        diagnostics.add(new RequiredPropertyDiagnostic(
          'request.grpcConfig.bfbsContent',
          new Error('A value for "bfbsContent" is required when "encoding" is "FLATBUFFERS".'),
        ))
      }
      if (config.serviceDefinition !== undefined) {
        diagnostics.add(new InvalidPropertyValueDiagnostic(
          'request.grpcConfig.serviceDefinition',
          new Error('"serviceDefinition" cannot be used when "encoding" is "FLATBUFFERS".'),
        ))
      }
      if (config.protoContent !== undefined) {
        diagnostics.add(new InvalidPropertyValueDiagnostic(
          'request.grpcConfig.protoContent',
          new Error('"protoContent" cannot be used when "encoding" is "FLATBUFFERS".'),
        ))
      }
    } else if (config.bfbsContent !== undefined) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'request.grpcConfig.bfbsContent',
        new Error('"bfbsContent" can only be used when "encoding" is "FLATBUFFERS".'),
      ))
    }
  }

  synthesize () {
    return {
      ...super.synthesize(),
      checkType: 'GRPC',
      request: this.request,
      degradedResponseTime: this.degradedResponseTime ?? DEFAULT_DEGRADED_RESPONSE_TIME,
      maxResponseTime: this.maxResponseTime ?? DEFAULT_MAX_RESPONSE_TIME,
    }
  }
}
