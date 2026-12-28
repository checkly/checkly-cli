import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { stripAnsi } from '../render.js'
import { assertionSymbols } from '../assertion-line.js'

const PASS = assertionSymbols.success
const FAIL = assertionSymbols.error
import {
  formatResultDetail,
  groupAttemptsBySequence,
  extractResultErrorSummary,
  formatAttemptsSection,
} from '../check-result-detail.js'
import type { ApiCheckResult, CheckResult, PlaywrightCheckResult } from '../../rest/check-results.js'
import {
  apiCheckResult,
  apiCheckResultWithError,
  apiCheckResultWithoutRunData,
  browserCheckResultWithoutRunData,
  multiStepCheckResultWithoutRunData,
  browserCheckResult,
  browserCheckResultWithObjectErrors,
  multiStepCheckResult,
  minimalCheckResult,
  tracerouteCheckResult,
  tracerouteCheckResultDetail,
  grpcCheckResult,
  grpcCheckResultDetail,
  sslCheckResult,
  sslCheckResultDetail,
} from './__fixtures__/fixtures.js'

// Pin time for formatDate used in result detail
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2025-06-15T12:05:00.000Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('formatResultDetail', () => {
  describe('API check result', () => {
    it('renders terminal output', () => {
      const result = stripAnsi(formatResultDetail(apiCheckResult, 'terminal'))
      expect(result).toMatchSnapshot('api-result-detail-terminal')
    })

    it('renders markdown output', () => {
      const result = formatResultDetail(apiCheckResult, 'md')
      expect(result).toMatchSnapshot('api-result-detail-md')
    })

    it('contains request and response sections in terminal', () => {
      const result = stripAnsi(formatResultDetail(apiCheckResult, 'terminal'))
      expect(result).toContain('REQUEST')
      expect(result).toContain('RESPONSE')
      expect(result).toContain('GET')
      expect(result).toContain('https://api.example.com/health')
      expect(result).toContain('200')
      expect(result).toContain('TIMING')
      expect(result).toContain('ASSERTIONS')
    })
  })

  describe('API check result with requestError and jobLog', () => {
    it('renders ERROR section when requestError is set', () => {
      const result = stripAnsi(formatResultDetail(apiCheckResultWithError, 'terminal'))
      expect(result).toContain('ERROR')
      expect(result).toContain('ECONNREFUSED')
    })

    it('renders request body when present', () => {
      const result = stripAnsi(formatResultDetail(apiCheckResultWithError, 'terminal'))
      expect(result).toContain('Body:')
      expect(result).toContain('"query"')
    })

    it('renders jobLog from object with phases', () => {
      const result = stripAnsi(formatResultDetail(apiCheckResultWithError, 'terminal'))
      expect(result).toContain('JOB LOG')
      expect(result).toContain('Setting up request')
      expect(result).toContain('ECONNREFUSED')
    })

    it('omits TIMING section when timingPhases is null', () => {
      const result = stripAnsi(formatResultDetail(apiCheckResultWithError, 'terminal'))
      expect(result).not.toContain('TIMING')
    })

    it('renders terminal snapshot', () => {
      const result = stripAnsi(formatResultDetail(apiCheckResultWithError, 'terminal'))
      expect(result).toMatchSnapshot('api-result-with-error-terminal')
    })
  })

  describe('why a result failed', () => {
    const terminal = (result: CheckResult) => stripAnsi(formatResultDetail(result, 'terminal'))
    const failed = { ...minimalCheckResult, hasFailures: true }
    const api = (fields: Partial<ApiCheckResult>): CheckResult =>
      ({ ...failed, apiCheckResult: { ...apiCheckResult.apiCheckResult!, assertions: [], ...fields } })
    const answered = (status: number, statusText: string) =>
      ({ response: { ...apiCheckResult.apiCheckResult!.response!, status, statusText } })
    // As the API returns them: every assertion carries `error`, empty when it passed.
    const failedAssertion = {
      source: 'STATUS_CODE',
      property: '',
      regex: null,
      comparison: 'EQUALS',
      target: '200',
      error: 'Expected 500 to equal 200',
      actual: 500,
    }
    const passedAssertion = { ...failedAssertion, comparison: 'LESS_THAN', target: '501', error: '' }

    it.each(['terminal', 'md'] as const)('marks the failed API assertion and shows what came back (%s)', format => {
      const result = api({ ...answered(500, '500 Internal Server Error'), assertions: [failedAssertion, passedAssertion] })
      const output = stripAnsi(formatResultDetail(result, format))
      expect(output).toContain(`${FAIL} status code equals target "200". Received: 500.`)
      expect(output).toContain(`${PASS} status code is less than target "501". Received: 500.`)
      expect(output).not.toContain('Reason')
      expect(extractResultErrorSummary(result)).toBe('status code equals target "200". Received: 500.')
    })

    it('leaves out API assertions of a request that got no response', () => {
      const result = api({ ...answered(0, ''), requestError: 'connect ECONNREFUSED', assertions: [passedAssertion] })
      expect(terminal(result)).not.toContain('ASSERTIONS')
      expect(formatResultDetail(result, 'md')).toContain('## Error\n- connect ECONNREFUSED')
    })

    it('keeps API assertions when only the teardown script failed', () => {
      const output = terminal(api({ requestError: 'teardown threw', assertions: [passedAssertion] }))
      expect(output).toContain(`${PASS} status code is less than`)
      expect(output).toContain('teardown threw')
    })

    it('gives the status code as the reason when no assertion failed', () => {
      const result = api({ ...answered(404, '404 Not Found'), assertions: [passedAssertion] })
      expect(terminal(result)).toMatch(/Reason:\s+HTTP 404 Not Found/)
      expect(formatResultDetail(result, 'md')).toContain('| Reason | HTTP 404 Not Found |')
      expect(extractResultErrorSummary(result)).toBe('HTTP 404 Not Found')
    })

    it('gives the response time limit as the reason', () => {
      const result = { ...failed, overMaxResponseTime: true, responseTime: 5200 }
      expect(terminal(result)).toMatch(/Reason:\s+Response time 5\.20s reached the limit set on the check/)
      const both = { ...api(answered(500, '500 Internal Server Error')), overMaxResponseTime: true, responseTime: 5200 }
      expect(terminal(both)).toMatch(/reached the limit set on the check, HTTP 500 Internal Server Error/)
    })

    it('gives the error of a check that could not run as the reason', () => {
      const result = { ...failed, hasErrors: true, scheduleError: 'setup script threw' }
      expect(terminal(result)).toMatch(/Reason:\s+setup script threw/)
      expect(extractResultErrorSummary(result)).toBe('setup script threw')
    })

    it('gives the error of a check that could not run when it is stored as cancelled', () => {
      const result = { ...minimalCheckResult, isCancelled: true, scheduleError: 'Failed to replace variables' }
      expect(terminal(result)).toMatch(/Status:\s+cancelled\nReason:\s+Failed to replace variables/)
    })

    it.each(['terminal', 'md'] as const)('marks no assertion as passed when a failed one has no error (%s)', format => {
      const result = api({ ...answered(200, '200 OK'), assertions: [{ ...passedAssertion, actual: 200 }] })
      const output = stripAnsi(formatResultDetail(result, format))
      expect(output).toContain('An assertion failed, but the result doesn\'t say which')
      expect(output).toContain('STATUS_CODE LESS_THAN 501')
      expect(output).not.toContain(PASS)
    })

    it.each([
      ['a passing result', { ...api(answered(404, '404 Not Found')), hasFailures: false }],
      ['a cancelled result', { ...api(answered(404, '404 Not Found')), isCancelled: true }],
      ['a running result', { ...api(answered(404, '404 Not Found')), status: 'RUNNING' as const }],
      ['a failure nothing explains', api(answered(200, '200 OK'))],
    ])('gives no reason for %s', (_, result) => {
      expect(terminal(result)).not.toContain('Reason')
    })

    it.each([
      [{ statusCode: 404, statusText: '404 Not Found', requestError: null }, 'HTTP 404 Not Found'],
      [{ statusCode: 200, statusText: '200 OK' }, 'HTTP 200 OK doesn\'t meet the status code assertion of the check'],
    ])('explains a failed URL monitor from its status code', (urlCheckResult, reason) => {
      const result = { ...failed, urlCheckResult }
      expect(formatResultDetail(result, 'md')).toContain(`| Reason | ${reason} |`)
      expect(terminal(result)).toMatch(new RegExp(`RESPONSE\\nStatus:\\s+${urlCheckResult.statusCode} `))
    })

    it('shows the request error of a URL monitor without a response', () => {
      const requestError = 'getaddrinfo ENOTFOUND example.invalid'
      const result = { ...failed, urlCheckResult: { statusCode: 0, statusText: '', requestError } }
      expect(terminal(result)).toContain(`no response\n\nERROR\n  ${requestError}`)
      expect(formatResultDetail(result, 'md')).toContain(`**no response**\n\n## Error\n- ${requestError}`)
      expect(extractResultErrorSummary(result)).toBe(requestError)
    })

    describe('Playwright check suite', () => {
      const message = 'Error: expect(received).toBe(expected)\n\nExpected: 3\nReceived: 2'
      const error = {
        projectName: 'chromium',
        suitePath: ['cart.spec.ts', 'cart'],
        testTitle: 'adds up',
        testFile: 'cart.spec.ts',
        error: { message },
      }
      const suite = (playwrightCheckResult: PlaywrightCheckResult): CheckResult =>
        ({ ...failed, playwrightCheckResult })

      it('renders each error once, with its test', () => {
        const other = { ...error, testTitle: 'empties', projectName: 'firefox' }
        const result = suite({ errors: [error, error, other] })
        expect(terminal(result)).toMatchSnapshot('playwright-result-detail-terminal')
        expect(formatResultDetail(result, 'md')).toMatchSnapshot('playwright-result-detail-md')
        expect(extractResultErrorSummary(result)).toBe(message)
      })

      it('renders an error from outside a test', () => {
        const location = { file: '/check/setup.ts', line: 3, column: 1 }
        expect(terminal(suite({ errors: [{ location, error: { message: 'boom' } }] })))
          .toContain(`${FAIL} /check/setup.ts:3\n    boom`)
        expect(terminal(suite({ errors: [{ error: { message: 'npm ci failed' } }] })))
          .toContain('ERRORS\n\n    npm ci failed')
      })

      it('cuts a long error and a long list, and says so', () => {
        const long = { ...error, error: { message: Array.from({ length: 35 }, (_, i) => `line ${i}`).join('\n') } }
        const many = Array.from({ length: 11 }, (_, i) => ({ ...error, testTitle: `test ${i}` }))
        expect(terminal(suite({ errors: [long] }))).toContain('(5 more lines, use --output json to see them)')
        const output = terminal(suite({ errors: many }))
        expect(output).not.toContain('test 10')
        expect(output).toContain('(1 more errors, use --output json to see them)')
      })

      it('says that a run with errors passed', () => {
        expect(terminal({ ...suite({ errors: [error] }), hasFailures: false })).toContain('The run passed all the same')
      })

      it('does not call a cancelled run passed', () => {
        const errors = [{ error: { message: 'Run cancelled' } }]
        const output = terminal({ ...suite({ errors }), hasFailures: false, isCancelled: true })
        expect(output).toMatch(/Status:\s+cancelled/)
        expect(output).toContain('Run cancelled')
        expect(output).not.toContain('pass')
      })

      it('falls back to the log when no error was recorded', () => {
        const jobLog = Array.from({ length: 60 }, (_, time) => ({ time, msg: `line ${time}.`, level: 'INFO' }))
        for (const format of ['terminal', 'md'] as const) {
          const output = stripAnsi(formatResultDetail(suite({ errors: [], jobLog }), format))
          expect(output).toContain('INFO line 59.')
          expect(output).not.toContain('line 9.')
        }
        expect(terminal({ ...suite({ errors: null, jobLog }), hasFailures: false })).not.toContain('JOB LOG')
        expect(terminal(suite({ jobLog: 'not parsed' as any }))).not.toContain('JOB LOG')
      })
    })

    it('renders the errors of a multi-step result in markdown', () => {
      expect(formatResultDetail(multiStepCheckResult, 'md')).toContain('## Errors\n- ')
    })
  })

  describe('Result without run data', () => {
    it.each(['terminal', 'md'] as const)('renders only the top-level fields in %s output', format => {
      const withoutSubResult = { ...apiCheckResultWithoutRunData, apiCheckResult: null }
      expect(formatResultDetail(apiCheckResultWithoutRunData, format))
        .toBe(formatResultDetail(withoutSubResult, format))
    })

    it('shows a running result as running, with no response time', () => {
      const result = formatResultDetail(apiCheckResultWithoutRunData, 'md')
      expect(result).toContain('| Status | running |')
      expect(result).toContain('| Response time | - |')
    })

    it('shows a cancelled result as cancelled', () => {
      const result = formatResultDetail({ ...apiCheckResultWithoutRunData, status: 'CANCELLED' }, 'md')
      expect(result).toContain('| Status | cancelled |')
    })

    it.each([
      ['browser', browserCheckResultWithoutRunData],
      ['multi-step', multiStepCheckResultWithoutRunData],
    ])('shows a running %s result as running', (_, result) => {
      expect(stripAnsi(formatResultDetail(result, 'terminal'))).toMatch(/Status:\s+running/)
      expect(formatResultDetail(result, 'md')).toContain('| Status | running |')
    })

    it('keeps the outcome of a finished test session result', () => {
      const result = formatResultDetail({ ...apiCheckResult, status: 'FAILED', hasErrors: true }, 'md')
      expect(result).toContain('| Status | failed |')
    })
  })

  describe('Browser check result', () => {
    it('renders terminal output', () => {
      const result = stripAnsi(formatResultDetail(browserCheckResult, 'terminal'))
      expect(result).toMatchSnapshot('browser-result-detail-terminal')
    })

    it('renders markdown output', () => {
      const result = formatResultDetail(browserCheckResult, 'md')
      expect(result).toMatchSnapshot('browser-result-detail-md')
    })

    it('includes web vitals, errors, and assets in terminal', () => {
      const result = stripAnsi(formatResultDetail(browserCheckResult, 'terminal'))
      expect(result).toContain('BROWSER RESULT')
      expect(result).toContain('WEB VITALS')
      expect(result).toContain('ERRORS')
      expect(result).toContain('ASSETS')
      expect(result).toContain('screenshot')
      expect(result).toContain('trace')
      expect(result).toContain('video')
    })
  })

  describe('Browser check result with object errors', () => {
    it('renders error message instead of [object Object]', () => {
      const result = stripAnsi(formatResultDetail(browserCheckResultWithObjectErrors, 'terminal'))
      expect(result).toContain('ERRORS')
      expect(result).toContain('expect(received).toBe(expected)')
      expect(result).not.toContain('[object Object]')
    })

    it('renders error message in markdown', () => {
      const result = formatResultDetail(browserCheckResultWithObjectErrors, 'md')
      expect(result).toContain('expect(received).toBe(expected)')
      expect(result).not.toContain('[object Object]')
    })
  })

  describe('Multi-step check result', () => {
    it('renders terminal output', () => {
      const result = stripAnsi(formatResultDetail(multiStepCheckResult, 'terminal'))
      expect(result).toMatchSnapshot('multistep-result-detail-terminal')
    })

    it('includes errors, job log, and assets in terminal', () => {
      const result = stripAnsi(formatResultDetail(multiStepCheckResult, 'terminal'))
      expect(result).toContain('MULTI-STEP RESULT')
      expect(result).toContain('ERRORS')
      expect(result).toContain('Payment step failed')
      expect(result).toContain('JOB LOG')
      expect(result).toContain('ASSETS')
    })
  })

  describe('Retry attempts', () => {
    const baseRow = (overrides: Partial<CheckResult>): CheckResult => ({
      id: 'r',
      checkId: 'check-1',
      name: 'Login flow',
      hasFailures: false,
      hasErrors: false,
      isDegraded: null,
      overMaxResponseTime: null,
      runLocation: 'eu-west-1',
      startedAt: '2025-06-15T12:00:00.000Z',
      stoppedAt: '2025-06-15T12:00:04.000Z',
      created_at: '2025-06-15T12:00:04.000Z',
      responseTime: 4000,
      checkRunId: 1,
      attempts: 0,
      resultType: 'FINAL',
      sequenceId: 'seq-1',
      ...overrides,
    })

    describe('groupAttemptsBySequence', () => {
      it('keeps only matching sequenceId, ordered oldest-first', () => {
        const rows = [
          baseRow({ id: 'final', resultType: 'FINAL', startedAt: '2025-06-15T12:00:08.000Z' }),
          baseRow({ id: 'attempt-1', resultType: 'ATTEMPT', startedAt: '2025-06-15T12:00:00.000Z' }),
          baseRow({ id: 'other-seq', sequenceId: 'seq-2', startedAt: '2025-06-15T12:00:02.000Z' }),
          baseRow({ id: 'attempt-2', resultType: 'ATTEMPT', startedAt: '2025-06-15T12:00:04.000Z' }),
        ]
        const grouped = groupAttemptsBySequence(rows, 'seq-1')
        expect(grouped.map(r => r.id)).toEqual(['attempt-1', 'attempt-2', 'final'])
      })

      it('returns an empty array when no rows match', () => {
        expect(groupAttemptsBySequence([baseRow({ sequenceId: 'seq-9' })], 'seq-1')).toEqual([])
      })
    })

    describe('extractResultErrorSummary', () => {
      it('prefers an API requestError', () => {
        const row = baseRow({ apiCheckResult: { requestError: 'connect ECONNREFUSED' } as any })
        expect(extractResultErrorSummary(row)).toBe('connect ECONNREFUSED')
      })

      it('falls back to the first browser error', () => {
        const row = baseRow({ browserCheckResult: { errors: ['Timeout 30000ms exceeded'] } as any })
        expect(extractResultErrorSummary(row)).toBe('Timeout 30000ms exceeded')
      })

      it('falls back to status flags when no message is present', () => {
        expect(extractResultErrorSummary(baseRow({ hasFailures: true }))).toBe('failed')
        expect(extractResultErrorSummary(baseRow({ hasErrors: true }))).toBe('error')
      })

      it('returns an empty string for a clean result', () => {
        expect(extractResultErrorSummary(baseRow({}))).toBe('')
      })

      it('does not call a cancelled result failed', () => {
        expect(extractResultErrorSummary(baseRow({ isCancelled: true, hasFailures: true }))).toBe('')
      })
    })

    describe('formatAttemptsSection', () => {
      const sequence = [
        baseRow({
          id: 'attempt-1',
          resultType: 'ATTEMPT',
          hasFailures: true,
          responseTime: 3900,
          startedAt: '2025-06-15T12:00:00.000Z',
          browserCheckResult: { errors: ['Timeout 30000ms exceeded'] } as any,
        }),
        baseRow({
          id: 'attempt-2',
          resultType: 'ATTEMPT',
          hasFailures: true,
          responseTime: 4000,
          startedAt: '2025-06-15T12:00:05.000Z',
          browserCheckResult: { errors: ['Timeout 30000ms exceeded'] } as any,
        }),
        baseRow({
          id: 'final',
          resultType: 'FINAL',
          responseTime: 4200,
          startedAt: '2025-06-15T12:00:10.000Z',
        }),
      ]

      it('renders a terminal table with run numbers, statuses, and a final marker', () => {
        const out = stripAnsi(formatAttemptsSection(sequence, 'terminal', { finalId: 'final' }))
        expect(out).toContain('ATTEMPTS')
        expect(out).toContain('1')
        expect(out).toContain('2')
        expect(out).toContain('3 (FINAL)')
        expect(out).toContain('failed')
        expect(out).toContain('passed')
        expect(out).toContain('Timeout 30000ms exceeded')
        expect(out).toContain('eu-west-1')
      })

      it('renders a markdown table with a (final) marker', () => {
        const out = formatAttemptsSection(sequence, 'md', { finalId: 'final' })
        expect(out).toContain('## Attempts')
        expect(out).toContain('3 (FINAL)')
        expect(out).toContain('Timeout 30000ms exceeded')
        expect(out).toContain('—')
      })

      it.each(['terminal', 'md'] as const)('marks a cancelled attempt (%s)', format => {
        const out = stripAnsi(formatAttemptsSection([baseRow({ isCancelled: true, hasFailures: true })], format))
        expect(out).toContain('cancelled')
        expect(out).not.toMatch(/passed|failed/)
      })

      it('returns an empty string for no attempts', () => {
        expect(formatAttemptsSection([], 'terminal')).toBe('')
      })
    })
  })

  describe('Minimal result (no sub-result)', () => {
    it('renders only top-level fields in terminal', () => {
      const result = stripAnsi(formatResultDetail(minimalCheckResult, 'terminal'))
      expect(result).toContain('Heartbeat Check')
      expect(result).toContain('passed')
      expect(result).toContain('eu-west-1')
      expect(result).toContain('50ms')
      expect(result).not.toContain('REQUEST')
      expect(result).not.toContain('BROWSER RESULT')
      expect(result).not.toContain('MULTI-STEP RESULT')
    })

    it('renders only top-level fields in markdown', () => {
      const result = formatResultDetail(minimalCheckResult, 'md')
      expect(result).toContain('# Heartbeat Check')
      expect(result).toContain('passed')
      expect(result).not.toContain('## Request')
      expect(result).not.toContain('## Browser')
    })
  })

  describe('Traceroute check result', () => {
    it('renders terminal snapshot', () => {
      const result = stripAnsi(formatResultDetail(tracerouteCheckResult, 'terminal'))
      expect(result).toMatchSnapshot('traceroute-result-detail-terminal')
    })

    it('renders markdown snapshot', () => {
      const result = formatResultDetail(tracerouteCheckResult, 'md')
      expect(result).toMatchSnapshot('traceroute-result-detail-md')
    })

    it('surfaces the diagnostic block for a failed run (terminal)', () => {
      const result = stripAnsi(formatResultDetail(tracerouteCheckResult, 'terminal'))
      expect(result).toContain('TRACEROUTE RESULT')
      expect(result).toContain('unreachable.example.com')
      expect(result).toContain('203.0.113.10')
      expect(result).toContain('Hops:')
      expect(result).toContain('30')
      expect(result).toContain('Reached:')
      expect(result).toContain('no')
      expect(result).toContain('max-hops')
      expect(result).toContain('HOPS')
      expect(result).toContain('gateway.local')
      expect(result).toContain('loss 100%')
    })

    it('surfaces the diagnostic block in markdown', () => {
      const result = formatResultDetail(tracerouteCheckResult, 'md')
      expect(result).toContain('## Traceroute Result')
      expect(result).toContain('**Hops:** 30')
      expect(result).toContain('**Truncated:** max-hops')
    })

    it('renders the assertions section (terminal)', () => {
      const result = stripAnsi(formatResultDetail(tracerouteCheckResult, 'terminal'))
      expect(result).toContain('ASSERTIONS')
      expect(result).toContain(`${FAIL} latency property "avg" is less than target "20". Received: 24.1.`)
      expect(result).toContain(`${PASS} response time is less than target "5000". Received: 1000.`)
    })

    it('renders the assertions section (markdown)', () => {
      const result = formatResultDetail(tracerouteCheckResult, 'md')
      expect(result).toContain('## Assertions')
      expect(result).toContain(`- ${FAIL} latency property "avg" is less than target "20". Received: 24.1.`)
      expect(result).toContain(`- ${PASS} response time is less than target "5000". Received: 1000.`)
      // Markdown must stay ANSI-free.
      expect(result).toBe(stripAnsi(result))
    })

    it('renders the probe protocol and DNS timing (terminal)', () => {
      const result = stripAnsi(formatResultDetail(tracerouteCheckResult, 'terminal'))
      expect(result).toContain('Probe protocol:')
      expect(result).toContain('ICMP')
      expect(result).toContain('TIMING')
      expect(result).toContain('DNS:')
    })

    it('renders the probe protocol and DNS timing (markdown)', () => {
      const result = formatResultDetail(tracerouteCheckResult, 'md')
      expect(result).toContain('**Probe protocol:** ICMP')
      expect(result).toContain('## Timing')
      expect(result).toContain('- **DNS:**')
    })
  })

  describe('gRPC check result', () => {
    it('renders terminal snapshot', () => {
      const result = stripAnsi(formatResultDetail(grpcCheckResult, 'terminal'))
      expect(result).toMatchSnapshot('grpc-result-detail-terminal')
    })

    it('renders markdown snapshot', () => {
      const result = formatResultDetail(grpcCheckResult, 'md')
      expect(result).toMatchSnapshot('grpc-result-detail-md')
    })

    it('surfaces the diagnostic block for a failed run (terminal)', () => {
      const result = stripAnsi(formatResultDetail(grpcCheckResult, 'terminal'))
      expect(result).toContain('GRPC RESULT')
      expect(result).toContain('grpc.example.com')
      expect(result).toContain('grpc.health.v1.Health/Check')
      expect(result).toContain('Status:')
      expect(result).toContain('14 connection refused')
      expect(result).toContain('Health:')
      expect(result).toContain('NOT_SERVING')
      expect(result).toContain('grpc.health.v1.Health/Watch')
      expect(result).toContain('content-type')
    })

    it('surfaces the diagnostic block in markdown', () => {
      const result = formatResultDetail(grpcCheckResult, 'md')
      expect(result).toContain('## gRPC Result')
      expect(result).toContain('**Status:** 14 connection refused')
      expect(result).toContain('**Health:** NOT_SERVING')
    })

    it('renders the assertions section with humanized sources (terminal)', () => {
      const result = stripAnsi(formatResultDetail(grpcCheckResult, 'terminal'))
      expect(result).toContain('ASSERTIONS')
      expect(result).toContain(`${FAIL} status code equals target "0". Received: 14.`)
      expect(result).toContain(`${PASS} health check status equals target "NOT_SERVING". Received: NOT_SERVING.`)
      expect(result).not.toContain('GRPC_STATUS_CODE')
    })

    it('renders the assertions section (markdown)', () => {
      const result = formatResultDetail(grpcCheckResult, 'md')
      expect(result).toContain('## Assertions')
      expect(result).toContain(`- ${FAIL} status code equals target "0". Received: 14.`)
      expect(result).toContain(`- ${PASS} health check status equals target "NOT_SERVING". Received: NOT_SERVING.`)
      expect(result).toBe(stripAnsi(result))
    })

    it('renders the gRPC timing breakdown (terminal + markdown)', () => {
      const term = stripAnsi(formatResultDetail(grpcCheckResult, 'terminal'))
      expect(term).toContain('TIMING')
      expect(term).toContain('DNS:')
      expect(term).toContain('Connect:')
      expect(term).toContain('Total:')
      const md = formatResultDetail(grpcCheckResult, 'md')
      expect(md).toContain('## Timing')
      expect(md).toContain('| Connect |')
      expect(md).toContain('| **Total** |')
    })

    it('renders Received for falsy actual values (0 / false)', () => {
      const base = grpcCheckResult.grpcCheckResult!
      const detail = {
        ...base,
        assertions: [
          { order: 0, source: 'GRPC_STATUS_CODE', property: '', comparison: 'GREATER_THAN', target: '5', regex: null, error: 'Expected 0 to be above 5', actual: 0 },
          { order: 1, source: 'GRPC_HEALTHCHECK_STATUS', property: '', comparison: 'EQUALS', target: 'true', regex: null, error: 'Expected false to equal true', actual: false },
        ],
      }
      const res = { ...grpcCheckResult, grpcCheckResult: detail }
      const result = stripAnsi(formatResultDetail(res, 'terminal'))
      expect(result).toContain('Received: 0.')
      expect(result).toContain('Received: false.')
    })
  })

  describe('SSL check result', () => {
    it('renders terminal snapshot', () => {
      const result = stripAnsi(formatResultDetail(sslCheckResult, 'terminal'))
      expect(result).toMatchSnapshot('ssl-result-detail-terminal')
    })

    it('renders markdown snapshot', () => {
      const result = formatResultDetail(sslCheckResult, 'md')
      expect(result).toMatchSnapshot('ssl-result-detail-md')
    })

    it('surfaces the diagnostic block for a failed run (terminal)', () => {
      const result = stripAnsi(formatResultDetail(sslCheckResult, 'terminal'))
      expect(result).toContain('SSL RESULT')
      expect(result).toContain('TLS 1.3')
      expect(result).toContain('TLS_AES_256_GCM_SHA384')
      expect(result).toContain('Expires in:')
      expect(result).toContain('expired 5 day(s) ago')
      expect(result).toContain('Chain trusted:')
      expect(result).toContain('Baseline:')
      expect(result).toContain('FAIL')
      expect(result).toContain('grade C')
      expect(result).toContain('Failure:')
      expect(result).toContain('expired')
    })

    it('surfaces the diagnostic block in markdown', () => {
      const result = formatResultDetail(sslCheckResult, 'md')
      expect(result).toContain('## SSL Result')
      expect(result).toContain('**Expires in:** expired 5 day(s) ago')
      expect(result).toContain('**Failure:** expired')
    })

    it('renders the assertions section with the failure reason (terminal)', () => {
      const result = stripAnsi(formatResultDetail(sslCheckResult, 'terminal'))
      expect(result).toContain('ASSERTIONS')
      expect(result).toContain(`${FAIL} CERT_EXPIRES_IN_DAYS is greater than target "99999". Received: 52.`)
      expect(result).toContain(`${PASS} CERT_NOT_EXPIRED equals target "true". Received: true.`)
    })

    it('renders the assertions section (markdown)', () => {
      const result = formatResultDetail(sslCheckResult, 'md')
      expect(result).toContain('## Assertions')
      expect(result).toContain(`- ${FAIL} CERT_EXPIRES_IN_DAYS is greater than target "99999". Received: 52.`)
      expect(result).toContain(`- ${PASS} CERT_NOT_EXPIRED equals target "true". Received: true.`)
      expect(result).toBe(stripAnsi(result))
    })

    it('renders the certificate section (terminal)', () => {
      const result = stripAnsi(formatResultDetail(sslCheckResult, 'terminal'))
      expect(result).toContain('CERTIFICATE')
      expect(result).toContain('Subject CN:')
      expect(result).toContain('expired.example.com')
      expect(result).toContain('Issuer CN:')
      expect(result).toContain('Example Issuing CA')
      expect(result).toContain('Valid:')
      expect(result).toContain('2026-01-01T00:00:00Z → 2026-07-01T00:00:00Z')
      expect(result).toContain('Key:')
      expect(result).toContain('ECDSA 256-bit')
      expect(result).toContain('Signature:')
      expect(result).toContain('ECDSA-SHA256')
      expect(result).toContain('SHA-256:')
      expect(result).toContain('beab14cf39678fda0ef1606eedb818c2298ba2cc7a00886e7dc2d2410f24cd35')
      expect(result).toContain('SANs:')
      expect(result).toContain('www.expired.example.com')
      expect(result).toContain('OCSP stapled:')
    })

    it('renders the certificate section (markdown)', () => {
      const result = formatResultDetail(sslCheckResult, 'md')
      expect(result).toContain('## Certificate')
      expect(result).toContain('- **Subject CN:** expired.example.com')
      expect(result).toContain('- **Issuer CN:** Example Issuing CA')
      expect(result).toContain('- **Valid:** 2026-01-01T00:00:00Z → 2026-07-01T00:00:00Z')
      expect(result).toContain('- **Key:** ECDSA 256-bit')
      expect(result).toContain('- **SHA-256:** `beab14cf39678fda0ef1606eedb818c2298ba2cc7a00886e7dc2d2410f24cd35`')
      expect(result).toContain('- **OCSP stapled:** no')
      expect(result).toBe(stripAnsi(result))
    })

    it('renders the per-rule security baseline (terminal)', () => {
      const result = stripAnsi(formatResultDetail(sslCheckResult, 'terminal'))
      expect(result).toContain('SECURITY BASELINE')
      expect(result).toContain(`${PASS} min TLS version`)
      expect(result).toContain(`${FAIL} weak cipher suite`)
      expect(result).toContain(`${PASS} recommended TLS version`)
      // The one-line summary is still present in the RESULT block.
      expect(result).toContain('Baseline:')
    })

    it('renders the per-rule security baseline (markdown)', () => {
      const result = formatResultDetail(sslCheckResult, 'md')
      expect(result).toContain('## Security Baseline')
      expect(result).toContain(`- ${PASS} min TLS version`)
      expect(result).toContain(`- ${FAIL} weak cipher suite`)
      expect(result).toContain(`- ${PASS} SCT present`)
      expect(result).toBe(stripAnsi(result))
    })

    it('caps SANs with a +N more suffix', () => {
      const base = sslCheckResult.sslCheckResult!
      const detail = {
        ...base,
        response: {
          ...base.response,
          certificate: {
            ...(base.response!.certificate as Record<string, unknown>),
            sans: Array.from({ length: 13 }, (_, i) => `alt${i}.example.com`),
          },
        },
      }
      const res = { ...sslCheckResult, sslCheckResult: detail }
      const result = stripAnsi(formatResultDetail(res, 'terminal'))
      expect(result).toContain('alt0.example.com')
      expect(result).toContain('alt9.example.com')
      expect(result).toContain('+3 more')
      expect(result).not.toContain('alt10.example.com')
    })

    it('renders self-signed and CA flags when set', () => {
      const base = sslCheckResult.sslCheckResult!
      const detail = {
        ...base,
        response: {
          ...base.response,
          certificate: {
            ...(base.response!.certificate as Record<string, unknown>),
            selfSigned: true,
            isCA: true,
          },
        },
      }
      const res = { ...sslCheckResult, sslCheckResult: detail }
      const result = stripAnsi(formatResultDetail(res, 'terminal'))
      expect(result).toContain('Self-signed:')
      expect(result).toContain('CA:')
    })

    it('renders a scalar baseline rule as key: value', () => {
      const base = sslCheckResult.sslCheckResult!
      const detail = {
        ...base,
        response: {
          ...base.response,
          securityBaseline: {
            ...(base.response!.securityBaseline as Record<string, unknown>),
            minTLSVersion: 'TLS1.2',
          },
        },
      }
      const res = { ...sslCheckResult, sslCheckResult: detail }
      const term = stripAnsi(formatResultDetail(res, 'terminal'))
      expect(term).toContain('min TLS version: TLS1.2')
      const md = formatResultDetail(res, 'md')
      expect(md).toContain('min TLS version: TLS1.2')
      expect(md).toBe(stripAnsi(md))
    })
  })

  describe('assertions on a request error', () => {
    const requestError = 'dial tcp 203.0.113.10:443: connect: connection refused'

    // An assertion the request never got far enough to evaluate: the backend returns
    // it with no `error`, which renders as a passing assertion unless suppressed.
    const unevaluated = [
      {
        order: 0,
        source: 'RESPONSE_TIME',
        property: 'avg',
        comparison: 'LESS_THAN',
        target: '5000',
        regex: null,
        error: null,
        actual: null,
      },
    ]

    const cases: Array<[string, CheckResult]> = [
      ['traceroute', {
        ...tracerouteCheckResult,
        tracerouteCheckResult: { ...tracerouteCheckResultDetail, requestError, assertions: unevaluated },
      }],
      ['gRPC', {
        ...grpcCheckResult,
        grpcCheckResult: { ...grpcCheckResultDetail, requestError, assertions: unevaluated },
      }],
      ['SSL', {
        ...sslCheckResult,
        sslCheckResult: { ...sslCheckResultDetail, requestError, assertions: unevaluated },
      }],
    ]

    // The rendered form of `unevaluated`. SSL's SECURITY BASELINE block also uses the
    // success symbol, so match the assertion line itself rather than the symbol.
    const assertionLine = 'target "5000"'

    it.each(cases)('omits the assertions section for %s (terminal)', (_name, result) => {
      const output = stripAnsi(formatResultDetail(result, 'terminal'))
      expect(output).toContain('ERROR')
      expect(output).toContain(requestError)
      expect(output).not.toContain('ASSERTIONS')
      expect(output).not.toContain(assertionLine)
    })

    it.each(cases)('omits the assertions section for %s (markdown)', (_name, result) => {
      const output = formatResultDetail(result, 'md')
      expect(output).toContain('## Error')
      expect(output).not.toContain('## Assertions')
      expect(output).not.toContain(assertionLine)
    })

    it.each(cases)('still renders assertions for %s without a request error', (_name, result) => {
      const key = Object.keys(result).find(k => k.endsWith('CheckResult')) as keyof CheckResult
      const detail = result[key] as Record<string, unknown>
      const cleared = { ...result, [key]: { ...detail, requestError: null } } as CheckResult

      const rendered = stripAnsi(formatResultDetail(cleared, 'terminal'))
      expect(rendered).toContain('ASSERTIONS')
      expect(rendered).toContain(`${PASS} response time property "avg" is less than ${assertionLine}.`)
    })
  })
})
