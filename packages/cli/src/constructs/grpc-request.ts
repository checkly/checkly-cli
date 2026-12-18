import { GrpcAssertion } from './grpc-assertion.js'
import { IPFamily } from './ip.js'

/**
 * The gRPC monitoring mode.
 *
 * - `BEHAVIOR` invokes a gRPC method (requires `method`).
 * - `HEALTH` queries the standard gRPC health-check service (allows `service`).
 */
export type GrpcMode = 'BEHAVIOR' | 'HEALTH'

/** One gRPC request message: any JSON value. */
export type GrpcMessage = string | number | boolean | null | GrpcMessage[] | { [key: string]: GrpcMessage }

/**
 * How the service definition is resolved in `BEHAVIOR` mode.
 *
 * - `REFLECTION` uses server reflection.
 * - `PROTO_FILE` uses the inline `protoContent`.
 */
export type GrpcServiceDefinition = 'REFLECTION' | 'PROTO_FILE'

/**
 * The wire encoding used for a gRPC behavior request.
 */
export type GrpcEncoding = 'PROTOBUF' | 'FLATBUFFERS'

/**
 * A single gRPC metadata (request header) key/value pair.
 */
export interface GrpcMetadata {
  /**
   * The gRPC metadata (header) key.
   */
  key: string

  /**
   * The gRPC metadata (header) value.
   */
  value: string
}

/**
 * When to stop reading a server or bidirectional stream. At least one limit is
 * required; with both, the first one reached ends the stream. Stopping at a
 * limit is not a failure, and reports gRPC status 1 (`CANCELLED`).
 *
 * The time spent reading counts as response time: keep the monitor's
 * `degradedResponseTime` and `maxResponseTime` above it.
 */
export interface GrpcStreamTermination {
  /**
   * Stop after this many seconds. Must be below the request's `timeout`.
   * Fractions are allowed.
   *
   * @maximum 180
   */
  durationSeconds?: number

  /**
   * Stop after receiving this many messages.
   *
   * @minimum 1
   * @maximum 10000
   */
  maxMessages?: number
}

/**
 * gRPC-specific configuration nested inside a gRPC monitor's request.
 */
export interface GrpcConfig {
  /**
   * The gRPC monitoring mode. `BEHAVIOR` invokes a gRPC method (requires
   * `method`); `HEALTH` queries the standard gRPC health-check service (allows
   * `service`).
   *
   * @defaultValue "BEHAVIOR"
   */
  mode?: GrpcMode

  /**
   * Whether to use a TLS-encrypted connection to the gRPC server.
   *
   * @defaultValue true
   */
  tls?: boolean

  /**
   * gRPC metadata (request headers) sent with the call.
   */
  metadata?: Array<GrpcMetadata>

  /**
   * The wire encoding used for the request and response.
   *
   * @defaultValue "PROTOBUF"
   */
  encoding?: GrpcEncoding

  /**
   * How the service definition is resolved in `BEHAVIOR` mode: `REFLECTION`
   * uses server reflection; `PROTO_FILE` uses the inline `protoContent`.
   * Forbidden in `HEALTH` mode.
   *
   * @defaultValue "REFLECTION"
   */
  serviceDefinition?: GrpcServiceDefinition

  /**
   * The fully-qualified gRPC method to invoke in `BEHAVIOR` mode (e.g.
   * `package.Service/Method`). Required in `BEHAVIOR` mode; forbidden in
   * `HEALTH` mode.
   *
   * @example "/grpc.health.v1.Health/Check"
   */
  method?: string

  /**
   * The inline `.proto` file source used when `serviceDefinition` is
   * `PROTO_FILE` in `BEHAVIOR` mode.
   */
  protoContent?: string

  /**
   * A base64-encoded binary FlatBuffers schema (`.bfbs`). Required when
   * `encoding` is `FLATBUFFERS` and forbidden for Protobuf requests.
   *
   * Generate the schema with `flatc -b --schema --bfbs-builtins schema.fbs`, then load it in
   * your construct without manually encoding it:
   *
   * @example
   * ```typescript
   * bfbsContent: readFileSync('schema.bfbs').toString('base64')
   * ```
   */
  bfbsContent?: string

  /**
   * The request message sent as the gRPC call payload in `BEHAVIOR` mode, for
   * unary and server-streaming methods: those whose request type has no
   * `stream` keyword in the `.proto` definition. A string is sent as it is, as
   * JSON text; any other value is written as JSON. Cannot be combined with
   * `messages`, and not accepted by client or bidirectional streaming methods.
   * The method type is only known when the check runs, so a wrong choice
   * deploys but fails every run.
   *
   * @example
   * ```typescript
   * message: { name: 'world' }
   * ```
   */
  message?: GrpcMessage

  /**
   * The messages to send, in order, for client and bidirectional streaming
   * methods in `BEHAVIOR` mode: those whose request type has the `stream`
   * keyword in the `.proto` definition, as in
   * `rpc Chat (stream Request) returns (stream Reply)`. Takes 1 to 100 JSON
   * values of at most 64 KiB in total. Cannot be combined with `message`, and
   * not accepted by unary or server-streaming methods. The method type is only
   * known when the check runs, so a wrong choice deploys but fails every run.
   *
   * @example
   * ```typescript
   * messages: [{ name: 'first' }, { name: 'second' }]
   * ```
   */
  messages?: GrpcMessage[] | null

  /**
   * When to stop reading the responses of a server or bidirectional streaming
   * method in `BEHAVIOR` mode. Left out, the check reads until the server ends
   * the stream or the request times out.
   *
   * @example
   * ```typescript
   * streamTermination: { durationSeconds: 10, maxMessages: 5 }
   * ```
   */
  streamTermination?: GrpcStreamTermination | null

  /**
   * The service name to query in `HEALTH` mode. An empty value queries overall
   * server health. Forbidden in `BEHAVIOR` mode.
   */
  service?: string
}

/**
 * Configuration for gRPC requests.
 * Defines the connection parameters and validation rules.
 */
export interface GrpcRequest {
  /**
   * The host to connect to. Do not include a scheme or a port in this value.
   *
   * @example "grpc.example.com"
   */
  url: string

  /**
   * The port number to connect to.
   *
   * @minimum 1
   * @maximum 65535
   * @example 50051
   */
  port: number

  /**
   * The IP family to use when executing the gRPC check.
   *
   * @defaultValue "IPv4"
   */
  ipFamily?: IPFamily

  /**
   * Whether to skip SSL certificate validation when `tls` is enabled.
   *
   * @defaultValue false
   */
  skipSSL?: boolean

  /**
   * The number of seconds to wait for the gRPC call to complete before timing
   * out.
   *
   * @minimum 1
   * @maximum 180
   * @defaultValue 60
   */
  timeout?: number

  /**
   * The gRPC-specific configuration for the call.
   */
  grpcConfig: GrpcConfig

  /**
   * Assertions to validate the gRPC response.
   */
  assertions?: Array<GrpcAssertion>
}
