import { McpCheckAssertion, McpStepAssertion } from './mcp-assertion.js'

/** The protocol versions a check can pin, or `LATEST` to negotiate the newest the server speaks. */
export type McpProtocolVersion = 'LATEST' | '2026-07-28' | '2025-11-25' | '2025-06-18' | '2025-03-26'

/** What a pinned check does when the server answers with an older protocol version. */
export type McpDowngradePolicy = 'FAIL' | 'WARN'

/**
 * What a change of the tool catalogue does: `WARN` (the run passes and a
 * separate "catalogue changed" alert goes out), `FAIL_ANY` (any change fails
 * the run) or `FAIL_BREAKING` (removals and breaking schema changes fail it).
 */
export type McpDriftMode = 'WARN' | 'FAIL_ANY' | 'FAIL_BREAKING'

export type McpStepOperation = 'LIST_TOOLS' | 'CALL_TOOL'

/** Where an extraction reads its value. */
export type McpExtractSource = 'MCP_TOOL_LIST' | 'MCP_RESULT_TEXT' | 'MCP_STRUCTURED_CONTENT' | 'MCP_RESULT'

/**
 * A header or query parameter of an MCP check.
 *
 * A locked value is encrypted in Checkly and never read back. Exported code
 * writes it as `{ key, value: null, locked: true, redacted: true }`: a deploy
 * then keeps the value stored in Checkly.
 *
 * @example
 * ```typescript
 * { key: 'Authorization', value: 'Bearer {{MCP_TOKEN}}' }
 * { key: 'X-Api-Key', value: null, locked: true, redacted: true }
 * ```
 */
export interface McpKeyValue {
  key: string
  /** Null only together with `redacted: true`. */
  value: string | null
  /** Encrypt the value in Checkly. It is never read back. */
  locked?: boolean
  /** Keep the locked value stored in Checkly; `value` must then be null. */
  redacted?: boolean
}

/**
 * Sets a variable from a step's result, read by later steps as `{{VARIABLE}}`
 * in their arguments.
 *
 * @example
 * ```typescript
 * { variable: 'FIRST_ID', source: 'MCP_STRUCTURED_CONTENT', property: '$.items[0].id' }
 * ```
 */
export interface McpExtract {
  /** `^[A-Z_][A-Z0-9_]*$` */
  variable: string
  source: McpExtractSource
  /** JSONPath into the source. */
  property?: string | null
  /** A regular expression applied to the value; the first capture group is kept. */
  regex?: string | null
}

/** One step of an MCP check. Steps run in order and share one MCP session. */
export interface McpStep {
  /**
   * The identity of the step across deploys: unique per check,
   * `^[a-z0-9][a-z0-9_-]{0,63}$`. Renaming a key replaces the step.
   */
  key: string
  /** A display name. */
  name?: string
  operation: McpStepOperation
  /** The tool to call. Required for `CALL_TOOL`. */
  toolName?: string | null
  /** The tool arguments. String values may contain `{{VARIABLE}}`. */
  arguments?: Record<string, unknown>
  assertions?: Array<McpStepAssertion>
  extract?: Array<McpExtract>
  /**
   * Call a tool that the server does not annotate read-only
   * (`readOnlyHint: true`). It may change data on every run.
   *
   * @defaultValue false
   */
  allowSideEffects?: boolean
}

/** An OAuth connection of the account, by name. Create one with `npx checkly mcp login <url>`. */
export interface McpOAuth {
  connection: string
}

export interface McpConfig {
  /** @defaultValue 'LATEST' */
  protocolVersion?: McpProtocolVersion
  /** @defaultValue 'FAIL' */
  downgradePolicy?: McpDowngradePolicy
  /**
   * Authenticate with an OAuth connection. Checkly keeps its token fresh and
   * adds the `Authorization` header on every run.
   *
   * @defaultValue null
   */
  oauth?: McpOAuth | null
  /**
   * Send a deliberately invalid credential: the check passes only when the
   * server rejects it.
   *
   * @defaultValue false
   */
  authEnforcement?: boolean
  /** @defaultValue { mode: 'WARN' } */
  drift?: { mode: McpDriftMode }
  /**
   * @defaultValue 15
   * @minimum 1
   * @maximum 30
   */
  stepTimeoutSeconds?: number
  /**
   * The steps, 1 to 20.
   *
   * @minItems 1
   * @maxItems 20
   */
  steps: Array<McpStep>
}

/** The MCP endpoint and what the check does with it. */
export interface McpRequest {
  /**
   * The MCP endpoint (Streamable HTTP). It may contain `{{VARIABLES}}`.
   *
   * @example "https://mcp.example.com/mcp"
   */
  url: string
  headers?: Array<McpKeyValue>
  queryParameters?: Array<McpKeyValue>
  /** Assertions on the whole check: protocol version, conformance, total response time. */
  assertions?: Array<McpCheckAssertion>
  mcpConfig: McpConfig
}
