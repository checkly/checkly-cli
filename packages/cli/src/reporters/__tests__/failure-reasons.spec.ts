import { describe, expect, test } from 'vitest'

import { getFailureReasons } from '../failure-reasons.js'
import { apiCheckResult } from './fixtures/api-check-result.js'

// Checkly leaves `metadata` and `overMaxResponseTime` out of the result it sends
// the CLI, so the reasons must not depend on them.
const apiResult = { ...apiCheckResult, metadata: undefined, overMaxResponseTime: undefined }

const messages = (result: any, check?: any) => getFailureReasons(result, check).errors.map(({ message }) => message)

const statusAssertion = {
  order: 0,
  source: 'STATUS_CODE',
  property: '',
  regex: null,
  comparison: 'EQUALS',
  target: '201',
}

function failedApiCheck (checkRunData: Record<string, unknown>, result: Record<string, unknown> = {}) {
  return {
    ...apiResult,
    hasFailures: true,
    ...result,
    checkRunData: { ...apiCheckResult.checkRunData, ...checkRunData },
  }
}

describe('getFailureReasons()', () => {
  test('is empty for a check that did not fail', () => {
    // A check with `shouldFail` passes with the errors it was expected to have.
    const result = { checkType: 'BROWSER', hasFailures: false, scriptErrors: [{ message: 'expected' }] }
    expect(getFailureReasons(result)).toEqual({ errors: [], failedAssertions: [] })
    expect(getFailureReasons(undefined)).toEqual({ errors: [], failedAssertions: [] })
  })

  test('lists only the assertions that failed, with the expected and the actual value', () => {
    const result = failedApiCheck({
      assertions: [
        { ...statusAssertion, error: 'expected 200 to equal 201', actual: 200 },
        { ...statusAssertion, target: '200', error: '', actual: 200 },
        {
          source: 'JSON_BODY',
          property: '$.ready',
          regex: null,
          comparison: 'EQUALS',
          target: 'true',
          error: 'expected false to equal true',
          actual: false,
        },
      ],
    })

    expect(getFailureReasons(result)).toEqual({
      errors: [],
      failedAssertions: [
        {
          source: 'STATUS_CODE',
          property: null,
          regex: null,
          comparison: 'EQUALS',
          target: '201',
          actual: 200,
          error: 'expected 200 to equal 201',
        },
        {
          source: 'JSON_BODY',
          property: '$.ready',
          regex: null,
          comparison: 'EQUALS',
          target: 'true',
          actual: false,
          error: 'expected false to equal true',
        },
      ],
    })
  })

  test('reports a request error and none of the assertions, which were not evaluated', () => {
    const result = failedApiCheck({
      requestError: 'getaddrinfo ENOTFOUND does-not-exist.checklyhq.com',
      response: { status: 0, statusText: '' },
      assertions: [statusAssertion],
    })
    expect(getFailureReasons(result)).toEqual({
      errors: [{ message: 'getaddrinfo ENOTFOUND does-not-exist.checklyhq.com' }],
      failedAssertions: [],
    })
  })

  test('reports an error status code, unless the check expects one', () => {
    const result = failedApiCheck({
      assertions: [{ ...statusAssertion, error: 'expected 404 to equal 201', actual: 404 }],
      response: { status: 404 },
    })
    expect(getFailureReasons(result).errors).toEqual([{ message: 'Response status code was 404.' }])

    const expected = getFailureReasons(result, { shouldFail: true })
    expect(expected.errors).toEqual([])
    expect(expected.failedAssertions).toHaveLength(1)
  })

  test('reports a response time over the maximum', () => {
    expect(messages(failedApiCheck({ maxResponseTime: 1000 }))).toEqual(['Response time was 1234ms (maximum: 1000ms).'])
    expect(messages(failedApiCheck({ maxResponseTime: 1234 }))).toEqual(['Response time was 1234ms (maximum: 1234ms).'])
  })

  test('reports a problem in Checkly once, also when the run counts as cancelled', () => {
    const run = { checkType: 'API', scheduleError: 'No runner', checkRunData: { requestError: 'No runner' } }
    expect(messages({ ...run, hasFailures: true })).toEqual(['No runner'])
    expect(messages({ ...run, hasFailures: false, isCancelled: true })).toEqual(['No runner'])
    expect(messages({ checkType: 'API', hasFailures: false, isCancelled: true })).toEqual([])
  })

  test('includes the error of a check that has no result', () => {
    expect(getFailureReasons({ name: 'Slow check', hasFailures: true, timedOut: true, runError: 'Reached timeout' }))
      .toEqual({ errors: [{ message: 'Reached timeout' }], failedAssertions: [] })
  })

  test('says so when a failed check has no reason', () => {
    const none = 'No error or failed assertion was reported. '
    expect(messages({ checkType: 'BROWSER', hasFailures: true })).toEqual([`${none}See the logs of this result.`])
    expect(messages({ checkType: 'API', hasFailures: true, checkRunData: { assertions: [null], response: null } }))
      .toEqual([`${none}See the logs of this result.`])
    // For example an expired certificate, which the report shows in `diagnostics`.
    expect(messages({ checkType: 'SSL', hasFailures: true, checkRunData: { response: { daysUntilExpiry: -5 } } }))
      .toEqual([`${none}See the diagnostics of this check.`])
  })

  test.each([
    [
      { code: 'ECONNREFUSED', message: 'Connection Refused (ECONNREFUSED)', address: '127.0.0.1', port: 12345 },
      'Connection Refused (ECONNREFUSED): 127.0.0.1:12345',
    ],
    [{ code: 'ERR_SOCKET_BAD_PORT', message: 'Incorrect port provided' }, 'Incorrect port provided'],
    // Older runners send the error of Node.js.
    [
      { code: 'ECONNREFUSED', syscall: 'connect', address: '127.0.0.1', port: 12345, errno: -111 },
      'Connection to "127.0.0.1:12345" was refused (syscall: connect, errno: -111)',
    ],
    ['*****', '*****'],
  ])('describes the connection error %j', (error, message) => {
    const result = { checkType: 'TCP', hasFailures: true, checkRunData: { response: { error }, assertions: null } }
    expect(messages(result)).toEqual([message])
    expect(messages(result, { shouldFail: true })).not.toContain(message)
  })

  test('reports the default rules of the other monitor types', () => {
    const dns = (assertions: unknown) => ({
      checkType: 'DNS',
      hasFailures: true,
      checkRunData: { response: { returnCode: 'NXDOMAIN' }, assertions },
    })
    expect(messages(dns(null))).toEqual(['DNS return code was NXDOMAIN.'])
    expect(messages(dns([{ source: 'RESPONSE_CODE', comparison: 'EQUALS', target: 'NOERROR', error: 'failed' }])))
      .toEqual([])
    expect(messages({
      checkType: 'ICMP',
      hasFailures: true,
      checkRunData: { response: { packetLoss: 60 }, maxPacketLossThreshold: 50 },
    })).toEqual(['Packet loss was 60% (maximum: 50%).'])
  })

  test('reports the errors of browser checks without terminal colors', () => {
    const result = {
      checkType: 'BROWSER',
      hasFailures: true,
      scriptErrors: [
        'Script timed out',
        { message: 'Error: \u001b[31mexpect(\u001b[39mlocator).toBeVisible() failed', stack: 'at line 1' },
        { value: '\'thrown string\'' },
        {},
        null,
      ],
    }
    expect(messages(result)).toEqual([
      'Script timed out',
      'Error: expect(locator).toBeVisible() failed',
      '\'thrown string\'',
    ])
  })

  test('names the failed tests of a Playwright check suite, without those that passed on retry', () => {
    const testError = (testTitle: string, projectName: string) => ({
      suitePath: ['cart.spec.ts'],
      testTitle,
      testFile: 'cart.spec.ts',
      specId: 'abc',
      projectName,
      error: { message: 'Timed out' },
    })
    const result = {
      checkType: 'PLAYWRIGHT',
      hasFailures: true,
      scriptErrors: [
        { error: { message: 'Global setup failed' }, location: { file: 'setup.ts', line: 1 } },
        testError('adds an item', 'chromium'),
        testError('adds an item', 'chromium'),
        testError('adds an item', 'firefox'),
        testError('is flaky', 'chromium'),
      ],
      checkRunData: {
        failedTests: ['chromium', 'firefox'].map(projectName => ({ title: 'adds an item', projectName })),
      },
    }
    const error = { message: 'Timed out', testTitle: 'adds an item', testFile: 'cart.spec.ts' }
    expect(getFailureReasons(result).errors).toEqual([
      { message: 'Global setup failed' },
      { ...error, projectName: 'chromium' },
      { ...error, projectName: 'firefox' },
    ])
    // Runners that predate the list of failed tests.
    expect(getFailureReasons({ ...result, checkRunData: undefined }).errors).toHaveLength(4)
  })

  test('caps long values and keeps short ones as they are', () => {
    const long = 'x'.repeat(5000)
    const actual = { status: 'down' }
    const { failedAssertions } = getFailureReasons(failedApiCheck({
      assertions: [
        { ...statusAssertion, error: long, actual: long },
        { ...statusAssertion, error: 'failed', actual },
        { ...statusAssertion, error: 'failed', actual: { long } },
      ],
    }))
    const capped = `${'x'.repeat(2000)}\n...truncated...`
    expect(failedAssertions[0]).toMatchObject({ error: capped, actual: capped })
    expect(failedAssertions[1].actual).toEqual(actual)
    expect(failedAssertions[2].actual).toMatch(/^\{\n {2}"long": "x+\n\.\.\.truncated\.\.\.$/)
  })
})
