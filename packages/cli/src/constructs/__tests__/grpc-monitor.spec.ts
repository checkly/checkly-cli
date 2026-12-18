import { describe, it, expect } from 'vitest'

import { GrpcMonitor, GrpcAssertionBuilder, CheckGroup, GrpcRequest, Diagnostics } from '../index.js'
import { Project } from '../project.js'
import { Session } from '../session.js'
import { Bundler } from '../../services/check-parser/bundler.js'

const request: GrpcRequest = {
  url: 'grpc.example.com',
  port: 50051,
  grpcConfig: {
    mode: 'BEHAVIOR',
    method: '/grpc.health.v1.Health/Check',
  },
}

function setupProject () {
  Session.project = new Project('project-id', {
    name: 'Test Project',
    repoUrl: 'https://github.com/checkly/checkly-cli',
  })
}

describe('GrpcMonitor', () => {
  it('should apply default check settings', () => {
    setupProject()
    Session.checkDefaults = { tags: ['default tags'] }
    const check = new GrpcMonitor('test-check', {
      name: 'Test Check',
      request,
    })
    Session.checkDefaults = undefined
    expect(check).toMatchObject({ tags: ['default tags'] })
  })

  it('should overwrite default check settings with check-specific config', () => {
    setupProject()
    Session.checkDefaults = { tags: ['default tags'] }
    const check = new GrpcMonitor('test-check', {
      name: 'Test Check',
      tags: ['test check'],
      request,
    })
    Session.checkDefaults = undefined
    expect(check).toMatchObject({ tags: ['test check'] })
  })

  it('should synthesize the GRPC check type and request', () => {
    setupProject()
    const check = new GrpcMonitor('test-check', {
      name: 'Test Check',
      activated: false,
      muted: true,
      degradedResponseTime: 3000,
      maxResponseTime: 10000,
      request: {
        url: 'grpc.example.com',
        port: 50051,
        ipFamily: 'IPv4',
        skipSSL: false,
        timeout: 60,
        grpcConfig: {
          mode: 'BEHAVIOR',
          tls: true,
          serviceDefinition: 'REFLECTION',
          method: '/grpc.health.v1.Health/Check',
        },
        assertions: [
          GrpcAssertionBuilder.statusCode().equals(0),
          GrpcAssertionBuilder.responseTime().lessThan(5000),
        ],
      },
    })

    const payload = check.synthesize()
    expect(payload).toMatchObject({
      checkType: 'GRPC',
      activated: false,
      muted: true,
      degradedResponseTime: 3000,
      maxResponseTime: 10000,
      request: {
        url: 'grpc.example.com',
        port: 50051,
        grpcConfig: {
          mode: 'BEHAVIOR',
          method: '/grpc.health.v1.Health/Check',
        },
        assertions: [
          expect.objectContaining({ source: 'GRPC_STATUS_CODE', comparison: 'EQUALS', target: '0' }),
          expect.objectContaining({ source: 'RESPONSE_TIME', comparison: 'LESS_THAN', target: '5000' }),
        ],
      },
    })
  })

  it('should support setting groups with `group`', async () => {
    setupProject()
    const group = new CheckGroup('main-group', { name: 'Main Group', locations: [] })
    const check = new GrpcMonitor('main-check', {
      name: 'Main Check',
      request,
      group,
    })
    const bundler = await Bundler.create({ cacheHash: 'foo' })
    const bundle = await check.bundle(bundler)
    expect(bundle.synthesize()).toMatchObject({ groupId: { ref: 'main-group' } })
  })

  describe('healthCheckStatus assertion builder', () => {
    it('maps each label to its numeric serving-status wire target', () => {
      const cases: { label: 'UNKNOWN' | 'SERVING' | 'NOT_SERVING' | 'SERVICE_UNKNOWN', target: string }[] = [
        { label: 'UNKNOWN', target: '0' },
        { label: 'SERVING', target: '1' },
        { label: 'NOT_SERVING', target: '2' },
        { label: 'SERVICE_UNKNOWN', target: '3' },
      ]
      for (const { label, target } of cases) {
        expect(GrpcAssertionBuilder.healthCheckStatus().equals(label)).toEqual({
          source: 'GRPC_HEALTHCHECK_STATUS',
          comparison: 'EQUALS',
          target,
          property: '',
          regex: null,
        })
      }
    })

    it('emits notEquals with the numeric target', () => {
      expect(GrpcAssertionBuilder.healthCheckStatus().notEquals('NOT_SERVING')).toEqual({
        source: 'GRPC_HEALTHCHECK_STATUS',
        comparison: 'NOT_EQUALS',
        target: '2',
        property: '',
        regex: null,
      })
    })

    it('accepts the raw numeric enum value for power users', () => {
      expect(GrpcAssertionBuilder.healthCheckStatus().equals(1)).toEqual({
        source: 'GRPC_HEALTHCHECK_STATUS',
        comparison: 'EQUALS',
        target: '1',
        property: '',
        regex: null,
      })
    })

    it('accepts the falsy raw numeric enum value 0 (UNKNOWN)', () => {
      // Pins the falsy boundary: `0` must not be treated as "no target given" by
      // grpcHealthStatusWireTarget's `typeof target === 'number'` branch.
      expect(GrpcAssertionBuilder.healthCheckStatus().equals(0)).toEqual({
        source: 'GRPC_HEALTHCHECK_STATUS',
        comparison: 'EQUALS',
        target: '0',
        property: '',
        regex: null,
      })
    })
  })

  describe('validation', () => {
    it('reports a request without grpcConfig as missing a required property', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request: { url: request.url, port: request.port } as GrpcRequest,
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.observations).toEqual([
        expect.objectContaining({ title: 'Missing required property' }),
      ])
      expect(diags.observations[0].message).toContain('Property "request.grpcConfig" is required')
    })

    it('accepts a FlatBuffers request with bfbsContent', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request: {
          ...request,
          grpcConfig: {
            mode: 'BEHAVIOR',
            encoding: 'FLATBUFFERS',
            bfbsContent: 'RkxBVF9CVUZGRVJTX1NDSEVNQQ==',
            method: 'example.Greeter/Greet',
          },
        },
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.isFatal()).toEqual(false)
    })

    it('requires bfbsContent for FlatBuffers requests', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request: {
          ...request,
          grpcConfig: { ...request.grpcConfig, encoding: 'FLATBUFFERS' },
        },
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({ message: expect.stringContaining('"bfbsContent" is required') }),
      ]))
    })

    it('rejects FlatBuffers encoding in HEALTH mode without requesting bfbsContent', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request: {
          ...request,
          grpcConfig: {
            mode: 'HEALTH',
            encoding: 'FLATBUFFERS',
          },
        },
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({
          property: 'request.grpcConfig.encoding',
          message: expect.stringContaining('gRPC health checks use Protobuf'),
        }),
      ]))
      expect(diags.observations).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ message: expect.stringContaining('"bfbsContent" is required') }),
      ]))
    })

    it.each([
      ['serviceDefinition', { serviceDefinition: 'REFLECTION' as const }],
      ['protoContent', { protoContent: 'syntax = "proto3";' }],
    ])('rejects %s for FlatBuffers requests', async (_, incompatibleConfig) => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request: {
          ...request,
          grpcConfig: {
            mode: 'BEHAVIOR',
            encoding: 'FLATBUFFERS',
            bfbsContent: 'RkxBVF9CVUZGRVJTX1NDSEVNQQ==',
            method: 'example.Greeter/Greet',
            ...incompatibleConfig,
          },
        },
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({ message: expect.stringContaining('cannot be used') }),
      ]))
    })

    it('rejects bfbsContent for Protobuf requests', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request: {
          ...request,
          grpcConfig: { ...request.grpcConfig, encoding: 'PROTOBUF', bfbsContent: 'schema' },
        },
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({ message: expect.stringContaining('can only be used') }),
      ]))
    })

    it('should error if degradedResponseTime is above 180000', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request,
        degradedResponseTime: 180001,
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.isFatal()).toEqual(true)
      expect(diags.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('The value of "degradedResponseTime" must be 180000 or lower.'),
        }),
      ]))
    })

    it('should not error for a response time above 30000 (gRPC allows up to 180000)', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request,
        degradedResponseTime: 90000,
        maxResponseTime: 120000,
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.isFatal()).toEqual(false)
    })

    it('should error when degradedResponseTime exceeds the default maxResponseTime', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request,
        degradedResponseTime: 30000,
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.isFatal()).toEqual(true)
      expect(diags.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('must be less than or equal to the default "maxResponseTime" of 20000'),
        }),
      ]))
    })

    it('should error when degradedResponseTime exceeds a maxResponseTime of 0', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request,
        degradedResponseTime: 500,
        maxResponseTime: 0,
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.isFatal()).toEqual(true)
    })

    it('should not report a NaN limit as an ordering problem', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request,
        degradedResponseTime: NaN,
        maxResponseTime: 20000,
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.observations).not.toEqual(expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('must be less than or equal to "maxResponseTime"'),
        }),
      ]))
    })

    it('should not error within limits', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request,
        degradedResponseTime: 5000,
        maxResponseTime: 10000,
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.isFatal()).toEqual(false)
    })

    it('should error on an assertion with an unknown source', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request: {
          ...request,
          // HOP_COUNT belongs to traceroute, not gRPC.
          assertions: [{ source: 'HOP_COUNT', property: '', comparison: 'LESS_THAN', target: '5', regex: null }],
        },
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.isFatal()).toEqual(true)
      expect(diags.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining(
            'The assertion at "request.assertions[0]" has an unknown source "HOP_COUNT".',
          ),
        }),
      ]))
    })

    it('should error on an assertion with an unsupported comparison', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request: {
          ...request,
          // GREATER_THAN_OR_EQUAL is an SSL-only operator, not in the gRPC set.
          assertions: [
            { source: 'GRPC_STATUS_CODE', property: '', comparison: 'GREATER_THAN_OR_EQUAL', target: '0', regex: null },
          ],
        },
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.isFatal()).toEqual(true)
      expect(diags.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('has an unsupported comparison "GREATER_THAN_OR_EQUAL"'),
        }),
      ]))
    })

    it('should report an assertion once when the gRPC check already refuses it', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request: {
          ...request,
          assertions: [
            // GREATER_THAN_OR_EQUAL is not a gRPC comparison, and '1e3' is not a
            // target the builder writes; only the gRPC check's message is kept.
            { source: 'GRPC_STATUS_CODE', property: '', comparison: 'GREATER_THAN_OR_EQUAL', target: '1e3', regex: null },
            { source: 'RESPONSE_TIME', property: '', comparison: 'LESS_THAN', target: '1e3', regex: null },
          ],
        },
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.observations).toHaveLength(2)
      expect(diags.observations[0].message).toContain(
        'The assertion at "request.assertions[0]" has an unsupported comparison "GREATER_THAN_OR_EQUAL"')
      expect(diags.observations[1].message).toContain(
        'The assertion at "request.assertions[1]" is not supported: '
        + 'RESPONSE_TIME LESS_THAN "1e3" (write the target as 1000;')
    })

    it('should accept every comparison in the backend gRPC set', async () => {
      setupProject()
      // Pins the full accepted set so silently dropping one from the validator's list
      // is caught, since it is not compile-checked against a union.
      const comparisons = [
        'EQUALS', 'NOT_EQUALS', 'HAS_KEY', 'NOT_HAS_KEY', 'HAS_VALUE', 'NOT_HAS_VALUE',
        'IS_EMPTY', 'NOT_EMPTY', 'GREATER_THAN', 'LESS_THAN', 'CONTAINS', 'NOT_CONTAINS',
        'IS_NULL', 'NOT_NULL',
      ]
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request: {
          ...request,
          assertions: comparisons.map(comparison => (
            { source: 'GRPC_RESPONSE', property: '', comparison, target: 'x', regex: null }
          )),
        },
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.isFatal()).toEqual(false)
    })

    it('should error on a health-check status assertion with a non-numeric target', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request: {
          ...request,
          // Object literal bypasses the builder: a raw label can never pass the
          // runner's numeric evaluation.
          assertions: [
            { source: 'GRPC_HEALTHCHECK_STATUS', property: '', comparison: 'EQUALS', target: 'SERVING', regex: null },
          ],
        },
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.isFatal()).toEqual(true)
      expect(diags.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('has an invalid health-check status target "SERVING"'),
        }),
      ]))
    })

    it('should error on a health-check status assertion with an out-of-range numeric target', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request: {
          ...request,
          assertions: [
            { source: 'GRPC_HEALTHCHECK_STATUS', property: '', comparison: 'EQUALS', target: '9', regex: null },
          ],
        },
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.isFatal()).toEqual(true)
      expect(diags.observations).toEqual(expect.arrayContaining([
        expect.objectContaining({
          message: expect.stringContaining('has an invalid health-check status target "9"'),
        }),
      ]))
    })

    it('should not error on a health-check status assertion with a numeric target', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request: {
          ...request,
          assertions: [
            { source: 'GRPC_HEALTHCHECK_STATUS', property: '', comparison: 'EQUALS', target: '1', regex: null },
            GrpcAssertionBuilder.healthCheckStatus().equals('SERVING'),
          ],
        },
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.isFatal()).toEqual(false)
    })

    it('should not error on a property carried by any gRPC source', async () => {
      setupProject()
      const check = new GrpcMonitor('test-check', {
        name: 'Test Check',
        request: {
          ...request,
          // gRPC places no source/property constraint, so a property on RESPONSE_TIME
          // (which the traceroute validator would reject) is accepted here.
          assertions: [
            { source: 'RESPONSE_TIME', property: 'avg', comparison: 'LESS_THAN', target: '5000', regex: null },
            GrpcAssertionBuilder.responseMetadata('content-type').contains('grpc'),
          ],
        },
      })
      const diags = new Diagnostics()
      await check.validate(diags)
      expect(diags.isFatal()).toEqual(false)
    })
  })
})

describe('gRPC streaming configuration', () => {
  type Limits = { degradedResponseTime?: number, maxResponseTime?: number }
  const stream = (grpcConfig: GrpcRequest['grpcConfig'], timeout?: number, limits: Limits = {}) => {
    setupProject()
    return new GrpcMonitor('stream', {
      name: 'stream',
      ...limits,
      request: { url: 'grpc.example.com', port: 50051, timeout, grpcConfig },
    })
  }
  const observations = async (grpcConfig: GrpcRequest['grpcConfig'], timeout?: number, limits?: Limits) => {
    const diagnostics = new Diagnostics()
    await stream(grpcConfig, timeout, limits).validate(diagnostics)
    return diagnostics.observations
  }
  const problems = async (grpcConfig: GrpcRequest['grpcConfig'], timeout?: number) =>
    (await observations(grpcConfig, timeout))
      .filter(observation => observation.isFatal())
      .map(({ property, message }: any) => [property, message])
  const warnings = async (grpcConfig: GrpcRequest['grpcConfig'], limits?: Limits) =>
    (await observations(grpcConfig, undefined, limits))
      .filter(observation => !observation.isFatal())
      .map(({ message }) => message)
  const method = 'example.Chat/Exchange'

  it('synthesizes the messages and both limits', () => {
    const grpcConfig = {
      method,
      messages: [{ name: 'first' }, 2, null],
      streamTermination: { durationSeconds: 10, maxMessages: 5 },
    }
    expect(stream(grpcConfig).synthesize().request.grpcConfig).toEqual(grpcConfig)
  })

  it.each<[string, GrpcRequest['grpcConfig']['message'], string]>([
    ['an object', { name: 'world', tags: ['a'] }, '{"name":"world","tags":["a"]}'],
    ['an array', [1, 2], '[1,2]'],
    ['a number', 0, '0'],
    ['a string as it is', '{ "name": "world" }', '{ "name": "world" }'],
  ])('sends %s as the message text', (_, message, text) => {
    expect(stream({ method, message }).synthesize().request.grpcConfig.message).toBe(text)
  })

  // A string is JSON text that the runner parses after it fills in `{{VAR}}`
  // placeholders, so text that is not JSON yet can still be a valid request.
  it.each([
    ['text that is not JSON', 'hello'],
    ['an unquoted placeholder', '{"count": {{COUNT}}}'],
  ])('sends %s unchanged and does not report it', async (_, message) => {
    expect(stream({ method, message }).synthesize().request.grpcConfig.message).toBe(message)
    expect(await observations({ method, message })).toEqual([])
  })

  it('sends null for messages and limits the code leaves unset', () => {
    const { request } = stream({ method }).synthesize()
    expect(request.grpcConfig).toStrictEqual({ method, messages: null, streamTermination: null })
  })

  it.each([
    ['messages with both limits', { messages: [{}], streamTermination: { durationSeconds: 59.5, maxMessages: 10000 } }],
    ['an empty message beside messages', { message: '', messages: [{}] }],
    ['null for both', { messages: null, streamTermination: null }],
    ['a server stream with a limit', { message: '{}', streamTermination: { maxMessages: 1 } }],
    ['exactly 64 KiB', { messages: ['a'.repeat(64 * 1024 - 4)] }],
    ['100 messages', { messages: Array.from({ length: 100 }, () => ({})) }],
  ])('accepts %s', async (_, config) => {
    expect(await problems({ method, ...config })).toEqual([])
  })

  it.each<[string, object, string, string]>([
    ['message beside messages', { message: '{}', messages: [{}] }, 'message', 'not both'],
    ['no messages', { messages: [] }, 'messages', '1 to 100'],
    ['101 messages', { messages: Array.from({ length: 101 }, () => ({})) }, 'messages', '1 to 100'],
    ['more than 64 KiB', { messages: ['a'.repeat(64 * 1024)] }, 'messages', '64 KiB'],
    ['more than 64 KiB of multi-byte text', { messages: ['é'.repeat(40_000)] }, 'messages', '64 KiB'],
    ['a bigint', { messages: [{ id: 1n }] }, 'messages', 'written as JSON'],
    ['an object message beside messages', { message: {}, messages: [{}] }, 'message', 'not both'],
    ['a false message beside messages', { message: false, messages: [{}] }, 'message', 'not both'],
    ['a message with a bigint', { message: { id: 1n } }, 'message', 'written as JSON'],
    ['a function as the message', { message: () => '{}' }, 'message', 'written as JSON'],
    ['no limit', { streamTermination: {} }, 'streamTermination', '"durationSeconds", "maxMessages" or both'],
    ['a zero duration', { streamTermination: { durationSeconds: 0 } }, 'streamTermination.durationSeconds', 'above 0'],
    ['a duration at the default timeout', { streamTermination: { durationSeconds: 60 } }, 'streamTermination.durationSeconds', 'below the request timeout'],
    ['a fractional message limit', { streamTermination: { maxMessages: 1.5 } }, 'streamTermination.maxMessages', 'whole number'],
    ['a message limit of 0', { streamTermination: { maxMessages: 0 } }, 'streamTermination.maxMessages', 'between 1 and 10000'],
    ['a message limit above 10000', { streamTermination: { maxMessages: 10001 } }, 'streamTermination.maxMessages', 'between 1 and 10000'],
    ['messages in HEALTH mode', { mode: 'HEALTH', messages: [{}] }, 'messages', '"HEALTH" mode'],
    ['limits in HEALTH mode', { mode: 'HEALTH', streamTermination: { maxMessages: 3 } }, 'streamTermination', '"HEALTH" mode'],
  ])('reports %s', async (_, config, property, message) => {
    expect(await problems({ method, ...config })).toEqual([
      [`request.grpcConfig.${property}`, expect.stringContaining(message)],
    ])
  })

  it.each<[string, number, Limits, string]>([
    ['at the default maxResponseTime', 20, {}, '"maxResponseTime" is 20000 ms'],
    ['above maxResponseTime', 30, { maxResponseTime: 25_000 }, 'full duration fails'],
    ['at the default degradedResponseTime', 10, {}, '"degradedResponseTime" is 10000 ms'],
    ['above degradedResponseTime', 5, { degradedResponseTime: 3000 }, 'full duration is degraded'],
  ])('warns about a duration %s', async (_, durationSeconds, limits, message) => {
    expect(await warnings({ method, streamTermination: { durationSeconds } }, limits)).toEqual([
      expect.stringContaining(message),
    ])
  })

  it.each<[string, GrpcRequest['grpcConfig']['streamTermination'], Limits]>([
    ['a duration below both limits', { durationSeconds: 9.5 }, {}],
    ['a duration below raised limits', { durationSeconds: 30 }, { degradedResponseTime: 40_000, maxResponseTime: 50_000 }],
    ['a message limit alone', { maxMessages: 5 }, {}],
    ['an invalid duration, which is already an error', { durationSeconds: 0 }, { degradedResponseTime: 0 }],
  ])('does not warn about %s', async (_, streamTermination, limits) => {
    expect(await warnings({ method, streamTermination }, limits)).toEqual([])
  })

  it('compares the duration with the timeout the request sets', async () => {
    const config = { method, streamTermination: { durationSeconds: 10 } }
    expect(await problems(config, 10)).toHaveLength(1)
    expect(await problems(config, 11)).toEqual([])
    expect(await problems({ method, streamTermination: { durationSeconds: 181 } }, 200)).toHaveLength(1)
  })
})
