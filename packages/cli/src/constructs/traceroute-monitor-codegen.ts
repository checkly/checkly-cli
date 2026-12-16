import { Codegen, Context } from './internal/codegen/index.js'
import { expr, ident } from '../sourcegen/index.js'
import { buildMonitorProps, MonitorResource } from './monitor-codegen.js'
import { TracerouteRequestResource, valueForTracerouteRequest } from './traceroute-request-codegen.js'

export interface TracerouteMonitorResource extends MonitorResource {
  checkType: 'TRACEROUTE'
  request: TracerouteRequestResource
  degradedResponseTime?: number | null
  maxResponseTime?: number | null
}

const construct = 'TracerouteMonitor'

export class TracerouteMonitorCodegen extends Codegen<TracerouteMonitorResource> {
  describe (resource: TracerouteMonitorResource): string {
    return `Traceroute Monitor: ${resource.name}`
  }

  gencode (logicalId: string, resource: TracerouteMonitorResource, context: Context): void {
    const filePath = context.filePath('resources/traceroute-monitors', resource.name, {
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

          buildMonitorProps(this.program, file, builder, resource, context, {
            skipIntent: true,
          })

          builder.value('request', valueForTracerouteRequest(this.program, file, context, resource.request))
        })
      })
    }))
  }
}
