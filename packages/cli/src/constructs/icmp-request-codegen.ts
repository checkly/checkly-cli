import { GeneratedFile, object, Program, Value } from '../sourcegen/index.js'
import { valueForIcmpAssertion } from './icmp-assertion-codegen.js'
import { IcmpRequest } from './icmp-request.js'
import { Context } from './internal/codegen/index.js'

/** The request as the API returns it: a stored row, whose nullable columns can be null. */
export type IcmpRequestResource = Omit<IcmpRequest, 'pingCount'> & {
  pingCount?: number | null
}

export function valueForIcmpRequest (
  program: Program,
  genfile: GeneratedFile,
  context: Context,
  request: IcmpRequestResource,
): Value {
  return object(builder => {
    builder.string('hostname', request.hostname)

    if (request.ipFamily && (request.ipFamily !== 'IPv4' || context.spelledOut('request.ipFamily'))) {
      builder.string('ipFamily', request.ipFamily)
    }

    if (request.pingCount != null) {
      builder.number('pingCount', request.pingCount)
    }

    if (request.assertions) {
      const assertions = request.assertions
      if (assertions.length > 0) {
        builder.array('assertions', builder => {
          for (const assertion of assertions) {
            builder.value(valueForIcmpAssertion(genfile, assertion))
          }
        })
      }
    }
  })
}
