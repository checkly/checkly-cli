import { RestResource } from './rest-resource.js'

/** An OAuth connection to an MCP server. The API never returns its tokens. */
export interface McpConnection {
  id: string
  name: string
  serverUrl: string
  /** The canonical endpoint; a check using the connection must target exactly this URL. */
  resource: string
  issuer: string
  registrationMethod: 'CIMD' | 'DCR'
  scopes: string
  status: 'ACTIVE' | 'EXPIRED' | 'REVOKED'
  accessTokenExpiresAt: string | null
  shortLivedTokens: boolean
  consecutiveRefreshFailures: number
  nextRefreshAttemptAt: string | null
  lastRefreshedAt: string | null
  lastRefreshError: string | null
  connectedVia: 'UI' | 'CLI'
  connectedAt: string
  connectedBy: { id: string, name: string, email: string } | null
  checkIds: string[]
}

export interface McpLoginSessionRequest {
  serverUrl: string
  name: string
  /** The loopback port the CLI listens on: one of the fixed ports the CLI client registers. */
  port: number
  scopes?: string
  /** Reconnect this connection instead of creating one. */
  connectionId?: string
}

export interface McpLoginSession {
  sessionId: string
  /** The `state` the authorization server sends back to the loopback redirect. */
  state: string
  authorizeUrl: string
  expiresAt: string
}

/** What the loopback redirect received. The backend exchanges the code; the CLI never sees a token. */
export interface McpLoginCompletion {
  code: string
  state: string
  iss?: string
}

class McpConnections extends RestResource {
  getAll () {
    return this.api.get<McpConnection[]>('/v1/mcp-connections')
  }

  get (idOrName: string) {
    return this.api.get<McpConnection>(`/v1/mcp-connections/${encodeURIComponent(idOrName)}`)
  }

  startLoginSession (request: McpLoginSessionRequest) {
    return this.api.post<McpLoginSession>('/v1/mcp-connections/login-sessions', request)
  }

  completeLoginSession (sessionId: string, completion: McpLoginCompletion) {
    return this.api.post<McpConnection>(
      `/v1/mcp-connections/login-sessions/${encodeURIComponent(sessionId)}/complete`,
      completion,
    )
  }
}

export default McpConnections
