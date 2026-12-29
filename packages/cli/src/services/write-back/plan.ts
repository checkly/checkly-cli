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
import { Construct } from '../../constructs/construct.js'
import type { AlertChannelProps, ErrorsNotificationProps } from '../../constructs/alert-channel.js'
import { ERRORS_NOTIFICATION_PROPS, valueForAlertChannelReference } from '../../constructs/alert-channel-codegen.js'
import { valueForPrivateLocationReference } from '../../constructs/private-location-codegen.js'
import { Session } from '../../constructs/session.js'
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
import { ArrayValue, object, ObjectValue, StringValue, type Value } from '../../sourcegen/index.js'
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
import type { AuxiliaryResourceSync, DiffChange, DiffEntry, ResourceSync } from '../../rest/projects.js'
import { hasEscalationPolicy } from '../../constructs/alert-escalation-policy-codegen.js'
import { PLAYWRIGHT_CHECK_OMITTED_PROPS } from '../../constructs/playwright-check-codegen.js'
import { withoutOnlyOn } from '../../constructs/retry-strategy-codegen.js'
import {
  blankRedacted, compareRelationIds, idKey, isUserData, nodeAt, NUMERIC_ID_TYPES, physicalIdsFromPlan, type PhysicalIds,
  pointerSegments, UnshapeableError,
} from '../deploy-diff/import-shape.js'
import { asStoredRetryStrategy } from '../deploy-diff/double-check.js'
import { RELATION_LISTS } from '../deploy-diff/plan-summary.js'
import { auxiliaryRelationNames } from '../deploy-diff/relation-spelling.js'
import { applyEdits, readsBack, type SourceEdit } from './apply-edits.js'
import { importLines } from './imports.js'
import { resolvePath, type SkippedEdit } from './literal-edit.js'
import {
  type AssertionBuilderName, LeftAtDefault, type ListChange, type ListElement, type ReferenceBuilder,
} from './helper-edit.js'
import { WriteBackReferences } from './references.js'
import { SourceIndex } from '../deploy-diff/source-index.js'
import type { ReferencedNames } from '../../constructs/internal/codegen/index.js'
import {
  exportedNamesOf, findConstructOptions, type ParsedSource, parseSource, WriteBackSkipped,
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
 * blanks, a masked secret, a hash — is never written; and when the change's
 * own report of the current value disagrees with `before`, neither is
 * trusted. Everything refused is listed with its reason.
 *
 * A check's or group's alert channels and private locations are relations
 * of their own in Checkly, which the plan folds onto the check or group one
 * element at a time. They are written as edits of the `alertChannels` and
 * `privateLocations` lists (`relationEdits`): only the elements Checkly
 * added or removed change, spelled the way `checkly import` spells them.
 */

export interface WriteBackOptions {
  diff: readonly DiffEntry[]
  project: Project
  /** The directory file names are shown relative to. */
  cwd: string
  /** The preview's auxiliary resources (`ProjectPreviewResponse.auxiliary`); see `WriteBackReferencesOptions`. */
  auxiliary?: readonly AuxiliaryResourceSync[]
  /**
   * Whether a new list element spelled as `fromId()` (`WriteBackPlan.nameable`)
   * carries the resource's name as a trailing line comment where its list is
   * laid out one element per line. The names come from `auxiliary`'s
   * `alert-channel` and `private-location` entries; an id without a usable
   * entry writes the element without a name.
   */
  nameReferences?: boolean
  /**
   * The files to plan from; a fresh `WriteBackFiles` by default. Plans given
   * the same instance read the same texts.
   */
  files?: WriteBackFiles
}

/**
 * The files a write-back reads, each read once. Plans given the same
 * instance work from the same texts, so a second plan of one run (one that
 * names references, say) edits exactly what the first planned from, even
 * when a file changes on disk in between.
 */
export class WriteBackFiles {
  readonly #texts = new Map<string, Promise<string>>()
  /** The parsed files the references read to rule out import cycles. */
  readonly sources = new SourceIndex()

  read (filePath: string): Promise<string> {
    let text = this.#texts.get(filePath)
    if (text === undefined) {
      text = fs.readFile(filePath, 'utf8')
      this.#texts.set(filePath, text)
    }
    return text
  }
}

/** The physical ids of the alert channels and private locations to name, by type. */
export type NameableReferences = Record<Relation['type'], string[]>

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
  /** What the reader needs to know about the edit beyond its text: why an element went. */
  note?: string
}

/** A remote change that was not written, or a resource none could be written for. */
export interface WriteBackSkip {
  type: string
  logicalId: string
  /** The property or path the reason is about; none when it is about the whole resource. */
  property?: string
  reason: string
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
   * The import lines of each edited file the write-back changed the
   * imports of (`importLines`), before its edits and after them: it adds a
   * helper class from `checkly/constructs`, or a referenced construct from
   * the user's file that exports it, and takes out a class of
   * `checkly/constructs` only an element removed from a list read.
   */
  imports: { file: string, before: string, after: string }[]
  /**
   * The relation entries (an alert channel subscription, a private location
   * assignment), as `<type>:<logicalId>`, whose every change Checkly folded
   * onto the owner's list the write-back wrote, refused, or found the code
   * already holding. A relation it had nothing to do with is not here: one
   * the code declares outside the list, say, or one only its own entry
   * reports changed.
   */
  handledRelations: ReadonlySet<string>
  /**
   * The resources the project does not declare that the new elements of an
   * `alertChannels` or `privateLocations` list name by `fromId()`: the ids
   * `WriteBackOptions.nameReferences` names, listed whether or not it was
   * set.
   */
  nameable: NameableReferences
}

/** The key of a check's or group's folded relation change among those the write-back handled. */
const relationChangeKey = (owner: { type: string, logicalId: string }, path: string): string =>
  `${owner.type}:${owner.logicalId}:${path}`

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
    | { kind: 'frequency' | 'date' }
    | { kind: 'retryStrategy', onlyOn: boolean }
    | { kind: 'alertEscalation', policy: AlertPolicyHolder }
    | { kind: 'assertions', builder: AssertionBuilderName }
    | ReferenceHelper
  /** Further pointers whose `before` values the expression needs (`frequencyOffset` beside `frequency`). */
  reads?: string[][]
  /** Sibling keys of the property that make the edit wrong (`doubleCheck` beside `retryStrategy`). */
  unless?: string[]
  /** The first name of a renamed prop: code that still sets it is edited there (`LiteralEdit.renamedFrom`). */
  renamedFrom?: string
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
// `onlyOn` says whether the construct takes the strategy's `onlyOn`
// condition. One that does not is written without it (`valueFor`), and a
// change to the condition is refused rather than dropped, so that a pull does
// not say nothing changed in Checkly while a deploy reports the change.
const retryRules = (onlyOn: boolean): Rule[] => [
  ...onlyOn
    ? []
    : [refusing(['retryStrategy', 'onlyOn'], 'Checkly ignores onlyOn for this check type; the deploy clears it')],
  { pointer: ['retryStrategy'], target: ['retryStrategy'], helper: { kind: 'retryStrategy', onlyOn }, unless: ['doubleCheck'] },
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
// Written as list edits from the relations Checkly reports (`RELATIONS`),
// not by rules.
const CHECK_RELATION_KEYS = ['alertChannels', 'privateLocations'] as const satisfies readonly (keyof CheckProps)[]
// The incident trigger is written leaf by leaf, its status page service
// too, and a trigger Checkly added or removed as a whole is refused before
// any rule is consulted (`wholeTriggerRefusal`).
const CHECK_OBJECT_KEYS = ['triggerIncident'] as const satisfies readonly (keyof CheckProps)[]
const INCIDENT_TRIGGER_KEYS = [
  'severity', 'name', 'description', 'notifySubscribers',
] as const satisfies readonly (keyof IncidentTrigger)[]
const CHECK_WRITTEN = [
  ...CHECK_KEYS, ...CHECK_SET_KEYS, ...CHECK_HELPER_KEYS, ...CHECK_OBJECT_KEYS, ...CHECK_REFERENCE_KEYS,
  ...CHECK_RELATION_KEYS,
] as const
// Every check class takes these; a class whose props omit some (as its
// codegen's omitted props say) gets the rest. Whether its retry strategy
// takes `onlyOn` is the class's own `supportsOnlyOnNetworkError()`.
const checkRules = (checkClass: { supportsOnlyOnNetworkError (): boolean }): Rule[] => [
  ...CHECK_KEYS.map(key => identity(key)), ...CHECK_SET_KEYS.map(set),
  ...FREQUENCY_RULES, ...retryRules(checkClass.supportsOnlyOnNetworkError()), ...alertRules('check'),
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
// `metadata` is never written — the account blanks every metadata value —
// but with a rule the refusal names that reason rather than a generic one.
const GRPC_CONFIG_KEYS = [
  'mode', 'tls', 'metadata', 'encoding', 'serviceDefinition', 'method', 'protoContent', 'bfbsContent', 'message',
  'messages', 'streamTermination', 'service',
] as const satisfies readonly (keyof GrpcConfig)[]
// A gRPC monitor refuses `message` beside `messages`, so a switch from one to
// the other is written whole or not at all.
const GRPC_CONFIG_RULES: Rule[] = GRPC_CONFIG_KEYS.map(key => {
  const rule = identity('request', 'grpcConfig', key)
  return key === 'message' || key === 'messages' ? { ...rule, group: 'message' } : rule
})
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
const HEARTBEAT_SCHEDULE_KEYS = [
  'period', 'periodUnit', 'expression', 'timezone',
] as const satisfies readonly (keyof HeartbeatMonitorProps)[]
const HEARTBEAT_GRACE_KEYS = ['grace', 'graceUnit'] as const satisfies readonly (keyof HeartbeatMonitorProps)[]
const HEARTBEAT_KEYS = [...HEARTBEAT_SCHEDULE_KEYS, ...HEARTBEAT_GRACE_KEYS] as const
const GROUP_KEYS = [
  'name', 'activated', 'muted', 'concurrency', 'environmentVariables', 'runtimeId',
] as const satisfies readonly (keyof CheckGroupV1Props)[]
const GROUP_SET_KEYS = ['tags', 'locations'] as const satisfies readonly (keyof CheckGroupV1Props)[]
const GROUP_HELPER_KEYS = [
  'apiCheckDefaults', 'retryStrategy', 'alertEscalationPolicy',
] as const satisfies readonly (keyof CheckGroupV1Props)[]
const GROUP_RELATION_KEYS = ['alertChannels', 'privateLocations'] as const satisfies readonly (keyof CheckGroupV1Props)[]
const API_DEFAULT_KEYS = ['url', 'headers', 'queryParameters', 'basicAuth'] as const satisfies readonly (keyof ApiCheckDefaultConfig)[]
const GROUP_RULES: Rule[] = [
  ...GROUP_KEYS.map(key => identity(key)), ...GROUP_SET_KEYS.map(set),
  ...under('apiCheckDefaults', API_DEFAULT_KEYS), assertions('AssertionBuilder', 'apiCheckDefaults'),
  // A group's `onlyOn` applies to the API checks in it.
  ...retryRules(true),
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
// the redaction check refuses it by name, and a change at the leaf itself
// arrives flagged as a secret and never reaches a rule.
const config = (keys: readonly string[]): Rule[] => keys.map(key => ({ pointer: ['config', key], target: [key] }))
const ALERT_CHANNEL_KEYS = [
  'sendRecovery', 'sendFailure', 'sendDegraded', 'sslExpiry', 'sslExpiryThreshold',
] as const satisfies readonly (keyof AlertChannelProps)[]
// The Errors flags as the API reports them, and as the code spells them.
const ERRORS_NOTIFICATION_KEYS = ERRORS_NOTIFICATION_PROPS.map(([key]) => key)
const ERRORS_NOTIFICATION_PROP_KEYS = ERRORS_NOTIFICATION_PROPS.map(([, prop]) => prop)
// The keys of every alert channel except SMS and phone call.
const ERRORS_ALERT_CHANNEL_KEYS = [...ALERT_CHANNEL_KEYS, ...ERRORS_NOTIFICATION_PROP_KEYS]
// The API reports the Errors flags under their first names, and the code
// spells them with the new ones. Code that still sets a first name gets the
// value under that name.
const ERRORS_NOTIFICATION_RULES: Rule[] = ERRORS_NOTIFICATION_PROPS.map(([key, prop]) => (
  { pointer: [key], target: [prop], renamedFrom: key }
)) satisfies { target: [keyof ErrorsNotificationProps] }[]
const TYPE_RULE = refusing(['type'], 'the channel type is the construct\'s class; change the class by hand')
const ALERT_CHANNEL_RULES: Rule[] = [
  ...ALERT_CHANNEL_KEYS.map(key => identity(key)),
  ...ERRORS_NOTIFICATION_RULES,
  TYPE_RULE,
]
// SMS and phone call channels never receive Errors notifications, so their
// constructs have no Errors props to write a value to.
const NO_ERRORS_ALERT_CHANNEL_RULES: Rule[] = [
  ...ALERT_CHANNEL_KEYS.map(key => identity(key)),
  ...ERRORS_NOTIFICATION_KEYS.map(key =>
    refusing([key], 'this alert channel type does not receive Errors notifications')),
  TYPE_RULE,
]
const EMAIL_KEYS = ['address'] as const satisfies readonly (keyof EmailAlertChannelProps)[]
const SLACK_KEYS = ['url', 'channel'] as const satisfies readonly (keyof SlackAlertChannelProps)[]
const SLACK_APP_KEYS = ['slackChannels'] as const satisfies readonly (keyof SlackAppAlertChannelProps)[]
const WEBHOOK_KEYS = [
  'name', 'webhookType', 'url', 'template', 'method', 'headers', 'queryParameters', 'webhookSecret', 'errorTemplate',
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
// unpacks. They have no Errors template either, so a change to one is
// refused (a channel that stores one is generated as a WebhookAlertChannel).
const ERROR_TEMPLATE_UNUSED = 'Checkly never sends it for this integration; the deploy clears it.'
  + ' For resolved-error notifications, set sendErrorGroupResolved'
const TYPED_WEBHOOK_RULES: Rule[] = [
  refusing(['config', 'webhookType'], FIXED), refusing(['config', 'method'], FIXED),
  refusing(['config', 'errorTemplate'], ERROR_TEMPLATE_UNUSED),
]
const TEMPLATE_RULE: Rule = { pointer: ['config', 'template'], target: ['payload'] }
const MSTEAMS_KEYS = ['name', 'url'] as const satisfies readonly (keyof MSTeamsAlertChannelProps)[]
const MSTEAMS_RULES: Rule[] = [...config(MSTEAMS_KEYS), TEMPLATE_RULE, ...TYPED_WEBHOOK_RULES]
const TELEGRAM_KEYS = ['name'] as const satisfies readonly (keyof TelegramAlertChannelProps)[]
const TELEGRAM_RULES: Rule[] = [
  ...config(TELEGRAM_KEYS),
  refusing(['config', 'template'], 'built from chatId, messageThreadId and payload; edit them by hand'),
  ...TYPED_WEBHOOK_RULES,
]
const INCIDENTIO_KEYS = ['name', 'url'] as const satisfies readonly (keyof IncidentioAlertChannelProps)[]
const INCIDENTIO_RULES: Rule[] = [
  ...config(INCIDENTIO_KEYS), TEMPLATE_RULE,
  refusing(['config', 'headers'], 'built from apiKey; edit it by hand'),
  ...TYPED_WEBHOOK_RULES,
]
const ROOTLY_KEYS = ['name', 'url'] as const satisfies readonly (keyof RootlyAlertChannelProps)[]
const ROOTLY_RULES: Rule[] = [
  ...config(ROOTLY_KEYS), TEMPLATE_RULE,
  refusing(['config', 'headers'], 'built from secret; edit it by hand'),
  ...TYPED_WEBHOOK_RULES,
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
  'name', 'url', 'customDomain', 'logo', 'logoDark', 'redirectTo', 'favicon', 'defaultTheme',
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
const GROUP_WRITTEN = [...GROUP_KEYS, ...GROUP_SET_KEYS, ...GROUP_HELPER_KEYS, ...GROUP_RELATION_KEYS] as const
const EMAIL_WRITTEN = [...ERRORS_ALERT_CHANNEL_KEYS, ...EMAIL_KEYS] as const
const SLACK_WRITTEN = [...ERRORS_ALERT_CHANNEL_KEYS, ...SLACK_KEYS] as const
const SLACK_APP_WRITTEN = [...ERRORS_ALERT_CHANNEL_KEYS, ...SLACK_APP_KEYS] as const
const WEBHOOK_WRITTEN = [...ERRORS_ALERT_CHANNEL_KEYS, ...WEBHOOK_KEYS] as const
const OPSGENIE_WRITTEN = [...ERRORS_ALERT_CHANNEL_KEYS, ...OPSGENIE_KEYS] as const
const PAGERDUTY_WRITTEN = [...ERRORS_ALERT_CHANNEL_KEYS, ...PAGERDUTY_KEYS] as const
const PHONE_WRITTEN = [...ALERT_CHANNEL_KEYS, ...PHONE_KEYS, 'phoneNumber'] as const
const MSTEAMS_WRITTEN = [...ERRORS_ALERT_CHANNEL_KEYS, ...MSTEAMS_KEYS, 'payload'] as const
const TELEGRAM_WRITTEN = [...ERRORS_ALERT_CHANNEL_KEYS, ...TELEGRAM_KEYS] as const
const INCIDENTIO_WRITTEN = [...ERRORS_ALERT_CHANNEL_KEYS, ...INCIDENTIO_KEYS, 'payload'] as const
const ROOTLY_WRITTEN = [...ERRORS_ALERT_CHANNEL_KEYS, ...ROOTLY_KEYS, 'payload'] as const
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
type CheckLeftOut = LocalOnlyKey | NotWrittenKey
/** The first name of an Errors flag; a remote change is written under the new name. */
type DeprecatedErrorsKey = typeof ERRORS_NOTIFICATION_KEYS[number]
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
  Exact<ErrorsNotificationProps, typeof ERRORS_NOTIFICATION_PROP_KEYS[number], DeprecatedErrorsKey>,
  Exact<EmailAlertChannelProps, typeof EMAIL_WRITTEN[number], DeprecatedErrorsKey>,
  Exact<SlackAlertChannelProps, typeof SLACK_WRITTEN[number], DeprecatedErrorsKey>,
  Exact<SlackAppAlertChannelProps, typeof SLACK_APP_WRITTEN[number], DeprecatedErrorsKey>,
  Exact<WebhookAlertChannelProps, typeof WEBHOOK_WRITTEN[number], DeprecatedErrorsKey>,
  Exact<OpsgenieAlertChannelProps, typeof OPSGENIE_WRITTEN[number], DeprecatedErrorsKey>,
  Exact<PagerdutyAlertChannelProps, typeof PAGERDUTY_WRITTEN[number], DeprecatedErrorsKey>,
  Exact<SmsAlertChannelProps, typeof PHONE_WRITTEN[number], never>,
  Exact<PhoneCallAlertChannelProps, typeof PHONE_WRITTEN[number], never>,
  Exact<MSTeamsAlertChannelProps, typeof MSTEAMS_WRITTEN[number], DeprecatedErrorsKey>,
  Exact<TelegramAlertChannelProps, typeof TELEGRAM_WRITTEN[number], TelegramDerivedKey | DeprecatedErrorsKey>,
  Exact<IncidentioAlertChannelProps, typeof INCIDENTIO_WRITTEN[number], IncidentioDerivedKey | DeprecatedErrorsKey>,
  Exact<RootlyAlertChannelProps, typeof ROOTLY_WRITTEN[number], RootlyDerivedKey | DeprecatedErrorsKey>,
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
  true, true, true,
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
 * maintenance window's status page visibility links. A check's or group's
 * `alertChannels` and `privateLocations` have no rules: they are edited
 * element by element from the relations Checkly reports (`RELATIONS`).
 * Anything else — scripts, a request key the construct does not take — is
 * left to the user.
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
    ...checkRules(ApiCheck), ...SHOULD_FAIL_RULES, ...RUNTIME_CHECK_RULES, ...INTENT_RULES, ...RESPONSE_TIME_RULES,
    ...under('request', API_REQUEST_KEYS), assertions('AssertionBuilder', 'request'),
  ]],
  [BrowserCheck, [
    ...checkRules(BrowserCheck), ...RUNTIME_CHECK_RULES, ...INTENT_RULES, ...BROWSER_KEYS.map(key => identity(key)),
  ]],
  [MultiStepCheck, [
    ...checkRules(MultiStepCheck), ...RUNTIME_CHECK_RULES, ...INTENT_RULES,
    ...MULTI_STEP_KEYS.map(key => identity(key)),
  ]],
  [PlaywrightCheck, [
    ...omitting(checkRules(PlaywrightCheck), PLAYWRIGHT_CHECK_OMITTED_PROPS), ...RUNTIME_CHECK_RULES, ...INTENT_RULES,
  ]],
  [UrlMonitor, [
    ...checkRules(UrlMonitor), ...SHOULD_FAIL_RULES, ...INTENT_RULES, ...RESPONSE_TIME_RULES,
    ...under('request', URL_REQUEST_KEYS), assertions('UrlAssertionBuilder', 'request'),
  ]],
  [TcpMonitor, [
    ...checkRules(TcpMonitor), ...SHOULD_FAIL_RULES, ...INTENT_RULES, ...RESPONSE_TIME_RULES,
    ...under('request', TCP_REQUEST_KEYS), assertions('TcpAssertionBuilder', 'request'),
  ]],
  [DnsMonitor, [
    ...checkRules(DnsMonitor), ...INTENT_RULES, ...RESPONSE_TIME_RULES, ...DNS_REQUEST_RULES, assertions('DnsAssertionBuilder', 'request'),
  ]],
  [GrpcMonitor, [
    ...checkRules(GrpcMonitor), ...INTENT_RULES, ...RESPONSE_TIME_RULES, ...under('request', GRPC_REQUEST_KEYS),
    ...GRPC_CONFIG_RULES, assertions('GrpcAssertionBuilder', 'request'),
  ]],
  [SslMonitor, [...checkRules(SslMonitor), ...RESPONSE_TIME_RULES, ...SSL_REQUEST_RULES, assertions('SslAssertionBuilder', 'request')]],
  [TracerouteMonitor, [
    ...checkRules(TracerouteMonitor), ...RESPONSE_TIME_RULES, ...under('request', TRACEROUTE_REQUEST_KEYS),
    assertions('TracerouteAssertionBuilder', 'request'),
  ]],
  [IcmpMonitor, [
    ...checkRules(IcmpMonitor), ...INTENT_RULES, ...PACKET_LOSS_KEYS.map(key => identity(key)),
    ...under('request', ICMP_REQUEST_KEYS), assertions('IcmpAssertionBuilder', 'request'),
  ]],
  [HeartbeatMonitor, [
    ...checkRules(HeartbeatMonitor),
    ...HEARTBEAT_SCHEDULE_KEYS.map(key => ({ pointer: ['heartbeat', key], target: [key], group: 'schedule' })),
    ...HEARTBEAT_GRACE_KEYS.map(key => ({ pointer: ['heartbeat', key], target: [key], group: 'grace' })),
  ]],
  [CheckGroupV1, [...GROUP_RULES, ...alertRules('group')]],
  [CheckGroupV2, [...GROUP_RULES, ...alertRules('group-v2')]],
  [EmailAlertChannel, [...ALERT_CHANNEL_RULES, ...config(EMAIL_KEYS)]],
  [SlackAlertChannel, [...ALERT_CHANNEL_RULES, ...config(SLACK_KEYS)]],
  [SlackAppAlertChannel, [...ALERT_CHANNEL_RULES, ...config(SLACK_APP_KEYS)]],
  [WebhookAlertChannel, [...ALERT_CHANNEL_RULES, ...config(WEBHOOK_KEYS)]],
  [OpsgenieAlertChannel, [...ALERT_CHANNEL_RULES, ...config(OPSGENIE_KEYS)]],
  [PagerdutyAlertChannel, [...ALERT_CHANNEL_RULES, ...config(PAGERDUTY_KEYS)]],
  [SmsAlertChannel, [...NO_ERRORS_ALERT_CHANNEL_RULES, ...PHONE_RULES]],
  [PhoneCallAlertChannel, [...NO_ERRORS_ALERT_CHANNEL_RULES, ...PHONE_RULES]],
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
  // (`serverName`, `nameServer`, `data`, …), which the change reports as
  // null: at the rule's own leaf that is the same absence, and the writer
  // then refuses it as a value Checkly does not hold. Below the leaf the
  // parent would be written without the key, so the disagreement stands.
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

/**
 * A list of a check or group whose elements are relations of their own in
 * Checkly: an alert channel subscription or a private location assignment.
 * The plan folds each relation onto its owner as one change at
 * `/<list>/<key>`, the key a digest of the resource it names
 * (`setIdentityDigest`), with the value `{ <member>: { $ref } | { $id },
 * activated? }`. The owner's `before` holds its live relations as rows.
 */
interface Relation {
  /** The type of the resources the list names. */
  type: 'alert-channel' | 'private-location'
  /** The member of a folded value that names the resource. */
  member: string
  /** The rows of the owner's `before` holding its live relations (only the activated subscriptions). */
  rows: string
  /** The member of a row that holds the resource's physical id. */
  rowId: string
  noun: string
  /** The expression `checkly import` spells an element naming the resource with `physicalId` with. */
  build: (genfile: Parameters<ReferenceBuilder['build']>[0], context: Parameters<ReferenceBuilder['build']>[1],
    physicalId: string) => Value
}

const RELATIONS = {
  alertChannels: {
    type: 'alert-channel',
    member: 'alertChannel',
    rows: 'alertChannelSubscriptions',
    rowId: 'alertChannelId',
    noun: 'alert channel',
    build: (genfile, context, physicalId) => valueForAlertChannelReference(genfile, Number(physicalId), context),
  },
  privateLocations: {
    type: 'private-location',
    member: 'privateLocation',
    rows: 'privateLocationAssignments',
    rowId: 'privateLocationId',
    noun: 'private location',
    build: (genfile, context, physicalId) => valueForPrivateLocationReference(genfile, physicalId, context),
  },
} as const satisfies Record<typeof CHECK_RELATION_KEYS[number] & typeof GROUP_RELATION_KEYS[number], Relation>

type RelationKey = keyof typeof RELATIONS

/**
 * The paths of the changes folded onto its check or group that name the
 * resource the relation `entry` names (`/alertChannels/<key>`, the key a
 * digest of the resource's identity); none when the project does not
 * declare the relation.
 */
function foldedRelationPaths (
  entry: DiffEntry, diff: readonly DiffEntry[], project: Project, ids: PhysicalIds,
): string[] {
  const key = RELATION_LISTS[entry.type]
  const { foldedInto } = entry
  const declared = project.data[entry.type as keyof ProjectData]?.[entry.logicalId] as
    { alertChannelId?: { ref: string }, privateLocationId?: { ref: string } } | undefined
  const ref = key === 'alertChannels' ? declared?.alertChannelId : declared?.privateLocationId
  if (key === undefined || foldedInto === undefined || ref === undefined) {
    return []
  }
  const { type } = RELATIONS[key]
  const physicalId = ids.get(idKey(type, ref.ref))
  const digests = physicalId === undefined
    ? [setIdentityDigest({ $ref: ref.ref })]
    : setIdentities(physicalId, type, ids)
  const owner = diff.find(other => other.type === foldedInto.type && other.logicalId === foldedInto.logicalId)
  return (owner?.changes ?? [])
    .filter(change => relationKey(change) === key && digests.some(digest => digest.startsWith(segmentsOf(change)![1])))
    .map(change => change.path)
}

/** The lists whose elements are relations (`RELATIONS`), which no rule writes. */
export const RELATION_PROPERTIES: readonly string[] = Object.keys(RELATIONS)

/** The list a change's path names a relation of, if it does: `/alertChannels/<key>`. */
function relationKey (change: DiffChange): RelationKey | undefined {
  const segments = segmentsOf(change) ?? []
  return segments.length === 2 && Object.hasOwn(RELATIONS, segments[0]) ? segments[0] as RelationKey : undefined
}

/** The relation lists a construct's class writes. */
function relationKeysOf (construct: Construct): RelationKey[] {
  const written = WRITTEN_BY_CLASS.get(construct.constructor as ConstructClass) ?? []
  return (Object.keys(RELATIONS) as RelationKey[]).filter(key => written.includes(key))
}

/**
 * What a folded relation change asks of the list: an element added in
 * Checkly (`unmanaged`, or a subscription switched on) is added, one
 * Checkly no longer holds is removed, and a subscription switched off in
 * Checkly is removed too, as `checkly import` leaves a switched-off
 * subscription out; the code has no spelling for "subscribed but off".
 * `value` is the folded value that names the resource. Undefined for a
 * change that asks nothing of the code: one only the code made, or a
 * subscription added in Checkly switched off.
 */
function relationAction (change: DiffChange):
  | { action: 'add' | 'remove', value: unknown, switchedOff: boolean }
  | { refused: string }
  | undefined {
  if (change.origin === 'code') {
    return undefined
  }
  if (change.origin === 'unmanaged') {
    return nodeAt(change.before, ['activated']) === false
      ? undefined
      : { action: 'add', value: change.before, switchedOff: false }
  }
  if (change.origin === 'both' && change.remote === undefined) {
    return { refused: 'Checkly did not report the value it holds' }
  }
  const current = reported(change, 'after')
  if (!current.present || current.value === null) {
    return { action: 'remove', value: reported(change, 'before').value, switchedOff: false }
  }
  const switchedOff = nodeAt(current.value, ['activated']) === false
  return { action: switchedOff ? 'remove' : 'add', value: current.value, switchedOff }
}

/**
 * The physical id of the resource a folded relation value names, with how
 * a reason names it, or why it cannot be known: a `$ref` names a construct
 * of the project, whose id the plan (or its `fromId`) carries.
 */
function relationTarget (value: unknown, relation: Relation, ids: PhysicalIds, project: Project):
  | { id: string, label: string }
  | { refused: string } {
  const reference = nodeAt(value, [relation.member])
  const { $id, $ref } = (reference !== null && typeof reference === 'object' ? reference : {}) as
    { $id?: unknown, $ref?: unknown }
  if (typeof $id === 'string' || typeof $id === 'number') {
    return { id: String($id), label: String($id) }
  }
  if (typeof $ref !== 'string') {
    return { refused: `Checkly did not report which ${relation.noun} it is` }
  }
  if (project.data[relation.type][$ref] === undefined) {
    return { refused: `Checkly names the ${relation.noun} '${$ref}', which the project does not declare` }
  }
  const physicalId = ids.get(idKey(relation.type, $ref))
  if (physicalId === undefined) {
    return { refused: `Checkly did not report the id of the ${relation.noun} '${$ref}'` }
  }
  return { id: String(physicalId), label: `'${$ref}'` }
}

/** Whether an entry holds a relation change `relationAction` asks something of: one to write or to refuse. */
function asksOfRelations (entry: DiffEntry): boolean {
  return (entry.changes ?? []).some(change =>
    relationKey(change) !== undefined && relationAction(change) !== undefined)
}

/** A relation change that may be written: what it asks for the resource with physical id `id`. */
interface AskedRelation {
  action: 'add' | 'remove'
  id: string
  /** How a reason or note names the resource. */
  label: string
  switchedOff: boolean
  both: boolean
  /** The folded change that asks it. */
  change: DiffChange
}

interface RelationWork {
  key: RelationKey
  relation: Relation
  asked: AskedRelation[]
  /** The list the construct holds, and the physical id of each of its elements where known. */
  runtime: unknown[]
  held: (string | undefined)[]
}

/**
 * Per list a construct's class writes, the relation changes that may be
 * written (each refused one reported on `context`), the list the construct
 * holds and the physical id of each of its elements (`relationEdits`); a
 * slug name is known only through `locations`.
 */
function relationWork (
  context: EntryContext,
  construct: Construct,
  ids: PhysicalIds,
  project: Project,
  locations: readonly { id: string, slugName: string }[],
): RelationWork[] {
  const { entry } = context
  return relationKeysOf(construct).map(key => {
    const relation: Relation = RELATIONS[key]
    const asked: AskedRelation[] = []
    for (const change of entry.changes ?? []) {
      if (relationKey(change) !== key) {
        continue
      }
      const planned = relationAction(change)
      if (planned === undefined) {
        continue
      }
      if ('refused' in planned) {
        context.skip(planned.refused, key, change)
        continue
      }
      const target = relationTarget(planned.value, relation, ids, project)
      if ('refused' in target) {
        context.skip(`${target.refused}; edit ${key} by hand`, key, change)
        continue
      }
      // Without `before`, Checkly reported nothing but relations added
      // outside the project, and the change is all there is to go by.
      if (entry.before !== undefined) {
        const rows = nodeAt(entry.before, [relation.rows])
        const live = Array.isArray(rows) && rows.some(row => String(nodeAt(row, [relation.rowId])) === target.id)
        if (live !== (planned.action === 'add')) {
          context.skip('Checkly reported two different current values', key, change)
          continue
        }
      }
      asked.push({ ...planned, ...target, both: change.origin === 'both', change })
    }
    // A resource both added and removed (named once by its logical id and
    // once by its physical id) is no current value to write.
    const contested = new Set(asked.filter(one => one.action === 'add')
      .filter(one => asked.some(other => other.action === 'remove' && other.id === one.id)).map(one => one.id))
    contested.forEach(() => context.skip('Checkly reported two different current values', key))
    asked.filter(one => contested.has(one.id)).forEach(one => context.handled(one.change))
    const runtime = (construct as { [K in RelationKey]?: unknown[] })[key] ?? []
    const held = runtime.map(element => {
      if (typeof element === 'string') {
        return locations.find(location => location.slugName === element)?.id
      }
      if (!(element instanceof Construct)) {
        return undefined
      }
      const physicalId = ids.get(idKey(relation.type, element.logicalId))
      return physicalId === undefined ? undefined : String(physicalId)
    })
    return { key, relation, asked: asked.filter(one => !contested.has(one.id)), runtime, held }
  })
}

/** Whether a relation change changes the list: it adds an id the list does not hold, or removes one it does. */
const changesList = (one: AskedRelation, held: readonly (string | undefined)[]): boolean =>
  one.action === 'add' ? !held.includes(one.id) : held.includes(one.id)

/**
 * The list edits of a check's or group's relations that Checkly reports
 * changed (`relationAction`), one per list. The elements of the list the
 * construct holds are known by the physical id of the construct each names
 * (a member by the plan's id for it, a `fromId` by its own) or, for a slug
 * name, of the account's location with that slug. An element added is
 * appended unless the list names it already; every element naming a removed
 * resource goes, and none goes while an element's resource is unknown,
 * which could be the one removed. A change is refused when the owner's
 * `before`, which holds its live relations, disagrees with it.
 */
function relationEdits (
  context: EntryContext,
  construct: Construct,
  ids: PhysicalIds,
  project: Project,
  locations: readonly { id: string, slugName: string }[],
): FileWork['edits'] {
  const owner = context.entry.type === 'check-group' ? 'group' : 'check'
  const edits: FileWork['edits'] = []
  const work = relationWork(context, construct, ids, project, locations)
  for (const { key, relation, asked, runtime, held } of work) {
    let removals = asked.filter(one => one.action === 'remove')
    if (removals.length > 0 && held.includes(undefined)) {
      for (const removal of removals) {
        context.skip(`${key} has an element whose ${relation.noun} this tool cannot tell, which may be the one removed `
          + `in Checkly; remove the ${relation.noun} ${removal.label} by hand`, key, removal.change)
      }
      removals = []
    }
    // A removal of an id the list does not hold is no work of this list's
    // (another construct may declare the relation), so it is not handled;
    // an addition the list holds already is.
    removals = removals.filter(removal => changesList(removal, held))
    asked.filter(one => one.action === 'add').forEach(one => context.handled(one.change))
    removals.forEach(removal => context.handled(removal.change))
    const additions = asked.filter((one, index) => one.action === 'add' && changesList(one, held)
      && asked.findIndex(other => other.action === 'add' && other.id === one.id) === index)
    if (removals.length === 0 && additions.length === 0) {
      continue
    }
    const remove = removals.map(removal => removal.id)
    const add = additions.map(addition => addition.id).sort(compareRelationIds)
    // A list the code does not set is written whole: the construct's list,
    // which its defaults gave it, with the changes made.
    const kept = runtime.flatMap((element, index): (ListElement | undefined)[] => remove.includes(held[index] as string)
      ? []
      : [typeof element === 'string' ? { slug: element } : held[index] === undefined ? undefined : { id: held[index] }])
    const missing: ListChange['missing'] = kept.includes(undefined)
      ? { refused: `${key} is not set in the code, and not every ${relation.noun} the ${owner} has from its defaults `
        + `is known; set ${key} in the code by hand` }
      : [...kept as ListElement[], ...add.map(id => ({ id }))]
    const notes = removals.filter(removal => removal.switchedOff)
      .map(removal => `the ${relation.noun} ${removal.label} was switched off in Checkly, so it is removed`)
    edits.push({
      path: [key],
      value: { add, remove },
      build: (genfile, context, value) => new ArrayValue((value as ListElement[]).map(element =>
        'slug' in element ? new StringValue(element.slug) : relation.build(genfile, context, element.id))),
      list: { noun: relation.noun, held, remove, add, missing },
      replacesLocalEdit: [...removals, ...additions].some(one => one.both),
      notes,
    })
  }
  return edits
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
  const notWritten = NOT_WRITTEN.get(segments[0])
  if (notWritten !== undefined) {
    return notWritten
  }
  return undefined
}

/** The segments of a change's path, or undefined when it is not a property path. */
function segmentsOf (change: DiffChange): string[] | undefined {
  try {
    return pointerSegments(change.path)
  } catch {
    return undefined
  }
}

/**
 * Why the remote changes to a check's incident trigger cannot be written
 * leaf by leaf, if they cannot. Checkly reports the trigger one leaf at a
 * time, so a trigger it added holds every leaf with no previous value and a
 * trigger it removed every leaf with no current one; writing either would
 * mean adding or removing the whole object, with a status page service
 * reference this tool cannot spell. A backend that predates the trigger's
 * settings reports it as one boolean, which holds nothing to write.
 */
function wholeTriggerRefusal (entry: DiffEntry): string | undefined {
  const changes: { change: DiffChange, segments: string[] }[] = []
  for (const change of entry.changes ?? []) {
    if (change.origin !== 'remote' && change.origin !== 'both') {
      continue
    }
    const segments = segmentsOf(change)
    if (segments?.[0] === 'triggerIncident') {
      changes.push({ change, segments })
    }
  }
  if (changes.length === 0) {
    return undefined
  }
  const held = nodeAt(entry.before, ['triggerIncident'])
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

class EntryContext {
  constructor (
    readonly entry: DiffEntry,
    readonly skipped: WriteBackSkip[],
    readonly relations: Set<string> = new Set(),
  ) {}

  /** Reports a refusal; `change`, a folded relation change, is handled by it (`WriteBackPlan.handledRelations`). */
  skip (reason: string, property?: string, change?: DiffChange): void {
    const { type, logicalId } = this.entry
    this.skipped.push(property === undefined ? { type, logicalId, reason } : { type, logicalId, property, reason })
    if (change !== undefined) {
      this.handled(change)
    }
  }

  /** Records a folded relation change as written, refused or already reflected in the code. */
  handled (change: DiffChange): void {
    this.relations.add(relationChangeKey(this.entry, change.path))
  }
}

/** The remote changes of an entry grouped by the construct path they write, or the reasons they cannot be. */
function candidates (
  context: EntryContext, rules: readonly Rule[], construct: Construct | undefined, ids: PhysicalIds,
): Candidate[] {
  const byPath = new Map<string, Candidate>()
  const ruleFor = (segments: readonly string[]): Rule | undefined =>
    rules.find(rule => startsWith(segments, rule.pointer))
  const primaryOf = (rule: Rule): Rule | undefined => rule.companion === undefined
    ? rule
    : rules.find(other => other.companion === undefined && isDeepStrictEqual(other.target, rule.target))
  // The incident trigger is judged as a whole first: when it cannot be
  // written leaf by leaf, it gets one line rather than one per leaf.
  const triggerReason = wholeTriggerRefusal(context.entry)
  if (triggerReason !== undefined) {
    context.skip(triggerReason, 'triggerIncident')
  }
  for (const change of context.entry.changes ?? []) {
    if (change.origin !== 'remote' && change.origin !== 'both') {
      continue
    }
    const segments = segmentsOf(change)
    // A relation is written as an edit of its list (`relationEdits`).
    if (relationKey(change) !== undefined) {
      continue
    }
    if (segments?.[0] === 'triggerIncident'
      && (triggerReason !== undefined || (segments.length === 1 && isNullRoot(change)))) {
      continue
    }
    if (segments === undefined) {
      context.skip('not a property path', change.path)
      continue
    }
    const reason = refusal(change, segments)
    if (reason !== undefined) {
      context.skip(reason, change.path)
      continue
    }
    const rule = ruleFor(segments)
    // A refusing rule has a reason of its own and may have no primary.
    const refused = rule?.refuse?.(context.entry.before)
    if (refused !== undefined) {
      context.skip(refused, change.path)
      continue
    }
    const primary = rule === undefined ? undefined : primaryOf(rule)
    if (rule === undefined || primary === undefined) {
      // An intent on a class that takes none (a heartbeat, SSL or traceroute
      // monitor, which root cause analysis and repair do not read it for) has
      // nothing in the code to hold it; the deploy clears it.
      context.skip(segments[0] === 'intent' && rule === undefined
        ? 'this construct takes no intent; the deploy clears the one Checkly holds'
        : 'not a property this tool can update', change.path)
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
    const rule = segments === undefined ? undefined : ruleFor(segments)
    if (rule === undefined) {
      continue
    }
    for (const candidate of byPath.values()) {
      if (candidate.rule === primaryOf(rule) || (rule.group !== undefined && candidate.rule.group === rule.group)) {
        candidate.local.push(change)
      }
    }
  }
  return visibilityCandidates(context, [...byPath.values()], construct, ids)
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
    context.skip(`your code also changed ${changedLinks.join(', ')} since the last deploy; merge by hand`, VISIBILITY)
    return found.filter(candidate => candidate.rule.group !== VISIBILITY_LINKS)
  }
  const refusal = linksRefusal(context.entry.before)
  if (refusal !== undefined) {
    context.skip(`${refusal}; edit ${VISIBILITY} by hand`, VISIBILITY)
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
function sharedRefusals (skipped: readonly SkippedEdit[], edits: readonly FileWork['edits'][number][]) {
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
 * The value `before` holds at a candidate's path, or the reason it cannot be
 * written: the redaction table blanked something under it, the API withheld
 * it, or a change disagrees with it.
 */
interface Found {
  value: unknown
  helper?: Rule['helper']
  unless?: string[]
  renamedFrom?: string
  literalAlternative?: unknown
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
  if (candidate.local.length > 0) {
    context.skip('your code also changed it since the last deploy; merge by hand', property)
    return undefined
  }
  for (const segments of [rule.pointer, ...(rule.reads ?? [])]) {
    const held = nodeAt(before, segments)
    if (!isDeepStrictEqual(held, nodeAt(blanked, segments))) {
      context.skip('contains a locked or secret value that Checkly does not return', property)
      return undefined
    }
    if (!isUserData(segments.at(-1), held) && withheld(held)) {
      context.skip('contains a value Checkly does not return in full', property)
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
      context.skip('Checkly did not report the value it holds', property)
      return undefined
    }
    const remaining = pointerSegments(change.path).slice(own.pointer.length)
    if (!views.some(view => agrees(change, own, remaining, nodeAt(view, own.pointer), ids))) {
      context.skip('Checkly reported two different current values', property)
      return undefined
    }
  }
  const raw = rule.whole ? before : nodeAt(before, rule.pointer)
  const found: Found = {
    value: rule.reshape === undefined ? raw : rule.reshape(raw),
    helper: rule.helper,
    unless: rule.unless,
    renamedFrom: rule.renamedFrom,
  }
  switch (rule.helper?.kind) {
    case 'frequency':
      // A whole-minute schedule stays a number where the code spells it as
      // one; the helper form is for a sub-minute schedule, or a code that
      // uses the helper already.
      found.value = { frequency: raw, frequencyOffset: nodeAt(before, ['frequencyOffset']) }
      found.literalAlternative = typeof raw === 'number' && raw > 0 ? raw : undefined
      break
    case 'retryStrategy':
      // The construct rejects the condition (see `retryRules`).
      if (!rule.helper.onlyOn) {
        found.value = withoutOnlyOn(raw)
      }
      break
    case 'alertEscalation': {
      const { policy } = rule.helper
      if (nodeAt(before, ['useGlobalAlertSettings']) === true) {
        if (policy !== 'group-v2') {
          context.skip(GLOBAL_POLICY, property)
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
          : 'the group has no alert policy of its own; remove alertEscalationPolicy from the code by hand', property)
        return undefined
      }
      break
    }
    case 'reference':
      // Nothing is ever removed from the code.
      if (raw === null || raw === undefined) {
        context.skip(rule.helper.missing
          ?? `the ${rule.helper.noun} was removed in Checkly; remove ${property} from the code by hand`, property)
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
  /** For a list edit, what it changes in the list (`relationEdits`). */
  list?: ListChange
}

/** The edit for a found value: a literal one, or the helper one the rule asks for. */
function editFor (path: string[], found: Found): SourceEdit | PendingReference {
  const { value, helper, unless, renamedFrom, literalAlternative } = found
  if (helper === undefined) {
    return renamedFrom === undefined ? { path, value } : { path, value, renamedFrom }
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

interface EditMeta {
  replacesLocalEdit: boolean
  group?: string
  /** What the applied line says beside the edit (`WriteBackLine.note`). */
  notes?: string[]
}

interface FileWork {
  /** The names `checkly/constructs` exports for the construct's class. */
  names: ReadonlySet<string>
  context: EntryContext
  edits: ((SourceEdit | PendingReference) & EditMeta)[]
  /**
   * The groups a member of which was refused before rendering, with all
   * their members in order, for the members still to be rendered to learn
   * whether they are left at their default.
   */
  refused: ReadonlyMap<string, string[]>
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
    if (entry.foldedInto !== undefined) {
      return false
    }
    const construct: Construct | undefined = project.data[entry.type as keyof ProjectData]?.[entry.logicalId]
    const rules = construct === undefined ? undefined : RULES_BY_CLASS.get(construct.constructor as ConstructClass)
    if (rules === undefined || construct?.checkFileAbsolutePath === undefined) {
      return false
    }
    // A relation is offered on the change alone (an owner whose only
    // changes are relations added in Checkly has no `before`), when it
    // changes the list. A slug name is known through the account's private
    // locations, which loading the project fetched when any list holds one.
    const context = new EntryContext(entry, [])
    return relationWork(context, construct, ids, project, Session.privateLocations ?? [])
      .some(({ asked, held }) => asked.some(one => changesList(one, held)))
      || (entry.before !== undefined && candidates(context, rules, construct, ids).length > 0)
  })
}

/**
 * The edits of a construct's own properties that Checkly reports changed,
 * read from `before`, with the groups a member of which was refused here
 * (`FileWork.refused`).
 */
function propertyEdits (
  context: EntryContext, rules: readonly Rule[], construct: Construct, ids: PhysicalIds,
): Pick<FileWork, 'edits' | 'refused'> {
  const { entry } = context
  const edits: FileWork['edits'] = []
  if (entry.before === undefined) {
    context.skip('Checkly did not report its current state')
    return { edits, refused: new Map() }
  }
  let blanked: unknown
  try {
    blanked = blankRedacted(entry.before, entry.redactions)
  } catch (err) {
    if (err instanceof UnshapeableError) {
      context.skip('Checkly did not report which of its values are secret')
      return { edits, refused: new Map() }
    }
    throw err
  }
  const found = candidates(context, rules, construct, ids).map(candidate => ({
    candidate, found: valueFor(context, candidate, entry.before, blanked, ids),
  }))
  // A member of a group refused here takes the rest of its group with it,
  // as one the splicer refuses does below. A member that may be left at
  // its default (`together`) is only known to be after rendering, so the
  // splicer drops it instead.
  const membersOf = (group: string) => found.filter(entry => entry.candidate.rule.group === group)
    .map(entry => entry.candidate.rule.target.join('.'))
  const refused = new Map(found.filter(entry => entry.found === undefined)
    .map(entry => entry.candidate.rule.group)
    .filter((group): group is string => group !== undefined)
    .map(group => [group, membersOf(group)]))
  for (const { candidate, found: value } of found) {
    const { group, target, together } = candidate.rule
    if (value === undefined) {
      continue
    }
    if (group !== undefined && refused.has(group) && !together) {
      const others = membersOf(group).filter(member => member !== target.join('.'))
      context.skip(`written together with ${others.join(', ')}`, target.join('.'))
      continue
    }
    edits.push({
      ...editFor(target, value),
      replacesLocalEdit: candidate.changes.some(({ change }) => change.origin === 'both'),
      group,
    })
  }
  return { edits, refused }
}

/**
 * The names of the `nameable` resources among the preview's auxiliary
 * `alert-channel` and `private-location` entries, keyed by id as `nameable`
 * lists them; one without a name is written without one.
 */
function auxiliaryNames (
  auxiliary: readonly AuxiliaryResourceSync[] | undefined,
  nameable: NameableReferences,
): Pick<ReferencedNames, 'alert-channel' | 'private-location'> {
  const names = auxiliaryRelationNames(auxiliary)
  const only = (type: keyof NameableReferences) =>
    Object.fromEntries(Object.entries(names[type]).filter(([id]) => nameable[type].includes(id)))
  return { 'alert-channel': only('alert-channel'), 'private-location': only('private-location') }
}

export async function planWriteBack ({
  diff, project, cwd, auxiliary, nameReferences, files: read = new WriteBackFiles(),
}: WriteBackOptions): Promise<WriteBackPlan> {
  const skipped: WriteBackSkip[] = []
  const handled = new Set<string>()
  const byFile = new Map<string, FileWork[]>()
  const ids = referenceIds(diff, project)

  for (const entry of diff) {
    if (entry.foldedInto !== undefined) {
      continue
    }
    // The changes of the construct's own properties; its relations are
    // folded onto it as changes of their own (`relationEdits`).
    const properties = (entry.changes ?? []).some(change => (change.origin === 'remote' || change.origin === 'both')
      && relationKey(change) === undefined)
    const relations = asksOfRelations(entry)
    if (!properties && !relations) {
      continue
    }
    const context = new EntryContext(entry, skipped, handled)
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
    const { edits, refused }: Pick<FileWork, 'edits' | 'refused'> = properties
      ? propertyEdits(context, rules, construct, ids)
      : { edits: [], refused: new Map() }
    if (relations) {
      // Loading the project fetched the account's private locations when
      // any check's or group's list holds a slug name, defaults included.
      edits.push(...relationEdits(context, construct, ids, project, Session.privateLocations ?? []))
    }
    if (edits.length === 0) {
      continue
    }
    const work = byFile.get(construct.checkFileAbsolutePath) ?? []
    work.push({ names: exportedNamesOf(construct), context, edits, refused })
    byFile.set(construct.checkFileAbsolutePath, work)
  }

  // Read only when a reference is to be written: it reads the files of the
  // constructs a reference could name.
  const references = [...byFile.values()].some(work => work.some(({ edits }) => edits.some(edit => 'build' in edit)))
    ? new WriteBackReferences({ diff, project, cwd, auxiliary, sources: read.sources })
    : undefined
  const nameable = await nameableReferences(byFile, references, read)
  const referencedNames = nameReferences === true ? auxiliaryNames(auxiliary, nameable) : undefined
  const files: WriteBackPlan['files'] = []
  const applied: WriteBackLine[] = []
  const constructs: WriteBackConstruct[] = []
  const imports: WriteBackPlan['imports'] = []
  for (const [filePath, work] of byFile) {
    const file = path.relative(cwd, filePath)
    let text: string
    try {
      text = await read.read(filePath)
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
    for (const { names, context, edits: planned, refused: refusedEarlier } of work) {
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
        const edits = resolveReferences(planned, source, options, references, referencedNames)
        // A member of a group the splicer refuses takes the rest of its group
        // with it: a period without its unit would mean something else. A
        // member left at its default is not written either way.
        let attempt = edits
        let result = applyEdits(source, options, attempt)
        const together: { edit: FileWork['edits'][number], others: string }[] = []
        for (;;) {
          const refused = new Set(result.skipped.map(skip => attempt.find(edit => edit.path === skip.path)?.group)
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
            context.skip(`written together with ${others}`, edit.path.join('.'))
          }
        }
        for (const skip of result.skipped) {
          const refusal = shared.find(refusal => refusal.skips.includes(skip))
          if (refusal === undefined) {
            context.skip(skip.reason, skip.path.join('.'))
          } else if (refusal.skips[0] === skip) {
            context.skip(skip.reason, refusal.property)
          }
        }
        if (result.applied.length === 0) {
          continue
        }
        // What was written must read back as what was meant, or the file is
        // left alone: a splice that produced something else is a bug, and the
        // user's source is not the place to find out.
        const reparsed = findConstructOptions(parseSource(filePath, result.text), logicalId, names)
        for (const edit of result.applied) {
          if (!readsBack(reparsed, edit, result.text)) {
            throw new WriteBackSkipped(`the edited file did not read back as expected at ${edit.path.join('.')}`)
          }
        }
        edited.push({
          file,
          type: context.entry.type,
          logicalId,
          before: linesSpanning(source.text, options.range),
          after: linesSpanning(result.text, reparsed.range),
        })
        text = result.text
        references?.setText(filePath, text)
        added ||= result.imports.length > 0 || (result.unimported?.length ?? 0) > 0
        for (const edit of result.applied) {
          const meta = edits.find(e => e.path === edit.path)
          const notes = meta?.notes ?? []
          lines.push({
            file,
            type: context.entry.type,
            logicalId,
            property: edit.path.join('.'),
            previous: edit.previous,
            rendered: edit.rendered,
            replacesLocalEdit: meta?.replacesLocalEdit ?? false,
            ...notes.length === 0 ? {} : { note: notes.join('; ') },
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
  // Saving a retry strategy in Checkly also moves the legacy `doubleCheck`
  // flag it replaced. Once the strategy itself is written, telling the user
  // to set it by hand would be wrong.
  const wroteRetryStrategy = (skip: WriteBackSkip) => applied.some(line =>
    line.type === skip.type && line.logicalId === skip.logicalId && line.property === 'retryStrategy')
  const reported = skipped.filter(skip => !(skip.property === '/doubleCheck' && wroteRetryStrategy(skip)))
  // A relation entry is handled when every change folded onto its owner
  // for it is.
  const handledRelations = new Set(diff.flatMap(entry => {
    const paths = entry.foldedInto === undefined ? [] : foldedRelationPaths(entry, diff, project, ids)
    const owner = entry.foldedInto
    return owner !== undefined && paths.length > 0 && paths.every(path => handled.has(relationChangeKey(owner, path)))
      ? [`${entry.type}:${entry.logicalId}`]
      : []
  }))
  return { files, applied, constructs, skipped: reported, imports, handledRelations, nameable }
}

/**
 * The ids the new elements of the planned list edits spell as `fromId()`:
 * those appended to a list, and every element of a list the code does not
 * set yet, which is written whole. A construct of the project is written by
 * its variable and needs no name. Whether the code sets a list is read from
 * the construct's file; one that cannot be read is edited by no one, and
 * asks for nothing.
 */
async function nameableReferences (
  byFile: ReadonlyMap<string, readonly FileWork[]>,
  references: WriteBackReferences | undefined,
  read: WriteBackFiles,
): Promise<NameableReferences> {
  const ids: NameableReferences = { 'alert-channel': [], 'private-location': [] }
  if (references === undefined) {
    return ids
  }
  for (const [filePath, work] of byFile) {
    let source: ParsedSource | undefined
    const sets = async (names: ReadonlySet<string>, logicalId: string, key: string): Promise<boolean> => {
      try {
        source ??= parseSource(filePath, await read.read(filePath))
        const options = findConstructOptions(source, logicalId, names)
        return resolvePath(options, [key], { replaceable: () => true, replaceNull: true, shorthand: true }).kind
          !== 'missing'
      } catch {
        return true
      }
    }
    for (const { names, context, edits } of work) {
      for (const edit of edits) {
        const list = 'build' in edit ? edit.list : undefined
        const relation = RELATIONS[edit.path[0] as RelationKey] as Relation | undefined
        if (list === undefined || relation === undefined) {
          continue
        }
        const { add, missing } = list
        const whole = 'refused' in missing || await sets(names, context.entry.logicalId, edit.path[0])
          ? []
          : missing.flatMap(element => 'id' in element ? [element.id] : [])
        for (const id of [...add, ...whole]) {
          if (!references.isMember(relation.type, id) && !ids[relation.type].includes(id)) {
            ids[relation.type].push(id)
          }
        }
      }
    }
  }
  return ids
}

/**
 * The edits of one construct with its references ready to build, on the
 * codegen context of the construct as it sits in `source`.
 */
function resolveReferences (
  planned: FileWork['edits'],
  source: ParsedSource,
  options: TSESTree.ObjectExpression,
  references: WriteBackReferences | undefined,
  referencedNames: ReferencedNames | undefined,
): (SourceEdit & EditMeta)[] {
  let construct: ReturnType<WriteBackReferences['forConstruct']> | undefined
  return planned.map(edit => {
    if (!('build' in edit)) {
      return edit
    }
    if (references === undefined) {
      throw new Error('a reference edit was planned without the project\'s references')
    }
    construct ??= references.forConstruct(source, options, referencedNames)
    const { path, value, build, list, ...meta } = edit
    const reference = { context: construct.context, friends: construct.friends, build }
    return list === undefined
      ? { path, value, ...meta, helper: 'reference' as const, reference }
      : { path, value, ...meta, helper: 'list' as const, reference, list }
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
