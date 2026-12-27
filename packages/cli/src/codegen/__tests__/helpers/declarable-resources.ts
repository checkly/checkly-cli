/**
 * A payload of each resource family that code generation declares under the
 * project's own variable without any other generated code referring to it:
 * every check type, a dashboard, a maintenance window and a status page
 * automation rule. `payload(n)` varies one property with `n`, named by
 * `changed`, so a diff between two of them has one change.
 */
export interface DeclarableResource {
  family: string
  type: string
  logicalId: string
  /** The class the construct is made with. */
  construct: string
  payload: (n: number) => Record<string, unknown>
  /** The RFC 6901 pointer of the property `payload` varies. */
  changed: string
}

const check = (checkType: string, fields: Record<string, unknown>) => (frequency: number) => ({
  id: `${checkType.toLowerCase()}-uuid`,
  checkType,
  name: `${checkType} check`,
  frequency,
  activated: true,
  muted: false,
  locations: ['eu-west-1'],
  tags: [],
  ...fields,
})

export const DECLARABLE_RESOURCES: readonly DeclarableResource[] = [
  {
    family: 'API check',
    type: 'check',
    logicalId: 'api',
    construct: 'ApiCheck',
    payload: check('API', { request: { url: 'https://example.com', method: 'GET' } }),
    changed: '/frequency',
  },
  {
    family: 'browser check',
    type: 'check',
    logicalId: 'browser',
    construct: 'BrowserCheck',
    payload: check('BROWSER', { script: 'test()' }),
    changed: '/frequency',
  },
  {
    family: 'multi-step check',
    type: 'check',
    logicalId: 'multi-step',
    construct: 'MultiStepCheck',
    payload: check('MULTI_STEP', { script: 'test()' }),
    changed: '/frequency',
  },
  {
    family: 'Playwright check suite',
    type: 'check',
    logicalId: 'suite',
    construct: 'PlaywrightCheck',
    payload: check('PLAYWRIGHT', { testCommand: 'npx playwright test', useGlobalAlertSettings: true }),
    changed: '/frequency',
  },
  {
    family: 'heartbeat monitor',
    type: 'check',
    logicalId: 'heartbeat',
    construct: 'HeartbeatMonitor',
    payload: check('HEARTBEAT', { heartbeat: { period: 1, periodUnit: 'hours', grace: 5, graceUnit: 'minutes' } }),
    changed: '/frequency',
  },
  {
    family: 'URL monitor',
    type: 'check',
    logicalId: 'url',
    construct: 'UrlMonitor',
    payload: check('URL', { request: { url: 'https://example.com' } }),
    changed: '/frequency',
  },
  {
    family: 'TCP monitor',
    type: 'check',
    logicalId: 'tcp',
    construct: 'TcpMonitor',
    payload: check('TCP', { request: { hostname: 'example.com', port: 443 } }),
    changed: '/frequency',
  },
  {
    family: 'DNS monitor',
    type: 'check',
    logicalId: 'dns',
    construct: 'DnsMonitor',
    payload: check('DNS', { request: { query: 'example.com', recordType: 'A' } }),
    changed: '/frequency',
  },
  {
    family: 'ICMP monitor',
    type: 'check',
    logicalId: 'icmp',
    construct: 'IcmpMonitor',
    payload: check('ICMP', { request: { hostname: 'example.com' } }),
    changed: '/frequency',
  },
  {
    family: 'gRPC monitor',
    type: 'check',
    logicalId: 'grpc',
    construct: 'GrpcMonitor',
    payload: check('GRPC', {
      request: {
        url: 'grpc.example.com',
        port: 50051,
        grpcConfig: { mode: 'BEHAVIOR', tls: true, serviceDefinition: 'REFLECTION', method: '/grpc.health.v1.Health/Check' },
      },
    }),
    changed: '/frequency',
  },
  {
    family: 'SSL monitor',
    type: 'check',
    logicalId: 'ssl',
    construct: 'SslMonitor',
    payload: check('SSL', { request: { sslConfig: { hostname: 'example.com', port: 443 } } }),
    changed: '/frequency',
  },
  {
    family: 'traceroute monitor',
    type: 'check',
    logicalId: 'traceroute',
    construct: 'TracerouteMonitor',
    payload: check('TRACEROUTE', { request: { url: 'example.com', protocol: 'TCP' } }),
    changed: '/frequency',
  },
  {
    family: 'dashboard',
    type: 'dashboard',
    logicalId: 'board',
    construct: 'Dashboard',
    payload: refreshRate => ({ id: 'board-uuid', header: 'Board', refreshRate }),
    changed: '/refreshRate',
  },
  {
    family: 'maintenance window',
    type: 'maintenance-window',
    logicalId: 'window',
    construct: 'MaintenanceWindow',
    payload: repeatInterval => ({
      id: 'window-uuid',
      name: 'Weekly',
      tags: ['database'],
      startsAt: '2030-01-01T09:00:00.000Z',
      endsAt: '2030-01-01T10:00:00.000Z',
      repeatUnit: 'WEEK',
      repeatInterval,
    }),
    changed: '/repeatInterval',
  },
  {
    family: 'status page automation rule',
    type: 'status-page-automation-rule',
    logicalId: 'rule',
    construct: 'StatusPageV3AutomationRule',
    payload: coolDownWindowMinutes => ({
      id: 'rule-uuid',
      statusPageId: 'page-uuid',
      name: 'API outage',
      enabled: true,
      firstUpdate: 'Investigating',
      lastUpdate: 'Resolved',
      notifySubscribers: true,
      tags: ['api'],
      coolDownWindowMinutes,
      components: [],
    }),
    changed: '/coolDownWindowMinutes',
  },
]
