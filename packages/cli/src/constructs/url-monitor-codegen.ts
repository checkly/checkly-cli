import { Codegen, Context } from './internal/codegen/index.js'
import { expr, ident } from '../sourcegen/index.js'
import { buildMonitorProps, MonitorResource } from './monitor-codegen.js'
import { UrlRequest } from './url-request.js'
import { valueForUrlRequest } from './url-request-codegen.js'

export interface UrlMonitorResource extends MonitorResource {
  checkType: 'URL'
  request: UrlRequest
  degradedResponseTime?: number | null
  maxResponseTime?: number | null
}

const construct = 'UrlMonitor'

export class UrlMonitorCodegen extends Codegen<UrlMonitorResource> {
  describe (resource: UrlMonitorResource): string {
    return `URL Monitor: ${resource.name}`
  }

  gencode (logicalId: string, resource: UrlMonitorResource, context: Context): void {
    const filePath = context.filePath('resources/url-monitors', resource.name, {
      tags: resource.tags,
      unique: true,
    })

    const file = this.program.generatedConstructFile(context.constructFilePath(filePath.fullPath))

    file.namedImport(construct, 'checkly/constructs')

    context.declareConstruct(file, () => expr(ident(construct), builder => {
      builder.new(builder => {
        builder.string(logicalId)
        builder.object(builder => {
          buildMonitorProps(this.program, file, builder, resource, context, {
            includeShouldFail: true,
            includeRetryOnlyOn: true,
          })

          if (resource.degradedResponseTime != null) {
            builder.number('degradedResponseTime', resource.degradedResponseTime)
          }

          if (resource.maxResponseTime != null) {
            builder.number('maxResponseTime', resource.maxResponseTime)
          }

          builder.value('request', valueForUrlRequest(this.program, file, context, resource.request))
        })
      })
    }))
  }
}
