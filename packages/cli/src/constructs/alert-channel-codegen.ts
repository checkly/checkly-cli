import { Codegen, Context, namedReference } from './internal/codegen/index.js'
import { Program, GeneratedFile, ObjectValueBuilder, expr, ident, Value } from '../sourcegen/index.js'

import { EmailAlertChannelCodegen } from './email-alert-channel-codegen.js'
import { OpsgenieAlertChannelCodegen } from './opsgenie-alert-channel-codegen.js'
import { PagerdutyAlertChannelCodegen } from './pagerduty-alert-channel-codegen.js'
import { PhoneCallAlertChannelCodegen } from './phone-call-alert-channel-codegen.js'
import { SlackAlertChannelCodegen } from './slack-alert-channel-codegen.js'
import { SlackAppAlertChannelCodegen } from './slack-app-alert-channel-codegen.js'
import { SmsAlertChannelCodegen } from './sms-alert-channel-codegen.js'
import { WebhookAlertChannelCodegen } from './webhook-alert-channel-codegen.js'

export type AlertChannelType =
  'CALL'
  | 'EMAIL'
  | 'OPSGENIE'
  | 'PAGERDUTY'
  | 'SLACK'
  | 'SLACK_APP'
  | 'SMS'
  | 'WEBHOOK'

export interface AlertChannelResource {
  id: number
  type: AlertChannelType
  sendRecovery: boolean
  sendFailure: boolean
  sendDegraded: boolean
  sslExpiry: boolean
  sslExpiryThreshold: number
  sendErrorGroupCreated?: boolean | null
  sendErrorGroupRegression?: boolean | null
  sendErrorGroupResolved?: boolean | null
}

/** The Errors flags as the API reports them, and the construct props they are written as. */
export const ERRORS_NOTIFICATION_PROPS = [
  ['sendErrorGroupCreated', 'sendErrorCreated'],
  ['sendErrorGroupRegression', 'sendErrorRegression'],
  ['sendErrorGroupResolved', 'sendErrorResolved'],
] as const

/**
 * The props every alert channel shares. One is left out when it holds the
 * construct's default, unless the code being rendered spells it out
 * (`context.spelledOut`).
 */
export function buildAlertChannelProps (
  builder: ObjectValueBuilder,
  resource: AlertChannelResource,
  context: Context,
): void {
  // The default value for sendRecovery is true, only include if false.
  if (resource.sendRecovery !== undefined && (!resource.sendRecovery || context.spelledOut('sendRecovery'))) {
    builder.boolean('sendRecovery', resource.sendRecovery)
  }

  // The default value for sendFailure is true, only include if false.
  if (resource.sendFailure !== undefined && (!resource.sendFailure || context.spelledOut('sendFailure'))) {
    builder.boolean('sendFailure', resource.sendFailure)
  }

  // The default value for sendDegraded is false, only include if true.
  if (resource.sendDegraded !== undefined && (resource.sendDegraded || context.spelledOut('sendDegraded'))) {
    builder.boolean('sendDegraded', resource.sendDegraded)
  }

  // The default value for sslExpiry is false, only include if true.
  if (resource.sslExpiry !== undefined && (resource.sslExpiry || context.spelledOut('sslExpiry'))) {
    builder.boolean('sslExpiry', resource.sslExpiry)
  }

  // The default value for sslExpiryThreshold is 30, only include if other.
  if (resource.sslExpiryThreshold !== undefined
    && (resource.sslExpiryThreshold !== 30 || context.spelledOut('sslExpiryThreshold'))) {
    builder.number('sslExpiryThreshold', resource.sslExpiryThreshold)
  }

  // SMS and phone call channels never receive Errors notifications, so their
  // constructs have no Errors props; a value stored for one has no effect.
  if (resource.type === 'SMS' || resource.type === 'CALL') {
    return
  }

  // The Errors flags have no fixed default (null means Checkly's default),
  // so only a stored value is included. The API reports them under their
  // first names; the code spells them with the new ones.
  for (const [key, prop] of ERRORS_NOTIFICATION_PROPS) {
    const value = resource[key]
    if (value !== undefined && value !== null) {
      builder.boolean(prop, value)
    }
  }
}

const construct = 'AlertChannel'

/**
 * A `fromId()` reference, with the resource's name as a trailing comment
 * when it is known (see `namedReference`).
 */
export function valueForAlertChannelFromId (genfile: GeneratedFile, physicalId: number, name?: string): Value {
  genfile.namedImport(construct, 'checkly/constructs')

  return namedReference(expr(ident(construct), builder => {
    builder.member(ident('fromId'))
    builder.call(builder => {
      builder.number(physicalId)
    })
  }), name)
}

/**
 * A reference to the alert channel `physicalId` for an `alertChannels` list
 * in `genfile`, in order of preference: the variable of the alert channel
 * generated in this run, the project's own export of it (a friend), or
 * `fromId()` with its name as a trailing comment. Any failed lookup falls
 * through to the next.
 */
export function valueForAlertChannelReference (genfile: GeneratedFile, physicalId: number, context: Context): Value {
  try {
    return context.importVariable(context.lookupAlertChannel(physicalId), genfile)
  } catch {
    try {
      return context.importFriendVariable(context.lookupFriendAlertChannel(physicalId), genfile)
    } catch {
      return valueForAlertChannelFromId(genfile, physicalId, context.referencedName('alert-channel', physicalId))
    }
  }
}

export class AlertChannelCodegen extends Codegen<AlertChannelResource> {
  phoneCallCodegen: PhoneCallAlertChannelCodegen
  emailCodegen: EmailAlertChannelCodegen
  opsgenieCodegen: OpsgenieAlertChannelCodegen
  pagerdutyCodegen: PagerdutyAlertChannelCodegen
  slackCodegen: SlackAlertChannelCodegen
  slackAppCodegen: SlackAppAlertChannelCodegen
  smsCodegen: SmsAlertChannelCodegen
  webhookCodegen: WebhookAlertChannelCodegen
  codegensByType: Record<AlertChannelType, Codegen<any>>

  constructor (program: Program) {
    super(program)
    this.phoneCallCodegen = new PhoneCallAlertChannelCodegen(program)
    this.emailCodegen = new EmailAlertChannelCodegen(program)
    this.opsgenieCodegen = new OpsgenieAlertChannelCodegen(program)
    this.pagerdutyCodegen = new PagerdutyAlertChannelCodegen(program)
    this.slackCodegen = new SlackAlertChannelCodegen(program)
    this.slackAppCodegen = new SlackAppAlertChannelCodegen(program)
    this.smsCodegen = new SmsAlertChannelCodegen(program)
    this.webhookCodegen = new WebhookAlertChannelCodegen(program)

    this.codegensByType = {
      CALL: this.phoneCallCodegen,
      EMAIL: this.emailCodegen,
      OPSGENIE: this.opsgenieCodegen,
      PAGERDUTY: this.pagerdutyCodegen,
      SLACK: this.slackCodegen,
      SLACK_APP: this.slackAppCodegen,
      SMS: this.smsCodegen,
      WEBHOOK: this.webhookCodegen,
    }
  }

  // Own keys only: a type named after an `Object.prototype` member
  // (`constructor`, `toString`) is as unsupported as any other.
  #codegenFor (type: string): Codegen<any> | undefined {
    return Object.hasOwn(this.codegensByType, type)
      ? this.codegensByType[type as AlertChannelType]
      : undefined
  }

  describe (resource: AlertChannelResource): string {
    const codegen = this.#codegenFor(resource.type)
    if (codegen === undefined) {
      throw new Error(`Unable to describe unsupported alert channel type '${resource.type}'.`)
    }

    return codegen.describe(resource)
  }

  prepare (logicalId: string, resource: AlertChannelResource, context: Context): void {
    const codegen = this.#codegenFor(resource.type)
    if (codegen === undefined) {
      throw new Error(`Unable to generate code for unsupported alert channel type '${resource.type}'.`)
    }

    codegen.prepare(logicalId, resource, context)
  }

  gencode (logicalId: string, resource: AlertChannelResource, context: Context): void {
    const codegen = this.#codegenFor(resource.type)
    if (codegen === undefined) {
      throw new Error(`Unable to generate code for unsupported alert channel type '${resource.type}'.`)
    }

    codegen.gencode(logicalId, resource, context)
  }
}
