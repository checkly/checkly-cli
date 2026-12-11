import type { Assertion as ApiAssertion } from '../api-assertion.js'
import type { DnsAssertion } from '../dns-assertion.js'
import type { GrpcAssertion } from '../grpc-assertion.js'
import type { IcmpAssertion } from '../icmp-assertion.js'
import type { TcpAssertion } from '../tcp-monitor.js'
import type { TracerouteAssertion } from '../traceroute-assertion.js'
import type { UrlAssertion } from '../url-assertion.js'
import { Assertion, withWireDefaults } from './assertion.js'

// What a numeric-source assertion must look like for its builder to write it back
// exactly, and which builder writes it for each check type (SSL's lives with its
// grammar, in ssl-assertion-grammar.ts). Both codegen (which refuses anything else)
// and deploy validation read this module, so the two cannot disagree. It must not
// import sourcegen, codegen or check-type modules at runtime (type-only imports of
// the assertion types are erased): constructs load it.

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
 * The builder call that writes a numeric-source assertion, e.g.
 * `AssertionBuilder.statusCode()`. `hasProperty` means the builder method takes the
 * assertion's property as its argument (`IcmpAssertionBuilder.latency('avg')`).
 */
export interface NumericBuilder {
  klass: string
  method: string
  hasProperty?: boolean
}

/**
 * A numeric assertion its builder cannot write. `subject` spells the assertion
 * (`STATUS_CODE CONTAINS "20"`) and `reason` says what the builder needs instead.
 * Each caller frames the two in its own message.
 */
export interface NumericAssertionProblem {
  subject: string
  reason: string
}

/**
 * Why the numeric builder `klass.method()` cannot write `assertion` back exactly,
 * or `undefined` when it can. The builder can write only the comparisons in
 * `numericAssertionMethods` with a target that is the canonical spelling of a number.
 */
export function numericAssertionProblem<Source extends string> (
  builder: NumericBuilder,
  assertion: Assertion<Source>,
): NumericAssertionProblem | undefined {
  const { klass, method } = builder
  assertion = withWireDefaults(assertion)
  const comparisonMethod = numericAssertionMethods.get(assertion.comparison)
  const { target } = assertion
  if (comparisonMethod !== undefined && isCanonicalNumericTarget(target)) {
    return undefined
  }
  const hasProperty = (builder.hasProperty ?? false) && assertion.property !== ''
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
  let reason: string
  if (comparisonMethod === undefined) {
    reason = `${klass}.${method}() only supports equals, notEquals, lessThan and greaterThan with a numeric target`
  } else if (Number.isFinite(number)) {
    reason = `write the target as ${String(number)}; ${klass}.${method}() writes numbers in their plain form`
  } else {
    reason = `${klass}.${method}() needs a numeric target`
  }
  return { subject, reason }
}

/**
 * Returns the builder that writes an assertion of one check type, or `undefined`
 * when the assertion's source (and property) is not numeric.
 */
export type NumericBuilderResolver<Source extends string> = (assertion: Assertion<Source>) => NumericBuilder | undefined

// Each table lists the sources whose assertions are always numeric; `satisfies`
// rejects a key that is not one of the check type's sources. Codegen excludes a
// table's keys (exported as `<Type>NumericSource`) from its switch over the
// remaining sources, so the compiler checks that every source is handled by either
// the resolver or the switch.
function numericBuilderBySource<Source extends string> (
  builders: Partial<Record<Source, NumericBuilder>>,
): NumericBuilderResolver<Source> {
  return assertion => Object.hasOwn(builders, assertion.source) ? builders[assertion.source] : undefined
}

const apiNumericBuilders = {
  STATUS_CODE: { klass: 'AssertionBuilder', method: 'statusCode' },
  RESPONSE_TIME: { klass: 'AssertionBuilder', method: 'responseTime' },
} satisfies Partial<Record<ApiAssertion['source'], NumericBuilder>>
export type ApiNumericSource = keyof typeof apiNumericBuilders
export const numericBuilderForApiAssertion = numericBuilderBySource<ApiAssertion['source']>(apiNumericBuilders)

const urlNumericBuilders = {
  STATUS_CODE: { klass: 'UrlAssertionBuilder', method: 'statusCode' },
} satisfies Partial<Record<UrlAssertion['source'], NumericBuilder>>
export type UrlNumericSource = keyof typeof urlNumericBuilders
export const numericBuilderForUrlAssertion = numericBuilderBySource<UrlAssertion['source']>(urlNumericBuilders)

const dnsNumericBuilders = {
  RESPONSE_TIME: { klass: 'DnsAssertionBuilder', method: 'responseTime' },
} satisfies Partial<Record<DnsAssertion['source'], NumericBuilder>>
export type DnsNumericSource = keyof typeof dnsNumericBuilders
export const numericBuilderForDnsAssertion = numericBuilderBySource<DnsAssertion['source']>(dnsNumericBuilders)

const tcpNumericBuilders = {
  RESPONSE_TIME: { klass: 'TcpAssertionBuilder', method: 'responseTime' },
} satisfies Partial<Record<TcpAssertion['source'], NumericBuilder>>
export type TcpNumericSource = keyof typeof tcpNumericBuilders
export const numericBuilderForTcpAssertion = numericBuilderBySource<TcpAssertion['source']>(tcpNumericBuilders)

const icmpNumericBuilders = {
  LATENCY: { klass: 'IcmpAssertionBuilder', method: 'latency', hasProperty: true },
} satisfies Partial<Record<IcmpAssertion['source'], NumericBuilder>>
export type IcmpNumericSource = keyof typeof icmpNumericBuilders
export const numericBuilderForIcmpAssertion = numericBuilderBySource<IcmpAssertion['source']>(icmpNumericBuilders)

const grpcNumericBuilders = {
  RESPONSE_TIME: { klass: 'GrpcAssertionBuilder', method: 'responseTime' },
  GRPC_STATUS_CODE: { klass: 'GrpcAssertionBuilder', method: 'statusCode' },
} satisfies Partial<Record<GrpcAssertion['source'], NumericBuilder>>
export type GrpcNumericSource = keyof typeof grpcNumericBuilders
export const numericBuilderForGrpcAssertion = numericBuilderBySource<GrpcAssertion['source']>(grpcNumericBuilders)

const tracerouteNumericBuilders = {
  RESPONSE_TIME: { klass: 'TracerouteAssertionBuilder', method: 'responseTime', hasProperty: true },
  HOP_COUNT: { klass: 'TracerouteAssertionBuilder', method: 'hopCount' },
  PACKET_LOSS: { klass: 'TracerouteAssertionBuilder', method: 'packetLoss' },
} satisfies Partial<Record<TracerouteAssertion['source'], NumericBuilder>>
export type TracerouteNumericSource = keyof typeof tracerouteNumericBuilders
export const numericBuilderForTracerouteAssertion =
  numericBuilderBySource<TracerouteAssertion['source']>(tracerouteNumericBuilders)
