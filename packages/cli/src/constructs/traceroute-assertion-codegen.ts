import { GeneratedFile, Value } from '../sourcegen/index.js'
import { unsupportedAssertionSource, valueForNumericAssertion } from './internal/assertion-codegen.js'
import { TracerouteNumericSource, numericBuilderForTracerouteAssertion } from './internal/numeric-assertion.js'
import { TracerouteAssertion } from './traceroute-assertion.js'

export function valueForTracerouteAssertion (genfile: GeneratedFile, assertion: TracerouteAssertion): Value {
  genfile.namedImport('TracerouteAssertionBuilder', 'checkly/constructs')

  const numericBuilder = numericBuilderForTracerouteAssertion(assertion)
  if (numericBuilder !== undefined) {
    return valueForNumericAssertion(numericBuilder, assertion)
  }

  // The resolver handles every TracerouteNumericSource, so the switch covers the rest.
  const source = assertion.source as Exclude<TracerouteAssertion['source'], TracerouteNumericSource>
  switch (source) {
    default:
      return unsupportedAssertionSource(source, 'traceroute')
  }
}
