import { Codegen, Context } from './internal/codegen/index.js'
import { expr, ident } from '../sourcegen/index.js'
import { buildMonitorProps, MonitorResource } from './monitor-codegen.js'
import { GrpcRequestResource, valueForGrpcRequest } from './grpc-request-codegen.js'

export interface GrpcMonitorResource extends MonitorResource {
  checkType: 'GRPC'
  request: GrpcRequestResource
  degradedResponseTime?: number | null
  maxResponseTime?: number | null
}

const construct = 'GrpcMonitor'

export class GrpcMonitorCodegen extends Codegen<GrpcMonitorResource> {
  describe (resource: GrpcMonitorResource): string {
    return `gRPC Monitor: ${resource.name}`
  }

  gencode (logicalId: string, resource: GrpcMonitorResource, context: Context): void {
    const filePath = context.filePath('resources/grpc-monitors', resource.name, {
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

          builder.value('request', valueForGrpcRequest(this.program, file, context, resource.request))
        })
      })
    }))
  }
}
