import { InvalidInputError } from './invalid-input-error.js'

export interface ParsedFields {
  [key: string]: unknown
}

export function parseFields (fields: string[]): ParsedFields {
  const result: ParsedFields = {}

  for (const entry of fields) {
    // The first `=` ends the key, so a `:=` further on belongs to the value.
    const eqIndex = entry.indexOf('=')
    if (eqIndex === -1) {
      throw new InvalidInputError(`Invalid field format: "${entry}". Expected key=value or key:=json.`)
    }

    const raw = entry.slice(eqIndex + 1)
    if (entry[eqIndex - 1] === ':') {
      const key = entry.slice(0, eqIndex - 1)
      try {
        result[key] = JSON.parse(raw)
      } catch {
        throw new InvalidInputError(`Invalid JSON in field "${key}": ${raw}`)
      }
      continue
    }

    result[entry.slice(0, eqIndex)] = raw
  }

  return result
}
