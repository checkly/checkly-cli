import { Codegen, Context, MissingContextVariableMappingError, namedReference } from './internal/codegen/index.js'
import { decl, expr, GeneratedFile, ident, StringValue, Value } from '../sourcegen/index.js'

export interface PrivateLocationResource {
  id: string
  name: string
  slugName: string
  icon?: string
  proxyUrl?: string
}

const construct = 'PrivateLocation'

/**
 * A `fromId()` reference, with the resource's name as a trailing comment
 * when it is known (see `namedReference`).
 */
export function valueForPrivateLocationFromId (genfile: GeneratedFile, physicalId: string, name?: string): Value {
  genfile.namedImport(construct, 'checkly/constructs')

  return namedReference(expr(ident(construct), builder => {
    builder.member(ident('fromId'))
    builder.call(builder => {
      builder.string(physicalId)
    })
  }), name)
}

/**
 * A reference to the private location `physicalId` for a `privateLocations`
 * list in `genfile`, in order of preference: the variable of the private
 * location generated in this run, the project's own export of it (a friend),
 * its slug name (an auxiliary private location whose slug the project does
 * not declare), or `fromId()` with its name as a trailing comment.
 */
export function valueForPrivateLocationReference (
  genfile: GeneratedFile,
  physicalId: string,
  context: Context,
): Value {
  const lookups = [
    () => context.importVariable(context.lookupPrivateLocation(physicalId), genfile),
    () => context.importFriendVariable(context.lookupFriendPrivateLocation(physicalId), genfile),
  ]
  for (const lookup of lookups) {
    try {
      return lookup()
    } catch (err) {
      if (!(err instanceof MissingContextVariableMappingError)) {
        throw err
      }
    }
  }

  const slugName = context.lookupAuxiliaryPrivateLocationSlug(physicalId)
  if (slugName !== undefined) {
    return new StringValue(slugName)
  }

  return valueForPrivateLocationFromId(
    genfile,
    physicalId,
    context.referencedName('private-location', physicalId),
  )
}

export class PrivateLocationCodegen extends Codegen<PrivateLocationResource> {
  describe (resource: PrivateLocationResource): string {
    return `Private Location: ${resource.name}`
  }

  prepare (logicalId: string, resource: PrivateLocationResource, context: Context): void {
    const filePath = context.filePath('resources/private-locations', resource.slugName, {
      unique: true,
    })

    context.registerPrivateLocation(
      resource.id,
      resource.name,
      this.program.generatedConstructFile(context.constructFilePath(filePath.fullPath)),
    )
  }

  gencode (logicalId: string, resource: PrivateLocationResource, context: Context): void {
    const { id, file } = context.lookupPrivateLocation(resource.id)

    file.namedImport(construct, 'checkly/constructs')

    file.section(decl(id, builder => {
      builder.variable(expr(ident(construct), builder => {
        builder.new(builder => {
          builder.string(logicalId)
          builder.object(builder => {
            builder.string('name', resource.name)
            builder.string('slugName', resource.slugName)

            if (resource.icon) {
              builder.string('icon', resource.icon)
            }

            if (resource.proxyUrl) {
              builder.string('proxyUrl', resource.proxyUrl)
            }
          })
        })
      }))

      context.exportConstruct(builder, id)
    }))
  }
}
