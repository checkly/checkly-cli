import { describe, expect, it } from 'vitest'

import { LOGICAL_ID_PATTERN } from '../../constants.js'
import { getDefaultChecklyConfig } from '../util.js'

describe('getDefaultChecklyConfig()', () => {
  it.each([
    ['my-app', 'my-app'],
    ['My_App.v2', 'My_App.v2'],
    ['-app-', '-app-'],
    ['my app', 'my-app'],
    ['@acme', 'acme'],
    ['app (copy) & more', 'app-copy-more'],
    ['日本', 'checkly-project'],
  ])('gives a project in the folder "%s" the ID "%s"', (directoryName, logicalId) => {
    const config = getDefaultChecklyConfig(directoryName, './playwright.config.ts')

    expect(config).toMatchObject({ logicalId, projectName: directoryName })
    expect(config.checks?.playwrightChecks).toMatchObject([{ logicalId, name: directoryName }])
    expect(logicalId).toMatch(LOGICAL_ID_PATTERN)
  })
})
