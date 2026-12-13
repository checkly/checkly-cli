import path from 'node:path'

import type { TSESTree } from '@typescript-eslint/types'

import * as constructs from '../../constructs/index.js'
import { AlertChannel } from '../../constructs/alert-channel.js'
import { CheckGroupV1 } from '../../constructs/check-group-v1.js'
import { Construct } from '../../constructs/construct.js'
import type { Context } from '../../constructs/internal/codegen/index.js'
import { ImportSafetyViolation } from '../../constructs/internal/codegen/safety.js'
import { PrivateLocation } from '../../constructs/private-location.js'
import { StatusPage } from '../../constructs/status-page.js'
import { StatusPageService } from '../../constructs/status-page-service.js'
import { StatusPageV3 } from '../../constructs/status-page-v3.js'
import { StatusPageV3Component } from '../../constructs/status-page-v3-component.js'
import { hasEscalationPolicy, valueForAlertEscalation } from '../../constructs/alert-escalation-policy-codegen.js'
import { valueForAssertion } from '../../constructs/api-assertion-codegen.js'
import { valueForDnsAssertion } from '../../constructs/dns-assertion-codegen.js'
import { valueForFrequency } from '../../constructs/frequency-codegen.js'
import { valueForGrpcAssertion } from '../../constructs/grpc-assertion-codegen.js'
import { valueForIcmpAssertion } from '../../constructs/icmp-assertion-codegen.js'
import { valueForDate } from '../../constructs/maintenance-window-codegen.js'
import { valueForRetryStrategy } from '../../constructs/retry-strategy-codegen.js'
import { valueForSslAssertion } from '../../constructs/ssl-assertion-codegen.js'
import { valueForTcpAssertion } from '../../constructs/tcp-monitor-codegen.js'
import { valueForTracerouteAssertion } from '../../constructs/traceroute-assertion-codegen.js'
import { valueForUrlAssertion } from '../../constructs/url-assertion-codegen.js'
import {
  ArgumentsValue,
  ArrayValue,
  BooleanValue,
  CallExpressionValue,
  GeneratedFile,
  IdentifierValue,
  LineComment,
  MemberExpressionValue,
  NewExpressionValue,
  NullValue,
  NumberValue,
  ObjectValue,
  sortObjectPropertiesByOrderAndName,
  StringValue,
  TrailingCommentValue,
  UndefinedValue,
  Value,
} from '../../sourcegen/index.js'
import { type ModuleImport, moduleDeclarations, resolvesTo } from './imports.js'
import {
  fitsLine, isPlainLiteral, layoutList, type LiteralEdit, objectInline, quoteString, renderKey, type SourceStyle,
  type ValueLayout,
} from './literal-edit.js'
import { type ReferenceFriend, WriteBackContext } from './references.js'
import { checklyBindings, memberName, type Node, type ParsedSource, WriteBackSkipped } from './source-file.js'

/**
 * Edits of the properties a construct spells with a helper expression rather
 * than a literal: `frequency: Frequency.EVERY_5M`,
 * `retryStrategy: RetryStrategyBuilder.fixedStrategy({ … })`,
 * `alertEscalationPolicy: AlertEscalationBuilder.runBasedEscalation(…)`,
 * `assertions: [AssertionBuilder.statusCode().equals(200)]`, a date
 * the account reports as an ISO string: `startsAt: new Date('…')`, and a
 * reference to another resource: `group: backendGroup` (a construct of the
 * project, imported from the file that exports it) or
 * `group: CheckGroupV2.fromId(42)`.
 *
 * The expression is built by the same codegen `checkly import` uses for the
 * property, so the text written is the one an import would have generated;
 * only the rendering differs, following the file's quotes, indentation and
 * line ending the way `renderValue` does for literals (`sourcegen`'s own
 * printer fixes all three). The classes the expression references are
 * looked up under the names the file binds them to, and added to its
 * `checkly/constructs` import when it lacks them; a construct of another
 * file is imported from it (`imports.ts`).
 *
 * An existing value is replaced only when it is a plain literal or an
 * expression on the same helper whose arguments are literals: a variable
 * inside `fixedStrategy({ maxRetries: retries })` is something the user
 * meant, and a rewrite must not throw it away. A reference likewise replaces
 * only `null`, a literal, `<Class>.fromId(<literal>)`, a variable that
 * provably holds a construct (a `const` initialised with `new <Class>(…)` or
 * `fromId`, or an import of a construct another file exports), and lists
 * and objects of those (`isReplaceableReference`); a variable holding a
 * choice the code makes (`env === 'prod' ? prodGroup : stagingGroup`) is
 * kept.
 */

export type HelperKind = 'frequency' | 'retryStrategy' | 'alertEscalation' | 'assertions' | 'date' | 'reference' | 'list'

type AssertionCodegen = (genfile: GeneratedFile, assertion: any) => Value

/** The codegen for each assertion builder a monitor class spells its assertions with. */
const ASSERTION_CODEGENS = {
  AssertionBuilder: valueForAssertion,
  UrlAssertionBuilder: valueForUrlAssertion,
  TcpAssertionBuilder: valueForTcpAssertion,
  DnsAssertionBuilder: valueForDnsAssertion,
  GrpcAssertionBuilder: valueForGrpcAssertion,
  SslAssertionBuilder: valueForSslAssertion,
  IcmpAssertionBuilder: valueForIcmpAssertion,
  TracerouteAssertionBuilder: valueForTracerouteAssertion,
} satisfies Record<string, AssertionCodegen>

export type AssertionBuilderName = keyof typeof ASSERTION_CODEGENS

/** The names of every assertion builder: each spells the same property, so a file may hold any of them. */
export const ASSERTION_BUILDERS: readonly string[] = Object.keys(ASSERTION_CODEGENS)

interface HelperEditBase extends Omit<LiteralEdit, 'helper'> {
  /** Sibling keys of the property that make the edit wrong (`doubleCheck` beside `retryStrategy`). */
  unless?: string[]
  /**
   * A plain value to write instead of the expression when the node being
   * replaced is itself a plain literal: a whole-minute `frequency` stays a
   * number in a file that spells it as one. The choice is made where the
   * node is known, in `apply-edits.ts`; the planner never sees the file.
   */
  literalAlternative?: unknown
}

/**
 * Thrown by a reference edit's builder for a property `checkly import` would
 * leave out because it holds its default, where the code does not hold it
 * either: the code already says what Checkly holds, and there is nothing to
 * write. The edit is dropped without a reason.
 */
export class LeftAtDefault extends WriteBackSkipped {}

/**
 * How a reference edit builds its value: the codegen the import uses for
 * the property, run on the construct's own write-back context
 * (`references.ts`), which knows the project's constructs other code can
 * refer to by variable. `friends` are the constructs registered on it.
 */
export interface ReferenceBuilder {
  context: Context
  friends: readonly ReferenceFriend[]
  /** The expression for `value`, the property's value as `entry.before` holds it. */
  build: (genfile: GeneratedFile, context: Context, value: unknown) => Value
}

/**
 * An element of a list of references a list edit writes: a private location
 * by its slug name, kept as the string the code spells it with, or a
 * resource by its physical id, which the edit's builder spells.
 */
export type ListElement = { slug: string } | { id: string }

/**
 * What a list edit changes in a list of references (`alertChannels`,
 * `privateLocations`): the elements naming a removed resource go, the added
 * ones are appended, and every other element keeps its text and place.
 * The elements of a literal array in the code are known by position: the
 * construct was loaded from it, so element `i` of the array is element `i`
 * of the list the construct holds, whose ids `held` gives.
 */
export interface ListChange {
  /** What an element names, for a reason: `alert channel`. */
  noun: string
  /** The physical id of each element of the list the construct holds, in order; undefined where it is not known. */
  held: readonly (string | undefined)[]
  /** The ids whose elements are removed: every element naming one. */
  remove: readonly string[]
  /** The ids appended, in order, spelled by the edit's builder. */
  add: readonly string[]
  /**
   * The whole list to write when the code has none (the construct took it
   * from a default), or why it cannot be written.
   */
  missing: readonly ListElement[] | { refused: string }
}

/**
 * An edit of a helper-spelled property. The class the expression is built
 * on follows from the kind, except for assertions, where each monitor class
 * has its own builder, and references, which the codegen spells with a
 * variable or the `fromId` of the referenced class. A list edit is a
 * reference edit of single elements of a list (`ListChange`); its builder
 * takes `ListElement`s and returns an array of their expressions.
 */
export type HelperEdit = HelperEditBase & (
  | { helper: 'frequency' | 'retryStrategy' | 'alertEscalation' | 'date', builder?: undefined, reference?: undefined }
  | { helper: 'assertions', builder: AssertionBuilderName, reference?: undefined }
  | { helper: 'reference', builder?: undefined, reference: ReferenceBuilder }
  | { helper: 'list', builder?: undefined, reference: ReferenceBuilder, list: ListChange }
)

/** A helper edit whose expression is built on one class (or one of the assertion builders). */
export type ClassHelperEdit = Exclude<HelperEdit, { helper: 'reference' } | { helper: 'list' }>

export type SourceEdit = LiteralEdit | HelperEdit

export function isHelperEdit (edit: SourceEdit): edit is HelperEdit {
  return edit.helper !== undefined
}

const HELPER_CLASSES: Readonly<Record<Exclude<HelperKind, 'assertions' | 'reference' | 'list'>, string>> = {
  frequency: 'Frequency',
  retryStrategy: 'RetryStrategyBuilder',
  alertEscalation: 'AlertEscalationBuilder',
  date: 'Date',
}

/** The class the edit's expression is built on, as `checkly/constructs` exports it, or the global `Date`. */
export function helperClass (edit: ClassHelperEdit): string {
  return edit.helper === 'assertions' ? edit.builder : HELPER_CLASSES[edit.helper]
}

/** Whether the edit's class is a global every file binds, rather than one imported from `checkly/constructs`. */
export function isGlobalHelper (edit: HelperEdit): boolean {
  return edit.helper === 'date'
}

/** A construct of the user's files the codegen asked to import, as it asked. */
export type ModuleRequest = Omit<ModuleImport, 'label'>

/**
 * A `GeneratedFile` that only remembers which names the codegen asked to
 * import. A class of `checkly/constructs` is added to the file's import of
 * it. A construct of the user's files is recorded with the absolute path
 * the codegen gave (the declaring file of a friend construct): the
 * generated file's own import handling would make the path relative to
 * the working directory and drop its extension, and `imports.ts` decides
 * the specifier from the edited file instead.
 */
class ImportSink extends GeneratedFile {
  readonly names: string[] = []
  readonly modules: ModuleRequest[] = []

  constructor () {
    super('write-back.ts')
  }

  namedImport (identifier: string, from: string, options?: Parameters<GeneratedFile['namedImport']>[2]): void {
    if (from !== 'checkly/constructs' && path.isAbsolute(from)) {
      const alias = options?.alias
      if (!this.modules.some(other => other.name === identifier && other.alias === alias && other.from === from)) {
        this.modules.push({ name: identifier, from, ...(alias === undefined ? {} : { alias }) })
      }
      return
    }
    if (from !== 'checkly/constructs' || options?.alias !== undefined) {
      throw new WriteBackSkipped(`${identifier} is not a class checkly/constructs exports`)
    }
    if (!this.names.includes(identifier)) {
      this.names.push(identifier)
    }
    super.namedImport(identifier, from, options)
  }

  /**
   * Records the default export of one of the user's files as the module
   * request `default` bound to `local`. As in `GeneratedFile`, a module has
   * one default export, bound once: a later call for the same module gets
   * the local recorded first.
   */
  defaultImport (local: string, from: string): string {
    if (!path.isAbsolute(from)) {
      throw new WriteBackSkipped(`${from} is not a file of this project to import the default export of`)
    }
    const recorded = this.modules.find(other => other.name === 'default' && other.from === from)
    if (recorded !== undefined) {
      return recorded.alias as string
    }
    this.modules.push({ name: 'default', alias: local, from })
    return local
  }
}

/** The errors of a `cause` chain, outermost first: the codegen wraps each failure in another. */
function causes (err: unknown): unknown[] {
  const chain: unknown[] = []
  for (let current = err; current !== undefined; current = current instanceof Error ? current.cause : undefined) {
    chain.push(current)
  }
  return chain
}

/** The classes an expression references: the identifiers its member and call chains are rooted at. */
function referencedClasses (value: Value, names: Set<string> = new Set()): Set<string> {
  if (value instanceof IdentifierValue) {
    names.add(value.value)
  } else if (value instanceof TrailingCommentValue) {
    referencedClasses(value.value, names)
  } else if (value instanceof MemberExpressionValue) {
    referencedClasses(value.object, names)
  } else if (value instanceof CallExpressionValue || value instanceof NewExpressionValue) {
    referencedClasses(value.callee, names)
    referencedClasses(value.args, names)
  } else if (value instanceof ArgumentsValue || value instanceof ArrayValue) {
    value.value.forEach(member => referencedClasses(member, names))
  } else if (value instanceof ObjectValue) {
    value.value.forEach(property => referencedClasses(property.value, names))
  }
  return names
}

/**
 * The expression the codegen builds for the edit's value, and the classes
 * it references (those the codegen asked to import and the expression
 * names: a gRPC assertion the builder cannot spell comes back as a plain
 * object, which needs no import), and for a reference, the constructs of
 * the user's files it names. The value is what the account holds, in the
 * import format `entry.before` carries.
 *
 * @throws WriteBackSkipped for a value the codegen cannot spell (an
 * assertion source or retry type this CLI does not know, a numeric assertion
 * its builder cannot write exactly, a malformed row) or one that means
 * "unset", which is never written because nothing is ever removed from the
 * code.
 */
export function buildHelperValue (
  edit: HelperEdit,
  spelledOut: readonly string[] = [],
): { value: Value, imports: string[], modules: ModuleRequest[] } {
  const at = edit.path.join('.')
  const missing = () => new WriteBackSkipped(`Checkly has no value for ${at}; edit the property by hand`)
  const sink = new ImportSink()
  let value: Value
  try {
    switch (edit.helper) {
      case 'frequency': {
        const schedule = typeof edit.value === 'number'
          ? { frequency: edit.value }
          : edit.value as { frequency?: unknown, frequencyOffset?: unknown } | null | undefined
        if (typeof schedule?.frequency !== 'number') {
          throw missing()
        }
        value = valueForFrequency(sink, {
          frequency: schedule.frequency,
          frequencyOffset: typeof schedule.frequencyOffset === 'number' ? schedule.frequencyOffset : undefined,
        })
        break
      }
      case 'retryStrategy': {
        // A row holds null for no retries; anything else is a strategy of a type.
        const strategy = edit.value as { type?: unknown } | null | undefined
        if (strategy !== null && typeof strategy?.type !== 'string') {
          throw missing()
        }
        value = valueForRetryStrategy(sink, strategy as Parameters<typeof valueForRetryStrategy>[1], spelledOut)
        break
      }
      case 'alertEscalation':
        // A v2 group on the global policy spells it as the word 'global';
        // the column holds `{}` for a check that never set a policy of its own.
        if (edit.value === 'global') {
          value = new StringValue('global')
          break
        }
        if (!hasEscalationPolicy(edit.value)) {
          throw missing()
        }
        value = valueForAlertEscalation(sink, edit.value)
        break
      case 'date': {
        // The account reports a timestamp as an ISO string; the construct
        // takes a Date, which the import spells as `new Date('<iso>')`.
        if (typeof edit.value !== 'string' || Number.isNaN(Date.parse(edit.value))) {
          throw missing()
        }
        value = valueForDate(edit.value)
        break
      }
      case 'assertions': {
        const codegen: AssertionCodegen | undefined = ASSERTION_CODEGENS[edit.builder]
        if (codegen === undefined) {
          throw new WriteBackSkipped(`${edit.builder} is not an assertion builder this tool knows`)
        }
        if (!Array.isArray(edit.value) || !edit.value.every(isRecord)) {
          throw missing()
        }
        value = new ArrayValue(edit.value.map(assertion => codegen(sink, assertion)))
        break
      }
      case 'reference':
      case 'list': {
        // A codegen that catches a refused lookup and writes `fromId` instead
        // has still been refused (`WriteBackContext`).
        const { context } = edit.reference
        const refusals = () => context instanceof WriteBackContext ? context.takeRefusals() : []
        refusals()
        value = edit.reference.build(sink, context, edit.value)
        const [refused] = refusals()
        if (refused !== undefined) {
          throw new WriteBackSkipped(refused)
        }
        break
      }
    }
  } catch (err) {
    const chain = causes(err)
    const skipped = chain.find(cause => cause instanceof WriteBackSkipped)
    if (skipped !== undefined) {
      throw skipped
    }
    // The codegens refuse what they cannot spell with an
    // `ImportSafetyViolation` (a numeric assertion its builder cannot write
    // exactly) or a plain `Error` (`Unsupported …`, `… cannot be null`),
    // wrapped by the builders, so the refusal is the innermost cause; a
    // `TypeError` or the like is a defect of this CLI and stays one.
    const cause = chain[chain.length - 1]
    if (cause instanceof ImportSafetyViolation || (cause instanceof Error && cause.constructor === Error)) {
      throw new WriteBackSkipped(`Checkly reported a value this CLI cannot spell: ${cause.message}`)
    }
    throw err
  }
  const referenced = referencedClasses(value)
  return {
    value,
    imports: sink.names.filter(name => referenced.has(name)),
    modules: sink.modules.filter(request => referenced.has(request.alias ?? request.name)),
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Whether `node` is an expression built on one of `locals` (the names the
 * file binds the helper class to): a member, call or `new` chain rooted at
 * such a name, with every argument a literal (see `isReplaceableByHelper`),
 * `undefined`, or such a chain. Replacing it loses nothing the user wrote
 * by hand.
 */
export function isHelperExpression (node: Node, locals: ReadonlySet<string>): boolean {
  const argument = (arg: Node): boolean =>
    arg.type !== 'SpreadElement'
    && ((arg.type === 'Identifier' && arg.name === 'undefined') || isReplaceableByHelper(arg, locals))
  switch (node.type) {
    case 'Identifier':
      return locals.has(node.name)
    case 'MemberExpression':
      return !node.computed && node.property.type === 'Identifier' && isHelperExpression(node.object, locals)
    case 'CallExpression':
    case 'NewExpression':
      return isHelperExpression(node.callee, locals) && node.arguments.every(argument)
    default:
      return false
  }
}

/**
 * Whether `node` can be replaced by a helper edit without losing anything
 * written by hand: a plain literal, `null` (the edit writes an expression,
 * not null, and the codegen spells an assertion it has no builder method
 * for as an object holding `regex: null`), a helper expression, or an
 * array or object built only of those.
 */
export function isReplaceableByHelper (node: Node, locals: ReadonlySet<string>): boolean {
  if (isPlainLiteral(node) || isHelperExpression(node, locals) || (node.type === 'Literal' && node.value === null)) {
    return true
  }
  if (node.type === 'ArrayExpression') {
    return node.elements.every(element =>
      element !== null && element.type !== 'SpreadElement' && isReplaceableByHelper(element, locals))
  }
  if (node.type === 'ObjectExpression') {
    return node.properties.every(property =>
      memberName(property) !== undefined
      && !(property as TSESTree.ObjectExpressionProperty).shorthand
      && isReplaceableByHelper((property as TSESTree.ObjectExpressionProperty).value, locals))
  }
  return false
}

/** The classes of `checkly/constructs` whose `fromId` a reference may be spelled with. */
const REFERENCE_BASES: readonly (abstract new (...args: any[]) => unknown)[] = [
  AlertChannel, CheckGroupV1, PrivateLocation, StatusPage, StatusPageService, StatusPageV3, StatusPageV3Component,
]

/**
 * The names `checkly/constructs` exports a referenceable class by: every
 * alert channel class and `AlertChannel` itself, both check group versions,
 * `PrivateLocation`, `StatusPage` (a v2 page), `StatusPageService`,
 * `StatusPageV3` and `StatusPageV3Component`.
 */
export const REFERENCE_RECEIVERS: readonly string[] = Object.entries(constructs)
  .filter(([, value]) => typeof value === 'function'
    && REFERENCE_BASES.some(base => value === base || value.prototype instanceof base))
  .map(([name]) => name)

/** The names `checkly/constructs` exports a construct class by. */
const CONSTRUCT_CLASSES: ReadonlySet<string> = new Set(Object.entries(constructs)
  .filter(([, value]) => typeof value === 'function' && value.prototype instanceof Construct)
  .map(([name]) => name))

/**
 * The names the file binds, before the offset `before`, to something that
 * is provably a construct: a top-level `const` initialised with
 * `new <Class>(…)` of a construct class of a checkly package, or with
 * `<Receiver>.fromId(<literal>)`, and a name an import or `require` binds
 * to a construct of `friends` (the module resolves to the friend's file,
 * and the imported name is its export name). A `require` binds its name
 * only once it has run, so it too must come before `before`; an import is
 * hoisted. Anything else (a `let`, a `const` holding a computed choice, an
 * import of something that is not a known construct) may stand for a value
 * the code works out, which a rewrite must not throw away.
 */
function constructBindings (
  source: ParsedSource,
  before: number,
  friends: readonly { filePath: string, exportName: string }[],
): Set<string> {
  const { program } = source
  const classes = checklyBindings(program, CONSTRUCT_CLASSES)
  const receivers = checklyBindings(program, new Set(REFERENCE_RECEIVERS))
  const names = new Set<string>()
  for (const statement of program.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') {
      continue
    }
    for (const { id, init, range } of declaration.declarations) {
      if (id.type !== 'Identifier' || init === null || range[1] > before) {
        continue
      }
      if ((init.type === 'NewExpression' && init.callee.type === 'Identifier' && classes.has(init.callee.name))
        || isFromIdCall(init, receivers)) {
        names.add(id.name)
      }
    }
  }
  for (const declaration of moduleDeclarations(program)) {
    if (declaration.required && declaration.end > before) {
      continue
    }
    for (const { imported, local, typeOnly } of declaration.bindings) {
      if (!typeOnly && imported !== undefined && friends.some(friend =>
        friend.exportName === imported && resolvesTo(source.path, declaration.specifier, friend.filePath))) {
        names.add(local)
      }
    }
  }
  return names
}

/** Whether `node` is `<Receiver>.fromId(<literal>)`, with the receiver one of `receivers`. */
function isFromIdCall (node: Node, receivers: ReadonlySet<string>): boolean {
  if (node.type !== 'CallExpression' || node.arguments.length !== 1) {
    return false
  }
  const { callee } = node
  const argument = node.arguments[0]
  return callee.type === 'MemberExpression' && !callee.computed
    && callee.object.type === 'Identifier' && receivers.has(callee.object.name)
    && callee.property.type === 'Identifier' && callee.property.name === 'fromId'
    && argument.type !== 'SpreadElement' && argument.type !== 'ArrayExpression' && argument.type !== 'ObjectExpression'
    && isPlainLiteral(argument)
}

/**
 * Whether `node` can be replaced by a reference edit without losing anything
 * written by hand: `null`, a plain literal, an identifier that provably
 * names a construct (`constructBindings`), `<Receiver>.fromId(<literal>)` on
 * a referenceable class of `checkly/constructs`, or an array or object
 * built only of those (a list of references, or of `{ component, … }`
 * entries). An identifier bound any other way, a member of a namespace, or
 * a call of the user's own may stand for something the code computes.
 * `before` is the offset of the construct's options, and `friends` the
 * constructs of other files the edit's codegen knows.
 */
export function isReplaceableReference (
  node: Node,
  source: ParsedSource,
  before: number,
  friends: readonly { filePath: string, exportName: string }[],
): boolean {
  const receivers = checklyBindings(source.program, new Set(REFERENCE_RECEIVERS))
  const constants = constructBindings(source, before, friends)
  const replaceable = (current: Node): boolean => {
    if (isPlainLiteral(current) || (current.type === 'Literal' && current.value === null)) {
      return true
    }
    switch (current.type) {
      case 'Identifier':
        return constants.has(current.name)
      case 'CallExpression':
        return isFromIdCall(current, receivers)
      case 'ArrayExpression':
        return current.elements.every(element =>
          element !== null && element.type !== 'SpreadElement' && replaceable(element))
      case 'ObjectExpression':
        return current.properties.every(property =>
          memberName(property) !== undefined
          && replaceable((property as TSESTree.ObjectExpressionProperty).value))
      default:
        return false
    }
  }
  return replaceable(node)
}

export interface ExpressionLayout extends ValueLayout {
  /** The local name of each class the expression references, where the file binds it under another. */
  locals: ReadonlyMap<string, string>
  /**
   * Whether the expression is a list of references whose elements keep the
   * names they carry (`elementComment`) as line comments, where the list is
   * laid out one element per line. Only the top-level list does.
   */
  listComments?: boolean
}

/**
 * The name a reference written as `fromId()` carries as a trailing line
 * comment (`namedReference`), if any.
 */
export function elementComment (value: Value): string | undefined {
  return value instanceof TrailingCommentValue && value.comment instanceof LineComment
    ? value.comment.comment
    : undefined
}

/**
 * The source text of a sourcegen expression in the file's style, laid out
 * as `renderValue` lays out a value; a reference (a name, or a `fromId()`
 * call) counts as a scalar there. Objects keep the member order the codegen
 * gave them (its own sorter), which is the order `checkly import` prints.
 *
 * @throws WriteBackSkipped for a value class the codegen never produces for
 * these properties and this renderer does not spell.
 */
export function renderExpression (
  value: Value,
  style: SourceStyle,
  { listComments = false, ...layout }: ExpressionLayout,
): string {
  const inner = layout.column + style.indentUnit
  const nested = (member: Value) => renderExpression(member, style, { ...layout, column: inner })
  // The name a `fromId` reference carries as a comment is written only
  // behind an element of a list asked for (`listComments`), on the line the
  // element ends; anywhere else a line comment would end the line the code
  // goes on.
  if (value instanceof TrailingCommentValue) {
    return renderExpression(withoutComments(value), style, layout)
  }
  if (value instanceof IdentifierValue) {
    return layout.locals.get(value.value) ?? value.value
  }
  if (value instanceof MemberExpressionValue) {
    return `${renderExpression(value.object, style, layout)}.${renderExpression(value.property, style, layout)}`
  }
  if (value instanceof CallExpressionValue) {
    return `${renderExpression(value.callee, style, layout)}${renderExpression(value.args, style, layout)}`
  }
  if (value instanceof NewExpressionValue) {
    return `new ${renderExpression(value.callee, style, layout)}${renderExpression(value.args, style, layout)}`
  }
  if (value instanceof ArgumentsValue) {
    return `(${value.value.map(arg => renderExpression(arg, style, layout)).join(', ')})`
  }
  if (value instanceof StringValue) {
    return quoteString(value.value, style.quote)
  }
  if (value instanceof NumberValue) {
    if (!Number.isFinite(value.value)) {
      throw new WriteBackSkipped(`${value.value} cannot be written as a literal`)
    }
    return String(value.value)
  }
  if (value instanceof BooleanValue) {
    return String(value.value)
  }
  if (value instanceof UndefinedValue) {
    return 'undefined'
  }
  if (value instanceof NullValue) {
    return 'null'
  }
  if (value instanceof ArrayValue) {
    const elements = value.value.map(element => {
      if (layout.objects === undefined && element instanceof ObjectValue
        && element.value.every(property => isPlainMember(property.value))) {
        const inline = renderExpression(element, style, { ...layout, column: inner, inline: true })
        if (fitsLine(inner, inline)) {
          return inline
        }
      }
      return nested(element)
    })
    const comments = listComments ? value.value.map(elementComment) : undefined
    return layoutList('[', elements, ']', style, { ...layout, comments })
  }
  if (value instanceof ObjectValue) {
    const sorter = value.options?.sort ?? sortObjectPropertiesByOrderAndName
    const members = [...value.value].sort(sorter).map(property => {
      const rendered = nested(property.value)
      // A variable named like its key is written shorthand (`{ component }`).
      return withoutComments(property.value) instanceof IdentifierValue && rendered === property.name
        ? rendered
        : `${renderKey(property.name, style.quote)}: ${rendered}`
    })
    const plain = value.value.every(property => isPlainMember(property.value))
    const single = value.value.length === 1 && isScalarValue(value.value[0].value)
    return layoutList('{', members, '}', style, { ...layout, inline: objectInline(layout, plain, single) })
  }
  throw new WriteBackSkipped(`a ${value.constructor.name} cannot be written into the code`)
}

/** `value` without the comments sourcegen wraps around it. */
function withoutComments (value: Value): Value {
  while (value instanceof TrailingCommentValue) {
    value = value.value
  }
  return value
}

function isScalarValue (value: Value): boolean {
  return value instanceof StringValue || value instanceof NumberValue || value instanceof BooleanValue
    || value instanceof NullValue
}

/**
 * Whether a member value keeps the object holding it short enough to stay
 * on one line: a scalar, or a reference (a name, or a `fromId()` call).
 */
function isPlainMember (member: Value): boolean {
  const value = withoutComments(member)
  if (value instanceof CallExpressionValue) {
    const { callee, args } = value
    return callee instanceof MemberExpressionValue && callee.property instanceof IdentifierValue
      && callee.property.value === 'fromId' && args.value.every(isScalarValue)
  }
  return isScalarValue(value) || value instanceof IdentifierValue
}

/**
 * Whether a parsed node is the expression `value` renders to: the same
 * names, members, arguments and literals. The check the read-back of a
 * written file makes; it says nothing about what the expression means,
 * which the codegen's own tests cover.
 */
export function matchesValue (node: Node, value: Value, locals: ReadonlyMap<string, string>): boolean {
  const all = <T extends Value> (nodes: readonly (Node | null)[], values: readonly T[]): boolean =>
    nodes.length === values.length
    && nodes.every((child, i) => child !== null && matchesValue(child, values[i], locals))
  if (value instanceof TrailingCommentValue) {
    return matchesValue(node, value.value, locals)
  }
  if (value instanceof IdentifierValue) {
    return node.type === 'Identifier' && node.name === (locals.get(value.value) ?? value.value)
  }
  if (value instanceof MemberExpressionValue) {
    return node.type === 'MemberExpression' && !node.computed
      && matchesValue(node.object, value.object, locals) && matchesValue(node.property, value.property, locals)
  }
  if (value instanceof CallExpressionValue) {
    return node.type === 'CallExpression' && matchesValue(node.callee, value.callee, locals)
      && all(node.arguments, value.args.value)
  }
  if (value instanceof NewExpressionValue) {
    return node.type === 'NewExpression' && matchesValue(node.callee, value.callee, locals)
      && all(node.arguments, value.args.value)
  }
  if (value instanceof StringValue) {
    return node.type === 'Literal' && node.value === value.value
  }
  if (value instanceof NumberValue) {
    if (value.value < 0) {
      return node.type === 'UnaryExpression' && node.operator === '-'
        && node.argument.type === 'Literal' && node.argument.value === -value.value
    }
    return node.type === 'Literal' && node.value === value.value
  }
  if (value instanceof BooleanValue) {
    return node.type === 'Literal' && node.value === value.value
  }
  if (value instanceof UndefinedValue) {
    return node.type === 'Identifier' && node.name === 'undefined'
  }
  if (value instanceof NullValue) {
    return node.type === 'Literal' && node.value === null
  }
  if (value instanceof ArrayValue) {
    return node.type === 'ArrayExpression' && all(node.elements, value.value)
  }
  if (value instanceof ObjectValue) {
    if (node.type !== 'ObjectExpression' || node.properties.length !== value.value.length) {
      return false
    }
    return value.value.every(property => {
      const member = node.properties.find(candidate => memberName(candidate) === property.name) as
        TSESTree.ObjectExpressionProperty | undefined
      // A shorthand member's value is its identifier, which only an identifier matches.
      return member !== undefined && matchesValue(member.value, property.value, locals)
    })
  }
  return false
}
