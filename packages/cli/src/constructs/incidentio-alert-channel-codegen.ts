import { Codegen, Context, ImportSafetyViolation } from './internal/codegen/index.js'
import { decl, expr, ident } from '../sourcegen/index.js'
import { buildAlertChannelProps } from './alert-channel-codegen.js'
import { HttpHeader } from './http-header.js'
import { WebhookAlertChannelResource, WebhookAlertChannelResourceConfig } from './webhook-alert-channel-codegen.js'
import { IncidentioAlertChannel } from './incidentio-alert-channel.js'

export interface IncidentioAlertChannelResource extends WebhookAlertChannelResource {
  config: WebhookAlertChannelResourceConfig & {
    webhookType: 'WEBHOOK_INCIDENTIO'
  }
}

const BEARER_PREFIX = 'Bearer '

/**
 * Extracts the API key from the single authorization header the construct
 * writes, or throws an `ImportSafetyViolation` when the headers are not that
 * shape, so that the channel is generated as a plain webhook alert channel
 * instead.
 */
function apiKeyFromHeaders (headers: HttpHeader[] | undefined, context?: Context): string {
  if (headers?.length !== 1 || headers[0].key.toLowerCase() !== 'authorization') {
    throw new ImportSafetyViolation(`Unsupported value for property 'headers' (expected a single 'authorization' header)`)
  }

  const { value } = headers[0]

  // A masked header holds no key to extract; the mask stands in for it.
  if (context?.isMasked(value)) {
    return value
  }

  if (!value.startsWith(BEARER_PREFIX) || value.length === BEARER_PREFIX.length) {
    throw new ImportSafetyViolation(
      `Unsupported value for property 'headers' (expected an 'authorization' header of 'Bearer <apiKey>')`,
    )
  }

  return value.slice(BEARER_PREFIX.length)
}

const construct = 'IncidentioAlertChannel'

export class IncidentioAlertChannelCodegen extends Codegen<IncidentioAlertChannelResource> {
  validateSafety (resource: IncidentioAlertChannelResource, context?: Context): void {
    const { config } = resource

    if (config.method !== 'POST') {
      throw new ImportSafetyViolation(`Unsupported value for property 'method' (expected 'POST')`)
    }

    apiKeyFromHeaders(config.headers, context)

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

  describe (resource: IncidentioAlertChannelResource): string {
    this.validateSafety(resource)

    return `Incident.io Alert Channel: ${resource.config.name}`
  }

  prepare (logicalId: string, resource: IncidentioAlertChannelResource, context: Context): void {
    this.validateSafety(resource, context)

    const { name } = resource.config

    const filename = context.filePath('resources/alert-channels/incident-io', name, {
      unique: true,
    })

    context.registerAlertChannel(
      resource.id,
      `${name} incidentio`,
      this.program.generatedConstructFile(context.constructFilePath(filename.fullPath)),
    )
  }

  gencode (logicalId: string, resource: IncidentioAlertChannelResource, context: Context): void {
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

            builder.string('apiKey', apiKeyFromHeaders(config.headers, context))

            if (config.template) {
              if (config.template !== IncidentioAlertChannel.DEFAULT_PAYLOAD || context.spelledOut('payload')) {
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
