import { GeneratedFile, Value } from '../sourcegen/index.js'
import { unsupportedAssertionSource, valueForGeneralAssertion, valueForNumericAssertion } from './internal/assertion-codegen.js'
import { DnsNumericSource, numericBuilderForDnsAssertion } from './internal/numeric-assertion.js'
import { DnsAssertion } from './dns-assertion.js'

export function valueForDnsAssertion (genfile: GeneratedFile, assertion: DnsAssertion): Value {
  genfile.namedImport('DnsAssertionBuilder', 'checkly/constructs')

  const numericBuilder = numericBuilderForDnsAssertion(assertion)
  if (numericBuilder !== undefined) {
    return valueForNumericAssertion(numericBuilder, assertion)
  }

  // The resolver handles every DnsNumericSource, so the switch covers the rest.
  const source = assertion.source as Exclude<DnsAssertion['source'], DnsNumericSource>
  switch (source) {
    case 'RESPONSE_CODE':
      return valueForGeneralAssertion('DnsAssertionBuilder', 'responseCode', assertion, {
        hasProperty: false,
        hasRegex: false,
      })
    case 'TEXT_ANSWER':
      return valueForGeneralAssertion('DnsAssertionBuilder', 'textAnswer', assertion, {
        hasProperty: true,
        hasRegex: false,
      })
    case 'JSON_ANSWER':
      return valueForGeneralAssertion('DnsAssertionBuilder', 'jsonAnswer', assertion, {
        hasProperty: true,
        hasRegex: false,
      })
    default:
      return unsupportedAssertionSource(source, 'DNS')
  }
}
