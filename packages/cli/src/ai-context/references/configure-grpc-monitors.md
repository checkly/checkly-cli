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
    message: { name: 'Checkly' },
  },
}
```

## Streaming RPCs

For client-streaming and bidirectional methods, set `messages` (an array of JSON values, sent in order) instead of `message`. Unary and server-streaming methods use `message`, a single JSON value, or a string holding JSON text. The two cannot be combined.

Pick by the request type in the `.proto` definition: with the `stream` keyword, as in `rpc Chat (stream Request) returns (stream Reply)` or `rpc Upload (stream Request) returns (Reply)`, use `messages`; without it, use `message`. The CLI cannot check this, so the wrong one deploys and fails every run.

```typescript
degradedResponseTime: 15000,
maxResponseTime: 20000,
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

- `messages` takes 1 to 100 messages of at most 64 KiB in total. A message cannot depend on an earlier response.
- `streamTermination` stops reading a server or bidirectional stream at whichever limit is reached first. Set it for streams the server does not end; without it, the check reads until the server ends the stream or the request times out. Client-streaming methods do not accept it.
- `durationSeconds` is at most 180 and must be below `request.timeout`. `maxMessages` is at most 10000.
- The time spent reading a stream counts as response time. Set `degradedResponseTime` and `maxResponseTime` above `durationSeconds`, or every check that runs that long is degraded or fails.
- The response of a server or bidirectional stream is an array, so assert on it with paths such as `$[0].status`. A client-streaming response is a single value.
- A stream that sends no messages does not fail the check unless an assertion checks the messages. To require them, assert on their number: `GrpcAssertionBuilder.responseMessage('$.length').greaterThan(0)`.
- Stopping at a limit is not a failure, and reports gRPC status `1` (`CANCELLED`). Do not assert status `0` on it.
