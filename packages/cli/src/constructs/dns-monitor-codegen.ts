import { Codegen, Context } from './internal/codegen/index.js'
import { expr, ident } from '../sourcegen/index.js'
import { buildMonitorProps, MonitorResource } from './monitor-codegen.js'
import { DnsRequest } from './dns-request.js'
import { valueForDnsRequest } from './dns-request-codegen.js'

export interface DnsMonitorResource extends MonitorResource {
  checkType: 'DNS'
  request: DnsRequest
  degradedResponseTime?: number | null
  maxResponseTime?: number | null
}

const construct = 'DnsMonitor'

export class DnsMonitorCodegen extends Codegen<DnsMonitorResource> {
  describe (resource: DnsMonitorResource): string {
    return `DNS Monitor: ${resource.name}`
  }

  gencode (logicalId: string, resource: DnsMonitorResource, context: Context): void {
    const filePath = context.filePath('resources/dns-monitors', resource.name, {
      tags: resource.tags,
      unique: true,
    })

    const file = this.program.generatedConstructFile(context.constructFilePath(filePath.fullPath))

    file.namedImport(construct, 'checkly/constructs')

    context.declareConstruct(file, () => expr(ident(construct), builder => {
      builder.new(builder => {
        builder.string(logicalId)
        builder.object(builder => {
          if (resource.degradedResponseTime != null) {
            builder.number('degradedResponseTime', resource.degradedResponseTime)
          }

          if (resource.maxResponseTime != null) {
            builder.number('maxResponseTime', resource.maxResponseTime)
          }

          buildMonitorProps(this.program, file, builder, resource, context)

          builder.value('request', valueForDnsRequest(this.program, file, context, resource.request))
        })
      })
    }))
  }
}
