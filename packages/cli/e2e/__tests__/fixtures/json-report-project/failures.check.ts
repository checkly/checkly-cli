/* eslint-disable no-new */
import { ApiCheck, AssertionBuilder, BrowserCheck, TcpMonitor } from 'checkly/constructs'

const runtimesUrl = 'https://api.checklyhq.com/v1/runtimes'

new ApiCheck('passing', {
  name: 'Passing',
  request: {
    method: 'GET',
    url: runtimesUrl,
    assertions: [AssertionBuilder.statusCode().equals(200)],
  },
})

new ApiCheck('failed-assertions', {
  name: 'Failed assertions',
  // Checkly masks this value wherever it shows up in a result.
  environmentVariables: [{ key: 'REPORT_SECRET', value: 'e2e-secret-that-must-stay-out', secret: true }],
  request: {
    method: 'GET',
    url: runtimesUrl,
    assertions: [
      AssertionBuilder.statusCode().equals(201),
      AssertionBuilder.responseTime().lessThan(30_000),
      AssertionBuilder.textBody().contains('{{REPORT_SECRET}}'),
    ],
  },
})

new ApiCheck('error-status', {
  name: 'Error status',
  request: {
    method: 'GET',
    url: 'https://api.checklyhq.com/does-not-exist',
  },
})

new ApiCheck('request-error', {
  name: 'Request error',
  request: {
    method: 'GET',
    url: 'https://does-not-exist.checklyhq.com',
    assertions: [AssertionBuilder.statusCode().equals(200)],
  },
})

new ApiCheck('too-slow', {
  name: 'Too slow',
  degradedResponseTime: 1,
  maxResponseTime: 1,
  request: {
    method: 'GET',
    url: runtimesUrl,
  },
})

new TcpMonitor('connection-refused', {
  name: 'Connection refused',
  request: {
    hostname: '127.0.0.1',
    port: 12345,
  },
})

new BrowserCheck('script-error', {
  name: 'Script error',
  code: {
    content: `import { test } from '@playwright/test'
test('fails', () => {
  throw new Error('Failing on purpose')
})
`,
  },
})
