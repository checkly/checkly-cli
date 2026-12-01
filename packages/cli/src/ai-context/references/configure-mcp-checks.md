# MCP Check

- Import the `McpCheck` construct from `checkly/constructs`.
- Reference [the docs for MCP checks](https://www.checklyhq.com/docs/constructs/mcp-check/) before generating any code.
- An MCP check monitors a remote MCP server (Streamable HTTP): every run connects, negotiates the protocol version, fetches the tool catalogue and runs `request.mcpConfig.steps` in order in one session.
- Steps are `LIST_TOOLS` or `CALL_TOOL` (with `toolName` and `arguments`). Give every step a stable `key` (`^[a-z0-9][a-z0-9_-]{0,63}$`): deploys match steps by key.
- When adding `assertions`, always use the `McpAssertionBuilder` class:
  - on a `LIST_TOOLS` step: `toolList('$.names').contains('search')`, `toolList('$.count').equals(14)`;
  - on a `CALL_TOOL` step: `resultText().contains('...')`, `structuredContent('$.items').notEmpty()`, `result('$.content[0].type').equals('text')`;
  - on the check (`request.assertions`): `protocolVersion().equals('2025-11-25')`, `conformance().equals('PASS')`;
  - `responseTime().lessThan(800)` works on steps and on the check.
- Give every `CALL_TOOL` step a content assertion (`resultText`, `structuredContent` or `result`). Servers often report a failure in prose with `isError: false`; a step without one cannot catch it.
- A check with credentials (an OAuth connection, a setup script, any query parameter, or any header other than `Accept`, `Accept-Language`, `User-Agent`, `Cache-Control`) must call at least one tool: many servers list their tools even for an invalid credential.
- Steps may only call tools the server annotates `readOnlyHint: true`. Set `allowSideEffects: true` on a step only when the user accepts that the tool changes data on every run.
- Pass a value from one step to the next with `extract: [{ variable: 'FIRST_ID', source: 'MCP_STRUCTURED_CONTENT', property: '$.items[0].id' }]` and read it as `{{FIRST_ID}}` in a later step's arguments.
- Put credentials in environment variables (`Authorization: 'Bearer {{MCP_TOKEN}}'`), never literally in code.
- For a server that needs OAuth, a person runs `npx checkly mcp login <url> --name <name>` once and approves in the browser on their machine; the check then uses `mcpConfig.oauth: { connection: '<name>' }`. Do not also set an `Authorization` header. The check `url` must be the URL the connection was made for.
- `mcpConfig.drift.mode` decides what a change of the tool catalogue does: `'WARN'` (default, separate alert), `'FAIL_ANY'` or `'FAIL_BREAKING'`.
- `mcpConfig.authEnforcement: true` sends a deliberately invalid credential: the check passes only when the server rejects it. Use it as a second check beside the real one.
- MCP checks do not run on private locations and do not take `shouldFail`.
- Use `degradedResponseTime` and `maxResponseTime` (milliseconds, up to 60000) for the whole conversation.

<!-- EXAMPLE: MCP_CHECK -->
