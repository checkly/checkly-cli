import crypto, { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import type { TSESTree } from '@typescript-eslint/types'

import { ApiCheck, type ApiCheckDefaultConfig, type ApiCheckProps } from '../../constructs/api-check.js'
import type { Request } from '../../constructs/api-request.js'
import type { IncidentTrigger } from '../../constructs/incident.js'
import { BrowserCheck, type BrowserCheckProps } from '../../constructs/browser-check.js'
import { type CheckIntentResource, intentConstraints } from '../../constructs/check-codegen.js'
import type { CheckIntentProps, CheckProps, RuntimeCheckProps, ShouldFailProps } from '../../constructs/check.js'
import { CheckGroupV1, type CheckGroupV1Props } from '../../constructs/check-group-v1.js'
import { valueForCheckGroupReference } from '../../constructs/check-group-codegen.js'
import { CheckGroupV2, type CheckGroupV2Props } from '../../constructs/check-group-v2.js'
import type { Construct } from '../../constructs/construct.js'
import type { AlertChannelProps } from '../../constructs/alert-channel.js'
import { Dashboard, type DashboardProps } from '../../constructs/dashboard.js'
import { EmailAlertChannel, type EmailAlertChannelProps } from '../../constructs/email-alert-channel.js'
import { IncidentioAlertChannel, type IncidentioAlertChannelProps } from '../../constructs/incidentio-alert-channel.js'
import {
  MaintenanceWindow,
  type MaintenanceWindowProps,
  type MaintenanceWindowStatusPageVisibility,
} from '../../constructs/maintenance-window.js'
import { reminderFromMinutes } from '../../constructs/internal/maintenance-window-reminders.js'
import {
  affectsNothing, buildStatusPageVisibility, isDefaultVisibility, linkMeaning,
  type MaintenanceWindowStatusPageVisibilityResource,
} from '../../constructs/maintenance-window-codegen.js'
import { object, ObjectValue, type Value } from '../../sourcegen/index.js'
import { MSTeamsAlertChannel, type MSTeamsAlertChannelProps } from '../../constructs/msteams-alert-channel.js'
import { OpsgenieAlertChannel, type OpsgenieAlertChannelProps } from '../../constructs/opsgenie-alert-channel.js'
import { PagerdutyAlertChannel, type PagerdutyAlertChannelProps } from '../../constructs/pagerduty-alert-channel.js'
import { PhoneCallAlertChannel, type PhoneCallAlertChannelProps } from '../../constructs/phone-call-alert-channel.js'
import { PrivateLocation, type PrivateLocationProps } from '../../constructs/private-location.js'
import { RootlyAlertChannel, type RootlyAlertChannelProps } from '../../constructs/rootly-alert-channel.js'
import { SlackAlertChannel, type SlackAlertChannelProps } from '../../constructs/slack-alert-channel.js'
import { SlackAppAlertChannel, type SlackAppAlertChannelProps } from '../../constructs/slack-app-alert-channel.js'
import { SmsAlertChannel, type SmsAlertChannelProps } from '../../constructs/sms-alert-channel.js'
import { StatusPage, type StatusPageProps } from '../../constructs/status-page.js'
import { StatusPageService, type StatusPageServiceProps } from '../../constructs/status-page-service.js'
import { valueForStatusPageServiceReference } from '../../constructs/status-page-service-codegen.js'
import { valueForStatusPageV3Ref } from '../../constructs/status-page-v3-codegen.js'
import { valueForStatusPageV3ComponentRef } from '../../constructs/status-page-v3-component-codegen.js'
import {
  StatusPageV3, type StatusPageV3Props, type StatusPageV3ThemeColorGroup, type StatusPageV3ThemeColors,
} from '../../constructs/status-page-v3.js'
import {
  StatusPageV3AutomationRule, type StatusPageV3AutomationRuleProps,
} from '../../constructs/status-page-v3-automation-rule.js'
import {
  type StatusPageV3AutomationRuleComponentResource, valueForAutomationRuleComponents,
} from '../../constructs/status-page-v3-automation-rule-codegen.js'
import {
  StatusPageV3Component, type StatusPageV3ComponentProps, type StatusPageV3GroupComponentProps,
  type StatusPageV3ServiceComponentProps,
} from '../../constructs/status-page-v3-component.js'
import { TelegramAlertChannel, type TelegramAlertChannelProps } from '../../constructs/telegram-alert-channel.js'
import { WebhookAlertChannel, type WebhookAlertChannelProps } from '../../constructs/webhook-alert-channel.js'
import { DnsMonitor, type DnsMonitorProps } from '../../constructs/dns-monitor.js'
import type { DnsRequest } from '../../constructs/dns-request.js'
import { GrpcMonitor, type GrpcMonitorProps } from '../../constructs/grpc-monitor.js'
import type { GrpcConfig, GrpcRequest } from '../../constructs/grpc-request.js'
import { HeartbeatMonitor, type HeartbeatMonitorProps } from '../../constructs/heartbeat-monitor.js'
import { IcmpMonitor, type IcmpMonitorProps } from '../../constructs/icmp-monitor.js'
import type { IcmpRequest } from '../../constructs/icmp-request.js'
import type { MonitorProps } from '../../constructs/monitor.js'
import { MultiStepCheck, type MultiStepCheckProps } from '../../constructs/multi-step-check.js'
import { PlaywrightCheck, type PlaywrightCheckProps } from '../../constructs/playwright-check.js'
import type { Project, ProjectData } from '../../constructs/project.js'
import { SslMonitor, type SslMonitorProps } from '../../constructs/ssl-monitor.js'
import type { SslConfig, SslRequest } from '../../constructs/ssl-request.js'
import { TcpMonitor, type TcpMonitorProps, type TcpRequest } from '../../constructs/tcp-monitor.js'
import { TracerouteMonitor, type TracerouteMonitorProps } from '../../constructs/traceroute-monitor.js'
import type { TracerouteRequest } from '../../constructs/traceroute-request.js'
import { UrlMonitor, type UrlMonitorProps } from '../../constructs/url-monitor.js'
import type { UrlRequest } from '../../constructs/url-request.js'
import type {
  AuxiliaryResourceSync, DiffChange, DiffEntry, DiffRedaction, ResourceSync,
} from '../../rest/projects.js'
import { hasEscalationPolicy } from '../../constructs/alert-escalation-policy-codegen.js'
import { PLAYWRIGHT_CHECK_OMITTED_PROPS } from '../../constructs/playwright-check-codegen.js'
import {
  blankRedacted, idKey, isMaskedMarker, nodeAt, NUMERIC_ID_TYPES, physicalIdsFromPlan, type PhysicalIds,
  pointerSegments, UnshapeableError,
} from '../deploy-diff/import-shape.js'
import { asStoredRetryStrategy } from '../deploy-diff/double-check.js'
import { applyEdits, readsBack, type SourceEdit } from './apply-edits.js'
import { importLines } from './imports.js'
import {
  type AppliedEdit, describe, type EditResult, evaluateLiteral, holdsValue, isPlainLiteral, resolvePath,
  type SkippedEdit, SourceText,
} from './literal-edit.js'
import {
  type AssertionBuilderName, isHelperEdit, isRecord, LeftAtDefault, type ReferenceBuilder,
} from './helper-edit.js'
import { WriteBackReferences } from './references.js'
import {
  exportedNamesOf, findConstructOptions, memberName, type Node, type ParsedSource, parseSource, WriteBackSkipped,
} from './source-file.js'

/**
 * Turns the remote changes of a deploy plan into edits of the construct
 * source files, and applies them: checks, groups, alert channels, private
 * locations, dashboards, maintenance windows and status pages with their
 * services, components and automation rules.
 *
 * A remote change is a property that moved in the Checkly account since the
 * last deploy (`origin: 'remote'`, or `'both'` when the code moved too). The
 * value written is the account's current one, read from the entry's `before`
 * — the deployed resource in the import format, which a full-detail preview
 * carries — at the path the change names. The change list decides *which*
 * paths are written; `before` supplies the values, because a change can
 * carry a hash where `before` carries the text, and a set element change
 * names one element where the code holds the whole list.
 *
 * Only what can be written without guessing is written. A property has to
 * be one this module knows the construct's spelling of (the table below): a
 * literal of the same shape, or a helper expression — `Frequency.EVERY_*`,
 * `RetryStrategyBuilder`, `AlertEscalationBuilder`, an assertion builder —
 * that `helper-edit.ts` renders from the value the way `checkly import`
 * would; a value Checkly withholds — a credential the redaction table
 * blanks, a masked secret, a hash — is never written: a value holding a
 * blanked credential is written with what the code holds at the same place
 * (a list element matched by its `key`) kept verbatim, a literal or an
 * expression such as `process.env.TOKEN ?? ''`, and refused when the code
 * holds nothing there; and when the change's own report of the current value
 * disagrees with `before`, neither is trusted. Everything refused is listed
 * with its reason.
 *
 * The same planning serves `patchConstructSource` (`checkly/codegen`), which
 * edits one construct's source text with no project behind it, and can write
 * every property `before` holds rather than the ones a deploy plan's changes
 * name.
 */

export interface WriteBackOptions {
  diff: readonly DiffEntry[]
  project: Project
  /** The directory file names are shown relative to. */
  cwd: string
  /** The preview's auxiliary resources (`ProjectPreviewResponse.auxiliary`); see `WriteBackReferencesOptions`. */
  auxiliary?: readonly AuxiliaryResourceSync[]
}

export interface WriteBackLine {
  /** The edited file, relative to `cwd`. */
  file: string
  type: string
  logicalId: string
  /** The construct property, dotted. */
  property: string
  /** The source text replaced, or undefined when the property was added. */
  previous?: string
  /** The source text written. */
  rendered: string
  /** Whether the code had moved too (`origin: 'both'`), so a local edit is being replaced. */
  replacesLocalEdit: boolean
}

/**
 * Why something was not written:
 *
 * - `refused`: a property that cannot be written faithfully (a change named
 *   it, or every property is written), because of what the account reports
 *   or because the code spells it in a way the splicer cannot replace (a
 *   variable, a call, a spread, an overlapping edit, a conflicting sibling);
 *   writing every property, code that evaluates statically to what Checkly
 *   holds is left as it is, without a skip. Also the whole resource;
 * - `secret`: a property whose value holds a credential Checkly does not
 *   return, and that the code holds nothing for either (a new list element,
 *   a property it leaves out);
 * - `note`: a property the account's own state leaves nothing to write for,
 *   when every property is written: a check or v1 group on the global alert
 *   policy, or one without an alert policy of its own. (With changes, the
 *   same cases are `refused`.)
 */
export type WriteBackSkipKind = 'refused' | 'secret' | 'note'

/** A remote change that was not written, or a resource none could be written for. */
export interface WriteBackSkip {
  type: string
  logicalId: string
  /** The property or path the reason is about; none when it is about the whole resource. */
  property?: string
  /**
   * The top-level key of the resource (in the import format) the skip is
   * about, with a key written through another one named as that one
   * (`frequencyOffset` as `frequency`); none when it is about the whole
   * resource.
   */
  field?: string
  reason: string
  kind: WriteBackSkipKind
}

/**
 * The source of one edited construct, from the line its options open on to
 * the line they close on, before its edits and after them: what a reader
 * needs to see the edits in place.
 */
export interface WriteBackConstruct {
  /** The edited file, relative to `cwd`. */
  file: string
  type: string
  logicalId: string
  before: string
  after: string
}

export interface WriteBackPlan {
  /** Each file's new text, with the text it was planned from. */
  files: { path: string, text: string, original: string }[]
  applied: WriteBackLine[]
  /** One entry per construct `applied` has lines for, in the order they were edited. */
  constructs: WriteBackConstruct[]
  skipped: WriteBackSkip[]
  /**
   * The import lines of each edited file the write-back added imports to
   * (`importLines`), before its edits and after them: a helper class from
   * `checkly/constructs`, or a referenced construct from the user's file
   * that exports it.
   */
  imports: { file: string, before: string, after: string }[]
}

/** The whole lines of `text` that the range `[start, end)` touches. */
function linesSpanning (text: string, [start, end]: readonly [number, number]): string {
  const from = text.lastIndexOf('\n', start - 1) + 1
  const to = text.indexOf('\n', end)
  return text.slice(from, to === -1 ? text.length : to)
}

/** How an import-format path maps onto a construct property. */
export interface Rule {
  /** Segments of the import-format pointer. */
  pointer: string[]
  /** The construct property path the pointer maps to. */
  target: string[]
  /** A list the API reports per element rather than whole; the code holds the whole list. */
  set?: boolean
  /**
   * A list of references the API reports as a set keyed by reference; the
   * code holds the whole list (`KeyedSet`).
   */
  keyed?: KeyedSet
  /** Properties that only mean something together are written together or not at all. */
  group?: string
  /**
   * Whether every rule of the group is written when any of them has a
   * change, not only those that do, unless the code already means what
   * Checkly holds for it (`sameLinks`): a window's linked pages, services
   * and component configs and `affectAllServices` say together what it
   * affects.
   */
  together?: true
  /**
   * Whether the value is built from the whole of `before` rather than the
   * value at `pointer`: a window's links are written as `checkly import`
   * spells them from its whole visibility.
   */
  whole?: true
  /** The helper the construct spells the property with; the value is written as its expression. */
  helper?:
    | { kind: 'frequency' | 'retryStrategy' | 'date' }
    | { kind: 'alertEscalation', policy: AlertPolicyHolder }
    | { kind: 'assertions', builder: AssertionBuilderName }
    | ReferenceHelper
  /** Further pointers whose `before` values the expression needs (`frequencyOffset` beside `frequency`). */
  reads?: string[][]
  /** Sibling keys of the property that make the edit wrong (`doubleCheck` beside `retryStrategy`). */
  unless?: string[]
  /**
   * Respells the deployed value the way the construct takes it, before it is
   * written: a check's intent is stored and reported as two outcome lists,
   * which the construct spells as one `constraints` list. The changes are
   * still checked against the deployed value as reported.
   */
  reshape?: (value: unknown) => unknown
  /**
   * A rule that routes the changes at its pointer onto another rule's
   * target (the one whose `target` it shares) rather than anchoring a
   * candidate of its own: `/frequencyOffset` belongs to `frequency`,
   * `/useGlobalAlertSettings` to `alertEscalationPolicy`, and a code-origin
   * `/doubleCheck` marks `retryStrategy` as locally changed.
   */
  companion?: true
  /** For a companion, the reason its changes are refused given the deployed resource, if they are. */
  refuse?: (before: unknown) => string | undefined
}

/**
 * A list the API reports as a set keyed by reference, one leaf per element
 * member below the element's key: the element itself is the reference
 * (`statusPageIds`), or the member `by` holds it (`componentId`), and a
 * member may be a keyed set of its own (`nested`). `type` is the type of
 * the resources the references name.
 */
interface KeyedSet {
  type: string
  by?: string
  nested?: Readonly<Record<string, KeyedSet>>
}

/**
 * A property that names another resource by its physical id, which the
 * codegen of the import spells as the variable of a construct the project
 * declares or as `<Class>.fromId(…)` (`references.ts`).
 */
interface ReferenceHelper {
  kind: 'reference'
  /** The resource type the id belongs to; none for a property built with references in it. */
  type?: 'check-group' | 'status-page-service' | 'status-page' | 'status-page-component'
  /** What the resource is called in the reason a removed reference is refused with. */
  noun: string
  /** The reason a missing value is refused with, when it is not a removed reference (a list of them). */
  missing?: string
  build: ReferenceBuilder['build']
}

const reference = (
  pointer: string[], target: string[], type: ReferenceHelper['type'], noun: string, build: ReferenceHelper['build'],
): Rule => ({ pointer, target, helper: { kind: 'reference', type, noun, build } })
const GROUP_RULE = reference(['groupId'], ['group'], 'check-group', 'group',
  (genfile, context, value) => valueForCheckGroupReference(genfile, Number(value), context))
// A leaf of a trigger the code has; one Checkly added or removed as a whole
// is refused first (`wholeTriggerRefusal`).
const TRIGGER_SERVICE_RULE = reference(['triggerIncident', 'serviceId'], ['triggerIncident', 'service'],
  'status-page-service', 'status page service',
  (genfile, context, value) => valueForStatusPageServiceReference(genfile, String(value), context))
const STATUS_PAGE_RULE = reference(['statusPageId'], ['statusPage'], 'status-page', 'status page',
  (genfile, context, value) => valueForStatusPageV3Ref(genfile, String(value), context))
const PARENT_RULE = reference(['parentId'], ['parent'], 'status-page-component', 'parent',
  (genfile, context, value) => valueForStatusPageV3ComponentRef(genfile, String(value), context))
// Written whole, as `[{ component, targetImpact }]`.
const AUTOMATION_RULE_COMPONENTS_RULE: Rule = {
  pointer: ['components'],
  target: ['components'],
  keyed: { type: 'status-page-component', by: 'componentId' },
  helper: {
    kind: 'reference',
    type: 'status-page-component',
    noun: 'components',
    missing: 'Checkly did not report the rule\'s components; edit them by hand',
    build: (genfile, context, value) => valueForAutomationRuleComponents(
      genfile, value as StatusPageV3AutomationRuleComponentResource[], context),
  },
}

/**
 * Who holds the alert policy: a check or a v1 group spells "the global
 * policy" by having none, which nothing is ever removed from the code for;
 * a v2 group has the word `'global'` for it, and a group of either version
 * can also have no policy of its own while its checks keep theirs.
 */
type AlertPolicyHolder = 'check' | 'group' | 'group-v2'

const identity = (...segments: string[]): Rule => ({ pointer: segments, target: segments })
const set = (segment: string): Rule => ({ pointer: [segment], target: [segment], set: true })
const under = (parent: string | readonly string[], keys: readonly string[]): Rule[] =>
  keys.map(key => identity(...(typeof parent === 'string' ? [parent] : parent), key))
const assertions = (builder: AssertionBuilderName, ...parent: string[]): Rule =>
  ({ pointer: [...parent, 'assertions'], target: [...parent, 'assertions'], helper: { kind: 'assertions', builder } })

// The offset only means something for a sub-minute schedule; for any other
// the backend assigns one of its own and never reports it as a change.
const FREQUENCY_RULES: Rule[] = [
  { pointer: ['frequency'], target: ['frequency'], helper: { kind: 'frequency' }, reads: [['frequencyOffset']] },
  {
    pointer: ['frequencyOffset'],
    target: ['frequency'],
    companion: true,
    refuse: before => nodeAt(before, ['frequency']) === 0 ? undefined : 'the offset of a whole-minute schedule is assigned by Checkly',
  },
]
const RETRY_RULES: Rule[] = [
  { pointer: ['retryStrategy'], target: ['retryStrategy'], helper: { kind: 'retryStrategy' }, unless: ['doubleCheck'] },
  { pointer: ['doubleCheck'], target: ['retryStrategy'], companion: true },
]
const GLOBAL_POLICY = 'Checkly uses the global alert policy; remove alertEscalationPolicy from the code by hand'
const alertRules = (policy: AlertPolicyHolder): Rule[] => [
  {
    pointer: ['alertSettings'],
    target: ['alertEscalationPolicy'],
    helper: { kind: 'alertEscalation', policy },
    reads: [['useGlobalAlertSettings']],
  },
  {
    pointer: ['useGlobalAlertSettings'],
    target: ['alertEscalationPolicy'],
    companion: true,
    refuse: before => policy !== 'group-v2' && nodeAt(before, ['useGlobalAlertSettings']) === true ? GLOBAL_POLICY : undefined,
  },
]

// The keys each class writes are `as const` lists typed against the class's
// props, so that `_everyPropIsListed` below can hold the build to them: a
// key added to a props type has to be written or named as left out.
const CHECK_KEYS = ['name', 'description', 'activated', 'muted'] as const satisfies readonly (keyof CheckProps)[]
const CHECK_SET_KEYS = ['tags', 'locations'] as const satisfies readonly (keyof CheckProps)[]
const CHECK_HELPER_KEYS = ['frequency', 'retryStrategy', 'alertEscalationPolicy'] as const satisfies readonly (keyof CheckProps)[]
const CHECK_REFERENCE_KEYS = ['group'] as const satisfies readonly (keyof CheckProps)[]
// The incident trigger is written leaf by leaf, its status page service
// too, and a trigger Checkly added or removed as a whole is refused before
// any rule is consulted (`wholeTriggerRefusal`).
const CHECK_OBJECT_KEYS = ['triggerIncident'] as const satisfies readonly (keyof CheckProps)[]
const INCIDENT_TRIGGER_KEYS = [
  'severity', 'name', 'description', 'notifySubscribers',
] as const satisfies readonly (keyof IncidentTrigger)[]
const CHECK_WRITTEN = [
  ...CHECK_KEYS, ...CHECK_SET_KEYS, ...CHECK_HELPER_KEYS, ...CHECK_OBJECT_KEYS, ...CHECK_REFERENCE_KEYS,
] as const
// Every check class takes these; a class whose props omit some (as its
// codegen's omitted props say) gets the rest.
const CHECK_RULES: Rule[] = [
  ...CHECK_KEYS.map(key => identity(key)), ...CHECK_SET_KEYS.map(set),
  ...FREQUENCY_RULES, ...RETRY_RULES, ...alertRules('check'),
  ...under('triggerIncident', INCIDENT_TRIGGER_KEYS), TRIGGER_SERVICE_RULE, GROUP_RULE,
]
const omitting = (rules: readonly Rule[], props: readonly string[]): Rule[] =>
  rules.filter(rule => !props.includes(rule.target[0]))
const omit = <K extends string, O extends string>(keys: readonly K[], omitted: readonly O[]): Exclude<K, O>[] =>
  keys.filter((key): key is Exclude<K, O> => !(omitted as readonly string[]).includes(key))
// Only the classes extending RuntimeCheck take a runtime and environment
// variables; a monitor would drop them when synthesized.
const RUNTIME_CHECK_KEYS = ['runtimeId', 'environmentVariables'] as const satisfies readonly (keyof RuntimeCheckProps)[]
const RUNTIME_CHECK_RULES: Rule[] = RUNTIME_CHECK_KEYS.map(key => identity(key))

/**
 * A check's intent as the construct spells it: one `constraints` list, left
 * out when empty, as the import codegen writes it. The import format returns
 * the list already (grouped by type, required outcomes first, the way Checkly
 * stores it), so an intent written back loses the interleaving an author gave
 * the constraints in code, and a goal edited in the web app rewrites the whole
 * literal; the deploy diff reports an intent as one value, so that is the unit
 * written. The two stored outcome lists are accepted too. `null` is returned
 * as it is.
 */
function intentAsConstruct (value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value
  }
  const intent = value as CheckIntentResource
  const constraints = intentConstraints(intent)
  return constraints.length > 0 ? { goal: intent.goal, constraints } : { goal: intent.goal }
}

/**
 * The deployed resource with its intent in the shape the diff reports, the
 * two stored outcome lists, so that a reported change can be checked against
 * it: the import format spells the constraints as one list. Without an
 * intent, or with one already in that shape, the resource is returned as it
 * is.
 */
function withStoredIntent (before: unknown): unknown {
  if (before === null || typeof before !== 'object' || !('intent' in before)) {
    return before
  }
  const { intent } = before as { intent: unknown }
  if (intent === null || typeof intent !== 'object' || !('constraints' in intent)) {
    return before
  }
  const { goal, constraints } = intent as CheckIntentResource & { constraints: NonNullable<CheckIntentResource['constraints']> }
  return {
    ...before,
    intent: {
      goal,
      requiredOutcomes: constraints.filter(c => c.type === 'REQUIRED_OUTCOME').map(c => c.statement),
      mustPreserve: constraints.filter(c => c.type === 'MUST_PRESERVE').map(c => c.statement),
    },
  }
}
// The runtime checks and the monitors that take an intent (every class but
// the heartbeat, SSL and traceroute monitors, which root cause analysis and
// repair do not read it for).
const INTENT_KEYS = ['intent'] as const satisfies readonly (keyof CheckIntentProps)[]
const INTENT_RULES: Rule[] = [{ ...identity('intent'), reshape: intentAsConstruct }]
// Only ApiCheck, UrlMonitor and TcpMonitor take `shouldFail`.
const SHOULD_FAIL_KEYS = ['shouldFail'] as const satisfies readonly (keyof ShouldFailProps)[]
const SHOULD_FAIL_RULES: Rule[] = SHOULD_FAIL_KEYS.map(key => identity(key))
const RESPONSE_TIME_KEYS = ['degradedResponseTime', 'maxResponseTime'] as const satisfies readonly (keyof ApiCheckProps)[]
const RESPONSE_TIME_RULES: Rule[] = RESPONSE_TIME_KEYS.map(key => identity(key))
const PACKET_LOSS_KEYS = [
  'degradedPacketLossThreshold', 'maxPacketLossThreshold',
] as const satisfies readonly (keyof IcmpMonitorProps)[]
const BROWSER_KEYS = ['sslCheckDomain', 'aiAutoRepairEnabled'] as const satisfies readonly (keyof BrowserCheckProps)[]
const MULTI_STEP_KEYS = ['aiAutoRepairEnabled'] as const satisfies readonly (keyof MultiStepCheckProps)[]

// The keys of each request type the account reports under the same name
// the construct uses, typed against the construct's interface so a renamed
// property fails the build; `Covers` below fails it for a key added to the
// interface but listed nowhere. `assertions` has its own helper rule.
const API_REQUEST_KEYS = [
  'url', 'method', 'ipFamily', 'followRedirects', 'skipSSL', 'body', 'bodyType', 'headers', 'queryParameters', 'basicAuth',
] as const satisfies readonly (keyof Request)[]
const URL_REQUEST_KEYS = ['url', 'ipFamily', 'followRedirects', 'skipSSL'] as const satisfies readonly (keyof UrlRequest)[]
const TCP_REQUEST_KEYS = ['hostname', 'port', 'data', 'ipFamily'] as const satisfies readonly (keyof TcpRequest)[]
const DNS_REQUEST_KEYS = [
  'recordType', 'query', 'nameServer', 'port', 'protocol',
] as const satisfies readonly (keyof DnsRequest)[]
const ICMP_REQUEST_KEYS = ['hostname', 'ipFamily', 'pingCount'] as const satisfies readonly (keyof IcmpRequest)[]
const GRPC_REQUEST_KEYS = ['url', 'port', 'ipFamily', 'skipSSL', 'timeout'] as const satisfies readonly (keyof GrpcRequest)[]
// The account blanks every `metadata` value; the list is written with what
// the code holds for the same keys, or refused when it holds nothing there.
const GRPC_CONFIG_KEYS = [
  'mode', 'tls', 'metadata', 'encoding', 'serviceDefinition', 'method', 'protoContent', 'bfbsContent', 'message',
  'service',
] as const satisfies readonly (keyof GrpcConfig)[]
const TRACEROUTE_REQUEST_KEYS = [
  'url', 'protocol', 'port', 'ipFamily', 'maxHops', 'maxUnknownHops', 'ptrLookup', 'timeout',
] as const satisfies readonly (keyof TracerouteRequest)[]
// A DNS monitor refuses a name server without a port and a port without a
// name server, so the two are written together or not at all.
const DNS_REQUEST_RULES: Rule[] = DNS_REQUEST_KEYS.map(key =>
  key === 'nameServer' || key === 'port' ? { ...identity('request', key), group: 'nameServer' } : identity('request', key))
/**
 * The SSL request is the one the account spells differently from the
 * construct: the wire shape nests the host, port and IP family under
 * `sslConfig`, names the handshake timeout in milliseconds, and lifts the
 * client certificate id to the request level.
 */
const SSL_NESTED_KEYS = ['hostname', 'port', 'ipFamily'] as const satisfies readonly (keyof SslRequest)[]
const SSL_CONFIG_KEYS = [
  'serverName', 'skipChainValidation', 'alertDaysBeforeExpiry', 'clientCertificateMode', 'securityBaseline',
] as const satisfies readonly (keyof SslConfig)[]
const SSL_REQUEST_RULES: Rule[] = [
  ...SSL_NESTED_KEYS.map(key => ({ pointer: ['request', 'sslConfig', key], target: ['request', key] })),
  ...under(['request', 'sslConfig'], SSL_CONFIG_KEYS),
  { pointer: ['request', 'sslConfig', 'handshakeTimeoutMs'], target: ['request', 'sslConfig', 'handshakeTimeout'] },
  { pointer: ['request', 'sslClientCertificateId'], target: ['request', 'sslConfig', 'sslClientCertificateId'] },
]

/**
 * `true` when every key of `T` is in `Listed`, `never` otherwise: a key a
 * construct's request gains has to be added to its list here, or named
 * below as one the write-back leaves out on purpose, before the build passes.
 */
type Covers<T, Listed extends PropertyKey> = Exclude<keyof T, Listed> extends never ? true : never
// A build-time assertion only; nothing reads it.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _everyRequestKeyIsListed: [
  Covers<Request, typeof API_REQUEST_KEYS[number] | 'assertions'>,
  Covers<UrlRequest, typeof URL_REQUEST_KEYS[number] | 'assertions'>,
  Covers<TcpRequest, typeof TCP_REQUEST_KEYS[number] | 'assertions'>,
  Covers<DnsRequest, typeof DNS_REQUEST_KEYS[number] | 'assertions'>,
  Covers<IcmpRequest, typeof ICMP_REQUEST_KEYS[number] | 'assertions'>,
  Covers<GrpcRequest, typeof GRPC_REQUEST_KEYS[number] | 'grpcConfig' | 'assertions'>,
  Covers<GrpcConfig, typeof GRPC_CONFIG_KEYS[number]>,
  Covers<TracerouteRequest, typeof TRACEROUTE_REQUEST_KEYS[number] | 'assertions'>,
  Covers<SslRequest, typeof SSL_NESTED_KEYS[number] | 'sslConfig' | 'assertions'>,
  Covers<SslConfig, typeof SSL_CONFIG_KEYS[number] | 'handshakeTimeout' | 'sslClientCertificateId'>,
] = [true, true, true, true, true, true, true, true, true, true]
const HEARTBEAT_KEYS = ['period', 'periodUnit', 'grace', 'graceUnit'] as const satisfies readonly (keyof HeartbeatMonitorProps)[]
const GROUP_KEYS = [
  'name', 'activated', 'muted', 'concurrency', 'environmentVariables', 'runtimeId',
] as const satisfies readonly (keyof CheckGroupV1Props)[]
const GROUP_SET_KEYS = ['tags', 'locations'] as const satisfies readonly (keyof CheckGroupV1Props)[]
const GROUP_HELPER_KEYS = [
  'apiCheckDefaults', 'retryStrategy', 'alertEscalationPolicy',
] as const satisfies readonly (keyof CheckGroupV1Props)[]
const API_DEFAULT_KEYS = ['url', 'headers', 'queryParameters', 'basicAuth'] as const satisfies readonly (keyof ApiCheckDefaultConfig)[]
const GROUP_RULES: Rule[] = [
  ...GROUP_KEYS.map(key => identity(key)), ...GROUP_SET_KEYS.map(set),
  ...under('apiCheckDefaults', API_DEFAULT_KEYS), assertions('AssertionBuilder', 'apiCheckDefaults'),
  ...RETRY_RULES,
]

/**
 * A rule that refuses every change at its pointer with `reason` and writes
 * nothing: a companion with no primary, for a leaf the construct fixes or
 * builds from other props, so the refusal names why rather than saying
 * the property is unknown.
 */
const refusing = (pointer: string[], reason: string): Rule =>
  ({ pointer, target: pointer, companion: true, refuse: () => reason })
const FIXED = 'fixed by the construct; it cannot be changed in the code'

// An alert channel's own props are flat in the code and nested under
// `config` on the wire (`synthesize` moves them), so their rules map
// `config/<key>` onto the top-level prop. A credential key (`url`, `apiKey`,
// `serviceKey`, `webhookSecret`, the values of `headers` and
// `queryParameters`) is listed like any other: the account blanks it, so
// it is written only as the code spells it (kept verbatim), and a change at
// the leaf itself arrives flagged as a secret and never reaches a rule.
const config = (keys: readonly string[]): Rule[] => keys.map(key => ({ pointer: ['config', key], target: [key] }))
const ALERT_CHANNEL_KEYS = [
  'sendRecovery', 'sendFailure', 'sendDegraded', 'sslExpiry', 'sslExpiryThreshold',
] as const satisfies readonly (keyof AlertChannelProps)[]
const ALERT_CHANNEL_RULES: Rule[] = [
  ...ALERT_CHANNEL_KEYS.map(key => identity(key)),
  refusing(['type'], 'the channel type is the construct\'s class; change the class by hand'),
]
const EMAIL_KEYS = ['address'] as const satisfies readonly (keyof EmailAlertChannelProps)[]
const SLACK_KEYS = ['url', 'channel'] as const satisfies readonly (keyof SlackAlertChannelProps)[]
const SLACK_APP_KEYS = ['slackChannels'] as const satisfies readonly (keyof SlackAppAlertChannelProps)[]
const WEBHOOK_KEYS = [
  'name', 'webhookType', 'url', 'template', 'method', 'headers', 'queryParameters', 'webhookSecret',
] as const satisfies readonly (keyof WebhookAlertChannelProps)[]
const OPSGENIE_KEYS = ['name', 'apiKey', 'region', 'priority'] as const satisfies readonly (keyof OpsgenieAlertChannelProps)[]
const PAGERDUTY_KEYS = ['account', 'serviceName', 'serviceKey'] as const satisfies readonly (keyof PagerdutyAlertChannelProps)[]
// SMS and phone call channels spell the number as `phoneNumber`; the wire has `number`.
const PHONE_KEYS = ['name'] as const satisfies readonly (keyof SmsAlertChannelProps & keyof PhoneCallAlertChannelProps)[]
const PHONE_RULES: Rule[] = [...config(PHONE_KEYS), { pointer: ['config', 'number'], target: ['phoneNumber'] }]
// The webhook-based channels fix the webhook type and method, and spell the
// template as `payload`; Telegram packs its chat id, thread and payload
// into the template and its API key into the URL, incident.io sends
// its API key as a header and Rootly its secret, none of which this module
// unpacks.
const WEBHOOK_FIXED_RULES: Rule[] = [refusing(['config', 'webhookType'], FIXED), refusing(['config', 'method'], FIXED)]
const TEMPLATE_RULE: Rule = { pointer: ['config', 'template'], target: ['payload'] }
const MSTEAMS_KEYS = ['name', 'url'] as const satisfies readonly (keyof MSTeamsAlertChannelProps)[]
const MSTEAMS_RULES: Rule[] = [...config(MSTEAMS_KEYS), TEMPLATE_RULE, ...WEBHOOK_FIXED_RULES]
const TELEGRAM_KEYS = ['name'] as const satisfies readonly (keyof TelegramAlertChannelProps)[]
const TELEGRAM_RULES: Rule[] = [
  ...config(TELEGRAM_KEYS),
  refusing(['config', 'template'], 'built from chatId, messageThreadId and payload; edit them by hand'),
  ...WEBHOOK_FIXED_RULES,
]
const INCIDENTIO_KEYS = ['name', 'url'] as const satisfies readonly (keyof IncidentioAlertChannelProps)[]
const INCIDENTIO_RULES: Rule[] = [
  ...config(INCIDENTIO_KEYS), TEMPLATE_RULE,
  refusing(['config', 'headers'], 'built from apiKey; edit it by hand'),
  ...WEBHOOK_FIXED_RULES,
]
const ROOTLY_KEYS = ['name', 'url'] as const satisfies readonly (keyof RootlyAlertChannelProps)[]
const ROOTLY_RULES: Rule[] = [
  ...config(ROOTLY_KEYS), TEMPLATE_RULE,
  refusing(['config', 'headers'], 'built from secret; edit it by hand'),
  ...WEBHOOK_FIXED_RULES,
]

const PRIVATE_LOCATION_KEYS = ['name', 'slugName', 'icon', 'proxyUrl'] as const satisfies readonly (keyof PrivateLocationProps)[]
// `customCSS` is a stylesheet the bundle sends as one string, which the
// construct takes as a file or content; it is refused, never written.
const DASHBOARD_KEYS = [
  'customUrl', 'customDomain', 'logo', 'favicon', 'link', 'header', 'description', 'width', 'refreshRate', 'paginate',
  'paginationRate', 'checksPerPage', 'useTagsAndOperator', 'hideTags', 'enableIncidents', 'expandChecks', 'showHeader',
  'isPrivate', 'showP95', 'showP99', 'sortByStatus', 'showCheckRunLinks', 'showGroupNames',
] as const satisfies readonly (keyof DashboardProps)[]
const DASHBOARD_SET_KEYS = ['tags'] as const satisfies readonly (keyof DashboardProps)[]
const DASHBOARD_RULES: Rule[] = [
  ...DASHBOARD_KEYS.map(key => identity(key)), ...DASHBOARD_SET_KEYS.map(set),
  refusing(['customCSS'], 'a stylesheet, not a property; edit the file or the content by hand'),
]
// The dates are `Date` objects in the code, written as `new Date('<iso>')`
// from the ISO string the account reports. The repeat settings only mean
// something together: an interval written without its unit, a cron
// expression written next to an interval, or either without the date the
// repetition ends on, would be a different schedule.
const MAINTENANCE_WINDOW_KEYS = [
  'name', 'description', 'timezone', 'pauseAllChecks', 'silenceAllAlerts',
] as const satisfies readonly (keyof MaintenanceWindowProps)[]
const MAINTENANCE_WINDOW_SET_KEYS = ['tags', 'silenceAlertsTags'] as const satisfies readonly (keyof MaintenanceWindowProps)[]
const MAINTENANCE_WINDOW_DATE_KEYS = ['startsAt', 'endsAt'] as const satisfies readonly (keyof MaintenanceWindowProps)[]
const REPEAT_KEYS = ['repeatInterval', 'repeatUnit', 'repeatCron'] as const satisfies readonly (keyof MaintenanceWindowProps)[]
const REPEAT_DATE_KEYS = ['repeatEndsAt'] as const satisfies readonly (keyof MaintenanceWindowProps)[]
const date = (key: string): Rule => ({ ...identity(key), helper: { kind: 'date' } })
// The status page visibility is written leaf by leaf, except for what the
// window affects: its pages, services and component configs and
// `affectAllServices`, which are written together as `checkly import` spells
// them (`VISIBILITY_LINK_RULES`). A window whose code has no visibility
// block gets the whole block (`visibilityCandidates`).
const MAINTENANCE_WINDOW_OBJECT_KEYS = ['statusPageVisibility'] as const satisfies readonly (keyof MaintenanceWindowProps)[]
const STATUS_PAGE_VISIBILITY_KEYS = [
  'enabled', 'severity', 'notifyOnStart', 'notifyOnEnd', 'suppressAutoIncidents', 'autoStart',
  'autoEnd', 'showAffectedServices',
] as const satisfies readonly (keyof MaintenanceWindowStatusPageVisibility)[]
// The account reports reminders as minutes; the construct takes each as a
// duration object.
const NOTIFY_BEFORE_RULE: Rule = {
  pointer: ['statusPageVisibility', 'reminderMinutesBefore'],
  target: ['statusPageVisibility', 'notifyBefore'],
  set: true,
  reshape: value => Array.isArray(value) ? value.map(minutes => reminderFromMinutes(minutes as number)) : value,
}
const VISIBILITY = 'statusPageVisibility'
/**
 * The group of a window's links (`VISIBILITY_LINK_RULES`), which the
 * visibility handling (`visibilityCandidates`, `sharedRefusals`) singles out.
 */
const VISIBILITY_LINKS = 'statusPageVisibility links'

/**
 * The `statusPageVisibility` `checkly import` writes for the visibility a
 * window's `before` holds, on the edited construct's context (which says
 * what its code spells out): undefined when every setting is at its default
 * and the code holds no block.
 */
function visibilityValue (
  genfile: Parameters<ReferenceBuilder['build']>[0], context: Parameters<ReferenceBuilder['build']>[1], before: unknown,
): Value | undefined {
  const visibility = (nodeAt(before, [VISIBILITY]) ?? {}) as MaintenanceWindowStatusPageVisibilityResource
  // A linked page the project does not declare is written as `fromId()` on
  // the class of its generation, which the preview reports for each page it
  // links (`registerValidAuxiliaryStatusPages`). Without it the class is a
  // guess, and a guess is not written into the code.
  const unknown = (visibility.statusPageIds ?? []).find(id => context.statusPageVersion(String(id)) === undefined)
  if (unknown !== undefined) {
    throw new WriteBackSkipped(
      `Checkly did not report whether the linked status page ${unknown} is a v2 or a v3 page; `
      + `edit ${VISIBILITY} by hand`,
    )
  }
  const built = object(builder => buildStatusPageVisibility(builder, visibility, genfile, context))
  return built.value.find(property => property.name === VISIBILITY)?.value
}

/**
 * The visibility `checkly import` writes, or its member `key`, or
 * `LeftAtDefault` when it leaves that out.
 */
const visibilityPart = (key?: string): ReferenceBuilder['build'] => (genfile, context, before) => {
  const visibility = visibilityValue(genfile, context, before)
  const part = key === undefined
    ? visibility
    : visibility instanceof ObjectValue ? visibility.value.find(property => property.name === key)?.value : undefined
  if (part === undefined) {
    throw new LeftAtDefault(`${key === undefined ? VISIBILITY : `${VISIBILITY}.${key}`} is at its default`)
  }
  return part
}

// What a window affects, written together from the whole visibility. The
// codegen leaves `services` out beside `affectAllServices` (the account then
// lists every service of the linked pages), and a key at its default unless
// the code holds it.
const visibilityLink = (pointerKey: string, targetKey: string, keyed?: KeyedSet): Rule => ({
  pointer: [VISIBILITY, pointerKey],
  target: [VISIBILITY, targetKey],
  keyed,
  group: VISIBILITY_LINKS,
  together: true,
  whole: true,
  helper: { kind: 'reference', noun: VISIBILITY, build: visibilityPart(targetKey) },
})
const VISIBILITY_LINK_RULES: Rule[] = [
  visibilityLink('statusPageIds', 'statusPages', { type: 'status-page' }),
  visibilityLink('serviceIds', 'services', { type: 'status-page-service' }),
  visibilityLink('componentConfigs', 'componentConfigs', {
    type: 'status-page', by: 'statusPageId', nested: { components: { type: 'status-page-component', by: 'componentId' } },
  }),
  visibilityLink('affectAllServices', 'affectAllServices'),
]
/** The whole block, for a window whose code has none (`visibilityCandidates`). */
const VISIBILITY_BLOCK_RULE: Rule = {
  pointer: [VISIBILITY],
  target: [VISIBILITY],
  whole: true,
  helper: { kind: 'reference', noun: VISIBILITY, build: visibilityPart() },
}

const MAINTENANCE_WINDOW_RULES: Rule[] = [
  ...MAINTENANCE_WINDOW_KEYS.map(key => identity(key)), ...MAINTENANCE_WINDOW_SET_KEYS.map(set),
  ...MAINTENANCE_WINDOW_DATE_KEYS.map(date),
  ...REPEAT_KEYS.map(key => ({ ...identity(key), group: 'repeat' })),
  ...REPEAT_DATE_KEYS.map(key => ({ ...date(key), group: 'repeat' })),
  ...under('statusPageVisibility', STATUS_PAGE_VISIBILITY_KEYS),
  NOTIFY_BEFORE_RULE, ...VISIBILITY_LINK_RULES,
]
// A v2 status page's cards hold references to its services.
const STATUS_PAGE_KEYS = [
  'name', 'url', 'customDomain', 'logo', 'redirectTo', 'favicon', 'defaultTheme',
] as const satisfies readonly (keyof StatusPageProps)[]
const STATUS_PAGE_RULES: Rule[] = [
  ...STATUS_PAGE_KEYS.map(key => identity(key)),
  refusing(['cards'], 'cards hold status page services; edit them by hand'),
]
const STATUS_PAGE_V3_KEYS = [
  'name', 'url', 'customDomain', 'description', 'logo', 'logoDark', 'redirectTo', 'favicon', 'defaultTheme',
  'privacyPolicyLink', 'termsOfServiceLink', 'supportLink', 'footerText', 'googleAnalyticsTag', 'allowIndexing',
] as const satisfies readonly (keyof StatusPageV3Props)[]
const THEMES = ['light', 'dark'] as const satisfies readonly (keyof StatusPageV3ThemeColors)[]
const THEME_COLOR_KEYS = [
  'bodyBackgroundColor', 'headerBackgroundColor', 'headerFontColor', 'titleFontColor', 'bodyFontColor',
  'bodyFontColorMuted', 'navigationFontColor', 'linkFontColor', 'cardBackgroundColor', 'borderColor',
  'primaryButtonBackgroundColor', 'primaryButtonFontColor',
] as const satisfies readonly (keyof StatusPageV3ThemeColorGroup)[]
// The account reports each colour as its own leaf; the code holds it under
// `themeColors.light` or `.dark`, which has to exist for a colour to be added.
const STATUS_PAGE_V3_RULES: Rule[] = [
  ...STATUS_PAGE_V3_KEYS.map(key => identity(key)),
  ...THEMES.flatMap(theme => under(['themeColors', theme], THEME_COLOR_KEYS)),
  refusing(['version'], FIXED),
]
const STATUS_PAGE_SERVICE_KEYS = ['name'] as const satisfies readonly (keyof StatusPageServiceProps)[]
// A component's `showHistoricalData` and `expandedByDefault` travel inside
// `configuration`.
const COMPONENT_KEYS = [
  'type', 'name', 'description', 'hidden', 'displayOrder',
] as const satisfies readonly (keyof StatusPageV3ComponentProps)[]
const COMPONENT_CONFIGURATION_KEYS = [
  'showHistoricalData', 'expandedByDefault',
] as const satisfies readonly (keyof StatusPageV3ComponentProps)[]
const COMPONENT_RULES: Rule[] = [
  ...COMPONENT_KEYS.map(key => identity(key)),
  ...COMPONENT_CONFIGURATION_KEYS.map(key => ({ pointer: ['configuration', key], target: [key] })),
  STATUS_PAGE_RULE, PARENT_RULE,
]
const AUTOMATION_RULE_KEYS = [
  'name', 'enabled', 'firstUpdate', 'lastUpdate', 'notifySubscribers',
] as const satisfies readonly (keyof StatusPageV3AutomationRuleProps)[]
const AUTOMATION_RULE_SET_KEYS = ['tags'] as const satisfies readonly (keyof StatusPageV3AutomationRuleProps)[]
const AUTOMATION_RULE_RULES: Rule[] = [
  ...AUTOMATION_RULE_KEYS.map(key => identity(key)), ...AUTOMATION_RULE_SET_KEYS.map(set),
  { pointer: ['coolDownWindowMinutes'], target: ['coolDownMinutes'] }, STATUS_PAGE_RULE,
  AUTOMATION_RULE_COMPONENTS_RULE,
]

// What each class writes, at the top level of its props. `request`,
// `apiCheckDefaults` and `themeColors` stand for every rule under them.
const API_WRITTEN = [
  ...CHECK_WRITTEN, ...SHOULD_FAIL_KEYS, ...RUNTIME_CHECK_KEYS, ...INTENT_KEYS, ...RESPONSE_TIME_KEYS, 'request',
] as const
const BROWSER_WRITTEN = [...CHECK_WRITTEN, ...RUNTIME_CHECK_KEYS, ...INTENT_KEYS, ...BROWSER_KEYS] as const
const MULTI_STEP_WRITTEN = [...CHECK_WRITTEN, ...RUNTIME_CHECK_KEYS, ...INTENT_KEYS, ...MULTI_STEP_KEYS] as const
const PLAYWRIGHT_WRITTEN = [
  ...omit(CHECK_WRITTEN, PLAYWRIGHT_CHECK_OMITTED_PROPS), ...RUNTIME_CHECK_KEYS, ...INTENT_KEYS,
] as const
// The monitors with a request and response-time thresholds share one list;
// the ones root cause analysis reads an intent for add it.
const MONITOR_WRITTEN = [...CHECK_WRITTEN, ...RESPONSE_TIME_KEYS, 'request'] as const
const INTENT_MONITOR_WRITTEN = [...MONITOR_WRITTEN, ...INTENT_KEYS] as const
const SHOULD_FAIL_MONITOR_WRITTEN = [...INTENT_MONITOR_WRITTEN, ...SHOULD_FAIL_KEYS] as const
const ICMP_WRITTEN = [...CHECK_WRITTEN, ...PACKET_LOSS_KEYS, ...INTENT_KEYS, 'request'] as const
const HEARTBEAT_WRITTEN = [...CHECK_WRITTEN, ...HEARTBEAT_KEYS] as const
const GROUP_WRITTEN = [...GROUP_KEYS, ...GROUP_SET_KEYS, ...GROUP_HELPER_KEYS] as const
const EMAIL_WRITTEN = [...ALERT_CHANNEL_KEYS, ...EMAIL_KEYS] as const
const SLACK_WRITTEN = [...ALERT_CHANNEL_KEYS, ...SLACK_KEYS] as const
const SLACK_APP_WRITTEN = [...ALERT_CHANNEL_KEYS, ...SLACK_APP_KEYS] as const
const WEBHOOK_WRITTEN = [...ALERT_CHANNEL_KEYS, ...WEBHOOK_KEYS] as const
const OPSGENIE_WRITTEN = [...ALERT_CHANNEL_KEYS, ...OPSGENIE_KEYS] as const
const PAGERDUTY_WRITTEN = [...ALERT_CHANNEL_KEYS, ...PAGERDUTY_KEYS] as const
const PHONE_WRITTEN = [...ALERT_CHANNEL_KEYS, ...PHONE_KEYS, 'phoneNumber'] as const
const MSTEAMS_WRITTEN = [...ALERT_CHANNEL_KEYS, ...MSTEAMS_KEYS, 'payload'] as const
const TELEGRAM_WRITTEN = [...ALERT_CHANNEL_KEYS, ...TELEGRAM_KEYS] as const
const INCIDENTIO_WRITTEN = [...ALERT_CHANNEL_KEYS, ...INCIDENTIO_KEYS, 'payload'] as const
const ROOTLY_WRITTEN = [...ALERT_CHANNEL_KEYS, ...ROOTLY_KEYS, 'payload'] as const
const DASHBOARD_WRITTEN = [...DASHBOARD_KEYS, ...DASHBOARD_SET_KEYS] as const
const MAINTENANCE_WINDOW_WRITTEN = [
  ...MAINTENANCE_WINDOW_KEYS, ...MAINTENANCE_WINDOW_SET_KEYS, ...MAINTENANCE_WINDOW_DATE_KEYS,
  ...REPEAT_KEYS, ...REPEAT_DATE_KEYS, ...MAINTENANCE_WINDOW_OBJECT_KEYS,
] as const
const STATUS_PAGE_V3_WRITTEN = [...STATUS_PAGE_V3_KEYS, 'themeColors'] as const
const COMPONENT_WRITTEN = [...COMPONENT_KEYS, ...COMPONENT_CONFIGURATION_KEYS, 'statusPage', 'parent'] as const
const AUTOMATION_RULE_WRITTEN = [
  ...AUTOMATION_RULE_KEYS, ...AUTOMATION_RULE_SET_KEYS, 'coolDownMinutes', 'statusPage', 'components',
] as const

/**
 * The props keys the write-back leaves out on purpose, by reason; each
 * class names the reasons that apply to it. A key in none of them and in no
 * written list fails `_everyPropIsListed`.
 */
/** Names another resource; refused as `references another resource`. */
type ReferenceKey = 'alertChannels' | 'privateLocations'
/** Script or bundle content, which the plan reports with a cause rather than a value. */
type ContentKey = 'code' | 'setupScript' | 'tearDownScript' | 'localSetupScript' | 'localTearDownScript'
/** Reaches the account only through the Playwright code bundle. */
type BundleKey = 'playwrightConfigPath' | 'installCommand' | 'testCommand' | 'pwProjects' | 'pwTags' | 'include'
/** Never sent to the account. */
type LocalOnlyKey = 'testOnly'
/** Reported with the reason `NOT_WRITTEN` or `refusal` gives. */
type NotWrittenKey = 'doubleCheck' | 'runParallel'
/** A group prop applied to its member checks, never a property of the group resource. */
type GroupMemberKey = 'frequency' | 'browserChecks' | 'multiStepChecks'
// Named per class below, writable in principle but not yet (`NOT_WRITTEN`
// says so): `engine` is one object sent as two leaves, `playwrightConfig`
// has credential sections the account blanks to null and is usually
// inherited from the project config.
/** What every check class leaves out. */
type CheckLeftOut = ReferenceKey | LocalOnlyKey | NotWrittenKey
/** Packed into the Telegram channel's template and URL by the construct. */
type TelegramDerivedKey = 'chatId' | 'apiKey' | 'messageThreadId' | 'payload'
/** Sent by the incident.io channel as an authorization header. */
type IncidentioDerivedKey = 'apiKey'
/** Sent by the Rootly channel as a secret header. */
type RootlyDerivedKey = 'secret'
/** A dashboard's stylesheet, a file or content the bundle sends as one string. */
type StylesheetKey = 'customCSS'
/** A status page prop that names other status page resources. */
type StatusPageReferenceKey = 'cards'

/** `true` when every key of `Written` is a key of `T`, `never` otherwise. */
type Within<T, Written extends PropertyKey> = Exclude<Written, keyof T> extends never ? true : never
/** Both directions: every key of `T` is written or in `Left`, and every written key is one `T` has. */
type Exact<T, Written extends PropertyKey, Left extends PropertyKey> = Covers<T, Written | Left> & Within<T, Written>
// A build-time assertion only; nothing reads it. When it fails, the props
// type named at the failing position gained or lost a key: add it to the
// class's written list and a rule, or to the reasons above.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _everyPropIsListed: [
  Exact<CheckProps, typeof CHECK_WRITTEN[number], CheckLeftOut>,
  Exact<
    RuntimeCheckProps,
    typeof CHECK_WRITTEN[number] | typeof RUNTIME_CHECK_KEYS[number] | typeof INTENT_KEYS[number],
    CheckLeftOut
  >,
  Exact<MonitorProps, typeof CHECK_WRITTEN[number], CheckLeftOut>,
  Exact<ApiCheckProps, typeof API_WRITTEN[number], CheckLeftOut | ContentKey>,
  Exact<BrowserCheckProps, typeof BROWSER_WRITTEN[number], CheckLeftOut | ContentKey | 'playwrightConfig'>,
  Exact<MultiStepCheckProps, typeof MULTI_STEP_WRITTEN[number], CheckLeftOut | ContentKey | 'playwrightConfig'>,
  Exact<PlaywrightCheckProps, typeof PLAYWRIGHT_WRITTEN[number], CheckLeftOut | BundleKey | 'engine'>,
  Exact<UrlMonitorProps, typeof SHOULD_FAIL_MONITOR_WRITTEN[number], CheckLeftOut>,
  Exact<TcpMonitorProps, typeof SHOULD_FAIL_MONITOR_WRITTEN[number], CheckLeftOut>,
  Exact<DnsMonitorProps, typeof INTENT_MONITOR_WRITTEN[number], CheckLeftOut>,
  Exact<GrpcMonitorProps, typeof INTENT_MONITOR_WRITTEN[number], CheckLeftOut>,
  Exact<SslMonitorProps, typeof MONITOR_WRITTEN[number], CheckLeftOut>,
  Exact<TracerouteMonitorProps, typeof MONITOR_WRITTEN[number], CheckLeftOut>,
  Exact<IcmpMonitorProps, typeof ICMP_WRITTEN[number], CheckLeftOut>,
  Exact<HeartbeatMonitorProps, typeof HEARTBEAT_WRITTEN[number], CheckLeftOut>,
  Exact<CheckGroupV1Props, typeof GROUP_WRITTEN[number], CheckLeftOut | ContentKey | GroupMemberKey>,
  Exact<CheckGroupV2Props, typeof GROUP_WRITTEN[number], CheckLeftOut | ContentKey | GroupMemberKey>,
  Covers<ApiCheckDefaultConfig, typeof API_DEFAULT_KEYS[number] | 'assertions'>,
  Covers<IncidentTrigger, typeof INCIDENT_TRIGGER_KEYS[number] | 'service'>,
] = [true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true]
// The same for the other resource types.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
const _everyResourcePropIsListed: [
  Exact<AlertChannelProps, typeof ALERT_CHANNEL_KEYS[number], never>,
  Exact<EmailAlertChannelProps, typeof EMAIL_WRITTEN[number], never>,
  Exact<SlackAlertChannelProps, typeof SLACK_WRITTEN[number], never>,
  Exact<SlackAppAlertChannelProps, typeof SLACK_APP_WRITTEN[number], never>,
  Exact<WebhookAlertChannelProps, typeof WEBHOOK_WRITTEN[number], never>,
  Exact<OpsgenieAlertChannelProps, typeof OPSGENIE_WRITTEN[number], never>,
  Exact<PagerdutyAlertChannelProps, typeof PAGERDUTY_WRITTEN[number], never>,
  Exact<SmsAlertChannelProps, typeof PHONE_WRITTEN[number], never>,
  Exact<PhoneCallAlertChannelProps, typeof PHONE_WRITTEN[number], never>,
  Exact<MSTeamsAlertChannelProps, typeof MSTEAMS_WRITTEN[number], never>,
  Exact<TelegramAlertChannelProps, typeof TELEGRAM_WRITTEN[number], TelegramDerivedKey>,
  Exact<IncidentioAlertChannelProps, typeof INCIDENTIO_WRITTEN[number], IncidentioDerivedKey>,
  Exact<RootlyAlertChannelProps, typeof ROOTLY_WRITTEN[number], RootlyDerivedKey>,
  Exact<PrivateLocationProps, typeof PRIVATE_LOCATION_KEYS[number], never>,
  Exact<DashboardProps, typeof DASHBOARD_WRITTEN[number], StylesheetKey>,
  Exact<MaintenanceWindowProps, typeof MAINTENANCE_WINDOW_WRITTEN[number], never>,
  Covers<
    MaintenanceWindowStatusPageVisibility,
    | typeof STATUS_PAGE_VISIBILITY_KEYS[number] | 'notifyBefore'
    | 'statusPages' | 'services' | 'componentConfigs' | 'affectAllServices'
  >,
  Exact<StatusPageProps, typeof STATUS_PAGE_KEYS[number], StatusPageReferenceKey>,
  Exact<StatusPageV3Props, typeof STATUS_PAGE_V3_WRITTEN[number], never>,
  Covers<StatusPageV3ThemeColors, typeof THEMES[number]>,
  Covers<StatusPageV3ThemeColorGroup, typeof THEME_COLOR_KEYS[number]>,
  Exact<StatusPageServiceProps, typeof STATUS_PAGE_SERVICE_KEYS[number], never>,
  // The union's keys are the ones both members share; each member is held on its own.
  Exact<StatusPageV3ComponentProps, typeof COMPONENT_WRITTEN[number], StatusPageReferenceKey>,
  Exact<StatusPageV3ServiceComponentProps, typeof COMPONENT_WRITTEN[number], StatusPageReferenceKey>,
  Exact<StatusPageV3GroupComponentProps, typeof COMPONENT_WRITTEN[number], StatusPageReferenceKey>,
  Exact<StatusPageV3AutomationRuleProps, typeof AUTOMATION_RULE_WRITTEN[number], StatusPageReferenceKey>,
] = [
  true, true, true, true, true, true, true, true, true, true, true, true,
  true, true, true, true, true, true, true, true, true, true, true, true,
  true, true,
]

/**
 * The properties this module writes, per construct class: the ones whose
 * import-format spelling and construct spelling are both literals with the
 * same shape, and the ones the construct spells with a helper this module
 * can render (`frequency`, `retryStrategy`, `alertEscalationPolicy`, the
 * `assertions` of a request), and the SSL request whose wire keys map onto
 * the construct's (`SSL_REQUEST_RULES`). A rule may likewise map a wire
 * pointer onto a prop spelled or nested differently in the construct (an
 * alert channel's `config/<key>` onto its flat prop, a component's
 * `configuration/<key>`, `coolDownWindowMinutes` onto `coolDownMinutes`),
 * and a `refusing` rule names the reason for a leaf the construct fixes or
 * derives. A reference to one other resource (a check's `group`, a
 * component's `statusPage`) is written through the import's codegen
 * (`ReferenceHelper`), and so are a rule's `components` and what a
 * maintenance window's status page visibility links. Anything else —
 * alert channel and private location relations, scripts, a request key the
 * construct does not take — is left to the user.
 *
 * Keyed by the exact class, not by `instanceof`: a class this table does not
 * name gets nothing rather than a base class's rules, so a construct that
 * omits one of them (`PlaywrightCheck` takes no `retryStrategy`, as its
 * codegen's omitted props say) can never be handed it. The spec checks that every
 * construct class `checkly/constructs` exports is listed here or excluded
 * on purpose, and that the omitted props are absent.
 */
/** A construct class, as a map key. */
export type ConstructClass = abstract new (...args: any[]) => Construct

export const RULES_BY_CLASS: ReadonlyMap<ConstructClass, readonly Rule[]> = new Map<ConstructClass, readonly Rule[]>([
  [ApiCheck, [
    ...CHECK_RULES, ...SHOULD_FAIL_RULES, ...RUNTIME_CHECK_RULES, ...INTENT_RULES, ...RESPONSE_TIME_RULES,
    ...under('request', API_REQUEST_KEYS), assertions('AssertionBuilder', 'request'),
  ]],
  [BrowserCheck, [
    ...CHECK_RULES, ...RUNTIME_CHECK_RULES, ...INTENT_RULES, ...BROWSER_KEYS.map(key => identity(key)),
  ]],
  [MultiStepCheck, [
    ...CHECK_RULES, ...RUNTIME_CHECK_RULES, ...INTENT_RULES, ...MULTI_STEP_KEYS.map(key => identity(key)),
  ]],
  [PlaywrightCheck, [
    ...omitting(CHECK_RULES, PLAYWRIGHT_CHECK_OMITTED_PROPS), ...RUNTIME_CHECK_RULES, ...INTENT_RULES,
  ]],
  [UrlMonitor, [
    ...CHECK_RULES, ...SHOULD_FAIL_RULES, ...INTENT_RULES, ...RESPONSE_TIME_RULES,
    ...under('request', URL_REQUEST_KEYS), assertions('UrlAssertionBuilder', 'request'),
  ]],
  [TcpMonitor, [
    ...CHECK_RULES, ...SHOULD_FAIL_RULES, ...INTENT_RULES, ...RESPONSE_TIME_RULES,
    ...under('request', TCP_REQUEST_KEYS), assertions('TcpAssertionBuilder', 'request'),
  ]],
  [DnsMonitor, [
    ...CHECK_RULES, ...INTENT_RULES, ...RESPONSE_TIME_RULES, ...DNS_REQUEST_RULES, assertions('DnsAssertionBuilder', 'request'),
  ]],
  [GrpcMonitor, [
    ...CHECK_RULES, ...INTENT_RULES, ...RESPONSE_TIME_RULES, ...under('request', GRPC_REQUEST_KEYS),
    ...under(['request', 'grpcConfig'], GRPC_CONFIG_KEYS), assertions('GrpcAssertionBuilder', 'request'),
  ]],
  [SslMonitor, [...CHECK_RULES, ...RESPONSE_TIME_RULES, ...SSL_REQUEST_RULES, assertions('SslAssertionBuilder', 'request')]],
  [TracerouteMonitor, [
    ...CHECK_RULES, ...RESPONSE_TIME_RULES, ...under('request', TRACEROUTE_REQUEST_KEYS),
    assertions('TracerouteAssertionBuilder', 'request'),
  ]],
  [IcmpMonitor, [
    ...CHECK_RULES, ...INTENT_RULES, ...PACKET_LOSS_KEYS.map(key => identity(key)),
    ...under('request', ICMP_REQUEST_KEYS), assertions('IcmpAssertionBuilder', 'request'),
  ]],
  [HeartbeatMonitor, [
    ...CHECK_RULES,
    ...HEARTBEAT_KEYS.map(key => ({ pointer: ['heartbeat', key], target: [key], group: key.startsWith('period') ? 'period' : 'grace' })),
  ]],
  [CheckGroupV1, [...GROUP_RULES, ...alertRules('group')]],
  [CheckGroupV2, [...GROUP_RULES, ...alertRules('group-v2')]],
  [EmailAlertChannel, [...ALERT_CHANNEL_RULES, ...config(EMAIL_KEYS)]],
  [SlackAlertChannel, [...ALERT_CHANNEL_RULES, ...config(SLACK_KEYS)]],
  [SlackAppAlertChannel, [...ALERT_CHANNEL_RULES, ...config(SLACK_APP_KEYS)]],
  [WebhookAlertChannel, [...ALERT_CHANNEL_RULES, ...config(WEBHOOK_KEYS)]],
  [OpsgenieAlertChannel, [...ALERT_CHANNEL_RULES, ...config(OPSGENIE_KEYS)]],
  [PagerdutyAlertChannel, [...ALERT_CHANNEL_RULES, ...config(PAGERDUTY_KEYS)]],
  [SmsAlertChannel, [...ALERT_CHANNEL_RULES, ...PHONE_RULES]],
  [PhoneCallAlertChannel, [...ALERT_CHANNEL_RULES, ...PHONE_RULES]],
  [MSTeamsAlertChannel, [...ALERT_CHANNEL_RULES, ...MSTEAMS_RULES]],
  [TelegramAlertChannel, [...ALERT_CHANNEL_RULES, ...TELEGRAM_RULES]],
  [IncidentioAlertChannel, [...ALERT_CHANNEL_RULES, ...INCIDENTIO_RULES]],
  [RootlyAlertChannel, [...ALERT_CHANNEL_RULES, ...ROOTLY_RULES]],
  [PrivateLocation, PRIVATE_LOCATION_KEYS.map(key => identity(key))],
  [Dashboard, DASHBOARD_RULES],
  [MaintenanceWindow, MAINTENANCE_WINDOW_RULES],
  [StatusPage, STATUS_PAGE_RULES],
  [StatusPageV3, STATUS_PAGE_V3_RULES],
  [StatusPageService, STATUS_PAGE_SERVICE_KEYS.map(key => identity(key))],
  [StatusPageV3Component, COMPONENT_RULES],
  [StatusPageV3AutomationRule, AUTOMATION_RULE_RULES],
])

/** The top-level props keys each class's rules write, as the build-time assertion above knows them; the spec holds `RULES_BY_CLASS` to it. */
export const WRITTEN_BY_CLASS: ReadonlyMap<ConstructClass, readonly string[]> =
  new Map<ConstructClass, readonly string[]>([
    [ApiCheck, API_WRITTEN], [BrowserCheck, BROWSER_WRITTEN], [MultiStepCheck, MULTI_STEP_WRITTEN],
    [PlaywrightCheck, PLAYWRIGHT_WRITTEN],
    [UrlMonitor, SHOULD_FAIL_MONITOR_WRITTEN], [TcpMonitor, SHOULD_FAIL_MONITOR_WRITTEN],
    [DnsMonitor, INTENT_MONITOR_WRITTEN], [GrpcMonitor, INTENT_MONITOR_WRITTEN],
    [SslMonitor, MONITOR_WRITTEN], [TracerouteMonitor, MONITOR_WRITTEN],
    [IcmpMonitor, ICMP_WRITTEN],
    [HeartbeatMonitor, HEARTBEAT_WRITTEN], [CheckGroupV1, GROUP_WRITTEN], [CheckGroupV2, GROUP_WRITTEN],
    [EmailAlertChannel, EMAIL_WRITTEN], [SlackAlertChannel, SLACK_WRITTEN], [SlackAppAlertChannel, SLACK_APP_WRITTEN],
    [WebhookAlertChannel, WEBHOOK_WRITTEN], [OpsgenieAlertChannel, OPSGENIE_WRITTEN],
    [PagerdutyAlertChannel, PAGERDUTY_WRITTEN], [SmsAlertChannel, PHONE_WRITTEN],
    [PhoneCallAlertChannel, PHONE_WRITTEN],
    [MSTeamsAlertChannel, MSTEAMS_WRITTEN], [TelegramAlertChannel, TELEGRAM_WRITTEN],
    [IncidentioAlertChannel, INCIDENTIO_WRITTEN], [RootlyAlertChannel, ROOTLY_WRITTEN],
    [PrivateLocation, PRIVATE_LOCATION_KEYS], [Dashboard, DASHBOARD_WRITTEN],
    [MaintenanceWindow, MAINTENANCE_WINDOW_WRITTEN], [StatusPage, STATUS_PAGE_KEYS],
    [StatusPageV3, STATUS_PAGE_V3_WRITTEN], [StatusPageService, STATUS_PAGE_SERVICE_KEYS],
    [StatusPageV3Component, COMPONENT_WRITTEN], [StatusPageV3AutomationRule, AUTOMATION_RULE_WRITTEN],
  ])

/**
 * Paths that name other resources or a relation rather than a value of this
 * one, and that this tool does not write: relations a deploy keeps or
 * attaches by other means. A refused reference is reported under the
 * property path, dotted. The references a rule writes (`ReferenceHelper`)
 * are not here.
 */
const REFERENCE_PROPERTIES: ReadonlySet<string> = new Set([
  'alertChannels', 'privateLocations', 'alertChannelSubscriptions', 'privateLocationAssignments',
])

/** Properties a remote change to is reported rather than written, with the reason. */
const NOT_WRITTEN: ReadonlyMap<string, string> = new Map([
  // Dropped again at the end of `planWriteBack` for a resource whose retry
  // strategy was written: the advice would be wrong there.
  ['doubleCheck', 'replaced by retryStrategy; set the retry strategy in the code by hand'],
  ['runParallel', 'not a property this tool can update'],
  ['playwrightConfig', 'this tool does not update the Playwright config yet; set it in checkly.config.ts or on the check by hand'],
  ['engine', 'this tool does not update the engine yet; set it by hand'],
  ['engineVersion', 'this tool does not update the engine yet; set it by hand'],
])

/** Whether a reported value is one of the API's stand-ins (`{ $hash }`, `{ $masked }`, `{ $json }`, `{ $ref }`) or holds one. */
function withheld (value: unknown): boolean {
  if (Array.isArray(value)) {
    return value.some(withheld)
  }
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value as object)
    if (keys.some(key => key === '$hash' || key === '$masked' || key === '$json' || key === '$ref')) {
      return true
    }
    return Object.values(value as object).some(withheld)
  }
  return false
}

const startsWith = (segments: readonly string[], prefix: readonly string[]): boolean =>
  prefix.length <= segments.length && prefix.every((segment, i) => segments[i] === segment)

/**
 * The account-side value a change reports, if it reports one: `after` is the
 * current value and `before` the one at the last deploy, read from `remote`
 * when both sides moved. A missing key means the element is absent on that
 * side.
 */
function reported (change: DiffChange, side: 'before' | 'after'): { present: boolean, value: unknown } {
  const holder = change.origin === 'both' ? change.remote : change
  return { present: holder !== undefined && side in holder, value: holder?.[side] }
}

/**
 * Whether the change's own report of the account value agrees with what
 * `before` holds at the write path — the one guard on the assumption that
 * `before` is the live resource. A set element is checked by membership:
 * an element the change says is there must be in the list, one it says is
 * gone must not be. A withheld value cannot be compared and passes.
 */
function agrees (
  change: DiffChange, rule: Rule, remaining: readonly string[], raw: unknown, ids: PhysicalIds,
): boolean {
  const current = reported(change, 'after')
  if (rule.keyed !== undefined) {
    return agreesKeyed(change, rule.keyed, remaining, raw, ids)
  }
  if (rule.helper?.kind === 'reference' && rule.helper.type !== undefined) {
    const held = nodeAt(raw, remaining)
    // A reference Checkly no longer holds is reported as null or absent.
    if (!current.present || current.value === null) {
      return held === null || held === undefined
    }
    return sameReference(current.value, held, rule.helper.type, ids)
  }
  if (rule.set && remaining.length > 0) {
    if (!Array.isArray(raw)) {
      return false
    }
    const previous = reported(change, 'before')
    const holds = (value: unknown) => raw.some(element => isDeepStrictEqual(element, value))
    const added = !current.present || withheld(current.value) || holds(current.value)
    const removed = !previous.present || withheld(previous.value) || !holds(previous.value)
    return added && removed
  }
  // A path into a list that is not an index names an element by key, which
  // only a set does; nothing can be checked against it.
  if (remaining.length > 0 && Array.isArray(raw) && !/^\d+$/.test(remaining[0])) {
    return false
  }
  if (!current.present) {
    // A leaf the account no longer holds is either gone, or — when it was a
    // scalar or null — became a subtree whose leaves the sibling changes
    // report (a retry strategy where there was null, a policy that gained
    // its reminders). An object that is gone is gone.
    const held = nodeAt(raw, remaining)
    const previous = reported(change, 'before').value
    const wasLeaf = previous === null || typeof previous !== 'object'
    return held === undefined || (wasLeaf && held !== null && typeof held === 'object')
  }
  const held = nodeAt(raw, remaining)
  // The import format leaves out an optional key the account cleared
  // (`omittedAsCleared`), which the change reports as null: at the rule's
  // own leaf that is the same absence, and the writer then refuses it as a
  // value Checkly does not hold. Below the leaf the parent would be written
  // without the key, so the disagreement stands.
  const cleared = remaining.length === 0 && held === undefined && current.value === null
  return withheld(current.value) || cleared || isDeepStrictEqual(held, current.value)
}

/**
 * Whether a change at or below a keyed set agrees with what `raw`, the set
 * as `before` holds it, holds there. The backend keys an element by the
 * shortest prefix (six characters or more) of the base64url SHA-256 of its
 * identity reference in canonical JSON, `{ "$ref": logicalId }` for a
 * resource the project maps and `{ "$id": "<physical id>" }` otherwise. The
 * element a key names is found by recomputing that digest for each held
 * element under every spelling its id could have had, so a change to one
 * member (`targetImpact`), which does not carry the reference, is still
 * checked against its own element; a nested set is checked the same way
 * inside it. A key that names more than one held element disagrees, as
 * does one that names none unless Checkly says the element is gone, and an
 * element Checkly says is gone that `raw` still holds.
 */
function agreesKeyed (
  change: DiffChange, set: KeyedSet, remaining: readonly string[], raw: unknown, ids: PhysicalIds,
): boolean {
  const current = reported(change, 'after')
  if (remaining.length === 0) {
    // The whole list is reported only as empty; a list with elements is
    // reported element by element, and the list leaf goes absent.
    return current.present ? isDeepStrictEqual(raw ?? [], current.value) : Array.isArray(raw)
  }
  if (raw !== undefined && raw !== null && !Array.isArray(raw)) {
    return false
  }
  const [key, member, ...rest] = remaining
  const identityOf = (element: unknown) => set.by === undefined ? element : nodeAt(element, [set.by])
  const matches = (raw ?? []).filter(element => setIdentities(identityOf(element), set.type, ids)
    .some(digest => digest.startsWith(key)))
  if (matches.length > 1) {
    return false
  }
  const [element] = matches as unknown[]
  if (element === undefined) {
    // An element gone from the set, member by member.
    return !current.present
  }
  if (member === undefined) {
    // The element whole: a reference, for a set of bare references.
    return current.present && set.by === undefined && sameReference(current.value, element, set.type, ids)
  }
  const nested = set.nested?.[member]
  if (nested !== undefined) {
    return agreesKeyed(change, nested, rest, nodeAt(element, [member]), ids)
  }
  if (rest.length > 0 || !current.present) {
    return false
  }
  const held = nodeAt(element, [member])
  return member === set.by ? sameReference(current.value, held, set.type, ids) : isDeepStrictEqual(held, current.value)
}

/**
 * The digests the backend could have keyed a set element by whose identity
 * is the resource with physical id `physicalId`: under its `$id`, and under
 * the `$ref` of every logical id the plan or the project knows it by.
 */
function setIdentities (physicalId: unknown, type: string, ids: PhysicalIds): string[] {
  if (physicalId === null || physicalId === undefined) {
    return []
  }
  const id = (value: unknown) => NUMERIC_ID_TYPES.has(type) ? Number(value) : String(value)
  const identities: ({ $ref: string } | { $id: string })[] = [{ $id: String(physicalId) }]
  const prefix = idKey(type, '')
  for (const [key, other] of ids) {
    if (key.startsWith(prefix) && id(other) === id(physicalId)) {
      identities.push({ $ref: key.slice(prefix.length) })
    }
  }
  return identities.map(setIdentityDigest)
}

/**
 * The digest the backend keys a set element by, before shortening it to a
 * key: the base64url SHA-256 of the element's identity in canonical JSON
 * (RFC 8785). Only the identity references the write-back compares are
 * passed here, one-member objects of a string, whose `JSON.stringify` is
 * their canonical JSON.
 */
export function setIdentityDigest (identity: { $ref: string } | { $id: string }): string {
  return createHash('sha256').update(JSON.stringify(identity)).digest('base64url')
}

/**
 * Whether a reported reference names the resource whose physical id `held`
 * is: `{ $id }` carries the id as a string, `{ $ref }` the logical id of a
 * resource of the project, whose physical id the plan's own entry for it
 * carries (no entry, no agreement).
 */
function sameReference (reported: unknown, held: unknown, type: string, ids: PhysicalIds): boolean {
  if (held === null || held === undefined) {
    return false
  }
  const id = (value: unknown) => NUMERIC_ID_TYPES.has(type) ? Number(value) : String(value)
  if (reported !== null && typeof reported === 'object' && !Array.isArray(reported)) {
    const { $id, $ref } = reported as { $id?: unknown, $ref?: unknown }
    if (typeof $id === 'string' || typeof $id === 'number') {
      return id($id) === id(held)
    }
    if (typeof $ref === 'string') {
      const physicalId = ids.get(idKey(type, $ref))
      return physicalId !== undefined && id(physicalId) === id(held)
    }
    return false
  }
  return isDeepStrictEqual(reported, held)
}

interface Candidate {
  /** The rule of the target: never a companion. */
  rule: Rule
  /** Every remote change that named this target (more than one for a set, or through a companion), with the rule that matched it. */
  changes: { change: DiffChange, rule: Rule }[]
  /** Changes the code made under the same target since the last deploy, which `before` cannot hold. */
  local: DiffChange[]
}

/** A reason a change cannot be written, or undefined when it may be. */
function refusal (change: DiffChange, segments: readonly string[]): string | undefined {
  if (change.cause !== undefined) {
    return `${change.cause}: content, not a property`
  }
  if (change.secret === true) {
    return 'a secret changed; Checkly does not return its value'
  }
  if (REFERENCE_PROPERTIES.has(segments[0])) {
    return 'references another resource'
  }
  const notWritten = NOT_WRITTEN.get(segments[0])
  if (notWritten !== undefined) {
    return notWritten
  }
  return undefined
}

/**
 * The property a refused change is reported under: a reference dotted,
 * anything else as the path Checkly reports.
 */
function refusedProperty (change: DiffChange, segments: readonly string[]): string {
  return REFERENCE_PROPERTIES.has(segments[0]) ? segments.join('.') : change.path
}

/** The segments of a change's path, or undefined when it is not a property path. */
function segmentsOf (change: DiffChange): string[] | undefined {
  try {
    return pointerSegments(change.path)
  } catch {
    return undefined
  }
}

/** A check's incident trigger, whose service is a reference. */
const TRIGGER = 'triggerIncident'

/**
 * Why the remote changes to a check's incident trigger cannot be written
 * leaf by leaf, if they cannot. Checkly reports the trigger one leaf at a
 * time, so a trigger it added holds every leaf with no previous value and a
 * trigger it removed every leaf with no current one; writing either would
 * mean adding or removing the whole object, with a status page service
 * reference this tool cannot spell. A backend that predates the trigger's
 * settings reports it as one boolean, which holds nothing to write.
 */
function wholeTriggerRefusal (entry: WriteBackEntry): string | undefined {
  const changes: { change: DiffChange, segments: string[] }[] = []
  for (const change of entry.changes ?? []) {
    if (change.origin !== 'remote' && change.origin !== 'both') {
      continue
    }
    const segments = segmentsOf(change)
    if (segments?.[0] === TRIGGER) {
      changes.push({ change, segments })
    }
  }
  if (changes.length === 0) {
    return undefined
  }
  const held = nodeAt(entry.before, [TRIGGER])
  const isObject = held !== null && typeof held === 'object' && !Array.isArray(held)
  const legacyRoot = changes.some(({ change, segments }) => segments.length === 1 && !isNullRoot(change))
  const leaves = changes.filter(({ segments }) => segments.length > 1).map(({ change }) => change)
  if (legacyRoot || leaves.length === 0 || (held !== undefined && held !== null && !isObject)) {
    return 'Checkly did not report the incident trigger\'s settings; edit it by hand'
  }
  // A trigger Checkly no longer holds is gone, whatever the code changed in it.
  if (!isObject && leaves.every(change => !reported(change, 'after').present)) {
    return 'the incident trigger was removed in Checkly; remove triggerIncident from the code by hand'
  }
  // A trigger is added as a whole only when Checkly alone added it. When the
  // code added one too (origin 'both'), each leaf goes through the handling
  // of a change both sides made.
  if (isObject && leaves.every(change => change.origin === 'remote' && !reported(change, 'before').present)) {
    return 'the incident trigger was added in Checkly and needs a status page service; add it by hand'
  }
  return undefined
}

/**
 * Whether a change at the trigger's root reports nothing but null or absence
 * on the account side: the trigger going from none to an object or back,
 * whose leaves the sibling changes carry. Any other root value is the legacy
 * boolean.
 */
function isNullRoot (change: DiffChange): boolean {
  return (['before', 'after'] as const).every(side => {
    const { present, value } = reported(change, side)
    return !present || value === null
  })
}

/** What one construct's write-back is planned from. */
export interface WriteBackEntry {
  type: string
  logicalId: string
  /** The resource as Checkly holds it now, in the import format, credentials blanked. */
  before?: unknown
  /** The redaction table applied to `before`. */
  redactions?: readonly DiffRedaction[]
  /** What moved since the last deploy; only the remote side is written. */
  changes?: readonly DiffChange[]
}

/**
 * What a write-back with no project behind it (`patchConstructOptions`)
 * knows of the construct: the top-level keys its options spell. It has no
 * physical ids and no other construct to name, so it writes no reference.
 */
export interface WithoutProject {
  spells: (key: string) => boolean
}

/**
 * The reason a reference is refused without a project: whether the code's
 * reference names the resource Checkly holds, and how to spell one that
 * does, depends on the project's other constructs.
 */
const REFERENCE_WITHOUT_PROJECT = 'references another resource, which this tool cannot write without the project; edit it by hand'

/**
 * Where a skip of planning falls: the step (0 for the changes, 1 for the
 * values of the candidates, 2 for the groups) and, for a value, the
 * candidate's index.
 */
type PlanningStep = readonly [step: number, candidate: number]

/**
 * The skips of a write-back, reported in the order the planning meets
 * them: every entry's planning skips first, in the order of the entries,
 * then those of writing the files. A skip found while writing a file that
 * belongs to the planning of a value (a credential the code holds nothing
 * for) is reported where that value's planning skip would be.
 */
class SkipLog {
  readonly #entries: { skip: WriteBackSkip, key: number[] }[] = []
  /** Set once planning is over and the files are written: a skip from then on comes after every planning skip. */
  writing = false

  add (skip: WriteBackSkip, key: readonly number[]): void {
    this.#entries.push({ skip, key: [...key, this.#entries.length] })
  }

  get skips (): WriteBackSkip[] {
    const compare = (a: readonly number[], b: readonly number[]): number => {
      for (let i = 0; i < Math.min(a.length, b.length); i++) {
        if (a[i] !== b[i]) {
          return a[i] - b[i]
        }
      }
      return a.length - b.length
    }
    return [...this.#entries].sort((a, b) => compare(a.key, b.key)).map(entry => entry.skip)
  }
}

class EntryContext {
  /** The step of planning under way (`PlanningStep`). */
  step: PlanningStep = [0, 0]

  /**
   * @param index The entry's position in the plan, which orders its planning skips.
   * @param writeAll Write every property the class's table knows that
   * `before` holds, rather than the ones the entry's changes name. Only
   * without a project (`patchConstructOptions`): a deploy writes what its
   * plan changed.
   * @param withoutProject Set when there is no project to resolve
   * references against.
   */
  constructor (
    readonly entry: WriteBackEntry,
    readonly log: SkipLog,
    readonly index = 0,
    readonly writeAll = false,
    readonly withoutProject?: WithoutProject,
  ) {
    if (writeAll && withoutProject === undefined) {
      throw new Error('writing every property is only planned without a project')
    }
  }

  /** @param options.at The planning step the skip belongs to, when it is found later, while writing. */
  skip (
    reason: string,
    property?: string,
    { kind = 'refused', field, at }: { kind?: WriteBackSkipKind, field?: string, at?: PlanningStep } = {},
  ): void {
    const { type, logicalId } = this.entry
    const skip: WriteBackSkip = {
      type,
      logicalId,
      ...(property === undefined ? {} : { property }),
      ...(field === undefined ? {} : { field }),
      reason,
      kind,
    }
    const step = at ?? (this.log.writing ? undefined : this.step)
    this.log.add(skip, step === undefined ? [1] : [0, this.index, ...step])
  }

  /** A note when every property is written, where the account's state leaves nothing to write; otherwise a refusal. */
  get accountKind (): WriteBackSkipKind {
    return this.writeAll ? 'note' : 'refused'
  }
}

const ruleFor = (rules: readonly Rule[], segments: readonly string[]): Rule | undefined =>
  rules.find(rule => startsWith(segments, rule.pointer))

const primaryOf = (rules: readonly Rule[], rule: Rule): Rule | undefined => rule.companion === undefined
  ? rule
  : rules.find(other => other.companion === undefined && isDeepStrictEqual(other.target, rule.target))

/** Whether a rule writes a reference to another resource (`ReferenceHelper`). */
export const isReference = (rule: Rule): boolean => rule.helper?.kind === 'reference'

/**
 * The top-level key of the resource a path belongs to, a companion's as its
 * primary's (`frequencyOffset` as `frequency`, `doubleCheck` as
 * `retryStrategy`): the key whose rule writes it.
 */
export function fieldOf (rules: readonly Rule[], segments: readonly string[]): string | undefined {
  const rule = ruleFor(rules, segments)
  const primary = rule === undefined ? undefined : primaryOf(rules, rule)
  return (primary ?? rule)?.pointer[0] ?? segments[0]
}

/**
 * The top-level key of the resource a top-level key of it is written
 * through: itself when a rule writes under it, its primary's for a
 * companion (`frequencyOffset` through `frequency`, `doubleCheck` through
 * `retryStrategy`); undefined when no rule writes it.
 */
export function writtenThrough (rules: readonly Rule[], key: string): string | undefined {
  const own = rules.filter(rule => rule.pointer[0] === key)
  if (own.some(rule => rule.companion === undefined)) {
    return key
  }
  for (const rule of own) {
    const primary = primaryOf(rules, rule)
    if (primary !== undefined) {
      return primary.pointer[0]
    }
  }
  return undefined
}

/**
 * Every property of the class's table that `before` holds, as a candidate
 * of its own with no change behind it: what a write of every property
 * starts from. A companion is never one; its primary reads it. Neither is
 * a reference: every property is written only without a project
 * (`WithoutProject`), which writes none. A property Checkly
 * holds no value for (null, or a key it leaves out as cleared:
 * `omittedAsCleared`) is a candidate too, so that a code that sets it is
 * told it cannot be cleared; one the code does not set is dropped once the
 * file is read.
 */
function everyCandidate (context: EntryContext, rules: readonly Rule[]): Candidate[] {
  const { before } = context.entry
  return rules
    .filter(rule => rule.companion === undefined
      && (nodeAt(before, rule.pointer) !== undefined || omittedAsCleared(before, rule.pointer)))
    .filter(rule => !isReference(rule))
    .map(rule => ({ rule, changes: [], local: [] }))
}

/**
 * Whether `before` leaves out the key at a rule's pointer the way the import
 * format leaves out an optional key the account cleared (`serverName`,
 * `nameServer`, `data`, …): absent from an object it does report. Such a
 * key holds null, as `agrees` reads a change to it. A top-level key is not
 * read this way: `before` is the whole resource, and a key it lacks there
 * is one it does not report.
 */
function omittedAsCleared (before: unknown, pointer: readonly string[]): boolean {
  return pointer.length > 1 && nodeAt(before, pointer) === undefined && isRecord(nodeAt(before, pointer.slice(0, -1)))
}

/** The remote changes of an entry grouped by the construct path they write, or the reasons they cannot be. */
function candidates (
  context: EntryContext, rules: readonly Rule[], construct: Construct | undefined, ids: PhysicalIds,
): Candidate[] {
  if (context.writeAll) {
    return withoutProjectCandidates(context, everyCandidate(context, rules), new Set())
  }
  const byPath = new Map<string, Candidate>()
  // Without a project, a reference is refused once however many of its
  // leaves changed (the elements of a keyed set, a window's links).
  const refusedReferences = new Set<string>()
  // Without a project, the top-level objects whose references changed while
  // the code lacks the object: refused as a whole (`withoutProjectCandidates`).
  const touched = new Set<string>()
  // The incident trigger is judged as a whole first: when it cannot be
  // written leaf by leaf, it gets one line rather than one per leaf.
  const triggerReason = wholeTriggerRefusal(context.entry)
  if (triggerReason !== undefined) {
    context.skip(triggerReason, TRIGGER, { field: TRIGGER })
  }
  for (const change of context.entry.changes ?? []) {
    if (change.origin !== 'remote' && change.origin !== 'both') {
      continue
    }
    const segments = segmentsOf(change)
    if (segments?.[0] === TRIGGER
      && (triggerReason !== undefined || (segments.length === 1 && isNullRoot(change)))) {
      continue
    }
    if (segments === undefined) {
      context.skip('not a property path', change.path)
      continue
    }
    const field = fieldOf(rules, segments)
    const reason = refusal(change, segments)
    if (reason !== undefined) {
      context.skip(reason, refusedProperty(change, segments), { kind: change.secret === true ? 'secret' : 'refused', field })
      continue
    }
    const rule = ruleFor(rules, segments)
    // A refusing rule has a reason of its own and may have no primary.
    const refused = rule?.refuse?.(context.entry.before)
    if (refused !== undefined) {
      context.skip(refused, change.path, { field })
      continue
    }
    const primary = rule === undefined ? undefined : primaryOf(rules, rule)
    if (rule === undefined || primary === undefined) {
      // An intent on a class that takes none (a heartbeat, SSL or traceroute
      // monitor, which root cause analysis and repair do not read it for) has
      // nothing in the code to hold it; the deploy clears it.
      context.skip(segments[0] === 'intent' && rule === undefined
        ? 'this construct takes no intent; the deploy clears the one Checkly holds'
        : 'not a property this tool can update', change.path, { field })
      continue
    }
    if (context.withoutProject !== undefined && isReference(primary)) {
      const [top] = primary.target
      if ((top === TRIGGER || top === VISIBILITY) && !context.withoutProject.spells(top)) {
        touched.add(top)
        continue
      }
      // The links of a group are written together, so they are refused together.
      const property = primary.group === undefined ? primary.target.join('.') : top
      if (!refusedReferences.has(property)) {
        refusedReferences.add(property)
        context.skip(REFERENCE_WITHOUT_PROJECT, property, { field })
      }
      continue
    }
    const key = primary.target.join('.')
    const candidate = byPath.get(key) ?? { rule: primary, changes: [], local: [] }
    candidate.changes.push({ change, rule })
    byPath.set(key, candidate)
  }
  // A group written together gets its other members too, with no change of
  // their own to check; those the code already means are dropped again
  // (`visibilityCandidates`).
  for (const rule of rules) {
    const key = rule.target.join('.')
    if (rule.together && !byPath.has(key)
      && [...byPath.values()].some(candidate => candidate.rule.group === rule.group)) {
      byPath.set(key, { rule, changes: [], local: [] })
    }
  }
  // A list is written whole from `before`, which knows nothing of an element
  // the code added and has not deployed; such an edit must not be erased.
  // A property written together with others (`group`) is local when any of
  // them is: an interval written next to a unit the code changed would be a
  // schedule nobody set.
  for (const change of context.entry.changes ?? []) {
    if (change.origin !== 'code') {
      continue
    }
    const segments = segmentsOf(change)
    const rule = segments === undefined ? undefined : ruleFor(rules, segments)
    if (rule === undefined) {
      continue
    }
    for (const candidate of byPath.values()) {
      const sameGroup = rule.group !== undefined && candidate.rule.group === rule.group
      if (candidate.rule === primaryOf(rules, rule) || sameGroup) {
        candidate.local.push(change)
      }
    }
  }
  return withoutProjectCandidates(context, visibilityCandidates(context, [...byPath.values()], construct, ids), touched)
}

/**
 * The candidates a write-back without a project keeps of the objects whose
 * whole `checkly import` writes with references in it: a check's incident
 * trigger (its status page service) and a maintenance window's status page
 * visibility (its links). Their leaves are written into an object the code
 * has; one the code lacks cannot be added without the references, and is
 * refused once rather than leaf by leaf, unless Checkly holds nothing there
 * either (no trigger, a visibility at its defaults). Writing every
 * property, a trigger the code has that Checkly reports as none (null; an
 * absent key reports nothing) is the account's state, reported with
 * `accountKind`: nothing is removed from the code. `touched` names the
 * objects the code lacks whose references alone changed, which are refused
 * the same way. Unchanged with a project.
 */
function withoutProjectCandidates (
  context: EntryContext, candidates: Candidate[], touched: ReadonlySet<string>,
): Candidate[] {
  const { withoutProject } = context
  if (withoutProject === undefined) {
    return candidates
  }
  const under = (key: string) => (candidate: Candidate) => candidate.rule.target[0] === key
  let kept = candidates
  const trigger = nodeAt(context.entry.before, [TRIGGER])
  const triggerInCode = withoutProject.spells(TRIGGER)
  const isObject = isRecord(trigger)
  let triggerSkip: { reason: string, kind: WriteBackSkipKind } | undefined
  if (isObject && !triggerInCode && (kept.some(under(TRIGGER)) || touched.has(TRIGGER))) {
    triggerSkip = {
      reason: 'Checkly holds an incident trigger the code does not have, which needs a status page service; add it by hand',
      kind: 'refused',
    }
  } else if (context.writeAll && triggerInCode && trigger === null) {
    triggerSkip = {
      reason: 'Checkly holds no incident trigger; remove triggerIncident from the code by hand',
      kind: 'note',
    }
  } else if (context.writeAll && triggerInCode && trigger !== null && trigger !== undefined && !isObject) {
    triggerSkip = { reason: 'Checkly did not report the incident trigger\'s settings; edit it by hand', kind: 'note' }
  }
  if (triggerSkip !== undefined) {
    context.skip(triggerSkip.reason, TRIGGER, { field: TRIGGER, kind: triggerSkip.kind })
    kept = kept.filter(candidate => !under(TRIGGER)(candidate))
  }
  if (!withoutProject.spells(VISIBILITY) && (kept.some(under(VISIBILITY)) || touched.has(VISIBILITY))) {
    const held = (nodeAt(context.entry.before, [VISIBILITY]) ?? {}) as MaintenanceWindowStatusPageVisibilityResource
    if (!isDefaultVisibility(held)) {
      context.skip(`the code has no ${VISIBILITY}, and one is written only together with the status page `
        + 'resources it links, which needs the project; add it by hand', VISIBILITY, { field: VISIBILITY })
    }
    kept = kept.filter(candidate => !under(VISIBILITY)(candidate))
  }
  return kept
}

/**
 * The candidates of a maintenance window's status page visibility, once
 * the links it writes are known to be writable: none links a v2 page,
 * which the construct cannot reference, and none links pages without
 * affecting anything on them, which the construct rejects (the codegen's
 * refusals, whose message is the reason, once for the block). A window
 * whose code has no `statusPageVisibility` gets the whole block as one
 * candidate, written only when every reference in it can be: a block
 * without its pages would unlink them on the next deploy.
 */
function visibilityCandidates (
  context: EntryContext, candidates: Candidate[], construct: Construct | undefined, ids: PhysicalIds,
): Candidate[] {
  if (!(construct instanceof MaintenanceWindow)) {
    return candidates
  }
  const under = (candidate: Candidate) => candidate.rule.target[0] === VISIBILITY
  const missing = construct.statusPageVisibility === undefined
  // Code without the block means the defaults; an account at them has
  // nothing to write.
  const held = (nodeAt(context.entry.before, [VISIBILITY]) ?? {}) as MaintenanceWindowStatusPageVisibilityResource
  if (missing && isDefaultVisibility(held)) {
    return candidates.filter(candidate => !under(candidate))
  }
  // A link Checkly changed to what the code already means has nothing to
  // write, and the links beside it are written only for a link that has.
  const links = candidates.filter(candidate => candidate.rule.group === VISIBILITY_LINKS)
  const different = links.filter(candidate =>
    missing || !sameLinks(candidate.rule, construct, context.entry.before, ids))
  const dropped = different.some(candidate => candidate.changes.length > 0)
    ? links.filter(link => !different.includes(link))
    : links
  const found = candidates.filter(candidate => !dropped.includes(candidate))
  const writesLinks = missing ? found.some(under) : found.some(candidate => candidate.rule.group === VISIBILITY_LINKS)
  if (!writesLinks) {
    return found
  }
  const code = (context.entry.changes ?? [])
    .filter(change => change.origin === 'code' && segmentsOf(change)?.[0] === VISIBILITY)
  // The links are written together, so a link the code changed holds them
  // all back; one line names what the code changed.
  const changedLinks = [...new Set(code.flatMap(change => VISIBILITY_LINK_RULES
    .filter(rule => startsWith(segmentsOf(change) ?? [], rule.pointer))
    .map(rule => rule.target.join('.'))))]
  if (!missing && changedLinks.length > 0) {
    context.skip(`your code also changed ${changedLinks.join(', ')} since the last deploy; merge by hand`, VISIBILITY,
      { field: VISIBILITY })
    return found.filter(candidate => candidate.rule.group !== VISIBILITY_LINKS)
  }
  const refusal = linksRefusal(context.entry.before)
  if (refusal !== undefined) {
    context.skip(`${refusal}; edit ${VISIBILITY} by hand`, VISIBILITY, { field: VISIBILITY })
    return found.filter(candidate => missing ? !under(candidate) : candidate.rule.group !== VISIBILITY_LINKS)
  }
  if (!missing) {
    return found
  }
  // Any change the code made under the block, down to removing the whole
  // block it had deployed, is local to the block written in its place.
  const block = found.filter(under)
  return [
    ...found.filter(candidate => !under(candidate)),
    { rule: VISIBILITY_BLOCK_RULE, changes: block.flatMap(candidate => candidate.changes), local: code },
  ]
}

/**
 * Whether a window's code means what Checkly holds for the link member
 * `rule` writes (`linkMeaning`), with the code's references resolved to
 * physical ids.
 */
function sameLinks (rule: Rule, construct: Construct | undefined, before: unknown, ids: PhysicalIds): boolean {
  if (!(construct instanceof MaintenanceWindow)) {
    return false
  }
  const code = construct.statusPageVisibility ?? {}
  const idOf = (type: string, logicalId: string) => String(ids.get(idKey(type, logicalId)))
  const coded: MaintenanceWindowStatusPageVisibilityResource = {
    affectAllServices: code.affectAllServices,
    statusPageIds: code.statusPages?.map(page => idOf('status-page', page.logicalId)),
    serviceIds: code.services?.map(service => idOf('status-page-service', service.logicalId)),
    componentConfigs: code.componentConfigs?.map(config => ({
      statusPageId: idOf('status-page', config.statusPage.logicalId),
      affectAllComponents: config.affectAllComponents,
      components: config.components?.map(({ component, status }) => ({
        componentId: idOf('status-page-component', component.logicalId), status,
      })),
    })),
  }
  const held = (nodeAt(before, [VISIBILITY]) ?? {}) as MaintenanceWindowStatusPageVisibilityResource
  const meaning = linkMeaning(coded)
  const key = rule.target[1] as keyof typeof meaning
  return key in meaning && isDeepStrictEqual(meaning[key], linkMeaning(held)[key])
}

/**
 * A window's links refused for one reason, reported once under
 * `statusPageVisibility`: each is built from the whole visibility, so a
 * reference in it that cannot be written refuses them all.
 */
function sharedRefusals (skipped: readonly SkippedEdit[], edits: readonly ReadyEdit[]) {
  const links = edits.filter(edit => edit.group === VISIBILITY_LINKS)
  const skips = skipped.filter(skip => links.some(link => link.path === skip.path))
  if (skips.length < 2 || skips.some(skip => skip.reason !== skips[0].reason)) {
    return []
  }
  return [{ group: VISIBILITY_LINKS, property: VISIBILITY, skips }]
}

/**
 * Why the status page links Checkly holds for a window cannot be written,
 * if they cannot: the same links `checkly import` refuses, worded for an
 * edit to existing code.
 */
function linksRefusal (before: unknown): string | undefined {
  const visibility = nodeAt(before, [VISIBILITY])
  if (visibility !== null && typeof visibility === 'object'
    && affectsNothing(visibility as MaintenanceWindowStatusPageVisibilityResource)) {
    return 'the window is linked to status pages without affecting any of their services or components, '
      + 'which the code cannot express'
  }
  return undefined
}

/**
 * The positions inside `held` where `blanked` holds something else: the
 * leaves the redaction table blanked, as segment paths relative to `held`
 * (an empty path when `held` itself is one).
 */
function blankedPositions (held: unknown, blanked: unknown, at: string[] = []): string[][] {
  if (isDeepStrictEqual(held, blanked)) {
    return []
  }
  if (Array.isArray(held) && Array.isArray(blanked) && held.length === blanked.length) {
    return held.flatMap((element, index) => blankedPositions(element, blanked[index], [...at, String(index)]))
  }
  if (isRecord(held) && isRecord(blanked)
    && isDeepStrictEqual(Object.keys(held).sort(), Object.keys(blanked).sort())) {
    return Object.keys(held).flatMap(key => blankedPositions(held[key], blanked[key], [...at, key]))
  }
  return [at]
}

const LOCKED_OR_SECRET = 'contains a locked or secret value that Checkly does not return'

/**
 * The value `before` holds at a candidate's path, or the reason it cannot be
 * written: the API withheld it, a change disagrees with it, or it holds a
 * credential the redaction table blanked in a value only a helper can spell.
 * A blanked credential in a literal value is kept: `credentials` names where
 * it is, and what the code holds there is written in its place, verbatim,
 * once the file is read (`keepCredentialsFromFile`).
 */
interface Found {
  value: unknown
  helper?: Rule['helper']
  unless?: string[]
  literalAlternative?: unknown
  credentials?: string[][]
  /**
   * The positions of `credentials` a change above them reports masked: a
   * value Checkly holds there, not the empty one `before` alone cannot tell
   * from it (a basic auth of empty strings).
   */
  reported?: string[][]
}

function valueFor (
  context: EntryContext,
  candidate: Candidate,
  before: unknown,
  blanked: unknown,
  ids: PhysicalIds,
): Found | undefined {
  const { rule } = candidate
  const property = rule.target.join('.')
  const field = rule.pointer[0]
  if (candidate.local.length > 0) {
    context.skip('your code also changed it since the last deploy; merge by hand', property, { field })
    return undefined
  }
  let credentials: string[][] = []
  const reportedCredentials: string[][] = []
  for (const segments of [rule.pointer, ...(rule.reads ?? [])]) {
    const held = nodeAt(before, segments)
    const positions = blankedPositions(held, nodeAt(blanked, segments))
    // Only a literal is written with the code's own credential in it; a
    // value a helper spells, or one respelled for the construct, has no
    // place to put the code's spelling of it.
    const literal = segments === rule.pointer && rule.helper === undefined && rule.reshape === undefined
    if (positions.length > 0 && !literal) {
      context.skip(LOCKED_OR_SECRET, property, { kind: 'secret', field })
      return undefined
    }
    if (segments === rule.pointer) {
      credentials = positions
    }
    if (withheld(held)) {
      context.skip('contains a value Checkly does not return in full', property, { field })
      return undefined
    }
  }
  // Checked against the import format and against the stored row the
  // changes were computed from, which differ where the import format spells
  // the `doubleCheck` retry as a strategy or an intent's constraints as one
  // list; the value written is the import format's.
  const views = [before, asStoredRetryStrategy(before), withStoredIntent(before)]
  for (const { change, rule: own } of candidate.changes) {
    if (change.origin === 'both' && change.remote === undefined) {
      context.skip('Checkly did not report the value it holds', property, { field })
      return undefined
    }
    const remaining = pointerSegments(change.path).slice(own.pointer.length)
    // A change at a credential, or inside one, reports a value `before`
    // cannot hold; a change above it (the list a locked variable is in)
    // reports it masked, which `agrees` accepts.
    if (own === rule && credentials.some(position => startsWith(remaining, position))) {
      context.skip(LOCKED_OR_SECRET, property, { kind: 'secret', field })
      return undefined
    }
    if (!views.some(view => agrees(change, own, remaining, nodeAt(view, own.pointer), ids))) {
      context.skip('Checkly reported two different current values', property, { field })
      return undefined
    }
    if (own === rule) {
      const after = reported(change, 'after').value
      for (const position of credentials) {
        if (startsWith(position, remaining) && isMaskedMarker(nodeAt(after, position.slice(remaining.length)))
          && !reportedCredentials.some(other => isDeepStrictEqual(other, position))) {
          reportedCredentials.push(position)
        }
      }
    }
  }
  const raw = rule.whole ? before : nodeAt(before, rule.pointer)
  const found: Found = {
    value: rule.reshape === undefined ? raw : rule.reshape(raw),
    helper: rule.helper,
    unless: rule.unless,
    ...(credentials.length > 0 ? { credentials } : {}),
    ...(reportedCredentials.length > 0 ? { reported: reportedCredentials } : {}),
  }
  switch (rule.helper?.kind) {
    case 'frequency':
      // A whole-minute schedule stays a number where the code spells it as
      // one; the helper form is for a sub-minute schedule, or a code that
      // uses the helper already.
      found.value = { frequency: raw, frequencyOffset: nodeAt(before, ['frequencyOffset']) }
      found.literalAlternative = typeof raw === 'number' && raw > 0 ? raw : undefined
      break
    case 'alertEscalation': {
      const { policy } = rule.helper
      if (nodeAt(before, ['useGlobalAlertSettings']) === true) {
        if (policy !== 'group-v2') {
          context.skip(GLOBAL_POLICY, property, { kind: context.accountKind, field })
          return undefined
        }
        found.value = 'global'
        break
      }
      if (!hasEscalationPolicy(raw)) {
        // A group can have no policy of its own while its checks keep
        // theirs, which the construct spells by having none.
        context.skip(policy === 'check'
          ? 'Checkly did not report an alert policy'
          : 'the group has no alert policy of its own; remove alertEscalationPolicy from the code by hand',
        property, { kind: context.accountKind, field })
        return undefined
      }
      break
    }
    case 'reference':
      // Nothing is ever removed from the code.
      if (raw === null || raw === undefined) {
        context.skip(rule.helper.missing
          ?? `the ${rule.helper.noun} was removed in Checkly; remove ${property} from the code by hand`, property,
        { field })
        return undefined
      }
      break
    default:
      break
  }
  return found
}

/**
 * A reference edit before its construct's source is read: the codegen
 * context it is built on depends on where the construct sits in its file
 * (`WriteBackReferences.forConstruct`).
 */
interface PendingReference {
  path: string[]
  value: unknown
  build: ReferenceBuilder['build']
}

/** The edit for a found value: a literal one, or the helper one the rule asks for. */
function editFor (path: string[], found: Found): SourceEdit | PendingReference {
  const { value, helper, unless, literalAlternative } = found
  if (helper === undefined) {
    return { path, value }
  }
  switch (helper.kind) {
    case 'reference':
      return { path, value, build: helper.build }
    case 'assertions':
      return { path, value, helper: 'assertions', builder: helper.builder, unless, literalAlternative }
    default:
      return { path, value, helper: helper.kind, unless, literalAlternative }
  }
}

/** What the file step and the report need to know of a planned edit. */
interface EditMeta {
  replacesLocalEdit: boolean
  group?: string
  /** A list the API reports per element, whose order means nothing (`Rule.set`). */
  set?: boolean
  /** The resource's top-level key the edit writes (`fieldOf`). */
  field: string
  /** Where the value holds a credential the code's own spelling of it is written in place of. */
  credentials?: string[][]
  /** The credentials a change reports Checkly as holding (masked), which the code must hold too (`Found.reported`). */
  reported?: string[][]
  /** The index of the edit's candidate in planning, which places a skip of it found later (`PlanningStep`). */
  rank: number
}

/** An edit planned for one construct, a reference not built yet. */
export type PlannedEdit = (SourceEdit | PendingReference) & EditMeta

/** A planned edit with its reference, if any, ready to build (`resolveReferences`). */
type ReadyEdit = SourceEdit & EditMeta

/** One construct's planned edits. */
interface PlannedEdits {
  edits: PlannedEdit[]
  /**
   * The groups a member of which was refused before rendering, with all
   * their members in order, for the members still to be rendered to learn
   * whether they are left at their default.
   */
  refused: ReadonlyMap<string, string[]>
}

interface FileWork extends PlannedEdits {
  /** The names `checkly/constructs` exports for the construct's class. */
  names: ReadonlySet<string>
  context: EntryContext
}

/**
 * The edits for one construct: the remote changes (or, writing every
 * property, the properties) the class's table covers, each with the value
 * it writes, and the reasons for the rest on `context`. Undefined when
 * nothing about the resource can be planned (no `before`, no redaction
 * table), with the reason skipped.
 */
function planEdits (
  context: EntryContext, rules: readonly Rule[], construct: Construct | undefined, ids: PhysicalIds,
): PlannedEdits | undefined {
  const { before, redactions } = context.entry
  if (before === undefined) {
    context.skip('Checkly did not report its current state')
    return undefined
  }
  let blanked: unknown
  try {
    blanked = blankRedacted(before, redactions)
  } catch (err) {
    if (err instanceof UnshapeableError) {
      context.skip('Checkly did not report which of its values are secret')
      return undefined
    }
    throw err
  }
  context.step = [0, 0]
  const found = candidates(context, rules, construct, ids).map((candidate, index) => {
    context.step = [1, index]
    return { candidate, rank: index, found: valueFor(context, candidate, before, blanked, ids) }
  })
  context.step = [2, 0]
  // A member of a group refused here takes the rest of its group with it,
  // as one the splicer refuses does later. A member that may be left at its
  // default (`together`) is only known to be after rendering, so the
  // splicer drops it instead.
  const membersOf = (group: string) => found.filter(entry => entry.candidate.rule.group === group)
    .map(entry => entry.candidate.rule.target.join('.'))
  const refused = new Map(found.filter(entry => entry.found === undefined)
    .map(entry => entry.candidate.rule.group)
    .filter((group): group is string => group !== undefined)
    .map(group => [group, membersOf(group)]))
  const edits: PlannedEdit[] = []
  for (const { candidate, rank, found: value } of found) {
    const { group, target, together, pointer } = candidate.rule
    if (value === undefined) {
      continue
    }
    if (group !== undefined && refused.has(group) && !together) {
      const others = membersOf(group).filter(member => member !== target.join('.'))
      context.skip(`written together with ${others.join(', ')}`, target.join('.'), { field: pointer[0] })
      continue
    }
    edits.push({
      ...editFor(target, value),
      replacesLocalEdit: candidate.changes.some(({ change }) => change.origin === 'both'),
      group,
      ...(candidate.rule.set === true ? { set: true } : {}),
      field: pointer[0],
      rank,
      ...(value.credentials === undefined ? {} : { credentials: value.credentials }),
      ...(value.reported === undefined ? {} : { reported: value.reported }),
    })
  }
  return { edits, refused }
}

/** Whether a node is the literal `null`. */
const isNullLiteral = (node: Node): boolean => node.type === 'Literal' && node.value === null

/** The string a key-value element's `key` spells in the code, if it is a plain literal. */
function keyLiteral (node: Node): string | undefined {
  if (node.type !== 'ObjectExpression') {
    return undefined
  }
  const resolution = resolvePath(node, ['key'])
  if (resolution.kind !== 'found') {
    return undefined
  }
  const key = evaluateLiteral(resolution.node)
  return typeof key === 'string' ? key : undefined
}

/**
 * Where the code stands at a credential's position: the node it holds there;
 * `missing` when it holds none (a new list element, a property it leaves
 * out), which writing the blank would erase; or `refused` with the reason
 * when the code spells the way there as something this module cannot read
 * (a variable, a spread, a call, a key set twice), so whether it holds the
 * credential cannot be told.
 */
type InCode = { node: Node } | { missing: true } | { refused: string }

/**
 * The node the code holds at `position` inside the edit's value, the path to
 * it walked in the code alongside the value: an object member by name, a
 * list element by its `key` (an environment variable, a header), which has
 * to name exactly one element of the code's list; an element without a key
 * cannot be told apart from its neighbours and is not matched by its index.
 */
function nodeInCode (options: TSESTree.ObjectExpression, edit: ReadyEdit, position: readonly string[]): InCode {
  let node: Node = options
  let held: unknown = edit.value
  const at: string[] = []
  const dotted = (segments: readonly string[]) => segments.join('.').replaceAll('.[', '[')
  const unreadable = (what: string): InCode => ({ refused: `${dotted(at)} ${what}` })
  /** `last`: the credential's own position, where any spelling is kept as it is, a shorthand included. */
  const member = (name: string, last: boolean): InCode => {
    // The code spelling a container as null holds nothing in it.
    if (isNullLiteral(node)) {
      return { missing: true }
    }
    if (node.type !== 'ObjectExpression') {
      return unreadable(`is ${describe(node)}, not an object literal`)
    }
    const properties = node.properties
    const matches = properties.filter(property => memberName(property) === name)
    at.push(name)
    if (matches.length > 1) {
      return unreadable('is set twice in the code')
    }
    if (matches.length === 0) {
      return properties.some(property => memberName(property) === undefined)
        ? { refused: `${dotted(at.slice(0, -1)) || 'the options'} has members this tool cannot read` }
        : { missing: true }
    }
    const index = properties.indexOf(matches[0])
    const property = matches[0] as TSESTree.Property
    if (property.shorthand && !last) {
      return unreadable(`is the variable ${name}, not a literal`)
    }
    if (properties.slice(index + 1).some(later => memberName(later) === undefined)) {
      return unreadable('may be overridden by a later member')
    }
    return { node: property.value }
  }
  const element = (key: string | undefined, list: readonly unknown[]): InCode => {
    // The code spelling a container as null holds nothing in it.
    if (isNullLiteral(node)) {
      return { missing: true }
    }
    // Two of Checkly's elements with one key cannot share the code's one.
    if (key !== undefined && list.filter(other => isRecord(other) && other.key === key).length > 1) {
      return { missing: true }
    }
    if (node.type !== 'ArrayExpression') {
      return unreadable(`is ${describe(node)}, not a list literal`)
    }
    if (key === undefined) {
      return unreadable('holds elements without a key, which cannot be told apart')
    }
    if (node.elements.some(member => member?.type === 'SpreadElement')) {
      return unreadable('spreads another list')
    }
    const elements = node.elements.filter((member): member is TSESTree.Expression => member !== null)
    const matches = elements.filter(member => keyLiteral(member) === key)
    at.push(`[${key}]`)
    if (matches.length > 1) {
      return unreadable('is set twice in the code')
    }
    if (matches.length === 0) {
      return elements.some(member => keyLiteral(member) === undefined)
        ? { refused: `${dotted(at.slice(0, -1))} has elements whose key this tool cannot read` }
        : { missing: true }
    }
    return { node: matches[0] }
  }
  for (const [index, segment] of edit.path.entries()) {
    const step = member(segment, position.length === 0 && index === edit.path.length - 1)
    if (!('node' in step)) {
      return step
    }
    node = step.node
  }
  for (const [index, segment] of position.entries()) {
    let step: InCode
    if (Array.isArray(held)) {
      const value: unknown = held[Number(segment)]
      step = element(isRecord(value) && typeof value.key === 'string' ? value.key : undefined, held)
      held = value
    } else {
      step = member(segment, index === position.length - 1)
      held = isRecord(held) ? held[segment] : undefined
    }
    if (!('node' in step)) {
      return step
    }
    node = step.node
  }
  return { node }
}

/**
 * Whether a value holds nothing but empty strings, nulls, empty lists and
 * objects of them, the blanked credentials at `credentials` aside.
 */
function emptyApartFrom (value: unknown, credentials: readonly string[][], at: string[] = []): boolean {
  if (credentials.some(position => isDeepStrictEqual(position, at))) {
    return true
  }
  if (value === null || value === undefined || value === '') {
    return true
  }
  if (Array.isArray(value)) {
    return value.every((element, index) => emptyApartFrom(element, credentials, [...at, String(index)]))
  }
  if (isRecord(value)) {
    return Object.entries(value).every(([key, member]) => emptyApartFrom(member, credentials, [...at, key]))
  }
  return false
}

/**
 * The edit with every credential the redaction table blanked in its value
 * written as the code spells it at the same place, verbatim: a literal, or
 * an expression such as `process.env.TOKEN ?? ''` or `secret('TOKEN')`. So
 * writing the rest of the value (a renamed variable beside a locked one, a
 * header beside a secret one) keeps the code's credentials as they are.
 * `held` when the whole value is the credential, which the code then keeps
 * as it is: nothing to write. A skip when the code holds no node for one of
 * them (`secret`: writing the blank would erase the credential) or spells
 * the way to it as something unreadable (`refused`). A whole value Checkly
 * holds none of (null: the API blanks a real one to '') is not a credential
 * to keep: code that sets it is skipped with `accountKind`, since nothing is
 * removed from the code.
 */
function keepCredentialsFromFile (
  source: ParsedSource, options: TSESTree.ObjectExpression, edit: ReadyEdit, accountKind: WriteBackSkipKind,
): ReadyEdit | 'held' | { reason: string, kind: WriteBackSkipKind } {
  if (edit.credentials === undefined) {
    return edit
  }
  const value: unknown = structuredClone(edit.value)
  for (const position of edit.credentials) {
    const found = nodeInCode(options, edit, position)
    if ('missing' in found) {
      // A property the code leaves out, which Checkly holds nothing for but
      // blanks (no proxy URL, a basic auth of empty strings), has no
      // credential to keep: the code already says the same. A whole value
      // that is the credential is empty only as null: the API blanks a real
      // one to ''.
      // A credential a change reports masked is one Checkly holds, however
      // empty `before` spells it.
      const empty = position.length === 0
        ? edit.value === null || edit.value === undefined
        : emptyApartFrom(edit.value, edit.credentials)
      const reportedHeld = edit.reported?.some(other => isDeepStrictEqual(other, position)) === true
      if (empty && !reportedHeld && 'missing' in nodeInCode(options, edit, [])) {
        return 'held'
      }
      return { reason: LOCKED_OR_SECRET, kind: 'secret' }
    }
    if ('refused' in found) {
      return { reason: found.refused, kind: 'refused' }
    }
    if (position.length === 0) {
      const none = edit.value === null || edit.value === undefined
      return none && !isNullLiteral(found.node)
        ? { reason: `Checkly holds none; remove ${edit.path.join('.')} from the code by hand`, kind: accountKind }
        : 'held'
    }
    const { node } = found
    const parent = nodeAt(value, position.slice(0, -1)) as Record<string, unknown>
    parent[position[position.length - 1]] = new SourceText(source.text.slice(node.range[0], node.range[1]), node.range)
  }
  return { ...edit, value }
}

/**
 * Whether the code already says what a literal edit would write, by value
 * rather than by text (and a credential kept from the code by its text), so
 * writing every property leaves code that agrees with Checkly as it is
 * spelled; and for a value Checkly holds none of, whether the code leaves the
 * property out (or spells it as null) too. A helper edit is compared by the
 * splicer itself; a null retry strategy is a value of its own (no retries),
 * which the helper spells.
 */
function alreadyHeld (source: ParsedSource, options: TSESTree.ObjectExpression, edit: ReadyEdit): boolean {
  const noRetries = isHelperEdit(edit) && edit.helper === 'retryStrategy'
  if ((edit.value === null || edit.value === undefined) && !noRetries) {
    // Left out (the object holding it included), or spelled as null. Code
    // this module cannot read is left to the splicer, which says why.
    const found = nodeInCode(options, edit, [])
    return 'missing' in found || ('node' in found && isNullLiteral(found.node))
  }
  const resolution = resolvePath(options, edit.path, { replaceable: () => true, replaceNull: true })
  if (isHelperEdit(edit) || resolution.kind !== 'found') {
    return false
  }
  // A set (tags, locations) holds the same elements in any order.
  if (edit.set === true && Array.isArray(edit.value) && isPlainLiteral(resolution.node)) {
    const held = evaluateLiteral(resolution.node)
    return Array.isArray(held) && sameMultiset(held, edit.value)
  }
  return holdsValue(resolution.node, edit.value, source.text)
}

/** Whether two lists hold the same elements, as often each, in any order. */
function sameMultiset (a: readonly unknown[], b: readonly unknown[]): boolean {
  const rest = [...b]
  for (const element of a) {
    const index = rest.findIndex(other => isDeepStrictEqual(other, element))
    if (index === -1) {
      return false
    }
    rest.splice(index, 1)
  }
  return rest.length === 0
}

interface ConstructWrite {
  result: EditResult
  /** The construct's options in the edited text. */
  reparsed: TSESTree.ObjectExpression
  /** The edits handed to the splicer, credentials filled in and references ready. */
  edits: readonly ReadyEdit[]
}

/**
 * Applies a construct's planned edits to its options in `source`, keeping
 * the code's credentials and reporting every edit not applied on
 * `context`. A member of a group that is not applied, here or before
 * rendering (`refusedEarlier`), takes the rest of its group with it: a
 * period without its unit would mean something else. A member left at its
 * default is not written either way. Undefined when nothing was written.
 *
 * @throws WriteBackSkipped when the edited text does not read back as
 * meant: a splice that produced something else is a bug, and the user's
 * source is not the place to find out.
 */
function writeConstruct (
  filePath: string,
  source: ParsedSource,
  options: TSESTree.ObjectExpression,
  names: ReadonlySet<string>,
  context: EntryContext,
  { edits: planned, refused: refusedEarlier }: PlannedEdits,
  references: WriteBackReferences | undefined,
): ConstructWrite | undefined {
  const ready = resolveReferences(planned, source, options, references)
  const kept: ReadyEdit[] = []
  const skippedGroups = new Set<string>()
  for (const edit of ready) {
    const withCredentials = keepCredentialsFromFile(source, options, edit, context.accountKind)
    if (withCredentials === 'held') {
      continue
    }
    if ('reason' in withCredentials) {
      // Refused by its value, as planning refuses one.
      context.skip(withCredentials.reason, edit.path.join('.'), {
        kind: withCredentials.kind, field: edit.field, at: [1, edit.rank],
      })
      if (edit.group !== undefined) {
        skippedGroups.add(edit.group)
      }
      continue
    }
    if (!context.writeAll || !alreadyHeld(source, options, withCredentials)) {
      kept.push(withCredentials)
    }
  }
  const togetherWith = (edit: ReadyEdit, among: readonly ReadyEdit[]) =>
    `written together with ${among.filter(e => e.group === edit.group && e !== edit).map(e => e.path.join('.')).join(', ')}`
  let attempt = kept.filter(edit => {
    if (edit.group === undefined || !skippedGroups.has(edit.group)) {
      return true
    }
    context.skip(togetherWith(edit, ready), edit.path.join('.'), { field: edit.field, at: [2, 0] })
    return false
  })
  if (attempt.length === 0) {
    return undefined
  }
  let result = applyEdits(source, options, attempt)
  const editOf = (skip: { path: string[] }) => attempt.find(edit => edit.path === skip.path)
  const together: { edit: ReadyEdit, others: string }[] = []
  for (;;) {
    const refused = new Set(result.skipped.map(skip => editOf(skip)?.group)
      .filter((group): group is string => group !== undefined))
    refusedEarlier.forEach((_, group) => refused.add(group))
    const unwritten = (edit: SourceEdit) => result.leftAtDefault.includes(edit)
      || result.skipped.some(skip => skip.path === edit.path)
    const dropped = attempt.filter(edit =>
      edit.group !== undefined && refused.has(edit.group) && !unwritten(edit))
    if (dropped.length === 0) {
      break
    }
    for (const edit of dropped) {
      const left = new Set(result.leftAtDefault.map(other => other.path.join('.')))
      const members = refusedEarlier.get(edit.group!)
        ?? attempt.filter(other => other.group === edit.group).map(other => other.path.join('.'))
      const others = members.filter(member => member !== edit.path.join('.') && !left.has(member))
      together.push({ edit, others: others.join(', ') })
    }
    attempt = attempt.filter(edit => !dropped.includes(edit))
    result = applyEdits(source, options, attempt)
  }
  const shared = sharedRefusals(result.skipped, attempt)
  for (const { edit, others } of together) {
    if (!shared.some(refusal => refusal.group === edit.group)) {
      context.skip(`written together with ${others}`, edit.path.join('.'), { field: edit.field })
    }
  }
  for (const skip of result.skipped) {
    const refusal = shared.find(refusal => refusal.skips.includes(skip))
    const field = editOf(skip)?.field
    if (refusal === undefined) {
      context.skip(skip.reason, skip.path.join('.'), { field })
    } else if (refusal.skips[0] === skip) {
      context.skip(skip.reason, refusal.property, { field })
    }
  }
  if (result.applied.length === 0) {
    return undefined
  }
  const reparsed = findConstructOptions(parseSource(filePath, result.text), context.entry.logicalId, names)
  for (const edit of result.applied) {
    if (!readsBack(reparsed, edit, result.text)) {
      throw new WriteBackSkipped(`the edited file did not read back as expected at ${edit.path.join('.')}`)
    }
  }
  return { result, reparsed, edits: attempt }
}

/**
 * Saving a retry strategy in Checkly also moves the legacy `doubleCheck`
 * flag it replaced. Once the strategy itself is written, telling the user
 * to set it by hand would be wrong: the skips without that advice.
 */
function withoutWrittenDoubleCheck (
  skipped: readonly WriteBackSkip[],
  applied: readonly { type: string, logicalId: string, property: string }[],
): WriteBackSkip[] {
  const wroteRetryStrategy = (skip: WriteBackSkip) => applied.some(line =>
    line.type === skip.type && line.logicalId === skip.logicalId && line.property === 'retryStrategy')
  return skipped.filter(skip => !(skip.property === '/doubleCheck' && wroteRetryStrategy(skip)))
}

/** One construct's write-back applied to its source text. */
export interface ConstructPatch {
  /** The edited text; the text given when nothing was written. */
  text: string
  applied: (AppliedEdit & { field: string })[]
  skipped: WriteBackSkip[]
  /** The names added to the file's imports, each with its module (`EditResult.imports`). */
  imports: EditResult['imports']
}

/**
 * Plans one construct's write-back from `entry` and applies it to `options`,
 * the construct's options in `source`, with no project, disk or evaluation
 * behind it: what `planWriteBack` does for each construct of a deploy plan,
 * except that a reference to another resource is never written
 * (`WithoutProject`). Without `writeAll`, only the entry's remote changes
 * are written; with it, every property of the class's table that `before`
 * holds.
 */
export function patchConstructOptions (
  filePath: string,
  source: ParsedSource,
  options: TSESTree.ObjectExpression,
  names: ReadonlySet<string>,
  rules: readonly Rule[],
  entry: WriteBackEntry,
  writeAll: boolean,
): ConstructPatch {
  const log = new SkipLog()
  const spells = (key: string) => options.properties.some(property => memberName(property) === key)
  const context = new EntryContext(entry, log, 0, writeAll, { spells })
  const unchanged = (): ConstructPatch => ({ text: source.text, applied: [], skipped: log.skips, imports: [] })
  const planned = planEdits(context, rules, undefined, new Map())
  if (planned === undefined || planned.edits.length === 0) {
    return unchanged()
  }
  let written: ConstructWrite | undefined
  log.writing = true
  try {
    written = writeConstruct(filePath, source, options, names, context, planned, undefined)
  } catch (err) {
    if (!(err instanceof WriteBackSkipped)) {
      throw err
    }
    context.skip(err.message)
    return unchanged()
  }
  if (written === undefined) {
    return unchanged()
  }
  const { result, edits: attempt } = written
  const applied = result.applied.map(edit => ({
    ...edit, field: attempt.find(planned => planned.path === edit.path)?.field ?? edit.path[0],
  }))
  const lines = applied.map(edit => ({ type: entry.type, logicalId: entry.logicalId, property: edit.path.join('.') }))
  return { text: result.text, applied, skipped: withoutWrittenDoubleCheck(log.skips, lines), imports: result.imports }
}

/**
 * Whether the plan holds at least one change the planner would try to
 * write: a remote change on a construct of a known class, at a path the
 * class's table covers. Cheap enough to decide whether to offer the
 * write-back at all, without reading any file.
 */
export function hasWritableChanges (diff: readonly DiffEntry[], project: Project): boolean {
  // The physical ids tell a window's link the code already means apart from
  // one to write.
  const ids = referenceIds(diff, project)
  return diff.some(entry => {
    if (entry.foldedInto !== undefined || entry.before === undefined) {
      return false
    }
    const construct: Construct | undefined = project.data[entry.type as keyof ProjectData]?.[entry.logicalId]
    const rules = construct === undefined ? undefined : RULES_BY_CLASS.get(construct.constructor as ConstructClass)
    if (rules === undefined || construct?.checkFileAbsolutePath === undefined) {
      return false
    }
    return candidates(new EntryContext(entry, new SkipLog()), rules, construct, ids).length > 0
  })
}

export async function planWriteBack ({ diff, project, cwd, auxiliary }: WriteBackOptions): Promise<WriteBackPlan> {
  const log = new SkipLog()
  const byFile = new Map<string, FileWork[]>()
  const ids = referenceIds(diff, project)

  for (const [index, entry] of diff.entries()) {
    if (entry.foldedInto !== undefined || !(entry.changes ?? []).some(c => c.origin === 'remote' || c.origin === 'both')) {
      continue
    }
    const context = new EntryContext(entry, log, index)
    const construct: Construct | undefined = project.data[entry.type as keyof ProjectData]?.[entry.logicalId]
    if (construct === undefined) {
      // A resource the deploy removes has no construct to edit; only one the
      // code still declares is worth a line.
      if (String(entry.action).toUpperCase() === 'UPDATE') {
        context.skip('not found in the project')
      }
      continue
    }
    const rules = RULES_BY_CLASS.get(construct.constructor as ConstructClass)
    if (rules === undefined) {
      // A reference to a resource of another project, or a relation, has
      // no properties of its own; a class of the user's own is not known.
      context.skip(exportedNamesOf(construct).size === 0
        ? `${construct.constructor.name} is not a class from checkly/constructs`
        : `${construct.constructor.name} has no properties this tool can update`)
      continue
    }
    if (construct.checkFileAbsolutePath === undefined) {
      context.skip('the file that declares it is not known')
      continue
    }
    const planned = planEdits(context, rules, construct, ids)
    if (planned === undefined || planned.edits.length === 0) {
      continue
    }
    const work = byFile.get(construct.checkFileAbsolutePath) ?? []
    work.push({ names: exportedNamesOf(construct), context, ...planned })
    byFile.set(construct.checkFileAbsolutePath, work)
  }

  log.writing = true
  // Read only when a reference is to be written: it reads the files of the
  // constructs a reference could name.
  const references = [...byFile.values()].some(work => work.some(({ edits }) => edits.some(edit => 'build' in edit)))
    ? new WriteBackReferences({ diff, project, cwd, auxiliary })
    : undefined
  const files: WriteBackPlan['files'] = []
  const applied: WriteBackLine[] = []
  const constructs: WriteBackConstruct[] = []
  const imports: WriteBackPlan['imports'] = []
  for (const [filePath, work] of byFile) {
    const file = path.relative(cwd, filePath)
    let text: string
    try {
      text = await fs.readFile(filePath, 'utf8')
    } catch (err: any) {
      for (const { context } of work) {
        context.skip(`could not read ${file}: ${err.message}`)
      }
      continue
    }
    const original = text
    const lines: WriteBackLine[] = []
    const edited: WriteBackConstruct[] = []
    let added = false
    // Constructs of one file are edited one after another, each against a
    // fresh parse of the text the previous one produced, so no range is stale.
    for (const { names, context, edits, refused } of work) {
      const logicalId = context.entry.logicalId
      let source
      let options
      try {
        source = parseSource(filePath, text)
        options = findConstructOptions(source, logicalId, names)
      } catch (err) {
        if (!(err instanceof WriteBackSkipped)) {
          throw err
        }
        context.skip(`${file}: ${err.message}`)
        continue
      }
      try {
        const written = writeConstruct(filePath, source, options, names, context, { edits, refused }, references)
        if (written === undefined) {
          continue
        }
        const { result, reparsed } = written
        edited.push({
          file,
          type: context.entry.type,
          logicalId,
          before: linesSpanning(source.text, options.range),
          after: linesSpanning(result.text, reparsed.range),
        })
        text = result.text
        references?.setText(filePath, text)
        added ||= result.imports.length > 0
        for (const edit of result.applied) {
          lines.push({
            file,
            type: context.entry.type,
            logicalId,
            property: edit.path.join('.'),
            previous: edit.previous,
            rendered: edit.rendered,
            replacesLocalEdit: written.edits.find(e => e.path === edit.path)?.replacesLocalEdit ?? false,
          })
        }
      } catch (err) {
        if (!(err instanceof WriteBackSkipped)) {
          throw err
        }
        // A file that cannot be trusted after one construct's edits is not
        // written at all, whatever the others produced.
        for (const { context: other } of work) {
          other.skip(`${file}: ${err.message}`)
        }
        text = original
        references?.setText(filePath, original)
        lines.length = 0
        edited.length = 0
        added = false
        break
      }
    }
    if (text !== original) {
      files.push({ path: filePath, text, original })
      applied.push(...lines)
      constructs.push(...edited)
      if (added) {
        imports.push({
          file,
          before: importLines(parseSource(filePath, original)),
          after: importLines(parseSource(filePath, text)),
        })
      }
    }
  }
  return { files, applied, constructs, skipped: withoutWrittenDoubleCheck(log.skips, applied), imports }
}

/**
 * The edits of one construct with its references ready to build, on the
 * codegen context of the construct as it sits in `source`.
 */
function resolveReferences (
  planned: readonly PlannedEdit[],
  source: ParsedSource,
  options: TSESTree.ObjectExpression,
  references: WriteBackReferences | undefined,
): ReadyEdit[] {
  let construct: ReturnType<WriteBackReferences['forConstruct']> | undefined
  return planned.map(edit => {
    if (!('build' in edit)) {
      return edit
    }
    if (references === undefined) {
      throw new Error('a reference edit was planned without the project\'s references')
    }
    construct ??= references.forConstruct(source, options)
    const { path, value, build, ...meta } = edit
    return {
      path, value, ...meta,
      helper: 'reference' as const,
      reference: { context: construct.context, friends: construct.friends, build },
    }
  })
}

/**
 * The physical id of each resource of the plan, and of each construct the
 * project refers to by id (`fromId`), which the plan may not list: the
 * logical ids a reported `$ref` or a set key can name a resource by.
 */
function referenceIds (diff: readonly DiffEntry[], project: Project): PhysicalIds {
  const fromIds: ResourceSync[] = Object.entries(project.data).flatMap(([type, constructs]) =>
    Object.entries(constructs as Record<string, Construct>)
      .filter(([, construct]) => construct.member === false && construct.physicalId !== undefined)
      .map(([logicalId, construct]) => ({
        type, logicalId, physicalId: construct.physicalId, member: false, payload: null,
      })))
  return physicalIdsFromPlan(diff, fromIds)
}

/**
 * Writes every planned file through a temporary file in the same directory,
 * flushed to disk and then renamed over the target, so an interrupted write
 * leaves the old file or the new one rather than a torn one. The target is
 * the file itself, not a symlink to it, and it keeps its mode.
 *
 * @throws Error naming the files already rewritten when a later one fails.
 */
export async function applyWriteBack (plan: Pick<WriteBackPlan, 'files'>): Promise<void> {
  const written: string[] = []
  for (const file of plan.files) {
    let temporary: string | undefined
    try {
      const target = await fs.realpath(file.path)
      // The plan was made from what the file held then; a file edited since
      // is not overwritten with a rewrite of its older self.
      if (await fs.readFile(target, 'utf8') !== file.original) {
        throw new Error('the file changed since the plan was made')
      }
      const { mode } = await fs.stat(target)
      temporary = `${target}.${crypto.randomBytes(4).toString('hex')}.tmp`
      const handle = await fs.open(temporary, 'wx')
      let failed = false
      try {
        // Set after opening, since the mode passed to open is filtered by
        // the umask; a filesystem without modes keeps its own.
        await handle.chmod(mode).catch(() => undefined)
        await handle.writeFile(file.text, 'utf8')
        await handle.sync()
      } catch (err) {
        failed = true
        throw err
      } finally {
        // On the way out with an error, the error is the one to report; on
        // success, a close that fails is the write failing late.
        await handle.close().catch(err => {
          if (!failed) {
            throw err
          }
        })
      }
      await fs.rename(temporary, target)
      written.push(file.path)
    } catch (err: any) {
      if (temporary !== undefined) {
        await fs.rm(temporary, { force: true }).catch(() => undefined)
      }
      const done = written.length === 0 ? 'No file was changed.' : `Already updated: ${written.join(', ')}.`
      throw new Error(`Could not write ${file.path}: ${err.message} ${done}`, { cause: err })
    }
  }
}
