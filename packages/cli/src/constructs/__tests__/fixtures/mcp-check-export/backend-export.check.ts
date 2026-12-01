/**
* This is a Checkly CLI McpCheck construct. To learn more, visit:
* - https://www.checklyhq.com/docs/cli/
* - https://www.checklyhq.com/docs/cli/constructs-reference/#mcpcheck
*/

import { McpCheck, Frequency } from 'checkly/constructs'

new McpCheck('docs-mcp-search-prod', {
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
    // Locked values are not exported. `redacted: true` keeps the value stored in Checkly on deploy.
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
        comparison: 'EQUALS',
        property: '',
        target: '2025-11-25',
        regex: null,
      },
      {
        source: 'RESPONSE_TIME',
        comparison: 'LESS_THAN',
        property: '',
        target: '3000',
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
              comparison: 'CONTAINS',
              property: '$.names',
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
          toolName: 'it\'s `a` \\ tool\n\'); process.exit(1); (\'',
          arguments: {
            query: 'checkly',
            limit: 3,
            nested: {
              'odd key': [
                true,
                null,
              ],
            },
            ['__proto__']: 'kept as a key',
          },
          assertions: [
            {
              source: 'MCP_RESULT_TEXT',
              comparison: 'CONTAINS',
              property: '',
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
})
