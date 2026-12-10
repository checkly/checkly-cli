import { expr, ident, object, Value } from '../../sourcegen/index.js'
import { Assertion } from './assertion.js'

/**
 * Rejects an assertion source that has no codegen case.
 *
 * The `never` parameter makes an unhandled source a compile-time error: adding a
 * member to a monitor's assertion source union without adding the matching codegen
 * case fails to typecheck. The runtime throw remains because wire data may carry a
 * source this version of the CLI does not know about.
 */
export function unsupportedAssertionSource (source: never, kind?: string): never {
  const prefix = kind === undefined ? 'Unsupported' : `Unsupported ${kind}`
  throw new Error(`${prefix} assertion source ${String(source)}`)
}

/**
 * An assertion as stored, with a missing `target` or `property` read as `''`
 * and a missing `regex` as `null`, the defaults the wire format writes for
 * them. A stored row may leave any of these keys out (an assertion created
 * before the field existed, or by a client that omits empty fields).
 */
export function withWireDefaults<Source extends string> (assertion: Assertion<Source>): Assertion<Source> {
  return {
    ...assertion,
    target: assertion.target ?? '',
    property: assertion.property ?? '',
    regex: assertion.regex ?? null,
  }
}

/**
 * Emits the assertion as the raw `Assertion` object literal
 * (`{ source, comparison, target, property, regex }`). Used when a stored
 * assertion holds a value its builder cannot express; the `Assertion` type
 * accepts every field as a plain string, so the literal type-checks and keeps
 * the stored value unchanged.
 */
export function valueForRawAssertion<Source extends string> (assertion: Assertion<Source>): Value {
  assertion = withWireDefaults(assertion)
  return object(builder => {
    builder.string('source', assertion.source)
    builder.string('comparison', assertion.comparison)
    builder.string('target', assertion.target)
    builder.string('property', assertion.property)
    if (assertion.regex === null) {
      builder.null('regex')
    } else {
      builder.string('regex', assertion.regex)
    }
  })
}

export interface ValueForNumericAssertionOptions {
  hasProperty?: boolean
}

// A Map rather than an object so that inherited keys such as `constructor`
// never match a stored comparison.
const numericBuilderMethods = new Map([
  ['EQUALS', 'equals'],
  ['NOT_EQUALS', 'notEquals'],
  ['LESS_THAN', 'lessThan'],
  ['GREATER_THAN', 'greaterThan'],
])

/**
 * Emits a numeric assertion as `Builder.method([property]).<comparison>(<number>)`.
 *
 * The numeric builders only offer `equals`, `notEquals`, `lessThan` and
 * `greaterThan`, and only take a number. The API accepts any comparison and
 * any string target for some numeric sources (e.g. a status code with
 * `IS_EMPTY`, or a response time with an empty or templated target), so a
 * stored assertion the builder cannot express exactly is emitted as the raw
 * `Assertion` object literal instead. The codegen must not fail, write `NaN`,
 * or change the stored value for an assertion the API accepted.
 *
 * The builder writes its number back with `toString()`, so it is used only
 * when that reproduces the stored target exactly ('200', '12.5', '-1'). A
 * target it would rewrite (' 200 ', '1e3', '30.50', '5%', '{{CODE}}', '')
 * keeps its stored string in the raw literal.
 */
export function valueForNumericAssertion<Source extends string> (
  klass: string,
  method: string,
  assertion: Assertion<Source>,
  options?: ValueForNumericAssertionOptions,
): Value {
  assertion = withWireDefaults(assertion)
  const comparisonMethod = numericBuilderMethods.get(assertion.comparison)
  // The type check comes first, since stored data is not bound by the
  // `Assertion` type. 'NaN' and 'Infinity' reproduce themselves but cannot be
  // written as number literals, hence the finiteness check.
  const target = assertion.target as unknown
  const value = Number(target)
  if (comparisonMethod === undefined
    || typeof target !== 'string'
    || !Number.isFinite(value)
    || String(value) !== target) {
    return valueForRawAssertion(assertion)
  }
  return expr(ident(klass), builder => {
    builder.member(ident(method))
    builder.call(builder => {
      const hasProperty = options?.hasProperty ?? false
      if (hasProperty && assertion.property !== '') {
        builder.string(assertion.property)
      }
    })
    builder.member(ident(comparisonMethod))
    builder.call(builder => {
      builder.number(value)
    })
  })
}

export interface ValueForBooleanAssertionOptions {
  hasProperty?: boolean
}

// Emits a boolean-target assertion: `Builder.method([property]).equals(true|false)`.
// Boolean targets only support EQUALS and carry no regex.
export function valueForBooleanAssertion<Source extends string> (
  klass: string,
  method: string,
  assertion: Assertion<Source>,
  options?: ValueForBooleanAssertionOptions,
): Value {
  assertion = withWireDefaults(assertion)
  return expr(ident(klass), builder => {
    builder.member(ident(method))
    builder.call(builder => {
      const hasProperty = options?.hasProperty ?? false
      if (hasProperty && assertion.property !== '') {
        builder.string(assertion.property)
      }
    })
    switch (assertion.comparison) {
      case 'EQUALS':
        builder.member(ident('equals'))
        builder.call(builder => {
          builder.boolean(assertion.target === 'true')
        })
        break
      default:
        throw new Error(`Unsupported comparison ${assertion.comparison} for assertion source ${assertion.source}`)
    }
  })
}

export interface ValueForGeneralAssertionOptions {
  hasProperty?: boolean
  hasRegex?: boolean
}

export function valueForGeneralAssertion<Source extends string> (
  klass: string,
  method: string,
  assertion: Assertion<Source>,
  options?: ValueForGeneralAssertionOptions,
): Value {
  assertion = withWireDefaults(assertion)
  return expr(ident(klass), builder => {
    builder.member(ident(method))
    builder.call(builder => {
      const hasProperty = options?.hasProperty ?? true
      if (hasProperty && assertion.property !== '') {
        builder.string(assertion.property)
      }

      const hasRegex = options?.hasRegex ?? true
      if (hasRegex && assertion.regex !== '' && assertion.regex !== null) {
        builder.string(assertion.regex)
      }
    })
    switch (assertion.comparison) {
      case 'EQUALS':
        builder.member(ident('equals'))
        builder.call(builder => {
          builder.string(assertion.target)
        })
        break
      case 'NOT_EQUALS':
        builder.member(ident('notEquals'))
        builder.call(builder => {
          builder.string(assertion.target)
        })
        break
      case 'HAS_KEY':
        builder.member(ident('hasKey'))
        builder.call(builder => {
          builder.string(assertion.target)
        })
        break
      case 'NOT_HAS_KEY':
        builder.member(ident('notHasKey'))
        builder.call(builder => {
          builder.string(assertion.target)
        })
        break
      case 'HAS_VALUE':
        builder.member(ident('hasValue'))
        builder.call(builder => {
          builder.string(assertion.target)
        })
        break
      case 'NOT_HAS_VALUE':
        builder.member(ident('notHasValue'))
        builder.call(builder => {
          builder.string(assertion.target)
        })
        break
      case 'IS_EMPTY':
        builder.member(ident('isEmpty'))
        builder.call(builder => {
          builder.empty()
        })
        break
      case 'NOT_EMPTY':
        builder.member(ident('notEmpty'))
        builder.call(builder => {
          builder.empty()
        })
        break
      case 'LESS_THAN':
        builder.member(ident('lessThan'))
        builder.call(builder => {
          builder.string(assertion.target)
        })
        break
      case 'GREATER_THAN':
        builder.member(ident('greaterThan'))
        builder.call(builder => {
          builder.string(assertion.target)
        })
        break
      case 'CONTAINS':
        builder.member(ident('contains'))
        builder.call(builder => {
          builder.string(assertion.target)
        })
        break
      case 'NOT_CONTAINS':
        builder.member(ident('notContains'))
        builder.call(builder => {
          builder.string(assertion.target)
        })
        break
      case 'IS_NULL':
        builder.member(ident('isNull'))
        builder.call(builder => {
          builder.empty()
        })
        break
      case 'NOT_NULL':
        builder.member(ident('isNotNull'))
        builder.call(builder => {
          builder.empty()
        })
        break
      default:
        throw new Error(`Unsupported comparison ${assertion.comparison} for assertion source ${assertion.source}`)
    }
  })
}
