import { describe, it, expect } from 'vitest'

import { ImportSafetyViolation } from '../internal/codegen/safety.js'
import { valueForSslAssertion } from '../ssl-assertion-codegen.js'
import { SslAssertion } from '../ssl-assertion.js'
import { GeneratedFile, Output } from '../../sourcegen/index.js'

function render (assertion: SslAssertion): string {
  const output = new Output()
  const file = new GeneratedFile('foo.ts')
  const result = valueForSslAssertion(file, assertion)
  result.render(output)
  return output.finalize()
}

describe('SSL Assertion Codegen', () => {
  it('generates the property-scoped SSL assertion sources', () => {
    const cases: { input: SslAssertion, expected: string }[] = [
      // CERTIFICATE / CONNECTION emit the property name as the first call argument.
      // Numeric properties emit an unquoted number, matching the builder's typed target.
      {
        input: { source: 'CERTIFICATE', property: 'daysUntilExpiry', comparison: 'GREATER_THAN', target: '30', regex: null },
        expected: 'SslAssertionBuilder.certificate(\'daysUntilExpiry\').greaterThan(30)\n',
      },
      {
        input: { source: 'CERTIFICATE', property: 'signatureAlgorithm', comparison: 'EQUALS', target: 'SHA256-RSA', regex: null },
        expected: 'SslAssertionBuilder.certificate(\'signatureAlgorithm\').equals(\'SHA256-RSA\')\n',
      },
      // Boolean properties emit a boolean literal, not a quoted string.
      {
        input: { source: 'CERTIFICATE', property: 'selfSigned', comparison: 'EQUALS', target: 'false', regex: null },
        expected: 'SslAssertionBuilder.certificate(\'selfSigned\').equals(false)\n',
      },
      {
        input: { source: 'CONNECTION', property: 'chainTrusted', comparison: 'EQUALS', target: 'true', regex: null },
        expected: 'SslAssertionBuilder.connection(\'chainTrusted\').equals(true)\n',
      },
      {
        input: { source: 'CONNECTION', property: 'tlsVersion', comparison: 'EQUALS', target: 'TLS1.3', regex: null },
        expected: 'SslAssertionBuilder.connection(\'tlsVersion\').equals(\'TLS1.3\')\n',
      },
      // RESPONSE_TIME is numeric — the target is an unquoted number and no property is emitted.
      {
        input: { source: 'RESPONSE_TIME', property: '', comparison: 'LESS_THAN', target: '1000', regex: null },
        expected: 'SslAssertionBuilder.responseTime().lessThan(1000)\n',
      },
      // JSON_RESPONSE emits the JSONPath property.
      {
        input: { source: 'JSON_RESPONSE', property: '$.status', comparison: 'EQUALS', target: 'ok', regex: null },
        expected: 'SslAssertionBuilder.jsonResponse(\'$.status\').equals(\'ok\')\n',
      },
      // TEXT_RESPONSE carries its regex in the property slot (the backend/runner contract).
      {
        input: { source: 'TEXT_RESPONSE', property: '', comparison: 'CONTAINS', target: 'healthy', regex: null },
        expected: 'SslAssertionBuilder.textResponse().contains(\'healthy\')\n',
      },
      {
        input: { source: 'TEXT_RESPONSE', property: 'status: (\\w+)', comparison: 'EQUALS', target: 'ok', regex: null },
        expected: 'SslAssertionBuilder.textResponse(\'status: (\\\\w+)\').equals(\'ok\')\n',
      },
    ]
    for (const test of cases) {
      expect(render(test.input)).toEqual(test.expected)
    }
  })

  // The backend accepts any target string, so a monitor created via the UI or API can
  // carry a target the builder's typed operators cannot express. A boolean property keeps
  // such a target in the string form, which preserves the value and is reported by
  // validation.
  it('keeps a boolean target its typed operator cannot express in the string form', () => {
    expect(render(
      { source: 'CERTIFICATE', property: 'selfSigned', comparison: 'EQUALS', target: 'yes', regex: null },
    )).toEqual('SslAssertionBuilder.certificate(\'selfSigned\').equals(\'yes\')\n')
    expect(render(
      { source: 'CERTIFICATE', property: 'selfSigned', comparison: 'NOT_EQUALS', target: 'true', regex: null },
    )).toEqual('SslAssertionBuilder.certificate(\'selfSigned\').notEquals(\'true\')\n')
  })

  // A numeric property's operators take a number, which the builder writes back with
  // toString(): a quoted target would not compile, and a coerced one would change the
  // assertion on the next deploy ('5%' becoming 5, '1e3' becoming '1000').
  it('refuses a numeric property assertion its builder cannot write exactly', () => {
    const supports = '(SslAssertionBuilder.certificate() only supports equals, notEquals, lessThan and greaterThan with a numeric target)'
    const needsNumber = '(SslAssertionBuilder.certificate() needs a numeric target)'
    const plain = (number: string) => `(write the target as ${number}; SslAssertionBuilder.certificate() writes numbers in their plain form)`
    const cases: { input: SslAssertion, message: string }[] = [
      {
        input: { source: 'CERTIFICATE', property: 'keySizeBits', comparison: 'EQUALS', target: '', regex: null },
        message: `CERTIFICATE keySizeBits EQUALS "" ${needsNumber}`,
      },
      {
        input: { source: 'CERTIFICATE', property: 'daysUntilExpiry', comparison: 'GREATER_THAN', target: 'abc', regex: null },
        message: `CERTIFICATE daysUntilExpiry GREATER_THAN "abc" ${needsNumber}`,
      },
      {
        input: { source: 'CERTIFICATE', property: 'keySizeBits', comparison: 'EQUALS', target: '5%', regex: null },
        message: `CERTIFICATE keySizeBits EQUALS "5%" ${needsNumber}`,
      },
      // The runner parses these as numbers, but the builder cannot write them back
      // unchanged.
      {
        input: { source: 'CERTIFICATE', property: 'daysUntilExpiry', comparison: 'GREATER_THAN', target: '1e3', regex: null },
        message: `CERTIFICATE daysUntilExpiry GREATER_THAN "1e3" ${plain('1000')}`,
      },
      {
        input: { source: 'CERTIFICATE', property: 'daysUntilExpiry', comparison: 'GREATER_THAN', target: ' 30 ', regex: null },
        message: `CERTIFICATE daysUntilExpiry GREATER_THAN " 30 " ${plain('30')}`,
      },
      {
        input: { source: 'CERTIFICATE', property: 'daysUntilExpiry', comparison: 'CONTAINS', target: '30', regex: null },
        message: `CERTIFICATE daysUntilExpiry CONTAINS "30" ${supports}`,
      },
    ]
    for (const { input, message } of cases) {
      expect(() => render(input)).toThrow(ImportSafetyViolation)
      expect(() => render(input)).toThrow(`Unsupported assertion: ${message}`)
    }
  })

  it('renders a canonical numeric target as a number literal', () => {
    for (const target of ['30', '30.5', '0.5', '-5']) {
      expect(render(
        { source: 'CERTIFICATE', property: 'daysUntilExpiry', comparison: 'GREATER_THAN', target, regex: null },
      )).toEqual(`SslAssertionBuilder.certificate('daysUntilExpiry').greaterThan(${target})\n`)
    }
  })

  // An unknown property reaches codegen from remote data; validation reports it.
  it('renders an unknown property rather than throwing', () => {
    expect(render(
      { source: 'CERTIFICATE', property: 'bogusProperty', comparison: 'EQUALS', target: 'x', regex: null },
    )).toEqual('SslAssertionBuilder.certificate(\'bogusProperty\').equals(\'x\')\n')
  })
})
