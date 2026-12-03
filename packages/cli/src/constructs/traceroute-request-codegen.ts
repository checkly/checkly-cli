import { GeneratedFile, object, Program, Value } from '../sourcegen/index.js'
import { valueForTracerouteAssertion } from './traceroute-assertion-codegen.js'
import { TracerouteRequest } from './traceroute-request.js'
import { Context } from './internal/codegen/index.js'

/** The request as the API returns it: a stored row, whose nullable columns can be null. */
export type TracerouteRequestResource = Omit<TracerouteRequest, 'maxHops' | 'maxUnknownHops' | 'ptrLookup' | 'timeout'> & {
  maxHops?: number | null
  maxUnknownHops?: number | null
  ptrLookup?: boolean | null
  timeout?: number | null
}

export function valueForTracerouteRequest (
  program: Program,
  genfile: GeneratedFile,
  context: Context,
  request: TracerouteRequestResource,
): Value {
  return object(builder => {
    builder.string('url', request.url)

    if (request.protocol && (request.protocol !== 'TCP' || context.spelledOut('request.protocol'))) {
      builder.string('protocol', request.protocol)
    }

    // `port` is not sent for ICMP probes (the backend strips it), so only emit
    // it for the protocols that use it.
    if (request.port !== undefined && request.protocol !== 'ICMP') {
      builder.number('port', request.port)
    }

    if (request.ipFamily && (request.ipFamily !== 'IPv4' || context.spelledOut('request.ipFamily'))) {
      builder.string('ipFamily', request.ipFamily)
    }

    if (request.maxHops != null) {
      builder.number('maxHops', request.maxHops)
    }

    if (request.maxUnknownHops != null) {
      builder.number('maxUnknownHops', request.maxUnknownHops)
    }

    if (request.ptrLookup != null) {
      builder.boolean('ptrLookup', request.ptrLookup)
    }

    if (request.timeout != null) {
      builder.number('timeout', request.timeout)
    }

    if (request.assertions) {
      const assertions = request.assertions
      if (assertions.length > 0) {
        builder.array('assertions', builder => {
          for (const assertion of assertions) {
            builder.value(valueForTracerouteAssertion(genfile, assertion))
          }
        })
      }
    }
  })
}
