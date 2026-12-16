# gRPC Monitor

- Import the `GrpcMonitor` construct from `checkly/constructs`.
- Reference [the docs for gRPC monitors](https://www.checklyhq.com/docs/constructs/grpc-monitor/) before generating any code.
- When adding `assertions`, always use `GrpcAssertionBuilder` class.
- The `request` object must include a `url` (hostname only, no scheme), `port`, and a `grpcConfig` object.
- Use `grpcConfig.mode` to choose between `'BEHAVIOR'` (invoke an RPC) and `'HEALTH'` (standard health-check service).
- In `BEHAVIOR` mode, set `grpcConfig.method` (e.g. `'package.Service/Method'`). Use `grpcConfig.serviceDefinition` (`'REFLECTION'` or `'PROTO_FILE'`) to resolve the service definition.
- In `HEALTH` mode, optionally set `grpcConfig.service` to query a specific service; omit it to query overall server health.
- Use `degradedResponseTime` and `maxResponseTime` (milliseconds) to configure response time thresholds.
- **Plan-gated properties:** `retryStrategy`, `runParallel`, and higher frequencies are not available on all plans. Check entitlements matching `UPTIME_CHECKS_*` before using these. Omit any property whose entitlement is disabled. See `npx checkly skills manage` for details.

<!-- EXAMPLE: GRPC_MONITOR -->

## FlatBuffers services

Only applies when the service uses FlatBuffers instead of Protobuf. Protobuf is the default; omit `grpcConfig.encoding` otherwise.

- FlatBuffers requires `BEHAVIOR` mode; `HEALTH` mode always uses Protobuf.
- Compile the `.fbs` source schema to a binary `.bfbs` schema with `flatc -b --schema --bfbs-builtins schema.fbs`. `--bfbs-builtins` preserves attributes used for streaming and nested FlatBuffers fields.
- Set `grpcConfig.encoding` to `'FLATBUFFERS'` and load the compiled schema as base64 into `bfbsContent`. Do not set `serviceDefinition` or `protoContent`; FlatBuffers has no server reflection.

```typescript
import { readFileSync } from 'node:fs'

request: {
  url: 'grpc.example.com',
  port: 443,
  grpcConfig: {
    mode: 'BEHAVIOR',
    encoding: 'FLATBUFFERS',
    bfbsContent: readFileSync('schema.bfbs').toString('base64'),
    method: 'example.Greeter/Greet',
    message: JSON.stringify({ name: 'Checkly' }),
  },
}
```

## Streaming RPCs

The schema declares whether an RPC is unary, server streaming, client streaming, or bidirectional. The request configuration supplies the messages separately.

For client and bidirectional streaming, supply `messages` as an ordered array of JSON values instead of `message`. The check sends each element once and closes the sending side. Up to 100 messages and 64 KiB of JSON are supported. Unary and server-streaming RPCs continue to use the single JSON-string `message`.

```typescript
request: {
  url: 'grpc.example.com',
  port: 443,
  timeout: 60,
  grpcConfig: {
    mode: 'BEHAVIOR',
    method: 'example.Chat/Exchange',
    messages: [{ name: 'first' }, { name: 'second' }],
    streamTermination: { durationSeconds: 10, maxMessages: 5 },
  },
}
```

Server and bidirectional streams can use either or both termination criteria. The first reached ends observation. `durationSeconds` must be positive, at most 180, and below `request.timeout`. `maxMessages` is a positive integer up to 10,000 and counts received responses. It is an upper bound; an earlier successful server close also completes the check. Omit `streamTermination` to wait for server completion or the request timeout. Client-streaming RPCs receive one response and do not accept observation limits.

Client-streaming responses are a single JSON value; bidirectional responses are an array, with JSONPath assertions such as `$[0].status`. Intentional observation completion passes by default and records gRPC `CANCELLED`, because the server's final status was not observed. An explicit assertion requiring status `0` therefore fails on duration/count completion. Actual request deadlines and receive-size limits remain failures. Interactive conversations whose next message depends on a response require scripting.
