import qs from 'node:querystring'

import { Codegen, Context, ImportSafetyViolation } from './internal/codegen/index.js'
import { decl, expr, ident } from '../sourcegen/index.js'
import { buildAlertChannelProps } from './alert-channel-codegen.js'
import { WebhookAlertChannelResource, WebhookAlertChannelResourceConfig } from './webhook-alert-channel-codegen.js'
import { TelegramAlertChannel } from './telegram-alert-channel.js'
import { telegramTemplate } from './internal/telegram-template.js'

export interface TelegramAlertChannelResource extends WebhookAlertChannelResource {
  config: WebhookAlertChannelResourceConfig & {
    webhookType: 'WEBHOOK_TELEGRAM'
  }
}

interface TemplateValues {
  chatId?: string
  messageThreadId?: string
  text?: string
}

function parseTemplate (template: string): TemplateValues {
  const values = qs.parse(template)

  const singleValue = (key: string): string | undefined => {
    const value = values[key]
    if (Array.isArray(value)) {
      return value[0]
    }
    return value
  }

  return {
    chatId: singleValue('chat_id'),
    messageThreadId: singleValue('message_thread_id'),
    text: singleValue('text'),
  }
}

interface TelegramValues {
  apiKey: string
  chatId: string
  messageThreadId?: string
  text: string
}

/**
 * Extracts the construct's props from a stored Telegram webhook, or throws
 * an `ImportSafetyViolation` when the construct cannot reproduce the webhook
 * exactly, so that it is generated as a plain webhook alert channel instead.
 */
function telegramValues (config: TelegramAlertChannelResource['config'], context?: Context): TelegramValues {
  let apiKey: string
  if (context?.isMasked(config.url)) {
    // A masked URL holds no key to extract; the mask stands in for it.
    apiKey = config.url
  } else {
    const match = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/sendMessage$/.exec(config.url)
    if (!match) {
      throw new ImportSafetyViolation(
        `Unsupported value for property 'url' (expected 'https://api.telegram.org/bot<apiKey>/sendMessage')`,
      )
    }
    apiKey = match[1]
  }

  const template = config.template ?? ''
  const { chatId, messageThreadId, text } = parseTemplate(template)
  if (!chatId) {
    throw new ImportSafetyViolation(`Unsupported value for property 'template' (expected a 'chat_id' parameter)`)
  }
  if (!text) {
    throw new ImportSafetyViolation(`Unsupported value for property 'template' (expected a 'text' parameter)`)
  }

  // Rebuilding the template is the one check for everything the construct
  // cannot express: other parameters, another parse mode, another parameter
  // order, and a text that form decoding changes (one holding '&', '+' or
  // '%XX').
  if (telegramTemplate(chatId, messageThreadId, text) !== template) {
    throw new ImportSafetyViolation(
      `Unsupported value for property 'template' (expected 'chat_id', an optional 'message_thread_id', `
      + `'parse_mode=HTML' and 'text', in that order, with a text that form decoding leaves unchanged)`,
    )
  }

  return { apiKey, chatId, messageThreadId, text }
}

const construct = 'TelegramAlertChannel'

export class TelegramAlertChannelCodegen extends Codegen<TelegramAlertChannelResource> {
  validateSafety (resource: TelegramAlertChannelResource, context?: Context) {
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

    telegramValues(config, context)
  }

  describe (resource: TelegramAlertChannelResource): string {
    this.validateSafety(resource)

    return `Telegram Alert Channel: ${resource.config.name}`
  }

  prepare (logicalId: string, resource: TelegramAlertChannelResource, context: Context): void {
    this.validateSafety(resource, context)

    const { name } = resource.config

    const filename = context.filePath('resources/alert-channels/telegram', name, {
      unique: true,
    })

    context.registerAlertChannel(
      resource.id,
      `${name} telegram`,
      this.program.generatedConstructFile(context.constructFilePath(filename.fullPath)),
    )
  }

  gencode (logicalId: string, resource: TelegramAlertChannelResource, context: Context): void {
    this.validateSafety(resource, context)

    const { id, file } = context.lookupAlertChannel(resource.id)

    file.namedImport(construct, 'checkly/constructs')

    const { config } = resource
    const { apiKey, chatId, messageThreadId, text } = telegramValues(config, context)

    file.section(decl(id, builder => {
      builder.variable(expr(ident(construct), builder => {
        builder.new(builder => {
          builder.string(logicalId)
          builder.object(builder => {
            builder.string('name', config.name)
            builder.string('apiKey', apiKey)
            builder.string('chatId', chatId)

            if (messageThreadId) {
              builder.string('messageThreadId', messageThreadId)
            }

            if (text !== TelegramAlertChannel.DEFAULT_PAYLOAD || context.spelledOut('payload')) {
              builder.string('payload', text)
            }

            buildAlertChannelProps(builder, resource, context)
          })
        })
      }))

      context.exportConstruct(builder, id)
    }))
  }
}
