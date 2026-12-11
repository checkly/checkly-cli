import { GeneratedFile, Value } from '../sourcegen/index.js'
import {
  unsupportedAssertionSource,
  valueForBooleanAssertion,
  valueForGeneralAssertion,
  valueForNumericAssertion,
  withWireDefaults,
} from './internal/assertion-codegen.js'
import { sslPropertyValueType } from './ssl-assertion-grammar.js'
import { SslAssertion } from './ssl-assertion.js'

// Every SSL source addresses its value through the property slot — CERTIFICATE /
// CONNECTION use a field selector, JSON_RESPONSE a JSONPath, and TEXT_RESPONSE a
// regex (the backend and runner read the TEXT_RESPONSE pattern from `property`,
// not `regex`). The regex slot is never emitted.
const withProperty = { hasProperty: true, hasRegex: false }

// The boolean helper renders only EQUALS as a bare boolean literal; any other comparison
// falls through to the quoted-string form, which would not compile against a boolean
// operator. The grammar spec asserts boolean properties declare only this.
export const booleanComparisons: Record<string, true> = {
  EQUALS: true,
}

// The operators for a numeric or boolean property take a `number` / `boolean`, so their
// targets must be emitted as bare literals rather than quoted strings — otherwise the
// generated code does not compile.
//
// Remote data is not bound by the builder's types: the backend accepts any target string,
// so a monitor created via the UI or API can carry `keySizeBits = ''` or `selfSigned = 'yes'`.
// A numeric property always goes through the numeric helper, which refuses a comparison
// or target its builder cannot write exactly (an `ImportSafetyViolation`) instead of
// emitting code that does not compile or that changes the assertion on the next deploy.
// A boolean property guards on the assertion fitting its typed path and otherwise falls
// through to the string form, which round-trips the value untouched and is reported by
// validateSslAssertion instead.
function valueForPropertyScopedAssertion (method: string, assertion: SslAssertion): Value {
  assertion = withWireDefaults(assertion)
  const valueType = sslPropertyValueType(assertion.source, assertion.property)

  if (valueType === 'number') {
    return valueForNumericAssertion('SslAssertionBuilder', method, assertion, { hasProperty: true })
  }

  const isRenderableBoolean = valueType === 'boolean'
    && Object.hasOwn(booleanComparisons, assertion.comparison)
    && (assertion.target === 'true' || assertion.target === 'false')
  if (isRenderableBoolean) {
    return valueForBooleanAssertion('SslAssertionBuilder', method, assertion, { hasProperty: true })
  }

  return valueForGeneralAssertion('SslAssertionBuilder', method, assertion, withProperty)
}

export function valueForSslAssertion (genfile: GeneratedFile, assertion: SslAssertion): Value {
  genfile.namedImport('SslAssertionBuilder', 'checkly/constructs')

  switch (assertion.source) {
    case 'CERTIFICATE':
      return valueForPropertyScopedAssertion('certificate', assertion)
    case 'CONNECTION':
      return valueForPropertyScopedAssertion('connection', assertion)
    case 'JSON_RESPONSE':
      return valueForGeneralAssertion('SslAssertionBuilder', 'jsonResponse', assertion, withProperty)
    case 'TEXT_RESPONSE':
      return valueForGeneralAssertion('SslAssertionBuilder', 'textResponse', assertion, withProperty)
    case 'RESPONSE_TIME':
      return valueForNumericAssertion('SslAssertionBuilder', 'responseTime', assertion)
    default:
      return unsupportedAssertionSource(assertion.source, 'SSL')
  }
}
