import { InvalidPropertyValueDiagnostic } from './construct-diagnostics.js'
import { Diagnostics } from './diagnostics.js'

const expectedEntry = {
  alertChannels: 'an alert channel or an AlertChannel.fromId() reference',
  privateLocations: 'a PrivateLocation, a PrivateLocation.fromId() reference or a slug name',
}

/**
 * Reports the empty items of a check's or group's `alertChannels` or
 * `privateLocations`, such as an import of a name the other file does not
 * export. The constructors skip them, so the project gets this diagnostic
 * instead of a TypeError.
 */
export function validateRelationEntries (
  diagnostics: Diagnostics,
  property: keyof typeof expectedEntry,
  entries: readonly unknown[] | undefined,
): void {
  // entries() also visits the holes of a sparse array, which the constructors
  // read as undefined.
  for (const [index, entry] of entries?.entries() ?? []) {
    if (entry === undefined || entry === null) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(property, new Error(
        `Item ${index} is ${entry}. Each item must be ${expectedEntry[property]}. `
        + `Check that the import or variable it comes from is set.`,
      )))
    }
  }
}
