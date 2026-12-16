import { Codegen, Context, namedReference } from './internal/codegen/index.js'
import { decl, expr, GeneratedFile, ident, Value } from '../sourcegen/index.js'
import { StatusPageV3ComponentType } from './status-page-v3-component.js'
import { defaultConfigurationByType } from './internal/status-page-v3-component-configuration.js'
import { valueForStatusPageV3Ref } from './status-page-v3-codegen.js'

export interface StatusPageV3ComponentResource {
  id: string
  statusPageId: string
  parentId?: string | null
  type: StatusPageV3ComponentType
  name: string
  description?: string | null
  hidden?: boolean | null
  displayOrder: number
  configuration?: Record<string, boolean> | null
}

// The configuration's properties are top-level props on the construct. The
// backend fills the defaults when one is omitted, so only values that differ
// are worth generating, plus those the code being rendered spells out.
function nonDefaultConfiguration (
  resource: StatusPageV3ComponentResource,
  context: Context,
): Array<[string, boolean]> {
  const defaults = defaultConfigurationByType[resource.type] ?? {}
  return Object.entries(resource.configuration ?? {})
    .filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'
      && (defaults[entry[0]] !== entry[1] || context.spelledOut(entry[0])))
}

const construct = 'StatusPageV3Component'

/**
 * A `fromId()` reference, with the resource's name as a trailing comment
 * when it is known (see `namedReference`).
 */
export function valueForStatusPageV3ComponentFromId (genfile: GeneratedFile, physicalId: string, name?: string): Value {
  genfile.namedImport(construct, 'checkly/constructs')

  return namedReference(expr(ident(construct), builder => {
    builder.member(ident('fromId'))
    builder.call(builder => {
      builder.string(physicalId)
    })
  }), name)
}

/**
 * Resolves a reference to a component: an imported component, one already
 * declared in the project (friend), or a `fromId()` reference as fallback.
 */
export function valueForStatusPageV3ComponentRef (
  genfile: GeneratedFile,
  physicalId: string,
  context: Context,
): Value {
  try {
    const variable = context.lookupStatusPageComponent(physicalId)
    return context.importVariable(variable, genfile)
  } catch {
    try {
      const variable = context.lookupFriendStatusPageComponent(physicalId)
      return context.importFriendVariable(variable, genfile)
    } catch {
      return valueForStatusPageV3ComponentFromId(
        genfile,
        physicalId,
        context.referencedName('status-page-component', physicalId),
      )
    }
  }
}

export class StatusPageV3ComponentCodegen extends Codegen<StatusPageV3ComponentResource> {
  describe (resource: StatusPageV3ComponentResource): string {
    return `Status Page Component: ${resource.name}`
  }

  prepare (logicalId: string, resource: StatusPageV3ComponentResource, context: Context): void {
    const filePath = context.filePath('resources/status-pages/components', resource.name, {
      unique: true,
    })

    context.registerStatusPageComponent(
      resource.id,
      resource.name,
      this.program.generatedConstructFile(context.constructFilePath(filePath.fullPath)),
    )
  }

  gencode (logicalId: string, resource: StatusPageV3ComponentResource, context: Context): void {
    const { id, file } = context.lookupStatusPageComponent(resource.id)

    file.namedImport(construct, 'checkly/constructs')

    file.section(decl(id, builder => {
      builder.variable(expr(ident(construct), builder => {
        builder.new(builder => {
          builder.string(logicalId)
          builder.object(builder => {
            builder.value('statusPage', valueForStatusPageV3Ref(file, resource.statusPageId, context))

            // SERVICE is the construct's default.
            if (resource.type === 'GROUP' || context.spelledOut('type')) {
              builder.string('type', resource.type)
            }

            builder.string('name', resource.name)

            if (resource.description) {
              builder.string('description', resource.description)
            }

            if (resource.hidden != null && (resource.hidden === true || context.spelledOut('hidden'))) {
              builder.boolean('hidden', resource.hidden)
            }

            builder.number('displayOrder', resource.displayOrder)

            for (const [key, value] of nonDefaultConfiguration(resource, context)) {
              builder.boolean(key, value)
            }

            if (resource.parentId) {
              builder.value('parent', valueForStatusPageV3ComponentRef(file, resource.parentId, context))
            }
          })
        })
      }))

      builder.export()
    }))
  }
}
