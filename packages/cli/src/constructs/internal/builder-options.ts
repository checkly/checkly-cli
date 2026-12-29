/**
 * The options a builder was given. The builder's result only carries the
 * options it knows, so a misspelled one could not be reported from it.
 */
export interface BuilderOptions {
  /** The builder's method, for messages. */
  builder: string
  /** The name of the options' type. */
  type: string
  options: object
}

const builderOptions = new WeakMap<object, BuilderOptions>()

/** Remembers the options `result` was built from, and returns it. */
export function withBuilderOptions<T extends object> (
  result: T,
  options: object | undefined,
  { builder, type }: Omit<BuilderOptions, 'options'>,
): T {
  if (typeof options === 'object' && options !== null) {
    builderOptions.set(result, { builder, type, options })
  }
  return result
}

export function builderOptionsOf (result: object): BuilderOptions | undefined {
  return builderOptions.get(result)
}
