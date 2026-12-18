import { inspect } from 'node:util'

import { Comment, TrailingCommentValue } from './comment.js'
import { Output } from './output.js'
import { Value } from './value.js'

/** A name that can be bound, or be an object key without quotes. */
export const IDENTIFIER = /^[A-Za-z_$][\w$]*$/

/**
 * A property name as an object literal spells it, quoted unless it is an
 * identifier. `__proto__` is computed: quoted or not, the plain form sets the
 * prototype instead of a property.
 */
function propertyName (name: string): string {
  if (name === '__proto__') {
    return `['__proto__']`
  }
  // On one line: a long value with line breaks may be split into a sum of
  // strings, which a key cannot be.
  return IDENTIFIER.test(name) ? name : inspect(name, { breakLength: Infinity, maxStringLength: null })
}

export interface ObjectPropertyOptions {
  order?: number
  leadingComment?: Comment
  trailingComment?: Comment
}

export class ObjectProperty {
  name: string
  value: Value
  options?: ObjectPropertyOptions

  constructor (name: string, value: Value, options?: ObjectPropertyOptions) {
    this.name = name
    this.value = value
    this.options = options
  }
}

export type ObjectPropertySorter = (a: ObjectProperty, b: ObjectProperty) => number

export interface ObjectValueOptions {
  sort?: ObjectPropertySorter
}

export function sortObjectPropertiesByName (a: ObjectProperty, b: ObjectProperty): number {
  if (a.name < b.name) {
    return -1
  }

  if (a.name > b.name) {
    return 1
  }

  return 0
}

export function sortObjectPropertiesByOrder (a: ObjectProperty, b: ObjectProperty): number {
  const orderA = (a.options?.order ?? 0)
  const orderB = (b.options?.order ?? 0)

  if (orderA < orderB) {
    return -1
  }

  if (orderA > orderB) {
    return 1
  }

  return 0
}

export function sortObjectPropertiesByOrderAndName (a: ObjectProperty, b: ObjectProperty): number {
  const result = sortObjectPropertiesByOrder(a, b)
  return result === 0 ? sortObjectPropertiesByName(a, b) : result
}

export class ObjectValue extends Value {
  value: ObjectProperty[] = []
  options?: ObjectValueOptions

  constructor (value: ObjectProperty[], options?: ObjectValueOptions) {
    super()
    this.value = value
    this.options = options
  }

  isEmpty (): boolean {
    return this.value.length === 0
  }

  render (output: Output): void {
    const sorter = this.options?.sort ?? sortObjectPropertiesByOrderAndName
    const properties = [...this.value].sort(sorter)

    output.append('{')
    output.increaseIndent()

    for (const { name, value, options } of properties) {
      output.endLine({
        collapse: true,
      })
      if (options?.leadingComment) {
        options.leadingComment.render(output)
        output.endLine({
          collapse: true,
        })
      }
      output.append(propertyName(name))
      output.append(':')
      output.cosmeticWhitespace()
      value.render(output)
      output.append(',')
      const trailingComment = options?.trailingComment
        ?? (value instanceof TrailingCommentValue ? value.comment : undefined)
      if (trailingComment) {
        output.cosmeticWhitespace()
        trailingComment.render(output)
        output.endLine({
          collapse: true,
        })
      }
    }

    output.decreaseIndent()
    // A trailing line comment has ended the last line already.
    output.endLine({ collapse: true })
    output.append('}')
  }
}
