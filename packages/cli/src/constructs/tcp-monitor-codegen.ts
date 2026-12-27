import { expr, GeneratedFile, ident, Value } from '../sourcegen/index.js'
import { unsupportedAssertionSource, valueForGeneralAssertion, valueForNumericAssertion } from './internal/assertion-codegen.js'
import { TcpNumericSource, numericBuilderForTcpAssertion } from './internal/numeric-assertion.js'
import { Codegen, Context } from './internal/codegen/index.js'
import { buildMonitorProps, MonitorResource } from './monitor-codegen.js'
import { TcpAssertion, TcpRequest } from './tcp-monitor.js'

export interface TcpMonitorResource extends MonitorResource {
  checkType: 'TCP'
  request: TcpRequest
  degradedResponseTime?: number | null
  maxResponseTime?: number | null
}

export function valueForTcpAssertion (genfile: GeneratedFile, assertion: TcpAssertion): Value {
  genfile.namedImport('TcpAssertionBuilder', 'checkly/constructs')

  const numericBuilder = numericBuilderForTcpAssertion(assertion)
  if (numericBuilder !== undefined) {
    return valueForNumericAssertion(numericBuilder, assertion)
  }

  // The resolver handles every TcpNumericSource, so the switch covers the rest.
  const source = assertion.source as Exclude<TcpAssertion['source'], TcpNumericSource>
  switch (source) {
    case 'RESPONSE_DATA':
      return valueForGeneralAssertion('TcpAssertionBuilder', 'responseData', assertion)
    default:
      return unsupportedAssertionSource(source, 'TCP')
  }
}

const construct = 'TcpMonitor'

export class TcpMonitorCodegen extends Codegen<TcpMonitorResource> {
  describe (resource: TcpMonitorResource): string {
    return `TCP Monitor: ${resource.name}`
  }

  gencode (logicalId: string, resource: TcpMonitorResource, context: Context): void {
    const filePath = context.filePath('resources/tcp-monitors', resource.name, {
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

          buildMonitorProps(this.program, file, builder, resource, context, { includeShouldFail: true })

          builder.object('request', builder => {
            builder.string('hostname', resource.request.hostname)
            builder.number('port', resource.request.port)

            if (resource.request.ipFamily
              && (resource.request.ipFamily !== 'IPv4' || context.spelledOut('request.ipFamily'))) {
              builder.string('ipFamily', resource.request.ipFamily)
            }

            if (resource.request.data) {
              builder.string('data', resource.request.data)
            }

            if (resource.request.assertions) {
              const assertions = resource.request.assertions
              if (assertions.length > 0) {
                builder.array('assertions', builder => {
                  for (const assertion of assertions) {
                    builder.value(valueForTcpAssertion(file, assertion))
                  }
                })
              }
            }
          })
        })
      })
    }))
  }
}
