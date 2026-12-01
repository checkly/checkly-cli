import * as http from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../rest/api', () => ({
  mcpConnections: { get: vi.fn(), startLoginSession: vi.fn(), completeLoginSession: vi.fn() },
}))
vi.mock('open', () => ({ default: vi.fn() }))

import open from 'open'
import * as api from '../../../rest/api.js'
import { NotFoundError, ValidationError } from '../../../rest/errors.js'
import { MCP_LOOPBACK_PORTS } from '../../../auth/mcp-loopback.js'
import McpLogin from '../login.js'
import { createCommandContext } from '../../__tests__/helpers/command-context.js'

const SERVER_URL = 'https://mcp.example.com/mcp'
const ISSUER = 'https://auth.example.com'

const connection = {
  id: '7f9c1a52-55d4-4c5e-9a43-1f1c3c2b9d10',
  name: 'mcp.example.com',
  serverUrl: SERVER_URL,
  resource: SERVER_URL,
  issuer: ISSUER,
  registrationMethod: 'CIMD',
  scopes: '',
  status: 'ACTIVE',
  connectedVia: 'CLI',
  checkIds: [],
}

/**
 * A stand-in authorization server: `/authorize` approves at once and redirects to the `redirect_uri` with a code,
 * the state and its issuer, the way a real one does after the user approves.
 */
let authorizationServer: http.Server
let authorizationServerOrigin: string
const pages: Promise<string>[] = []

/** What a browser does with the authorization URL: follow it to the loopback and read the page it ends on. */
function browse (url: string) {
  pages.push(fetch(url).then(response => response.text()))
}

function startSession (state = 'state-from-backend') {
  vi.mocked(api.mcpConnections.startLoginSession).mockImplementation(request => {
    const redirectUri = `http://127.0.0.1:${request.port}/callback`
    const authorizeUrl = `${authorizationServerOrigin}/authorize?`
      + new URLSearchParams({ redirect_uri: redirectUri, state }).toString()
    return Promise.resolve({
      data: { sessionId: 'session-1', state, authorizeUrl, expiresAt: new Date(Date.now() + 600_000).toISOString() },
    } as any)
  })
}

function context (flags: Record<string, unknown> = {}, url = SERVER_URL) {
  return createCommandContext({
    command: McpLogin,
    parsed: { args: { url }, flags: { 'no-browser': false, 'timeout': 5, 'output': 'detail', ...flags } },
  })
}

describe('mcp login', () => {
  beforeAll(async () => {
    authorizationServer = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const redirect = new URL(url.searchParams.get('redirect_uri')!)
      redirect.searchParams.set('code', 'the-code')
      redirect.searchParams.set('state', url.searchParams.get('state')!)
      redirect.searchParams.set('iss', ISSUER)
      res.writeHead(302, { Location: redirect.toString() }).end()
    })
    await new Promise<void>(resolve => authorizationServer.listen(0, '127.0.0.1', resolve))
    authorizationServerOrigin = `http://127.0.0.1:${(authorizationServer.address() as AddressInfo).port}`
  })

  afterAll(() => {
    authorizationServer.close()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    pages.length = 0
    process.exitCode = undefined
    vi.mocked(api.mcpConnections.get).mockRejectedValue(
      new NotFoundError({ statusCode: 404, error: 'Not Found', message: 'not found' }))
    vi.mocked(api.mcpConnections.completeLoginSession).mockResolvedValue({ data: connection } as any)
    vi.mocked(open).mockImplementation(url => {
      browse(url)
      return Promise.resolve(undefined as any)
    })
  })

  afterEach(() => {
    delete process.env.CHECKLY_CLI_MODE
    process.exitCode = undefined
  })

  it('opens the browser, relays what the loopback received and prints the connection', async () => {
    process.env.CHECKLY_CLI_MODE = 'interactive'
    startSession()
    const ctx = context()

    await McpLogin.prototype.run.call(ctx as any)

    expect(process.exitCode).toBeUndefined()
    const [request] = vi.mocked(api.mcpConnections.startLoginSession).mock.calls[0]
    expect(request).toEqual({ serverUrl: SERVER_URL, name: 'mcp.example.com', port: MCP_LOOPBACK_PORTS[0] })
    expect(open).toHaveBeenCalledOnce()
    // The state of the session, not a PKCE verifier: the verifier never leaves the backend.
    expect(api.mcpConnections.completeLoginSession).toHaveBeenCalledWith('session-1', {
      code: 'the-code',
      state: 'state-from-backend',
      iss: ISSUER,
    })
    expect(await pages[0]).toContain('MCP server connected')
    expect(ctx.style.shortSuccess).toHaveBeenCalledWith(`Connected "mcp.example.com" (${SERVER_URL}).`)
    expect(ctx.logged.join('\n')).toContain('oauth: { connection: \'mcp.example.com\' }')
  })

  it('is already listening when the browser comes back before open() returns', async () => {
    process.env.CHECKLY_CLI_MODE = 'interactive'
    startSession()
    // A consent that redirects at once: the callback reaches the loopback while open() is still running.
    vi.mocked(open).mockImplementation(async url => {
      browse(url)
      await new Promise(resolve => setTimeout(resolve, 200))
      return undefined as any
    })
    const ctx = context({ timeout: 2 })

    await McpLogin.prototype.run.call(ctx as any)

    expect(process.exitCode).toBeUndefined()
    expect(api.mcpConnections.completeLoginSession).toHaveBeenCalledOnce()
    expect(await pages[0]).toContain('MCP server connected')
  })

  it('prints the URL instead of opening a browser without a terminal', async () => {
    startSession()
    const ctx = context({ output: 'json' })
    // The person (here: the test) opens the URL the command printed.
    ctx.logToStderr.mockImplementation((message?: string) => {
      const url = message?.match(/(http:\/\/127\.0\.0\.1:\d+\/authorize\S*)/)?.[1]
      if (url) {
        // eslint-disable-next-line no-control-regex
        browse(url.replace(/\u001b\[[0-9;]*m/g, ''))
      }
    })

    await McpLogin.prototype.run.call(ctx as any)

    expect(open).not.toHaveBeenCalled()
    expect(process.exitCode).toBeUndefined()
    expect(JSON.parse(ctx.logged[0])).toEqual({
      connection,
      snippet: expect.stringContaining('oauth: { connection: \'mcp.example.com\' }'),
    })
  })

  it('reconnects an existing connection of the same name', async () => {
    process.env.CHECKLY_CLI_MODE = 'interactive'
    vi.mocked(api.mcpConnections.get).mockResolvedValue({ data: { ...connection, name: 'docs-prod' } } as any)
    startSession()

    await McpLogin.prototype.run.call(context({ name: 'docs-prod', scopes: 'read write' }) as any)

    expect(api.mcpConnections.get).toHaveBeenCalledWith('docs-prod')
    expect(vi.mocked(api.mcpConnections.startLoginSession).mock.calls[0][0]).toMatchObject({
      name: 'docs-prod',
      scopes: 'read write',
      connectionId: connection.id,
    })
  })

  it('shows a failed completion in the browser and in the terminal', async () => {
    process.env.CHECKLY_CLI_MODE = 'interactive'
    startSession()
    vi.mocked(api.mcpConnections.completeLoginSession).mockRejectedValue(new ValidationError({
      statusCode: 400,
      error: 'Bad Request',
      errorCode: 'MCP_OAUTH_ISS_MISMATCH',
      message: 'The authorization response came from another issuer.',
    }))
    const ctx = context()

    await McpLogin.prototype.run.call(ctx as any)

    expect(process.exitCode).toBe(1)
    expect(await pages[0]).toContain('MCP server not connected')
    expect(ctx.style.longError).toHaveBeenCalledWith(
      `Connecting ${SERVER_URL} failed.`,
      expect.objectContaining({ message: 'The authorization response came from another issuer.' }),
      { code: 'MCP_OAUTH_ISS_MISMATCH' },
    )
  })

  it('times out when nobody approves', async () => {
    startSession()
    const ctx = context({ timeout: 1 })

    await McpLogin.prototype.run.call(ctx as any)

    expect(process.exitCode).toBe(1)
    expect(api.mcpConnections.completeLoginSession).not.toHaveBeenCalled()
    expect(ctx.style.longError).toHaveBeenCalledWith(
      'The MCP server was not connected.',
      expect.stringContaining('not completed in the browser in time'),
      expect.objectContaining({ code: 'timeout' }),
    )
  })

  it('refuses an invalid URL or name before starting a session', async () => {
    const badUrl = context({}, 'not a url')
    await McpLogin.prototype.run.call(badUrl as any)
    expect(process.exitCode).toBe(2)
    expect(badUrl.style.shortError).toHaveBeenCalledWith(expect.stringContaining('is not a URL'))

    const badName = context({ name: '-nope' })
    await McpLogin.prototype.run.call(badName as any)
    expect(process.exitCode).toBe(2)
    expect(api.mcpConnections.startLoginSession).not.toHaveBeenCalled()
  })
})
