import { inspect } from 'node:util'

import { Output } from './output.js'
import { Value } from './value.js'

export class StringValue extends Value {
  value: string

  constructor (value: string) {
    super()

    if (value === null) {
      throw new Error('String value cannot be null')
    }

    if (value === undefined) {
      throw new Error('String value cannot be undefined')
    }

    this.value = value
  }

  render (output: Output): void {
    output.append(quote(this.value))
  }
}

export function quote (value: string): string {
  // Not ideal but for now inspect() works. Left at its default, it cuts a
  // string off after 10,000 characters and appends a note.
  return inspect(value, { maxStringLength: null })
}
