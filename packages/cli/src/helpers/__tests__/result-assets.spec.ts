import { minimatch } from 'minimatch'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../rest/api.js', () => ({
  assetManifests: { getForCheckResult: vi.fn(), getForTestSessionResult: vi.fn() },
}))

import * as api from '../../rest/api.js'
import type { AssetManifestEntry } from '../../rest/asset-manifests.js'
import { fetchAssetManifest, filterAssetsBySelector, selectAssets } from '../result-assets.js'

const names = ['shot[1].png', 'shot2.png', '#1.png', 'login [chromium]/a.png', 'login [firefox]/a.png', 'plain.txt']
const assets = names.map(name => ({ type: 'file', name, url: `/${name}`, source: 'runner' }) as AssetManifestEntry)
const source = { kind: 'check-result', checkId: 'c', resultId: 'r' } as const

async function find (asset: string) {
  const manifest = await fetchAssetManifest(source, { name: asset })
  const listed = filterAssetsBySelector(manifest.assets, asset).map(({ name }) => name)
  expect(selectAssets(manifest.assets, { asset }).map(({ name }) => name)).toEqual(listed)
  return listed
}

describe('selecting an asset by name', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Filters names like the API does.
    const options = { nocase: true, dot: true, matchBase: true, nobrace: true, noext: true }
    vi.mocked(api.assetManifests.getForCheckResult).mockImplementation((_check, _result, filters) => Promise.resolve({
      assets: assets.filter(({ name }) => minimatch(name, filters!.name!, options)),
    }))
  })

  it.each(names)('finds %s', async name => {
    expect(await find(name)).toEqual([name])
  })

  it('still reads brackets as a pattern first', async () => {
    expect(await find('shot[12].png')).toEqual(['shot2.png'])
    expect(api.assetManifests.getForCheckResult).toHaveBeenCalledTimes(1)
  })

  it('does not ask again for a pattern that finds nothing', async () => {
    expect(await find('shot[3]*')).toEqual([])
    expect(api.assetManifests.getForCheckResult).toHaveBeenCalledTimes(1)
  })

  it('asks for a full name when two folders contain the same file name', () => {
    const duplicates = ['a/s[1].png', 'b/s[1].png'].map(entryName => (
      { ...assets[0], name: 's[1].png', archive: { entryName } } as AssetManifestEntry
    ))
    expect(filterAssetsBySelector(duplicates, 's[1].png')).toEqual(duplicates)
    expect(() => selectAssets(duplicates, { asset: 's[1].png' })).toThrow('matches multiple assets')
    expect(selectAssets(duplicates, { asset: 'b/s[1].png' })).toEqual([duplicates[1]])
  })

  it('finds nothing for an unknown name', async () => {
    expect(await find('shot[3].png')).toEqual([])
    expect(await find('unknown.png')).toEqual([])
  })
})
