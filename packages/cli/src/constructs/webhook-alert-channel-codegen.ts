import { decl, expr, GeneratedFile, ident, ObjectValueBuilder, Program } from '../sourcegen/index.js'
import { buildAlertChannelProps, AlertChannelResource, valueForAlertChannelUrl } from './alert-channel-codegen.js'
import { HttpHeader } from './http-header.js'
import { valueForKeyValuePair } from './key-value-pair-codegen.js'
import { QueryParam } from './query-param.js'

import { IncidentioAlertChannelCodegen } from './incidentio-alert-channel-codegen.js'
import { MSTeamsAlertChannelCodegen } from './msteams-alert-channel-codegen.js'
import { RootlyAlertChannelCodegen } from './rootly-alert-channel-codegen.js'
import { TelegramAlertChannelCodegen } from './telegram-alert-channel-codegen.js'
import { Codegen, Context, ImportSafetyViolation } from './internal/codegen/index.js'

export type WebhookType =
  'WEBHOOK_INCIDENTIO'
  | 'WEBHOOK_TELEGRAM'
  | 'WEBHOOK_MSTEAMS'
  | 'WEBHOOK_ROOTLY'

export interface WebhookAlertChannelResourceConfig {
  name: string
  webhookType?: WebhookType
  url: string
  template?: string
  method?: string
  headers?: HttpHeader[]
  queryParameters?: QueryParam[]
  webhookSecret?: string | null
}

export interface WebhookAlertChannelResource extends AlertChannelResource {
  type: 'WEBHOOK'
  config: WebhookAlertChannelResourceConfig
}

/**
 * @param physicalId The channel's ID, by which `valueForAlertChannelUrl`
 * may read its `url` from the environment.
 */
export function buildWebhookAlertChannelConfig (
  program: Program,
  genfile: GeneratedFile,
  context: Context,
  builder: ObjectValueBuilder,
  config: WebhookAlertChannelResourceConfig,
  physicalId: number,
): void {
  builder.string('name', config.name)

  if (config.webhookType) {
    builder.string('webhookType', config.webhookType)
  }

  builder.value('url', valueForAlertChannelUrl(context, physicalId, config.url))

  if (config.template) {
    builder.string('template', config.template)
  }

  if (config.method) {
    builder.string('method', config.method)
  }

  if (config.headers) {
    const headers = config.headers
    if (headers.length > 0) {
      builder.array('headers', builder => {
        for (const header of headers) {
          builder.value(valueForKeyValuePair(program, genfile, context, header, 'headers'))
        }
      })
    }
  }

  if (config.queryParameters) {
    const queryParameters = config.queryParameters
    if (queryParameters.length > 0) {
      builder.array('queryParameters', builder => {
        for (const param of queryParameters) {
          builder.value(valueForKeyValuePair(program, genfile, context, param, 'queryParameters'))
        }
      })
    }
  }

  if (config.webhookSecret) {
    builder.string('webhookSecret', config.webhookSecret)
  }
}

const construct = 'WebhookAlertChannel'

export class WebhookAlertChannelCodegen extends Codegen<WebhookAlertChannelResource> {
  incidentioCodegen: IncidentioAlertChannelCodegen
  msteamsCodegen: MSTeamsAlertChannelCodegen
  rootlyCodegen: RootlyAlertChannelCodegen
  telegramCodegen: TelegramAlertChannelCodegen
  codegensByWebhookType: Record<WebhookType, Codegen<any>>

  constructor (program: Program) {
    super(program)
    this.incidentioCodegen = new IncidentioAlertChannelCodegen(program)
    this.msteamsCodegen = new MSTeamsAlertChannelCodegen(program)
    this.rootlyCodegen = new RootlyAlertChannelCodegen(program)
    this.telegramCodegen = new TelegramAlertChannelCodegen(program)

    this.codegensByWebhookType = {
      WEBHOOK_INCIDENTIO: this.incidentioCodegen,
      WEBHOOK_MSTEAMS: this.msteamsCodegen,
      WEBHOOK_ROOTLY: this.rootlyCodegen,
      WEBHOOK_TELEGRAM: this.telegramCodegen,
    }
  }

  describe (resource: WebhookAlertChannelResource): string {
    try {
      const { webhookType } = resource.config
      if (webhookType) {
        const codegen = this.codegensByWebhookType[webhookType]
        if (codegen) {
          return codegen.describe(resource)
        }
      }
    } catch (err) {
      if (err instanceof ImportSafetyViolation) {
        // The webhook contains unsupported data for its claimed type.
        // Fall back to the standard webhook alert channel which can handle
        // all subtypes.
      } else {
        throw err
      }
    }

    return `Webhook Alert Channel: ${resource.config.name}`
  }

  prepare (logicalId: string, resource: WebhookAlertChannelResource, context: Context): void {
    try {
      const { webhookType } = resource.config
      if (webhookType) {
        const codegen = this.codegensByWebhookType[webhookType]
        if (codegen) {
          codegen.prepare(logicalId, resource, context)
          return
        }
      }
    } catch (err) {
      if (err instanceof ImportSafetyViolation) {
        // The webhook contains unsupported data for its claimed type.
        // Fall back to the standard webhook alert channel which can handle
        // all subtypes.
      } else {
        throw err
      }
    }

    const { name } = resource.config

    const filename = context.constructFilePath('resources/alert-channels/webhook', name, {
      unique: true,
    })

    context.registerAlertChannel(
      resource.id,
      `${name} webhook`,
      this.program.generatedConstructFile(filename.fullPath),
    )
  }

  gencode (logicalId: string, resource: WebhookAlertChannelResource, context: Context): void {
    try {
      const { webhookType } = resource.config
      if (webhookType) {
        const codegen = this.codegensByWebhookType[webhookType]
        if (codegen) {
          codegen.gencode(logicalId, resource, context)
          return
        }
      }
    } catch (err) {
      if (err instanceof ImportSafetyViolation) {
        // The webhook contains unsupported data for its claimed type.
        // Fall back to the standard webhook alert channel which can handle
        // all subtypes.
      } else {
        throw err
      }
    }

    const { id, file } = context.lookupAlertChannel(resource.id)

    file.namedImport(construct, 'checkly/constructs')

    file.section(decl(id, builder => {
      builder.variable(expr(ident(construct), builder => {
        builder.new(builder => {
          builder.string(logicalId)
          builder.object(builder => {
            buildWebhookAlertChannelConfig(this.program, file, context, builder, resource.config, resource.id)
            buildAlertChannelProps(builder, resource, context)
          })
        })
      }))

      builder.export()
    }))
  }
}
