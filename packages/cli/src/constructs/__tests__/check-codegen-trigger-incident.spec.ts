import { describe, expect, it } from 'vitest'

import { generateIntoProgram, type GenerateIntoProgramOptions, type ImportChanges } from '../../codegen/generate.js'
import { ConstructCodegen } from '../construct-codegen.js'
import { Program } from '../../sourcegen/index.js'

const SERVICE_ID = 'dddddddd-0000-4000-8000-000000000001'

const trigger = {
  serviceId: SERVICE_ID,
  severity: 'MAJOR',
  name: 'Homepage down',
  description: 'The homepage does not load',
  notifySubscribers: true,
}

function urlMonitor (triggerIncident: unknown) {
  return {
    type: 'check' as const,
    logicalId: 'homepage',
    physicalId: 'aaaaaaaa-0000-4000-8000-000000000002',
    payload: {
      id: 'aaaaaaaa-0000-4000-8000-000000000002',
      checkType: 'URL',
      name: 'Homepage',
      frequency: 10,
      locations: [],
      tags: [],
      useGlobalAlertSettings: true,
      retryStrategy: null,
      request: { url: 'https://www.example.com', followRedirects: true, skipSSL: false, ipFamily: 'IPv4', assertions: [] },
      triggerIncident,
    },
  }
}

function apiCheck (triggerIncident: unknown) {
  return {
    type: 'check' as const,
    logicalId: 'orders-api',
    physicalId: 'aaaaaaaa-0000-4000-8000-000000000003',
    payload: {
      id: 'aaaaaaaa-0000-4000-8000-000000000003',
      checkType: 'API',
      name: 'Orders API',
      frequency: 10,
      locations: [],
      tags: [],
      useGlobalAlertSettings: true,
      retryStrategy: null,
      request: {
        method: 'GET',
        url: 'https://api.example.com/orders',
        headers: [],
        queryParameters: [],
        assertions: [],
        followRedirects: true,
        skipSSL: false,
        ipFamily: 'IPv4',
      },
      triggerIncident,
    },
  }
}

const statusPageService = {
  type: 'status-page-service' as const,
  logicalId: 'website',
  physicalId: SERVICE_ID,
  payload: { id: SERVICE_ID, name: 'Website' },
}

/** The generated files, keyed by path, as `checkly import` would write them. */
function generate (changes: ImportChanges, options: GenerateIntoProgramOptions = {}): Record<string, string> {
  const program = new Program({
    rootDirectory: '.',
    constructFileSuffix: '.check',
    specFileSuffix: '.spec',
    language: 'typescript',
  })
  const failures = generateIntoProgram(changes, program, new ConstructCodegen(program), options)
  expect(failures).toEqual([])
  return Object.fromEntries(program.render().map(file => [file.path.replace(/\\/g, '/'), file.content.toString()]))
}

const URL_MONITOR = 'resources/url-monitors/homepage.check.ts'
const API_CHECK = 'resources/api-checks/orders-api/orders-api.check.ts'

describe('check codegen triggerIncident', () => {
  it('refers to a status page service generated in the same run by its variable', () => {
    const files = generate({ resources: [urlMonitor(trigger), statusPageService] })
    const source = files[URL_MONITOR]
    expect(source).toContain('import { websiteService } from \'../status-pages/services/website.check\'')
    expect(source).toContain([
      '  triggerIncident: {',
      '    service: websiteService,',
      '    severity: \'MAJOR\',',
      '    name: \'Homepage down\',',
      '    description: \'The homepage does not load\',',
      '    notifySubscribers: true,',
      '  },',
    ].join('\n'))
  })

  it('refers to a status page service the project already exports by its export', () => {
    const files = generate({
      resources: [apiCheck(trigger)],
      friends: [{ type: 'status-page-service', logicalId: 'website', physicalId: SERVICE_ID }],
    }, {
      friendExport: (type, logicalId) => ({
        type,
        logicalId,
        filePath: 'services/website.check.ts',
        exportName: 'websiteService',
      }),
    })
    const source = files[API_CHECK]
    expect(source).toContain('import { websiteService } from \'../../../services/website.check\'')
    expect(source).toContain('    service: websiteService,\n')
  })

  it('refers to any other status page service by ID, named when the name is known', () => {
    const files = generate({ resources: [urlMonitor(trigger)] }, {
      referencedNames: { 'status-page-service': { [SERVICE_ID]: 'Website' } },
    })
    const source = files[URL_MONITOR]
    expect(source).toContain(`    service: StatusPageService.fromId('${SERVICE_ID}'), // Website\n`)
    expect(source).toContain('    severity: \'MAJOR\',\n')
  })

  it.each([
    ['true', true],
    ['false', false],
    ['null', null],
    ['absent', undefined],
  ])('writes no trigger for a stored value of %s', (_, triggerIncident) => {
    const files = generate({ resources: [urlMonitor(triggerIncident), apiCheck(triggerIncident)] })
    expect(files[URL_MONITOR]).not.toContain('triggerIncident')
    expect(files[API_CHECK]).not.toContain('triggerIncident')
  })
})
