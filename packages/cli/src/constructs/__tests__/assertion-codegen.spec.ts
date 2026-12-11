import { describe, it, expect } from 'vitest'

import { GeneratedFile, Output } from '../../sourcegen/index.js'
import { valueForAssertion } from '../api-assertion-codegen.js'
import { valueForNumericAssertion } from '../internal/assertion-codegen.js'
import { ImportSafetyViolation } from '../internal/codegen/safety.js'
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

describe('valueForNumericAssertion', () => {
  const render = (assertion: Record<string, unknown>, options?: { hasProperty?: boolean }) => {
    const output = new Output()
    valueForNumericAssertion({ klass: 'AssertionBuilder', method: 'statusCode', ...options }, {
      source: 'STATUS_CODE',
      property: '',
      regex: null,
      ...assertion,
    } as never).render(output)
    return output.finalize()
  }

  const refusal = (assertion: Record<string, unknown>, options?: { hasProperty?: boolean }) => {
    try {
      render(assertion, options)
    } catch (err) {
      expect(err).toBeInstanceOf(ImportSafetyViolation)
      return (err as Error).message
    }
    throw new Error('expected the assertion to be refused')
  }

  const supports = '(AssertionBuilder.statusCode() only supports equals, notEquals, lessThan and greaterThan with a numeric target)'
  const needsNumber = '(AssertionBuilder.statusCode() needs a numeric target)'

  it.each([
    ['EQUALS', '200', 'AssertionBuilder.statusCode().equals(200)\n'],
    ['NOT_EQUALS', '0', 'AssertionBuilder.statusCode().notEquals(0)\n'],
    ['LESS_THAN', '12.5', 'AssertionBuilder.statusCode().lessThan(12.5)\n'],
    ['GREATER_THAN', '-1', 'AssertionBuilder.statusCode().greaterThan(-1)\n'],
  ])('writes %s %s with the builder', (comparison, target, expected) => {
    expect(render({ comparison, target })).toBe(expected)
  })

  it('passes the property to a property-scoped builder', () => {
    expect(render({ source: 'LATENCY', property: 'avg', comparison: 'LESS_THAN', target: '50' }, { hasProperty: true }))
      .toBe('AssertionBuilder.statusCode(\'avg\').lessThan(50)\n')
  })

  // The runner evaluates only these four comparisons against a number; the
  // builders offer nothing else to write.
  it.each([
    ['IS_EMPTY', 'STATUS_CODE IS_EMPTY "200"'],
    ['CONTAINS', 'STATUS_CODE CONTAINS "200"'],
    [undefined, 'STATUS_CODE <no comparison> "200"'],
    ['', 'STATUS_CODE <no comparison> "200"'],
  ])('refuses the comparison %s', (comparison, subject) => {
    expect(refusal({ comparison, target: '200' })).toBe(`Unsupported assertion: ${subject} ${supports}`)
  })

  // A target with no number in it has nothing the builder could write.
  it.each([
    ['', '""'],
    [' ', '" "'],
    ['abc', '"abc"'],
    ['5%', '"5%"'],
    ['1500ms', '"1500ms"'],
    ['NaN', '"NaN"'],
    ['Infinity', '"Infinity"'],
    [undefined, '<no target>'],
  ])('refuses the target %j', (target, quoted) => {
    expect(refusal({ comparison: 'EQUALS', target })).toBe(`Unsupported assertion: STATUS_CODE EQUALS ${quoted} ${needsNumber}`)
  })

  // The builder writes its number back with toString(), so a number spelled any
  // other way would reach the next deploy changed. The message names the
  // spelling the builder writes, which the user can store instead.
  it.each([
    ['004200', '"004200"', '4200'],
    [' 200 ', '" 200 "', '200'],
    ['1e3', '"1e3"', '1000'],
    ['30.50', '"30.50"', '30.5'],
  ])('refuses the number %j spelled other than the builder writes it', (target, quoted, plain) => {
    expect(refusal({ comparison: 'EQUALS', target })).toBe(
      `Unsupported assertion: STATUS_CODE EQUALS ${quoted} `
      + `(write the target as ${plain}; AssertionBuilder.statusCode() writes numbers in their plain form)`,
    )
  })

  it('names the unsupported comparison rather than the spelling when both are wrong', () => {
    expect(refusal({ comparison: 'CONTAINS', target: '004200' }))
      .toBe(`Unsupported assertion: STATUS_CODE CONTAINS "004200" ${supports}`)
  })

  it('names the property of a property-scoped builder', () => {
    expect(refusal({ source: 'LATENCY', property: 'avg', comparison: 'LESS_THAN', target: 'x' }, { hasProperty: true }))
      .toBe(`Unsupported assertion: LATENCY avg LESS_THAN "x" ${needsNumber}`)
  })

  it('quotes only the start of a long target, cut before it is escaped', () => {
    const target = `${'a'.repeat(39)}"${'b'.repeat(100)}`
    expect(refusal({ comparison: 'EQUALS', target }))
      .toBe(`Unsupported assertion: STATUS_CODE EQUALS "${'a'.repeat(39)}\\""… ${needsNumber}`)
  })
})
