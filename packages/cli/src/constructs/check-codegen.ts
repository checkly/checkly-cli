import { Codegen, Context, type ProjectDefaults } from './internal/codegen/index.js'
import { Program, ObjectValueBuilder, GeneratedFile } from '../sourcegen/index.js'
import { AlertEscalationResource, hasEscalationPolicy, valueForAlertEscalation } from './alert-escalation-policy-codegen.js'
import { ApiCheckCodegen, ApiCheckResource } from './api-check-codegen.js'
import { BrowserCheckCodegen, BrowserCheckResource } from './browser-check-codegen.js'
import { CheckGroupCodegen, valueForCheckGroupFromId } from './check-group-codegen.js'
import { EnvironmentVariable } from './environment-variable.js'
import { FrequencyResource, valueForFrequency } from './frequency-codegen.js'
import { HeartbeatMonitorCodegen, HeartbeatMonitorResource } from './heartbeat-monitor-codegen.js'
import { valueForKeyValuePair } from './key-value-pair-codegen.js'
import { MultiStepCheckCodegen, MultiStepCheckResource } from './multi-step-check-codegen.js'
import { PlaywrightCheckCodegen, PlaywrightCheckResource } from './playwright-check-codegen.js'
import { RetryStrategyResource, valueForRetryStrategy } from './retry-strategy-codegen.js'
import { TcpMonitorCodegen, TcpMonitorResource } from './tcp-monitor-codegen.js'
import { UrlMonitorCodegen, UrlMonitorResource } from './url-monitor-codegen.js'
import { valueForPrivateLocationReference } from './private-location-codegen.js'
import { valueForAlertChannelFromId } from './alert-channel-codegen.js'
import { DnsMonitorCodegen, DnsMonitorResource } from './dns-monitor-codegen.js'
import { IcmpMonitorCodegen, IcmpMonitorResource } from './icmp-monitor-codegen.js'
import { GrpcMonitorCodegen, GrpcMonitorResource } from './grpc-monitor-codegen.js'
import { SslMonitorCodegen, SslMonitorResource } from './ssl-monitor-codegen.js'
import { TracerouteMonitorCodegen, TracerouteMonitorResource } from './traceroute-monitor-codegen.js'
import type { CheckConfigDefaults } from '../services/checkly-config-loader.js'
import { ConfigDefaultsGetter, makeConfigDefaultsGetter } from './check-config.js'
import { isRetiredRegion } from '../helpers/constants.js'
import { valueForStatusPageServiceReference } from './status-page-service-codegen.js'

/**
 * Intent shape returned by the checks resource API.
 *
 * Construct code generation adapts this wire representation to typed intent
 * constraints so exported resources round-trip through Monitoring as Code.
 */
export interface CheckIntentResource {
  goal: string
  constraints?: Array<{
    type: 'REQUIRED_OUTCOME' | 'MUST_PRESERVE'
    statement: string
  }>
  /** Compatibility with import plans created before construct-shaped intent was deployed. */
  requiredOutcomes?: string[]
  /** Compatibility with import plans created before construct-shaped intent was deployed. */
  mustPreserve?: string[]
}

/**
 * The constraints of an intent as the construct spells them, from either form
 * the import format may carry: the `constraints` list itself, or the two
 * outcome lists Checkly stores (`requiredOutcomes`, `mustPreserve`), required
 * outcomes first.
 */
export function intentConstraints (intent: CheckIntentResource): NonNullable<CheckIntentResource['constraints']> {
  return intent.constraints ?? [
    ...(intent.requiredOutcomes ?? []).map(statement => ({ type: 'REQUIRED_OUTCOME' as const, statement })),
    ...(intent.mustPreserve ?? []).map(statement => ({ type: 'MUST_PRESERVE' as const, statement })),
  ]
}

export interface CheckResource {
  id: string
  checkType: string
  name: string
  description?: string | null
  intent?: CheckIntentResource | null
  aiAutoRepairEnabled?: boolean | null
  activated?: boolean
  muted?: boolean
  // Handled by the backend which creates the appropriate retryStrategy.
  // doubleCheck?: boolean
  shouldFail?: boolean
  locations?: string[]
  tags?: string[]
  frequency?: number | FrequencyResource
  frequencyOffset?: number
  groupId?: number
  alertSettings?: AlertEscalationResource | null
  useGlobalAlertSettings?: boolean | null
  testOnly?: boolean
  retryStrategy?: RetryStrategyResource
  runParallel?: boolean | null
  /**
   * The incident a failure of the check opens on a status page service, or
   * `null` when it opens none. Import plans stored before Checkly reported
   * the trigger's settings carry only whether one is set, as a boolean,
   * which is not enough to write the trigger.
   */
  triggerIncident?: IncidentTriggerResource | boolean | null
}

export interface IncidentTriggerResource {
  serviceId: string
  severity: 'MINOR' | 'MEDIUM' | 'MAJOR' | 'CRITICAL'
  name: string
  description: string
  notifySubscribers: boolean
}

/**
 * Options controlling which common check fields `buildCheckProps` emits.
 *
 * The defaults match the historical behavior — every field is emitted if
 * the resource provides it. Individual check types can opt out of specific
 * fields when their construct's props type does not accept them.
 */
export interface BuildCheckPropsOptions {
  /**
   * Skip emitting the `intent` property for constructs that do not support it.
   */
  skipIntent?: boolean

  /**
   * Emit `aiAutoRepairEnabled` for constructs that support automatic check
   * repair. Browser and MultiStep checks are the only current consumers.
   */
  includeAutomaticCheckRepair?: boolean

  /**
   * Emit `shouldFail` for constructs that support it. ApiCheck, UrlMonitor
   * and TcpMonitor are the only current consumers.
   */
  includeShouldFail?: boolean

  /**
   * Shared props the construct's own props type omits, which are never
   * generated whatever the row or a project default holds.
   */
  omit?: readonly OmittableCheckProp[]
}

export type OmittableCheckProp = 'retryStrategy'

/**
 * The project-level defaults a construct of the given check type falls back
 * to for a prop it is not given, through the same getter and in the same
 * order the constructs use (`Check`, `BrowserCheck` and `MultiStepCheck`
 * each build theirs in `configDefaultsGetter`): the type's own
 * `checkly.config` section first, then the shared `checks` section. A group's
 * check defaults, which sit in the constructs' chains too, carry only
 * `frequency`, which this lookup never asks for.
 *
 * `undefined` when the project is unknown (`ContextOptions.projectDefaults`
 * is absent): any of the defaults could then be set, so no omission is safe.
 */
export function projectDefaultsFor (
  checkType: string,
  projectDefaults: ProjectDefaults | undefined,
): ConfigDefaultsGetter<CheckConfigDefaults> | undefined {
  if (projectDefaults === undefined) {
    return undefined
  }
  const { checks, browserChecks, multiStepChecks } = projectDefaults
  switch (checkType) {
    case 'BROWSER':
      return makeConfigDefaultsGetter(browserChecks, checks)
    case 'MULTI_STEP':
      return makeConfigDefaultsGetter(multiStepChecks, checks)
    default:
      return makeConfigDefaultsGetter(checks)
  }
}

/**
 * Whether a project default could fill in a list the row leaves empty: always
 * when the project is unknown, else when the default holds any entries.
 */
function defaultCouldFill (
  defaults: ConfigDefaultsGetter<CheckConfigDefaults> | undefined,
  prop: 'alertChannels' | 'privateLocations' | 'environmentVariables',
): boolean {
  return defaults === undefined || (defaults(prop) ?? []).length > 0
}

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index])

export function buildCheckProps (
  program: Program,
  genfile: GeneratedFile,
  builder: ObjectValueBuilder,
  resource: CheckResource,
  context: Context,
  options: BuildCheckPropsOptions = {},
): void {
  builder.string('name', resource.name, { order: -1000 })

  if (resource.description != null) {
    builder.string('description', resource.description)
  }

  if (!options.skipIntent && resource.intent != null) {
    const intent = resource.intent
    builder.object('intent', builder => {
      builder.string('goal', intent.goal)

      const constraints = intentConstraints(intent)
      if (constraints.length > 0) {
        builder.array('constraints', builder => {
          for (const constraint of constraints) {
            builder.object(builder => {
              builder.string('type', constraint.type)
              builder.string('statement', constraint.statement)
            })
          }
        })
      }
    })
  }

  // Null inherits the account setting, which is what an unset property means
  // too, so only an override is written.
  if (options.includeAutomaticCheckRepair && typeof resource.aiAutoRepairEnabled === 'boolean') {
    builder.boolean('aiAutoRepairEnabled', resource.aiAutoRepairEnabled)
  }

  // For activated, muted, shouldFail, locations and tags, a prop is left out
  // only when the construct would fill in the row's value by itself: from
  // the project config when it names one, else the backend default. A row
  // that differs from that is generated explicitly, even when it holds the
  // backend default, so an import does not hand the check to a project-wide
  // setting it never had. A prop the code being rendered spells out
  // (`context.spelledOut`) is generated whatever its value, and so is every
  // one of them when the project is unknown (`context.projectDefaults` is
  // absent). alertChannels, privateLocations and environmentVariables are
  // one-directional: never left out when the row holds any (a value
  // comparison against constructs or key/value/locked/secret objects is not
  // attempted), and spelled out as empty when the project default would
  // otherwise fill them, or might. retryStrategy and frequency are always
  // generated, and so is a stored runtimeId. A project default for
  // alertEscalationPolicy, or for runtimeId on a check that stores none,
  // still applies to the generated check: the construct has no way to say
  // "the global policy" or "the account runtime".
  const defaults = projectDefaultsFor(resource.checkType, context.projectDefaults)
  // Whether to write a prop even when its value is the one the construct
  // would fill in by itself.
  const spelledOut = (prop: string) => defaults === undefined || context.spelledOut(prop)
  const omitted = new Set<OmittableCheckProp>(options.omit ?? [])

  if (resource.activated !== undefined
    && (resource.activated !== (defaults?.('activated') ?? true) || spelledOut('activated'))) {
    builder.boolean('activated', resource.activated)
  }

  if (resource.muted !== undefined && (resource.muted !== (defaults?.('muted') ?? false) || spelledOut('muted'))) {
    builder.boolean('muted', resource.muted)
  }

  if (
    options.includeShouldFail
    && resource.shouldFail !== undefined
    && (resource.shouldFail !== (defaults?.('shouldFail') ?? false) || spelledOut('shouldFail'))
  ) {
    builder.boolean('shouldFail', resource.shouldFail)
  }

  if (resource.locations) {
    /**
     * A retired location no longer type-checks or validates, so the generated
     * code leaves it out, before the comparison with the project default.
     */
    const locations = resource.locations.filter(location => !isRetiredRegion(location))
    const implied = defaults?.('locations') ?? []
    if (!sameList(locations, implied) || spelledOut('locations')) {
      builder.array('locations', builder => {
        for (const location of locations) {
          builder.string(location)
        }
      })
    }
  }

  const privateLocationIds = (() => {
    try {
      return context.lookupCheckPrivateLocations(resource.id)
    } catch {
      return
    }
  })()

  if (privateLocationIds === undefined) {
    // No assignment on the row; spelled out as none only when the project
    // config would otherwise assign some, or might.
    if (defaultCouldFill(defaults, 'privateLocations')) {
      builder.array('privateLocations', () => {})
    }
  } else {
    builder.array('privateLocations', builder => {
      for (const privateLocationId of privateLocationIds) {
        builder.value(valueForPrivateLocationReference(genfile, privateLocationId, context))
      }
    })
  }

  if (resource.tags) {
    const tags = resource.tags
    if (!sameList(tags, defaults?.('tags') ?? []) || spelledOut('tags')) {
      builder.array('tags', builder => {
        for (const tag of tags) {
          builder.string(tag)
        }
      })
    }
  }

  if (resource.frequency !== undefined) {
    if (typeof resource.frequency === 'number') {
      builder.value('frequency', valueForFrequency(genfile, {
        frequency: resource.frequency,
        frequencyOffset: resource.frequencyOffset,
      }))
    } else {
      builder.value('frequency', valueForFrequency(genfile, resource.frequency))
    }
  }

  if (resource.groupId) {
    try {
      const groupVariable = context.lookupCheckGroup(resource.groupId)
      const id = context.importVariable(groupVariable, genfile)
      builder.value('group', id)
    } catch {
      try {
        const groupVariable = context.lookupFriendCheckGroup(resource.groupId)
        const id = context.importFriendVariable(groupVariable, genfile)
        builder.value('group', id)
      } catch {
        builder.value('group', valueForCheckGroupFromId(
          genfile,
          resource.groupId,
          context.referencedName('check-group', resource.groupId),
        ))
      }
    }
  }

  const alertChannelIds = (() => {
    try {
      return context.lookupCheckAlertChannels(resource.id)
    } catch {
      return
    }
  })()

  if (alertChannelIds === undefined) {
    // No subscription on the row; spelled out as none only when the project
    // config would otherwise subscribe the check, or might.
    if (defaultCouldFill(defaults, 'alertChannels')) {
      builder.array('alertChannels', () => {})
    }
  } else {
    builder.array('alertChannels', builder => {
      for (const alertChannelId of alertChannelIds) {
        try {
          const alertChannelVariable = context.lookupAlertChannel(alertChannelId)
          const id = context.importVariable(alertChannelVariable, genfile)
          builder.value(id)
        } catch {
          try {
            const alertChannelVariable = context.lookupFriendAlertChannel(alertChannelId)
            const id = context.importFriendVariable(alertChannelVariable, genfile)
            builder.value(id)
          } catch {
            builder.value(valueForAlertChannelFromId(
              genfile,
              alertChannelId,
              context.referencedName('alert-channel', alertChannelId),
            ))
          }
        }
      }
    })
  }

  // The construct derives `useGlobalAlertSettings` as "no policy given", so a
  // check on the global policy must generate none whatever its stored
  // settings hold (the column keeps the last policy, or the empty object it
  // defaults to). A check flagged as owning a policy that is empty has
  // nothing to keep either, and comes back on the global policy.
  if (resource.useGlobalAlertSettings !== true && hasEscalationPolicy(resource.alertSettings)) {
    builder.value('alertEscalationPolicy', valueForAlertEscalation(genfile, resource.alertSettings))
  }

  if (resource.testOnly !== undefined && (resource.testOnly !== false || context.spelledOut('testOnly'))) {
    builder.boolean('testOnly', resource.testOnly)
  }

  if (!omitted.has('retryStrategy')) {
    builder.value('retryStrategy', valueForRetryStrategy(
      genfile,
      resource.retryStrategy,
      context.spelledOutUnder('retryStrategy'),
    ))
  }

  if (resource.runParallel != null
    && (resource.runParallel !== false || context.spelledOut('runParallel'))) {
    builder.boolean('runParallel', resource.runParallel)
  }

  const triggerIncident = resource.triggerIncident
  if (typeof triggerIncident === 'object' && triggerIncident !== null) {
    builder.object('triggerIncident', builder => {
      builder.value('service', valueForStatusPageServiceReference(genfile, triggerIncident.serviceId, context))
      builder.string('severity', triggerIncident.severity)
      builder.string('name', triggerIncident.name)
      builder.string('description', triggerIncident.description)
      builder.boolean('notifySubscribers', triggerIncident.notifySubscribers)
    })
  }
}

export interface RuntimeCheckResource extends CheckResource {
  runtimeId?: string
  environmentVariables?: EnvironmentVariable[]
}

export function buildRuntimeCheckProps (
  program: Program,
  genfile: GeneratedFile,
  builder: ObjectValueBuilder,
  resource: RuntimeCheckResource,
  context: Context,
  options: BuildCheckPropsOptions = {},
): void {
  buildCheckProps(program, genfile, builder, resource, context, options)

  if (resource.runtimeId) {
    builder.string('runtimeId', resource.runtimeId)
  }

  if (resource.environmentVariables) {
    const variables = resource.environmentVariables
    // An empty list is spelled out when the project config would otherwise
    // fill it, or might.
    const defaults = projectDefaultsFor(resource.checkType, context.projectDefaults)
    if (variables.length > 0 || defaultCouldFill(defaults, 'environmentVariables')) {
      builder.array('environmentVariables', builder => {
        for (const variable of variables) {
          builder.value(valueForKeyValuePair(program, genfile, context, variable, 'environmentVariables'))
        }
      })
    }
  }
}

/**
 * Check types `checkly import` refuses, with the reason it gives. A check of
 * such a type is defined by an uploaded code bundle, which an import plan
 * cannot hand back as source, so the import refuses the resource instead of
 * writing a construct without its files into the project (the API leaves
 * such checks out of import plans as well).
 *
 * Their codegen still serves the deploy preview and the export entries of
 * `checkly/codegen`, which opt out of the refusal
 * (`GenerateIntoProgramOptions.generateImportRefusedCheckTypes`).
 */
export const IMPORT_REFUSED_CHECK_TYPES: ReadonlyMap<string, string> = new Map([
  ['PLAYWRIGHT', 'Playwright check suites cannot be imported: their code bundle cannot be unpacked as source.'],
])

export class CheckCodegen extends Codegen<CheckResource> {
  apiCheckCodegen: ApiCheckCodegen
  browserCheckCodegen: BrowserCheckCodegen
  checkGroupCodegen: CheckGroupCodegen
  heartbeatMonitorCodegen: HeartbeatMonitorCodegen
  multiStepCheckCodegen: MultiStepCheckCodegen
  playwrightCheckCodegen: PlaywrightCheckCodegen
  tcpMonitorCodegen: TcpMonitorCodegen
  urlMonitorCodegen: UrlMonitorCodegen
  dnsMonitorCodegen: DnsMonitorCodegen
  icmpMonitorCodegen: IcmpMonitorCodegen
  grpcMonitorCodegen: GrpcMonitorCodegen
  sslMonitorCodegen: SslMonitorCodegen
  tracerouteMonitorCodegen: TracerouteMonitorCodegen

  constructor (program: Program) {
    super(program)
    this.apiCheckCodegen = new ApiCheckCodegen(program)
    this.browserCheckCodegen = new BrowserCheckCodegen(program)
    this.checkGroupCodegen = new CheckGroupCodegen(program)
    this.heartbeatMonitorCodegen = new HeartbeatMonitorCodegen(program)
    this.multiStepCheckCodegen = new MultiStepCheckCodegen(program)
    this.playwrightCheckCodegen = new PlaywrightCheckCodegen(program)
    this.tcpMonitorCodegen = new TcpMonitorCodegen(program)
    this.urlMonitorCodegen = new UrlMonitorCodegen(program)
    this.dnsMonitorCodegen = new DnsMonitorCodegen(program)
    this.icmpMonitorCodegen = new IcmpMonitorCodegen(program)
    this.grpcMonitorCodegen = new GrpcMonitorCodegen(program)
    this.sslMonitorCodegen = new SslMonitorCodegen(program)
    this.tracerouteMonitorCodegen = new TracerouteMonitorCodegen(program)
  }

  describe (resource: CheckResource): string {
    const { checkType } = resource

    switch (checkType) {
      case 'BROWSER':
        return this.browserCheckCodegen.describe(resource as BrowserCheckResource)
      case 'API':
        return this.apiCheckCodegen.describe(resource as ApiCheckResource)
      case 'TCP':
        return this.tcpMonitorCodegen.describe(resource as TcpMonitorResource)
      case 'MULTI_STEP':
        return this.multiStepCheckCodegen.describe(resource as MultiStepCheckResource)
      case 'PLAYWRIGHT':
        return this.playwrightCheckCodegen.describe(resource as PlaywrightCheckResource)
      case 'HEARTBEAT':
        return this.heartbeatMonitorCodegen.describe(resource as HeartbeatMonitorResource)
      case 'URL':
        return this.urlMonitorCodegen.describe(resource as UrlMonitorResource)
      case 'DNS':
        return this.dnsMonitorCodegen.describe(resource as DnsMonitorResource)
      case 'ICMP':
        return this.icmpMonitorCodegen.describe(resource as IcmpMonitorResource)
      case 'GRPC':
        return this.grpcMonitorCodegen.describe(resource as GrpcMonitorResource)
      case 'SSL':
        return this.sslMonitorCodegen.describe(resource as SslMonitorResource)
      case 'TRACEROUTE':
        return this.tracerouteMonitorCodegen.describe(resource as TracerouteMonitorResource)
      default:
        throw new Error(`Unable to describe unsupported check type '${checkType}'.`)
    }
  }

  gencode (logicalId: string, resource: CheckResource, context: Context): void {
    const { checkType } = resource

    switch (checkType) {
      case 'BROWSER':
        this.browserCheckCodegen.gencode(logicalId, resource as BrowserCheckResource, context)
        return
      case 'API':
        this.apiCheckCodegen.gencode(logicalId, resource as ApiCheckResource, context)
        return
      case 'TCP':
        this.tcpMonitorCodegen.gencode(logicalId, resource as TcpMonitorResource, context)
        return
      case 'MULTI_STEP':
        this.multiStepCheckCodegen.gencode(logicalId, resource as MultiStepCheckResource, context)
        return
      case 'PLAYWRIGHT':
        this.playwrightCheckCodegen.gencode(logicalId, resource as PlaywrightCheckResource, context)
        return
      case 'HEARTBEAT':
        this.heartbeatMonitorCodegen.gencode(logicalId, resource as HeartbeatMonitorResource, context)
        return
      case 'URL':
        this.urlMonitorCodegen.gencode(logicalId, resource as UrlMonitorResource, context)
        return
      case 'DNS':
        this.dnsMonitorCodegen.gencode(logicalId, resource as DnsMonitorResource, context)
        return
      case 'ICMP':
        this.icmpMonitorCodegen.gencode(logicalId, resource as IcmpMonitorResource, context)
        return
      case 'GRPC':
        this.grpcMonitorCodegen.gencode(logicalId, resource as GrpcMonitorResource, context)
        return
      case 'SSL':
        this.sslMonitorCodegen.gencode(logicalId, resource as SslMonitorResource, context)
        return
      case 'TRACEROUTE':
        this.tracerouteMonitorCodegen.gencode(logicalId, resource as TracerouteMonitorResource, context)
        return
      default:
        throw new Error(`Unable to generate code for unsupported check type '${checkType}'.`)
    }
  }
}
