import { Frequency, McpAssertionBuilder, McpCheckProps } from '../src/constructs/index.js'

// What the backend's export to code writes for an MCP check (apps/backend/api/assets/export-to-code-templates/cli/
// mcp-check.ejs), without the shouldFail line: plain objects for assertions and steps, a locked header as
// `value: null, redacted: true`, and the OAuth connection by name.
export const exported: McpCheckProps = {
  name: 'Docs MCP: search \'prod\'',
  description: 'Watches the docs MCP server',
  activated: true,
  muted: false,
  runParallel: true,
  locations: ['eu-central-1', 'us-east-1'],
  tags: ['mcp'],
  frequency: Frequency.EVERY_5M,
  maxResponseTime: 20000,
  degradedResponseTime: 5000,
  request: {
    url: 'https://mcp.example.com/mcp',
    headers: [
      {
        key: 'X-Api-Key',
        value: null,
        locked: true,
        redacted: true,
      },
      {
        key: 'Accept',
        value: 'application/json',
        locked: false,
      },
    ],
    queryParameters: [],
    assertions: [
      {
        source: 'MCP_PROTOCOL_VERSION',
        property: '',
        comparison: 'EQUALS',
        target: '2025-11-25',
        regex: null,
      },
    ],
    mcpConfig: {
      protocolVersion: 'LATEST',
      downgradePolicy: 'FAIL',
      authEnforcement: false,
      drift: {
        mode: 'WARN',
      },
      stepTimeoutSeconds: 15,
      oauth: {
        connection: 'docs-prod',
      },
      steps: [
        {
          key: 'catalogue',
          name: '',
          operation: 'LIST_TOOLS',
          toolName: null,
          arguments: {},
          assertions: [
            {
              source: 'MCP_TOOL_LIST',
              property: '$.names',
              comparison: 'CONTAINS',
              target: 'search',
              regex: null,
            },
          ],
          extract: [],
          allowSideEffects: false,
        },
        {
          key: 'search',
          name: 'Search',
          operation: 'CALL_TOOL',
          toolName: 'search',
          arguments: {
            query: 'checkly',
            ['__proto__']: 'kept as a key',
          },
          assertions: [
            {
              source: 'MCP_RESULT_TEXT',
              property: '',
              comparison: 'CONTAINS',
              target: 'results',
              regex: null,
            },
          ],
          extract: [
            {
              variable: 'FIRST_ID',
              source: 'MCP_STRUCTURED_CONTENT',
              property: '$.items[0].id',
            },
          ],
          allowSideEffects: false,
        },
      ],
    },
  },
  setupScript: {
    entrypoint: './setup-script.ts',
  },
}

export const withoutShouldFail: McpCheckProps = {
  name: 'MCP',
  request: { url: 'https://mcp.example.com/mcp', mcpConfig: { steps: [{ key: 'list', operation: 'LIST_TOOLS' }] } },
  // @ts-expect-error MCP checks have no shouldFail.
  shouldFail: true,
}

export const checkAssertionsStayOnTheCheck: McpCheckProps = {
  name: 'MCP',
  request: {
    url: 'https://mcp.example.com/mcp',
    assertions: [McpAssertionBuilder.protocolVersion().equals('2025-11-25')],
    mcpConfig: {
      steps: [{
        key: 'list',
        operation: 'LIST_TOOLS',
        // @ts-expect-error A protocol version assertion belongs on the check, not on a step.
        assertions: [McpAssertionBuilder.protocolVersion().equals('2025-11-25')],
      }],
    },
  },
}
