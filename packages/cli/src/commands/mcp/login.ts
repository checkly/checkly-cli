import { Args, Flags } from '@oclif/core'
import chalk from 'chalk'
import open from 'open'

import { AuthCommand } from '../authCommand.js'
import * as api from '../../rest/api.js'
import { NotFoundError } from '../../rest/errors.js'
import type { McpConnection } from '../../rest/mcp-connections.js'
import { McpLoopback, McpLoopbackError } from '../../auth/mcp-loopback.js'
import { isEnvFlagSet, isPersonAtTerminal } from '../../helpers/cli-mode.js'
import { InvalidInputError, exitCodeFor } from '../../helpers/invalid-input-error.js'
import { outputFlag } from '../../helpers/flags.js'

// The connection name the API accepts; a check references it as `oauth: { connection: '<name>' }`.
const CONNECTION_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/

// The backend keeps a login session for 10 minutes; waiting longer cannot succeed.
const DEFAULT_TIMEOUT_SECONDS = 600

export default class McpLogin extends AuthCommand {
  static hidden = false
  static readOnly = false
  static idempotent = false
  static destructive = false
  static description = 'Connect an MCP server that needs OAuth to your Checkly account. '
    + 'You approve access in your browser; Checkly stores the connection and keeps its token fresh. '
    + 'Nothing secret is stored on this machine. MCP checks use the connection by name.'

  static examples = [
    '$ npx checkly mcp login https://mcp.linear.app/mcp',
    '$ npx checkly mcp login https://mcp.example.com/mcp --name example-prod --scopes "read"',
  ]

  static args = {
    url: Args.string({
      description: 'The MCP server endpoint, e.g. https://mcp.example.com/mcp.',
      required: true,
    }),
  }

  static flags = {
    'name': Flags.string({
      description: 'The connection name checks use (`oauth: { connection: \'<name>\' }`). '
        + 'Defaults to the server\'s host name. An existing connection with this name is reconnected.',
    }),
    'scopes': Flags.string({
      description: 'The OAuth scopes to ask for, space separated. Defaults to what the server advertises.',
    }),
    'no-browser': Flags.boolean({
      description: 'Only print the authorization URL; do not try to open a browser. '
        + 'Also honoured through CHECKLY_NO_BROWSER=1.',
      default: false,
    }),
    'timeout': Flags.integer({
      description: 'How many seconds to wait for the approval in the browser.',
      default: DEFAULT_TIMEOUT_SECONDS,
      min: 1,
    }),
    'output': outputFlag({ default: 'detail', options: ['detail', 'json'] }),
  }

  async run (): Promise<void> {
    const { args, flags } = await this.parse(McpLogin)
    this.style.outputFormat = flags.output

    let loopback: McpLoopback | undefined
    let waiting = false
    const cancel = new AbortController()
    const onSigint = () => cancel.abort()
    process.once('SIGINT', onSigint)

    try {
      const serverUrl = parseServerUrl(args.url)
      const name = flags.name ?? new URL(serverUrl).hostname
      if (!CONNECTION_NAME.test(name)) {
        throw new InvalidInputError(`The connection name "${name}" is not valid: use letters, digits, ".", "_" `
          + 'and "-", starting with a letter or digit, at most 64 characters. Set one with --name.')
      }

      const existing = await findConnection(name)
      loopback = await McpLoopback.listen()

      const { data: session } = await api.mcpConnections.startLoginSession({
        serverUrl,
        name,
        port: loopback.port,
        ...(flags.scopes ? { scopes: flags.scopes } : {}),
        ...(existing ? { connectionId: existing.id } : {}),
      })

      // Listen before the URL is shown or opened: a consent that redirects at once may come back before open() returns.
      const untilSessionExpires = new Date(session.expiresAt).getTime() - Date.now()
      const timeoutMs = Math.max(1000, Math.min(flags.timeout * 1000, untilSessionExpires))
      const approval = loopback.waitForAuthorization(session.state, { timeoutMs, signal: cancel.signal })
      // Rejections are handled where it is awaited; this only keeps one before that from going unhandled.
      approval.catch(() => undefined)

      const browser = !flags['no-browser'] && !isEnvFlagSet(process.env.CHECKLY_NO_BROWSER) && isPersonAtTerminal()
      this.logToStderr(`${existing ? 'Reconnecting' : 'Connecting'} ${chalk.bold(name)} to ${serverUrl}.`)
      this.logToStderr('Approve the access in a browser on this machine (the approval comes back to a local port):')
      this.logToStderr(`\n  ${chalk.cyan(session.authorizeUrl)}\n`)
      if (browser) {
        await open(session.authorizeUrl).catch(() => undefined)
      }

      this.style.actionStart('Waiting for the approval in the browser')
      waiting = true
      const authorization = await approval

      let connection: McpConnection
      try {
        ({ data: connection } = await api.mcpConnections.completeLoginSession(session.sessionId, {
          code: authorization.code,
          state: session.state,
          ...(authorization.iss !== undefined ? { iss: authorization.iss } : {}),
        }))
      } catch (err) {
        authorization.finish({ ok: false, message: 'Checkly could not finish the connection. '
          + 'Go back to your terminal for details.' })
        throw err
      }
      authorization.finish({ ok: true, message: `Checkly connected "${name}". You can close this tab.` })
      this.style.actionSuccess()
      waiting = false

      this.printResult(connection, serverUrl)
    } catch (err) {
      if (waiting) {
        this.style.actionFailure()
      }
      this.printError(err, args.url)
      process.exitCode = exitCodeFor(err)
    } finally {
      process.off('SIGINT', onSigint)
      loopback?.close()
    }
  }

  private printResult (connection: McpConnection, serverUrl: string): void {
    if (this.style.outputFormat === 'json') {
      this.log(JSON.stringify({ connection, snippet: snippet(connection.name, serverUrl) }, null, 2))
      return
    }
    this.style.shortSuccess(`Connected "${connection.name}" (${connection.resource}).`)
    this.log('Use it in an MCP check:')
    this.log()
    this.log(snippet(connection.name, serverUrl))
    this.log()
    if (connection.resource !== serverUrl) {
      this.log(`The check URL must be the connection's resource: ${connection.resource}`)
    }
  }

  private printError (err: unknown, url: string): void {
    if (err instanceof InvalidInputError) {
      this.style.shortError(err.message)
    } else if (err instanceof McpLoopbackError) {
      this.style.longError('The MCP server was not connected.', err.message, { code: err.reason, cause: err })
    } else {
      this.style.longError(`Connecting ${url} failed.`, err as Error, {
        code: (err as { data?: { errorCode?: string } })?.data?.errorCode,
      })
    }
  }
}

function parseServerUrl (value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new InvalidInputError(`"${value}" is not a URL. Pass the MCP endpoint, e.g. https://mcp.example.com/mcp.`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new InvalidInputError(`"${value}" is not an http(s) URL.`)
  }
  return value
}

/** The connection of the account with this name, which a login reconnects; undefined when there is none. */
async function findConnection (name: string): Promise<McpConnection | undefined> {
  try {
    const { data } = await api.mcpConnections.get(name)
    return data
  } catch (err) {
    if (err instanceof NotFoundError) {
      return undefined
    }
    throw err
  }
}

/** A string as a single-quoted TypeScript literal. */
function literal (value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}'`
}

function snippet (name: string, serverUrl: string): string {
  return `new McpCheck(${literal(slug(name))}, {
  name: ${literal(name)},
  request: {
    url: ${literal(serverUrl)},
    mcpConfig: {
      oauth: { connection: ${literal(name)} },
      steps: [
        { key: 'catalogue', operation: 'LIST_TOOLS' },
        // A check with credentials must call at least one tool:
        // { key: 'call', operation: 'CALL_TOOL', toolName: '<tool>', assertions: [...] },
      ],
    },
  },
})`
}

function slug (name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}
