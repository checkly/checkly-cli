// An MCP check result as `checkly test` receives it: the runner artifact (apps/go-runner/check/mcp/types.go) as
// checkRunData. The second step failed in prose; the tool name carries an escape sequence.
export const mcpCheckResult = {
  checkType: 'MCP',
  name: 'Docs MCP',
  hasFailures: true,
  checkRunData: {
    request: { url: 'https://mcp.example.com/mcp', protocolVersion: 'LATEST', credentialed: true, steps: [] },
    negotiation: {
      path: 'DISCOVER_THEN_INITIALIZE',
      attempts: [],
      negotiatedVersion: '2025-11-25',
      serverInfo: { name: 'docs-mcp', version: '1.4.0' },
      capabilities: {},
    },
    session: { mode: 'STATEFUL', closed: { httpStatus: 204 } },
    catalogue: {
      generation: 3,
      fingerprint: 'f',
      tools: [],
      truncated: false,
      rejected: [],
      diff: {
        added: ['search_docs'],
        removed: ['search'],
        changed: [{ name: 'fetch', fields: ['inputSchema'], breaking: true, potentiallyBreaking: false, details: [] }],
      },
    },
    steps: [
      {
        id: 's1', key: 'catalogue', operation: 'LIST_TOOLS', toolName: '', status: 'PASSED', reasonCode: '',
        startedAt: '', durationMs: 120, request: null, response: null, assertions: [], extracted: [],
      },
      {
        id: 's2',
        key: 'search',
        operation: 'CALL_TOOL',
        toolName: 'search\u001b[2J',
        status: 'FAILED',
        reasonCode: 'MCP_ASSERTION_FAILED',
        startedAt: '',
        durationMs: 182,
        request: null,
        response: { httpStatus: 200, jsonRpcError: null },
        assertions: [{
          source: 'MCP_RESULT_TEXT', comparison: 'CONTAINS', property: '', target: 'results', regex: null,
          actual: 'Index unavailable', error: 'text does not contain "results"',
        }],
        extracted: [],
      },
      {
        id: 's3', key: 'fetch', operation: 'CALL_TOOL', toolName: 'fetch', status: 'SKIPPED', reasonCode: '',
        startedAt: '', durationMs: 0, request: null, response: null, assertions: null, extracted: [],
      },
    ],
    conformance: null,
    assertions: [
      { source: 'MCP_PROTOCOL_VERSION', comparison: 'EQUALS', property: '', target: '2025-11-25', regex: null, actual: '2025-11-25' },
    ],
    requestError: null,
  },
}
