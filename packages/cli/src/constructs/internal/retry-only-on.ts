import { type CheckType, CheckTypes } from '../../constants.js'

/**
 * The check types whose retry strategy may say `onlyOn: 'NETWORK_ERROR'`.
 * Checkly applies the condition only when retrying these types, so the
 * check constructs reject it for every other type, and code generated for
 * a check of another type leaves out whatever `onlyOn` its row holds.
 * Groups are not checks: a group's `onlyOn` applies to its API checks, and
 * is always kept.
 *
 * Constructs load this module, so it must not import any codegen. The
 * validation message in `Check.validateRetryStrategyOnlyOn` names the
 * constructs of these types (ApiCheck and UrlMonitor) and must change with
 * this set.
 */
export const ONLY_ON_NETWORK_ERROR_CHECK_TYPES: ReadonlySet<CheckType> = new Set<CheckType>([
  CheckTypes.API,
  CheckTypes.URL,
])

/**
 * Whether a check of `checkType` may retry only on network errors; an
 * unknown type may not. Takes any string, as codegen reads the type from a
 * stored row.
 */
export function supportsOnlyOnNetworkError (checkType: string | undefined): boolean {
  const supported: ReadonlySet<string> = ONLY_ON_NETWORK_ERROR_CHECK_TYPES
  return checkType !== undefined && supported.has(checkType)
}

/**
 * The strategy without its `onlyOn` condition, for a check that does not
 * support one. Anything other than an object (null for no retries) is
 * returned as it is.
 */
export function withoutOnlyOn<T> (strategy: T): T {
  if (strategy === null || typeof strategy !== 'object' || Array.isArray(strategy)) {
    return strategy
  }
  return Object.fromEntries(Object.entries(strategy).filter(([key]) => key !== 'onlyOn')) as T
}
