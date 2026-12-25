import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { usePackageName } from '../directory.js'

describe('usePackageName()', () => {
  let parent: string

  beforeEach(() => {
    parent = fs.mkdtempSync(path.join(os.tmpdir(), 'create-checkly-'))
  })

  afterEach(() => {
    fs.rmSync(parent, { recursive: true })
  })

  function configFor (name: string | undefined, folder: string) {
    const directory = path.join(parent, folder)
    fs.mkdirSync(directory)
    const config = path.join(directory, 'checkly.config.ts')
    fs.writeFileSync(config, `projectName: 'Boilerplate Project',\nlogicalId: 'boilerplate-project',\n`)
    usePackageName(directory, name)
    return fs.readFileSync(config, 'utf-8')
  }

  test.each([
    ['web-shop', 'folder', 'web-shop', 'web-shop'],
    ['web_shop.v2', 'folder', 'web_shop.v2', 'web_shop.v2'],
    ['my-boilerplate-project', 'folder', 'my-boilerplate-project', 'my-boilerplate-project'],
    [123 as any, 'folder', '123', '123'],
    ['@acme/web', 'folder', '@acme/web', 'acme-web'],
    [undefined, 'web-shop', 'web-shop', 'web-shop'],
    ['', 'Jane\'s $& shop', 'Jane\\\'s $& shop', 'Jane-s-shop'],
  ])('with the name %j in the folder %j uses %j and %j', (name, folder, projectName, logicalId) => {
    expect(configFor(name, folder)).toBe(`projectName: '${projectName}',\nlogicalId: '${logicalId}',\n`)
  })

  test('makes up a logical ID when the name has no letter it could use', () => {
    expect(configFor(undefined, '店舗')).toMatch(/^projectName: '店舗',\nlogicalId: '[a-z]+-[a-z]+',\n$/)
  })
})
