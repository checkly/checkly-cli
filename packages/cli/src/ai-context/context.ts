export const REFERENCES = [
  {
    id: 'configure-api-checks',
    description: 'Api Check construct (`ApiCheck`), assertions, and authentication setup scripts',
  },
  {
    id: 'configure-browser-checks',
    description: 'Browser Check construct (`BrowserCheck`) with Playwright test files',
  },
  {
    id: 'configure-playwright-checks',
    description: 'Playwright Check Suite construct (`PlaywrightCheck`) for multi-browser test suites',
  },
  {
    id: 'configure-multistep-checks',
    description: 'Multistep Check construct (`MultiStepCheck`) for complex user flows',
  },
  {
    id: 'configure-tcp-monitors',
    description: 'TCP Monitor construct (`TcpMonitor`) with assertions',
  },
  {
    id: 'configure-url-monitors',
    description: 'URL Monitor construct (`UrlMonitor`) with assertions',
  },
  {
    id: 'configure-dns-monitors',
    description: 'DNS Monitor construct (`DnsMonitor`) with assertions',
  },
  {
    id: 'configure-icmp-monitors',
    description: 'ICMP Monitor construct (`IcmpMonitor`) with latency and packet loss assertions',
  },
  {
    id: 'configure-grpc-monitors',
    description: 'gRPC Monitor construct (`GrpcMonitor`) with status code, response message, and health-check assertions',
  },
  {
    id: 'configure-ssl-monitors',
    description: 'SSL Monitor construct (`SslMonitor`) with certificate expiry, chain trust, and TLS version assertions',
  },
  {
    id: 'configure-traceroute-monitors',
    description: 'Traceroute Monitor construct (`TracerouteMonitor`) with hop count and packet loss assertions',
  },
  {
    id: 'configure-mcp-checks',
    description: 'MCP Check construct (`McpCheck`) with tool-list and tool-call steps, and `checkly mcp login` for OAuth',
  },
  {
    id: 'configure-heartbeat-monitors',
    description: 'Heartbeat Monitor construct (`HeartbeatMonitor`)',
  },
  {
    id: 'configure-check-groups',
    description: 'CheckGroupV2 construct (`CheckGroupV2`) for organizing checks',
  },
  {
    id: 'configure-alert-channels',
    description: 'Email (`EmailAlertChannel`), Phone (`PhoneCallAlertChannel`), Slack App (`SlackAppAlertChannel`), Telegram (`TelegramAlertChannel`), Incident.io (`IncidentioAlertChannel`), Microsoft Teams (`MSTeamsAlertChannel`), and other alert channels',
  },
  {
    id: 'configure-supporting-constructs',
    description: 'Status pages (`StatusPage`), dashboards (`Dashboard`), maintenance windows (`MaintenanceWindow`), and private locations (`PrivateLocation`)',
  },
  {
    id: 'configure-environment',
    description: 'Environment variables: built-in vars Checkly injects at runtime (`CHECK_ID`, `CHECK_NAME`, `REGION`, `CHECKLY_*`), user-defined variables and secrets at global/group/check scope, reference syntax (`process.env` vs `{{handlebars}}`), and the `checkly env` CLI for managing global vars.',
  },
] as const

export const INVESTIGATE_REFERENCES = [
  {
    id: 'investigate-checks',
    description: 'Inspect checks (`checks list`, `checks get`), retry attempts, result assets, and run on-demand monitoring or test sessions',
  },
  {
    id: 'investigate-alerting',
    description: 'Inspect effective alerting behavior for a check across check-local, group, global, and alert-channel evidence',
  },
  {
    id: 'investigate-test-sessions',
    description: 'Run and inspect recorded test sessions, drill into test-session error groups, run RCA, and list/download result assets',
  },
] as const

export const COMMUNICATE_REFERENCES = [
  {
    id: 'communicate-incidents',
    description: 'Incident lifecycle (`incidents create`, `update`, `resolve`, `list`) and status pages',
  },
] as const

export const MANAGE_REFERENCES = [
  {
    id: 'manage-plan',
    description: 'Check account plan, entitlements, feature limits, and available locations (`account plan`)',
  },
  {
    id: 'manage-account-members',
    description: 'List account members and pending invites (`members`), update member roles, and delete members',
  },
  {
    id: 'manage-spending-cap',
    description: 'Show, set, and remove the overage spending cap (`account spending-cap`)',
  },
] as const

export const SKILL = {
  name: 'checkly',
  description: 'Get all the information and context to let your agent initialize, set up, create, test and manage your monitoring checks using the Checkly CLI.',
} as const

export const ACTIONS = [
  {
    id: 'initialize',
    description: 'Learn how to initialize and set up a new Checkly CLI project from scratch.',
  },
  {
    id: 'configure',
    description: 'Learn how to create and manage monitoring checks using Checkly constructs and the CLI.',
    references: REFERENCES,
  },
  {
    id: 'investigate',
    description: 'Access check and test-session status, analyze failures, inspect attempts/assets, and investigate errors.',
    references: INVESTIGATE_REFERENCES,
  },
  {
    id: 'communicate',
    description: 'Open incidents and lead customer communications via status pages.',
    references: COMMUNICATE_REFERENCES,
  },
  {
    id: 'manage',
    description: 'Understand your account plan, entitlements, feature limits, members, pending invites, and spending cap.',
    references: MANAGE_REFERENCES,
  },
] as const

interface ExampleConfig {
  templateString: string
  reference: string
  exampleConfig?: string
  exampleConfigPath?: string
}

export const EXAMPLE_CONFIGS: Record<string, ExampleConfig> = {
  CHECKLY_CONFIG: {
    templateString: '<!-- EXAMPLE: CHECKLY_CONFIG -->',
    exampleConfig: `import { defineConfig } from 'checkly'
import { Frequency } from 'checkly/constructs'

export default defineConfig({
  projectName: "Production Monitoring Suite",
  logicalId: "prod-monitoring-2025",
  // Must be this repo's own remote (\`git remote get-url origin\` as https). Never copy this example value.
  repoUrl: "https://github.com/acme/monitoring",
  checks: {
    activated: true,
    muted: false,
    runtimeId: "2025.04",
    frequency: Frequency.EVERY_10M,
    locations: ["us-east-1", "eu-west-1", "ap-southeast-1"],
    tags: ["production", "critical"],
    checkMatch: "**/__checks__/*.check.ts",
    ignoreDirectoriesMatch: ["node_modules/**", "dist/**"],
    playwrightConfig: {
      use: {
        baseURL: "https://app.example.com",
      },
    },
    browserChecks: {
      frequency: Frequency.EVERY_30M,
      testMatch: "**/__tests__/*.spec.ts",
    },
  },
  cli: {
    runLocation: "eu-west-1",
    privateRunLocation: "private-dc1",
    retries: 2,
  },
})
`,
    reference: 'https://www.checklyhq.com/docs/constructs/project/',
  },
  BROWSER_CHECK: {
    templateString: '<!-- EXAMPLE: BROWSER_CHECK -->',
    exampleConfigPath:
      'resources/browser-checks/example-browser-check/example-browser-check.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/browser-check/',
  },
  PLAYWRIGHT_CHECK: {
    templateString: '<!-- EXAMPLE: PLAYWRIGHT_CHECK -->',
    exampleConfig: `import { PlaywrightCheck } from "checkly/constructs"

const playwrightChecks = new PlaywrightCheck("multi-browser-check", {
  name: "Multi-browser check suite",
  playwrightConfigPath: "./playwright.config.ts",
  // Playwright Check Suites support all browsers
  // defined in your \`playwright.config\`
  pwProjects: ["chromium", "firefox", "webkit"],
  // Bundle non-code assets that specs read via \`fs\` at runtime.
  // Test files and anything reachable through \`import\` are already
  // bundled — \`include\` is only for files outside the import graph.
  // Globs resolve relative to the playwright config's directory.
  include: ["fixtures/**/*.json", "docs/**/*.md"],
});
`,
    reference: 'https://www.checklyhq.com/docs/constructs/playwright-check/',
  },
  API_CHECK: {
    templateString: '<!-- EXAMPLE: API_CHECK -->',
    exampleConfigPath:
      'resources/api-checks/example-api-check/example-api-check.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/api-check/',
  },
  MULTISTEP_CHECK: {
    templateString: '<!-- EXAMPLE: MULTISTEP_CHECK -->',
    exampleConfigPath:
      'resources/multi-step-checks/example-multistep-check/example-multistep-check.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/multistep-check/',
  },
  TCP_MONITOR: {
    templateString: '<!-- EXAMPLE: TCP_MONITOR -->',
    exampleConfigPath: 'resources/tcp-monitors/example-tcp-monitor.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/tcp-monitor/',
  },
  HEARTBEAT_MONITOR: {
    templateString: '<!-- EXAMPLE: HEARTBEAT_MONITOR -->',
    exampleConfigPath:
      'resources/heartbeat-monitors/example-heartbeat-monitor.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/heartbeat-monitor/',
  },
  URL_MONITOR: {
    templateString: '<!-- EXAMPLE: URL_MONITOR -->',
    exampleConfigPath: 'resources/url-monitors/example-url-monitor.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/url-monitor/',
  },
  DNS_MONITOR: {
    templateString: '<!-- EXAMPLE: DNS_MONITOR -->',
    exampleConfigPath: 'resources/dns-monitors/example-dns-monitor.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/dns-monitor/',
  },
  ICMP_MONITOR: {
    templateString: '<!-- EXAMPLE: ICMP_MONITOR -->',
    exampleConfigPath: 'resources/icmp-monitors/example-icmp-monitor.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/icmp-monitor/',
  },
  GRPC_MONITOR: {
    templateString: '<!-- EXAMPLE: GRPC_MONITOR -->',
    exampleConfig: `import { GrpcMonitor, GrpcAssertionBuilder } from 'checkly/constructs'

new GrpcMonitor('grpc-api-health', {
  name: 'gRPC API Health',
  activated: true,
  locations: ['us-east-1', 'eu-west-1'],
  degradedResponseTime: 2000,
  maxResponseTime: 5000,
  request: {
    url: 'grpc.example.com',
    port: 50051,
    grpcConfig: {
      mode: 'HEALTH',
      tls: true,
    },
    assertions: [
      GrpcAssertionBuilder.healthCheckStatus().equals('SERVING'),
      GrpcAssertionBuilder.responseTime().lessThan(1000),
    ],
  },
})
`,
    reference: 'https://www.checklyhq.com/docs/constructs/grpc-monitor/',
  },
  SSL_MONITOR: {
    templateString: '<!-- EXAMPLE: SSL_MONITOR -->',
    exampleConfig: `import { SslMonitor, SslAssertionBuilder } from 'checkly/constructs'

new SslMonitor('example-com-ssl', {
  name: 'example.com SSL Certificate',
  activated: true,
  locations: ['us-east-1', 'eu-west-1'],
  degradedResponseTime: 3000,
  maxResponseTime: 10000,
  request: {
    hostname: 'example.com',
    port: 443,
    sslConfig: {
      alertDaysBeforeExpiry: 30,
    },
    assertions: [
      SslAssertionBuilder.certificate('daysUntilExpiry').greaterThan(30),
      SslAssertionBuilder.connection('chainTrusted').equals(true),
      SslAssertionBuilder.connection('hostnameVerified').equals(true),
      SslAssertionBuilder.connection('tlsVersion').equals('TLS1.3'),
    ],
  },
})
`,
    reference: 'https://www.checklyhq.com/docs/constructs/ssl-monitor/',
  },
  MCP_CHECK: {
    templateString: '<!-- EXAMPLE: MCP_CHECK -->',
    exampleConfig: `import { McpCheck, McpAssertionBuilder } from 'checkly/constructs'

new McpCheck('docs-mcp-search', {
  name: 'Docs MCP: search',
  activated: true,
  locations: ['us-east-1', 'eu-west-1'],
  degradedResponseTime: 5000,
  maxResponseTime: 20000,
  request: {
    url: 'https://mcp.example.com/mcp',
    headers: [{ key: 'Authorization', value: 'Bearer {{MCP_TOKEN}}' }],
    assertions: [
      McpAssertionBuilder.responseTime().lessThan(3000),
    ],
    mcpConfig: {
      drift: { mode: 'WARN' },
      steps: [
        {
          key: 'catalogue',
          operation: 'LIST_TOOLS',
          assertions: [McpAssertionBuilder.toolList('$.names').contains('search')],
        },
        {
          key: 'search',
          operation: 'CALL_TOOL',
          toolName: 'search',
          arguments: { query: 'checkly' },
          assertions: [McpAssertionBuilder.resultText().contains('results')],
          extract: [{ variable: 'FIRST_ID', source: 'MCP_STRUCTURED_CONTENT', property: '$.items[0].id' }],
        },
        {
          key: 'fetch',
          operation: 'CALL_TOOL',
          toolName: 'fetch',
          arguments: { id: '{{FIRST_ID}}' },
          assertions: [McpAssertionBuilder.structuredContent('$.id').notEmpty()],
        },
      ],
    },
  },
})
`,
    reference: 'https://www.checklyhq.com/docs/constructs/mcp-check/',
  },
  TRACEROUTE_MONITOR: {
    templateString: '<!-- EXAMPLE: TRACEROUTE_MONITOR -->',
    exampleConfig: `import { TracerouteMonitor, TracerouteAssertionBuilder } from 'checkly/constructs'

new TracerouteMonitor('example-com-traceroute', {
  name: 'example.com Traceroute',
  activated: true,
  locations: ['us-east-1', 'eu-west-1'],
  degradedResponseTime: 500,
  maxResponseTime: 1000,
  request: {
    url: 'example.com',
    protocol: 'TCP',
    port: 443,
    maxHops: 30,
    assertions: [
      TracerouteAssertionBuilder.hopCount().lessThan(20),
      TracerouteAssertionBuilder.packetLoss().lessThan(10),
    ],
  },
})
`,
    reference: 'https://www.checklyhq.com/docs/constructs/traceroute-monitor/',
  },
  CHECK_GROUP: {
    templateString: '<!-- EXAMPLE: CHECK_GROUP -->',
    exampleConfigPath:
      'resources/check-group/example-group/example-group.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/check-group/',
  },
  STATUS_PAGE: {
    templateString: '<!-- EXAMPLE: STATUS_PAGE -->',
    exampleConfigPath: 'resources/status-pages/example-status-page.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/status-page/',
  },
  STATUS_PAGE_SERVICE: {
    templateString: '<!-- EXAMPLE: STATUS_PAGE_SERVICE -->',
    exampleConfigPath:
      'resources/status-pages/services/example-service.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/status-page-service/',
  },
  DASHBOARD: {
    templateString: '<!-- EXAMPLE: DASHBOARD -->',
    exampleConfigPath:
      'resources/dashboards/example-dashboard/example-dashboard.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/dashboard/',
  },
  MAINTENANCE_WINDOW: {
    templateString: '<!-- EXAMPLE: MAINTENANCE_WINDOW -->',
    exampleConfigPath:
      'resources/maintenance-windows/example-maintenance-window.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/maintenance-window/',
  },
  PRIVATE_LOCATION: {
    templateString: '<!-- EXAMPLE: PRIVATE_LOCATION -->',
    exampleConfigPath:
      'resources/private-locations/example-private-location.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/private-location/',
  },
  EMAIL_ALERT_CHANNEL: {
    templateString: '<!-- EXAMPLE: EMAIL_ALERT_CHANNEL -->',
    exampleConfigPath: 'resources/alert-channels/email/test.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/email-alert-channel/',
  },
  PHONE_CALL_ALERT_CHANNEL: {
    templateString: '<!-- EXAMPLE: PHONE_CALL_ALERT_CHANNEL -->',
    exampleConfigPath: 'resources/alert-channels/phone-call/test-user.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/phone-call-alert-channel/',
  },
  SLACK_APP_ALERT_CHANNEL: {
    templateString: '<!-- EXAMPLE: SLACK_APP_ALERT_CHANNEL -->',
    exampleConfigPath: 'resources/alert-channels/slack-app/alerts-ops-alice.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/slack-app-alert-channel/',
  },
  TELEGRAM_ALERT_CHANNEL: {
    templateString: '<!-- EXAMPLE: TELEGRAM_ALERT_CHANNEL -->',
    exampleConfigPath: 'resources/alert-channels/telegram/ops-telegram.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/telegram-alert-channel/',
  },
  INCIDENTIO_ALERT_CHANNEL: {
    templateString: '<!-- EXAMPLE: INCIDENTIO_ALERT_CHANNEL -->',
    exampleConfigPath: 'resources/alert-channels/incident-io/ops-incidents.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/incidentio-alert-channel/',
  },
  MSTEAMS_ALERT_CHANNEL: {
    templateString: '<!-- EXAMPLE: MSTEAMS_ALERT_CHANNEL -->',
    exampleConfigPath: 'resources/alert-channels/ms-teams/ops-teams.check.ts',
    reference: 'https://www.checklyhq.com/docs/constructs/msteams-alert-channel/',
  },
}
