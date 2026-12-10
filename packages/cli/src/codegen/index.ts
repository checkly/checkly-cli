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
 * Unlike `checkly import`, it knows no project, so it accepts no resources
 * the project already declares (an import plan's `friends`): a reference to
 * a resource the generated code does not declare renders as `fromId()`.
 * The exception is a private location the changes list as auxiliary data
 * (type `private-location`, payload `{ id, slugName }`): it renders
 * as its slug name, unless `GenerateOptions.declaredPrivateLocationSlugs`
 * holds that slug. A status page listed as auxiliary data (type
 * `status-page`, payload `{ id, name, version }`) is still referred to by
 * `fromId()`, on the class its version names (`StatusPage` for 2,
 * `StatusPageV3` for 3), with its name in a comment.
 *
 * Options for code that leaves Checkly as a pull request rather than through
 * `checkly import`, all off by default: `GenerateOptions.constructFilePath`
 * names each resource's construct file, and gives each such construct a
 * support directory of its own for its scripts and spec file;
 * `GenerateOptions.blankSecrets` writes secret and hidden locked values as
 * empty strings instead of `secret()` references; and
 * `GenerateOptions.secretEnvironmentVariables` reads an alert channel's
 * `url` from an environment variable instead of writing it.
 *
 * `generateChecklyConfigFile` writes a new project's `checkly.config.ts`,
 * and `minimumChecklyVersion` names the lowest `checkly` release that
 * exports every name generated files import (props are not versioned), the
 * release that loads them. `BLANK_CREDENTIAL_REPORT_VERSION` names the first
 * release whose deploy reports a blank alert channel credential read from an
 * unset variable.
 *
 * `patchConstructSource` writes what Checkly holds for a resource into the
 * construct that declares it in a file's source text, with the planning
 * `checkly deploy` writes remote changes back into the code with: the
 * changes since the last deploy, or, without them, every property the
 * construct's class writes. A credential Checkly blanks is written as the
 * code spells it (`process.env.TOKEN ?? ''`, `secret('TOKEN')`, a literal),
 * verbatim. `readConstructStringProp` reads a string property off
 * a construct as written; `fieldFor`, `writableFields`, `fieldsCarryingSecrets`,
 * `desiredPropsFor` and `unsupportedResourceReason` answer, in the
 * resource's import-format field names, what such a patch writes.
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
  type GenerateOptions,
  type GenerateResource,
  type GenerateResult,
} from './generate.js'
export { generateChecklyConfigFile, type GenerateChecklyConfigInput } from './config.js'
export { BLANK_CREDENTIAL_REPORT_VERSION, minimumChecklyVersion } from './version.js'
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
export {
  desiredPropsFor,
  fieldFor,
  fieldsCarryingSecrets,
  patchConstructSource,
  type PatchConstructEntry,
  type PatchConstructResult,
  type PatchConstructTarget,
  type PatchedProperty,
  type PatchSkip,
  readConstructStringProp,
  type ReadConstructStringPropResult,
  type ReadPropFailureReason,
  unsupportedResourceReason,
  writableFields,
} from '../services/write-back/patch-source.js'
export type { WriteBackSkipKind } from '../services/write-back/plan.js'
export type { ProjectDefaults, ReferencedNames, ReferencedResourceType } from '../constructs/internal/codegen/index.js'
export { UnsupportedResourceTypeError } from '../constructs/construct-codegen.js'
export { ImportSafetyViolation } from '../constructs/internal/codegen/safety.js'
export { UnsupportedScriptError } from '../constructs/internal/codegen/snippet.js'
