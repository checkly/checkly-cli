import { AlertChannel, AlertChannelProps, ErrorsNotificationProps } from './alert-channel.js'
import { AlertChannelIntegration, OPSGENIE_INTEGRATION } from './internal/integrations.js'
import { Session } from './session.js'

export type OpsgeniePriority = 'P1' | 'P2' | 'P3' | 'P4' | 'P5'

export type OpsgenieRegion = 'EU' | 'US'

export interface OpsgenieAlertChannelProps extends AlertChannelProps, ErrorsNotificationProps {
  /**
   * Friendly name to recognise the integration.
   */
  name: string
  /**
   * An API key for your Opsgenie account. See our
   * {@link https://www.checklyhq.com/docs/integrations/incident-management/opsgenie/ | docs on where to create this API key}
   */
  apiKey: string
  /**
   * Configure the Opsgenie location, either `EU` or `US`.
   */
  region: OpsgenieRegion
  /**
   * Configure the severity level, `P1` to `P5`.
   */
  priority: OpsgeniePriority
}

/**
 * Creates an Opsgenie Alert Channel
 *
 * @remarks
 *
 * This class make use of the Alert Channel endpoints.
 */
export class OpsgenieAlertChannel extends AlertChannel {
  name: string
  apiKey: string
  region: OpsgenieRegion
  priority: OpsgeniePriority
  /**
   * Constructs the Opsgenie Alert Channel instance
   *
   * @param logicalId unique project-scoped resource name identification
   * @param props Opsgenie alert channel configuration properties
   *
   * {@link https://checklyhq.com/docs/cli/constructs-reference/#opsgeniealertchannel Read more in the docs}
   */
  constructor (logicalId: string, props: OpsgenieAlertChannelProps) {
    super(logicalId, props)
    this.earlyValidateSecrets([['apiKey', props.apiKey]])
    this.name = props.name
    this.apiKey = props.apiKey
    this.region = props.region
    this.priority = props.priority
    Session.registerConstruct(this)
  }

  describe (): string {
    return `OpsgenieAlertChannel:${this.logicalId}`
  }

  protected integration (): AlertChannelIntegration {
    return OPSGENIE_INTEGRATION
  }

  synthesize () {
    return {
      ...super.synthesize(),
      type: 'OPSGENIE',
      config: {
        name: this.name,
        apiKey: this.apiKey,
        region: this.region,
        priority: this.priority,
      },
    }
  }
}
