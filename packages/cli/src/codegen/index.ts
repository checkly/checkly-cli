/**
 * `checkly/codegen`: generates `checkly/constructs` code from the resource
 * payloads an import plan carries, the code `checkly import` writes.
 *
 * Importing this entry has no side effects: it reads no configuration or
 * credentials and touches no disk, and generating code does neither.
 *
 * Unlike `checkly import`, it also generates a Playwright check suite: its
 * `PlaywrightCheck` construct alone, without the Playwright project (config,
 * tests, dependencies) its code bundle holds, assuming the root of the
 * generated code is the project's `package.json` folder (see
 * `generateConstructFiles`).
 *
 * Unlike `checkly import`, it loads no project: the resources the project
 * already declares come with the variable it binds each to
 * (`GenerateChanges.friends`, see `GenerateFriend`), and a reference to one
 * renders as that variable, imported relative to the referring resource's
 * `sourceFile` (friends are used only for a resource with one). A reference
 * to any other resource the generated code does not declare renders as
 * `fromId()`. A resource with a `sourceFile` is generated as the project
 * declares it: in that file, as its own `variable`, with its scripts at
 * their stored paths (see `GenerateResource`). A check whose `sourceFile`
 * is its own spec or Playwright config, which declares no construct, has
 * its construct in a file beside that one instead, at a path the project
 * may have a file at too, and that its `checkMatch` may not match (the name
 * ends in `.check.ts` unless the check's `checkly-import-filename:` tag
 * gives another script extension, other than a spec's). The stored paths are relative to
 * the deploying project's base path: a check given `basePath` (the base
 * path relative to the same root as `sourceFile`, `''` for the root) has
 * them placed below it, and a Playwright check suite's config path below
 * it joined with the suite's `workingDir`; without it the folder is
 * inferred where it can be. `generateConstructDiff` reads `basePath` from
 * its resource the same way. Each generated file says
 * whether it declares constructs or supports one, and which property of a
 * resource a support file holds (`GeneratedConstructFile.kind` and
 * `property`).
 * The exception is a private location the changes list as auxiliary data
 * (type `private-location`, payload `{ id, slugName }`): it renders
 * as its slug name, unless `GenerateOptions.declaredPrivateLocationSlugs`
 * holds that slug. A status page listed as auxiliary data (type
 * `status-page`, payload `{ id, name, version }`) is still referred to by
 * `fromId()`, on the class its version names (`StatusPage` for 2,
 * `StatusPageV3` for 3), with its name in a comment.
 *
 * `generateConstructDiff` renders a resource's drift (what changed in
 * Checkly since its last deploy) as a diff of the same generated code, from
 * the resource as it is now, the resource as its last deploy left it (in
 * the deploy payload's vocabulary) and the changes a deploy plan reports.
 * Given the same auxiliary private locations, status pages and
 * `declaredPrivateLocationSlugs`, it refers to them as
 * `generateConstructFiles` does; an entry `generateConstructFiles` would
 * refuse is skipped instead, and its references stay `fromId()`.
 *
 * @experimental Intended for Checkly's own services. Its API is not covered
 * by semver guarantees until stated otherwise, and may change in any
 * release.
 */
export {
  generateConstructFiles,
  type GenerateChanges,
  type GeneratedConstructFile,
  type GenerateFailure,
  type GenerateFriend,
  type GenerateFriendVariable,
  type GenerateOptions,
  type GenerateResource,
  type GenerateResult,
  type SkippedFriendHandler,
} from './generate.js'
export {
  generateConstructDiff,
  type GenerateDiffChange,
  type GenerateDiffInput,
  type GenerateDiffLine,
  type GenerateDiffOptions,
  type GenerateDiffRedaction,
  type GenerateDiffReference,
  type GenerateDiffTextLine,
} from './diff.js'
export type { ProjectDefaults, ReferencedNames, ReferencedResourceType } from '../constructs/internal/codegen/index.js'
export { UnsupportedResourceTypeError } from '../constructs/construct-codegen.js'
export { ImportSafetyViolation } from '../constructs/internal/codegen/safety.js'
export { UnsupportedScriptError } from '../constructs/internal/codegen/snippet.js'
