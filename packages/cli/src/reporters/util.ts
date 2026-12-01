import { isIPv6 } from 'node:net'

import chalk from 'chalk'
import indentString from 'indent-string'
import { DateTime } from 'luxon'
import logSymbols from 'log-symbols'

import { getDefaults } from '../rest/api.js'
import {
  type AssertionLike,
  type TruncateOptions,
  formatAssertionLine,
  truncate,
} from '../formatters/assertion-line.js'

// eslint-disable-next-line no-restricted-syntax
export enum CheckStatus {
  SCHEDULING,
  RUNNING,
  RETRIED,
  FAILED,
  SUCCESSFUL,
  DEGRADED,
  CANCELLED,
  // The run stopped early (max failures) before this check reported a result.
  NOT_FINISHED,
  // The CLI stopped waiting for a result; the check may still have passed in Checkly.
  TIMED_OUT,
}

export function formatDuration (ms: number): string {
  if (ms < 1000) {
    return `${ms}ms`
  } else {
    return `${Math.ceil(ms / 1000)}s`
  }
}

export function formatCheckTitle (
  status: CheckStatus,
  check: any,
  opts: { includeSourceFile?: boolean, printRetryDuration?: boolean, retries?: number } = {},
) {
  let duration
  if ((opts.printRetryDuration || status !== CheckStatus.RETRIED) && check.startedAt && check.stoppedAt) {
    const durationMs = DateTime.fromISO(check.stoppedAt)
      .diff(DateTime.fromISO(check.startedAt))
      .toMillis()
    duration = formatDuration(durationMs)
  }

  let statusString
  let format
  if (status === CheckStatus.SUCCESSFUL) {
    statusString = chalk.bold.green(logSymbols.success)
    format = chalk.bold
  } else if (status === CheckStatus.FAILED) {
    statusString = logSymbols.error
    format = chalk.bold.red
  } else if (status === CheckStatus.DEGRADED) {
    statusString = logSymbols.warning
    format = chalk.bold.yellow
  } else if (status === CheckStatus.SCHEDULING) {
    statusString = '~'
    format = chalk.bold.dim
  } else if (status === CheckStatus.RETRIED) {
    statusString = '↺'
    format = chalk.bold
  } else if (status === CheckStatus.CANCELLED) {
    statusString = '⊘'
    format = chalk.bold
  } else if (status === CheckStatus.NOT_FINISHED) {
    statusString = '…'
    format = chalk.bold.dim
  } else if (status === CheckStatus.TIMED_OUT) {
    statusString = '⏱'
    format = chalk.bold.red
  } else {
    statusString = '-'
    format = chalk.bold.dim
  }

  // A terminal result that only came after retries: keep the flakiness visible.
  const retries = opts.retries && status !== CheckStatus.RETRIED
    ? chalk.dim(`(${opts.retries} ${opts.retries === 1 ? 'retry' : 'retries'})`)
    : undefined

  return [
    format(statusString),
    opts.includeSourceFile ? format(`${check.sourceFile} >`) : undefined,
    format(check.name),
    duration ? `(${duration})` : undefined,
    retries,
  ].filter(Boolean).join(' ')
}

export function formatCheckResult (checkResult: any) {
  const result = []
  if (checkResult.checkType === 'API' || checkResult.checkType === 'URL') {
    // Order should follow the check lifecycle (response, then assertions)
    if (checkResult.checkRunData?.requestError) {
      result.push([
        formatSectionTitle('Request Error'),
        checkResult.checkRunData.requestError,
      ])
    } else {
      if (checkResult.checkRunData?.request) {
        result.push([
          formatSectionTitle('HTTP Request'),
          formatHttpRequest(checkResult.checkRunData.request),
        ])
      }
      if (checkResult.checkRunData?.response) {
        result.push([
          formatSectionTitle('HTTP Response'),
          formatHttpResponse(checkResult.checkRunData.response),
        ])
      }
      if (!checkResult.checkRunData?.requestError && checkResult.checkRunData?.assertions?.length) {
        result.push([
          formatSectionTitle('Assertions'),
          formatAssertions(checkResult.checkRunData.assertions),
        ])
      }
      if (checkResult.logs?.setup.length) {
        result.push([
          formatSectionTitle('Setup Script Logs'),
          formatLogs(checkResult.logs.setup),
        ])
      }
      if (checkResult.logs?.request.length) {
        result.push([
          formatSectionTitle('Request Logs'),
          formatLogs(checkResult.logs.request),
        ])
      }
      if (checkResult.logs?.teardown.length) {
        result.push([
          formatSectionTitle('Teardown Script Logs'),
          formatLogs(checkResult.logs.teardown),
        ])
      }
    }
  }
  if (checkResult.checkType === 'DNS') {
    if (checkResult.checkRunData?.requestError) {
      result.push([
        formatSectionTitle('Request Error'),
        checkResult.checkRunData.requestError,
      ])
    } else {
      if (checkResult.checkRunData?.request) {
        result.push([
          formatSectionTitle('DNS Request'),
          formatDnsRequest(checkResult.checkRunData.request),
        ])
      }
      if (checkResult.checkRunData?.nameServerInfo) {
        result.push([
          formatSectionTitle('Name Server Information'),
          formatDnsNameServerInfo(checkResult.checkRunData.nameServerInfo),
        ])
      }
      if (checkResult.checkRunData?.response) {
        result.push([
          formatSectionTitle('DNS Response'),
          formatDnsResponse(checkResult.checkRunData.response),
        ])
      }
      if (!checkResult.checkRunData?.requestError && checkResult.checkRunData?.assertions?.length) {
        result.push([
          formatSectionTitle('Assertions'),
          formatAssertions(checkResult.checkRunData.assertions, {
            truncate: {
              chars: Infinity,
              lines: Infinity,
            },
          }),
        ])
      }
    }
  }
  if (checkResult.checkType === 'TCP') {
    if (checkResult.checkRunData?.requestError) {
      result.push([
        formatSectionTitle('Request Error'),
        checkResult.checkRunData.requestError,
      ])
    } else {
      if (checkResult.checkRunData?.response?.error) {
        result.push([
          formatSectionTitle('Connection Error'),
          formatConnectionError(checkResult.checkRunData?.response?.error),
        ])
      }
      if (!checkResult.checkRunData?.requestError && checkResult.checkRunData?.assertions?.length) {
        result.push([
          formatSectionTitle('Assertions'),
          formatAssertions(checkResult.checkRunData.assertions),
        ])
      }
    }
  }
  if (checkResult.checkType === 'TRACEROUTE') {
    if (checkResult.checkRunData?.requestError) {
      result.push([
        formatSectionTitle('Request Error'),
        checkResult.checkRunData.requestError,
      ])
    } else if (checkResult.checkRunData?.response) {
      result.push([
        formatSectionTitle('Traceroute Response'),
        formatTracerouteResponse(checkResult.checkRunData.response),
      ])
      if (checkResult.checkRunData?.response?.error) {
        result.push([
          formatSectionTitle('Connection Error'),
          formatConnectionError(checkResult.checkRunData?.response?.error),
        ])
      }
    }
    if (!checkResult.checkRunData?.requestError && checkResult.checkRunData?.assertions?.length) {
      result.push([
        formatSectionTitle('Assertions'),
        formatAssertions(checkResult.checkRunData.assertions),
      ])
    }
  }
  if (checkResult.checkType === 'GRPC') {
    if (checkResult.checkRunData?.requestError) {
      result.push([
        formatSectionTitle('Request Error'),
        checkResult.checkRunData.requestError,
      ])
    } else if (checkResult.checkRunData?.response) {
      result.push([
        formatSectionTitle('gRPC Response'),
        formatGrpcResponse(checkResult.checkRunData.response),
      ])
      if (checkResult.checkRunData?.response?.error) {
        result.push([
          formatSectionTitle('Connection Error'),
          formatConnectionError(checkResult.checkRunData?.response?.error),
        ])
      }
    }
    if (!checkResult.checkRunData?.requestError && checkResult.checkRunData?.assertions?.length) {
      result.push([
        formatSectionTitle('Assertions'),
        formatAssertions(checkResult.checkRunData.assertions),
      ])
    }
  }
  if (checkResult.checkType === 'SSL') {
    if (checkResult.checkRunData?.requestError) {
      result.push([
        formatSectionTitle('Request Error'),
        checkResult.checkRunData.requestError,
      ])
    } else if (checkResult.checkRunData?.response) {
      result.push([
        formatSectionTitle('SSL Response'),
        formatSslResponse(checkResult.checkRunData.response, {
          degradedResponseTime: checkResult.checkRunData.degradedResponseTime,
          maxResponseTime: checkResult.checkRunData.maxResponseTime,
        }),
      ])
      if (checkResult.checkRunData?.response?.error) {
        result.push([
          formatSectionTitle('Connection Error'),
          formatConnectionError(checkResult.checkRunData?.response?.error),
        ])
      }
    }
    if (!checkResult.checkRunData?.requestError && checkResult.checkRunData?.assertions?.length) {
      result.push([
        formatSectionTitle('Assertions'),
        formatAssertions(checkResult.checkRunData.assertions),
      ])
    }
  }
  if (checkResult.checkType === 'ICMP') {
    if (checkResult.checkRunData?.requestError) {
      result.push([
        formatSectionTitle('Request Error'),
        checkResult.checkRunData.requestError,
      ])
    } else {
      if (checkResult.checkRunData?.request) {
        result.push([
          formatSectionTitle('ICMP Request'),
          formatIcmpRequest(checkResult.checkRunData.request),
        ])
      }
      if (checkResult.checkRunData?.response) {
        result.push([
          formatSectionTitle('ICMP Response'),
          formatIcmpResponse(checkResult.checkRunData.response),
        ])
      }
      if (checkResult.checkRunData?.response?.error) {
        result.push([
          formatSectionTitle('Connection Error'),
          formatConnectionError(checkResult.checkRunData?.response?.error),
        ])
      }
      if (!checkResult.checkRunData?.requestError && checkResult.checkRunData?.assertions?.length) {
        result.push([
          formatSectionTitle('Assertions'),
          formatAssertions(checkResult.checkRunData.assertions),
        ])
      }
    }
  }
  if (checkResult.checkType === 'MCP') {
    const data = checkResult.checkRunData
    if (data?.requestError) {
      result.push([
        formatSectionTitle('Request Error'),
        printable(data.requestError),
      ])
    }
    if (data?.negotiation) {
      result.push([
        formatSectionTitle('MCP Server'),
        formatMcpNegotiation(data.negotiation, data.session),
      ])
    }
    if (data?.steps?.length) {
      result.push([
        formatSectionTitle('MCP Steps'),
        formatMcpSteps(data.steps),
      ])
      const failing = data.steps.find((step: any) => step.status === 'FAILED')
      if (failing?.assertions?.length) {
        result.push([
          formatSectionTitle(`Assertions of step ${printable(failing.key)}`),
          formatAssertions(failing.assertions),
        ])
      }
    }
    const diff = data?.catalogue?.diff
    if (diff && (diff.added?.length || diff.removed?.length || diff.changed?.length)) {
      result.push([
        formatSectionTitle('Tool Catalogue Changes'),
        formatMcpCatalogueDiff(diff),
      ])
    }
    const failedConformance = (data?.conformance?.checks ?? [])
      .filter((check: any) => check.status === 'FAIL' || check.status === 'WARN')
    if (failedConformance.length) {
      result.push([
        formatSectionTitle(`Conformance: ${data.conformance.verdict}`),
        failedConformance
          .map((check: any) => `${check.status} ${check.level} ${check.id}: ${printable(check.message ?? '')}`)
          .join('\n'),
      ])
    }
    if (data?.assertions?.length) {
      result.push([
        formatSectionTitle('Assertions'),
        formatAssertions(data.assertions),
      ])
    }
  }
  if (checkResult.logs?.length) {
    result.push([
      formatSectionTitle('Logs'),
      formatLogs(checkResult.logs),
    ])
  }
  if (checkResult.runError) {
    result.push([
      formatSectionTitle('Execution Error'),
      formatRunError(checkResult.runError),
    ])
  }
  if (checkResult.scheduleError) {
    result.push([
      formatSectionTitle('Scheduling Error'),
      formatRunError(checkResult.scheduleError),
    ])
  }
  return result.map(([title, body]) => title + '\n' + body).join('\n\n')
}

type formatAssertionsOptions = {
  truncate?: TruncateOptions
}

function formatAssertions (
  assertions: Array<AssertionLike>,
  options?: formatAssertionsOptions,
) {
  return assertions.map(assertion => formatAssertionLine(assertion, options)).join('\n')
}

function formatHttpRequest (request: any) {
  const { result: stringBody } = truncate(request.data, {
    chars: 20 * 100,
    lines: 20,
    ending: chalk.magenta('\n...truncated...'),
  })
  const headersString = Object.entries(request.headers ?? []).map(([key, val]) => `${key}: ${val}`).join('\n')
  return [
    `${request.method} ${request.url}`,
    'Headers:',
    indentString(headersString, 2),
    request.data ? 'Body:' : undefined,
    indentString(stringBody, 2),
  ].filter(Boolean).join('\n')
}

function formatHttpResponse (response: any) {
  // TODO: Provide a user for a way to see the full response. For example, write it to a file.
  const { result: stringBody } = truncate(response.body, {
    chars: 20 * 100,
    lines: 20,
    ending: chalk.magenta('\n...truncated...'),
  })
  const headersString = Object.entries(response.headers ?? []).map(([key, val]) => `${key}: ${val}`).join('\n')
  return [
    `Status Code: ${response.status} ${response.statusText}`,
    'Headers:',
    indentString(headersString, 2),
    response.body ? 'Body:' : undefined,
    indentString(stringBody, 2),
  ].filter(Boolean).join('\n')
}

type DNSRequest = {
  query: string
  recordType: string
  protocol: string
  nameServer?: string
  port?: number | null
}

function formatDnsRequest (request: DNSRequest) {
  return [
    `Query: ${request.query}`,
    `Record Type: ${request.recordType}`,
    request.nameServer ? `Name Server: ${formatHostPort(request.nameServer, request.port)}` : '',
    `Protocol: ${request.protocol}`,
  ].filter(Boolean).join('\n')
}

type NameServerInfo = {
  name?: string
  host: string
  port: number
}

function formatDnsNameServerInfo (nameServerInfo: NameServerInfo) {
  return [
    nameServerInfo.name ? `Name: ${nameServerInfo.name}` : '',
    `Server: ${formatHostPort(nameServerInfo.host, nameServerInfo.port)}`,
  ].filter(Boolean).join('\n')
}

type DNSResponse = {
  returnCode: string
  answer: string
  responseTime: number
}

function formatDnsResponse (response: DNSResponse) {
  return [
    `Return Code: ${response.returnCode}`,
    `Response Time: ${formatDuration(response.responseTime)}`,
    response.answer ? 'Answer:' : undefined,
    indentString(response.answer, 2),
  ].filter(Boolean).join('\n')
}

// IPv4 lookup for a non-existing hostname:
//
//   {
//     "code": "ENOTFOUND",
//     "syscall": "queryA",
//     "hostname": "does-not-exist.checklyhq.com"
//   }
//
// IPv6 lookup for a non-existing hostname:
//
//   {
//     "code": "ENOTFOUND",
//     "syscall": "queryAaaa",
//     "hostname": "does-not-exist.checklyhq.com"
//   }
interface DNSLookupFailureError {
  code: 'ENOTFOUND'
  syscall: string
  hostname: string
}

function isDNSLookupFailureError (error: any): error is DNSLookupFailureError {
  return error.code === 'ENOTFOUND'
    && typeof error.syscall === 'string'
    && typeof error.hostname === 'string'
}

// Connection attempt to a port that isn't open:
//
//   {
//     "errno": -111,
//     "code": "ECONNREFUSED",
//     "syscall": "connect",
//     "address": "127.0.0.1",
//     "port": 22
//   }
//
interface ConnectionRefusedError {
  code: 'ECONNREFUSED'
  errno?: number
  syscall: string
  address: string
  port: number
}

function isConnectionRefusedError (error: any): error is ConnectionRefusedError {
  return error.code === 'ECONNREFUSED'
    && typeof error.syscall === 'string'
    && typeof error.address === 'string'
    && typeof error.port === 'number'
    && typeof (error.errno ?? 0) === 'number'
}

// Connection kept open after data exchange and it timed out:
//
//   {
//     "code": "SOCKET_TIMEOUT",
//     "address": "api.checklyhq.com",
//     "port": 9999
//   }
interface SocketTimeoutError {
  code: 'SOCKET_TIMEOUT'
  address: string
  port: number
}

function isSocketTimeoutError (error: any): error is SocketTimeoutError {
  return error.code === 'SOCKET_TIMEOUT'
    && typeof error.address === 'string'
    && typeof error.port === 'number'
}

// Invalid IP address (e.g. IPv4-only hostname when IPFamily is IPv6)
//
//   {
//     "code": "ERR_INVALID_IP_ADDRESS",
//   }
interface InvalidIPAddressError {
  code: 'ERR_INVALID_IP_ADDRESS'
}

function isInvalidIPAddressError (error: any): error is InvalidIPAddressError {
  return error.code === 'ERR_INVALID_IP_ADDRESS'
}

type ICMPRequest = {
  hostname: string
  targetIp: string
  ipFamily: 'IPv4' | 'IPv6'
  pingCount: number
}

function formatIcmpRequest (request: ICMPRequest) {
  return [
    `Hostname: ${request.hostname}`,
    request.targetIp ? `Target IP: ${formatHostPort(request.targetIp)}` : '',
    `IP Family: ${request.ipFamily}`,
    `Ping Count: ${request.pingCount}`,
  ].filter(Boolean).join('\n')
}

type ICMPResponse = {
  hostname: string
  resolvedIp?: string
  ipFamily: 'IPv4' | 'IPv6'
  pingCount: number
  packetsSent: number
  packetsReceived: number
  packetSize: number
  packetLoss: number
  dnsResolutionTime: number
  latency: {
    avg: number
    min: number
    max: number
    stdDev: number
  }
  pingResults: {
    sequence: number
    type: number
    code: number
    success: boolean
    rtt: number
    ttl: number
  }[]
}

function formatLatency (value: number) {
  return `${value.toFixed(3)}ms`
}

function formatIcmpResponse (response: ICMPResponse) {
  return [
    response.resolvedIp ? `Resolved IP: ${response.resolvedIp}` : undefined,
    `Packets Sent: ${response.packetsSent}`,
    `Packets Received: ${response.packetsReceived}`,
    `Latency (min): ${formatLatency(response.latency.min)}`,
    `Latency (max): ${formatLatency(response.latency.max)}`,
    `Latency (avg): ${formatLatency(response.latency.avg)}`,
    `Latency (stdDev): ${formatLatency(response.latency.stdDev)}`,
    `Ping Results:`,
    response.pingResults.map(result => {
      if (result.success) {
        return `  ${result.sequence}: ttl=${result.ttl} time=${formatLatency(result.rtt)}`
      } else {
        return `  ${result.sequence}: N/A`
      }
    }).join('\n'),
  ].filter(Boolean).join('\n')
}

// Traceroute / gRPC / SSL diagnostics for the `checkly test` runner path. The
// runner artifact (`checkRunData.response`) mirrors the public check-results
// `response` sub-object; keys come straight off the backend (snake_case for
// traceroute hops/latency), so read defensively.

function latencyStats (obj: any): string | undefined {
  if (!obj || typeof obj !== 'object') return undefined
  const avg = obj.avgMs ?? obj.avg_ms ?? obj.avg
  const best = obj.bestMs ?? obj.best_ms ?? obj.best
  const worst = obj.worstMs ?? obj.worst_ms ?? obj.worst
  const parts = [
    typeof avg === 'number' ? `avg ${formatLatency(avg)}` : undefined,
    typeof best === 'number' ? `best ${formatLatency(best)}` : undefined,
    typeof worst === 'number' ? `worst ${formatLatency(worst)}` : undefined,
  ].filter(Boolean)
  return parts.length ? parts.join(' / ') : undefined
}

function formatTracerouteResponse (response: any) {
  const host = response.hostname
  const ip = response.resolvedIp
  const hops = Array.isArray(response.hops) ? response.hops : []
  const finalHop = latencyStats(response.finalHopLatency)
  const hopLines = hops.slice(0, 40).map((hop: any) => {
    const n = hop.hop_number ?? hop.hopNumber ?? hop.number
    const addr = hop.main_ip ?? hop.mainIp ?? hop.ip ?? '*'
    const hopHost = hop.main_host ?? hop.mainHost ?? hop.host
    const loss = hop.loss_percentage ?? hop.lossPercentage ?? hop.loss
    const rtt = latencyStats(hop.rtt)
    return [
      `  ${n != null ? String(n).padStart(2) : ' .'}`,
      hopHost ? `${addr} (${hopHost})` : addr,
      typeof loss === 'number' ? `loss ${loss.toFixed(0)}%` : undefined,
      rtt ? `rtt ${rtt}` : undefined,
    ].filter(Boolean).join('  ')
  })
  return [
    host || ip ? `Destination: ${[host, ip ? `(${ip})` : ''].filter(Boolean).join(' ')}` : undefined,
    response.protocol ? `Protocol: ${response.protocol}` : undefined,
    response.totalHops != null ? `Total Hops: ${response.totalHops}` : undefined,
    response.destinationReached != null ? `Destination Reached: ${response.destinationReached ? 'yes' : 'no'}` : undefined,
    response.truncationReason ? `Truncated: ${response.truncationReason}` : undefined,
    finalHop ? `Final Hop Latency: ${finalHop}` : undefined,
    hopLines.length ? 'Hops:' : undefined,
    ...hopLines,
  ].filter(Boolean).join('\n')
}

function formatGrpcResponse (response: any) {
  const target = [response.host ?? response.resolvedIp, response.port ? `:${response.port}` : ''].filter(Boolean).join('')
  const methods = Array.isArray(response.discoveredMethods) ? response.discoveredMethods : []
  const metadata = Array.isArray(response.metadata) ? response.metadata : []
  const metadataLines = metadata.slice(0, 20).map((m: any) => `  ${m.key ?? m.name ?? '(key)'}: ${m.value ?? ''}`)
  // The backend reports gRPC response time as `timingPhases.total` (ms); fall
  // back to a flat `responseTime` if a future artifact exposes one.
  const responseTime = response.timingPhases?.total ?? response.responseTime
  return [
    target ? `Target: ${target}` : undefined,
    response.grpcMethod ? `Method: ${response.grpcMethod}` : undefined,
    response.grpcMode ? `Mode: ${response.grpcMode}` : undefined,
    typeof responseTime === 'number' ? `Response Time: ${formatDuration(responseTime)}` : undefined,
    response.grpcStatusCode != null
      ? `Status: ${response.grpcStatusCode}${response.grpcStatusMessage ? ` ${response.grpcStatusMessage}` : ''}`
      : undefined,
    response.healthStatusLabel ? `Health: ${response.healthStatusLabel}` : undefined,
    response.responseMessage ? `Response: ${response.responseMessage}` : undefined,
    methods.length ? `Discovered Methods: ${methods.join(', ')}` : undefined,
    metadata.length ? 'Metadata:' : undefined,
    ...metadataLines,
  ].filter(Boolean).join('\n')
}

type SslResponseTimeLimits = {
  degradedResponseTime?: number
  maxResponseTime?: number
}

/**
 * Text an MCP server sent (tool names, error messages) for the terminal:
 * control characters, escape sequences included, removed.
 */
function printable (value: unknown): string {
  // eslint-disable-next-line no-control-regex
  return String(value).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
}

function formatMcpNegotiation (negotiation: any, session: any) {
  const serverInfo = negotiation.serverInfo ?? {}
  const server = [serverInfo.name, serverInfo.version].filter(Boolean).map(printable).join(' ')
  return [
    server ? `Server: ${server}` : undefined,
    negotiation.negotiatedVersion ? `Protocol Version: ${printable(negotiation.negotiatedVersion)}` : undefined,
    negotiation.path ? `Negotiation: ${negotiation.path}` : undefined,
    session?.mode ? `Session: ${session.mode}` : undefined,
  ].filter(Boolean).join('\n')
}

function formatMcpSteps (steps: any[]) {
  return steps.map(step => {
    const symbol = step.status === 'PASSED'
      ? logSymbols.success
      : step.status === 'FAILED' ? logSymbols.error : chalk.dim('-')
    const line = [
      symbol,
      printable(step.key),
      chalk.dim(step.operation),
      step.toolName ? printable(step.toolName) : undefined,
      step.reasonCode ? chalk.red(step.reasonCode) : undefined,
      typeof step.durationMs === 'number' ? chalk.dim(formatDuration(step.durationMs)) : undefined,
    ].filter(Boolean).join(' ')
    const rpcError = step.response?.jsonRpcError
    const details = [
      rpcError ? `JSON-RPC error ${rpcError.code}: ${printable(rpcError.message ?? '')}` : undefined,
      step.status === 'FAILED' && step.response?.httpStatus ? `HTTP ${step.response.httpStatus}` : undefined,
    ].filter(Boolean)
    return [line, ...details.map(detail => indentString(detail as string, 4))].join('\n')
  }).join('\n')
}

function formatMcpCatalogueDiff (diff: any) {
  const names = (list: unknown[] | undefined) => (list ?? []).map(printable).join(', ')
  return [
    diff.added?.length ? `Added: ${names(diff.added)}` : undefined,
    diff.removed?.length ? chalk.red(`Removed: ${names(diff.removed)}`) : undefined,
    ...(diff.changed ?? []).map((change: any) => {
      const label = change.breaking ? chalk.red(change.potentiallyBreaking ? ' (potentially breaking)' : ' (breaking)') : ''
      return `Changed: ${printable(change.name)} [${(change.fields ?? []).join(', ')}]${label}`
    }),
  ].filter(Boolean).join('\n')
}

function formatSslResponse (response: any, limits?: SslResponseTimeLimits) {
  const days = response.daysUntilExpiry
  const handshake = response.handshakeTimeMs
  // Explain a response-time fail/degraded verdict. The thresholds live on the
  // enclosing checkRunData (not the response artifact), so they are passed in;
  // when they are absent we simply skip the reason line.
  let responseTimeReason
  if (typeof handshake === 'number') {
    if (limits?.maxResponseTime != null && handshake > limits.maxResponseTime) {
      responseTimeReason = `Response time ${formatLatency(handshake)} exceeded max ${formatLatency(limits.maxResponseTime)}`
    } else if (limits?.degradedResponseTime != null && handshake > limits.degradedResponseTime) {
      responseTimeReason = `Response time ${formatLatency(handshake)} exceeded degraded ${formatLatency(limits.degradedResponseTime)}`
    }
  }
  // Render the security-baseline verdict/grade when the runner provides it.
  const baseline = response.securityBaseline
  let baselineLine
  if (baseline && (baseline.verdict || baseline.grade)) {
    baselineLine = `Baseline: ${[baseline.verdict, baseline.grade ? `(grade ${baseline.grade})` : ''].filter(Boolean).join(' ')}`
  }
  return [
    response.resolvedIp ? `Resolved IP: ${response.resolvedIp}` : undefined,
    response.protocol || response.cipherSuite
      ? `TLS: ${[response.protocol, response.cipherSuite].filter(Boolean).join(' / ')}`
      : undefined,
    typeof days === 'number'
      ? `Expires in: ${days < 0 ? `expired ${-days} day(s) ago` : `${days} day(s)`}`
      : undefined,
    typeof handshake === 'number' ? `Handshake: ${formatLatency(handshake)}` : undefined,
    responseTimeReason,
    response.chainTrusted != null ? `Chain Trusted: ${response.chainTrusted ? 'yes' : 'no'}` : undefined,
    response.hostnameVerified != null ? `Hostname Verified: ${response.hostnameVerified ? 'yes' : 'no'}` : undefined,
    baselineLine,
  ].filter(Boolean).join('\n')
}

function formatConnectionError (error: any) {
  if (isDNSLookupFailureError(error)) {
    const message = [
      logSymbols.error,
      `DNS lookup for "${error.hostname}" failed`,
      `(syscall: ${error.syscall})`,
    ].join(' ')
    return chalk.red(message)
  }

  if (isConnectionRefusedError(error)) {
    const message = [
      logSymbols.error,
      `Connection to "${error.address}:${error.port}" was refused`,
      `(syscall: ${error.syscall}, errno: ${error.errno ?? '<None>'})`,
    ].join(' ')
    return chalk.red(message)
  }

  if (isSocketTimeoutError(error)) {
    const message = [
      logSymbols.error,
      `Connection to "${error.address}:${error.port}" timed out (perhaps connection was never closed)`,
    ].join(' ')
    return chalk.red(message)
  }

  if (isInvalidIPAddressError(error)) {
    const message = [
      logSymbols.error,
      'Invalid IP address (perhaps hostname and IP family do not match)',
    ].join(' ')
    return chalk.red(message)
  }

  // Some other error we don't have detection for.
  if (error.code !== undefined) {
    const { code, ...extra } = error
    const detailsString = JSON.stringify(extra)
    const message = [
      logSymbols.error,
      `${code} (details: ${detailsString})`,
    ].join(' ')
    return chalk.red(message)
  }

  // If we don't even have a code, give up and output the whole thing.
  const detailsString = JSON.stringify(error)
  const message = [
    logSymbols.error,
    `Error (details: ${detailsString})`,
  ].join(' ')
  return chalk.red(message)
}

function formatLogs (logs: Array<{ level: string, msg: string, time: number }>) {
  return logs.flatMap(({ level, msg, time }) => {
    const timestamp = DateTime.fromMillis(time).toLocaleString(DateTime.TIME_24_WITH_SECONDS)
    let format = chalk.dim
    if (level === 'WARN') {
      format = chalk.dim.yellow
    } else if (level === 'ERROR') {
      format = chalk.dim.red
    }
    const [firstLine, ...remainingLines] = msg.split('\n')
    return [
      `${timestamp} ${level.padEnd(5, ' ')} ${format(firstLine)}`,
      ...remainingLines.map(line => format(line)),
    ]
  }).join('\n')
}

export function formatRunError (err: string | Error): string {
  if (typeof err === 'string') {
    return err
  } else {
    return err.message
  }
}

function formatSectionTitle (title: string): string {
  const width = process.stdout.isTTY ? process.stdout.columns : 80
  // For style reasons, we only extend the title with "----" to a maximum of 80 characters
  const targetTitleWidth = Math.min(width, 80)
  const leftPaddingLength = 6 // Account for an indent of 4 and two dashes
  // On CI, process.stdout.columns might be 0
  // We take Math.max(0, ...) to avoid a negative padding length from causing errors
  const rightPaddingLength = Math.max(0, targetTitleWidth - title.length - leftPaddingLength)
  return `──${chalk.bold(title)}${'─'.repeat(rightPaddingLength)}`
}

export function resultToCheckStatus (checkResult: any): CheckStatus {
  if (checkResult.isCancelled) {
    return CheckStatus.CANCELLED
  }
  if (checkResult.timedOut) {
    return CheckStatus.TIMED_OUT
  }
  return checkResult.hasFailures
    ? CheckStatus.FAILED
    : checkResult.isDegraded
      ? CheckStatus.DEGRADED
      : CheckStatus.SUCCESSFUL
}

export function printLn (text: string, afterLnCount = 1, beforeLnCount = 0) {
  process.stdout.write(`${'\n'.repeat(beforeLnCount)}${text}${'\n'.repeat(afterLnCount)}`)
}

// Progress output (live summaries, streamed logs) belongs on stderr so that
// stdout carries only the run's results.
export function printLnErr (text: string, afterLnCount = 1, beforeLnCount = 0) {
  process.stderr.write(`${'\n'.repeat(beforeLnCount)}${text}${'\n'.repeat(afterLnCount)}`)
}

export function getTestSessionUrl (testSessionId: string): string {
  const { baseURL, accountId } = getDefaults()
  return `${baseURL.replace(/api/, 'app')}/accounts/${accountId}/test-sessions/${testSessionId}`
}

export function getTraceUrl (traceUrl: string): string {
  return `https://trace.playwright.dev/?trace=${encodeURIComponent(traceUrl)}`
}

function formatHostPort (host: string, port?: number | null) {
  const prefix = isIPv6(host) ? `[${host}]` : host
  const suffix = port ? `:${port}` : ''
  return prefix + suffix
}
