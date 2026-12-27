import { beforeEach, describe, expect, it } from 'vitest'

import { ApiCheckCodegen, type ApiCheckResource } from '../api-check-codegen.js'
import { DashboardCodegen, type DashboardResource } from '../dashboard-codegen.js'
import { DnsMonitorCodegen, type DnsMonitorResource } from '../dns-monitor-codegen.js'
import { GrpcMonitorCodegen, type GrpcMonitorResource } from '../grpc-monitor-codegen.js'
import { IcmpMonitorCodegen, type IcmpMonitorResource } from '../icmp-monitor-codegen.js'
import { Context, renderConstruct } from '../internal/codegen/index.js'
import type { Codegen } from '../internal/codegen/codegen.js'
import { Project } from '../project.js'
import { Session } from '../session.js'
import { TcpMonitorCodegen, type TcpMonitorResource } from '../tcp-monitor-codegen.js'
import { TracerouteMonitorCodegen, type TracerouteMonitorResource } from '../traceroute-monitor-codegen.js'
import { UrlMonitorCodegen, type UrlMonitorResource } from '../url-monitor-codegen.js'
import { Program } from '../../sourcegen/index.js'

/**
 * Resources come from the API as stored rows, and many of their columns are
 * nullable. A null value is generated like an absent one: the property is
 * left out, so the construct falls back to its default, even when the code
 * being rendered spells the property out. A null must never reach a sourcegen
 * builder, which refuses it and fails the whole generation.
 */

beforeEach(() => {
  Session.reset()
  Session.project = new Project('proj', { name: 'Project' })
})

function render<T> (
  makeCodegen: (program: Program) => Codegen<T>,
  resource: T,
  spelledOut: string[] = [],
) {
  const program = new Program({
    rootDirectory: '.',
    constructFileSuffix: '.check',
    specFileSuffix: '.spec',
    language: 'typescript',
  })
  const context = new Context({ spelledOut: new Set(spelledOut), projectDefaults: {} })
  return renderConstruct(makeCodegen(program), 'logical-id', resource, { context })
}

function expectLeftOut<T> (
  makeCodegen: (program: Program) => Codegen<T>,
  resource: T,
  props: string[],
) {
  const pattern = new RegExp(`\\b(${props.join('|')}):`)
  expect(render(makeCodegen, resource)).not.toMatch(pattern)
  expect(render(makeCodegen, resource, props)).not.toMatch(pattern)
}

describe('a null value', () => {
  it('is left out of an API check', () => {
    const resource: ApiCheckResource = {
      id: 'api-uuid',
      checkType: 'API',
      name: 'API',
      runParallel: null,
      locations: [],
      tags: [],
      degradedResponseTime: null,
      maxResponseTime: null,
      request: { url: 'https://example.com', method: 'GET' },
    }
    const props = ['runParallel', 'degradedResponseTime', 'maxResponseTime']
    expectLeftOut(program => new ApiCheckCodegen(program), resource, props)
  })

  it('is left out of a DNS monitor', () => {
    const resource: DnsMonitorResource = {
      id: 'dns-uuid',
      checkType: 'DNS',
      name: 'DNS',
      degradedResponseTime: null,
      maxResponseTime: null,
      request: { query: 'example.com', recordType: 'A' },
    }
    expectLeftOut(program => new DnsMonitorCodegen(program), resource, ['degradedResponseTime', 'maxResponseTime'])
  })

  it('is left out of a gRPC monitor', () => {
    const resource: GrpcMonitorResource = {
      id: 'grpc-uuid',
      checkType: 'GRPC',
      name: 'gRPC',
      degradedResponseTime: null,
      maxResponseTime: null,
      request: {
        url: 'grpc.example.com',
        port: 50051,
        timeout: null,
        grpcConfig: {
          mode: 'BEHAVIOR',
          tls: true,
          serviceDefinition: 'REFLECTION',
          method: '/grpc.health.v1.Health/Check',
          messages: null,
          streamTermination: null,
        },
      },
    }
    expectLeftOut(program => new GrpcMonitorCodegen(program), resource, [
      'degradedResponseTime', 'maxResponseTime', 'timeout', 'messages', 'streamTermination',
    ])
  })

  it('is left out of an ICMP monitor', () => {
    const resource: IcmpMonitorResource = {
      id: 'icmp-uuid',
      checkType: 'ICMP',
      name: 'ICMP',
      degradedPacketLossThreshold: null,
      maxPacketLossThreshold: null,
      request: { hostname: 'example.com', pingCount: null },
    }
    expectLeftOut(program => new IcmpMonitorCodegen(program), resource, [
      'degradedPacketLossThreshold', 'maxPacketLossThreshold', 'pingCount',
    ])
  })

  it('is left out of a URL monitor', () => {
    const resource: UrlMonitorResource = {
      id: 'url-uuid',
      checkType: 'URL',
      name: 'URL',
      degradedResponseTime: null,
      maxResponseTime: null,
      request: { url: 'https://example.com' },
    }
    expectLeftOut(program => new UrlMonitorCodegen(program), resource, ['degradedResponseTime', 'maxResponseTime'])
  })

  it('is left out of a TCP monitor', () => {
    const resource: TcpMonitorResource = {
      id: 'tcp-uuid',
      checkType: 'TCP',
      name: 'TCP',
      degradedResponseTime: null,
      maxResponseTime: null,
      request: { hostname: 'example.com', port: 443 },
    }
    expectLeftOut(program => new TcpMonitorCodegen(program), resource, ['degradedResponseTime', 'maxResponseTime'])
  })

  it('is left out of a traceroute monitor', () => {
    const resource: TracerouteMonitorResource = {
      id: 'traceroute-uuid',
      checkType: 'TRACEROUTE',
      name: 'Traceroute',
      degradedResponseTime: null,
      maxResponseTime: null,
      request: {
        url: 'example.com',
        protocol: 'TCP',
        maxHops: null,
        maxUnknownHops: null,
        ptrLookup: null,
        timeout: null,
      },
    }
    expectLeftOut(program => new TracerouteMonitorCodegen(program), resource, [
      'degradedResponseTime', 'maxResponseTime', 'maxHops', 'maxUnknownHops', 'ptrLookup', 'timeout',
    ])
  })

  it('is left out of a dashboard', () => {
    const resource: DashboardResource = { header: 'Dashboard', useTagsAndOperator: null }
    expectLeftOut(program => new DashboardCodegen(program), resource, ['useTagsAndOperator'])
  })
})
