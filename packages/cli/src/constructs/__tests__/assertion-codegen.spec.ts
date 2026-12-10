import { describe, it, expect } from 'vitest'

import { GeneratedFile, Output, Value } from '../../sourcegen/index.js'
import { valueForAssertion } from '../api-assertion-codegen.js'
import { Assertion } from '../api-assertion.js'
import { valueForNumericAssertion } from '../internal/assertion-codegen.js'
import { valueForDnsAssertion } from '../dns-assertion-codegen.js'
import { valueForGrpcAssertion } from '../grpc-assertion-codegen.js'
import { valueForIcmpAssertion } from '../icmp-assertion-codegen.js'
import { valueForSslAssertion } from '../ssl-assertion-codegen.js'
import { valueForTcpAssertion } from '../tcp-monitor-codegen.js'
import { valueForTracerouteAssertion } from '../traceroute-assertion-codegen.js'
import { valueForUrlAssertion } from '../url-assertion-codegen.js'

const genfile = new GeneratedFile('foo.ts')

// A source no assertion union contains. The compile-time exhaustiveness guard is
// what normally prevents this, so reaching it requires bypassing the type — wire
// data from a newer backend can still carry such a source at runtime.
const unknownSource = {
  source: 'NOT_A_REAL_SOURCE',
  property: '',
  comparison: 'EQUALS',
  target: 'x',
  regex: null,
} as unknown as never

describe('unsupportedAssertionSource', () => {
  // Locks the exact user-visible text of every assertion-source default clause.
  // The shared helper builds these messages from an optional `kind`, so a
  // regression there (an empty-string kind, a changed template) would otherwise
  // pass silently — note the API check's message deliberately carries no kind word.
  it.each([
    ['API', () => valueForAssertion(genfile, unknownSource), 'Unsupported assertion source NOT_A_REAL_SOURCE'],
    ['DNS', () => valueForDnsAssertion(genfile, unknownSource), 'Unsupported DNS assertion source NOT_A_REAL_SOURCE'],
    ['gRPC', () => valueForGrpcAssertion(genfile, unknownSource), 'Unsupported gRPC assertion source NOT_A_REAL_SOURCE'],
    ['ICMP', () => valueForIcmpAssertion(genfile, unknownSource), 'Unsupported ICMP assertion source NOT_A_REAL_SOURCE'],
    ['SSL', () => valueForSslAssertion(genfile, unknownSource), 'Unsupported SSL assertion source NOT_A_REAL_SOURCE'],
    ['TCP', () => valueForTcpAssertion(genfile, unknownSource), 'Unsupported TCP assertion source NOT_A_REAL_SOURCE'],
    [
      'traceroute',
      () => valueForTracerouteAssertion(genfile, unknownSource),
      'Unsupported traceroute assertion source NOT_A_REAL_SOURCE',
    ],
    ['URL', () => valueForUrlAssertion(genfile, unknownSource), 'Unsupported URL assertion source NOT_A_REAL_SOURCE'],
  ])('%s codegen throws with its own message for an unknown source', (_name, valueFor, message) => {
    let thrown: unknown
    try {
      valueFor()
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).message).toBe(message)
  })
})

function render (value: Value): string {
  const output = new Output()
  value.render(output)
  return output.finalize()
}

// The raw `Assertion` object literal the codegen emits for a stored assertion
// the builder cannot express.
function rawLiteral (source: string, comparison: string, target: string): string {
  return '{\n'
    + `  source: '${source}',\n`
    + `  comparison: '${comparison}',\n`
    + `  target: '${target}',\n`
    + '  property: \'\',\n'
    + '  regex: null,\n'
    + '}\n'
}

describe('valueForNumericAssertion', () => {
  const api = (comparison: string, target: string): Assertion =>
    ({ source: 'STATUS_CODE', property: '', comparison, target, regex: null })

  it.each<[string, () => Value, string]>([
    [
      'API status code with IS_EMPTY',
      () => valueForAssertion(genfile, api('IS_EMPTY', '')),
      rawLiteral('STATUS_CODE', 'IS_EMPTY', ''),
    ],
    [
      'API status code with CONTAINS',
      () => valueForAssertion(genfile, api('CONTAINS', '20')),
      rawLiteral('STATUS_CODE', 'CONTAINS', '20'),
    ],
    [
      'API response time with an empty target',
      () => valueForAssertion(genfile,
        { source: 'RESPONSE_TIME', property: '', comparison: 'LESS_THAN', target: '', regex: null }),
      rawLiteral('RESPONSE_TIME', 'LESS_THAN', ''),
    ],
    [
      'API status code with a templated target',
      () => valueForAssertion(genfile, api('EQUALS', '{{CODE}}')),
      rawLiteral('STATUS_CODE', 'EQUALS', '{{CODE}}'),
    ],
    [
      'DNS response time with a non-numeric target',
      () => valueForDnsAssertion(genfile,
        { source: 'RESPONSE_TIME', property: '', comparison: 'GREATER_THAN', target: 'abc', regex: null }),
      rawLiteral('RESPONSE_TIME', 'GREATER_THAN', 'abc'),
    ],
    [
      'DNS response time with NOT_NULL',
      () => valueForDnsAssertion(genfile,
        { source: 'RESPONSE_TIME', property: '', comparison: 'NOT_NULL', target: '', regex: null }),
      rawLiteral('RESPONSE_TIME', 'NOT_NULL', ''),
    ],
    [
      'gRPC status code with CONTAINS',
      () => valueForGrpcAssertion(genfile,
        { source: 'GRPC_STATUS_CODE', property: '', comparison: 'CONTAINS', target: '1', regex: null }),
      rawLiteral('GRPC_STATUS_CODE', 'CONTAINS', '1'),
    ],
    [
      'an empty target, which `Number` would read as 0',
      () => valueForNumericAssertion('SslAssertionBuilder', 'daysUntilExpiry', api('GREATER_THAN', '')),
      rawLiteral('STATUS_CODE', 'GREATER_THAN', ''),
    ],
    [
      'an assertion stored without a target',
      () => valueForAssertion(genfile,
        { source: 'STATUS_CODE', property: '', comparison: 'EQUALS', regex: null } as unknown as Assertion),
      rawLiteral('STATUS_CODE', 'EQUALS', ''),
    ],
  ])('emits the raw object literal for %s', (_name, valueFor, expected) => {
    const output = render(valueFor())
    expect(output).toBe(expected)
    expect(output).not.toContain('NaN')
  })

  it('keeps the builder call for a numeric target and a comparison the builder offers', () => {
    expect(render(valueForAssertion(genfile, api('EQUALS', '200'))))
      .toBe('AssertionBuilder.statusCode().equals(200)\n')
    expect(render(valueForDnsAssertion(genfile,
      { source: 'RESPONSE_TIME', property: '', comparison: 'LESS_THAN', target: '100', regex: null })))
      .toBe('DnsAssertionBuilder.responseTime().lessThan(100)\n')
  })

  it.each<[string, string]>([
    ['a trailing unit', '5%'],
    ['a templated suffix', '2{{X}}'],
    ['surrounding whitespace', ' 200 '],
    ['exponent notation', '1e3'],
    ['hexadecimal notation', '0x10'],
    ['a trailing zero', '30.50'],
    ['no number at all', 'abc'],
    ['NaN spelled out', 'NaN'],
    ['Infinity spelled out', 'Infinity'],
  ])('emits the raw object literal for a target with %s, which the number would not reproduce', (_name, target) => {
    expect(render(valueForAssertion(genfile, api('LESS_THAN', target))))
      .toBe(rawLiteral('STATUS_CODE', 'LESS_THAN', target))
  })

  it('keeps the builder for fractional, negative and zero targets', () => {
    expect(render(valueForAssertion(genfile,
      { source: 'RESPONSE_TIME', property: '', comparison: 'LESS_THAN', target: '12.5', regex: null })))
      .toBe('AssertionBuilder.responseTime().lessThan(12.5)\n')
    expect(render(valueForAssertion(genfile, api('GREATER_THAN', '-1'))))
      .toBe('AssertionBuilder.statusCode().greaterThan(-1)\n')
    expect(render(valueForAssertion(genfile, api('EQUALS', '0'))))
      .toBe('AssertionBuilder.statusCode().equals(0)\n')
  })

  it('emits the builder method for each comparison the builder offers', () => {
    expect(render(valueForAssertion(genfile, api('EQUALS', '200')))).toBe('AssertionBuilder.statusCode().equals(200)\n')
    expect(render(valueForAssertion(genfile, api('NOT_EQUALS', '200')))).toBe('AssertionBuilder.statusCode().notEquals(200)\n')
    expect(render(valueForAssertion(genfile, api('LESS_THAN', '200')))).toBe('AssertionBuilder.statusCode().lessThan(200)\n')
    expect(render(valueForAssertion(genfile, api('GREATER_THAN', '200')))).toBe('AssertionBuilder.statusCode().greaterThan(200)\n')
  })
})
