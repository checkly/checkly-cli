import { Codegen, Context } from './internal/codegen/index.js'
import { expr, ident } from '../sourcegen/index.js'
import { buildMonitorProps, MonitorResource } from './monitor-codegen.js'
import { IcmpRequestResource, valueForIcmpRequest } from './icmp-request-codegen.js'

export interface IcmpMonitorResource extends MonitorResource {
  checkType: 'ICMP'
  request: IcmpRequestResource
  degradedPacketLossThreshold?: number | null
  maxPacketLossThreshold?: number | null
}

const construct = 'IcmpMonitor'

export class IcmpMonitorCodegen extends Codegen<IcmpMonitorResource> {
  describe (resource: IcmpMonitorResource): string {
    return `ICMP Monitor: ${resource.name}`
  }

  gencode (logicalId: string, resource: IcmpMonitorResource, context: Context): void {
    const filePath = context.filePath('resources/icmp-monitors', resource.name, {
      tags: resource.tags,
      unique: true,
    })

    const file = this.program.generatedConstructFile(context.constructFilePath(filePath.fullPath))

    file.namedImport(construct, 'checkly/constructs')

    context.declareConstruct(file, () => expr(ident(construct), builder => {
      builder.new(builder => {
        builder.string(logicalId)
        builder.object(builder => {
          builder.value('request', valueForIcmpRequest(this.program, file, context, resource.request))

          if (resource.degradedPacketLossThreshold != null) {
            builder.number('degradedPacketLossThreshold', resource.degradedPacketLossThreshold)
          }

          if (resource.maxPacketLossThreshold != null) {
            builder.number('maxPacketLossThreshold', resource.maxPacketLossThreshold)
          }

          buildMonitorProps(this.program, file, builder, resource, context)
        })
      })
    }))
  }
}
