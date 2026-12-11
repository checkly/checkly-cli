import { GeneratedFile, Value } from '../sourcegen/index.js'
import { Assertion } from './api-assertion.js'
import { unsupportedAssertionSource, valueForGeneralAssertion, valueForNumericAssertion } from './internal/assertion-codegen.js'
import { ApiNumericSource, numericBuilderForApiAssertion } from './internal/numeric-assertion.js'

export function valueForAssertion (genfile: GeneratedFile, assertion: Assertion): Value {
  genfile.namedImport('AssertionBuilder', 'checkly/constructs')

  const numericBuilder = numericBuilderForApiAssertion(assertion)
  if (numericBuilder !== undefined) {
    return valueForNumericAssertion(numericBuilder, assertion)
  }

  // The resolver handles every ApiNumericSource, so the switch covers the rest.
  const source = assertion.source as Exclude<Assertion['source'], ApiNumericSource>
  switch (source) {
    case 'JSON_BODY':
      return valueForGeneralAssertion('AssertionBuilder', 'jsonBody', assertion)
    case 'HEADERS':
      return valueForGeneralAssertion('AssertionBuilder', 'headers', assertion)
    case 'TEXT_BODY':
      return valueForGeneralAssertion('AssertionBuilder', 'textBody', assertion)
    default:
      return unsupportedAssertionSource(source)
  }
}
