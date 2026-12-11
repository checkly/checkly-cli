import { GeneratedFile, Value } from '../sourcegen/index.js'
import { unsupportedAssertionSource, valueForGeneralAssertion, valueForNumericAssertion } from './internal/assertion-codegen.js'
import { IcmpNumericSource, numericBuilderForIcmpAssertion } from './internal/numeric-assertion.js'
import { IcmpAssertion } from './icmp-assertion.js'

export function valueForIcmpAssertion (genfile: GeneratedFile, assertion: IcmpAssertion): Value {
  genfile.namedImport('IcmpAssertionBuilder', 'checkly/constructs')

  const numericBuilder = numericBuilderForIcmpAssertion(assertion)
  if (numericBuilder !== undefined) {
    return valueForNumericAssertion(numericBuilder, assertion)
  }

  // The resolver handles every IcmpNumericSource, so the switch covers the rest.
  const source = assertion.source as Exclude<IcmpAssertion['source'], IcmpNumericSource>
  switch (source) {
    case 'JSON_RESPONSE':
      return valueForGeneralAssertion('IcmpAssertionBuilder', 'jsonResponse', assertion, {
        hasProperty: true,
        hasRegex: false,
      })
    default:
      return unsupportedAssertionSource(source, 'ICMP')
  }
}
