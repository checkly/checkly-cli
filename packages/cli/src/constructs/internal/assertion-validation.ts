import { InvalidPropertyValueDiagnostic } from '../construct-diagnostics.js'
import { Diagnostics } from '../diagnostics.js'
import { Assertion } from './assertion.js'
import { NumericBuilderResolver, numericAssertionProblem } from './numeric-assertion.js'

// Shared helpers for the per-monitor assertion validators. Assertion fields are
// declared as plain strings, so an assertion written as an object literal bypasses
// the builder and is type-legal; these helpers report the source/property/comparison
// pairings the deploy schema would reject with a 400.

// Formats the keys of a lookup record as a quoted, comma-separated list for an
// "Expected one of ..." message.
export function quotedKeys (values: Record<string, unknown>): string {
  return Object.keys(values).map(value => `"${value}"`).join(', ')
}

// Reports an invalid assertion as a fatal diagnostic. The property path is the array
// field itself; the offending element index and detail go in the message.
export function addAssertionDiagnostic (
  diagnostics: Diagnostics,
  message: string,
  path = 'request.assertions',
): void {
  diagnostics.add(new InvalidPropertyValueDiagnostic(path, new Error(message)))
}

/**
 * Reports a numeric-source assertion that its builder cannot write back as code
 * (`checkly import`, the export to code and the deploy write-back all refuse it):
 * a comparison the builder lacks, or a target that is not the canonical spelling
 * of a number. `resolve` is the check type's resolver, the one its codegen uses, so
 * deploy and codegen judge the assertion against the same builder. Assertions the
 * resolver does not consider numeric are left to the other validators.
 *
 * `index` is the assertion's position in the array at `path`. Malformed entries
 * (no comparison, a non-string target) are reported, never thrown on.
 */
export function validateNumericAssertion<Source extends string> (
  diagnostics: Diagnostics,
  assertion: Assertion<Source>,
  index: number,
  resolve: NumericBuilderResolver<NoInfer<Source>>,
  path = 'request.assertions',
): void {
  if (typeof assertion !== 'object' || assertion === null) {
    return
  }
  const builder = resolve(assertion)
  if (builder === undefined) {
    return
  }
  const problem = numericAssertionProblem(builder, assertion)
  if (problem === undefined) {
    return
  }
  addAssertionDiagnostic(diagnostics,
    `The assertion at "${path}[${index}]" cannot be written back as code: ${problem}`, path)
}

/**
 * Runs `validateNumericAssertion` on every assertion of an array. A value that is
 * not an array is left to the deploy schema.
 */
export function validateNumericAssertions<Source extends string> (
  diagnostics: Diagnostics,
  assertions: ReadonlyArray<Assertion<Source>> | undefined,
  resolve: NumericBuilderResolver<NoInfer<Source>>,
  path = 'request.assertions',
): void {
  if (!Array.isArray(assertions)) {
    return
  }
  for (const [index, assertion] of assertions.entries()) {
    validateNumericAssertion<Source>(diagnostics, assertion, index, resolve, path)
  }
}
