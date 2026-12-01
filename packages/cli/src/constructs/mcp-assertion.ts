import { Assertion as CoreAssertion, NumericAssertionBuilder, GeneralAssertionBuilder } from './internal/assertion.js'

/** Assertion sources of a `LIST_TOOLS` step. */
export type McpListToolsAssertionSource = 'MCP_TOOL_LIST' | 'RESPONSE_TIME'

/** Assertion sources of a `CALL_TOOL` step. */
export type McpCallToolAssertionSource = 'MCP_RESULT_TEXT' | 'MCP_STRUCTURED_CONTENT' | 'MCP_RESULT' | 'RESPONSE_TIME'

/** Assertion sources of a step. Which ones apply depends on the step's operation. */
export type McpStepAssertionSource = McpListToolsAssertionSource | McpCallToolAssertionSource

/** Assertion sources of the check itself (`request.assertions`). */
export type McpCheckAssertionSource = 'MCP_PROTOCOL_VERSION' | 'MCP_CONFORMANCE' | 'RESPONSE_TIME'

export type McpStepAssertion = CoreAssertion<McpStepAssertionSource>

export type McpCheckAssertion = CoreAssertion<McpCheckAssertionSource>

/** The assertion sources that read what a tool returned: a tool call needs one of them to catch a failure in prose. */
export const MCP_CONTENT_ASSERTION_SOURCES: ReadonlySet<string> = new Set([
  'MCP_RESULT_TEXT',
  'MCP_STRUCTURED_CONTENT',
  'MCP_RESULT',
])

/**
 * Builder class for MCP check assertions.
 *
 * Step assertions go on a step (`mcpConfig.steps[].assertions`), check
 * assertions on the request (`request.assertions`).
 *
 * @example
 * ```typescript
 * // On a LIST_TOOLS step
 * McpAssertionBuilder.toolList('$.names').contains('search')
 * McpAssertionBuilder.toolList('$.count').equals(14)
 * McpAssertionBuilder.toolList('$.byName.search.inputSchema.properties').hasKey('query')
 *
 * // On a CALL_TOOL step
 * McpAssertionBuilder.resultText().contains('results')
 * McpAssertionBuilder.structuredContent('$.items').notEmpty()
 * McpAssertionBuilder.result('$.content[0].type').equals('text')
 * McpAssertionBuilder.responseTime().lessThan(800)
 *
 * // On the check
 * McpAssertionBuilder.protocolVersion().equals('2025-11-25')
 * McpAssertionBuilder.conformance().equals('PASS')
 * ```
 */
export class McpAssertionBuilder {
  /**
   * Asserts on the callable tool catalogue of a `LIST_TOOLS` step, read as
   * `{ count, names, byName: { <name>: <tool> } }`.
   *
   * @param property JSONPath into the catalogue, e.g. `$.names` or `$.byName.search.inputSchema`.
   */
  static toolList (property?: string) {
    return new GeneralAssertionBuilder<'MCP_TOOL_LIST'>('MCP_TOOL_LIST', property)
  }

  /**
   * Asserts on the text items of a tool result. `contains` and `equals` pass
   * when any text item matches; `notContains` and `notEquals` when none does.
   */
  static resultText () {
    return new GeneralAssertionBuilder<'MCP_RESULT_TEXT'>('MCP_RESULT_TEXT')
  }

  /**
   * Asserts on the `structuredContent` of a tool result.
   *
   * @param property JSONPath into the structured content, e.g. `$.items`.
   */
  static structuredContent (property?: string) {
    return new GeneralAssertionBuilder<'MCP_STRUCTURED_CONTENT'>('MCP_STRUCTURED_CONTENT', property)
  }

  /**
   * Asserts on the full raw result of a tool call.
   *
   * @param property JSONPath into the result, e.g. `$.content[0].type`.
   */
  static result (property?: string) {
    return new GeneralAssertionBuilder<'MCP_RESULT'>('MCP_RESULT', property)
  }

  /**
   * Asserts on the response time in milliseconds: of the step on a step, of
   * the whole conversation on the check.
   */
  static responseTime () {
    return new NumericAssertionBuilder<'RESPONSE_TIME'>('RESPONSE_TIME')
  }

  /** Asserts on the protocol version the server negotiated, e.g. `2025-11-25`. */
  static protocolVersion () {
    return new GeneralAssertionBuilder<'MCP_PROTOCOL_VERSION'>('MCP_PROTOCOL_VERSION')
  }

  /**
   * Asserts that the server follows the MCP specification: `equals('PASS')`.
   * Runs the conformance probes on every run.
   */
  static conformance () {
    return new GeneralAssertionBuilder<'MCP_CONFORMANCE', 'PASS' | 'FAIL'>('MCP_CONFORMANCE')
  }
}
