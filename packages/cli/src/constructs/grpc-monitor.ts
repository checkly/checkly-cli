import { Monitor, MonitorProps } from './monitor.js'
import { Session } from './session.js'
import { Diagnostics, WarningDiagnostic } from './diagnostics.js'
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

// The API's limits for `messages`, and the request timeout it applies when none is set.
const MAX_MESSAGES = 100
const MAX_MESSAGES_BYTES = 64 * 1024
const DEFAULT_TIMEOUT_SECONDS = 60

/** The size of the value as JSON, or undefined when JSON cannot hold it (a bigint, a cycle). */
function jsonSize (value: unknown): number | undefined {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8')
  } catch {
    return undefined
  }
}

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
    if (config.mode === 'HEALTH') {
      for (const property of ['messages', 'streamTermination'] as const) {
        if (config[property] != null) {
          invalid(property, `"${property}" cannot be used in "HEALTH" mode.`)
        }
      }
    }
    if (config.messages != null) {
      if (!Array.isArray(config.messages) || config.messages.length < 1 || config.messages.length > MAX_MESSAGES) {
        invalid('messages', `"messages" must be an array of 1 to ${MAX_MESSAGES} messages.`)
      } else {
        const size = jsonSize(config.messages)
        if (size === undefined) {
          invalid('messages', '"messages" must hold only values that can be written as JSON.')
        } else if (size > MAX_MESSAGES_BYTES) {
          invalid('messages', `"messages" must be at most ${MAX_MESSAGES_BYTES / 1024} KiB of JSON in total.`)
        }
      }
      if (config.message != null && config.message !== '') {
        invalid('message', 'Use either "message" or "messages", not both.')
      }
    }
    if (config.message != null && typeof config.message !== 'string' && jsonSize(config.message) === undefined) {
      invalid('message', '"message" must be a value that can be written as JSON.')
    }
    const limits = config.streamTermination
    if (limits != null) {
      if (limits.durationSeconds === undefined && limits.maxMessages === undefined) {
        invalid('streamTermination', 'Set "durationSeconds", "maxMessages" or both.')
      }
      if (limits.durationSeconds !== undefined && (!Number.isFinite(limits.durationSeconds)
        || limits.durationSeconds <= 0 || limits.durationSeconds > 180
        || limits.durationSeconds >= (this.request.timeout ?? DEFAULT_TIMEOUT_SECONDS))) {
        invalid('streamTermination.durationSeconds',
          '"durationSeconds" must be above 0, at most 180, and below the request timeout.')
      } else if (limits.durationSeconds !== undefined) {
        this.validateStreamDuration(diagnostics, limits.durationSeconds)
      }
      if (limits.maxMessages !== undefined && (!Number.isInteger(limits.maxMessages)
        || limits.maxMessages < 1 || limits.maxMessages > 10000)) {
        invalid('streamTermination.maxMessages', '"maxMessages" must be a whole number between 1 and 10000.')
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

  /**
   * Warns when a stream read for its full duration limit takes as long as the
   * monitor's response-time limits, because the time spent reading counts as
   * response time. A warning, not an error: the server may end the stream
   * before the limit, so a long limit can be meant.
   */
  private validateStreamDuration (diagnostics: Diagnostics, durationSeconds: number): void {
    const duration = durationSeconds * 1000
    const maxResponseTime = this.maxResponseTime ?? DEFAULT_MAX_RESPONSE_TIME
    const degradedResponseTime = this.degradedResponseTime ?? DEFAULT_DEGRADED_RESPONSE_TIME
    const [outcome, property, limit] = duration >= maxResponseTime
      ? ['fails', 'maxResponseTime', maxResponseTime]
      : duration >= degradedResponseTime
        ? ['is degraded', 'degradedResponseTime', degradedResponseTime]
        : []
    if (outcome === undefined) {
      return
    }
    diagnostics.add(new WarningDiagnostic({
      title: 'Stream duration limit reaches the response-time limit',
      message:
        `gRPC monitor "${this.logicalId}" reads a stream for up to ${duration} ms`
        + ` ("streamTermination.durationSeconds"), and "${property}" is ${limit} ms.`
        + ` The time spent reading counts as response time, so a run that reads for the full duration ${outcome}.`
        + ` Set "${property}" above ${duration}, or lower "durationSeconds".`,
    }))
  }

  synthesize () {
    const { grpcConfig } = this.request
    const message = grpcConfig?.message
    return {
      ...super.synthesize(),
      checkType: 'GRPC',
      request: {
        ...this.request,
        grpcConfig: grpcConfig && {
          ...grpcConfig,
          // The API takes the message as JSON text.
          ...(message != null && typeof message !== 'string' && { message: JSON.stringify(message) }),
          messages: grpcConfig.messages ?? null,
          streamTermination: grpcConfig.streamTermination ?? null,
        },
      },
      degradedResponseTime: this.degradedResponseTime ?? DEFAULT_DEGRADED_RESPONSE_TIME,
      maxResponseTime: this.maxResponseTime ?? DEFAULT_MAX_RESPONSE_TIME,
    }
  }
}
