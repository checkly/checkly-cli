import { readFileSync } from 'node:fs'

import Debug from 'debug'

const debug = Debug('checkly:cli:constructs:known-properties')

/**
 * What a value may be. The members of a union are merged, so a shape can
 * allow more than its type does, but never less.
 */
export interface Shape {
  /** Not checked any further. */
  open?: true
  /** Takes an instance of a class, such as a construct. */
  instance?: true
  /** Takes a Checkly location. */
  location?: true
  primitives?: ('string' | 'number' | 'boolean')[]
  /** The literal values the type names. */
  values?: (string | number)[]
  /** The shape of a list's entries, as an index into `shapes`. */
  items?: number
  /** The shapes of an object's properties, as indexes into `shapes`. */
  properties?: Record<string, number>
}

export interface KnownProperties {
  /** The shape of each construct's props, by class name. */
  constructs: Record<string, number>
  /** The shape of each builder's options, by the name of their type. */
  builderOptions: Record<string, number>
  /** The shape of checkly.config.ts. */
  config: number
  /** The locations this version of the CLI knows. */
  locations: string[]
  shapes: Shape[]
}

let knownProperties: KnownProperties | null | undefined

/**
 * The properties constructs and checkly.config.ts take, which the build
 * reads off their types (scripts/prepare-known-properties.ts). Undefined in
 * a checkout that was compiled without the full `prepare`.
 */
export function getKnownProperties (): KnownProperties | undefined {
  if (knownProperties === undefined) {
    try {
      // The same file for the sources, which unit tests run, and for dist.
      const url = new URL('../../../dist/constructs/internal/known-properties.json', import.meta.url)
      knownProperties = JSON.parse(readFileSync(url, 'utf8')) as KnownProperties
    } catch (err) {
      debug('Properties are not checked, their list cannot be read: %s', err)
      knownProperties = null
    }
  }
  return knownProperties ?? undefined
}
