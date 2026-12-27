import { Codegen, Context } from './internal/codegen/index.js'
import { expr, ident } from '../sourcegen/index.js'
import { buildMonitorProps, MonitorResource } from './monitor-codegen.js'
import { HeartbeatGrace } from './heartbeat-monitor.js'

export interface HeartbeatResource extends HeartbeatGrace {
  period?: number | null
  periodUnit?: HeartbeatGrace['graceUnit'] | null
  expression?: string | null
  timezone?: string | null
}

export interface HeartbeatMonitorResource extends MonitorResource {
  checkType: 'HEARTBEAT'
  heartbeat: HeartbeatResource
}

export class HeartbeatMonitorCodegen extends Codegen<HeartbeatMonitorResource> {
  describe (resource: HeartbeatMonitorResource): string {
    return `Heartbeat Monitor: ${resource.name}`
  }

  gencode (logicalId: string, resource: HeartbeatMonitorResource, context: Context): void {
    const filePath = context.filePath('resources/heartbeat-monitors', resource.name, {
      tags: resource.tags,
      unique: true,
    })

    const file = this.program.generatedConstructFile(context.constructFilePath(filePath.fullPath))

    file.namedImport('HeartbeatMonitor', 'checkly/constructs')

    context.declareConstruct(file, () => expr(ident('HeartbeatMonitor'), builder => {
      builder.new(builder => {
        builder.string(logicalId)
        builder.object(builder => {
          const { period, periodUnit, expression, timezone } = resource.heartbeat
          if (expression) {
            builder.string('expression', expression)
            if (timezone && timezone !== 'UTC') {
              builder.string('timezone', timezone)
            }
          } else {
            builder.number('period', period!)
            builder.string('periodUnit', periodUnit!)
          }
          builder.number('grace', resource.heartbeat.grace)
          builder.string('graceUnit', resource.heartbeat.graceUnit)

          buildMonitorProps(this.program, file, builder, resource, context, {
            skipIntent: true,
          })
        })
      })
    }))
  }
}
