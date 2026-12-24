import path from 'node:path'

import config from 'config'
import { v4 as uuidv4 } from 'uuid'
import axios from 'axios'
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { cleanupProjects, expectStderrWithoutErrors, runDeploy, tableRows } from '../run-deploy'

async function getAllResources (type: 'checks' | 'check-groups' | 'private-locations') {
  const baseURL: string = config.get('baseURL')
  const accountId: string = config.get('accountId')
  const apiKey: string = config.get('apiKey')
  const entries: any[] = []
  const api = axios.create({
    baseURL,
    headers: {
      'x-checkly-account': accountId,
      'Authorization': `Bearer ${apiKey}`,
    },
  })
  // PL endpoint doesn't have pagination
  if (type === 'private-locations') {
    const { data } = await api({
      method: 'get',
      url: `/v1/${type}`,
    })
    return data
  }
  let pageNumber = 1
  while (true) {
    const { data } = await api({
      method: 'get',
      url: `/v1/${type}?&page=${pageNumber}&limit=100`,
    })
    if (data.length === 0) {
      break
    }
    entries.push(...data)
    pageNumber++
  }

  return entries
}

describe('deploy', { timeout: 45_000 }, () => {
  // Create a unique ID suffix to support parallel test executions
  let projectLogicalId: string
  let privateLocationSlugname: string
  // Cleanup projects that may have not been deleted in previous runs
  beforeAll(async () => {
    await cleanupProjects()
  })
  beforeEach(() => {
    projectLogicalId = `e2e-test-deploy-project-${uuidv4()}`
    privateLocationSlugname = `private-location-cli-${uuidv4().split('-')[0]}`
  })
  // Clean up by deleting the project
  afterEach(() => cleanupProjects(projectLogicalId))
  afterAll(() => cleanupProjects())

  describe('deploy-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'deploy-project'),
        template: 'playwright',
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('Simple project should deploy successfully (version v4.0.8)', async () => {
      const { stderr, stdout } = await runDeploy(fixt, ['--force'], {
        env: {
          PROJECT_LOGICAL_ID: projectLogicalId,
          PRIVATE_LOCATION_SLUG_NAME: privateLocationSlugname,
          CHECKLY_E2E_CLI_VERSION: '4.0.8',
        },
      })

      expectStderrWithoutErrors(stderr)
      // expect not to change version since the version is specified
      expect(stdout).not.toContain('Notice: replacing version')

      const checks = await getAllResources('checks')
      const checkGroups = await getAllResources('check-groups')
      const privateLocations = await getAllResources('private-locations')

      expect(checks.filter(({ privateLocations }: { privateLocations?: string[] }) =>
        privateLocations?.some(slugName => slugName.startsWith(privateLocationSlugname))).length).toEqual(1)
      expect(checkGroups.filter(({ privateLocations }: { privateLocations: string[] }) =>
        privateLocations.some(slugName => slugName.startsWith(privateLocationSlugname))).length).toEqual(2)
      expect(privateLocations
        .filter(({ slugName }: { slugName: string }) => slugName.startsWith(privateLocationSlugname)).length).toEqual(1)
    })

    it('owns the intent and the automatic-repair override: a redeploy clears what was set in Checkly', async () => {
      const env = {
        PROJECT_LOGICAL_ID: projectLogicalId,
        PRIVATE_LOCATION_SLUG_NAME: privateLocationSlugname,
        CHECKLY_E2E_CLI_VERSION: undefined,
      }
      const first = await runDeploy(fixt, ['--force'], { env })
      expectStderrWithoutErrors(first.stderr)
      const api = axios.create({
        baseURL: config.get('baseURL'),
        headers: { 'x-checkly-account': config.get('accountId'), 'Authorization': `Bearer ${config.get('apiKey')}` },
      })
      // Every concurrent run deploys this fixture into the same account, so the
      // check is found through this run's group: the one assigned this run's
      // private location.
      const groups = await getAllResources('check-groups')
      const ownGroupIds = new Set(groups
        .filter(({ privateLocations }: { privateLocations: string[] }) =>
          privateLocations.some(slugName => slugName.startsWith(privateLocationSlugname)))
        .map(({ id }: { id: string }) => id))
      const checks = await getAllResources('checks')
      const homePage = checks.find(({ name, groupId }: { name: string, groupId: string | null }) =>
        name === 'Home page' && groupId !== null && ownGroupIds.has(groupId))
      expect(homePage).toBeDefined()
      // Set in Checkly, outside the code: the browser check's code sets neither property.
      await api.put(`/v1/checks/${homePage.id}`, {
        intent: { goal: 'Set in Checkly', requiredOutcomes: ['the page renders'], mustPreserve: [] },
        aiAutoRepairEnabled: true,
      })
      const { data: edited } = await api.get(`/v1/checks/${homePage.id}`)
      expect(edited.intent?.goal).toBe('Set in Checkly')
      expect(edited.aiAutoRepairEnabled).toBe(true)
      // Unchanged code: the row moved since the last deploy, so the plan writes
      // the check and the code's unset values win.
      const second = await runDeploy(fixt, ['--force'], { env })
      expectStderrWithoutErrors(second.stderr)
      const { data: redeployed } = await api.get(`/v1/checks/${homePage.id}`)
      expect(redeployed.intent).toBeNull()
      expect(redeployed.aiAutoRepairEnabled).toBeNull()
    })

    it('deploys without a plan under --no-plan', async () => {
      const { stderr, stdout } = await runDeploy(fixt, ['--no-plan', '--force'], {
        env: {
          PROJECT_LOGICAL_ID: projectLogicalId,
          PRIVATE_LOCATION_SLUG_NAME: privateLocationSlugname,
          CHECKLY_E2E_CLI_VERSION: undefined,
        },
      })
      expectStderrWithoutErrors(stderr)
      // Without a plan the deploy writes every resource, whether or not it
      // changed, so a deploy of what is already deployed is never "up to date".
      expect(stdout).not.toContain('No changes.')
      expect(stdout).toContain('Successfully deployed project')
    })

    it('Simple project should deploy successfully', async () => {
      const { stderr, stdout } = await runDeploy(fixt, ['--force'], {
        env: {
          PROJECT_LOGICAL_ID: projectLogicalId,
          PRIVATE_LOCATION_SLUG_NAME: privateLocationSlugname,
          CHECKLY_E2E_CLI_VERSION: undefined,
        },
      })
      expectStderrWithoutErrors(stderr)
      // Non-interactive runs should no longer emit the local-dev version notice.
      expect(stdout).not.toContain('Notice: replacing version')

      const checks = await getAllResources('checks')
      const checkGroups = await getAllResources('check-groups')
      const privateLocations = await getAllResources('private-locations')

      expect(checks.filter(({ privateLocations }: { privateLocations?: string[] }) =>
        privateLocations?.some(slugName => slugName.startsWith(privateLocationSlugname))).length).toEqual(1)
      expect(checkGroups.filter(({ privateLocations }: { privateLocations: string[] }) =>
        privateLocations.some(slugName => slugName.startsWith(privateLocationSlugname))).length).toEqual(2)
      expect(privateLocations
        .filter(({ slugName }: { slugName: string }) => slugName.startsWith(privateLocationSlugname)).length).toEqual(1)
    })

    it('Should deploy with different config file', async () => {
      const resultOne = await runDeploy(fixt, ['--preview'], {
        env: {
          PROJECT_LOGICAL_ID: projectLogicalId,
          PRIVATE_LOCATION_SLUG_NAME: privateLocationSlugname,
          CHECKLY_E2E_CLI_VERSION: '4.8.0',
        },
        timeout: 10000,
      })
      const resultTwo = await runDeploy(fixt, ['--preview', '--config', 'checkly.staging.config.ts'], {
        env: {
          PROJECT_LOGICAL_ID: projectLogicalId,
          PRIVATE_LOCATION_SLUG_NAME: privateLocationSlugname,
          CHECKLY_E2E_CLI_VERSION: '4.8.0',
        },
        timeout: 10000,
      })
      expect(resultOne.stdout).toMatch(tableRows([
        ['+', 'ApiCheck', 'api-check'],
        ['+', 'ApiCheck', 'api-check-high-freq'],
        ['+', 'ApiCheck', 'api-check-incident-trigger'],
        ['+', 'ApiCheck', 'api-check-retry-only-on-network-error'],
        ['+', 'DnsMonitor', 'dns-nonexistent-all-assertion-types'],
        ['+', 'DnsMonitor', 'dns-welcome-a'],
        ['+', 'DnsMonitor', 'dns-welcome-aaaa'],
        ['+', 'GrpcMonitor', 'grpc-monitor'],
        ['+', 'HeartbeatMonitor', 'heartbeat-monitor-1'],
        ['+', 'BrowserCheck', 'homepage-browser-check'],
        ['+', 'IcmpMonitor', 'icmp-welcome'],
        ['+', 'SslMonitor', 'ssl-monitor'],
        ['+', 'TcpMonitor', 'tcp-monitor'],
        ['+', 'TracerouteMonitor', 'traceroute-monitor'],
        ['+', 'CheckGroupV2', 'my-group-1'],
        ['+', 'CheckGroupV1', 'my-group-2-v1'],
        ['+', 'Dashboard', 'dashboard-1'],
        ['+', 'MaintenanceWindow', 'maintenance-window-1'],
        ['+', 'PrivateLocation', 'private-location-1'],
        ['+', 'StatusPage', 'test-page-1'],
        ['+', 'StatusPageService', 'bar-service'],
        ['+', 'StatusPageService', 'foo-service'],
      ]))
      expect(resultTwo.stdout).toMatch(tableRows([
        ['+', 'ApiCheck', 'api-check'],
        ['+', 'ApiCheck', 'api-check-high-freq'],
        ['+', 'ApiCheck', 'api-check-incident-trigger'],
        ['+', 'ApiCheck', 'api-check-retry-only-on-network-error'],
        ['+', 'DnsMonitor', 'dns-nonexistent-all-assertion-types'],
        ['+', 'DnsMonitor', 'dns-welcome-a'],
        ['+', 'DnsMonitor', 'dns-welcome-aaaa'],
        ['+', 'GrpcMonitor', 'grpc-monitor'],
        ['+', 'HeartbeatMonitor', 'heartbeat-monitor-1'],
        ['+', 'BrowserCheck', 'homepage-browser-check'],
        ['+', 'IcmpMonitor', 'icmp-welcome'],
        ['+', 'BrowserCheck', 'snapshot-test.test.ts'],
        ['+', 'SslMonitor', 'ssl-monitor'],
        ['+', 'TcpMonitor', 'tcp-monitor'],
        ['+', 'TracerouteMonitor', 'traceroute-monitor'],
        ['+', 'CheckGroupV2', 'my-group-1'],
        ['+', 'CheckGroupV1', 'my-group-2-v1'],
        ['+', 'Dashboard', 'dashboard-1'],
        ['+', 'MaintenanceWindow', 'maintenance-window-1'],
        ['+', 'PrivateLocation', 'private-location-1'],
      ]))
    })
  })
})
