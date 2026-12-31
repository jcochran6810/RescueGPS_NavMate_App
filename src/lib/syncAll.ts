/**
 * Send everything this phone is holding, in the right order.
 *
 * Every store already queues its own writes, but before this each one was
 * retried only on its own triggers — some on a 60 s timer while an incident
 * was open, some only on the browser's `online` event, which never fires on a
 * weak signal (`navigator.onLine` stays true while every request fails). A
 * clue recorded on a weak signal could then sit on the phone until the crew
 * happened to record something else. Here one loop sends them all:
 *
 *   - every SYNC_EVERY_MS while the app is open, whatever is on screen,
 *   - when the signal comes back, and
 *   - when the app comes back to the front.
 *
 * An SOS goes before anything and waits for nothing (store/useSos).
 *
 * Incidents go first of the rest: a waypoint, clue or person for an incident opened out of
 * signal is refused until the incident itself is on the server.
 */
import { useIncidents } from '@/store/useIncidents'
import { useWaypoints } from '@/store/useWaypoints'
import { useSarRecords } from '@/store/useSarRecords'
import { useVessels } from '@/store/useVessels'
import { useAssignments } from '@/store/useAssignments'
import { useOwnUnit } from '@/store/useOwnUnit'
import { useJoinRequests } from '@/store/useJoinRequests'
import { useMessages } from '@/store/useMessages'
import { useHazards } from '@/store/useHazards'
import { useCatchPoints } from '@/store/useCatchPoints'
import { useVictims } from '@/store/useVictims'
import { useAnswers } from '@/store/useAnswers'
import { useIncidentShare } from '@/store/useIncidentShare'
import { useSearchReports } from '@/store/useSearchReports'
import { useSos } from '@/store/useSos'
import { drainPendingPhotos } from '@/lib/photoStash'
import { briefly } from '@/lib/opQueue'
import { saveOwed } from '@/lib/phoneStorage'
import { inWords, retryLostSignal, unsent } from '@/lib/unsent'

export const SYNC_EVERY_MS = 20_000

let running: Promise<void> | null = null
let photos: Promise<void> | null = null

async function quietly(step: () => Promise<unknown> | unknown): Promise<void> {
  try {
    await step()
  } catch (e) {
    console.warn('sync step failed', e instanceof Error ? e.message : String(e))
  }
}

/**
 * One pass over every queue, then the photos: what they belong to has to be
 * on the server. A photo can take minutes on a weak signal and holds up
 * nothing: the next pass over the queues does not wait for it.
 */
export async function flushAll(): Promise<void> {
  await flushQueues()
  await sendPhotos()
}

/**
 * What this phone holds for a search, sent before the crew leaves it: after
 * that command does not take it any more. Returns what is still here, in
 * words, or null.
 */
export async function sendBeforeLeaving(ms = 8_000): Promise<string | null> {
  // Twice: the first may be a pass that was already on its way.
  await briefly(flushAll().then(flushAll), ms)
  return inWords(forSearches()) || null
}

/** What waits here and is part of a search. A boat and a join password are not, and having left one is not work. */
const forSearches = () =>
  Object.fromEntries(
    Object.entries(unsent().waiting).filter(([kind]) => !['boats', 'join passwords', 'searches left'].includes(kind)),
  )

/** Concurrent calls share the pass in progress. */
function flushQueues(): Promise<void> {
  if (running) return running
  running = (async () => {
    // First, and waited for by nothing: it has its own quick retry as well.
    void quietly(() => useSos.getState().flush())
    await quietly(() => useIncidents.getState().flush())
    // The word that protects a search, once the search itself is there, and
    // the answers to requests to join.
    void quietly(() => useJoinRequests.getState().flushPasswords())
    void quietly(() => useJoinRequests.getState().check())
    await Promise.all([
      quietly(() => useWaypoints.getState().flush()),
      quietly(() => useSarRecords.getState().flush()),
      quietly(() => useVessels.getState().flush()),
      quietly(() => useAssignments.getState().flush()),
      quietly(() => useOwnUnit.getState().flush()),
      quietly(() => useMessages.getState().flush()),
      quietly(() => useHazards.getState().flush()),
      quietly(() => useCatchPoints.getState().flush()),
      // The people first, then what was answered about them.
      quietly(() => useVictims.getState().flush()).then(() => quietly(() => useAnswers.getState().flush())),
      quietly(() => useIncidentShare.getState().flush()),
      // The searches first, then the marks on the river segments they belong to.
      quietly(() => useSearchReports.getState().flush()),
    ])
    // Last: after it, command takes nothing more from this crew for that search.
    await quietly(() => useIncidents.getState().sendLeaving(Object.keys(forSearches()).length > 0))
  })().finally(() => {
    running = null
    // The queues are shorter now: what did not fit on the phone may fit.
    saveOwed()
  })
  return running
}

/** The photos, one after the other. Concurrent calls share it too. */
function sendPhotos(): Promise<void> {
  photos ??= (async () => {
    await quietly(() => useWaypoints.getState().drainStagedPhotos())
    await quietly(() => drainPendingPhotos())
  })().finally(() => {
    photos = null
  })
  return photos
}

/** Start the loop; returns a stop function. */
export function startSyncLoop(): () => void {
  if (typeof window === 'undefined') return () => {}
  const kick = () => {
    void flushAll()
  }
  const onVisible = () => {
    if (document.visibilityState === 'visible') kick()
  }
  const timer = window.setInterval(kick, SYNC_EVERY_MS)
  window.addEventListener('online', kick)
  document.addEventListener('visibilitychange', onVisible)
  void quietly(retryLostSignal)
  kick()
  return () => {
    window.clearInterval(timer)
    window.removeEventListener('online', kick)
    document.removeEventListener('visibilitychange', onVisible)
  }
}
