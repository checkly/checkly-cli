import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../rest/api', () => ({
  validateAuthentication: vi.fn(),
}))
vi.mock('../../services/config', () => ({
  default: { hasValidCredentials: vi.fn(), getCredentialSource: vi.fn(), pinEnvironment: vi.fn() },
}))
vi.mock('../../helpers/cli-mode', async importOriginal => ({
  ...await importOriginal<typeof import('../../helpers/cli-mode.js')>(),
  detectCliMode: vi.fn(),
}))
vi.mock('../login', () => ({ default: vi.fn() }))

import * as api from '../../rest/api.js'
import { NotFoundError } from '../../rest/errors.js'
import config from '../../services/config.js'
import { detectCliMode } from '../../helpers/cli-mode.js'
import Login from '../login.js'
import { BaseCommand } from '../baseCommand.js'
import { AuthCommand } from '../authCommand.js'

class Probe extends AuthCommand {
  async run (): Promise<void> {}

  get didLogInInline (): boolean {
    return this.loggedInInline
  }
}

const mockConfig = {
  version: '1.0.0',
  runHook: vi.fn().mockResolvedValue({ successes: [], failures: [] }),
} as any

const loginInstance = { login: vi.fn() }

function createCommand () {
  const cmd = new Probe([], mockConfig)
  cmd.log = vi.fn() as any
  cmd.logToStderr = vi.fn() as any
  cmd.exit = vi.fn((code: number) => {
    throw new Error(`EXIT_${code}`)
  }) as any
  return cmd
}

let baseInitSpy: ReturnType<typeof vi.spyOn>
const originalIsTTY = { stdin: process.stdin.isTTY, stderr: process.stderr.isTTY }

function setTTY (isTTY: boolean) {
  process.stdin.isTTY = isTTY
  process.stderr.isTTY = isTTY
}

beforeEach(() => {
  vi.clearAllMocks()
  delete process.env.CHECKLY_SKIP_AUTH
  baseInitSpy = vi.spyOn(BaseCommand.prototype, 'init').mockResolvedValue(undefined)
  vi.mocked(Login).mockImplementation(function () {
    return loginInstance as any
  })
  loginInstance.login.mockResolvedValue(true)
  vi.mocked(api.validateAuthentication).mockResolvedValue({ id: 'acc-1', name: 'Acme', features: [] } as any)
  vi.mocked(config.hasValidCredentials).mockReturnValue(false)
  vi.mocked(config.getCredentialSource).mockReturnValue('login')
  setTTY(true)
})

afterEach(() => {
  baseInitSpy.mockRestore()
  process.stdin.isTTY = originalIsTTY.stdin
  process.stderr.isTTY = originalIsTTY.stderr
})

describe('AuthCommand.init without stored credentials', () => {
  it('starts the login flow inline in agent mode and then validates authentication', async () => {
    vi.mocked(detectCliMode).mockReturnValue('agent')
    const cmd = createCommand()

    await cmd.init()

    expect(Login).toHaveBeenCalledWith([], mockConfig)
    // Inline: login writes to stderr, keeping the command's stdout machine-readable.
    expect(loginInstance.login).toHaveBeenCalledWith({ inline: true })
    expect(api.validateAuthentication).toHaveBeenCalledTimes(1)
    expect(cmd.log).not.toHaveBeenCalled()
    expect(cmd.logToStderr).not.toHaveBeenCalled()
    expect(cmd.account).toMatchObject({ id: 'acc-1' })
    expect(cmd.didLogInInline).toBe(true)
  })

  it('tells a human what is happening and starts the login flow in interactive mode', async () => {
    vi.mocked(detectCliMode).mockReturnValue('interactive')
    const cmd = createCommand()

    await cmd.init()

    expect(loginInstance.login).toHaveBeenCalledWith({ inline: true })
    expect(cmd.log).not.toHaveBeenCalled()
    expect(vi.mocked(cmd.logToStderr).mock.calls.join('\n')).toMatch(/log in/i)
    expect(api.validateAuthentication).toHaveBeenCalledTimes(1)
  })

  it('does not start a login flow in CI and leaves the existing error to authentication', async () => {
    vi.mocked(detectCliMode).mockReturnValue('ci')
    vi.mocked(api.validateAuthentication).mockRejectedValue(new Error('Run `npx checkly login` or set `CHECKLY_API_KEY`'))
    const cmd = createCommand()

    await expect(cmd.init()).rejects.toThrow('CHECKLY_API_KEY')
    expect(loginInstance.login).not.toHaveBeenCalled()
  })

  it('does not start a login flow in interactive mode without a terminal', async () => {
    vi.mocked(detectCliMode).mockReturnValue('interactive')
    setTTY(false)
    vi.mocked(api.validateAuthentication).mockRejectedValue(new Error('Run `npx checkly login` or set `CHECKLY_API_KEY`'))
    const cmd = createCommand()

    await expect(cmd.init()).rejects.toThrow('CHECKLY_API_KEY')
    expect(loginInstance.login).not.toHaveBeenCalled()
    expect(cmd.log).not.toHaveBeenCalled()
    expect(cmd.logToStderr).not.toHaveBeenCalled()
  })

  it('starts the login flow in agent mode without a terminal', async () => {
    vi.mocked(detectCliMode).mockReturnValue('agent')
    setTTY(false)
    const cmd = createCommand()

    await cmd.init()

    expect(loginInstance.login).toHaveBeenCalledTimes(1)
  })

  it('starts the login when only CHECKLY_ACCOUNT_ID is set, which picks an account for it', async () => {
    vi.mocked(detectCliMode).mockReturnValue('agent')
    vi.mocked(config.getCredentialSource).mockReturnValue('account_override')
    const cmd = createCommand()

    await cmd.init()

    expect(loginInstance.login).toHaveBeenCalledTimes(1)
    expect(api.validateAuthentication).toHaveBeenCalledTimes(1)
  })

  it('does not start a login in CI when only CHECKLY_ACCOUNT_ID is set, leaving the error to authentication', async () => {
    vi.mocked(detectCliMode).mockReturnValue('ci')
    vi.mocked(config.getCredentialSource).mockReturnValue('account_override')
    vi.mocked(api.validateAuthentication).mockRejectedValue(
      new Error('`CHECKLY_ACCOUNT_ID` is set, but there is no `checkly login` session to use it with.'))
    const cmd = createCommand()

    await expect(cmd.init()).rejects.toThrow('no `checkly login` session')
    expect(loginInstance.login).not.toHaveBeenCalled()
  })

  it('leaves incomplete API key credentials to authentication instead of logging in', async () => {
    vi.mocked(detectCliMode).mockReturnValue('agent')
    vi.mocked(config.getCredentialSource).mockReturnValue('environment')
    vi.mocked(api.validateAuthentication).mockRejectedValue(new Error('`CHECKLY_ACCOUNT_ID` is not set.'))
    const cmd = createCommand()

    await expect(cmd.init()).rejects.toThrow('CHECKLY_ACCOUNT_ID')
    expect(loginInstance.login).not.toHaveBeenCalled()
    expect(cmd.logToStderr).not.toHaveBeenCalled()
  })

  it('exits 1 when the inline login does not complete', async () => {
    vi.mocked(detectCliMode).mockReturnValue('agent')
    loginInstance.login.mockResolvedValue(false)
    const cmd = createCommand()

    await expect(cmd.init()).rejects.toThrow('EXIT_1')
    expect(api.validateAuthentication).not.toHaveBeenCalled()
  })
})

describe('AuthCommand.init with credentials', () => {
  it('skips the login flow when credentials are stored', async () => {
    vi.mocked(detectCliMode).mockReturnValue('agent')
    vi.mocked(config.hasValidCredentials).mockReturnValue(true)
    const cmd = createCommand()

    await cmd.init()

    expect(loginInstance.login).not.toHaveBeenCalled()
    expect(api.validateAuthentication).toHaveBeenCalledTimes(1)
    expect(cmd.didLogInInline).toBe(false)
  })

  it('skips the login flow when CHECKLY_SKIP_AUTH is set', async () => {
    vi.mocked(detectCliMode).mockReturnValue('agent')
    process.env.CHECKLY_SKIP_AUTH = '1'
    const cmd = createCommand()

    await cmd.init()

    expect(loginInstance.login).not.toHaveBeenCalled()
  })
})

describe('AuthCommand inline login for a known command', () => {
  class TestSessionsGetProbe extends Probe {
    static id = 'test-sessions:get'
  }

  it('passes its own command line, for the agent to run again', async () => {
    vi.mocked(detectCliMode).mockReturnValue('agent')
    const cmd = new TestSessionsGetProbe(['ts-1', '--output', 'json', '--name', 'a b'], mockConfig)
    cmd.logToStderr = vi.fn() as any

    await cmd.init()

    expect(loginInstance.login).toHaveBeenCalledWith({
      inline: true,
      command: `npx checkly test-sessions get ts-1 --output json --name 'a b'`,
    })
  })
})

describe('AuthCommand.notFoundHint', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('names the account that was searched and how to search another', async () => {
    vi.mocked(config.hasValidCredentials).mockReturnValue(true)
    const cmd = createCommand()
    await cmd.init()

    expect(cmd.notFoundHint()).toBe('Searched account "Acme" (acc-1). If it belongs to another of your accounts, '
      + 'run the command again with `CHECKLY_ACCOUNT_ID=<id>` set; `npx checkly whoami` lists them.')
  })

  it('suggests nothing for credentials from the environment, whose key belongs to one account', async () => {
    vi.mocked(config.getCredentialSource).mockReturnValue('environment')
    vi.mocked(config.hasValidCredentials).mockReturnValue(true)
    const cmd = createCommand()
    await cmd.init()

    expect(cmd.notFoundHint()).toBeUndefined()
  })

  it('suggests nothing before an account is known', () => {
    expect(createCommand().notFoundHint()).toBeUndefined()
  })

  it('reports the searched account as data, for JSON output', async () => {
    vi.mocked(config.hasValidCredentials).mockReturnValue(true)
    const cmd = createCommand()
    await cmd.init()

    expect(cmd.searchedAccount()).toEqual({ id: 'acc-1', name: 'Acme' })
  })
})

describe('AuthCommand.catch', () => {
  const notFound = () => new NotFoundError({ statusCode: 404, error: 'Not Found', message: 'No such test session.' })

  // Most commands leave a not-found error to catch(), which oclif then prints.
  it('adds the hint to a not-found error a command did not handle itself', async () => {
    vi.mocked(config.hasValidCredentials).mockReturnValue(true)
    const cmd = createCommand()
    await cmd.init()

    await expect((cmd as any).catch(notFound())).rejects.toThrow(
      'No such test session. Searched account "Acme" (acc-1). If it belongs to another of your accounts')
  })

  it('leaves the error alone for API key credentials', async () => {
    vi.mocked(config.getCredentialSource).mockReturnValue('environment')
    vi.mocked(config.hasValidCredentials).mockReturnValue(true)
    const cmd = createCommand()
    await cmd.init()

    const error = notFound()
    await expect((cmd as any).catch(error)).rejects.toBe(error)
    expect(error.message).toBe('No such test session.')
  })

  it('leaves other errors alone', async () => {
    vi.mocked(config.hasValidCredentials).mockReturnValue(true)
    const cmd = createCommand()
    await cmd.init()

    await expect((cmd as any).catch(new Error('Boom'))).rejects.toThrow(/^Boom$/)
  })
})

describe('AuthCommand.init credential pinning', () => {
  it('pins the credential variables once authentication has passed', async () => {
    vi.mocked(config.hasValidCredentials).mockReturnValue(true)
    vi.mocked(api.validateAuthentication).mockImplementationOnce(() => {
      expect(config.pinEnvironment).not.toHaveBeenCalled()
      return Promise.resolve({ id: 'acc-1', name: 'Acme', features: [] } as any)
    })

    await createCommand().init()
    expect(config.pinEnvironment).toHaveBeenCalledTimes(1)
  })

  it('pins nothing when authentication fails', async () => {
    vi.mocked(config.hasValidCredentials).mockReturnValue(true)
    vi.mocked(api.validateAuthentication).mockRejectedValueOnce(new Error('Authentication failed'))

    await expect(createCommand().init()).rejects.toThrow('Authentication failed')
    expect(config.pinEnvironment).not.toHaveBeenCalled()
  })
})
