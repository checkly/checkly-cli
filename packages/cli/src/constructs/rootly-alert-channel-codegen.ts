import { Codegen, Context, ImportSafetyViolation } from './internal/codegen/index.js'
import { decl, expr, ident } from '../sourcegen/index.js'
import { buildAlertChannelProps } from './alert-channel-codegen.js'
import { WebhookAlertChannelResource, WebhookAlertChannelResourceConfig } from './webhook-alert-channel-codegen.js'
import { RootlyAlertChannel } from './rootly-alert-channel.js'

export interface RootlyAlertChannelResource extends WebhookAlertChannelResource {
  config: WebhookAlertChannelResourceConfig & {
    webhookType: 'WEBHOOK_ROOTLY'
  }
}

const construct = 'RootlyAlertChannel'

const HEADERS_ERROR = `Unsupported value for property 'headers' (expected a single 'secret' header)`

export class RootlyAlertChannelCodegen extends Codegen<RootlyAlertChannelResource> {
  validateSafety (resource: RootlyAlertChannelResource, context?: Context): void {
    const { config } = resource

    if (config.method !== 'POST') {
      throw new ImportSafetyViolation(`Unsupported value for property 'method' (expected 'POST')`)
    }

    if (config.headers === undefined || config.headers.length !== 1) {
      throw new ImportSafetyViolation(HEADERS_ERROR)
    }

    if (config.headers[0].key.toLowerCase() !== 'secret') {
      throw new ImportSafetyViolation(HEADERS_ERROR)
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

  describe (resource: RootlyAlertChannelResource): string {
    this.validateSafety(resource)

    return `Rootly Alert Channel: ${resource.config.name}`
  }

  prepare (logicalId: string, resource: RootlyAlertChannelResource, context: Context): void {
    this.validateSafety(resource, context)

    const { name } = resource.config

    const filename = context.filePath('resources/alert-channels/rootly', name, {
      unique: true,
    })

    context.registerAlertChannel(
      resource.id,
      `${name} rootly`,
      this.program.generatedConstructFile(context.constructFilePath(filename.fullPath)),
    )
  }

  gencode (logicalId: string, resource: RootlyAlertChannelResource, context: Context): void {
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

            // validateSafety guarantees exactly one `secret` header. In a
            // preview its value is the mask, which prints as is.
            builder.string('secret', config.headers![0].value)

            if (config.template) {
              if (config.template !== RootlyAlertChannel.DEFAULT_PAYLOAD || context.spelledOut('payload')) {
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
