import { expr, ident, Value } from '../../sourcegen/index.js'
import { Assertion } from './assertion.js'
import { ImportSafetyViolation } from './codegen/safety.js'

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
 * An assertion as stored, with a missing `property` read as `''` and a missing
 * `regex` as `null`, the defaults the wire format writes for them. A stored
 * row may leave either key out (an assertion created before the field
 * existed, or by a client that omits empty fields).
 */
export function withWireDefaults<Source extends string> (assertion: Assertion<Source>): Assertion<Source> {
  return { ...assertion, property: assertion.property ?? '', regex: assertion.regex ?? null }
}

export interface ValueForNumericAssertionOptions {
  hasProperty?: boolean
}

/**
 * The comparisons a numeric assertion builder offers, and the builder method
 * that writes each. These are the only comparisons the runner evaluates
 * against a numeric source; any other one would be constant or always pass.
 */
export const numericAssertionMethods: ReadonlyMap<string, string> = new Map([
  ['EQUALS', 'equals'],
  ['NOT_EQUALS', 'notEquals'],
  ['LESS_THAN', 'lessThan'],
  ['GREATER_THAN', 'greaterThan'],
])

/**
 * Whether a numeric builder writes `target` back exactly. The builder takes a
 * number and stores it with `toString()`, so only a target that is already the
 * canonical spelling of a finite number survives a round trip: '200', '12.5'
 * and '-1' do, while '004200', '1e3', ' 200 ' and '30.50' would be sent back
 * changed, and '5%' or '1500ms' have no number to write at all.
 */
export function isCanonicalNumericTarget (target: unknown): target is string {
  if (typeof target !== 'string') {
    return false
  }
  const number = Number(target)
  return Number.isFinite(number) && String(number) === target
}

const MAX_QUOTED_TARGET_LENGTH = 40

// Stored targets can be whole HTML pages, so the message quotes only their
// start. The cut is made on the raw characters, before quoting, so it never
// splits an escape sequence.
function quoteTarget (target: unknown): string {
  if (target === undefined || target === null) {
    return '<no target>'
  }
  const text = typeof target === 'string' ? target : JSON.stringify(target)
  const characters = [...text]
  const quote = (value: string) => typeof target === 'string' ? JSON.stringify(value) : value
  return characters.length > MAX_QUOTED_TARGET_LENGTH
    ? `${quote(characters.slice(0, MAX_QUOTED_TARGET_LENGTH).join(''))}…`
    : quote(text)
}

/**
 * Emits a numeric-source assertion: `Builder.method([property]).<comparison>(<number>)`.
 *
 * Only an assertion the builder can write exactly is emitted. Anything else
 * (another comparison, no comparison, or a target that is not the canonical
 * spelling of a number) is refused with an `ImportSafetyViolation` rather than
 * written as something that would change the assertion on the next deploy.
 *
 * @throws ImportSafetyViolation for an assertion the builder cannot express.
 */
export function valueForNumericAssertion<Source extends string> (
  klass: string,
  method: string,
  assertion: Assertion<Source>,
  options?: ValueForNumericAssertionOptions,
): Value {
  assertion = withWireDefaults(assertion)
  const hasProperty = (options?.hasProperty ?? false) && assertion.property !== ''
  const comparisonMethod = numericAssertionMethods.get(assertion.comparison)
  const { target } = assertion
  if (comparisonMethod === undefined || !isCanonicalNumericTarget(target)) {
    const subject = [
      assertion.source,
      ...(hasProperty ? [assertion.property] : []),
      assertion.comparison ? assertion.comparison : '<no comparison>',
      quoteTarget(target),
    ].join(' ')
    // A number spelled other than the builder would write it ('004200', '1e3') can
    // be fixed by the user, so name the spelling the builder accepts. An empty or
    // blank target also reads as the number 0, but holds no number to suggest.
    const number = typeof target === 'string' && target.trim() !== '' ? Number(target) : NaN
    const reason = comparisonMethod !== undefined && Number.isFinite(number)
      ? `write the target as ${String(number)}; ${klass}.${method}() writes numbers in their plain form`
      : `${klass}.${method}() only supports equals, notEquals, lessThan and greaterThan with a numeric target`
    throw new ImportSafetyViolation(`Unsupported assertion: ${subject} (${reason})`)
  }
  return expr(ident(klass), builder => {
    builder.member(ident(method))
    builder.call(builder => {
      if (hasProperty) {
        builder.string(assertion.property)
      }
    })
    builder.member(ident(comparisonMethod))
    builder.call(builder => {
      builder.number(Number(target))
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
