const { McpAssertionBuilder, McpCheck } = require('checkly/constructs')
const { syntheticGroup } = require('../utils/website-groups.check')

// MCP checks monitor a remote MCP server: they connect, list its tools and call them, with
// assertions on every step. Many MCP failures come back as HTTP 200, so give every tool call
// an assertion on what the tool returned. Read more at:
// https://www.checklyhq.com/docs/constructs/mcp-check/

new McpCheck('deepwiki-mcp-check', {
  name: 'DeepWiki MCP',
  group: syntheticGroup,
  degradedResponseTime: 5000, // milliseconds, for the whole conversation
  maxResponseTime: 20000,
  request: {
    url: 'https://mcp.deepwiki.com/mcp',
    assertions: [
      McpAssertionBuilder.responseTime().lessThan(10000),
    ],
    mcpConfig: {
      // Warn, and send a separate alert, when the server's tools change.
      drift: { mode: 'WARN' },
      steps: [
        {
          key: 'catalogue',
          operation: 'LIST_TOOLS',
          assertions: [
            McpAssertionBuilder.toolList('$.names').contains('read_wiki_structure'),
          ],
        },
        {
          key: 'wiki-structure',
          operation: 'CALL_TOOL',
          toolName: 'read_wiki_structure',
          arguments: { repoName: 'checkly/checkly-cli' },
          // DeepWiki does not annotate its tools as read-only. This one only reads, so the
          // step accepts calling it; leave this out for tools that change data.
          allowSideEffects: true,
          assertions: [
            // The tool reports an unknown repository in prose, not as an error.
            McpAssertionBuilder.resultText().notContains('Repository not found'),
            McpAssertionBuilder.structuredContent('$.result').notEmpty(),
          ],
        },
      ],
    },
  },
})
