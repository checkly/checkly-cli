import { describe, expect, it } from 'vitest'

import { LOGICAL_ID_PATTERN } from '../../constants.js'
import { getDefaultChecklyConfig } from '../util.js'

describe('getDefaultChecklyConfig()', () => {
  it.each([
    ['my-app', /^my-app$/],
    ['My_App.v2', /^My_App\.v2$/],
    ['-app-', /^-app-$/],
    ['my app', /^my-app-[0-9a-f]{8}$/],
    ['@acme', /^acme-[0-9a-f]{8}$/],
    ['app (copy) & more', /^app-copy-more-[0-9a-f]{8}$/],
    ['日本', /^checkly-project-[0-9a-f]{8}$/],
  ])('gives a project in the folder "%s" an ID like %s', (directoryName, expected) => {
    const config = getDefaultChecklyConfig(directoryName, './playwright.config.ts')

    const { logicalId } = config
    expect(logicalId).toMatch(expected)
    expect(logicalId).toMatch(LOGICAL_ID_PATTERN)
    expect(config.projectName).toBe(directoryName)
    expect(config.checks?.playwrightChecks).toMatchObject([{ logicalId, name: directoryName }])
  })

  it('gives different folders different IDs, and the same folder the same ID', () => {
    const names = ['日本', '中国', 'my app', 'my-app', 'my@app', `${'a'.repeat(250)} b`, `${'a'.repeat(250)} c`]
    const ids = names.map(name => getDefaultChecklyConfig(name, './playwright.config.ts').logicalId)

    expect(new Set(ids).size).toBe(names.length)
    expect(getDefaultChecklyConfig('日本', './playwright.config.ts').logicalId).toBe(ids[0])
  })
})
