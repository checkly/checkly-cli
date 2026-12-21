import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('open', () => ({ default: vi.fn() }))
vi.mock('@oclif/core', async importOriginal => {
  const actual = await importOriginal<typeof import('@oclif/core')>()
  return { ...actual, ux: { ...actual.ux, action: { start: vi.fn(), stop: vi.fn(), status: undefined } } }
})
vi.mock('prompts', () => ({ default: vi.fn() }))
vi.mock('../../helpers/cli-mode', async importOriginal => ({
  ...await importOriginal<typeof import('../../helpers/cli-mode.js')>(),
  detectCliMode: vi.fn(),
}))
vi.mock('../../rest/api', () => ({
  accounts: { getAll: vi.fn(), get: vi.fn() },
  user: { get: vi.fn() },
  validateAuthentication: vi.fn(),
}))
vi.mock('../../services/config', () => {
  const data = {
    store: {} as Record<string, unknown>,
    set: vi.fn((key: string, value: unknown) => {
      data.store = { ...data.store, [key]: value }
    }),
    get: vi.fn(),
    delete: vi.fn((key: string) => {
      data.store = Object.fromEntries(Object.entries(data.store).filter(([k]) => k !== key))
    }),
  }
  // `hasEnvVarsConfigured` and `accountOverride` are knobs of this mock: API
  // key credentials, or a `CHECKLY_ACCOUNT_ID` alone. Without the override the
  // stored login is what the configured account and credentials describe.
  const config = {
    hasEnvVarsConfigured: vi.fn(),
    accountOverride: vi.fn((): string | undefined => undefined),
    hasValidCredentials: vi.fn(),
    getApiKey: vi.fn(),
    getAccountId: vi.fn(),
    getStoredAccountId: vi.fn((): string => config.accountOverride() ? data.store.accountId as string ?? '' : config.getAccountId()),
    getStoredAccount: vi.fn(() => data.store.accountId
      ? { id: data.store.accountId as string, name: (data.store.accountName ?? data.store.accountId) as string }
      : undefined),
    hasStoredLogin: vi.fn((): boolean => config.accountOverride()
      ? Boolean(config.getApiKey()) && Boolean(data.store.accountId)
      : config.hasValidCredentials()),
    getCredentialSource: vi.fn(() => config.hasEnvVarsConfigured()
      ? 'environment'
      : config.accountOverride() ? 'account_override' : 'login'),
    getAuthUrl: vi.fn(() => 'https://auth.checklyhq.com'),
    auth: { set: vi.fn(), delete: vi.fn(), get: vi.fn() },
    data,
  }
  return { default: config }
})
vi.mock('../../auth/device-flow', async importOriginal => {
  const actual = await importOriginal<typeof import('../../auth/device-flow.js')>()
  return {
    ...actual,
    DeviceFlow: vi.fn(),
  }
})
vi.mock('../../auth/api-key', () => ({ credentialsFromTokens: vi.fn() }))
vi.mock('../../auth/index', () => ({ AuthContext: vi.fn() }))
vi.mock('../../services/check-parser/package-files/package-manager', () => ({ detectPackageManager: vi.fn() }))
vi.mock('../../services/checkly-config-loader', () => ({ getChecklyConfigFile: vi.fn() }))
vi.mock('../../services/error-reporting/report', async importOriginal => ({
  ...await importOriginal<typeof import('../../services/error-reporting/report.js')>(),
  noteCliError: vi.fn(),
}))

import open from 'open'
import { ux } from '@oclif/core'
import prompts from 'prompts'
import { detectCliMode } from '../../helpers/cli-mode.js'
import * as api from '../../rest/api.js'
import config from '../../services/config.js'
import { DeviceFlow, DeviceFlowError, DeviceFlowNotAllowedError } from '../../auth/device-flow.js'
import { credentialsFromTokens } from '../../auth/api-key.js'
import { AuthContext } from '../../auth/index.js'
import {
  ForbiddenError, MissingResponseError, NotFoundError, ProxyConnectionError, ServerError, UnauthorizedError,
} from '../../rest/errors.js'
import { detectPackageManager } from '../../services/check-parser/package-files/package-manager.js'
import { getChecklyConfigFile } from '../../services/checkly-config-loader.js'
import { noteCliError } from '../../services/error-reporting/report.js'
import Login from '../login.js'

const mockConfig = {
  version: '1.0.0',
  runHook: vi.fn().mockResolvedValue({ successes: [], failures: [] }),
} as any

function createCommand (...argv: string[]) {
  const cmd = new Login(argv, mockConfig)
  cmd.log = vi.fn() as any
  cmd.logToStderr = vi.fn() as any
  cmd.warn = vi.fn() as any
  cmd.exit = vi.fn((code: number) => {
    throw new Error(`EXIT_${code}`)
  }) as any
  return cmd
}

const authorization = {
  deviceCode: 'dev-code',
  userCode: 'ABCD-EFGH',
  verificationUri: 'https://auth.checklyhq.com/activate',
  verificationUriComplete: 'https://auth.checklyhq.com/activate?user_code=ABCD-EFGH',
  expiresAt: 0,
  intervalMs: 5_000,
}

const deviceFlow = {
  requestAuthorization: vi.fn(),
  pollForTokens: vi.fn(),
  pollOnce: vi.fn(),
}

/** A code an earlier agent-mode run stored; `approved` decides what the next poll sees. */
function storePendingCode ({ approved, expiresInMs = 600_000 }: { approved: boolean, expiresInMs?: number }) {
  let stored: object | undefined = {
    ...authorization, expiresAt: Date.now() + expiresInMs, authUrl: 'https://auth.checklyhq.com',
  }
  vi.mocked(config.auth.get).mockImplementation((key: string) => key === 'pendingDeviceAuthorization' ? stored : undefined)
  vi.mocked(config.auth.delete).mockImplementation((key: string) => {
    if (key === 'pendingDeviceAuthorization') {
      stored = undefined
    }
  })
  deviceFlow.pollOnce.mockResolvedValue(approved ? { tokens: { accessToken: 'at', idToken: 'idt' } } : {})
}

const unauthorized = () => new UnauthorizedError({ statusCode: 401, error: 'Unauthorized', message: 'Unauthorized' } as any)
const unauthorizedLike = () => new ForbiddenError({ statusCode: 403, error: 'Forbidden', message: 'Forbidden' } as any)
const unavailable = () => new ServerError({ statusCode: 503, error: 'Service Unavailable', message: 'Service Unavailable' } as any)
const unreachable = () => new MissingResponseError({ cause: new Error('connect ECONNREFUSED') })

const authContext = {
  authenticationUrl: 'https://auth.checklyhq.com/authorize?client_id=x',
  getAuth0Credentials: vi.fn(),
}

function loggedLines (cmd: Login): string[] {
  return vi.mocked(cmd.log).mock.calls.map(([msg]) => String(msg ?? ''))
}

/**
 * stdout and stderr lines in the order they were written: what a person sees
 * on the terminal. Notices, instructions, and hints go to stderr; results to
 * stdout.
 */
function terminalLines (cmd: Login): string[] {
  const calls = [vi.mocked(cmd.log).mock, vi.mocked(cmd.logToStderr).mock].flatMap(({ calls, invocationCallOrder }) =>
    calls.map(([msg], index) => ({ order: invocationCallOrder[index], line: String(msg ?? '') })))
  return calls.sort((a, b) => a.order - b.order).map(({ line }) => line)
}

function jsonLines (cmd: Login): any[] {
  return loggedLines(cmd).map(line => JSON.parse(line))
}

const originalStdinIsTTY = process.stdin.isTTY

const originalStdoutIsTTY = process.stdout.isTTY
const originalStderrIsTTY = process.stderr.isTTY
let platformSpy: { mockRestore: () => void } | undefined

afterEach(() => {
  process.stdin.isTTY = originalStdinIsTTY
  process.stdout.isTTY = originalStdoutIsTTY
  process.stderr.isTTY = originalStderrIsTTY
  delete process.env.CHECKLY_CLI_MODE
  vi.unstubAllEnvs()
  platformSpy?.mockRestore()
  platformSpy = undefined
})

beforeEach(() => {
  vi.clearAllMocks()
  process.stdin.isTTY = true
  // Plain output by default: a person at a terminal Node does not detect as
  // one (CHECKLY_CLI_MODE=interactive), so no spinner. The spinner tests put
  // a terminal on stderr, where the spinner renders.
  process.stdout.isTTY = false as any
  process.stderr.isTTY = false as any
  process.env.CHECKLY_CLI_MODE = 'interactive'
  // A local desktop session, so an opened browser counts as opened.
  vi.stubEnv('SSH_CONNECTION', '')
  vi.stubEnv('SSH_TTY', '')
  vi.stubEnv('DISPLAY', ':0')
  for (const mock of [
    config.data.get, config.auth.get, config.auth.delete,
    api.user.get, api.accounts.getAll, api.accounts.get, api.validateAuthentication,
    deviceFlow.requestAuthorization, deviceFlow.pollForTokens, deviceFlow.pollOnce, open, prompts,
  ]) {
    vi.mocked(mock).mockReset()
  }
  config.data.store = {} as any
  vi.mocked(DeviceFlow).mockImplementation(function () {
    return deviceFlow as any
  })
  vi.mocked(detectPackageManager).mockResolvedValue({
    execCommand: (args: string[]) => ({ unsafeDisplayCommand: ['pnpm', ...args].join(' ') }),
  } as any)
  vi.mocked(getChecklyConfigFile).mockResolvedValue(undefined)
  vi.mocked(AuthContext).mockImplementation(function () {
    return authContext as any
  })
  deviceFlow.requestAuthorization.mockResolvedValue({ ...authorization, expiresAt: Date.now() + 900_000 })
  deviceFlow.pollForTokens.mockResolvedValue({ accessToken: 'at', idToken: 'idt' })
  vi.mocked(credentialsFromTokens).mockResolvedValue({ name: 'Ada Lovelace', key: 'cak_1' })
  authContext.getAuth0Credentials.mockResolvedValue({ name: 'Ada Lovelace', key: 'cak_pkce' })
  vi.mocked(config.hasEnvVarsConfigured).mockReturnValue(false)
  vi.mocked(config.accountOverride).mockReturnValue(undefined)
  vi.mocked(config.hasValidCredentials).mockReturnValue(false)
  vi.mocked(config.getApiKey).mockReturnValue('')
  vi.mocked(config.getAccountId).mockReturnValue('')
  vi.mocked(api.user.get).mockResolvedValue({ data: { id: 'u1', name: 'Ada Lovelace' } } as any)
  vi.mocked(api.accounts.getAll).mockResolvedValue({ data: [{ id: 'acc-1', name: 'Acme' }] } as any)
  vi.mocked(api.accounts.get).mockResolvedValue({ data: { id: 'acc-1', name: 'Acme' } } as any)
  vi.mocked(api.validateAuthentication).mockResolvedValue({ id: 'acc-1', name: 'Acme' } as any)
  vi.mocked(open).mockResolvedValue({} as any)
  vi.mocked(prompts).mockResolvedValue({})
})

describe('checkly login', () => {
  describe('agent mode', () => {
    beforeEach(() => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
    })

    it('asks to wait for the approval and then to run the command that started the login again', async () => {
      const cmd = createCommand()
      await expect(cmd.login({ inline: true, command: 'npx checkly test-sessions get ts-1' })).resolves.toBe(false)

      const line = JSON.parse(String(vi.mocked(cmd.logToStderr).mock.calls.at(-1)![0]))
      expect(line.reason).toBe('login_required')
      expect(line.next).toEqual([
        { command: 'npx checkly login --wait', when: 'right after relaying the code; returns once the user has approved' },
        { command: 'npx checkly test-sessions get ts-1', when: 'after the login' },
      ])
      // Says why a command that was asked for something else shows a code.
      expect(line.message).toMatch(/^Not logged in to Checkly, so this command needs a login first\. Open /)
      expect(line.message).toContain('run `npx checkly login --wait`')
      expect(line.message).toContain('after which run this command again')
    })

    it('only asks to wait when the command that started the login is not known', async () => {
      const cmd = createCommand()
      await expect(cmd.login({ inline: true })).resolves.toBe(false)

      const line = JSON.parse(String(vi.mocked(cmd.logToStderr).mock.calls.at(-1)![0]))
      expect(line.next).toEqual([{ command: 'npx checkly login --wait', when: 'right after relaying the code; returns once the user has approved' }])
    })

    it('keeps --account-id in the command that waits for the approval', async () => {
      const cmd = createCommand('--account-id', 'acc-2')
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(jsonLines(cmd)[0].next).toEqual([{
        command: 'npx checkly login --wait --account-id acc-2',
        when: 'right after relaying the code; returns once the user has approved',
      }])
    })

    it('shows the code and returns at once, keeping the code for the next run', async () => {
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(prompts).not.toHaveBeenCalled()
      expect(jsonLines(cmd)).toHaveLength(1)
      const [actionRequired] = jsonLines(cmd)
      expect(actionRequired).toMatchObject({
        status: 'action_required',
        reason: 'login_required',
        userActionRequired: true,
        verification_uri: 'https://auth.checklyhq.com/activate',
        verification_uri_complete: 'https://auth.checklyhq.com/activate?user_code=ABCD-EFGH',
        user_code: 'ABCD-EFGH',
        next: [{ command: 'npx checkly login --wait', when: 'right after relaying the code; returns once the user has approved' }],
      })
      expect(actionRequired.message).toContain('ABCD-EFGH')
      expect(actionRequired.message).toContain('Then run `npx checkly login --wait`: it returns once the user has approved.')
      expect(actionRequired.message).toContain('sign up on the same page')
      expect(actionRequired.expires_in).toBeGreaterThan(0)

      // Waiting would hide the code from an agent until the command exits.
      expect(deviceFlow.pollForTokens).not.toHaveBeenCalled()
      expect(config.auth.set).toHaveBeenCalledWith('pendingDeviceAuthorization', expect.objectContaining({
        deviceCode: 'dev-code',
        userCode: 'ABCD-EFGH',
        authUrl: 'https://auth.checklyhq.com',
      }))
      expect(config.auth.set).not.toHaveBeenCalledWith('apiKey', expect.anything())
    })

    it('completes the login on the next run once the user has approved', async () => {
      storePendingCode({ approved: true })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
      expect(jsonLines(cmd)).toEqual([{
        status: 'success',
        reason: 'logged_in',
        message: 'Logged in as Ada Lovelace to account "Acme".',
        user: 'Ada Lovelace',
        accountId: 'acc-1',
        accountName: 'Acme',
        defaultAccount: { id: 'acc-1', name: 'Acme' },
      }])
      expect(config.auth.delete).toHaveBeenCalledWith('pendingDeviceAuthorization')
      expect(config.auth.set).toHaveBeenCalledWith('apiKey', 'cak_1')
      expect(config.data.set).toHaveBeenCalledWith('accountId', 'acc-1')
      expect(config.data.set).toHaveBeenCalledWith('accountName', 'Acme')
      expect(api.validateAuthentication).toHaveBeenCalled()
    })

    it('shows the same code again, without waiting, while the user has not approved', async () => {
      storePendingCode({ approved: false })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
      expect(deviceFlow.pollForTokens).not.toHaveBeenCalled()
      expect(jsonLines(cmd)).toEqual([expect.objectContaining({ status: 'action_required', user_code: 'ABCD-EFGH' })])
      expect(config.auth.delete).not.toHaveBeenCalledWith('pendingDeviceAuthorization')
    })

    it('says when the login server could not be reached, since the user may already have approved', async () => {
      storePendingCode({ approved: false })
      deviceFlow.pollOnce.mockResolvedValue({ failure: 'ECONNRESET' })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      const [line] = jsonLines(cmd)
      expect(line).toMatchObject({ status: 'action_required', user_code: 'ABCD-EFGH' })
      expect(line.message).toContain('The last request to the login server failed (ECONNRESET)')
      expect(config.auth.delete).not.toHaveBeenCalledWith('pendingDeviceAuthorization')
    })

    it.each([
      ['expired', { expiresAt: Date.now() - 1_000, authUrl: 'https://auth.checklyhq.com' }],
      ['issued by another login server', { expiresAt: Date.now() + 600_000, authUrl: 'http://127.0.0.1:4000' }],
    ])('starts with a new code when the stored one is %s', async (_, stored) => {
      vi.mocked(config.auth.get).mockImplementation((key: string) => key === 'pendingDeviceAuthorization'
        ? { ...authorization, ...stored }
        : undefined)
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(deviceFlow.pollOnce).not.toHaveBeenCalled()
      expect(config.auth.delete).toHaveBeenCalledWith('pendingDeviceAuthorization')
      expect(deviceFlow.requestAuthorization).toHaveBeenCalled()
    })

    it('forgets the code and reports the error when the user cancelled it', async () => {
      storePendingCode({ approved: false })
      deviceFlow.pollOnce.mockRejectedValue(new DeviceFlowError('access_denied', 'User did not confirm their request'))
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(config.auth.delete).toHaveBeenCalledWith('pendingDeviceAuthorization')
      expect(jsonLines(cmd)).toEqual([{
        status: 'error', reason: 'access_denied', message: 'The login was cancelled in the browser.',
      }])
    })

    it('keeps the login server\'s message for other denials', async () => {
      storePendingCode({ approved: false })
      deviceFlow.pollOnce.mockRejectedValue(new DeviceFlowError('access_denied', 'Blocked by policy'))
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(jsonLines(cmd)).toEqual([{ status: 'error', reason: 'access_denied', message: 'Blocked by policy' }])
    })

    it('notes an unexpected error it prints, so a CLI bug in it is reported', async () => {
      storePendingCode({ approved: false })
      const bug = new TypeError('Cannot read properties of undefined (reading \'token\')')
      deviceFlow.pollOnce.mockRejectedValue(bug)
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(jsonLines(cmd).at(-1)).toMatchObject({ status: 'error' })
      expect(noteCliError).toHaveBeenCalledWith(bug)
    })

    it('continues with the key another run stored with the same code', async () => {
      storePendingCode({ approved: false })
      deviceFlow.pollOnce.mockRejectedValue(new DeviceFlowError('invalid_grant', 'Invalid or expired device code.'))
      // No key when this run started; the other run stored one meanwhile.
      vi.mocked(config.getApiKey).mockReturnValueOnce('').mockReturnValue('cak_other')
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(api.user.get).toHaveBeenCalled()
      expect(config.auth.set).not.toHaveBeenCalledWith('apiKey', expect.anything())
      expect(jsonLines(cmd)).toEqual([expect.objectContaining({ status: 'success', reason: 'logged_in', accountId: 'acc-1' })])
    })

    it('fails when another run used the code but its key is not accepted', async () => {
      storePendingCode({ approved: false })
      deviceFlow.pollOnce.mockRejectedValue(new DeviceFlowError('invalid_grant', 'Invalid or expired device code.'))
      vi.mocked(config.getApiKey).mockReturnValueOnce('').mockReturnValue('cak_other')
      vi.mocked(api.user.get).mockRejectedValue(unauthorized())
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(api.accounts.getAll).not.toHaveBeenCalled()
      expect(jsonLines(cmd)).toEqual([{
        status: 'error',
        reason: 'code_used',
        message: 'The login code was already used. Please run the login again.',
      }])
    })

    it('forgets an approved code whose key exchange failed, so the next run starts over', async () => {
      storePendingCode({ approved: true })
      vi.mocked(credentialsFromTokens).mockRejectedValueOnce(unavailable())
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      // The device code is single-use: once its tokens were issued it cannot be collected again.
      expect(config.auth.delete).toHaveBeenCalledWith('pendingDeviceAuthorization')
      expect(jsonLines(cmd)).toEqual([{ status: 'error', reason: 'api_error', message: 'Service Unavailable' }])
    })

    it('opens the browser as a best effort and keeps going when that fails', async () => {
      vi.mocked(open).mockRejectedValueOnce(new Error('no display'))
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(open).toHaveBeenCalledWith('https://auth.checklyhq.com/activate?user_code=ABCD-EFGH')
      expect(jsonLines(cmd)[0].status).toBe('action_required')
    })

    it('selects the account given by --account-id when the user has several', async () => {
      storePendingCode({ approved: true })
      vi.mocked(api.accounts.getAll).mockResolvedValue({
        data: [{ id: 'acc-1', name: 'Acme' }, { id: 'acc-2', name: 'Globex' }],
      } as any)
      const cmd = createCommand('--account-id', 'acc-2')
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(prompts).not.toHaveBeenCalled()
      expect(jsonLines(cmd)[0]).toMatchObject({ accountId: 'acc-2', accountName: 'Globex' })
    })

    it('with several accounts and no --account-id stores the key but asks the agent to select one', async () => {
      storePendingCode({ approved: true })
      vi.mocked(api.accounts.getAll).mockResolvedValue({
        data: [{ id: 'acc-1', name: 'Acme' }, { id: 'acc-2', name: 'Globex' }],
      } as any)
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(config.auth.set).toHaveBeenCalledWith('apiKey', 'cak_1')
      expect(config.data.set).not.toHaveBeenCalled()
      expect(api.validateAuthentication).not.toHaveBeenCalled()

      const [select] = jsonLines(cmd)
      expect(select).toMatchObject({
        status: 'action_required',
        reason: 'select_account',
        // A person has to choose; the agent must not pick an account itself.
        userActionRequired: true,
        user: 'Ada Lovelace',
        choices: [{ id: 'acc-1', name: 'Acme' }, { id: 'acc-2', name: 'Globex' }],
      })
      expect(select).not.toHaveProperty('accounts')
      expect(select.message).not.toContain('original command')
      // Choosing need not change the default: a login key works with all of the user's accounts.
      expect(select.next).toEqual([
        { command: 'npx checkly login --account-id <id>', when: 'to make the account the default' },
        { command: 'CHECKLY_ACCOUNT_ID=<id> npx checkly <command>', when: 'to use the account for this command only' },
      ])
      expect(select.message).toContain('set `CHECKLY_ACCOUNT_ID=<id>` on a command')
      expect(select.message).toContain('run `npx checkly logout` first')
      expect(loggedLines(cmd)).toHaveLength(1)
    })

    it('resumes a login that has a key but no account: selects with --account-id, no new authentication', async () => {
      vi.mocked(config.getApiKey).mockReturnValue('cak_stored')
      vi.mocked(api.accounts.getAll).mockResolvedValue({
        data: [{ id: 'acc-1', name: 'Acme' }, { id: 'acc-2', name: 'Globex' }],
      } as any)
      const cmd = createCommand('--account-id', 'acc-2')
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
      expect(AuthContext).not.toHaveBeenCalled()
      expect(config.auth.set).not.toHaveBeenCalled()
      expect(config.data.set).toHaveBeenCalledWith('accountId', 'acc-2')
      expect(jsonLines(cmd)).toEqual([{
        status: 'success',
        reason: 'logged_in',
        message: 'Logged in as Ada Lovelace to account "Globex".',
        user: 'Ada Lovelace',
        accountId: 'acc-2',
        accountName: 'Globex',
        defaultAccount: { id: 'acc-2', name: 'Globex' },
      }])
    })

    it('resumes and asks again when the key is stored but still no account is chosen', async () => {
      vi.mocked(config.getApiKey).mockReturnValue('cak_stored')
      vi.mocked(api.accounts.getAll).mockResolvedValue({
        data: [{ id: 'acc-1', name: 'Acme' }, { id: 'acc-2', name: 'Globex' }],
      } as any)
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
      const [select] = jsonLines(cmd)
      expect(select).toMatchObject({ status: 'action_required', reason: 'select_account' })
      expect(loggedLines(cmd)).toHaveLength(1)
    })

    it('authenticates again when the stored key of an unfinished login is no longer accepted', async () => {
      vi.mocked(config.getApiKey).mockReturnValue('cak_revoked')
      vi.mocked(api.user.get).mockRejectedValueOnce(unauthorized())
      const cmd = createCommand('--account-id', 'acc-1')
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(config.auth.delete).toHaveBeenCalledWith('apiKey')
      expect(deviceFlow.requestAuthorization).toHaveBeenCalled()
      expect(jsonLines(cmd)).toEqual([expect.objectContaining({ status: 'action_required', reason: 'login_required' })])
    })

    it('reports other errors of the stored key without deleting it', async () => {
      vi.mocked(config.getApiKey).mockReturnValue('cak_stored')
      vi.mocked(api.user.get).mockRejectedValueOnce(unreachable())
      const cmd = createCommand('--account-id', 'acc-1')
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(config.auth.delete).not.toHaveBeenCalled()
      expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
      expect(jsonLines(cmd).at(-1)).toMatchObject({ status: 'error', reason: 'api_error', message: unreachable().message })
    })

    it('fails with a JSON error when --account-id does not match any account', async () => {
      storePendingCode({ approved: true })
      const cmd = createCommand('--account-id', 'nope')
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      const last = jsonLines(cmd).at(-1)
      expect(last).toMatchObject({ status: 'error', reason: 'account_not_found' })
      expect(last.message).toContain('nope')
    })

    it('reports an existing login as JSON without starting a new flow', async () => {
      vi.mocked(config.hasValidCredentials).mockReturnValue(true)
      vi.mocked(config.getAccountId).mockReturnValue('acc-1')
      config.data.store = { accountId: 'acc-1', accountName: 'Acme' } as any
      vi.mocked(config.data.get).mockImplementation((key: string) => ({ accountId: 'acc-1', accountName: 'Acme' })[key])
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
      expect(config.data.set).not.toHaveBeenCalled()
      expect(jsonLines(cmd)).toEqual([{
        status: 'success',
        reason: 'already_logged_in',
        message: 'Already logged in to account "Acme".',
        accountId: 'acc-1',
        accountName: 'Acme',
        defaultAccount: { id: 'acc-1', name: 'Acme' },
      }])
    })

    it('names the account\'s current name when asking whether to replace the login', async () => {
      vi.mocked(detectCliMode).mockReturnValue('interactive')
      vi.mocked(config.hasValidCredentials).mockReturnValue(true)
      vi.mocked(config.getAccountId).mockReturnValue('acc-2')
      vi.mocked(config.data.get).mockImplementation((key: string) => ({ accountId: 'acc-2', accountName: 'Acme' })[key])
      vi.mocked(api.accounts.get).mockResolvedValue({ data: { id: 'acc-2', name: 'Globex' } } as any)
      vi.mocked(prompts).mockResolvedValueOnce({ setNewkey: false })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      const { message } = vi.mocked(prompts).mock.calls[0][0] as any
      expect(message).toContain('"Globex"')
      expect(message).not.toContain('Acme')
    })

    it('reports and stores the account\'s current name when the stored one is stale', async () => {
      vi.mocked(config.hasValidCredentials).mockReturnValue(true)
      vi.mocked(config.getAccountId).mockReturnValue('acc-2')
      vi.mocked(config.data.get).mockImplementation((key: string) => ({ accountId: 'acc-2', accountName: 'Acme' })[key])
      vi.mocked(api.accounts.get).mockResolvedValue({ data: { id: 'acc-2', name: 'Globex' } } as any)
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(config.data.set).toHaveBeenCalledWith('accountName', 'Globex')
      expect(jsonLines(cmd)).toEqual([expect.objectContaining({
        reason: 'already_logged_in', accountId: 'acc-2', accountName: 'Globex',
      })])
    })

    describe('already logged in', () => {
      beforeEach(() => {
        vi.mocked(config.hasValidCredentials).mockReturnValue(true)
        vi.mocked(config.getApiKey).mockReturnValue('cak_stored')
        vi.mocked(config.getAccountId).mockReturnValue('acc-1')
        vi.mocked(config.data.get).mockImplementation((key: string) => ({ accountId: 'acc-1', accountName: 'Acme' })[key])
        config.data.store = { accountId: 'acc-1', accountName: 'Acme' } as any
        vi.mocked(api.accounts.getAll).mockResolvedValue({
          data: [{ id: 'acc-1', name: 'Acme' }, { id: 'acc-2', name: 'Globex' }],
        } as any)
      })

      describe('when the stored login no longer works', () => {
        beforeEach(() => {
          // The stored account comes from the config store, so dropping it is visible to the login.
          vi.mocked(config.getAccountId).mockImplementation(() => (config.data.store as any).accountId ?? '')
          vi.mocked(api.accounts.get).mockRejectedValueOnce(unauthorized())
        })

        it.each([
          ['access to it was removed', new ForbiddenError({ statusCode: 403, error: 'Forbidden', message: 'Forbidden' } as any)],
          ['it was deleted', new NotFoundError({ statusCode: 404, error: 'Not Found', message: 'Not Found' } as any)],
        ])('also drops the account when %s', async (_, error) => {
          vi.mocked(api.accounts.get).mockReset().mockRejectedValueOnce(error)
          const cmd = createCommand()
          await expect(cmd.run()).rejects.toThrow('EXIT_1')

          expect(config.data.delete).toHaveBeenCalledWith('accountId')
          expect(jsonLines(cmd)).toEqual([expect.objectContaining({ reason: 'select_account' })])
        })

        it('tells an interactive user the account is gone and lets them choose another', async () => {
          vi.mocked(detectCliMode).mockReturnValue('interactive')
          vi.mocked(prompts).mockResolvedValueOnce({ selectedAccount: { id: 'acc-2', name: 'Globex' } })
          const cmd = createCommand()
          await expect(cmd.run()).rejects.toThrow('EXIT_0')

          const output = terminalLines(cmd).join('\n')
          expect(output).toContain('Account "Acme" is no longer available with the stored login.')
          expect(output).not.toContain('Continuing the login as')
          expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
          // Only the account picker; no question about logging in to a different account.
          expect(prompts).toHaveBeenCalledTimes(1)
          expect(config.data.set).toHaveBeenCalledWith('accountId', 'acc-2')
        })

        it('logs an interactive user in again without asking about a different account', async () => {
          vi.mocked(detectCliMode).mockReturnValue('interactive')
          vi.mocked(api.user.get).mockRejectedValueOnce(unauthorized())
          const cmd = createCommand('--account-id', 'acc-1')
          await expect(cmd.run()).rejects.toThrow('EXIT_0')

          expect(prompts).not.toHaveBeenCalled()
          expect(terminalLines(cmd).join('\n')).toContain('The stored login is no longer valid')
          expect(deviceFlow.pollForTokens).toHaveBeenCalled()
        })

        it('drops the account and resumes with the still working key instead of claiming success', async () => {
          const cmd = createCommand()
          await expect(cmd.run()).rejects.toThrow('EXIT_1')

          expect(config.data.delete).toHaveBeenCalledWith('accountId')
          expect(config.auth.delete).not.toHaveBeenCalledWith('apiKey')
          expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
          expect(jsonLines(cmd)).toEqual([expect.objectContaining({
            status: 'action_required',
            reason: 'select_account',
            message: expect.stringMatching(/^Account "Acme" is no longer available with the stored login\. /),
          })])
        })

        it('starts a new login when the key itself was revoked', async () => {
          vi.mocked(api.user.get).mockRejectedValueOnce(unauthorized())
          const cmd = createCommand()
          await expect(cmd.run()).rejects.toThrow('EXIT_1')

          expect(config.auth.delete).toHaveBeenCalledWith('apiKey')
          expect(jsonLines(cmd)).toEqual([expect.objectContaining({
            status: 'action_required',
            reason: 'login_required',
            // The agent can tell the user why a working login needs approval again.
            message: expect.stringMatching(/^Account "Acme" is no longer available with the stored login\. Open /),
          })])
        })

        it('in CI says the stored login was removed', async () => {
          vi.mocked(detectCliMode).mockReturnValue('ci')
          vi.mocked(api.user.get).mockRejectedValueOnce(unauthorized())
          const cmd = createCommand()

          await expect(cmd.run()).rejects.toThrow(/no longer valid and was removed.*CHECKLY_API_KEY/s)
        })
      })

      it('reports a server error while checking the stored login without touching it', async () => {
        vi.mocked(api.accounts.get).mockRejectedValueOnce(unavailable())
        const cmd = createCommand()
        await expect(cmd.run()).rejects.toThrow('EXIT_1')

        expect(config.data.delete).not.toHaveBeenCalled()
        expect(jsonLines(cmd)).toEqual([{ status: 'error', reason: 'api_error', message: 'Service Unavailable' }])
      })

      it('switches to the account given by --account-id with the stored key', async () => {
        const cmd = createCommand('--account-id', 'acc-2')
        await expect(cmd.run()).rejects.toThrow('EXIT_0')

        expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
        expect(config.auth.set).not.toHaveBeenCalled()
        expect(config.data.set).toHaveBeenCalledWith('accountId', 'acc-2')
        expect(config.data.set).toHaveBeenCalledWith('accountName', 'Globex')
        expect(jsonLines(cmd)).toEqual([expect.objectContaining({
          status: 'success',
          reason: 'account_switched',
          message: 'Switched to account "Globex".',
          accountId: 'acc-2',
          accountName: 'Globex',
        })])
      })

      it('keeps the current account when --account-id names an unknown one', async () => {
        const cmd = createCommand('--account-id', 'nope')
        await expect(cmd.run()).rejects.toThrow('EXIT_1')

        expect(config.data.set).not.toHaveBeenCalled()
        expect(jsonLines(cmd).at(-1)).toMatchObject({ status: 'error', reason: 'account_not_found' })
        expect(jsonLines(cmd).at(-1).message).toContain('nope')
        // The account may belong to another identity: say how to get there.
        expect(jsonLines(cmd).at(-1).message).toContain('run `npx checkly logout` first')
      })

      it('switches without prompting in interactive mode', async () => {
        vi.mocked(detectCliMode).mockReturnValue('interactive')
        const cmd = createCommand('--account-id', 'acc-2')
        await expect(cmd.run()).rejects.toThrow('EXIT_0')

        expect(prompts).not.toHaveBeenCalled()
        expect(config.data.set).toHaveBeenCalledWith('accountId', 'acc-2')
        expect(loggedLines(cmd).join('\n')).not.toContain('Continuing the login as')
        expect(loggedLines(cmd).join('\n')).toContain('Switched to account')
        expect(loggedLines(cmd).join('\n')).toContain('acc-2')
      })

      it('stays on the current account when the switch cannot be validated', async () => {
        vi.mocked(api.validateAuthentication).mockRejectedValueOnce(unavailable())
        const cmd = createCommand('--account-id', 'acc-2')
        await expect(cmd.run()).rejects.toThrow('EXIT_1')

        expect(config.data.store).toEqual({ accountId: 'acc-1', accountName: 'Acme' })
        expect(jsonLines(cmd).at(-1)).toMatchObject({ status: 'error', reason: 'api_error', message: 'Service Unavailable' })
      })

      it('keeps the stored key and the current account when the key is rejected for the new account', async () => {
        vi.mocked(api.validateAuthentication).mockRejectedValueOnce(
          new Error('Authentication failed with account id "acc-2" and API key "...ored"'))
        const cmd = createCommand('--account-id', 'acc-2')
        await expect(cmd.run()).rejects.toThrow('EXIT_1')

        expect(config.auth.delete).not.toHaveBeenCalled()
        expect(config.data.store).toEqual({ accountId: 'acc-1', accountName: 'Acme' })
        expect(JSON.stringify(jsonLines(cmd))).not.toContain('cak_stored')
      })

      it('authenticates again when switching with a key that is no longer accepted, and says so as a login', async () => {
        vi.mocked(detectCliMode).mockReturnValue('interactive')
        vi.mocked(api.user.get).mockRejectedValueOnce(unauthorized())
        const cmd = createCommand('--account-id', 'acc-2')
        await expect(cmd.run()).rejects.toThrow('EXIT_0')

        const output = terminalLines(cmd).join('\n')
        expect(output).toContain('The stored login is no longer valid')
        expect(output).toContain('Logged in as Ada Lovelace to')
        expect(output).not.toContain('Switched to account')

        expect(config.auth.delete).toHaveBeenCalledWith('apiKey')
        expect(deviceFlow.requestAuthorization).toHaveBeenCalled()
        expect(config.data.set).toHaveBeenCalledWith('accountId', 'acc-2')
      })

      it('reports the existing login when --account-id names the current account', async () => {
        const cmd = createCommand('--account-id', 'acc-1')
        await expect(cmd.run()).rejects.toThrow('EXIT_0')

        expect(api.accounts.getAll).not.toHaveBeenCalled()
        expect(jsonLines(cmd)).toEqual([{
          status: 'success',
          reason: 'already_logged_in',
          message: 'Already logged in to account "Acme".',
          accountId: 'acc-1',
          accountName: 'Acme',
          defaultAccount: { id: 'acc-1', name: 'Acme' },
        }])
      })

      it('switches accounts in CI too, since no browser is needed', async () => {
        vi.mocked(detectCliMode).mockReturnValue('ci')
        const cmd = createCommand('--account-id', 'acc-2')
        await expect(cmd.run()).rejects.toThrow('EXIT_0')

        expect(config.data.set).toHaveBeenCalledWith('accountId', 'acc-2')
      })

      it('in CI says the stored login was removed when its key is rejected, without a device flow', async () => {
        vi.mocked(detectCliMode).mockReturnValue('ci')
        vi.mocked(api.user.get).mockRejectedValueOnce(unauthorized())
        const cmd = createCommand('--account-id', 'acc-2')
        await expect(cmd.run()).rejects.toThrow(/no longer valid.*CHECKLY_API_KEY/s)

        expect(config.auth.delete).toHaveBeenCalledWith('apiKey')
        expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
      })
    })

    it('reports no_accounts when the user has no accounts', async () => {
      storePendingCode({ approved: true })
      vi.mocked(api.accounts.getAll).mockResolvedValue({ data: [] } as any)
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(jsonLines(cmd).at(-1)).toMatchObject({ status: 'error', reason: 'no_accounts' })
    })

    describe('--wait', () => {
      it('waits for the user to approve the stored code and completes the login', async () => {
        storePendingCode({ approved: false })
        const cmd = createCommand('--wait')
        await expect(cmd.run()).rejects.toThrow('EXIT_0')

        expect(deviceFlow.pollForTokens).toHaveBeenCalledWith(expect.objectContaining({ deviceCode: 'dev-code' }))
        expect(deviceFlow.pollOnce).not.toHaveBeenCalled()
        expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
        expect(config.auth.delete).toHaveBeenCalledWith('pendingDeviceAuthorization')
        expect(config.auth.set).toHaveBeenCalledWith('apiKey', 'cak_1')
        // Nothing while waiting: the agent relayed the code already.
        expect(jsonLines(cmd)).toEqual([expect.objectContaining({ status: 'success', reason: 'logged_in' })])
      })

      it('shows a new code at once when none is stored', async () => {
        const cmd = createCommand('--wait')
        await expect(cmd.run()).rejects.toThrow('EXIT_1')

        expect(deviceFlow.pollForTokens).not.toHaveBeenCalled()
        expect(jsonLines(cmd)).toEqual([expect.objectContaining({ reason: 'login_required', user_code: 'ABCD-EFGH' })])
      })

      it('forgets the code and reports the error when it expires while waiting', async () => {
        storePendingCode({ approved: false })
        deviceFlow.pollForTokens.mockRejectedValue(new DeviceFlowError('expired_token', 'The login code expired.'))
        const cmd = createCommand('--wait')
        await expect(cmd.run()).rejects.toThrow('EXIT_1')

        expect(config.auth.get('pendingDeviceAuthorization')).toBeUndefined()
        expect(jsonLines(cmd)).toEqual([{ status: 'error', reason: 'expired_token', message: 'The login code expired.' }])
      })

      it('reports a network_error when the code expires while answers come from something else', async () => {
        storePendingCode({ approved: false })
        deviceFlow.pollForTokens.mockRejectedValue(new DeviceFlowError('network_error', 'The login code expired '
        + 'while the answers to the login server kept coming from something else (HTTP 302).'))
        const cmd = createCommand('--wait')
        await expect(cmd.run()).rejects.toThrow('EXIT_1')

        expect(config.auth.get('pendingDeviceAuthorization')).toBeUndefined()
        const [line] = jsonLines(cmd)
        expect(line).toMatchObject({ status: 'error', reason: 'network_error' })
        expect(line.message).toContain('HTTP 302')
      })

      it('does not forget a newer code another run stored meanwhile', async () => {
        storePendingCode({ approved: false })
        deviceFlow.pollForTokens.mockImplementation(() => {
          // Another run replaced the code that was about to expire.
          vi.mocked(config.auth.get).mockImplementation((key: string) => key === 'pendingDeviceAuthorization'
            ? { ...authorization, deviceCode: 'dev-newer', expiresAt: Date.now() + 600_000, authUrl: 'https://auth.checklyhq.com' }
            : undefined)
          return Promise.reject(new DeviceFlowError('expired_token', 'The login code expired before it was used.'))
        })
        const cmd = createCommand('--wait')
        await expect(cmd.run()).rejects.toThrow('EXIT_1')

        expect(config.auth.delete).not.toHaveBeenCalledWith('pendingDeviceAuthorization')
      })

      it('waits for the key of a run that used the same code and is still exchanging it', async () => {
        storePendingCode({ approved: false })
        deviceFlow.pollForTokens.mockRejectedValue(new DeviceFlowError('invalid_grant', 'Already used'))
        // The other run stores its key a moment later.
        let checks = 0
        vi.mocked(config.getApiKey).mockImplementation(() => ++checks > 2 ? 'cak_parallel' : '')
        const cmd = createCommand('--wait')
        await expect(cmd.run()).rejects.toThrow('EXIT_0')

        expect(credentialsFromTokens).not.toHaveBeenCalled()
        expect(jsonLines(cmd)).toEqual([expect.objectContaining({ status: 'success', reason: 'logged_in' })])
      })

      it('reports a used code once no key turns up in time', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
        try {
          storePendingCode({ approved: false })
          deviceFlow.pollForTokens.mockRejectedValue(new DeviceFlowError('invalid_grant', 'Already used'))
          const cmd = createCommand('--wait')
          const run = expect(cmd.run()).rejects.toThrow('EXIT_1')
          await vi.advanceTimersByTimeAsync(16_000)
          await run

          expect(jsonLines(cmd)).toEqual([expect.objectContaining({ status: 'error', reason: 'code_used' })])
        } finally {
          vi.useRealTimers()
        }
      })

      it('continues with the key a parallel run stored with the same code', async () => {
        storePendingCode({ approved: false })
        deviceFlow.pollForTokens.mockRejectedValue(new DeviceFlowError('invalid_grant', 'Already used'))
        vi.mocked(config.getApiKey).mockReturnValue('cak_parallel')
        const cmd = createCommand('--wait')
        await expect(cmd.run()).rejects.toThrow('EXIT_0')

        expect(credentialsFromTokens).not.toHaveBeenCalled()
        expect(jsonLines(cmd)).toEqual([expect.objectContaining({ status: 'success', reason: 'logged_in' })])
      })
    })

    it('shows the code a parallel run stored meanwhile instead of its own', async () => {
      let reads = 0
      vi.mocked(config.auth.get).mockImplementation((key: string) => {
        if (key !== 'pendingDeviceAuthorization') return undefined
        // Nothing stored when this run starts; another run's code by the time it stores its own.
        return reads++ === 0
          ? undefined
          : { ...authorization, userCode: 'FIRS-TONE', expiresAt: Date.now() + 600_000, authUrl: 'https://auth.checklyhq.com' }
      })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(config.auth.set).not.toHaveBeenCalledWith('pendingDeviceAuthorization', expect.anything())
      expect(jsonLines(cmd)).toEqual([expect.objectContaining({ reason: 'login_required', user_code: 'FIRS-TONE' })])
    })

    it('shows a new code instead of one about to expire', async () => {
      storePendingCode({ approved: false, expiresInMs: 30_000 })
      deviceFlow.requestAuthorization.mockResolvedValueOnce({ ...authorization, userCode: 'NEWC-ODE1', expiresAt: Date.now() + 900_000 })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(deviceFlow.pollOnce).toHaveBeenCalled()
      expect(config.auth.delete).toHaveBeenCalledWith('pendingDeviceAuthorization')
      expect(jsonLines(cmd)).toEqual([expect.objectContaining({ reason: 'login_required', user_code: 'NEWC-ODE1' })])
    })

    it('keeps a code about to expire when the login server could not say whether it was approved', async () => {
      storePendingCode({ approved: false, expiresInMs: 30_000 })
      deviceFlow.pollOnce.mockResolvedValue({ failure: 'HTTP 502' })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
      expect(config.auth.delete).not.toHaveBeenCalledWith('pendingDeviceAuthorization')
      expect(jsonLines(cmd)).toEqual([expect.objectContaining({ reason: 'login_required', user_code: 'ABCD-EFGH' })])
    })

    it('still collects an approval for a code about to expire', async () => {
      storePendingCode({ approved: true, expiresInMs: 30_000 })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
      expect(jsonLines(cmd).at(-1)).toMatchObject({ status: 'success' })
    })

    it('falls back when the device grant was turned off while a code was pending', async () => {
      storePendingCode({ approved: false })
      deviceFlow.pollOnce.mockRejectedValueOnce(new DeviceFlowNotAllowedError('not allowed'))
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(config.auth.delete).toHaveBeenCalledWith('pendingDeviceAuthorization')
      expect(AuthContext).toHaveBeenCalledWith('any')
      expect(jsonLines(cmd)[0]).toMatchObject({ status: 'action_required', reason: 'login_required' })
      expect(jsonLines(cmd).at(-1)).toMatchObject({ status: 'success' })
    })

    it('reports network_error when the login server cannot be reached for a new code', async () => {
      deviceFlow.requestAuthorization.mockRejectedValueOnce(
        new DeviceFlowError('network_error', 'Could not reach the login server (ENOTFOUND).'))
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(jsonLines(cmd).at(-1)).toMatchObject({ status: 'error', reason: 'network_error' })
    })

    it('reports invalid_response when the login server answers unexpectedly', async () => {
      deviceFlow.requestAuthorization.mockRejectedValueOnce(
        new DeviceFlowError('invalid_response', 'The login server returned an unexpected response.'))
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(jsonLines(cmd).at(-1)).toMatchObject({ status: 'error', reason: 'invalid_response' })
    })

    it.each([
      ['a server error', () => unavailable()],
      ['an unreachable API', () => unreachable()],
      ['an unreachable proxy', () => new ProxyConnectionError('http://proxy.test:3128', { cause: new Error('ECONNREFUSED') })],
      ['rejected stored credentials', () => new Error('Authentication failed.', { cause: unauthorized() })],
      ['a rejected account', () => unauthorizedLike()],
    ])('reports %s as api_error', async (_, makeError) => {
      storePendingCode({ approved: true })
      vi.mocked(api.accounts.getAll).mockRejectedValue(makeError())
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(jsonLines(cmd).at(-1)).toMatchObject({ status: 'error', reason: 'api_error' })
    })

    it('prints a JSON error and exits 1 when the login code expired on the server', async () => {
      storePendingCode({ approved: false })
      deviceFlow.pollOnce.mockRejectedValue(new DeviceFlowError('expired_token', 'The login code expired.'))
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(jsonLines(cmd)).toEqual([{ status: 'error', reason: 'expired_token', message: 'The login code expired.' }])
    })

    it('falls back to the browser-callback flow when the device grant is not enabled, still without prompts', async () => {
      deviceFlow.requestAuthorization.mockRejectedValueOnce(new DeviceFlowNotAllowedError('not allowed'))
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(prompts).not.toHaveBeenCalled()
      expect(AuthContext).toHaveBeenCalledWith('any')
      const [actionRequired, success] = jsonLines(cmd)
      expect(actionRequired).toMatchObject({
        status: 'action_required',
        userActionRequired: true,
        verification_uri: 'https://auth.checklyhq.com/authorize?client_id=x',
      })
      expect(actionRequired.user_code).toBeUndefined()
      expect(actionRequired.message).toContain('same machine')
      expect(actionRequired.message).toContain('sign up on the same page')
      expect(success).toMatchObject({ status: 'success', reason: 'logged_in', accountId: 'acc-1' })
      expect(config.auth.set).toHaveBeenCalledWith('apiKey', 'cak_pkce')
    })
  })

  describe('replacing a login', () => {
    it('drops the previous account before storing the new key, so a failure cannot pair them', async () => {
      vi.mocked(detectCliMode).mockReturnValue('interactive')
      vi.mocked(config.hasValidCredentials).mockReturnValue(true)
      vi.mocked(config.getApiKey).mockReturnValue('cak_old')
      vi.mocked(config.getAccountId).mockReturnValue('acc-old')
      vi.mocked(prompts).mockResolvedValueOnce({ setNewkey: true })
      vi.mocked(api.accounts.getAll).mockRejectedValueOnce(new Error('Service Unavailable'))
      const cmd = createCommand()

      await expect(cmd.run()).rejects.toThrow('Service Unavailable')

      expect(config.data.delete).toHaveBeenCalledWith('accountId')
      expect(config.data.delete).toHaveBeenCalledWith('accountName')
      expect(config.auth.set).toHaveBeenCalledWith('apiKey', 'cak_1')
      const deleteOrder = vi.mocked(config.data.delete).mock.invocationCallOrder[0]!
      expect(deleteOrder).toBeLessThan(vi.mocked(config.auth.set).mock.invocationCallOrder[0]!)
    })

    it('does not bring the previous account back when validating the new login fails', async () => {
      vi.mocked(detectCliMode).mockReturnValue('interactive')
      vi.mocked(config.hasValidCredentials).mockReturnValue(true)
      vi.mocked(config.getApiKey).mockReturnValue('cak_old')
      vi.mocked(config.getAccountId).mockReturnValue('acc-old')
      config.data.store = { accountId: 'acc-old', accountName: 'Old' } as any
      vi.mocked(prompts).mockResolvedValueOnce({ setNewkey: true })
      vi.mocked(api.validateAuthentication).mockRejectedValueOnce(new Error('Service Unavailable'))
      const cmd = createCommand()

      await expect(cmd.run()).rejects.toThrow('Service Unavailable')

      expect(config.data.store).toEqual({})
      expect(config.auth.set).toHaveBeenCalledWith('apiKey', 'cak_1')
    })
  })

  describe('interactive mode without a terminal', () => {
    beforeEach(() => {
      vi.mocked(detectCliMode).mockReturnValue('interactive')
      process.stdin.isTTY = false as any
      delete process.env.CHECKLY_CLI_MODE
    })

    it('fails at once instead of waiting for a code nobody sees', async () => {
      const cmd = createCommand()

      await expect(cmd.run())
        .rejects.toThrow(/needs a terminal.*CHECKLY_API_KEY.*CHECKLY_CLI_MODE=interactive.*CHECKLY_CLI_MODE=agent/s)
      expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
    })

    it('still runs when CHECKLY_CLI_MODE=interactive is set explicitly', async () => {
      process.env.CHECKLY_CLI_MODE = 'interactive'
      const cmd = createCommand()

      await expect(cmd.run()).rejects.toThrow('EXIT_0')
      expect(deviceFlow.pollForTokens).toHaveBeenCalled()
    })

    it('says the stored login was removed when its key is rejected', async () => {
      vi.mocked(config.getApiKey).mockReturnValue('cak_revoked')
      vi.mocked(api.user.get).mockRejectedValueOnce(unauthorized())
      const cmd = createCommand()

      await expect(cmd.run()).rejects.toThrow(/no longer valid and was removed.*needs a terminal/s)
    })

    it('still finishes an unfinished login with the stored key, which needs no code', async () => {
      vi.mocked(config.getApiKey).mockReturnValue('cak_stored')
      const cmd = createCommand('--account-id', 'acc-1')

      await expect(cmd.run()).rejects.toThrow('EXIT_0')
      expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
    })
  })

  describe('ci mode', () => {
    it('does not start a login flow and explains how to authenticate', async () => {
      vi.mocked(detectCliMode).mockReturnValue('ci')
      const cmd = createCommand()
      cmd.error = vi.fn((msg: any) => {
        throw new Error(String(msg))
      }) as any

      await expect(cmd.run()).rejects.toThrow(/CHECKLY_API_KEY/)
      expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
      expect(prompts).not.toHaveBeenCalled()
    })

    it('lists the accounts as a plain error when an unfinished login has several and none is given', async () => {
      vi.mocked(detectCliMode).mockReturnValue('ci')
      vi.mocked(config.getApiKey).mockReturnValue('cak_stored')
      vi.mocked(api.accounts.getAll).mockResolvedValue({
        data: [{ id: 'acc-1', name: 'Acme' }, { id: 'acc-2', name: 'Globex' }],
      } as any)
      const cmd = createCommand()

      await expect(cmd.run()).rejects.toThrow(/Acme \(acc-1\), Globex \(acc-2\).*--account-id/s)
      expect(cmd.log).not.toHaveBeenCalled()
    })

    it('finishes an unfinished login with a still valid stored key, since no browser is needed', async () => {
      vi.mocked(detectCliMode).mockReturnValue('ci')
      vi.mocked(config.getApiKey).mockReturnValue('cak_stored')
      const cmd = createCommand('--account-id', 'acc-1')
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
      expect(config.data.set).toHaveBeenCalledWith('accountId', 'acc-1')
    })
  })

  describe('interactive mode', () => {
    beforeEach(() => {
      vi.mocked(detectCliMode).mockReturnValue('interactive')
    })

    it('waits for its own code and forgets one an agent-mode login left behind once it stores a key', async () => {
      storePendingCode({ approved: false })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(deviceFlow.pollOnce).not.toHaveBeenCalled()
      expect(deviceFlow.requestAuthorization).toHaveBeenCalled()
      expect(deviceFlow.pollForTokens).toHaveBeenCalled()

      expect(config.auth.delete).toHaveBeenCalledWith('pendingDeviceAuthorization')
      expect(config.auth.set).toHaveBeenCalledWith('apiKey', 'cak_1')
    })

    it('shows the verification URL and code, opens the browser and skips the login/sign-up menu', async () => {
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(terminalLines(cmd)).toEqual([
        'Visit auth.checklyhq.com/activate and enter ABCD-EFGH',
        '',
        'Waiting for you to finish in the browser…',
        '',
        'Logged in as Ada Lovelace to Acme.',
        '',
        'To create checks for a project, run `pnpm checkly init`.',
      ])
      // Only the result is on stdout; the code, the waiting note, and the hint
      // are for the person following along, on stderr.
      expect(loggedLines(cmd)).toEqual(['Logged in as Ada Lovelace to Acme.'])
      expect(open).toHaveBeenCalledWith('https://auth.checklyhq.com/activate?user_code=ABCD-EFGH')
      // No login/sign-up menu, no "open a browser?" question, single account => no account prompt.
      expect(prompts).not.toHaveBeenCalled()
      expect(config.auth.set).toHaveBeenCalledWith('apiKey', 'cak_1')
    })

    it('reports a login cancelled in the browser as a plain error', async () => {
      deviceFlow.pollForTokens.mockRejectedValueOnce(
        new DeviceFlowError('access_denied', 'User did not confirm their request'))
      const cmd = createCommand()
      const error = await cmd.run().catch(error => error)

      expect(error.message).toBe('The login was cancelled in the browser.')
      expect(error.oclif).toMatchObject({ exit: 1 })
    })

    it('fails with exit 1 when the account prompt is cancelled', async () => {
      vi.mocked(api.accounts.getAll).mockResolvedValue({
        data: [{ id: 'acc-1', name: 'Acme' }, { id: 'acc-2', name: 'Globex' }],
      } as any)
      vi.mocked(prompts).mockImplementationOnce((_question, options) => {
        options!.onCancel!({} as any, {})
        return Promise.resolve({})
      })
      const cmd = createCommand()
      const error = await cmd.run().catch(error => error)

      expect(error.message).toBe('Command cancelled.\n')
      expect(error.oclif).toMatchObject({ exit: 1 })
    })

    it.each([
      ['an expired code', () => deviceFlow.pollForTokens.mockRejectedValueOnce(
        new DeviceFlowError('expired_token', 'The login code expired.')), 'The login code expired.'],
      ['a user without accounts', () => vi.mocked(api.accounts.getAll).mockResolvedValue({ data: [] } as any),
        /has no Checkly accounts/],
      ['an unreachable API', () => vi.mocked(api.accounts.getAll).mockRejectedValue(unreachable()),
        /error connecting to Checkly/],
    ])('reports %s as a plain error', async (_, arrange, message) => {
      arrange()
      const cmd = createCommand()
      const error = await cmd.run().catch(error => error)

      expect(error.message).toMatch(message)
      expect(error.oclif).toMatchObject({ exit: 1 })
    })

    it('says so while waiting when the answers keep coming from something other than the login server', async () => {
      deviceFlow.pollForTokens.mockImplementationOnce((_auth: unknown, { onUnexpectedAnswers }: any) => {
        onUnexpectedAnswers('HTTP 407 that did not come from the login server; check your network or proxy settings')
        return Promise.resolve({ accessToken: 'at', idToken: 'idt' })
      })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(terminalLines(cmd).join('\n')).toContain('Still waiting: the last answer was HTTP 407')
    })

    it('reports any other login server error as a plain error', async () => {
      deviceFlow.pollForTokens.mockRejectedValueOnce(new DeviceFlowError('unauthorized_client', 'Grant type not allowed.'))
      const cmd = createCommand()
      const error = await cmd.run().catch(error => error)

      expect(error.message).toBe('The login server refused the login: Grant type not allowed. (unauthorized_client)')
      expect(error.oclif).toMatchObject({ exit: 1 })
    })

    it('rethrows unexpected errors unchanged', async () => {
      const unexpected = new TypeError('boom')
      deviceFlow.pollForTokens.mockRejectedValueOnce(unexpected)
      const cmd = createCommand()

      await expect(cmd.run()).rejects.toBe(unexpected)
    })

    it.each([
      ['--no-browser is set', () => {}, ['--no-browser']],
      ['opening it fails', () => vi.mocked(open).mockRejectedValueOnce(new Error('no browser')), []],
      ['the session is remote', () => vi.stubEnv('SSH_CONNECTION', '10.0.0.1 22 10.0.0.2 22'), []],
      ['Linux has no desktop', () => {
        vi.stubEnv('DISPLAY', '')
        vi.stubEnv('WAYLAND_DISPLAY', '')
        platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
      }, []],
    ])('shows the pre-filled link when no browser can be assumed opened: %s', async (_, arrange, argv) => {
      arrange()
      const cmd = createCommand(...argv)
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(terminalLines(cmd).slice(0, 3)).toEqual([
        'Visit auth.checklyhq.com/activate and enter ABCD-EFGH',
        'Or open https://auth.checklyhq.com/activate?user_code=ABCD-EFGH',
        '',
      ])
    })

    describe('on a terminal', () => {
      beforeEach(() => {
        process.stderr.isTTY = true
      })

      it('waits behind a spinner and marks it done', async () => {
        const cmd = createCommand()
        await expect(cmd.run()).rejects.toThrow('EXIT_0')

        expect(ux.action.start).toHaveBeenCalledWith('Waiting for you to finish in the browser')
        expect(ux.action.stop).toHaveBeenCalledWith('✅')
        expect(loggedLines(cmd)).not.toContain('Waiting for you to finish in the browser…')
        // The spinner line itself is drawn by oclif (mocked here) between the
        // two empty lines: the one after the code and actionSuccess's own.
        // Only the result is on stdout.
        expect(loggedLines(cmd)).toEqual(['Logged in as Ada Lovelace to Acme.'])
        expect(terminalLines(cmd)).toEqual([
          'Visit auth.checklyhq.com/activate and enter ABCD-EFGH',
          '',
          '',
          'Logged in as Ada Lovelace to Acme.',
          '',
          'To create checks for a project, run `pnpm checkly init`.',
        ])
      })

      it('separates the result from the account prompt with one empty line', async () => {
        vi.mocked(api.accounts.getAll).mockResolvedValue({
          data: [{ id: 'acc-1', name: 'Acme' }, { id: 'acc-2', name: 'Globex' }],
        } as any)
        vi.mocked(prompts).mockResolvedValueOnce({ selectedAccount: { id: 'acc-2', name: 'Globex' } })
        const cmd = createCommand()
        await expect(cmd.run()).rejects.toThrow('EXIT_0')

        const lines = terminalLines(cmd)
        expect(lines[lines.indexOf('Logged in as Ada Lovelace to Globex.') - 1]).toBe('')
      })

      it('keeps a login another command started off the spinner, which writes to stderr', async () => {
        const cmd = createCommand()
        await expect(cmd.login({ inline: true })).resolves.toBe(true)

        expect(ux.action.start).not.toHaveBeenCalled()
        expect(cmd.log).not.toHaveBeenCalled()
      })

      it('shows notes while waiting in the spinner', async () => {
        deviceFlow.pollForTokens.mockImplementationOnce((_auth: unknown, { onUnexpectedAnswers }: any) => {
          onUnexpectedAnswers('HTTP 407 that did not come from the login server')
          return Promise.resolve({ accessToken: 'at', idToken: 'idt' })
        })
        const cmd = createCommand()
        await expect(cmd.run()).rejects.toThrow('EXIT_0')

        expect(ux.action.status).toBe('Still waiting: the last answer was HTTP 407 that did not come from the login server.')
      })

      it('marks the spinner failed when the login fails', async () => {
        deviceFlow.pollForTokens.mockRejectedValueOnce(new DeviceFlowError('expired_token', 'The login code expired.'))
        const cmd = createCommand()
        await expect(cmd.run()).rejects.toThrow('The login code expired.')

        expect(ux.action.stop).toHaveBeenCalledWith('❌')
      })
    })

    it('suggests running the checks in a Checkly project, with its package manager', async () => {
      vi.mocked(getChecklyConfigFile).mockResolvedValue({ checklyConfig: '', fileName: 'checkly.config.ts' })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(terminalLines(cmd).at(-1)).toBe('To run your checks, run `pnpm checkly test`.')
    })

    it('still logs in when the next step cannot be worked out', async () => {
      vi.mocked(detectPackageManager).mockRejectedValueOnce(new Error('EACCES'))
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(loggedLines(cmd).at(-1)).toBe('Logged in as Ada Lovelace to Acme.')
    })

    it('suggests no next step for a login another command started', async () => {
      const cmd = createCommand()
      await expect(cmd.login({ inline: true })).resolves.toBe(true)

      expect(detectPackageManager).not.toHaveBeenCalled()
    })

    it('asks which account to use when there are several', async () => {
      vi.mocked(api.accounts.getAll).mockResolvedValue({
        data: [{ id: 'acc-1', name: 'Acme' }, { id: 'acc-2', name: 'Globex' }],
      } as any)
      vi.mocked(prompts).mockResolvedValueOnce({ selectedAccount: { id: 'acc-2', name: 'Globex' } })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(prompts).toHaveBeenCalledTimes(1)
      expect(config.data.set).toHaveBeenCalledWith('accountId', 'acc-2')
    })

    it('keeps the existing menu-driven flow when the device grant is not enabled', async () => {
      deviceFlow.requestAuthorization.mockRejectedValueOnce(new DeviceFlowNotAllowedError('not allowed'))
      vi.mocked(prompts)
        .mockResolvedValueOnce({ mode: 'signup' })
        .mockResolvedValueOnce({ openUrl: false })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(AuthContext).toHaveBeenCalledWith('signup')
      expect(terminalLines(cmd).join('\n')).toContain('https://auth.checklyhq.com/authorize?client_id=x')
      expect(open).not.toHaveBeenCalled()
      expect(config.auth.set).toHaveBeenCalledWith('apiKey', 'cak_pkce')
    })

    it('prints the URL without offering a browser in the fallback when asked not to open one', async () => {
      deviceFlow.requestAuthorization.mockRejectedValueOnce(new DeviceFlowNotAllowedError('not allowed'))
      vi.mocked(prompts).mockResolvedValueOnce({ mode: 'login' })
      const cmd = createCommand('--no-browser')
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(prompts).toHaveBeenCalledTimes(1)
      expect(terminalLines(cmd).join('\n')).toContain('https://auth.checklyhq.com/authorize?client_id=x')
      expect(open).not.toHaveBeenCalled()
    })

    it('resumes a login that has a key but no account by asking which account to use', async () => {
      vi.mocked(config.getApiKey).mockReturnValue('cak_stored')
      vi.mocked(api.accounts.getAll).mockResolvedValue({
        data: [{ id: 'acc-1', name: 'Acme' }, { id: 'acc-2', name: 'Globex' }],
      } as any)
      vi.mocked(prompts).mockResolvedValueOnce({ selectedAccount: { id: 'acc-1', name: 'Acme' } })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
      expect(prompts).toHaveBeenCalledTimes(1)
      expect(config.data.set).toHaveBeenCalledWith('accountId', 'acc-1')
      expect(terminalLines(cmd).join('\n')).toContain('Continuing the login as')
      expect(terminalLines(cmd).join('\n')).toContain('Run `npx checkly logout` first')
      expect(terminalLines(cmd).join('\n')).toContain('Logged in as Ada Lovelace to')
    })

    it('says so and logs in again when the stored key of an unfinished login is no longer accepted', async () => {
      vi.mocked(config.getApiKey).mockReturnValue('cak_revoked')
      vi.mocked(api.user.get).mockRejectedValueOnce(unauthorized())
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(config.auth.delete).toHaveBeenCalledWith('apiKey')
      expect(deviceFlow.requestAuthorization).toHaveBeenCalled()
      const output = terminalLines(cmd).join('\n')
      expect(output).toContain('The stored login is no longer valid')
      expect(output).not.toContain('Continuing the login as')
    })

    it('lets the user keep the current login', async () => {
      vi.mocked(config.hasValidCredentials).mockReturnValue(true)
      vi.mocked(prompts).mockResolvedValueOnce({ setNewkey: false })
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
    })
  })

  describe('browser opening', () => {
    afterEach(() => {
      delete process.env.CHECKLY_NO_BROWSER
    })

    it('does not open a browser with --no-browser but still shows the URL and code', async () => {
      vi.mocked(detectCliMode).mockReturnValue('interactive')
      const cmd = createCommand('--no-browser')
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(open).not.toHaveBeenCalled()
      expect(terminalLines(cmd).join('\n')).toContain('ABCD-EFGH')
    })

    it('does not open a browser when CHECKLY_NO_BROWSER is set, in agent mode too', async () => {
      process.env.CHECKLY_NO_BROWSER = '1'
      vi.mocked(detectCliMode).mockReturnValue('agent')
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(open).not.toHaveBeenCalled()
      expect(jsonLines(cmd)[0].status).toBe('action_required')
    })

    it.each(['0', 'false', 'no', 'off', ''])('opens the browser when CHECKLY_NO_BROWSER is %j', async value => {
      process.env.CHECKLY_NO_BROWSER = value
      vi.mocked(detectCliMode).mockReturnValue('agent')
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(open).toHaveBeenCalled()
    })
  })

  describe('with CHECKLY_ACCOUNT_ID set but no CHECKLY_API_KEY', () => {
    beforeEach(() => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      vi.mocked(config.accountOverride).mockReturnValue('acc-2')
      vi.mocked(config.getAccountId).mockReturnValue('acc-2')
      vi.mocked(api.accounts.getAll).mockResolvedValue({
        data: [{ id: 'acc-1', name: 'Acme' }, { id: 'acc-2', name: 'Globex' }],
      } as any)
    })

    it('does not refuse to log in: the variable only picks an account', async () => {
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_1')

      expect(jsonLines(cmd)[0]).toMatchObject({ status: 'action_required', reason: 'login_required' })
    })

    it('prints the login as the result and how to store a default as a hint, for a person', async () => {
      vi.mocked(detectCliMode).mockReturnValue('interactive')
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(loggedLines(cmd)).toContain('Logged in as Ada Lovelace. Commands use account "Globex" from '
        + '`CHECKLY_ACCOUNT_ID` while it is set; no default account is stored.')
      expect(loggedLines(cmd).join('\n')).not.toContain('to store a default account')
      expect(vi.mocked(cmd.logToStderr).mock.calls.map(([line]) => line))
        .toContain('Run `npx checkly login --account-id <id>` to store a default account.')
    })

    it('uses that account for the command that started the login, without storing a default', async () => {
      storePendingCode({ approved: true })
      const cmd = createCommand()

      await expect(cmd.login({ inline: true, command: 'npx checkly test' })).resolves.toBe(true)

      expect(config.auth.set).toHaveBeenCalledWith('apiKey', 'cak_1')
      expect(config.data.set).not.toHaveBeenCalledWith('accountId', expect.anything())
      expect(api.validateAuthentication).not.toHaveBeenCalled()
      const line = JSON.parse(String(vi.mocked(cmd.logToStderr).mock.calls.at(-1)![0]))
      expect(line).toEqual({
        status: 'success',
        reason: 'logged_in',
        message: 'Logged in as Ada Lovelace. Commands use account "Globex" from `CHECKLY_ACCOUNT_ID` while it is set; '
          + 'no default account is stored (`npx checkly login --account-id <id>` stores one).',
        user: 'Ada Lovelace',
        accountId: 'acc-2',
        accountName: 'Globex',
        defaultAccount: null,
      })
    })

    describe('logging in again after the stored account became unusable', () => {
      beforeEach(() => {
        vi.mocked(config.getApiKey).mockReturnValue('cak_stored')
        vi.mocked(config.data.get).mockImplementation((key: string) => (config.data.store as any)[key])
      })

      it('says why the previous default is gone and stores none', async () => {
        config.data.store = { accountId: 'acc-3', accountName: 'Initech' } as any
        vi.mocked(api.accounts.get).mockRejectedValueOnce(
          new ForbiddenError({ statusCode: 403, error: 'Forbidden', message: 'Forbidden' } as any))
        const cmd = createCommand()
        await expect(cmd.run()).rejects.toThrow('EXIT_0')

        expect(config.data.store).not.toHaveProperty('accountId')
        const [line] = jsonLines(cmd)
        expect(line).toMatchObject({ status: 'success', accountId: 'acc-2', defaultAccount: null })
        expect(line.message).toBe('Account "Initech" is no longer available with the stored login. Logged in as '
          + 'Ada Lovelace. Commands use account "Globex" from `CHECKLY_ACCOUNT_ID` while it is set; no default account '
          + 'is stored (`npx checkly login --account-id <id>` stores one).')
      })
    })

    it('finishes an explicit login with that account too, instead of asking which one to use', async () => {
      storePendingCode({ approved: true })
      const cmd = createCommand('--wait')
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(config.data.set).not.toHaveBeenCalledWith('accountId', expect.anything())
      expect(jsonLines(cmd)).toEqual([expect.objectContaining({ status: 'success', reason: 'logged_in', accountId: 'acc-2' })])
    })

    it('still stores the default that --account-id names', async () => {
      storePendingCode({ approved: true })
      const cmd = createCommand('--account-id', 'acc-1')
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      expect(config.data.set).toHaveBeenCalledWith('accountId', 'acc-1')
      expect(jsonLines(cmd)[0].message).toContain('`CHECKLY_ACCOUNT_ID` is set to "acc-2"')
    })

    it('names the user\'s accounts when the variable is not one of them', async () => {
      storePendingCode({ approved: true })
      vi.mocked(config.getAccountId).mockReturnValue('acc-typo')
      const cmd = createCommand()

      await expect(cmd.login({ inline: true })).resolves.toBe(false)

      const line = JSON.parse(String(vi.mocked(cmd.logToStderr).mock.calls.at(-1)![0]))
      expect(line).toMatchObject({ status: 'error', reason: 'account_not_found' })
      expect(line.message).toBe('Account "acc-typo" from `CHECKLY_ACCOUNT_ID` is not available with your login. '
        + 'This login works with: Acme (acc-1), Globex (acc-2). '
        + 'Fix `CHECKLY_ACCOUNT_ID` where it is set (the command line, your shell or .env).')
    })

    it('reports the stored login, not the variable, and says the variable takes precedence', async () => {
      vi.mocked(config.getApiKey).mockReturnValue('cak_stored')
      config.data.store = { accountId: 'acc-1', accountName: 'Acme' } as any
      vi.mocked(config.data.get).mockImplementation((key: string) => (config.data.store as any)[key])
      vi.mocked(api.accounts.get).mockResolvedValue({ data: { id: 'acc-1', name: 'Acme' } } as any)
      const cmd = createCommand()
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      // The stored default is checked, not the account in the variable.
      expect(api.accounts.get).toHaveBeenCalledWith('acc-1')
      const [line] = jsonLines(cmd)
      expect(line).toMatchObject({ status: 'success', reason: 'already_logged_in', accountId: 'acc-1' })
      expect(line.message).toContain('`CHECKLY_ACCOUNT_ID` is set to "acc-2"')
    })

    it('changes the stored default with --account-id and warns that the variable still wins', async () => {
      vi.mocked(config.getApiKey).mockReturnValue('cak_stored')
      config.data.store = { accountId: 'acc-1', accountName: 'Acme' } as any
      vi.mocked(api.validateAuthentication).mockResolvedValue({ id: 'acc-2', name: 'Globex' } as any)
      const cmd = createCommand('--account-id', 'acc-2')
      await expect(cmd.run()).rejects.toThrow('EXIT_0')

      // The variable names acc-2 too, but the stored default was acc-1: a switch.
      expect(config.data.set).toHaveBeenCalledWith('accountId', 'acc-2')
      const [line] = jsonLines(cmd)
      expect(line).toMatchObject({ status: 'success', reason: 'account_switched', accountId: 'acc-2' })
      expect(line.message).toContain('`CHECKLY_ACCOUNT_ID` is set to "acc-2"')
    })
  })

  describe('inline login from another command', () => {
    it('writes every line to stderr so the command\'s stdout stays clean', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      const first = createCommand()
      await expect(first.login({ inline: true })).resolves.toBe(false)

      storePendingCode({ approved: true })
      const second = createCommand()
      await expect(second.login({ inline: true })).resolves.toBe(true)

      for (const cmd of [first, second]) {
        expect(cmd.log).not.toHaveBeenCalled()
      }
      const lines = [first, second].flatMap(cmd =>
        vi.mocked(cmd.logToStderr).mock.calls.map(([line]) => JSON.parse(String(line))))
      // Every agent line carries a status, so one field tells them apart.
      expect(lines.map(line => line.status)).toEqual(['action_required', 'success'])
    })

    it('does not open a browser for a login an agent\'s command started on its own', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      const cmd = createCommand()

      await expect(cmd.login({ inline: true })).resolves.toBe(false)

      expect(open).not.toHaveBeenCalled()
      expect(JSON.parse(String(vi.mocked(cmd.logToStderr).mock.calls[0]![0])))
        .toMatchObject({ status: 'action_required', user_code: 'ABCD-EFGH' })
    })

    it('still opens a browser for an interactive inline login', async () => {
      vi.mocked(detectCliMode).mockReturnValue('interactive')
      const cmd = createCommand()

      await expect(cmd.login({ inline: true })).resolves.toBe(true)

      expect(open).toHaveBeenCalledWith('https://auth.checklyhq.com/activate?user_code=ABCD-EFGH')
    })

    it('sends an agent to `checkly login` instead of waiting for the localhost fallback', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      deviceFlow.requestAuthorization.mockRejectedValueOnce(new DeviceFlowNotAllowedError('not allowed'))
      const cmd = createCommand()

      await expect(cmd.login({ inline: true })).resolves.toBe(false)

      expect(AuthContext).not.toHaveBeenCalled()
      expect(open).not.toHaveBeenCalled()
      const line = JSON.parse(String(vi.mocked(cmd.logToStderr).mock.calls.at(-1)![0]))
      expect(line).toMatchObject({
        status: 'action_required',
        reason: 'login_required',
        next: [{ command: 'npx checkly login' }],
      })
      expect(line.verification_uri).toBeUndefined()
    })

    it('asks an agent to run the original command again after choosing an account', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      storePendingCode({ approved: true })
      vi.mocked(api.accounts.getAll).mockResolvedValue({
        data: [{ id: 'acc-1', name: 'Acme' }, { id: 'acc-2', name: 'Globex' }],
      } as any)
      const cmd = createCommand()

      await expect(cmd.login({ inline: true, command: 'npx checkly test-sessions get ts-1' })).resolves.toBe(false)

      const select = JSON.parse(String(vi.mocked(cmd.logToStderr).mock.calls.at(-1)![0]))
      expect(select).toMatchObject({ reason: 'select_account' })
      expect(select.message).toContain('run the original command again')
      expect(select.next[1]).toEqual({
        command: 'CHECKLY_ACCOUNT_ID=<id> npx checkly test-sessions get ts-1',
        when: 'to use the account for this command only',
      })
    })

    it('writes the failure line to stderr as well', async () => {
      vi.mocked(detectCliMode).mockReturnValue('agent')
      storePendingCode({ approved: false })
      deviceFlow.pollOnce.mockRejectedValue(new DeviceFlowError('access_denied', 'User denied'))
      const cmd = createCommand()

      await expect(cmd.login({ inline: true })).resolves.toBe(false)

      expect(cmd.log).not.toHaveBeenCalled()
      const last = JSON.parse(String(vi.mocked(cmd.logToStderr).mock.calls.at(-1)![0]))
      expect(last).toMatchObject({ status: 'error', reason: 'access_denied', message: 'User denied' })
    })

    it('writes the interactive lines to stderr too', async () => {
      vi.mocked(detectCliMode).mockReturnValue('interactive')
      const cmd = createCommand()

      await expect(cmd.login({ inline: true })).resolves.toBe(true)

      expect(cmd.log).not.toHaveBeenCalled()
      expect(vi.mocked(cmd.logToStderr).mock.calls.join('\n')).toContain('ABCD-EFGH')
    })
  })

  it('warns and exits when credentials come from environment variables', async () => {
    vi.mocked(detectCliMode).mockReturnValue('interactive')
    vi.mocked(config.hasEnvVarsConfigured).mockReturnValue(true)
    const cmd = createCommand()
    await expect(cmd.run()).rejects.toThrow('EXIT_0')

    expect(cmd.warn).toHaveBeenCalledWith(expect.stringContaining('CHECKLY_API_KEY'))
    expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
  })

  it('reports credentials from environment variables to an agent as an error only the user can resolve', async () => {
    vi.mocked(detectCliMode).mockReturnValue('agent')
    vi.mocked(config.hasEnvVarsConfigured).mockReturnValue(true)
    const cmd = createCommand()
    await expect(cmd.run()).rejects.toThrow('EXIT_1')

    expect(cmd.warn).not.toHaveBeenCalled()
    expect(jsonLines(cmd)).toEqual([expect.objectContaining({
      status: 'error',
      reason: 'env_credentials',
      userActionRequired: true,
    })])
    expect(deviceFlow.requestAuthorization).not.toHaveBeenCalled()
  })
})
