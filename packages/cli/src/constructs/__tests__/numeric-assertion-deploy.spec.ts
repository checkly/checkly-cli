import { beforeEach, describe, expect, it } from 'vitest'

import {
  ApiCheck,
  AssertionBuilder,
  CheckGroupV1,
  CheckGroupV2,
  DnsAssertionBuilder,
  DnsMonitor,
  GrpcAssertionBuilder,
  GrpcMonitor,
  IcmpAssertionBuilder,
  IcmpMonitor,
  TcpAssertionBuilder,
  TcpMonitor,
  TracerouteAssertionBuilder,
  TracerouteMonitor,
  UrlAssertionBuilder,
  UrlMonitor,
} from '../index.js'
import { InvalidPropertyValueDiagnostic } from '../construct-diagnostics.js'
import { Diagnostics } from '../diagnostics.js'
import { Project } from '../project.js'
import { Session } from '../session.js'

beforeEach(() => {
  Session.project = new Project('project-id', {
    name: 'Test Project',
    repoUrl: 'https://github.com/checkly/checkly-cli',
  })
})

type Validatable = { validate (diagnostics: Diagnostics): Promise<void> }

// CheckGroupV1 also warns that it is deprecated; only errors matter here.
async function validationErrors (construct: Validatable) {
  const diagnostics = new Diagnostics()
  await construct.validate(diagnostics)
  return diagnostics.observations.filter(observation => observation.isFatal())
}

// A numeric assertion written as an object literal bypasses the builder, so deploy
// must refuse what codegen (`checkly import`, the export to code, the deploy
// write-back) cannot write back. Each case puts a builder-written assertion first,
// so the refused one is reported at index 1.
const cases: Array<{
  type: string
  create: (assertions: any[]) => Validatable
  valid: any[]
  invalid: any
  path?: string
  message: string
}> = [
  {
    type: 'ApiCheck',
    create: assertions => new ApiCheck('check', {
      name: 'Check',
      request: { url: 'https://example.com', method: 'GET', assertions },
    }),
    valid: [
      AssertionBuilder.statusCode().equals(200),
      AssertionBuilder.responseTime().lessThan(1000),
      AssertionBuilder.textBody().contains('ok'),
    ],
    invalid: { source: 'STATUS_CODE', property: '', comparison: 'CONTAINS', target: '20', regex: null },
    message: 'Unsupported assertion: STATUS_CODE CONTAINS "20" (AssertionBuilder.statusCode() only supports'
      + ' equals, notEquals, lessThan and greaterThan with a numeric target)',
  },
  {
    type: 'UrlMonitor',
    create: assertions => new UrlMonitor('check', {
      name: 'Check',
      request: { url: 'https://example.com', assertions },
    }),
    valid: [UrlAssertionBuilder.statusCode().equals(200), UrlAssertionBuilder.statusCode().lessThan(300)],
    invalid: { source: 'STATUS_CODE', property: '', comparison: 'EQUALS', target: '004200', regex: null },
    message: 'Unsupported assertion: STATUS_CODE EQUALS "004200" (write the target as 4200;'
      + ' UrlAssertionBuilder.statusCode() writes numbers in their plain form)',
  },
  {
    type: 'DnsMonitor',
    create: assertions => new DnsMonitor('check', {
      name: 'Check',
      request: { recordType: 'A', query: 'example.com', assertions },
    }),
    valid: [DnsAssertionBuilder.responseTime().lessThan(500), DnsAssertionBuilder.responseCode().equals('NOERROR')],
    invalid: { source: 'RESPONSE_TIME', property: '', comparison: 'LESS_THAN', target: '1e3', regex: null },
    message: 'Unsupported assertion: RESPONSE_TIME LESS_THAN "1e3" (write the target as 1000;'
      + ' DnsAssertionBuilder.responseTime() writes numbers in their plain form)',
  },
  {
    type: 'TcpMonitor',
    create: assertions => new TcpMonitor('check', {
      name: 'Check',
      request: { hostname: 'example.com', port: 443, assertions },
    }),
    valid: [TcpAssertionBuilder.responseTime().lessThan(1000), TcpAssertionBuilder.responseData().contains('SMTP')],
    invalid: { source: 'RESPONSE_TIME', property: '', comparison: 'LESS_THAN', target: '1500ms', regex: null },
    message: 'Unsupported assertion: RESPONSE_TIME LESS_THAN "1500ms" (TcpAssertionBuilder.responseTime() only'
      + ' supports equals, notEquals, lessThan and greaterThan with a numeric target)',
  },
  {
    type: 'IcmpMonitor',
    create: assertions => new IcmpMonitor('check', {
      name: 'Check',
      request: { hostname: 'example.com', assertions },
    }),
    valid: [IcmpAssertionBuilder.latency('avg').lessThan(100), IcmpAssertionBuilder.latency('max').lessThan(12.5)],
    invalid: { source: 'LATENCY', property: 'avg', comparison: 'LESS_THAN', target: ' 30 ', regex: null },
    message: 'Unsupported assertion: LATENCY avg LESS_THAN " 30 " (write the target as 30;'
      + ' IcmpAssertionBuilder.latency() writes numbers in their plain form)',
  },
  {
    type: 'GrpcMonitor',
    create: assertions => new GrpcMonitor('check', {
      name: 'Check',
      request: {
        url: 'grpc.example.com',
        port: 443,
        grpcConfig: { mode: 'BEHAVIOR', method: '/grpc.health.v1.Health/Check' },
        assertions,
      },
    }),
    valid: [GrpcAssertionBuilder.statusCode().equals(0), GrpcAssertionBuilder.responseTime().lessThan(1000)],
    // CONTAINS is in the gRPC comparison set, so only the numeric check refuses it.
    invalid: { source: 'GRPC_STATUS_CODE', property: '', comparison: 'CONTAINS', target: '0', regex: null },
    message: 'Unsupported assertion: GRPC_STATUS_CODE CONTAINS "0" (GrpcAssertionBuilder.statusCode() only'
      + ' supports equals, notEquals, lessThan and greaterThan with a numeric target)',
  },
  {
    type: 'TracerouteMonitor',
    create: assertions => new TracerouteMonitor('check', {
      name: 'Check',
      request: { url: 'example.com', assertions },
    }),
    valid: [
      TracerouteAssertionBuilder.responseTime('avg').lessThan(100),
      TracerouteAssertionBuilder.hopCount().lessThan(30),
      TracerouteAssertionBuilder.packetLoss().lessThan(0.5),
    ],
    invalid: { source: 'HOP_COUNT', property: '', comparison: 'LESS_THAN', target: '30.50', regex: null },
    message: 'Unsupported assertion: HOP_COUNT LESS_THAN "30.50" (write the target as 30.5;'
      + ' TracerouteAssertionBuilder.hopCount() writes numbers in their plain form)',
  },
  ...[CheckGroupV1, CheckGroupV2].map(Group => ({
    type: `${Group.name} apiCheckDefaults`,
    create: (assertions: any[]) => new Group('group', {
      name: 'Group',
      apiCheckDefaults: { assertions },
    }),
    valid: [AssertionBuilder.statusCode().equals(200), AssertionBuilder.responseTime().lessThan(1000)],
    invalid: { source: 'RESPONSE_TIME', property: '', comparison: 'GREATER_THAN', target: '-0', regex: null },
    path: 'apiCheckDefaults.assertions',
    message: 'Unsupported assertion: RESPONSE_TIME GREATER_THAN "-0" (write the target as 0;'
      + ' AssertionBuilder.responseTime() writes numbers in their plain form)',
  })),
]

describe('numeric assertion validation at deploy', () => {
  describe.each(cases)('$type', ({ create, valid, invalid, path = 'request.assertions', message }) => {
    it('accepts builder-written assertions', async () => {
      expect(await validationErrors(create(valid))).toEqual([])
    })

    it('reports a numeric assertion its builder cannot write, with its location', async () => {
      const errors = await validationErrors(create([valid[0], invalid]))
      expect(errors).toHaveLength(1)
      const [diagnostic] = errors
      expect(diagnostic).toBeInstanceOf(InvalidPropertyValueDiagnostic)
      expect((diagnostic as InvalidPropertyValueDiagnostic).property).toBe(path)
      expect(diagnostic.message).toContain(`The assertion at "${path}[1]" cannot be written back as code: ${message}`)
    })
  })
})

// Plain JavaScript or a type assertion can leave out `request`. The deploy schema
// reports that; validate() itself must not throw on it.
describe('numeric assertion validation without a request', () => {
  it.each([
    ['ApiCheck', () => new ApiCheck('check', { name: 'Check' } as any)],
    ['UrlMonitor', () => new UrlMonitor('check', { name: 'Check' } as any)],
    ['TcpMonitor', () => new TcpMonitor('check', { name: 'Check' } as any)],
    ['IcmpMonitor', () => new IcmpMonitor('check', { name: 'Check' } as any)],
  ])('%s validates without throwing', async (_, create) => {
    await expect(validationErrors(create())).resolves.toEqual([])
  })

  it.each([CheckGroupV1, CheckGroupV2])('%o validates apiCheckDefaults without assertions', async Group => {
    const groups = [
      new Group('group-a', { name: 'Group' }),
      new Group('group-b', { name: 'Group', apiCheckDefaults: undefined }),
      new Group('group-c', { name: 'Group', apiCheckDefaults: { assertions: null } as any }),
    ]
    for (const group of groups) {
      await expect(validationErrors(group)).resolves.toEqual([])
    }
  })
})
