import { describe, expect, it } from 'vitest'

import { generateConstructFiles } from '../../codegen/generate.js'
import { Context } from '../internal/codegen/context.js'

function generatedPaths (names: string[]) {
  const { files, failures } = generateConstructFiles({
    resources: names.map((name, index) => ({
      type: 'check',
      logicalId: `check-${index}`,
      physicalId: `id-${index}`,
      payload: {
        id: `id-${index}`,
        checkType: 'BROWSER',
        name,
        script: 'export {}',
        locations: [],
        tags: [],
      },
    })),
  })
  expect(failures).toEqual([])
  return files.map(file => file.path)
}

describe('files generated for a resource with a long name', () => {
  it('stay within the 255 bytes a file name may take, and apart from each other', () => {
    const paths = generatedPaths([`${'a'.repeat(254)}b`, `${'a'.repeat(254)}c`])
    expect(paths).toHaveLength(4)
    expect(new Set(paths).size).toBe(4)
    const segments = paths.flatMap(path => path.split('/'))
    expect(Math.max(...segments.map(segment => segment.length))).toBeLessThanOrEqual(255)
  })

  it('keep the whole name while it fits', () => {
    const name = 'a'.repeat(240)
    expect(generatedPaths([name])).toContain(`resources/browser-checks/${name}/${name}.check.ts`)
  })

  it('leave the name of a snippet alone, by which scripts require it', () => {
    const name = 's'.repeat(250)
    expect(new Context().snippetFilePath(1, name).fullPath).toContain(name)
  })
})
