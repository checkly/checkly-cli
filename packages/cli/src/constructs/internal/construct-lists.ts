import { AlertChannel, AlertChannelRef } from '../alert-channel.js'
import { Construct } from '../construct.js'
import { InvalidPropertyValueDiagnostic } from '../construct-diagnostics.js'
import { Diagnostics } from '../diagnostics.js'
import { PrivateLocation, PrivateLocationRef } from '../private-location.js'
import { StatusPageService, StatusPageServiceRef } from '../status-page-service.js'

// Lists of constructs are typed, but an unset environment variable behind a
// cast, a missing export or a `condition && construct` entry still puts other
// values in them.

function isAlertChannel (value: unknown): value is AlertChannel | AlertChannelRef {
  return value instanceof AlertChannel || value instanceof AlertChannelRef
}

function isPrivateLocation (value: unknown): value is PrivateLocation | PrivateLocationRef {
  return value instanceof PrivateLocation || value instanceof PrivateLocationRef
}

/**
 * The entries of `alertChannels` to subscribe to. validateAlertChannels()
 * reports the ones this leaves out.
 */
export function alertChannelsOf (list: unknown): (AlertChannel | AlertChannelRef)[] {
  return Array.isArray(list) ? list.filter(isAlertChannel) : []
}

/**
 * The entries of `privateLocations` to assign. validatePrivateLocations()
 * reports the invalid ones this leaves out; the slug names it leaves out are
 * resolved once the project is parsed (loadAllPrivateLocationsSlugNames()).
 */
export function privateLocationsOf (list: unknown): (PrivateLocation | PrivateLocationRef)[] {
  return Array.isArray(list) ? list.filter(isPrivateLocation) : []
}

export function validateAlertChannels (diagnostics: Diagnostics, list: unknown): void {
  validateList(diagnostics, 'alertChannels', list, isAlertChannel,
    'an AlertChannel instance (such as EmailAlertChannel or SlackAppAlertChannel) '
    + 'or a reference from AlertChannel.fromId()')
}

export function validatePrivateLocations (diagnostics: Diagnostics, list: unknown): void {
  validateList(diagnostics, 'privateLocations', list,
    value => typeof value === 'string' || isPrivateLocation(value),
    'a PrivateLocation instance, a reference from PrivateLocation.fromId() or a slug name')
}

export function validateStatusPageServices (diagnostics: Diagnostics, property: string, list: unknown): void {
  validateList(diagnostics, property, list,
    value => value instanceof StatusPageService || value instanceof StatusPageServiceRef,
    'a StatusPageService instance or a reference from StatusPageService.fromId()')
}

/**
 * Reports each entry of the list `property` that is not valid, by its index,
 * or the property itself when it is no list. A falsy value, such as
 * `condition && [construct]` leaves, counts as no list at all.
 */
function validateList (
  diagnostics: Diagnostics,
  property: string,
  list: unknown,
  isValid: (value: unknown) => boolean,
  expected: string,
): void {
  if (!list) {
    return
  }
  if (!Array.isArray(list)) {
    diagnostics.add(new InvalidPropertyValueDiagnostic(property, new Error('Value must be an array.')))
    return
  }

  // Not forEach(), which skips the holes of a sparse array.
  for (const [index, value] of list.entries()) {
    if (!isValid(value)) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        `${property}[${index}]`,
        new Error(`Value must be ${expected}, got ${describeValue(value)}.${hintFor(value)}`),
      ))
    }
  }
}

function describeValue (value: unknown): string {
  if (value instanceof Construct) {
    return value.describe()
  }
  return value === null || value === undefined || typeof value === 'boolean'
    ? String(value)
    : `a value of type ${typeof value}`
}

function hintFor (value: unknown): string {
  if (value instanceof Construct) {
    return ''
  }
  return typeof value === 'boolean'
    ? `\n\nHint: To add an entry conditionally, use "...(condition ? [entry] : [])".`
    : `\n\nHint: If the value comes from an environment variable or an import, make sure that it is set.`
}
