import * as http from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * The loopback ports of `checkly mcp login`. The CLI's OAuth client document
 * registers `http://127.0.0.1:<port>/callback` for exactly these, and
 * authorization servers match redirect URIs exactly, so the CLI binds one of
 * them instead of a random port. The backend refuses any other.
 */
export const MCP_LOOPBACK_PORTS: readonly number[] = [53682, 53683, 53684, 53685]

const CALLBACK_PATH = '/callback'
const FOREIGN_REDIRECT = 'This page does not belong to the running `checkly mcp login`. Go back to your terminal.'

/** Why waiting for the browser ended without a code. */
export type McpLoopbackFailure =
  | 'ports_busy'
  | 'timeout'
  | 'cancelled'
  | 'denied'

export class McpLoopbackError extends Error {
  constructor (readonly reason: McpLoopbackFailure, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'McpLoopbackError'
  }
}

/** The authorization response the browser brought back, answered once the login is finished. */
export interface McpAuthorizationResponse {
  code: string
  iss?: string
  /** Shows the result in the browser tab and releases the connection. */
  finish (outcome: { ok: boolean, message: string }): void
}

/**
 * A local HTTP server on 127.0.0.1 that waits for the OAuth redirect of one
 * login. It accepts only `/callback` with the `state` of that login; any
 * other request is answered and ignored. Nothing it receives is stored or
 * logged.
 */
export class McpLoopback {
  readonly port: number
  #server: http.Server

  private constructor (server: http.Server, port: number) {
    this.#server = server
    this.port = port
  }

  /** Listens on the first free port of `ports`. */
  static async listen (ports: readonly number[] = MCP_LOOPBACK_PORTS): Promise<McpLoopback> {
    for (const port of ports) {
      const server = http.createServer()
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject)
          server.listen(port, '127.0.0.1', () => {
            server.off('error', reject)
            resolve()
          })
        })
        return new McpLoopback(server, (server.address() as AddressInfo).port)
      } catch (err: any) {
        server.close()
        if (err?.code !== 'EADDRINUSE' && err?.code !== 'EACCES') {
          throw err
        }
      }
    }
    throw new McpLoopbackError('ports_busy',
      `All the ports \`checkly mcp login\` can listen on (${ports.join(', ')}) are in use on 127.0.0.1. `
      + 'Close the other logins or programs that use them and try again.')
  }

  /**
   * Waits for the redirect that carries `state`. Rejects with
   * `McpLoopbackError` when the authorization server reports an error
   * (`denied`), when `timeoutMs` passes (`timeout`) or when `signal` aborts
   * (`cancelled`).
   */
  waitForAuthorization (
    state: string,
    { timeoutMs, signal }: { timeoutMs: number, signal?: AbortSignal },
  ): Promise<McpAuthorizationResponse> {
    return new Promise((resolve, reject) => {
      let settled = false
      const settle = (settler: () => void) => {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.#server.off('request', onRequest)
        settler()
      }

      const timer = setTimeout(() => settle(() => reject(new McpLoopbackError('timeout',
        'The login was not completed in the browser in time. Run `checkly mcp login` again.'))), timeoutMs)

      const onAbort = () => settle(() => reject(new McpLoopbackError('cancelled', 'The login was cancelled.')))
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort)

      const onRequest = (req: http.IncomingMessage, res: http.ServerResponse) => {
        // Anyone on this machine can send a request; a target that is not a URL must not end the login.
        let url: URL
        try {
          url = new URL(req.url ?? '/', 'http://127.0.0.1')
        } catch {
          res.writeHead(400).end()
          return
        }
        if (req.method !== 'GET' || url.pathname !== CALLBACK_PATH) {
          res.writeHead(404).end()
          return
        }

        const params = url.searchParams
        // A redirect for another login (or a forged one) leaves this login waiting.
        if (settled || params.get('state') !== state) {
          respond(res, 400, false, FOREIGN_REDIRECT)
          return
        }

        const error = params.get('error')
        const code = params.get('code')
        if (error || !code) {
          const description = params.get('error_description')
          const reason = error ?? 'no authorization code'
          respond(res, 200, false, 'The connection was not authorized. Go back to your terminal.')
          const message = error === 'access_denied'
            ? 'The authorization was denied in the browser.'
            : `The authorization server answered with an error: ${printable(reason)}`
              + (description ? ` (${printable(description)})` : '')
          settle(() => reject(new McpLoopbackError('denied', message)))
          return
        }

        settle(() => resolve({
          code,
          iss: params.get('iss') ?? undefined,
          finish: ({ ok, message }) => respond(res, 200, ok, message),
        }))
      }
      this.#server.on('request', onRequest)
    })
  }

  /** Stops listening and drops any connection the browser keeps alive. */
  close (): void {
    this.#server.close()
    this.#server.closeAllConnections()
  }
}

/** Third-party text for the terminal: control characters (escape sequences included) removed, length capped. */
function printable (text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').slice(0, 300)
}

function respond (res: http.ServerResponse, status: number, ok: boolean, message: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Connection': 'close',
  })
  res.end(`<!doctype html>
<html><head><meta charset="utf-8"><title>Checkly</title></head>
<body style="font-family: system-ui, sans-serif; display: grid; place-items: center; height: 90vh; margin: 0;">
<div style="text-align: center;">
<h2>${ok ? 'MCP server connected' : 'MCP server not connected'}</h2>
<p>${escapeHtml(message)}</p>
</div>
</body></html>
`)
}

function escapeHtml (value: string): string {
  return value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`)
}
