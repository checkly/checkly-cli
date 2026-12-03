import { readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  generateChecklyConfigFile,
  generateConstructFiles,
  BLANK_CREDENTIAL_REPORT_VERSION,
  minimumChecklyVersion,
  type GenerateChanges,
  type GeneratedConstructFile,
  type GenerateResource,
} from '../index.js'
import { CHECKLY_VERSION_BY_IMPORTED_NAME } from '../version.js'
import { RootlyAlertChannel, WebhookAlertChannel } from '../../constructs/index.js'
import { InvalidPropertyValueDiagnostic } from '../../constructs/construct-diagnostics.js'
import { Diagnostics } from '../../constructs/diagnostics.js'
import { Project } from '../../constructs/project.js'
import { Session } from '../../constructs/session.js'

const require = createRequire(import.meta.url)

// See `generate.spec.ts`: an API check with setup and teardown snippets, a
// URL monitor, an email channel, a private location, a v3 status page and a
// Playwright check suite, with two auxiliary snippets.
const fixture = (): GenerateChanges => structuredClone(require('./fixtures/changes.json'))

function file (files: GeneratedConstructFile[], filePath: string): string {
  const match = files.find(file => file.path === filePath)
  if (match === undefined) {
    throw new Error(`No file '${filePath}' among ${files.map(file => file.path).join(', ')}`)
  }
  return match.content
}

const check = (logicalId: string, payload: Record<string, unknown>): GenerateResource => ({
  type: 'check',
  logicalId,
  physicalId: logicalId,
  payload: { id: logicalId, name: logicalId, frequency: 10, ...payload },
})

const alertChannel = (logicalId: string, id: number, type: string, config: Record<string, unknown>) => ({
  type: 'alert-channel',
  logicalId,
  physicalId: id,
  payload: {
    id,
    type,
    config,
    sendRecovery: true,
    sendFailure: true,
    sendDegraded: false,
    sslExpiry: false,
    sslExpiryThreshold: 30,
  },
})

const request = { url: 'https://api.example.com', method: 'GET' }

// Every construct file under `checks/`, named after its logical ID.
const inChecks = (resource: GenerateResource) => `checks/${resource.logicalId}.check.ts`

describe('GenerateOptions.constructFilePath', () => {
  it('writes every construct of the fixture where it says, each with its own support files', () => {
    const { files, failures } = generateConstructFiles(fixture(), { constructFilePath: inChecks })
    expect(failures).toEqual([])
    expect(files.map(file => file.path).sort()).toEqual([
      'checks/api-check.check.ts',
      'checks/api-check/setup-script.ts',
      'checks/api-check/snippets/auth-helper.ts',
      'checks/api-check/teardown-script.ts',
      'checks/email-channel.check.ts',
      'checks/office-location.check.ts',
      'checks/outage-rule.check.ts',
      'checks/platform-component.check.ts',
      'checks/playwright-suite.check.ts',
      'checks/status-page.check.ts',
      'checks/url-monitor.check.ts',
      'checks/api-component.check.ts',
      'snippets/auth-helper.ts',
      'snippets/setup-login.ts',
      'snippets/snippets/auth-helper.ts',
    ].sort())
    expect(file(files, 'checks/api-check.check.ts')).toContain([
      '  setupScript: {',
      '    entrypoint: \'./api-check/setup-script.ts\',',
      '  },',
      '  tearDownScript: {',
      '    entrypoint: \'./api-check/teardown-script.ts\',',
      '  },',
    ].join('\n'))
    expect(file(files, 'checks/api-check/setup-script.ts')).toEqual('import \'../../snippets/setup-login\'\n')
    expect(file(files, 'checks/api-check/snippets/auth-helper.ts'))
      .toEqual('import \'../../../snippets/auth-helper\'\n')
    // References between constructs follow the files.
    expect(file(files, 'checks/url-monitor.check.ts')).toContain('from \'./email-channel.check\'')
  })

  it('gives two API checks in one directory their own setup scripts and the shared snippet once', () => {
    const helper = 'const helper = require(\'./snippets/auth-helper\')\n'
    const changes = fixture()
    changes.resources = [
      check('orders', { checkType: 'API', request, localSetupScript: `${helper}// orders\n` }),
      check('payments', { checkType: 'API', request, localSetupScript: `${helper}// payments\n` }),
      check('refunds', { checkType: 'API', request, setupSnippetId: 2 }),
    ]
    const { files, failures } = generateConstructFiles(changes, { constructFilePath: inChecks })
    expect(failures).toEqual([])
    expect(files.map(file => file.path).sort()).toEqual([
      'checks/orders.check.ts',
      'checks/orders/setup-script.ts',
      'checks/orders/snippets/auth-helper.ts',
      'checks/payments.check.ts',
      'checks/payments/setup-script.ts',
      'checks/payments/snippets/auth-helper.ts',
      'checks/refunds.check.ts',
      'checks/refunds/setup-script.ts',
      'snippets/auth-helper.ts',
      'snippets/setup-login.ts',
      'snippets/snippets/auth-helper.ts',
    ])
    expect(file(files, 'checks/orders/setup-script.ts')).toEqual(`${helper}// orders\n`)
    expect(file(files, 'checks/payments/setup-script.ts')).toEqual(`${helper}// payments\n`)
    expect(file(files, 'checks/orders.check.ts')).toContain('entrypoint: \'./orders/setup-script.ts\'')
    expect(file(files, 'checks/payments.check.ts')).toContain('entrypoint: \'./payments/setup-script.ts\'')
    // Each alias resolves the script's `./snippets/auth-helper` to the one shared snippet.
    for (const alias of ['checks/orders/snippets/auth-helper.ts', 'checks/payments/snippets/auth-helper.ts']) {
      expect(path.posix.join(path.posix.dirname(alias), '../../../snippets/auth-helper'))
        .toEqual('snippets/auth-helper')
      expect(file(files, alias)).toEqual('import \'../../../snippets/auth-helper\'\n')
    }
    expect(file(files, 'checks/refunds/setup-script.ts')).toEqual('import \'../../snippets/setup-login\'\n')
  })

  it('puts a browser or multi-step check\'s spec file in its support directory', () => {
    const { files, failures } = generateConstructFiles({
      resources: [
        check('login', { checkType: 'BROWSER', script: 'test(\'login\', () => {})\n' }),
        check('checkout', { checkType: 'MULTI_STEP', script: 'test(\'checkout\', () => {})\n' }),
      ],
    }, { constructFilePath: inChecks })
    expect(failures).toEqual([])
    expect(files.map(file => file.path).sort()).toEqual([
      'checks/checkout.check.ts',
      'checks/checkout/checkout.spec.ts',
      'checks/login.check.ts',
      'checks/login/login.spec.ts',
    ])
    expect(file(files, 'checks/login.check.ts')).toContain('    entrypoint: \'./login/login.spec.ts\',\n')
    expect(file(files, 'checks/checkout.check.ts')).toContain('    entrypoint: \'./checkout/checkout.spec.ts\',\n')
  })

  it('names the support directory after the whole name, dots included', () => {
    const { files, failures } = generateConstructFiles({
      resources: [
        check('api.v1', { checkType: 'BROWSER', script: '' }),
        check('api.v2', { checkType: 'BROWSER', script: '' }),
      ],
    }, { constructFilePath: inChecks })
    expect(failures).toEqual([])
    expect(files.map(file => file.path).sort()).toEqual([
      'checks/api.v1.check.ts',
      'checks/api.v1/api.v1.spec.ts',
      'checks/api.v2.check.ts',
      'checks/api.v2/api.v2.spec.ts',
    ])
  })

  it('rebases a Playwright check suite\'s config path onto the given file\'s directory', () => {
    const { files, failures } = generateConstructFiles({
      resources: [check('suite', { checkType: 'PLAYWRIGHT', testCommand: 'npx playwright test --config pw.config.ts' })],
    }, { constructFilePath: resource => `monitoring/e2e/${resource.logicalId}.check.ts` })
    expect(failures).toEqual([])
    expect(files.map(file => file.path)).toEqual(['monitoring/e2e/suite.check.ts'])
    expect(file(files, 'monitoring/e2e/suite.check.ts')).toContain('playwrightConfigPath: \'../../pw.config.ts\',')
  })

  it('puts a dashboard\'s style in its support directory', () => {
    const { files, failures } = generateConstructFiles({
      resources: [{
        type: 'dashboard',
        logicalId: 'status',
        physicalId: 1,
        payload: { header: 'Status', customCSS: 'body { color: red; }', tags: [] },
      }],
    }, { constructFilePath: inChecks })
    expect(failures).toEqual([])
    expect(file(files, 'checks/status/style.css')).toEqual('body { color: red; }')
    expect(file(files, 'checks/status.check.ts')).toContain('entrypoint: \'./status/style.css\'')
  })

  it('fails a resource it gives no path for, rather than mixing in the codegen\'s choice', () => {
    const { files, failures } = generateConstructFiles(fixture(), {
      constructFilePath: resource => resource.type === 'check' ? inChecks(resource) : undefined,
    })
    expect(failures.map(failure => failure.resource.logicalId)).toContain('email-channel')
    expect(failures.find(failure => failure.resource.logicalId === 'email-channel')?.cause.message)
      .toEqual('No construct file path was given for resource \'alert-channel:email-channel\'.')
    expect(files.map(file => file.path).filter(path => path.startsWith('resources/'))).toEqual([])
    expect(files.map(file => file.path)).toContain('checks/api-check.check.ts')
  })

  it('fails a path among the shared files, without a name, or differing from another only in case', () => {
    const paths: Record<string, string> = {
      'lower': 'checks/outer.check.ts',
      'upper': 'Checks/Outer.check.ts',
      'snippet-folder': 'snippets.check.ts',
      'in-snippets': 'snippets/mine.check.ts',
      'secrets': 'secrets.ts',
      'secrets-folder': 'secrets.ts.check.ts',
      'in-secrets': 'secrets.ts/mine.check.ts',
      'config': 'Checkly.config.ts',
      'nameless': 'checks/.check.ts',
    }
    const { failures } = generateConstructFiles({
      resources: Object.keys(paths).map(logicalId => check(logicalId, { checkType: 'BROWSER', script: '' })),
    }, { constructFilePath: resource => paths[resource.logicalId] })
    expect(failures.map(failure => [failure.resource.logicalId, failure.cause.message])).toEqual([
      ['upper', expect.stringContaining('collides with the files of resource \'check:lower\'')],
      ['snippet-folder', expect.stringContaining('collides with the shared snippets, secrets or project config')],
      ['in-snippets', expect.stringContaining('collides with the shared snippets, secrets or project config')],
      ['secrets', expect.stringContaining('collides with the shared snippets, secrets or project config')],
      ['secrets-folder', expect.stringContaining('collides with the shared snippets, secrets or project config')],
      ['in-secrets', expect.stringContaining('collides with the shared snippets, secrets or project config')],
      ['config', expect.stringContaining('collides with the shared snippets, secrets or project config')],
      ['nameless', expect.stringContaining('needs a name before its extension')],
    ])
  })

  it('fails a path that uses another resource\'s file name as a directory', () => {
    const paths: Record<string, string> = {
      file: 'checks/a.ts',
      below: 'checks/a.ts/b.check.ts',
    }
    const { failures } = generateConstructFiles({
      resources: Object.keys(paths).map(logicalId => check(logicalId, { checkType: 'BROWSER', script: '' })),
    }, { constructFilePath: resource => paths[resource.logicalId] })
    expect(failures.map(failure => [failure.resource.logicalId, failure.cause.message])).toEqual([
      ['below', expect.stringContaining('collides with the files of resource \'check:file\'')],
    ])
  })

  it('releases a path claimed in `prepare` when the resource fails in `gencode`', () => {
    // A Telegram channel claims its path in `prepare` and fails in `gencode`
    // on a URL without a bot key; the check, judged after it, takes the path.
    const telegram = alertChannel('telegram', 15, 'WEBHOOK', {
      name: 'Bot',
      url: 'https://example.com/not-telegram',
      method: 'POST',
      webhookType: 'WEBHOOK_TELEGRAM',
      template: 'chat_id=42&parse_mode=HTML&text=hello',
    })
    const { files, failures } = generateConstructFiles({
      resources: [telegram, check('fine', { checkType: 'API', request })],
    }, { constructFilePath: () => 'checks/same.check.ts' })
    expect(failures.map(failure => [failure.resource.logicalId, failure.cause.message])).toEqual([
      ['telegram', expect.stringContaining('Failed to extract Telegram API Key')],
    ])
    expect(files.map(file => file.path)).toEqual(['checks/same.check.ts'])
    expect(files[0].content).toContain('new ApiCheck(\'fine\', {')
  })

  it('gives the path of a resource that fails back to the resources after it', () => {
    const { files, failures } = generateConstructFiles({
      resources: [
        // Claims its path, then fails on a setup snippet that is not there.
        check('broken', { checkType: 'API', request, setupSnippetId: 99 }),
        check('fine', { checkType: 'API', request }),
      ],
    }, { constructFilePath: () => 'checks/same.check.ts' })
    expect(failures.map(failure => [failure.resource.logicalId, failure.cause.message])).toEqual([
      ['broken', expect.stringContaining('refers to snippet #99 which is missing')],
    ])
    expect(files.map(file => file.path)).toEqual(['checks/same.check.ts'])
    expect(files[0].content).toContain('new ApiCheck(\'fine\', {')
  })

  it('fails a construct file inside another\'s support directory, and one whose directory holds another\'s', () => {
    const { files, failures } = generateConstructFiles({
      resources: [
        check('outer', { checkType: 'BROWSER', script: '' }),
        check('inner', { checkType: 'BROWSER', script: '' }),
        check('wrapper', { checkType: 'BROWSER', script: '' }),
      ],
    }, {
      constructFilePath: resource => ({
        outer: 'checks/outer.check.ts',
        inner: 'checks/outer/inner.check.ts',
        wrapper: 'checks.check.ts',
      })[resource.logicalId],
    })
    expect(failures.map(failure => [failure.resource.logicalId, failure.cause.message])).toEqual([
      ['inner', expect.stringContaining('collides with the files of resource \'check:outer\'')],
      ['wrapper', expect.stringContaining('collides with the files of resource \'check:outer\'')],
    ])
    expect(files.map(file => file.path).sort()).toEqual(['checks/outer.check.ts', 'checks/outer/outer.spec.ts'])
  })

  it('fails a resource whose path is another\'s, or leaves the root, and generates the rest', () => {
    const { files, failures } = generateConstructFiles({
      resources: [
        check('first', { checkType: 'BROWSER', script: '' }),
        check('second', { checkType: 'BROWSER', script: '' }),
        check('escaping', { checkType: 'BROWSER', script: '' }),
        check('extensionless', { checkType: 'BROWSER', script: '' }),
      ],
    }, {
      constructFilePath: resource => ({
        first: 'checks/same.check.ts',
        second: 'checks/same.check.ts',
        escaping: '../outside.check.ts',
        extensionless: 'checks/extensionless',
      })[resource.logicalId],
    })
    expect(failures.map(failure => [failure.resource.logicalId, failure.cause.message])).toEqual([
      ['second', expect.stringContaining('collides with the files of resource \'check:first\'')],
      ['escaping', expect.stringContaining('Invalid construct file path \'../outside.check.ts\'')],
      ['extensionless', expect.stringContaining('Invalid construct file path \'checks/extensionless\'')],
    ])
    expect(files.map(file => file.path).sort()).toEqual(['checks/same.check.ts', 'checks/same/same.spec.ts'])
  })
})

describe('GenerateOptions.blankSecrets', () => {
  const resources = () => [
    check('api', {
      checkType: 'API',
      request: {
        ...request,
        headers: [{ key: 'Authorization', value: null, locked: true }],
      },
      environmentVariables: [
        { key: 'API_TOKEN', value: null, locked: false, secret: true },
        { key: 'PASSWORD', value: null, locked: true, secret: false },
        { key: 'REGION', value: 'eu', locked: true, secret: false },
      ],
    }),
  ]

  it('writes secret and hidden locked values as blanks, with no secrets file', () => {
    const { files, failures } = generateConstructFiles({ resources: resources() }, { blankSecrets: true })
    expect(failures).toEqual([])
    expect(files.map(file => file.path)).toEqual(['resources/api-checks/api/api.check.ts'])
    const content = file(files, 'resources/api-checks/api/api.check.ts')
    expect(content).toContain([
      '  environmentVariables: [',
      '    {',
      '      key: \'API_TOKEN\',',
      '      value: \'\',',
      '      secret: true,',
      '    },',
      '    {',
      '      key: \'PASSWORD\',',
      '      value: \'\',',
      '      locked: true,',
      '    },',
      '    {',
      '      key: \'REGION\',',
      '      value: \'eu\',',
      '      locked: true,',
      '    },',
      '  ],',
    ].join('\n'))
    expect(content).toContain([
      '      {',
      '        key: \'Authorization\',',
      '        value: \'\',',
      '        locked: true,',
      '      },',
    ].join('\n'))
    expect(content).not.toContain('checkly/util')
    expect(content).not.toContain('secrets')
  })

  it('leaves an alert channel\'s webhook headers as the payload has them', () => {
    const { files, failures } = generateConstructFiles({
      resources: [alertChannel('hook', 31, 'WEBHOOK', {
        name: 'Hook',
        url: 'https://example.com/hook',
        method: 'POST',
        headers: [{ key: 'Authorization', value: 'Bearer token' }],
      })],
    }, { blankSecrets: true, constructFilePath: inChecks })
    expect(failures).toEqual([])
    expect(file(files, 'checks/hook.check.ts')).toContain([
      '    {',
      '      key: \'Authorization\',',
      '      value: \'Bearer token\',',
      '    },',
    ].join('\n'))
  })

  it('blanks headers and query parameters marked secret, of checks and of webhook channels', () => {
    const secretPair = { key: 'X-Token', value: 'stored-token', secret: true }
    const { files, failures } = generateConstructFiles({
      resources: [
        check('api', { checkType: 'API', request: { ...request, headers: [secretPair], queryParameters: [secretPair] } }),
        alertChannel('hook', 32, 'WEBHOOK', {
          name: 'Hook',
          url: 'https://example.com/hook',
          method: 'POST',
          headers: [secretPair],
          queryParameters: [secretPair],
        }),
      ],
    }, { blankSecrets: true, constructFilePath: inChecks })
    expect(failures).toEqual([])
    for (const content of [file(files, 'checks/api.check.ts'), file(files, 'checks/hook.check.ts')]) {
      expect(content).not.toContain('stored-token')
      expect(content).toMatch(/key: 'X-Token',\n\s*value: '',\n\s*secret: true,/)
    }
    expect(files.map(file => file.path)).not.toContain('secrets.ts')
  })

  it('reads them through `secret()` without the option', () => {
    const { files } = generateConstructFiles({ resources: resources() })
    expect(files.map(file => file.path)).toContain('secrets.ts')
  })
})

describe('GenerateOptions.secretEnvironmentVariables', () => {
  const telegramUrl = 'https://api.telegram.org/bot123:SECRET/sendMessage'
  const resources = () => [
    alertChannel('slack', 11, 'SLACK', { url: '', channel: '#ops' }),
    alertChannel('hook', 12, 'WEBHOOK', { name: 'Pager hook', url: '', method: 'POST', headers: [] }),
    alertChannel('teams', 13, 'WEBHOOK', { name: 'Teams', url: '', method: 'POST', webhookType: 'WEBHOOK_MSTEAMS' }),
    alertChannel('plain', 14, 'SLACK', { url: 'https://hooks.example.com/plain', channel: '#plain' }),
    alertChannel('telegram', 15, 'WEBHOOK', {
      name: 'Bot',
      url: telegramUrl,
      method: 'POST',
      webhookType: 'WEBHOOK_TELEGRAM',
      template: 'chat_id=42&parse_mode=HTML&text=hello',
    }),
  ]
  const asked: unknown[][] = []
  const variables = (type: string, physicalId: string | number, field: string) => {
    asked.push([type, physicalId, field])
    return physicalId === 14 ? undefined : `CHECKLY_ALERT_CHANNEL_${physicalId}_${field.toUpperCase()}`
  }

  it('reads an alert channel\'s URL from the environment variable it names, as a plain string', () => {
    asked.length = 0
    const { files, failures } = generateConstructFiles({ resources: resources() }, {
      constructFilePath: inChecks,
      secretEnvironmentVariables: variables,
    })
    expect(failures).toEqual([])
    expect(file(files, 'checks/slack.check.ts')).toContain('  url: process.env.CHECKLY_ALERT_CHANNEL_11_URL ?? \'\',\n')
    expect(file(files, 'checks/hook.check.ts')).toContain('  url: process.env.CHECKLY_ALERT_CHANNEL_12_URL ?? \'\',\n')
    expect(file(files, 'checks/teams.check.ts')).toContain('  url: process.env.CHECKLY_ALERT_CHANNEL_13_URL ?? \'\',\n')
    expect(file(files, 'checks/plain.check.ts')).toContain('  url: \'https://hooks.example.com/plain\',\n')
    expect(asked).toContainEqual(['alert-channel', 11, 'url'])
  })

  it('reads the URL of an incident.io or Rootly channel from the environment too', () => {
    const { files, failures } = generateConstructFiles({
      resources: [
        alertChannel('incidents', 21, 'WEBHOOK', {
          name: 'Incidents',
          webhookType: 'WEBHOOK_INCIDENTIO',
          url: '',
          method: 'POST',
          headers: [{ key: 'authorization', value: 'Bearer real-key', locked: false }],
          queryParameters: [],
          webhookSecret: null,
        }),
        alertChannel('rootly', 22, 'WEBHOOK', {
          name: 'Rootly',
          webhookType: 'WEBHOOK_ROOTLY',
          url: '',
          method: 'POST',
          headers: [{ key: 'secret', value: 'real-secret', locked: false }],
          template: RootlyAlertChannel.DEFAULT_PAYLOAD,
          queryParameters: [],
          webhookSecret: null,
        }),
      ],
    }, { constructFilePath: inChecks, secretEnvironmentVariables: variables })
    expect(failures).toEqual([])
    expect(file(files, 'checks/incidents.check.ts')).toContain('new IncidentioAlertChannel(')
    expect(file(files, 'checks/incidents.check.ts'))
      .toContain('  url: process.env.CHECKLY_ALERT_CHANNEL_21_URL ?? \'\',\n')
    expect(file(files, 'checks/rootly.check.ts')).toContain('new RootlyAlertChannel(')
    expect(file(files, 'checks/rootly.check.ts'))
      .toContain('  url: process.env.CHECKLY_ALERT_CHANNEL_22_URL ?? \'\',\n')
    // Their other credentials are written as the payload has them.
    expect(file(files, 'checks/incidents.check.ts')).toContain('  apiKey: \'real-key\',\n')
    expect(file(files, 'checks/rootly.check.ts')).toContain('  secret: \'real-secret\',\n')
  })

  it('reads a Telegram channel\'s API key from the variable instead of the URL', () => {
    const { files, failures } = generateConstructFiles({ resources: resources() }, {
      constructFilePath: inChecks,
      secretEnvironmentVariables: variables,
    })
    expect(failures).toEqual([])
    const content = file(files, 'checks/telegram.check.ts')
    expect(content).toContain('  apiKey: process.env.CHECKLY_ALERT_CHANNEL_15_APIKEY ?? \'\',\n')
    expect(content).toContain('  chatId: \'42\',\n')
    expect(content).not.toContain('SECRET')
  })

  it('asks about the Telegram channel\'s `apiKey`, and about the `url` of one written as a plain webhook', () => {
    asked.length = 0
    const plain = alertChannel('fallback', 16, 'WEBHOOK', {
      name: 'Bot with headers',
      url: telegramUrl,
      method: 'POST',
      webhookType: 'WEBHOOK_TELEGRAM',
      headers: [{ key: 'X-Extra', value: '1' }],
      template: 'chat_id=42&parse_mode=HTML&text=hello',
    })
    const { files, failures } = generateConstructFiles({ resources: [...resources().slice(4), plain] }, {
      constructFilePath: inChecks,
      secretEnvironmentVariables: variables,
    })
    expect(failures).toEqual([])
    expect(asked).toContainEqual(['alert-channel', 15, 'apiKey'])
    expect(asked).not.toContainEqual(['alert-channel', 15, 'url'])
    expect(asked).toContainEqual(['alert-channel', 16, 'url'])
    expect(file(files, 'checks/fallback.check.ts')).toContain('new WebhookAlertChannel(')
    expect(file(files, 'checks/fallback.check.ts')).toContain('  url: process.env.CHECKLY_ALERT_CHANNEL_16_URL ?? \'\',\n')
  })

  it('does not need the Telegram URL to hold a key when the variable is named', () => {
    const blanked = alertChannel('telegram', 15, 'WEBHOOK', {
      name: 'Bot',
      url: '',
      method: 'POST',
      webhookType: 'WEBHOOK_TELEGRAM',
      template: 'chat_id=42&parse_mode=HTML&text=hello',
    })
    expect(generateConstructFiles({ resources: [blanked] }, { secretEnvironmentVariables: variables }).failures)
      .toEqual([])
    // Without the option the key cannot be extracted.
    expect(generateConstructFiles({ resources: [blanked] }).failures.map(failure => failure.cause.message))
      .toEqual([expect.stringContaining('Failed to extract Telegram API Key')])
  })

  it('writes a Telegram channel whose URL is not a bot URL as a plain webhook, asked about its `url`', () => {
    asked.length = 0
    const custom = alertChannel('telegram', 15, 'WEBHOOK', {
      name: 'Bot',
      url: 'https://example.com/not-telegram',
      method: 'POST',
      webhookType: 'WEBHOOK_TELEGRAM',
      template: 'chat_id=42&parse_mode=HTML&text=hello',
    })
    const { files, failures } = generateConstructFiles({ resources: [custom] }, {
      constructFilePath: inChecks,
      secretEnvironmentVariables: variables,
    })
    expect(failures).toEqual([])
    expect(asked).toContainEqual(['alert-channel', 15, 'url'])
    const content = file(files, 'checks/telegram.check.ts')
    expect(content).toContain('new WebhookAlertChannel(')
    expect(content).toContain('  url: process.env.CHECKLY_ALERT_CHANNEL_15_URL ?? \'\',\n')
  })

  it('names a Slack channel without a channel name after its ID, not after its URL', () => {
    const { files, failures } = generateConstructFiles({
      resources: [alertChannel('slack', 11, 'SLACK', { url: 'https://hooks.slack.com/services/T/B/XYZW' })],
    }, { secretEnvironmentVariables: variables })
    expect(failures).toEqual([])
    expect(files.map(file => file.path)).toEqual(['resources/alert-channels/slack/slack-11.check.ts'])
    expect(files[0].content).toContain('export const slack11Alert = new SlackAlertChannel(')
    expect(files[0].content).not.toContain('XYZW')
  })

  it('fails a channel whose variable is not an identifier', () => {
    const { failures } = generateConstructFiles({ resources: resources().slice(0, 1) }, {
      secretEnvironmentVariables: () => 'NOT-A-NAME',
    })
    expect(failures.map(failure => failure.cause.message))
      .toEqual([expect.stringContaining('Invalid environment variable name \'NOT-A-NAME\'')])
  })

  describe('the generated construct', () => {
    const VARIABLE = 'CHECKLY_ALERT_CHANNEL_12_URL'
    const templateUrl = 'https://example.com/hook?check={{CHECK_NAME}}&id={{CHECK_ID}}'

    beforeEach(() => {
      Session.project = new Project('project-id', { name: 'Test Project', repoUrl: 'https://example.com/repo' })
      Session.account = undefined
      Session.checkAlertChannelSecrets = true
    })

    afterEach(() => {
      delete process.env[VARIABLE]
    })

    // Runs the generated file against the constructs: its import becomes
    // a parameter, and the exported constant is returned.
    function load (content: string): WebhookAlertChannel {
      const body = content
        .replace(/^import .*\n/m, '')
        .replace(/export const (\w+) =/, 'const $1 =')
      const name = /const (\w+) =/.exec(body)![1]
      return new Function('WebhookAlertChannel', 'process', `${body}\nreturn ${name}`)(WebhookAlertChannel, process)
    }

    const generated = () => {
      const { files, failures } = generateConstructFiles({ resources: resources().slice(1, 2) }, {
        secretEnvironmentVariables: variables,
      })
      expect(failures).toEqual([])
      return files[0].content
    }

    it('deploys the variable\'s value unchanged, template variables included', async () => {
      process.env[VARIABLE] = templateUrl
      const channel = load(generated())
      expect((channel.synthesize() as any).config.url).toEqual(templateUrl)
      const diagnostics = new Diagnostics()
      await channel.validate(diagnostics)
      expect(diagnostics.observations).toEqual([])
    })

    it('loads with the variable unset, and validation reports the channel\'s URL as empty', async () => {
      const channel = load(generated())
      const diagnostics = new Diagnostics()
      await channel.validate(diagnostics)
      expect(diagnostics.observations).toEqual([expect.any(InvalidPropertyValueDiagnostic)])
      expect(diagnostics.observations[0].message).toContain('The value of "url" must not be empty.')
    })
  })
})

describe('generateChecklyConfigFile', () => {
  it('writes the project\'s name, logical ID and construct files', () => {
    expect(generateChecklyConfigFile({
      projectName: 'acme/monitoring',
      logicalId: 'acme-monitoring',
      checkMatch: '__checks__/**/*.check.ts',
    })).toEqual({
      path: 'checkly.config.ts',
      content: [
        '/**',
        ' * This is a Checkly configuration file.',
        ' * ',
        ' * See {@link https://www.checklyhq.com/docs/cli/project-structure/} for',
        ' * more information.',
        ' */',
        '',
        'import { defineConfig } from \'checkly\'',
        '',
        'const config = defineConfig({',
        '  projectName: \'acme/monitoring\',',
        '  logicalId: \'acme-monitoring\',',
        '  checks: {',
        '    checkMatch: \'__checks__/**/*.check.ts\',',
        '  },',
        '})',
        '',
        'export default config',
        '',
      ].join('\n'),
    })
  })

  it('leaves out the checks section without a match', () => {
    const { content } = generateChecklyConfigFile({ projectName: 'p', logicalId: 'p' })
    expect(content).not.toContain('checks')
  })
})

describe('minimumChecklyVersion', () => {
  const generated = (content: string): GeneratedConstructFile => ({ path: 'a.check.ts', content })

  it('is the newest release among the names the files import', () => {
    expect(minimumChecklyVersion([
      generated('import { ApiCheck, Frequency } from \'checkly/constructs\'\n'),
      generated('import {\n  RootlyAlertChannel,\n  StatusPageV3 as Page,\n} from \'checkly/constructs\'\n'),
    ])).toEqual('10.6.0')
  })

  it('compares versions numerically', () => {
    expect(minimumChecklyVersion([
      generated('import { TcpAssertionBuilder } from \'checkly/constructs\'\n'),
      generated('import { RetryStrategyBuilder } from \'checkly/constructs\'\n'),
    ])).toEqual('4.19.0')
  })

  it('is the first `checkly` release for files that import nothing from it', () => {
    expect(minimumChecklyVersion([])).toEqual('4.0.0')
    expect(minimumChecklyVersion([generated('import \'../snippets/setup-login\'\n')])).toEqual('4.0.0')
  })

  it('counts `checkly/util` and `checkly`', () => {
    expect(minimumChecklyVersion([generated('import { secret } from \'checkly/util\'\n')])).toEqual('5.4.0')
    expect(minimumChecklyVersion([generated('import { defineConfig } from \'checkly\'\n')])).toEqual('4.0.0')
  })

  it('counts only the names of a file that reads an alert channel field from the environment', () => {
    const { files } = generateConstructFiles({
      resources: [alertChannel('hook', 12, 'WEBHOOK', { name: 'Hook', url: '', method: 'POST' })],
    }, { secretEnvironmentVariables: () => 'HOOK_URL' })
    expect(files[0].content).toContain('process.env.HOOK_URL ?? \'\'')
    expect(minimumChecklyVersion(files)).toEqual(CHECKLY_VERSION_BY_IMPORTED_NAME.WebhookAlertChannel)
    expect(BLANK_CREDENTIAL_REPORT_VERSION).toEqual('10.7.0')
  })

  it('skips files copied as stored, whatever they import', () => {
    const changes = fixture()
    changes.resources = [check('api', {
      checkType: 'API',
      request,
      localSetupScript: 'import { Unknown } from \'checkly/constructs\'\n',
    })]
    const { files, failures } = generateConstructFiles(changes)
    expect(failures).toEqual([])
    expect(files.find(file => file.path.endsWith('setup-script.ts'))?.verbatim).toBe(true)
    expect(files.find(file => file.path.endsWith('api.check.ts'))?.verbatim).toBeUndefined()
    // As if the script were not there: what the construct file imports.
    expect(minimumChecklyVersion(files))
      .toEqual(minimumChecklyVersion(files.filter(file => file.path.endsWith('api.check.ts'))))
  })

  it('throws for a name it has no release for', () => {
    expect(() => minimumChecklyVersion([generated('import { Unknown } from \'checkly/constructs\'\n')]))
      .toThrow('No known checkly release for \'Unknown\', imported from \'checkly/constructs\' by \'a.check.ts\'')
  })

  it('answers for everything the fixture generates', () => {
    const { files } = generateConstructFiles(fixture())
    // The v3 status page constructs are the newest the fixture uses.
    expect(minimumChecklyVersion(files)).toEqual('9.0.0')
  })

  it('has a release for every name a codegen imports from `checkly`', async () => {
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
    const sources = [
      ...(await readdir(path.join(src, 'constructs')))
        .filter(name => name.endsWith('.ts'))
        .map(name => path.join(src, 'constructs', name)),
      path.join(src, 'services', 'checkly-config-codegen.ts'),
    ]
    const imported = new Set<string>()
    for (const source of sources) {
      const content = await readFile(source, 'utf8')
      for (const [, name] of content.matchAll(/namedImport\('([A-Za-z]+)', 'checkly(?:\/constructs|\/util)?'\)/g)) {
        imported.add(name)
      }
      // A codegen that imports its construct by the `construct` constant.
      if (/namedImport\(construct, 'checkly\/constructs'\)/.test(content)) {
        const [, name] = content.match(/const construct = '([A-Za-z0-9]+)'/) ?? []
        expect(name, source).toBeDefined()
        imported.add(name)
      }
    }
    // `valueForRef` (ref-codegen.ts) is never called, and `Ref` is not
    // exported from `checkly/constructs`.
    imported.delete('Ref')
    expect(imported.size).toBeGreaterThan(40)
    expect([...imported].filter(name => !Object.hasOwn(CHECKLY_VERSION_BY_IMPORTED_NAME, name))).toEqual([])
  })
})
