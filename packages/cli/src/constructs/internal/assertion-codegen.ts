import { expr, ident, Value } from '../../sourcegen/index.js'
import { Assertion, withWireDefaults } from './assertion.js'
import { ImportSafetyViolation } from './codegen/safety.js'
import { NumericBuilder, numericAssertionMethods, numericAssertionProblem } from './numeric-assertion.js'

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
 * Emits a numeric-source assertion: `klass.method([property]).<comparison>(<number>)`.
 *
 * Only an assertion the builder can write exactly is emitted. Anything else
 * (another comparison, no comparison, or a target that is not the canonical
 * spelling of a number) is refused with an `ImportSafetyViolation` rather than
 * written as something that would change the assertion on the next deploy.
 *
 * @throws ImportSafetyViolation for an assertion the builder cannot express.
 */
export function valueForNumericAssertion<Source extends string> (
  builder: NumericBuilder,
  assertion: Assertion<Source>,
): Value {
  const { klass, method } = builder
  const problem = numericAssertionProblem(builder, assertion)
  if (problem !== undefined) {
    throw new ImportSafetyViolation(`Unsupported assertion: ${problem.subject} (${problem.reason})`)
  }
  assertion = withWireDefaults(assertion)
  const hasProperty = (builder.hasProperty ?? false) && assertion.property !== ''
  // Present: numericAssertionProblem reports every comparison without a method.
  const comparisonMethod = numericAssertionMethods.get(assertion.comparison)!
  const target = assertion.target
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
