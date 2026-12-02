import { WebhookAlertChannel } from './webhook-alert-channel.js'
import { AlertChannelProps } from './alert-channel.js'
import { Diagnostics } from './diagnostics.js'

export interface RootlyAlertChannelProps extends AlertChannelProps {
  /**
   * Friendly name to recognise the integration.
   */
  name: string
  /**
   * The Rootly webhook URL. To send alerts to one Rootly target, use
   * `https://webhooks.rootly.com/webhooks/incoming/checkly_webhooks/notify/<TYPE>/<ID>`,
   * where `<TYPE>` is `Service`, `Group` (a team) or `EscalationPolicy`.
   * {@link https://www.checklyhq.com/docs/integrations/incident-management/rootly/}
   */
  url: URL | string
  /**
   * The secret of the Checkly alert source in Rootly. It is sent in the
   * `secret` header of each request.
   * {@link https://www.checklyhq.com/docs/integrations/incident-management/rootly/}
   */
  secret: string
  /**
   * An optional custom payload. If not given,
   * `RootlyAlertChannel.DEFAULT_PAYLOAD` will be used.
   */
  payload?: string
}

/**
 * Creates a Rootly Alert Channel
 *
 * @remarks
 *
 * This class make use of the Alert Channel endpoints.
 */
export class RootlyAlertChannel extends WebhookAlertChannel {
  #secret: string

  static DEFAULT_PAYLOAD = `{
  "alert_type": "{{ALERT_TYPE}}",
  "check_id": "{{CHECK_ID}}",
  "check_result_id": "{{CHECK_RESULT_ID}}",
  "check_name": "{{CHECK_NAME}}",
  "alert_title": "{{ALERT_TITLE}}",
  "started_at": "{{STARTED_AT}}",
  {{#if AI_ANALYSIS_CLASSIFICATION}}
  "ai_classification": "{{AI_ANALYSIS_CLASSIFICATION}}",
  "ai_root_cause": "{{AI_ANALYSIS_ROOT_CAUSE}}",
  "ai_link": "{{AI_ANALYSIS_LINK}}",
  {{/if}}
  "link": "{{RESULT_LINK}}"
}
`

  /**
   * Constructs the Rootly Alert Channel instance
   *
   * @param logicalId unique project-scoped resource name identification
   * @param props Rootly alert channel configuration properties
   *
   * {@link https://www.checklyhq.com/docs/constructs/rootly-alert-channel/ Read more in the docs}
   */
  constructor (logicalId: string, props: RootlyAlertChannelProps) {
    super(logicalId, props)
    this.#secret = props.secret
    this.webhookType = 'WEBHOOK_ROOTLY'
    this.method = 'POST'
    this.headers = [
      {
        key: 'secret',
        value: props.secret,
        locked: false,
      },
    ]
    this.template = props.payload ?? RootlyAlertChannel.DEFAULT_PAYLOAD
  }

  describe (): string {
    return `RootlyAlertChannel:${this.logicalId}`
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)

    this.validateSecret(diagnostics, 'secret', this.#secret)
  }

  synthesize () {
    return {
      ...super.synthesize(),
      type: 'WEBHOOK',
      config: {
        name: this.name,
        webhookType: this.webhookType,
        url: this.url,
        template: this.template,
        method: this.method,
        headers: this.headers,
        // Sent explicitly so that a deploy describes the whole channel.
        queryParameters: this.queryParameters ?? [],
        webhookSecret: this.webhookSecret ?? null,
      },
    }
  }
}
