import { GeneratedFile, Value } from '../sourcegen/index.js'
import { UrlAssertion } from './url-assertion.js'
import { unsupportedAssertionSource, valueForNumericAssertion } from './internal/assertion-codegen.js'
import { UrlNumericSource, numericBuilderForUrlAssertion } from './internal/numeric-assertion.js'

export function valueForUrlAssertion (genfile: GeneratedFile, assertion: UrlAssertion): Value {
  genfile.namedImport('UrlAssertionBuilder', 'checkly/constructs')

  const numericBuilder = numericBuilderForUrlAssertion(assertion)
  if (numericBuilder !== undefined) {
    return valueForNumericAssertion(numericBuilder, assertion)
  }

  // The resolver handles every UrlNumericSource, so the switch covers the rest.
  const source = assertion.source as Exclude<UrlAssertion['source'], UrlNumericSource>
  switch (source) {
    default:
      return unsupportedAssertionSource(source, 'URL')
  }
}
