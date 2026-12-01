import { McpAssertionBuilder, McpCheck } from 'checkly/constructs'

new McpCheck('mcp-check', {
  name: 'MCP Check',
  activated: false,
  request: {
    url: 'https://mcp.deepwiki.com/mcp',
    mcpConfig: {
      steps: [
        {
          key: 'catalogue',
          operation: 'LIST_TOOLS',
          assertions: [McpAssertionBuilder.toolList('$.names').contains('read_wiki_structure')],
        },
      ],
    },
  },
})
