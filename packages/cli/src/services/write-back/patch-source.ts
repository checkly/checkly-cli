import type { TSESTree } from '@typescript-eslint/types'

import { ApiCheck } from '../../constructs/api-check.js'
import { BrowserCheck } from '../../constructs/browser-check.js'
import { CheckGroupV1 } from '../../constructs/check-group-v1.js'
import { CheckGroupV2 } from '../../constructs/check-group-v2.js'
import { Dashboard } from '../../constructs/dashboard.js'
import { DnsMonitor } from '../../constructs/dns-monitor.js'
import { EmailAlertChannel } from '../../constructs/email-alert-channel.js'
import { GrpcMonitor } from '../../constructs/grpc-monitor.js'
import { HeartbeatMonitor } from '../../constructs/heartbeat-monitor.js'
import { IcmpMonitor } from '../../constructs/icmp-monitor.js'
import { IncidentioAlertChannel } from '../../constructs/incidentio-alert-channel.js'
import { MaintenanceWindow } from '../../constructs/maintenance-window.js'
import { MSTeamsAlertChannel } from '../../constructs/msteams-alert-channel.js'
import { MultiStepCheck } from '../../constructs/multi-step-check.js'
import { OpsgenieAlertChannel } from '../../constructs/opsgenie-alert-channel.js'
import { PagerdutyAlertChannel } from '../../constructs/pagerduty-alert-channel.js'
import { PhoneCallAlertChannel } from '../../constructs/phone-call-alert-channel.js'
import { PlaywrightCheck } from '../../constructs/playwright-check.js'
import { PrivateLocation } from '../../constructs/private-location.js'
import { RootlyAlertChannel } from '../../constructs/rootly-alert-channel.js'
import { SlackAlertChannel } from '../../constructs/slack-alert-channel.js'
import { SlackAppAlertChannel } from '../../constructs/slack-app-alert-channel.js'
import { SmsAlertChannel } from '../../constructs/sms-alert-channel.js'
import { SslMonitor } from '../../constructs/ssl-monitor.js'
import { StatusPage } from '../../constructs/status-page.js'
import { StatusPageService } from '../../constructs/status-page-service.js'
import { StatusPageV3 } from '../../constructs/status-page-v3.js'
import { StatusPageV3AutomationRule } from '../../constructs/status-page-v3-automation-rule.js'
import { StatusPageV3Component } from '../../constructs/status-page-v3-component.js'
import { TcpMonitor } from '../../constructs/tcp-monitor.js'
import { TelegramAlertChannel } from '../../constructs/telegram-alert-channel.js'
import { TracerouteMonitor } from '../../constructs/traceroute-monitor.js'
import { UrlMonitor } from '../../constructs/url-monitor.js'
import { WebhookAlertChannel } from '../../constructs/webhook-alert-channel.js'
import type { DiffChange, DiffRedaction } from '../../rest/projects.js'
import { pointerSegments } from '../deploy-diff/import-shape.js'
import { isRecord } from './helper-edit.js'
import {
  type ConstructClass, isReference, patchConstructOptions, type Rule, RULES_BY_CLASS, type WriteBackSkipKind,
  writtenThrough,
} from './plan.js'
import {
  exportedNamesOfClass, findConstructCalls, findConstructOptions, memberName, type ParsedSource, parseSource, stringOf,
  WriteBackSkipped,
} from './source-file.js'

/**
 * The deploy write-back (`plan.ts`) for one construct's source text, as
 * `checkly/codegen` exports it: for a service that keeps constructs in a
 * repository of its own and edits them as Checkly changes, with no project
 * to load, no disk and no evaluation of the code.
 *
 * The construct is found statically: the one `new X('<logicalId>', { … })`
 * whose `X` is imported from checkly as one of the classes the resource type
 * can be declared as. The class decides which properties are written, as it
 * does for `checkly deploy`.
 *
 * Field names in this module (`writableFields`, `fieldsCarryingSecrets`,
 * `desiredPropsFor`, a skip's `field`) are the resource's top-level keys in
 * the import format, the format `before` is in; a key the write-back writes
 * through another one is named as that one (`frequencyOffset` as
 * `frequency`, `useGlobalAlertSettings` as `alertSettings`, `doubleCheck` as
 * `retryStrategy`).
 */

/**
 * The entry of a table below for a key the caller gave, or undefined: a key
 * the table does not hold itself (`constructor`, `toString`) is unknown,
 * not a property every object inherits.
 */
function lookup<T> (table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined
}

/** The construct class of each check type. */
const CHECK_CLASSES: Readonly<Record<string, ConstructClass>> = {
  API: ApiCheck,
  BROWSER: BrowserCheck,
  MULTI_STEP: MultiStepCheck,
  PLAYWRIGHT: PlaywrightCheck,
  HEARTBEAT: HeartbeatMonitor,
  TCP: TcpMonitor,
  URL: UrlMonitor,
  DNS: DnsMonitor,
  ICMP: IcmpMonitor,
  GRPC: GrpcMonitor,
  SSL: SslMonitor,
  TRACEROUTE: TracerouteMonitor,
}

/** The construct class of each alert channel type. */
const ALERT_CHANNEL_CLASSES: Readonly<Record<string, ConstructClass>> = {
  EMAIL: EmailAlertChannel,
  SLACK: SlackAlertChannel,
  SLACK_APP: SlackAppAlertChannel,
  SMS: SmsAlertChannel,
  CALL: PhoneCallAlertChannel,
  OPSGENIE: OpsgenieAlertChannel,
  PAGERDUTY: PagerdutyAlertChannel,
  WEBHOOK: WebhookAlertChannel,
}

/**
 * The classes of a webhook channel's `webhookType`. The plain
 * `WebhookAlertChannel` can declare a channel of any of them, as
 * `checkly import` does when a channel's data does not fit its type's class.
 */
const WEBHOOK_CLASSES: Readonly<Record<string, ConstructClass>> = {
  WEBHOOK_MSTEAMS: MSTeamsAlertChannel,
  WEBHOOK_TELEGRAM: TelegramAlertChannel,
  WEBHOOK_INCIDENTIO: IncidentioAlertChannel,
  WEBHOOK_ROOTLY: RootlyAlertChannel,
}

/** Every class a resource type may be declared as. */
const CLASSES_BY_TYPE: Readonly<Record<string, readonly ConstructClass[]>> = {
  'check': Object.values(CHECK_CLASSES),
  'check-group': [CheckGroupV1, CheckGroupV2],
  'alert-channel': [...Object.values(ALERT_CHANNEL_CLASSES), ...Object.values(WEBHOOK_CLASSES)],
  'private-location': [PrivateLocation],
  'dashboard': [Dashboard],
  'maintenance-window': [MaintenanceWindow],
  'status-page': [StatusPage, StatusPageV3],
  'status-page-service': [StatusPageService],
  'status-page-component': [StatusPageV3Component],
  'status-page-automation-rule': [StatusPageV3AutomationRule],
}

/** The resource types `patchConstructSource` writes. */
export const WRITABLE_RESOURCE_TYPES: readonly string[] = Object.keys(CLASSES_BY_TYPE)

/** Every class a resource type may be declared as; none for a type the write-back does not write. */
export const classesOfType = (resourceType: string): readonly ConstructClass[] =>
  lookup(CLASSES_BY_TYPE, resourceType) ?? []

/**
 * Names `checkly/constructs` exported a class under before a release renamed
 * it, which constructs written for those releases still spell (an exported
 * `new TcpCheck(…)`): the class is found under them too.
 */
const FORMER_NAMES: ReadonlyMap<ConstructClass, readonly string[]> = new Map<ConstructClass, readonly string[]>([
  [TcpMonitor, ['TcpCheck']],
  [HeartbeatMonitor, ['HeartbeatCheck']],
])

/** The names a class is imported from checkly under: the ones `checkly/constructs` exports it as, and its former ones. */
export function namesOf (constructClass: ConstructClass): Set<string> {
  const names = exportedNamesOfClass(constructClass)
  for (const name of FORMER_NAMES.get(constructClass) ?? []) {
    names.add(name)
  }
  return names
}

/**
 * The name `checkly/constructs` exports each class under, for a result and a
 * message: its own, not an alias, spelled out because a class's runtime name
 * does not survive minification.
 */
const CLASS_NAMES: ReadonlyMap<ConstructClass, string> = new Map<ConstructClass, string>([
  [ApiCheck, 'ApiCheck'], [BrowserCheck, 'BrowserCheck'], [MultiStepCheck, 'MultiStepCheck'],
  [PlaywrightCheck, 'PlaywrightCheck'], [HeartbeatMonitor, 'HeartbeatMonitor'], [TcpMonitor, 'TcpMonitor'],
  [UrlMonitor, 'UrlMonitor'], [DnsMonitor, 'DnsMonitor'], [IcmpMonitor, 'IcmpMonitor'], [GrpcMonitor, 'GrpcMonitor'],
  [SslMonitor, 'SslMonitor'], [TracerouteMonitor, 'TracerouteMonitor'], [CheckGroupV1, 'CheckGroupV1'],
  [CheckGroupV2, 'CheckGroupV2'], [EmailAlertChannel, 'EmailAlertChannel'], [SlackAlertChannel, 'SlackAlertChannel'],
  [SlackAppAlertChannel, 'SlackAppAlertChannel'], [SmsAlertChannel, 'SmsAlertChannel'],
  [PhoneCallAlertChannel, 'PhoneCallAlertChannel'], [OpsgenieAlertChannel, 'OpsgenieAlertChannel'],
  [PagerdutyAlertChannel, 'PagerdutyAlertChannel'], [WebhookAlertChannel, 'WebhookAlertChannel'],
  [MSTeamsAlertChannel, 'MSTeamsAlertChannel'], [TelegramAlertChannel, 'TelegramAlertChannel'],
  [IncidentioAlertChannel, 'IncidentioAlertChannel'], [RootlyAlertChannel, 'RootlyAlertChannel'],
  [PrivateLocation, 'PrivateLocation'], [Dashboard, 'Dashboard'], [MaintenanceWindow, 'MaintenanceWindow'],
  [StatusPage, 'StatusPage'], [StatusPageV3, 'StatusPageV3'], [StatusPageService, 'StatusPageService'],
  [StatusPageV3Component, 'StatusPageV3Component'], [StatusPageV3AutomationRule, 'StatusPageV3AutomationRule'],
])

/** The name `checkly/constructs` exports a class under (`CLASS_NAMES`). */
export function nameOf (constructClass: ConstructClass): string {
  const name = CLASS_NAMES.get(constructClass)
  if (name === undefined) {
    throw new Error('a construct class the write-back has no name for')
  }
  return name
}

/**
 * The classes the resource's own data says it is declared as: a check's by
 * its `checkType`, an alert channel's by its `type` (and a webhook's
 * `webhookType`), a status page's by its `version`. Every class of the type
 * when the data does not decide (a group is either version; no payload);
 * `unsupported` with the reason when no class can declare it.
 */
function classesFor (
  resourceType: string,
  checkType: string | undefined,
  payload: unknown,
): readonly ConstructClass[] | { unsupported: string } {
  const family = lookup(CLASSES_BY_TYPE, resourceType)
  if (family === undefined) {
    return { unsupported: `${resourceType} resources have no construct this tool can update` }
  }
  const data = isRecord(payload) ? payload : undefined
  switch (resourceType) {
    case 'check': {
      const type = checkType ?? (typeof data?.checkType === 'string' ? data.checkType : undefined)
      if (type === undefined) {
        return family
      }
      const constructClass = lookup(CHECK_CLASSES, type)
      return constructClass === undefined
        ? { unsupported: `${type} checks have no construct this tool can update` }
        : [constructClass]
    }
    case 'alert-channel': {
      if (typeof data?.type !== 'string') {
        return family
      }
      const constructClass = lookup(ALERT_CHANNEL_CLASSES, data.type)
      if (constructClass === undefined) {
        return { unsupported: `${data.type} alert channels have no construct this tool can update` }
      }
      const webhookType = isRecord(data.config) ? data.config.webhookType : undefined
      const subtype = typeof webhookType === 'string' ? lookup(WEBHOOK_CLASSES, webhookType) : undefined
      return subtype === undefined ? [constructClass] : [subtype, constructClass]
    }
    case 'status-page':
      return data === undefined ? family : [data.version === 3 ? StatusPageV3 : StatusPage]
    default:
      return family
  }
}

/**
 * Why no construct can declare this resource, or undefined when one can: a
 * check type or alert channel type no class of `checkly/constructs` covers,
 * or a resource type the write-back knows nothing of.
 *
 * @experimental
 */
export function unsupportedResourceReason (resourceType: string, payload: unknown): string | undefined {
  const classes = classesFor(resourceType, undefined, payload)
  return 'unsupported' in classes ? classes.unsupported : undefined
}

/**
 * The classes a field question is answered over: the one the prepared
 * payload's own data names (`classesFor`: a v2 status page's `StatusPage`,
 * never the v3 class), or, without a payload or when the file decides (a
 * group of either version), every class the type and check type may be
 * declared as. Undefined when none.
 */
function classesAsked (
  resourceType: string, checkType?: string, prepared?: Record<string, unknown>,
): readonly ConstructClass[] | undefined {
  const classes = classesFor(resourceType, checkType, prepared)
  return 'unsupported' in classes ? undefined : classes
}

/**
 * The rules of a class `patchConstructSource` writes with: all but the
 * references to other resources (a check's `groupId`, a component's
 * `statusPageId`), which only `checkly deploy`, with the project loaded,
 * can resolve and spell.
 */
const patchedRules = (constructClass: ConstructClass): readonly Rule[] =>
  (RULES_BY_CLASS.get(constructClass) ?? []).filter(rule => !isReference(rule))

/**
 * The top-level keys a class's rules write, each with the key it is written
 * through: its own, or a companion's primary's (`frequencyOffset` →
 * `frequency`).
 */
function writtenKeys (constructClass: ConstructClass): Map<string, string> {
  const rules = patchedRules(constructClass)
  const keys = new Map<string, string>()
  for (const key of new Set(rules.map(rule => rule.pointer[0]))) {
    const field = writtenThrough(rules, key)
    if (field !== undefined) {
      keys.set(key, field)
    }
  }
  return keys
}

/** The rules of a class that write a property: not a companion, which is written through its primary. */
const primaryRules = (constructClass: ConstructClass): readonly Rule[] =>
  patchedRules(constructClass).filter(rule => rule.companion === undefined)

/**
 * The resource field a top-level key of the resource (as a deploy diff's
 * paths name it) is written through: the key itself, or, for a key written
 * with another one, that one (`frequencyOffset` → `frequency`,
 * `useGlobalAlertSettings` → `alertSettings`, `doubleCheck` →
 * `retryStrategy`). Over the classes `prepared` names, as `writableFields`
 * answers; undefined when the write-back does not write the key.
 * `triggerIncident` and `statusPageVisibility` are written only into an
 * object the code already holds: adding one means writing its references.
 *
 * @experimental
 */
export function fieldFor (
  resourceType: string, topLevelKey: string, checkType?: string, prepared?: Record<string, unknown>,
): string | undefined {
  for (const constructClass of classesAsked(resourceType, checkType, prepared) ?? []) {
    const field = writtenKeys(constructClass).get(topLevelKey)
    if (field !== undefined) {
      return field
    }
  }
  return undefined
}

/**
 * The top-level keys of the resource the write-back writes for a resource of
 * this type, companion keys (`frequencyOffset`, `useGlobalAlertSettings`,
 * `doubleCheck`) included. With the prepared payload, those of the class it
 * must be declared as (a v2 status page's `StatusPage`, never the v3 class's
 * extra props); without it, or when the file decides the class, over every
 * class it may be declared as. Null when it writes none: a type or check
 * type no construct covers. A reference to another resource is never
 * written, and `triggerIncident` and `statusPageVisibility` only into an
 * object the code already holds: adding one means writing its references.
 *
 * @experimental
 */
export function writableFields (
  resourceType: string, checkType?: string, prepared?: Record<string, unknown>,
): ReadonlySet<string> | null {
  const classes = classesAsked(resourceType, checkType, prepared)
  if (classes === undefined) {
    return null
  }
  return new Set(classes.flatMap(constructClass => [...writtenKeys(constructClass).keys()]))
}

/**
 * Where the API's redaction table blanks a credential in a resource of each
 * type, as the import format holds it (`*` for every list position), with
 * the flag on the holding element that decides it (a variable's or a
 * header's lock), as the API decides it: the table a deploy preview reports
 * in an entry's `redactions`, for the properties the write-back writes. A
 * value under one of them is written as the code spells it, verbatim.
 * `patchConstructSource` applies it beside the caller's table, so a table
 * left empty or out of date never writes the blank over the code's
 * credential.
 *
 * It mirrors the credential redactions the Checkly API applies to these
 * resources, and must be kept in step with them: a credential the API
 * starts blanking that is missing here is written back as the blank when a
 * caller's table misses it too.
 */
const CREDENTIAL_PATHS: Readonly<Record<string, readonly DiffRedaction[]>> = {
  'check': [
    { path: '/environmentVariables/*/value', kind: 'value', when: 'lockedOrSecret' },
    { path: '/request/headers/*/value', kind: 'value', when: 'locked' },
    { path: '/request/basicAuth/password', kind: 'value' },
    { path: '/request/grpcConfig/metadata/*/value', kind: 'value' },
  ],
  'check-group': [
    { path: '/environmentVariables/*/value', kind: 'value', when: 'lockedOrSecret' },
    { path: '/apiCheckDefaults/headers/*/value', kind: 'value', when: 'locked' },
    { path: '/apiCheckDefaults/basicAuth/password', kind: 'value' },
  ],
  'alert-channel': [
    '/config/apiKey', '/config/webhookSecret', '/config/url', '/config/serviceKey', '/config/headers/*/value',
    '/config/queryParameters/*/value',
  ].map(path => ({ path, kind: 'value' })),
  'private-location': [{ path: '/proxyUrl', kind: 'value' }],
}

/** Whether a credential path lies at, under or above a rule's pointer. */
function overlaps (credential: readonly string[], pointer: readonly string[]): boolean {
  const shared = Math.min(credential.length, pointer.length)
  for (let i = 0; i < shared; i++) {
    if (credential[i] !== '*' && credential[i] !== pointer[i]) {
      return false
    }
  }
  return true
}

/**
 * The writable fields whose value can hold a credential the API blanks
 * (with the companion keys written through them, as `writableFields` lists
 * them),
 * which the write-back takes from the code rather than writing the blank
 * (a locked environment variable, a header of a request, an alert channel's
 * URL): such a field is written for its other parts, and is skipped with the
 * kind `secret` where the code holds nothing for the credential.
 *
 * @experimental
 */
export function fieldsCarryingSecrets (
  resourceType: string, checkType?: string, prepared?: Record<string, unknown>,
): ReadonlySet<string> {
  const classes = classesAsked(resourceType, checkType, prepared) ?? []
  const credentials = (lookup(CREDENTIAL_PATHS, resourceType) ?? []).map(rule => pointerSegments(rule.path))
  return new Set(classes.flatMap(constructClass => {
    const carrying = new Set(primaryRules(constructClass)
      .filter(rule => credentials.some(credential => overlaps(credential, rule.pointer)))
      .map(rule => rule.pointer[0]))
    // A companion key goes with the field it is written through.
    return [...writtenKeys(constructClass)].filter(([, field]) => carrying.has(field)).map(([key]) => key)
  }))
}

/**
 * The values the write-back would write for a check, by resource field:
 * every field its class writes that `prepared` holds (as its own key),
 * limited to `onlyFields` when given, with `frequency` folded together with
 * `frequencyOffset` as `{ frequency, frequencyOffset }` (null for an offset
 * the payload lacks), the pair a schedule is written from. Null when the
 * check type has no construct.
 *
 * @experimental
 */
export function desiredPropsFor (
  checkType: string,
  prepared: Record<string, unknown>,
  onlyFields?: readonly string[],
): Record<string, unknown> | null {
  const constructClass = lookup(CHECK_CLASSES, checkType)
  if (constructClass === undefined) {
    return null
  }
  const wanted = onlyFields === undefined ? undefined : new Set(onlyFields)
  const desired: Record<string, unknown> = {}
  for (const rule of primaryRules(constructClass)) {
    const field = rule.pointer[0]
    const unwanted = wanted !== undefined && !wanted.has(field)
    if (unwanted || Object.hasOwn(desired, field) || !Object.hasOwn(prepared, field)) {
      continue
    }
    desired[field] = field === 'frequency'
      ? { frequency: prepared.frequency, frequencyOffset: prepared.frequencyOffset ?? null }
      : prepared[field]
  }
  return desired
}

/** The construct a patch is about. */
export interface PatchConstructTarget {
  /** The resource type, as a deploy names it: `check`, `check-group`, `alert-channel`, … */
  resourceType: string
  /** A check's `checkType`; read from `before` when left out. */
  checkType?: string
  logicalId: string
}

/** What a patch is planned from. */
export interface PatchConstructEntry {
  /**
   * The resource as Checkly holds it now, in the import format, with the
   * redaction table applied: the payload a deploy preview's full-detail
   * entry carries as `before`.
   */
  before: Record<string, unknown>
  /**
   * The redaction table applied to `before`. Required; a caller that leaves
   * it out anyway, or passes something other than a list (from JavaScript),
   * gets a patch that writes nothing. The write-back adds its own table of
   * the resource type's credentials (`CREDENTIAL_PATHS`, mirroring the
   * backend's credential redactions) to this one, a union, so those are
   * kept from the code whatever the table says.
   */
  redactions: readonly DiffRedaction[]
  /**
   * The changes since the last deploy, as a deploy preview reports them; only
   * their remote side is written. Left out, every property the construct's
   * class writes is written from `before` (where the code already agrees
   * with it, it is left as it is spelled).
   */
  changes?: readonly DiffChange[]
}

/** A property the patch wrote. */
export interface PatchedProperty {
  /** The construct property, dotted. */
  property: string
  /** The resource field it was written for. */
  field: string
  /** The source text replaced, or undefined when the property was added. */
  previous?: string
  /** The source text written. */
  rendered: string
}

/** Something the patch did not write; without `property`, the whole construct. */
export interface PatchSkip {
  /** The property or the change's path the reason is about. */
  property?: string
  /** The resource field it is about. */
  field?: string
  reason: string
  kind: WriteBackSkipKind
}

export interface PatchConstructResult {
  /** The edited source; the source given when nothing was written. */
  text: string
  applied: PatchedProperty[]
  skipped: PatchSkip[]
  /**
   * The name `checkly/constructs` exports the construct's class under, once
   * the construct was found (`CheckGroupV2`, `SlackAlertChannel`). Absent
   * when no construct of the type has the logical id in the file, or several
   * do.
   */
  className?: string
}

/** A construct found in a file: its class and its options literal. */
interface Located {
  constructClass: ConstructClass
  names: ReadonlySet<string>
  options: TSESTree.ObjectExpression
}

/** Why a file's construct cannot be patched; `constructClass` once the construct was found. */
class Unlocated extends Error {
  constructor (message: string, readonly constructClass?: ConstructClass) {
    super(message)
  }
}

/**
 * The one construct of the given classes with the logical id in the file.
 * Logical ids are unique per resource type, not per file, so a construct of
 * another type with the same id is not a rival.
 *
 * @throws Unlocated when there is none, several, or its options are not a
 * plain object literal.
 */
function locate (source: ParsedSource, logicalId: string, classes: readonly ConstructClass[]): Located {
  const found = classes.flatMap(constructClass => {
    const names = namesOf(constructClass)
    return findConstructCalls(source, logicalId, names).map(() => ({ constructClass, names }))
  })
  if (found.length === 0) {
    throw new Unlocated(`no \`new ${classes.map(nameOf).join('|')}('${logicalId}', …)\` imported from checkly found in this file`)
  }
  if (found.length > 1) {
    throw new Unlocated(`several constructs use the logical id '${logicalId}' in this file`)
  }
  const { constructClass, names } = found[0]
  try {
    return { constructClass, names, options: findConstructOptions(source, logicalId, names) }
  } catch (err) {
    if (err instanceof WriteBackSkipped) {
      throw new Unlocated(err.message, constructClass)
    }
    throw err
  }
}

/**
 * Writes what Checkly holds for a resource into the construct that declares
 * it in `text`, the source of the file at `filePath` (whose extension says
 * how to parse it): the deploy write-back for one construct, with no project,
 * disk or evaluation. With `entry.changes`, the remote changes the class's
 * table covers are written, as `checkly deploy` writes them; without, every
 * property it covers that `before` holds.
 *
 * Nothing is guessed. Each property not written is skipped with its reason
 * and a kind: `refused` (it could not be written as asked), `secret` (it
 * holds a credential Checkly does not return, which the code holds nothing
 * for either: a new list element, a property it leaves out), or `note` (writing every property, the account's
 * state leaves nothing to write, such as a check on the global alert
 * policy). A construct that cannot be found (none with the logical id among
 * the type's classes, several, a class the resource's own data rules out,
 * options that are not a plain object literal) is one skip without a
 * property, and `text` comes back as it was.
 *
 * `entry.redactions` is applied together with the write-back's own table of
 * the type's credentials (`CREDENTIAL_PATHS`, mirroring the backend's
 * credential redactions): the union of the two decides what is blanked, so
 * a credential is kept from the code even when the caller's table misses it.
 *
 * Unlike `checkly deploy`, it writes no reference to another resource (a
 * check's group, an incident trigger's service, a maintenance window's
 * linked pages): which construct of the project a reference names is not
 * known here. A change to one is `refused`; writing every property, a
 * reference is left as the code spells it. An incident trigger or a status
 * page visibility the code lacks is `refused` as a whole, since adding one
 * means writing its references.
 *
 * @experimental Intended for Checkly's own services.
 */
export function patchConstructSource (
  filePath: string,
  text: string,
  { resourceType, checkType, logicalId }: PatchConstructTarget,
  entry: PatchConstructEntry,
): PatchConstructResult {
  const unchanged = (reason: string, constructClass?: ConstructClass): PatchConstructResult => ({
    text,
    applied: [],
    skipped: [{ reason, kind: 'refused' }],
    ...(constructClass === undefined ? {} : { className: nameOf(constructClass) }),
  })
  const family = classesFor(resourceType, undefined, undefined)
  const expected = classesFor(resourceType, checkType, entry.before)
  if ('unsupported' in family) {
    return unchanged(family.unsupported)
  }
  let source: ParsedSource
  let located: Located
  try {
    source = parseSource(filePath, text)
    located = locate(source, logicalId, family)
  } catch (err) {
    if (err instanceof WriteBackSkipped || err instanceof Unlocated) {
      return unchanged(err.message, err instanceof Unlocated ? err.constructClass : undefined)
    }
    throw err
  }
  const { constructClass, names, options } = located
  if ('unsupported' in expected) {
    return unchanged(expected.unsupported, constructClass)
  }
  if (!expected.includes(constructClass)) {
    // The resource's own data names another class (a channel's type or a
    // page's version changed): its properties are not this class's.
    return unchanged(`the construct is a ${nameOf(constructClass)}, but this ${resourceType} is now a ${expected.map(nameOf).join(' or ')}`,
      constructClass)
  }
  const rules = RULES_BY_CLASS.get(constructClass) ?? []
  const patch = patchConstructOptions(filePath, source, options, names, rules, {
    type: resourceType,
    logicalId,
    before: entry.before,
    // The write-back's own credential table joins the caller's; without a
    // table from the caller, nothing is written, as documented.
    redactions: Array.isArray(entry.redactions)
      ? [...entry.redactions, ...(lookup(CREDENTIAL_PATHS, resourceType) ?? [])]
      : undefined,
    changes: entry.changes,
  }, entry.changes === undefined)
  return {
    text: patch.text,
    applied: patch.applied.map(edit => ({
      property: edit.path.join('.'),
      field: edit.field,
      ...(edit.previous === undefined ? {} : { previous: edit.previous }),
      rendered: edit.rendered,
    })),
    skipped: patch.skipped.map(({ property, field, reason, kind }) => ({
      ...(property === undefined ? {} : { property }),
      ...(field === undefined ? {} : { field }),
      reason,
      kind,
    })),
    className: nameOf(constructClass),
  }
}

/**
 * Why a string property could not be read:
 *
 * - `missing`: no construct with the logical id, or the path is provably
 *   absent (no spread that could supply it);
 * - `inline_content`: the leaf is absent and its object holds `content`
 *   instead: the script is inlined in the construct file;
 * - `not_literal`: something on the path is not a plain string or object
 *   literal (a variable, a template with substitutions, a call), or the file
 *   does not parse;
 * - `ambiguous`: several constructs match, a property is set twice, or a
 *   spread may supply the property.
 */
export type ReadPropFailureReason = 'missing' | 'inline_content' | 'not_literal' | 'ambiguous'

export type ReadConstructStringPropResult =
  | { ok: true, value: string }
  | { ok: false, reason: ReadPropFailureReason, detail: string }

/**
 * Reads one string property off a construct's options as the code spells
 * it, without evaluating anything: `['code', 'entrypoint']` names the file a
 * browser check's script is in. The construct is the one `new X('<logicalId>', …)`
 * of a class imported from checkly, among the classes `resource` may be
 * declared as when it is given and among every class the write-back knows
 * otherwise.
 *
 * @experimental Intended for Checkly's own services.
 */
export function readConstructStringProp (
  filePath: string,
  text: string,
  logicalId: string,
  path: readonly string[],
  resource?: { resourceType: string, checkType?: string },
): ReadConstructStringPropResult {
  const refuse = (reason: ReadPropFailureReason, detail: string): ReadConstructStringPropResult =>
    ({ ok: false, reason, detail })
  if (path.length === 0) {
    return refuse('missing', 'no property path given')
  }
  const classes = resource === undefined
    ? [...RULES_BY_CLASS.keys()]
    : classesFor(resource.resourceType, resource.checkType, undefined)
  if ('unsupported' in classes) {
    return refuse('missing', classes.unsupported)
  }
  let source: ParsedSource
  try {
    source = parseSource(filePath, text)
  } catch (err) {
    if (err instanceof WriteBackSkipped) {
      return refuse('not_literal', err.message)
    }
    throw err
  }
  const calls = classes.flatMap(constructClass => findConstructCalls(source, logicalId, namesOf(constructClass)))
  if (calls.length === 0) {
    return refuse('missing', `no construct with the logical id '${logicalId}' found in this file`)
  }
  if (calls.length > 1) {
    return refuse('ambiguous', `several constructs use the logical id '${logicalId}' in this file`)
  }
  const options = calls[0].arguments[1]
  if (options === undefined || options.type !== 'ObjectExpression') {
    return refuse('not_literal', 'its options are not a plain object literal')
  }
  let object: TSESTree.ObjectExpression = options
  for (let depth = 0; depth < path.length; depth++) {
    const segment = path[depth]
    const dotted = path.slice(0, depth + 1).join('.')
    const matching = object.properties.filter(property => memberName(property) === segment)
    if (matching.length > 1) {
      return refuse('ambiguous', `'${dotted}' is set more than once`)
    }
    const property = matching[0]
    if (property === undefined) {
      if (depth === path.length - 1 && object.properties.some(candidate => memberName(candidate) === 'content')) {
        return refuse('inline_content', `'${dotted}' is not set; '${[...path.slice(0, depth), 'content'].join('.')}' is`)
      }
      if (object.properties.some(candidate => candidate.type === 'SpreadElement' || memberName(candidate) === undefined)) {
        return refuse('ambiguous', `'${dotted}' is not set, but a spread or a computed member may supply it`)
      }
      return refuse('missing', `'${dotted}' is not set`)
    }
    if (property.type !== 'Property' || property.shorthand) {
      return refuse('not_literal', `'${dotted}' is not a plain property`)
    }
    // A spread or a computed member after it may override it at run time.
    const later = object.properties.slice(object.properties.indexOf(property) + 1)
    if (later.some(candidate => memberName(candidate) === undefined)) {
      return refuse('ambiguous', `'${dotted}' may be overridden by a later spread or computed member`)
    }
    const value = property.value
    if (depth < path.length - 1) {
      if (value.type !== 'ObjectExpression') {
        return refuse('not_literal', `'${dotted}' is not an object literal`)
      }
      object = value
      continue
    }
    const string = stringOf(value)
    return string === undefined ? refuse('not_literal', `'${dotted}' is not a string literal`) : { ok: true, value: string }
  }
  return refuse('missing', `'${path.join('.')}' is not set`)
}
