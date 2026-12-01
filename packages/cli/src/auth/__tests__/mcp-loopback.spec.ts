import * as http from 'node:http'
import * as net from 'node:net'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it } from 'vitest'

import { McpLoopback, McpLoopbackError } from '../mcp-loopback.js'

/** Ports the OS hands out, so the tests never collide with a real `checkly mcp login`. */
async function freePorts (count: number): Promise<number[]> {
  const servers = await Promise.all(Array.from({ length: count }, () => new Promise<http.Server>(resolve => {
    const server = http.createServer().listen(0, '127.0.0.1', () => resolve(server))
  })))
  const ports = servers.map(server => (server.address() as AddressInfo).port)
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))))
  return ports
}

async function get (port: number, path: string) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`)
  return { status: response.status, body: await response.text() }
}

describe('McpLoopback', () => {
  const open: Array<McpLoopback | http.Server> = []

  afterEach(() => {
    for (const item of open.splice(0)) {
      item.close()
    }
  })

  it('listens on the next port when one is busy, and fails when all are', async () => {
    const [busy, free] = await freePorts(2)
    const blocker = http.createServer()
    await new Promise<void>(resolve => blocker.listen(busy, '127.0.0.1', resolve))
    open.push(blocker)

    const loopback = await McpLoopback.listen([busy, free])
    open.push(loopback)
    expect(loopback.port).toBe(free)

    await expect(McpLoopback.listen([busy, free])).rejects.toMatchObject({ reason: 'ports_busy' })
  })

  it('takes the code and iss of its own state only, and answers the browser once the login is finished', async () => {
    const [port] = await freePorts(1)
    const loopback = await McpLoopback.listen([port])
    open.push(loopback)

    const waiting = loopback.waitForAuthorization('the-state', { timeoutMs: 5000 })

    expect((await get(port, '/other?code=c&state=the-state')).status).toBe(404)
    const foreign = await get(port, '/callback?code=c&state=another-state')
    expect(foreign.status).toBe(400)
    expect(foreign.body).toContain('does not belong to the running')

    const browser = get(port, '/callback?code=the-code&state=the-state&iss=https%3A%2F%2Fauth.example.com')
    const authorization = await waiting
    expect(authorization).toMatchObject({ code: 'the-code', iss: 'https://auth.example.com' })

    authorization.finish({ ok: true, message: 'Checkly connected "<b>x</b>".' })
    const page = await browser
    expect(page.status).toBe(200)
    expect(page.body).toContain('MCP server connected')
    expect(page.body).toContain('&#60;b&#62;x&#60;/b&#62;')
  })

  it('answers a request target that is not a URL with 400 and keeps waiting', async () => {
    const [port] = await freePorts(1)
    const loopback = await McpLoopback.listen([port])
    open.push(loopback)
    const waiting = loopback.waitForAuthorization('s', { timeoutMs: 5000 })

    // fetch() normalizes the target, so the raw request goes over a socket.
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write('GET //%5B HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
      })
      let data = ''
      socket.on('data', chunk => {
        data += chunk
      })
      socket.on('end', () => resolve(data))
      socket.on('error', reject)
    })
    expect(reply).toMatch(/^HTTP\/1\.1 400/)

    const browser = get(port, '/callback?code=c&state=s')
    const authorization = await waiting
    expect(authorization.code).toBe('c')
    authorization.finish({ ok: true, message: 'done' })
    expect((await browser).status).toBe(200)
  })

  it('rejects when the authorization is denied', async () => {
    const [port] = await freePorts(1)
    const loopback = await McpLoopback.listen([port])
    open.push(loopback)

    const waiting = loopback.waitForAuthorization('s', { timeoutMs: 5000 })
    const settled = waiting.catch(err => err)
    const page = await get(port, '/callback?error=access_denied&state=s')
    expect(page.body).toContain('not authorized')
    const error = await settled
    expect(error).toBeInstanceOf(McpLoopbackError)
    expect(error).toMatchObject({ reason: 'denied', message: 'The authorization was denied in the browser.' })
  })

  it('strips control characters from an error the authorization server sends', async () => {
    const [port] = await freePorts(1)
    const loopback = await McpLoopback.listen([port])
    open.push(loopback)

    const settled = loopback.waitForAuthorization('s', { timeoutMs: 5000 }).catch(err => err)
    await get(port, `/callback?state=s&error=server_error&error_description=${encodeURIComponent('bad\u001b[31m red')}`)
    expect((await settled).message).toBe('The authorization server answered with an error: server_error (bad[31m red)')
  })

  it('rejects on timeout and on cancel', async () => {
    const [port] = await freePorts(1)
    const loopback = await McpLoopback.listen([port])
    open.push(loopback)

    await expect(loopback.waitForAuthorization('s', { timeoutMs: 20 })).rejects.toMatchObject({ reason: 'timeout' })

    const controller = new AbortController()
    const waiting = loopback.waitForAuthorization('s', { timeoutMs: 5000, signal: controller.signal })
    controller.abort()
    await expect(waiting).rejects.toMatchObject({ reason: 'cancelled' })
  })
})
