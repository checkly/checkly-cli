/* eslint-disable no-new */
import {
  ApiCheck,
  AssertionBuilder,
  BrowserCheck,
  DnsAssertionBuilder,
  DnsMonitor,
  Engine,
  Frequency,
  GrpcMonitor,
  IcmpMonitor,
  MultiStepCheck,
  PlaywrightCheck,
  SslAssertionBuilder,
  SslMonitor,
  TcpMonitor,
  TracerouteAssertionBuilder,
  TracerouteMonitor,
  UrlAssertionBuilder,
  UrlMonitor,
} from 'checkly/constructs'

// `checkly checks run` takes activated checks only. Muted, so that no run alerts.
const common = {
  activated: true,
  muted: true,
  frequency: Frequency.EVERY_24H,
  locations: ['eu-central-1' as const],
  tags: [process.env.EXECUTION_ID!],
}

new ApiCheck('api-assertion', {
  ...common,
  name: 'api-assertion',
  request: {
    method: 'GET',
    url: 'https://api.checklyhq.com/v1/locations',
    assertions: [
      AssertionBuilder.statusCode().equals(201),
      AssertionBuilder.statusCode().lessThan(500),
      AssertionBuilder.jsonBody('$.length').equals(0),
    ],
  },
})

new UrlMonitor('url-assertion', {
  ...common,
  name: 'url-assertion',
  request: {
    url: 'https://www.google.com',
    assertions: [UrlAssertionBuilder.statusCode().equals(201)],
  },
})

new UrlMonitor('url-not-found', {
  ...common,
  name: 'url-not-found',
  request: { url: 'https://www.google.com/this-page-does-not-exist' },
})

new TcpMonitor('tcp-refused', {
  ...common,
  name: 'tcp-refused',
  request: { hostname: '127.0.0.1', port: 12345 },
})

new PlaywrightCheck('playwright-suite', {
  ...common,
  name: 'playwright-suite',
  playwrightConfigPath: './playwright.config.ts',
  engine: Engine.node('22'),
})

// With a tag of its own, as the test cancels its run.
new PlaywrightCheck('playwright-cancelled', {
  ...common,
  tags: [`${process.env.EXECUTION_ID!}-cancelled`],
  name: 'playwright-cancelled',
  playwrightConfigPath: './playwright.slow.config.ts',
  engine: Engine.node('22'),
})

new BrowserCheck('browser-check', {
  ...common,
  name: 'browser-check',
  code: {
    content: `import { expect, test } from '@playwright/test'

test('shows the heading', async ({ page }) => {
  await page.setContent('<h1>Hello</h1>')
  expect(await page.textContent('h1')).toBe('Welcome')
})
`,
  },
})

new MultiStepCheck('multi-step-check', {
  ...common,
  name: 'multi-step-check',
  code: {
    content: `import { expect, test } from '@playwright/test'

test('reads the locations', async ({ request }) => {
  await test.step('GET /v1/locations', async () => {
    const response = await request.get('https://api.checklyhq.com/v1/locations')
    expect(response.status()).toBe(201)
  })
})
`,
  },
})

new DnsMonitor('dns-assertion', {
  ...common,
  name: 'dns-assertion',
  request: {
    query: 'www.google.com',
    recordType: 'A',
    assertions: [DnsAssertionBuilder.responseCode().equals('NXDOMAIN')],
  },
})

// 192.0.2.0/24 is reserved for documentation, nothing answers there.
new IcmpMonitor('icmp-unreachable', {
  ...common,
  name: 'icmp-unreachable',
  request: { hostname: '192.0.2.1' },
})

new TracerouteMonitor('traceroute-assertion', {
  ...common,
  name: 'traceroute-assertion',
  request: {
    url: 'www.google.com',
    assertions: [TracerouteAssertionBuilder.hopCount().lessThan(1)],
  },
})

new SslMonitor('ssl-assertion', {
  ...common,
  name: 'ssl-assertion',
  request: {
    hostname: 'www.google.com',
    sslConfig: {},
    assertions: [SslAssertionBuilder.certificate('daysUntilExpiry').greaterThan(5000)],
  },
})

new GrpcMonitor('grpc-refused', {
  ...common,
  name: 'grpc-refused',
  request: { url: '127.0.0.1', port: 12345, grpcConfig: { mode: 'HEALTH' } },
})
