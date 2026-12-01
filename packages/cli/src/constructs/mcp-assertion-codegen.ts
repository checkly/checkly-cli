import { GeneratedFile, object, Value } from '../sourcegen/index.js'
import { valueForGeneralAssertion, valueForNumericAssertion, withWireDefaults } from './internal/assertion-codegen.js'
import { McpCheckAssertion, McpStepAssertion } from './mcp-assertion.js'

const NUMERIC_COMPARISONS = new Set(['EQUALS', 'NOT_EQUALS', 'LESS_THAN', 'GREATER_THAN'])

// The McpAssertionBuilder method per source, and whether it takes a JSONPath property.
const BUILDER_METHODS: Record<string, { method: string, hasProperty: boolean }> = {
  MCP_TOOL_LIST: { method: 'toolList', hasProperty: true },
  MCP_RESULT_TEXT: { method: 'resultText', hasProperty: false },
  MCP_STRUCTURED_CONTENT: { method: 'structuredContent', hasProperty: true },
  MCP_RESULT: { method: 'result', hasProperty: true },
  MCP_PROTOCOL_VERSION: { method: 'protocolVersion', hasProperty: false },
  MCP_CONFORMANCE: { method: 'conformance', hasProperty: false },
}

/**
 * An MCP assertion as an `McpAssertionBuilder` call, or as the plain object
 * when no builder call writes the same assertion (a regex, a property on a
 * source without one, a response time that is not a whole number). Either
 * form synthesizes to the stored assertion.
 */
export function valueForMcpAssertion (
  genfile: GeneratedFile,
  stored: McpStepAssertion | McpCheckAssertion,
): Value {
  const assertion = withWireDefaults(stored)
  const hasRegex = assertion.regex !== null && assertion.regex !== ''

  if (assertion.source === 'RESPONSE_TIME') {
    if (!hasRegex && assertion.property === '' && NUMERIC_COMPARISONS.has(assertion.comparison)
      && /^-?\d+$/.test(assertion.target)) {
      genfile.namedImport('McpAssertionBuilder', 'checkly/constructs')
      return valueForNumericAssertion('McpAssertionBuilder', 'responseTime', assertion)
    }
    return literalAssertion(assertion)
  }

  const builder = BUILDER_METHODS[assertion.source]
  if (builder === undefined || hasRegex || (!builder.hasProperty && assertion.property !== '')) {
    return literalAssertion(assertion)
  }

  genfile.namedImport('McpAssertionBuilder', 'checkly/constructs')
  return valueForGeneralAssertion('McpAssertionBuilder', builder.method, assertion, {
    hasProperty: builder.hasProperty,
    hasRegex: false,
  })
}

function literalAssertion (assertion: McpStepAssertion | McpCheckAssertion): Value {
  return object(builder => {
    builder.string('source', assertion.source)
    builder.string('comparison', assertion.comparison)
    builder.string('property', assertion.property)
    builder.string('target', assertion.target)
    if (assertion.regex === null) {
      builder.null('regex')
    } else {
      builder.string('regex', assertion.regex)
    }
  })
}
