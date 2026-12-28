import { describe, it, expect } from 'vitest'

import { stripAnsi } from '../render.js'
import { formatAssertionLine, truncate } from '../assertion-line.js'

describe('truncate', () => {
  it('does not flag a value as truncated when it fits the char cap', () => {
    const { truncated, result } = truncate('hello', { chars: 300, ending: '...truncated...' })
    expect(truncated).toBe(false)
    expect(result).toBe('hello')
  })

  it('truncates by code point and appends the ending when the cap is exceeded', () => {
    const { truncated, result } = truncate('abcdef', { chars: 3, ending: '…' })
    expect(truncated).toBe(true)
    expect(result).toBe('abc…')
  })

  it('measures the cap in code points, not UTF-16 units', () => {
    // 200 emoji: 200 code points but 400 UTF-16 units. With a 300-char cap the
    // value fits by code point, so it must be left whole with no truncation
    // suffix — measuring `.length` (400) would wrongly flag it as truncated.
    const emoji = '😀'.repeat(200)
    const { truncated, result } = truncate(emoji, { chars: 300, ending: '...truncated...' })
    expect(truncated).toBe(false)
    expect(result).toBe(emoji)
    expect(result).not.toContain('truncated')
  })

  it('never splits a surrogate pair when cutting astral characters', () => {
    const { result } = truncate('😀'.repeat(5), { chars: 2, ending: '' })
    expect(result).toBe('😀😀')
    expect([...result]).toHaveLength(2)
  })

  it('caps stringified objects, which have no meaningful length', () => {
    const { truncated, result } = truncate({ a: 'x'.repeat(500) }, { chars: 100, ending: '…' })
    expect(truncated).toBe(true)
    expect([...result]).toHaveLength(101) // 100 code points + the single-char ending
  })
})

describe('formatAssertionLine', () => {
  // What the runner stores for `$.items.length` equals 3, with two items.
  const length = { source: 'JSON_BODY', property: '$.items.length', comparison: 'EQUALS', target: '3', actual: '' }

  it('shows the error of a failed assertion when the runner stored no value', () => {
    const error = 'Expected 2 to be equal to 3'
    const line = '✖ JSON body property "$.items.length" equals target "3". Expected 2 to be equal to 3'
    expect(stripAnsi(formatAssertionLine({ ...length, error }))).toBe(line)
    expect(stripAnsi(formatAssertionLine({ ...length, actual: null, error }))).toBe(line)
  })

  it('cuts a long error, which can quote the response body', () => {
    const error = `Expected ${'<p>\n'.repeat(1000)} to be equal to 3`
    expect(stripAnsi(formatAssertionLine({ ...length, error }))).toMatch(/^(.*\n){5}\.\.\.truncated\.\.\.$/)
  })

  it('claims no empty value for a passed assertion', () => {
    expect(stripAnsi(formatAssertionLine({ ...length, error: '' })))
      .toBe('✔ JSON body property "$.items.length" equals target "3".')
  })
})
