import { stripAnsi } from '../formatters/render.js'
import { type AssertionLike, truncate } from '../formatters/assertion-line.js'
import { isScriptedCheckType } from '../services/abstract-check-runner.js'
import { describeConnectionError } from './util.js'

// Why a check failed, as plain data for the machine-readable reports. Read from
// the check's result, where Checkly has masked the values of secrets (but not of
// plain environment variables). Do not add values from other places, such as the
// construct's request or environment variables, which are not masked.

export type FailureError = {
  message: string
  // The failed test, for a Playwright check suite that runs several.
  testTitle?: string
  testFile?: string
  projectName?: string
}

export type FailedAssertion = {
  source: string | null
  property: string | null
  regex: string | null
  comparison: string | null
  target: unknown
  actual: unknown
  error: string
}

export type FailureReasons = {
  errors: FailureError[]
  failedAssertions: FailedAssertion[]
}

// A response body can end up in a value or a message, so cap what one entry
// adds to the report.
const MAX_VALUE_CHARS = 2000

// The runner lists no more failed tests than this.
const MAX_FAILED_TESTS = 200

function capText (value: unknown): string {
  return truncate(value, { chars: MAX_VALUE_CHARS, ending: '\n...truncated...' }).result
}

function capValue (value: unknown): unknown {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value !== 'string' && typeof value !== 'object') {
    return value
  }
  const { truncated } = truncate(value, { chars: MAX_VALUE_CHARS })
  return truncated ? capText(value) : value
}

function text (value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

// Entries are strings (run errors), Playwright test errors (`message`, or
// `value` when something other than an Error was thrown), or the errors of a
// Playwright check suite, which nest the message and name the test.
function toFailureError (entry: any): FailureError | undefined {
  const message = text(entry)
    ?? text(entry?.error?.message)
    ?? text(entry?.message)
    ?? text(entry?.stack)
    ?? text(entry?.value)
  if (!message) {
    return
  }
  const error: FailureError = { message: capText(stripAnsi(message)) }
  for (const key of ['testTitle', 'testFile', 'projectName'] as const) {
    const value = text(entry[key])
    if (value) {
      error[key] = value
    }
  }
  return error
}

function toFailedAssertion (assertion: AssertionLike): FailedAssertion {
  return {
    source: assertion.source ?? null,
    property: assertion.property || null,
    regex: assertion.regex || null,
    comparison: assertion.comparison ?? null,
    target: capValue(assertion.target),
    actual: capValue(assertion.actual),
    error: capText(assertion.error),
  }
}

function connectionErrorMessage (error: any): string {
  if (typeof error === 'string') {
    return error
  }
  if (typeof error?.message !== 'string') {
    return describeConnectionError(error)
  }
  const { message, address, port } = error
  return address ? `${message}: ${address}${port ? `:${port}` : ''}` : message
}

// A Playwright check suite reports the errors of every attempt, so drop those of
// tests that passed on a retry. Errors outside a test (global setup) have no title.
function errorsOfFailedTests (scriptErrors: any[], failedTests: unknown): any[] {
  if (!Array.isArray(failedTests) || failedTests.length >= MAX_FAILED_TESTS) {
    return scriptErrors
  }
  return scriptErrors.filter(error => !error?.testTitle || failedTests.some(test =>
    test?.title === error.testTitle && test?.projectName === (error.projectName ?? '')))
}

// The time the runner compares with the check's maximum.
function measuredTime ({ checkType, responseTime, checkRunData: data }: any): number | undefined {
  switch (checkType) {
    case 'SSL':
      return data?.response?.handshakeTimeMs
    case 'TRACEROUTE':
      return data?.response?.finalHopLatency?.avg
    default:
      return responseTime
  }
}

// The rules that fail a check without an error or a failed assertion.
function violatedRules (result: any, assertions: AssertionLike[], shouldFail: boolean): string[] {
  const { checkType, checkRunData: data } = result
  const response = data?.response
  const rules: string[] = []

  if ((checkType === 'API' || checkType === 'URL') && response?.status >= 400 && !shouldFail) {
    rules.push(`Response status code was ${response.status}.`)
  }

  // An assertion on the return code replaces the default rule.
  if (checkType === 'DNS' && response && response.returnCode !== 'NOERROR'
    && !assertions.some(({ source }) => source === 'RESPONSE_CODE')) {
    rules.push(`DNS return code was ${response.returnCode || 'unknown'}.`)
  }

  if (checkType === 'ICMP' && response?.packetLoss >= data?.maxPacketLossThreshold) {
    rules.push(`Packet loss was ${Math.round(response.packetLoss)}% (maximum: ${data.maxPacketLossThreshold}%).`)
  }

  if (checkType === 'SSL' && response?.daysUntilExpiry < 0) {
    rules.push('The certificate has expired.')
  }

  if (checkType === 'TRACEROUTE' && response?.destinationReached === false) {
    rules.push('The destination was not reached.')
  }

  const time = measuredTime(result)
  if (time !== undefined && data?.maxResponseTime > 0 && time >= data.maxResponseTime) {
    rules.push(`Response time was ${Math.round(time)}ms (maximum: ${data.maxResponseTime}ms).`)
  }

  return rules
}

// What to say when neither the result nor its data has a reason.
function missingReason ({ checkType, scriptErrors }: any): string {
  if (isScriptedCheckType(checkType) && !scriptErrors) {
    return 'The errors of this check could not be read. Only recorded results hold them (not with --no-record).'
  }
  return ['SSL', 'GRPC', 'TRACEROUTE'].includes(checkType)
    ? 'No error or failed assertion was reported. See the diagnostics of this check.'
    : 'No error or failed assertion was reported.'
}

/**
 * Collects why a check failed. Both lists are empty for a check that did not
 * fail, and never both for one that did. `check` is the construct (or the check
 * `checkly trigger` fetched) the result belongs to.
 */
export function getFailureReasons (result: any, check?: { shouldFail?: boolean }): FailureReasons {
  // A run that Checkly could not execute counts as cancelled and can say why.
  if (!result?.hasFailures && !result?.isCancelled) {
    return { errors: [], failedAssertions: [] }
  }

  const data = result.checkRunData
  const assertions: AssertionLike[] = (Array.isArray(data?.assertions) ? data.assertions : []).filter(Boolean)
  const shouldFail = check?.shouldFail ?? false

  const entries: unknown[] = [result.runError, result.scheduleError, data?.requestError]
  const connectionError = !shouldFail && data?.response?.error
  if (connectionError) {
    entries.push(connectionErrorMessage(connectionError))
  }
  if (Array.isArray(result.scriptErrors)) {
    entries.push(...errorsOfFailedTests(result.scriptErrors, data?.failedTests))
  } else if (Array.isArray(data?.failedTests)) {
    entries.push(...data.failedTests.map((test: any) =>
      ({ message: 'The test failed.', testTitle: test?.title, projectName: test?.projectName })))
  }
  entries.push(...violatedRules(result, assertions, shouldFail))

  // The same error can come from two places, or from each retry of a test.
  const errors = new Map<string, FailureError>()
  for (const entry of entries) {
    const error = toFailureError(entry)
    if (error) {
      errors.set(JSON.stringify(error), error)
    }
  }

  // Without a response, some runners still evaluate the assertions against an
  // empty one. An assertion without an error passed or was not evaluated.
  const hasResponse = !connectionError && !(data?.requestError && !data.response?.status)
  const failedAssertions = hasResponse ? assertions.filter(({ error }) => error).map(toFailedAssertion) : []

  if (errors.size === 0 && failedAssertions.length === 0 && result.hasFailures) {
    return { errors: [{ message: missingReason(result) }], failedAssertions }
  }

  return { errors: [...errors.values()], failedAssertions }
}
