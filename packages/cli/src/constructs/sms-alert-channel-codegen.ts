import { Codegen, Context } from './internal/codegen/index.js'
import { decl, expr, ident } from '../sourcegen/index.js'
import { buildAlertChannelProps, AlertChannelResource } from './alert-channel-codegen.js'

export interface SmsAlertChannelResource extends AlertChannelResource {
  type: 'SMS'
  config: {
    number: string
    name?: string
  }
}

const construct = 'SmsAlertChannel'

export class SmsAlertChannelCodegen extends Codegen<SmsAlertChannelResource> {
  describe (resource: SmsAlertChannelResource): string {
    if (resource.config.name) {
      return `SMS Alert Channel: ${resource.config.name}`
    }

    return `SMS Alert Channel: ${resource.config.number}`
  }

  prepare (logicalId: string, resource: SmsAlertChannelResource, context: Context): void {
    const { name, number } = resource.config

    const last4Digits = number.slice(-4)
    const fallbackName = `sms-${last4Digits}`

    const filename = context.filePath('resources/alert-channels/sms', name || fallbackName, {
      unique: true,
    })

    context.registerAlertChannel(
      resource.id,
      name ? `${name} sms` : fallbackName,
      this.program.generatedConstructFile(context.constructFilePath(filename.fullPath)),
    )
  }

  gencode (logicalId: string, resource: SmsAlertChannelResource, context: Context): void {
    const { id, file } = context.lookupAlertChannel(resource.id)

    file.namedImport(construct, 'checkly/constructs')

    const { config } = resource

    file.section(decl(id, builder => {
      builder.variable(expr(ident(construct), builder => {
        builder.new(builder => {
          builder.string(logicalId)
          builder.object(builder => {
            if (config.name) {
              builder.string('name', config.name)
            }

            builder.string('phoneNumber', config.number)

            buildAlertChannelProps(builder, resource, context)
          })
        })
      }))

      context.exportConstruct(builder, id)
    }))
  }
}
