import { GeneratedFile, object, Program, Value, unknown } from '../sourcegen/index.js'
import { valueForGrpcAssertion } from './grpc-assertion-codegen.js'
import { GrpcConfig, GrpcRequest } from './grpc-request.js'
import { Context } from './internal/codegen/index.js'

/** The request as the API returns it: a stored row, whose nullable columns can be null. */
export type GrpcRequestResource = Omit<GrpcRequest, 'timeout' | 'grpcConfig'> & {
  timeout?: number | null
  grpcConfig: Omit<GrpcConfig, 'messages'> & { messages?: GrpcConfig['messages'] | null }
}

export function valueForGrpcRequest (
  program: Program,
  genfile: GeneratedFile,
  context: Context,
  request: GrpcRequestResource,
): Value {
  return object(builder => {
    builder.string('url', request.url)
    builder.number('port', request.port)

    if (request.ipFamily && (request.ipFamily !== 'IPv4' || context.spelledOut('request.ipFamily'))) {
      builder.string('ipFamily', request.ipFamily)
    }

    if (request.skipSSL != null && (request.skipSSL || context.spelledOut('request.skipSSL'))) {
      builder.boolean('skipSSL', request.skipSSL)
    }

    if (request.timeout != null) {
      builder.number('timeout', request.timeout)
    }

    const config = request.grpcConfig
    builder.object('grpcConfig', builder => {
      if (config.mode) {
        builder.string('mode', config.mode)
      }

      if (config.tls !== undefined) {
        builder.boolean('tls', config.tls)
      }

      if (config.encoding) {
        builder.string('encoding', config.encoding)
      }

      // API responses can contain persisted/default Protobuf-only fields on a
      // FlatBuffers check. Do not generate a construct that immediately rejects
      // itself just because the server returned that stale compatibility data.
      if (config.encoding !== 'FLATBUFFERS' && config.serviceDefinition) {
        builder.string('serviceDefinition', config.serviceDefinition)
      }

      if (config.method) {
        builder.string('method', config.method)
      }

      if (config.encoding !== 'FLATBUFFERS' && config.protoContent) {
        builder.string('protoContent', config.protoContent)
      }

      if (config.encoding === 'FLATBUFFERS' && config.bfbsContent) {
        builder.string('bfbsContent', config.bfbsContent)
      }

      if (config.mode !== 'HEALTH' && config.messages != null) {
        builder.value('messages', unknown(config.messages))
      }
      if (config.mode !== 'HEALTH' && config.streamTermination != null) {
        builder.value('streamTermination', unknown(config.streamTermination))
      }

      if (config.message) {
        builder.string('message', config.message)
      }

      if (config.service) {
        builder.string('service', config.service)
      }

      if (config.metadata) {
        const metadata = config.metadata
        if (metadata.length > 0) {
          builder.array('metadata', builder => {
            for (const entry of metadata) {
              builder.object(builder => {
                builder.string('key', entry.key)
                builder.string('value', entry.value)
              })
            }
          })
        }
      }
    })

    if (request.assertions) {
      const assertions = request.assertions
      if (assertions.length > 0) {
        builder.array('assertions', builder => {
          for (const assertion of assertions) {
            builder.value(valueForGrpcAssertion(genfile, assertion))
          }
        })
      }
    }
  })
}
