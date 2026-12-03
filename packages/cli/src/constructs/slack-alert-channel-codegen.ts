import { Codegen, Context } from './internal/codegen/index.js'
import { decl, expr, ident } from '../sourcegen/index.js'
import {
  alertChannelVariable,
  AlertChannelResource,
  buildAlertChannelProps,
  valueForAlertChannelUrl,
} from './alert-channel-codegen.js'

export interface SlackAlertChannelResource extends AlertChannelResource {
  type: 'SLACK'
  config: {
    url: string
    channel?: string
  }
}

const construct = 'SlackAlertChannel'

export class SlackAlertChannelCodegen extends Codegen<SlackAlertChannelResource> {
  describe (resource: SlackAlertChannelResource): string {
    if (resource.config.channel) {
      return `Slack Alert Channel: ${resource.config.channel}`
    }

    return 'Slack Alert Channel'
  }

  prepare (logicalId: string, resource: SlackAlertChannelResource, context: Context): void {
    const { channel, url } = resource.config

    // A URL read from the environment is a credential the generated code
    // does not carry, so not even part of it names the file or variable.
    const fallbackName = alertChannelVariable(context, resource.id, 'url') === undefined
      ? `slack-${url.slice(-4)}`
      : `slack-${resource.id}`

    const filename = context.constructFilePath('resources/alert-channels/slack', channel || fallbackName, {
      unique: true,
    })

    context.registerAlertChannel(
      resource.id,
      channel ? `${channel} slack` : fallbackName,
      this.program.generatedConstructFile(filename.fullPath),
    )
  }

  gencode (logicalId: string, resource: SlackAlertChannelResource, context: Context): void {
    const { id, file } = context.lookupAlertChannel(resource.id)

    file.namedImport(construct, 'checkly/constructs')

    const { config } = resource

    file.section(decl(id, builder => {
      builder.variable(expr(ident(construct), builder => {
        builder.new(builder => {
          builder.string(logicalId)
          builder.object(builder => {
            builder.value('url', valueForAlertChannelUrl(context, resource.id, config.url))

            if (config.channel) {
              builder.string('channel', config.channel)
            }

            buildAlertChannelProps(builder, resource, context)
          })
        })
      }))

      builder.export()
    }))
  }
}
