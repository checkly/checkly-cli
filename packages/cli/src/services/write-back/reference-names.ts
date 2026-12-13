import PQueue from 'p-queue'

import type { ReferencedNames } from '../../constructs/internal/codegen/index.js'
import { Session } from '../../constructs/session.js'
import { titleFromConfig } from '../../formatters/alert-channels.js'
import type AlertChannels from '../../rest/alert-channels.js'
import type PrivateLocations from '../../rest/private-locations.js'
import type { NameableReferences } from './plan.js'

/** The REST resources the names are read from. */
export interface NameSources {
  alertChannels: Pick<AlertChannels, 'get'>
  privateLocations: Pick<PrivateLocations, 'getAll'>
}

/** How many alert channels are read at a time. */
const CONCURRENCY = 5

/**
 * The names of the alert channels and private locations the write-back
 * spells as `fromId()` (`WriteBackOptions.nameReferences`), for the comment
 * behind each. An alert channel is read by its id and named by its name,
 * or else by what its configuration addresses (`titleFromConfig`: a Slack
 * channel, an email address and the like); a private location is named by
 * its name, from the locations loading the project fetched when they hold
 * every id, or else from one read of them all. A resource that cannot be
 * read (gone, forbidden, a network failure) gets no name, so its element is
 * written without one: the names are a courtesy to the reader, never a
 * reason to fail.
 */
export async function fetchReferencedNames (
  ids: NameableReferences,
  api: NameSources,
): Promise<Pick<ReferencedNames, 'alert-channel' | 'private-location'>> {
  const [alertChannels, privateLocations] = await Promise.all([
    alertChannelNames(ids['alert-channel'], api),
    privateLocationNames(ids['private-location'], api),
  ])
  return { 'alert-channel': alertChannels, 'private-location': privateLocations }
}

async function alertChannelNames (ids: readonly string[], api: NameSources): Promise<Record<string, string>> {
  const names: Record<string, string> = {}
  const queue = new PQueue({ concurrency: CONCURRENCY })
  await queue.addAll(ids.map(id => async () => {
    try {
      const channel = await api.alertChannels.get(Number(id))
      // An empty name says nothing; the configuration may.
      const title = titleFromConfig({ ...channel, name: channel.name || undefined })
      if (typeof title === 'string' && title !== '') {
        names[id] = title
      }
    } catch {
      // Unnamed: the element is written without a comment.
    }
  }))
  return names
}

async function privateLocationNames (ids: readonly string[], api: NameSources): Promise<Record<string, string>> {
  if (ids.length === 0) {
    return {}
  }
  let locations: readonly { id: string, name?: string }[] = Session.privateLocations ?? []
  if (!ids.every(id => locations.some(location => location.id === id))) {
    try {
      locations = (await api.privateLocations.getAll()).data
    } catch {
      return {}
    }
  }
  const names: Record<string, string> = {}
  for (const { id, name } of locations) {
    if (ids.includes(id) && typeof name === 'string' && name !== '') {
      names[id] = name
    }
  }
  return names
}
