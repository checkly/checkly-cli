import { describe, expect, it } from 'vitest'

import { Output, unknown } from '../index.js'

const render = (value: unknown): string => {
  const output = new Output()
  unknown(value).render(output)
  return output.finalize()
}

const evaluate = (source: string): unknown => new Function(`return (${source})`)()

describe('unknown', () => {
  it.each([
    'user-id', '@type', 'a.b', '', '01', '1e3', '$ref', 'class', 'a\'b', 'x: globalThis.injected = 1, y', '__proto__',
    `${'a'.repeat(80)}\nb`,
  ])('writes the key %j so that it reads back as the same key', key => {
    const value = JSON.parse(`{ ${JSON.stringify(key)}: { "nested": 1 } }`)
    expect(JSON.stringify(evaluate(render(value)))).toBe(JSON.stringify(value))
    expect(globalThis).not.toHaveProperty('injected')
  })

  it('leaves an identifier unquoted', () => {
    expect(render({ name: 1 })).toContain('name: 1')
  })

  it('writes a long string in full', () => {
    const value = ['a'.repeat(12_000), 'line\n'.repeat(4_000)]
    expect(evaluate(render(value))).toEqual(value)
  })
})
