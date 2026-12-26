import { Codegen, Context, ImportSafetyViolation } from './internal/codegen/index.js'
import { decl, expr, ident } from '../sourcegen/index.js'
import { buildAlertChannelProps } from './alert-channel-codegen.js'
import { WebhookAlertChannelResource, WebhookAlertChannelResourceConfig } from './webhook-alert-channel-codegen.js'
import { MSTeamsAlertChannel } from './msteams-alert-channel.js'

export interface MSTeamsAlertChannelResource extends WebhookAlertChannelResource {
  config: WebhookAlertChannelResourceConfig & {
    webhookType: 'WEBHOOK_MSTEAMS'
  }
}

const construct = 'MSTeamsAlertChannel'

export class MSTeamsAlertChannelCodegen extends Codegen<MSTeamsAlertChannelResource> {
  validateSafety (resource: MSTeamsAlertChannelResource, context?: Context): void {
    const { config } = resource

    if (config.method !== 'POST') {
      throw new ImportSafetyViolation(`Unsupported value for property 'method' (expected 'POST')`)
    }

    if (config.headers !== undefined && config.headers.length !== 0) {
      throw new ImportSafetyViolation(`Unsupported value for property 'headers' (expected no value or an empty array)`)
    }

    if (config.queryParameters !== undefined && config.queryParameters.length !== 0) {
      throw new ImportSafetyViolation(`Unsupported value for property 'queryParameters' (expected no value or an empty array)`)
    }

    // The preview masks this field even when it is null, so a masked value
    // says nothing about whether a secret is set.
    if (config.webhookSecret && !context?.isMasked(config.webhookSecret)) {
      throw new ImportSafetyViolation(`Unsupported value for property 'webhookSecret' (expected no value)`)
    }

    // The integration never sends a stored Errors template, but the template
    // still sets the channel's resolved-error default. The construct cannot
    // express it, so such a channel stays a plain webhook.
    if (config.errorTemplate?.trim()) {
      throw new ImportSafetyViolation(`Unsupported value for property 'errorTemplate' (expected no value)`)
    }
  }

  describe (resource: MSTeamsAlertChannelResource): string {
    this.validateSafety(resource)

    return `Microsoft Teams Alert Channel: ${resource.config.name}`
  }

  prepare (logicalId: string, resource: MSTeamsAlertChannelResource, context: Context): void {
    this.validateSafety(resource, context)

    const { name } = resource.config

    const filename = context.filePath('resources/alert-channels/ms-teams', name, {
      unique: true,
    })

    context.registerAlertChannel(
      resource.id,
      `${name} teams`,
      this.program.generatedConstructFile(context.constructFilePath(filename.fullPath)),
    )
  }

  gencode (logicalId: string, resource: MSTeamsAlertChannelResource, context: Context): void {
    this.validateSafety(resource, context)

    const { id, file } = context.lookupAlertChannel(resource.id)

    file.namedImport(construct, 'checkly/constructs')

    const { config } = resource

    file.section(decl(id, builder => {
      builder.variable(expr(ident(construct), builder => {
        builder.new(builder => {
          builder.string(logicalId)
          builder.object(builder => {
            builder.string('name', config.name)
            builder.string('url', config.url)

            if (config.template) {
              if (config.template !== MSTeamsAlertChannel.DEFAULT_PAYLOAD || context.spelledOut('payload')) {
                builder.string('payload', config.template)
              }
            }

            buildAlertChannelProps(builder, resource, context)
          })
        })
      }))

      context.exportConstruct(builder, id)
    }))
  }
}
