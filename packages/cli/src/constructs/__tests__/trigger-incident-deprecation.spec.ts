import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ApiCheck } from '../api-check.js'
import { BrowserCheck } from '../browser-check.js'
import { Check } from '../check.js'
import { DeprecatedPropertyDiagnostic } from '../construct-diagnostics.js'
import { Diagnostics } from '../diagnostics.js'
import { HeartbeatMonitor } from '../heartbeat-monitor.js'
import { IncidentTrigger } from '../incident.js'
import { Project } from '../project.js'
import { Session } from '../session.js'
import { StatusPageService } from '../status-page-service.js'
import { UrlMonitor } from '../url-monitor.js'
import { loadSnapshot } from '../../runtimes/index.js'

type Factory = (extra: object) => Check

const constructs: [string, Factory][] = [
  ['ApiCheck', extra => new ApiCheck('api', {
    name: 'API', request: { url: 'https://example.com', method: 'GET' }, ...extra,
  })],
  ['BrowserCheck', extra => new BrowserCheck('browser', {
    name: 'Browser', code: { content: 'console.log("browser")' }, ...extra,
  })],
  ['UrlMonitor', extra => new UrlMonitor('url', {
    name: 'URL', request: { url: 'https://example.com' }, ...extra,
  })],
  ['HeartbeatMonitor', extra => new HeartbeatMonitor('heartbeat', {
    name: 'Heartbeat', period: 1, periodUnit: 'hours', grace: 10, graceUnit: 'minutes', ...extra,
  })],
]

function trigger (): IncidentTrigger {
  return {
    service: StatusPageService.fromId('2a6dd6b4-0e3e-4bbc-9d0b-7bf1b9a8f0d1'),
    severity: 'MAJOR',
    name: 'Service disrupted',
    description: 'The service is disrupted.',
    notifySubscribers: true,
  }
}

async function deprecations (check: Check): Promise<DeprecatedPropertyDiagnostic[]> {
  const diagnostics = new Diagnostics()
  await check.validate(diagnostics)
  expect(diagnostics.isFatal()).toBe(false)
  return diagnostics.observations.filter((observation): observation is DeprecatedPropertyDiagnostic =>
    observation instanceof DeprecatedPropertyDiagnostic)
}

describe('triggerIncident deprecation', () => {
  beforeEach(async () => {
    Session.project = new Project('trigger-incident-deprecation', { name: 'Trigger incident deprecation' })
    Session.availableRuntimes = await loadSnapshot()
    Session.defaultRuntimeId = '2025.04'
  })

  afterEach(() => {
    Session.reset()
  })

  describe.each(constructs)('%s', (_name, create) => {
    it('warns once, without failing validation, when an incident trigger is set', async () => {
      const [diagnostic, ...rest] = await deprecations(create({ triggerIncident: trigger() }))
      expect(rest).toEqual([])
      expect(diagnostic?.isFatal()).toBe(false)
      expect(diagnostic?.property).toBe('triggerIncident')
      expect(diagnostic?.message).toBe(
        'Property "triggerIncident" is deprecated and will eventually be removed.'
        + '\n\n'
        + 'Hint: Incident triggers only work with v2 status pages. '
        + 'Use a StatusPageV3AutomationRule on a v3 status page instead.'
        + '\n\n'
        + 'For more information, please see:\n'
        + '  https://www.checklyhq.com/docs/communicate/status-pages/v2-deprecated/#incident-automation-with-check-triggers',
      )
    })

    it('does not warn without an incident trigger', async () => {
      expect(await deprecations(create({}))).toEqual([])
    })
  })
})
