import { describe, it, expect } from 'vitest'

import { Diagnostics } from '../diagnostics.js'
import { InvalidPropertyValueDiagnostic } from '../construct-diagnostics.js'
import { Assertion } from '../internal/assertion.js'
import { valueForNumericAssertion } from '../internal/assertion-codegen.js'
import { validateNumericAssertion } from '../internal/assertion-validation.js'
import { ImportSafetyViolation } from '../internal/codegen/safety.js'
import {
  NumericBuilder,
  numericAssertionProblem,
  numericBuilderForApiAssertion,
  numericBuilderForIcmpAssertion,
} from '../internal/numeric-assertion.js'
import { Assertion as ApiAssertion } from '../api-assertion.js'
import { IcmpAssertion } from '../icmp-assertion.js'

const statusCode: NumericBuilder = { klass: 'AssertionBuilder', method: 'statusCode' }
const latency: NumericBuilder = { klass: 'IcmpAssertionBuilder', method: 'latency', hasProperty: true }

// Builds an assertion from loose parts. Object literals and remote data are not
// bound by the declared types, so the tests feed missing and non-string fields too.
function apiAssertion (fields: Record<string, unknown>): ApiAssertion {
  return { source: 'STATUS_CODE', property: '', regex: null, ...fields } as unknown as ApiAssertion
}

function icmpAssertion (fields: Record<string, unknown>): IcmpAssertion {
  return { source: 'LATENCY', property: 'avg', regex: null, ...fields } as unknown as IcmpAssertion
}

const onlySupports = 'AssertionBuilder.statusCode() only supports equals, notEquals, lessThan and greaterThan'
  + ' with a numeric target'
const needsNumber = 'AssertionBuilder.statusCode() needs a numeric target'

describe('numericAssertionProblem', () => {
  // Codegen and deploy frame the subject and reason differently; both read them as
  // `<subject> (<reason>)`.
  const problemText = (builder: NumericBuilder, assertion: Assertion<string>) => {
    const problem = numericAssertionProblem(builder, assertion)
    return problem && `${problem.subject} (${problem.reason})`
  }

  it.each(['200', '12.5', '-1', '0'])('accepts the canonical target %j', target => {
    expect(problemText(statusCode, apiAssertion({ comparison: 'EQUALS', target }))).toBeUndefined()
  })

  it.each([
    ['004200', '"004200"', 'write the target as 4200; AssertionBuilder.statusCode() writes numbers in their plain form'],
    [' 30 ', '" 30 "', 'write the target as 30; AssertionBuilder.statusCode() writes numbers in their plain form'],
    ['1e3', '"1e3"', 'write the target as 1000; AssertionBuilder.statusCode() writes numbers in their plain form'],
    ['30.50', '"30.50"', 'write the target as 30.5; AssertionBuilder.statusCode() writes numbers in their plain form'],
    ['1500ms', '"1500ms"', needsNumber],
    ['', '""', needsNumber],
    [' ', '" "', needsNumber],
    ['abc', '"abc"', needsNumber],
    [30, '30', needsNumber],
    [undefined, '<no target>', needsNumber],
  ])('refuses the target %j', (target, quoted, reason) => {
    expect(problemText(statusCode, apiAssertion({ comparison: 'LESS_THAN', target })))
      .toBe(`STATUS_CODE LESS_THAN ${quoted} (${reason})`)
  })

  it('refuses a comparison the builder lacks', () => {
    expect(problemText(statusCode, apiAssertion({ comparison: 'CONTAINS', target: '20' })))
      .toBe(`STATUS_CODE CONTAINS "20" (${onlySupports})`)
  })

  it('refuses a missing comparison and target', () => {
    expect(problemText(statusCode, apiAssertion({})))
      .toBe(`STATUS_CODE <no comparison> <no target> (${onlySupports})`)
  })

  it('names the property for a builder that takes one', () => {
    expect(problemText(latency, icmpAssertion({ comparison: 'LESS_THAN', target: '1e3' })))
      .toBe('LATENCY avg LESS_THAN "1e3" (write the target as 1000;'
        + ' IcmpAssertionBuilder.latency() writes numbers in their plain form)')
  })
})

describe('validateNumericAssertion', () => {
  it('reports an assertion the builder cannot write, with its location', () => {
    const diagnostics = new Diagnostics()
    validateNumericAssertion(diagnostics, apiAssertion({ comparison: 'CONTAINS', target: '20' }), 2,
      numericBuilderForApiAssertion)
    expect(diagnostics.isFatal()).toBe(true)
    expect(diagnostics.observations).toHaveLength(1)
    const [diagnostic] = diagnostics.observations
    expect(diagnostic).toBeInstanceOf(InvalidPropertyValueDiagnostic)
    expect((diagnostic as InvalidPropertyValueDiagnostic).property).toBe('request.assertions')
    expect(diagnostic.message).toContain(
      `The assertion at "request.assertions[2]" is not supported: STATUS_CODE CONTAINS "20" (${onlySupports})`)
  })

  it('reports at the given path', () => {
    const diagnostics = new Diagnostics()
    validateNumericAssertion(diagnostics, apiAssertion({ comparison: 'EQUALS', target: '004200' }), 0,
      numericBuilderForApiAssertion, 'apiCheckDefaults.assertions')
    expect(diagnostics.observations).toHaveLength(1)
    const [diagnostic] = diagnostics.observations
    expect((diagnostic as InvalidPropertyValueDiagnostic).property).toBe('apiCheckDefaults.assertions')
    expect(diagnostic.message).toContain('The assertion at "apiCheckDefaults.assertions[0]"')
    expect(diagnostic.message).toContain('write the target as 4200')
  })

  it('accepts assertions the builders write', () => {
    const diagnostics = new Diagnostics()
    validateNumericAssertion(diagnostics, apiAssertion({ comparison: 'EQUALS', target: '200' }), 0,
      numericBuilderForApiAssertion)
    validateNumericAssertion(diagnostics, apiAssertion({ source: 'RESPONSE_TIME', comparison: 'LESS_THAN',
      target: '12.5' }), 1, numericBuilderForApiAssertion)
    validateNumericAssertion(diagnostics, icmpAssertion({ comparison: 'GREATER_THAN', target: '-1' }), 2,
      numericBuilderForIcmpAssertion)
    expect(diagnostics.observations).toEqual([])
  })

  it('leaves non-numeric sources to the other validators', () => {
    const diagnostics = new Diagnostics()
    validateNumericAssertion(diagnostics, apiAssertion({ source: 'TEXT_BODY', comparison: 'CONTAINS',
      target: 'abc' }), 0, numericBuilderForApiAssertion)
    validateNumericAssertion(diagnostics, apiAssertion({ source: 'NOT_A_REAL_SOURCE', comparison: 'CONTAINS',
      target: 'abc' }), 1, numericBuilderForApiAssertion)
    validateNumericAssertion(diagnostics, apiAssertion({ source: undefined }), 2, numericBuilderForApiAssertion)
    expect(diagnostics.observations).toEqual([])
  })

  it.each([
    ['a non-string target', { comparison: 'EQUALS', target: 30 }],
    ['a missing comparison', { target: '200' }],
    ['a missing target', { comparison: 'EQUALS' }],
    ['a null target', { comparison: 'EQUALS', target: null }],
    ['a missing property and regex', { comparison: 'EQUALS', target: 'x', property: undefined, regex: undefined }],
  ])('reports %s without throwing', (_, fields) => {
    const diagnostics = new Diagnostics()
    expect(() => validateNumericAssertion(diagnostics, apiAssertion(fields), 0, numericBuilderForApiAssertion))
      .not.toThrow()
    expect(diagnostics.observations).toHaveLength(1)
  })

  it('ignores an entry that is not an object', () => {
    const diagnostics = new Diagnostics()
    for (const entry of [null, undefined, 'STATUS_CODE', 200]) {
      validateNumericAssertion(diagnostics, entry as unknown as ApiAssertion, 0, numericBuilderForApiAssertion)
    }
    expect(diagnostics.observations).toEqual([])
  })
})

// Deploy and codegen must agree: an assertion deploy accepts is one codegen can
// write back, and one codegen refuses is reported at deploy with the same reason.
describe('validateNumericAssertion agrees with valueForNumericAssertion', () => {
  const comparisons: unknown[] = [
    'EQUALS', 'NOT_EQUALS', 'LESS_THAN', 'GREATER_THAN',
    'CONTAINS', 'NOT_CONTAINS', 'IS_EMPTY', 'HAS_KEY', '', 'equals', undefined, null, 1,
  ]
  const targets: unknown[] = [
    '200', '12.5', '-1', '0', '-0', '0.1', '1e21', '1e-7',
    '004200', ' 30 ', '30 ', '1e3', '30.50', '+5', '.5', '5.', '0x10',
    '1500ms', '5%', '', ' ', 'abc', 'Infinity', 'NaN', 'true',
    30, 0, true, undefined, null, {}, ['200'],
  ]
  const cases: Array<[string, NumericBuilder, (fields: Record<string, unknown>) => Assertion<string>, (
    assertion: Assertion<string>,
    diagnostics: Diagnostics,
  ) => void]> = [
    ['API status code', statusCode, apiAssertion,
      (assertion, diagnostics) => validateNumericAssertion(diagnostics, assertion as ApiAssertion, 0,
        numericBuilderForApiAssertion)],
    ['ICMP latency with a property', latency, icmpAssertion,
      (assertion, diagnostics) => validateNumericAssertion(diagnostics, assertion as IcmpAssertion, 0,
        numericBuilderForIcmpAssertion)],
    ['ICMP latency without a property', latency, fields => icmpAssertion({ property: undefined, ...fields }),
      (assertion, diagnostics) => validateNumericAssertion(diagnostics, assertion as IcmpAssertion, 0,
        numericBuilderForIcmpAssertion)],
  ]

  for (const [name, builder, make, validate] of cases) {
    it(`for ${name}`, () => {
      for (const comparison of comparisons) {
        for (const target of targets) {
          const assertion = make({ comparison, target })
          const diagnostics = new Diagnostics()
          validate(assertion, diagnostics)

          let refusal: string | undefined
          try {
            valueForNumericAssertion(builder, assertion)
          } catch (err) {
            expect(err).toBeInstanceOf(ImportSafetyViolation)
            const message = (err as Error).message
            expect(message.startsWith('Unsupported assertion: ')).toBe(true)
            refusal = message.slice('Unsupported assertion: '.length)
          }

          const label = JSON.stringify({ comparison, target })
          if (refusal === undefined) {
            expect(diagnostics.observations, label).toEqual([])
          } else {
            expect(diagnostics.observations, label).toHaveLength(1)
            expect(diagnostics.observations[0].message, label).toContain(`is not supported: ${refusal}`)
          }
        }
      }
    })
  }
})
