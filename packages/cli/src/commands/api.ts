import { Args, Flags } from '@oclif/core'
import { isUtf8 } from 'node:buffer'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { AuthCommand } from './authCommand.js'
import { getApi } from '../rest/api.js'
import { parseFields } from '../helpers/api-fields.js'
import { accountNotAvailable } from '../helpers/accounts.js'
import { ACCOUNT_NOT_ACCESSIBLE } from '../rest/errors.js'
import config from '../services/config.js'

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH'])

export default class Api extends AuthCommand {
  static hidden = false
  static readOnly = false
  static destructive = true
  static idempotent = false
  static description = 'Make an authenticated HTTP request to the Checkly API.\n'
    + 'Pass-through for any endpoint — handles auth automatically.\n'
    + 'JSON responses are formatted; attachments and other bodies are streamed unchanged.\n'
    + 'See https://www.checklyhq.com/docs/api for available endpoints.\n'
    + 'OpenAPI spec: https://api.checklyhq.com/openapi.json'

  static examples = [
    'checkly api /v1/checks',
    'checkly api /v1/checks -X GET --jq \'.[].name\'',
    'checkly api /v1/checks -X POST -F name=MyCheck -F activated:=true',
    'checkly api /v1/checks -X GET -F limit=5',
    'echo \'{"name":"New"}\' | checkly api /v1/checks -X POST --input -',
  ]

  static args = {
    endpoint: Args.string({
      description: 'API endpoint path (e.g. /v1/checks).',
      required: true,
    }),
  }

  /* eslint-disable @stylistic/quote-props */
  static flags = {
    'method': Flags.string({
      char: 'X',
      description: 'HTTP method.',
      options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    }),
    'field': Flags.string({
      char: 'F',
      description: 'Add a field: key=value (string) or key:=value (parsed as JSON).',
      multiple: true,
      default: [],
    }),
    'header': Flags.string({
      char: 'H',
      description: 'Custom HTTP header: "Key: Value".',
      multiple: true,
      default: [],
    }),
    'jq': Flags.string({
      description: 'Filter JSON output with a jq expression (requires jq installed).',
    }),
    'input': Flags.string({
      description: 'Request body from file path, or "-" for stdin.',
    }),
    'include': Flags.boolean({
      char: 'i',
      description: 'Include HTTP status and response headers in the output.',
      default: false,
    }),
    'verbose': Flags.boolean({
      description: 'Print request and response headers to stderr.',
      default: false,
    }),
  }

  async run (): Promise<void> {
    const { args, flags } = await this.parse(Api)

    const hasFields = flags.field.length > 0
    const method = (flags.method ?? (hasFields || flags.input ? 'POST' : 'GET')).toUpperCase()

    if (args.endpoint.startsWith('//') || /^[a-z][a-z\d+\-.]*:/i.test(args.endpoint)) {
      this.error('Endpoint must be a relative path (e.g. /v1/checks), not a URL.')
    }

    const endpoint = args.endpoint.startsWith('/') ? args.endpoint : `/${args.endpoint}`

    const baseUrl = getApi().defaults.baseURL
    if (baseUrl) {
      const resolved = new URL(endpoint, baseUrl)
      if (resolved.origin !== new URL(baseUrl).origin) {
        this.error('Endpoint must be a relative path (e.g. /v1/checks), not a URL.')
      }
    }

    const fields = hasFields ? parseFields(flags.field) : undefined

    if (flags.input && hasFields) {
      this.error('Cannot use --input together with -F/--field.')
    }

    let data: unknown
    if (flags.input) {
      const raw = flags.input === '-' ? await readStdin() : await readFile(flags.input, 'utf-8')
      try {
        data = JSON.parse(withoutByteOrderMark(raw))
      } catch {
        data = raw
      }
    } else if (fields && WRITE_METHODS.has(method)) {
      data = fields
    }

    const params = fields && !WRITE_METHODS.has(method) ? fields : undefined

    const customHeaders: Record<string, string> = {}
    for (const h of flags.header) {
      const colonIndex = h.indexOf(':')
      if (colonIndex === -1) {
        this.error(`Invalid header format: "${h}". Expected "Key: Value".`)
      }
      customHeaders[h.slice(0, colonIndex).trim()] = h.slice(colonIndex + 1).trim()
    }

    const requestConfig = {
      method,
      url: endpoint,
      params,
      data,
      headers: customHeaders,
      responseType: 'stream' as const,
      validateStatus: () => true,
    }

    if (flags.verbose) {
      this.logToStderr(`> ${method} ${endpoint}`)
      for (const [k, v] of Object.entries(customHeaders)) {
        this.logToStderr(`> ${k}: ${v}`)
      }
      this.logToStderr('')
    }

    const response = await getApi().request<Readable>(requestConfig)

    if (flags.verbose) {
      this.logToStderr(`< ${response.status} ${response.statusText}`)
      for (const [k, v] of Object.entries(response.headers)) {
        if (v !== undefined) {
          this.logToStderr(`< ${k}: ${v}`)
        }
      }
      this.logToStderr('')
    }

    if (flags.include) {
      this.log(`HTTP/1.1 ${response.status} ${response.statusText}`)
      for (const [k, v] of Object.entries(response.headers)) {
        if (v !== undefined) {
          this.log(`${k}: ${v}`)
        }
      }
      this.log()
    }

    const contentType = String(response.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
    const isJson = contentType === 'application/json' || contentType.endsWith('+json')
    const isAttachment = /^\s*attachment(?:;|$)/i.test(String(response.headers['content-disposition'] ?? ''))

    let errorCode: unknown
    if (!flags.jq && (!isJson || isAttachment)) {
      for await (const chunk of response.data) {
        await writeBody(chunk)
      }
    } else {
      const body = await buffer(response.data)
      if (body.length > 0) {
        const responseData = parseJson(body)
        errorCode = (responseData as { errorCode?: unknown } | null | undefined)?.errorCode

        if (responseData === undefined) {
          if (flags.jq) {
            this.error('Response is not JSON; --jq cannot be applied.', { exit: 1 })
          }
          await writeBody(body)
        } else {
          const json = formatJson(responseData)
          if (flags.jq) {
            await this.applyJq(json, flags.jq)
          } else {
            this.log(json)
          }
        }
      }
    }

    if (response.status === 404) {
      this.logToStderr('Endpoint not found. See available endpoints at https://www.checklyhq.com/docs/api')
    } else if (response.status === 401) {
      this.logToStderr('Authentication failed — run "checkly login" or set CHECKLY_API_KEY.')
    } else if (response.status === 403 && errorCode === ACCOUNT_NOT_ACCESSIBLE) {
      this.logToStderr(accountNotAvailable(config.getAccountId()))
    } else if (response.status === 403) {
      this.logToStderr('Permission denied — verify your account role and API key scope.')
    }

    if (response.status >= 400) {
      await flushStdout()
      this.exit(1)
    }
  }

  private applyJq (json: string, filter: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = execFile('jq', [filter], { encoding: 'utf-8', maxBuffer: Infinity }, (error, stdout, stderr) => {
        if (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            reject(new Error(
              '--jq requires jq to be installed.\n'
              + 'Install it from https://jqlang.github.io/jq/',
            ))
            return
          }
          reject(new Error(`jq failed: ${stderr || error.message}`))
          return
        }
        if (stderr) {
          this.logToStderr(stderr)
        }
        if (stdout) {
          this.log(stdout.trimEnd())
        }
        resolve()
      })
      // jq stops reading when it rejects the filter, which fails the write
      // with EPIPE. The callback above reports why jq stopped.
      child.stdin?.on?.('error', () => {})
      child.stdin?.write(json)
      child.stdin?.end()
    })
  }
}

function writeBody (data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(data, error => error ? reject(error) : resolve())
  })
}

// Windows tools such as PowerShell can start a UTF-8 file with one, and JSON does not allow it.
function withoutByteOrderMark (text: string): string {
  return text.replace(/^\uFEFF/, '')
}

// Exiting drops whatever a pipe has not taken yet, and it only holds so much.
// A write calls back once all earlier output is through, or has failed.
function flushStdout (): Promise<void> {
  return new Promise(resolve => {
    process.stdout.write('', () => resolve())
  })
}

// Returns undefined when the body is not valid UTF-8 JSON (JSON.parse never yields undefined).
function parseJson (data: Buffer): unknown {
  if (!isUtf8(data)) return undefined
  try {
    return JSON.parse(withoutByteOrderMark(data.toString('utf-8')))
  } catch {
    return undefined
  }
}

function formatJson (data: unknown): string {
  if (process.stdout.isTTY) {
    return JSON.stringify(data, null, 2)
  }
  return JSON.stringify(data)
}

async function readStdin (): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks).toString('utf-8')
}
