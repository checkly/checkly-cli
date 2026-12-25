import { describe, it, expect } from 'vitest'
import { parseFields } from '../api-fields.js'
import { InvalidInputError } from '../invalid-input-error.js'

describe('parseFields', () => {
  it('parses string fields with =', () => {
    expect(parseFields(['name=MyCheck', 'tag=prod'])).toEqual({
      name: 'MyCheck',
      tag: 'prod',
    })
  })

  it('parses typed JSON fields with :=', () => {
    expect(parseFields(['activated:=true', 'count:=42', 'tags:=["a","b"]'])).toEqual({
      activated: true,
      count: 42,
      tags: ['a', 'b'],
    })
  })

  it('handles values containing = sign', () => {
    expect(parseFields(['url=https://example.com?a=1'])).toEqual({
      url: 'https://example.com?a=1',
    })
  })

  it('keeps := inside a string value', () => {
    expect(parseFields(['script=if (x := 1)', 'search=a:=b'])).toEqual({
      script: 'if (x := 1)',
      search: 'a:=b',
    })
  })

  it('keeps := inside a JSON value', () => {
    expect(parseFields(['script:="x := 1"'])).toEqual({ script: 'x := 1' })
  })

  it('handles empty string values', () => {
    expect(parseFields(['key='])).toEqual({ key: '' })
  })

  it('later fields override earlier fields with the same key', () => {
    expect(parseFields(['name=Old', 'name=New'])).toEqual({ name: 'New' })
  })

  it('throws on field without = or :=', () => {
    expect(() => parseFields(['broken'])).toThrow('Invalid field format: "broken"')
    expect(() => parseFields(['broken'])).toThrow(InvalidInputError)
  })

  it('throws on invalid JSON in := field', () => {
    expect(() => parseFields(['data:={not json}'])).toThrow('Invalid JSON in field "data"')
  })

  it('handles object JSON values', () => {
    expect(parseFields(['config:={"key":"val"}'])).toEqual({
      config: { key: 'val' },
    })
  })
})
