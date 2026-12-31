/**
 * What teammates and command record on this incident, as they record it.
 *
 * Assignments, messages, hazards, catch points and search areas already came
 * live; waypoints, clues / field records (sar_records) and the subject
 * description only arrived on the next full load, so a clue a teammate logged
 * was not on this phone until someone happened to reload. These three, and
 * the weather and the drift run from command, now come over Realtime too.
 *
 * The live link does not replay what it missed, so after any gap they are read
 * again in full: when the link is up again, when the signal or the app comes
 * back, and every RECORDS_REFRESH_MS for a link that stays down unnoticed.
 */
import { supabase } from '@/lib/supabase'
import { useWaypoints } from '@/store/useWaypoints'
import { useSarRecords } from '@/store/useSarRecords'
import { useCommandConditions } from '@/store/useCommandConditions'
import { useCommandDrift } from '@/store/useCommandDrift'
import { DRIFT_AREAS_KEY } from '@/lib/driftAreas'
import { useVictims } from '@/store/useVictims'
import { useAnswers } from '@/store/useAnswers'
import type { SarRecord, Waypoint } from '@/lib/types'

interface Change<T> {
  eventType: 'INSERT' | 'UPDATE' | 'DELETE'
  new: T | Record<string, never>
  old: Partial<T>
}

/** The slowest of the reasons to read again: these are whole lists. */
export const RECORDS_REFRESH_MS = 5 * 60_000

/** What only command records: the survival clock runs on its water temperature. */
export function readFromCommand(incidentId: string): void {
  void useCommandConditions.getState().load(incidentId)
  void useCommandDrift.getState().load(incidentId)
}

function readAgain(incidentId: string): void {
  void useWaypoints.getState().load()
  void useSarRecords.getState().load()
  void useVictims.getState().load(incidentId)
  void useAnswers.getState().load(incidentId)
  readFromCommand(incidentId)
}

/** Subscribe to the incident's waypoints, field records and subject; returns unsubscribe. */
export function subscribeIncidentRecords(incidentId: string): () => void {
  const filter = `incident_id=eq.${incidentId}`
  const channel = supabase
    .channel(`navmate-records-${incidentId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'waypoints', filter }, (p) => {
      const c = p as unknown as Change<Waypoint>
      if (c.eventType === 'DELETE') {
        if (c.old?.id) useWaypoints.getState().applyRemote({ id: c.old.id } as Waypoint, true)
      } else useWaypoints.getState().applyRemote(c.new as Waypoint)
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sar_records', filter }, (p) => {
      const c = p as unknown as Change<SarRecord>
      if (c.eventType === 'DELETE') {
        if (c.old?.id) useSarRecords.getState().applyRemote({ id: c.old.id } as SarRecord, true)
      } else useSarRecords.getState().applyRemote(c.new as SarRecord)
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'victims', filter }, () => {
      // The description is read through the store's own (narrow) select.
      void useVictims.getState().load(incidentId)
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'environmental_data', filter }, () => {
      void useCommandConditions.getState().load(incidentId)
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'incident_shared_state', filter }, (p) => {
      // Command keeps much more under other keys: none of it is for a crew.
      if ((p.new as { key?: string } | null)?.key === DRIFT_AREAS_KEY) void useCommandDrift.getState().load(incidentId)
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') readAgain(incidentId)
    })
  // Not only once the live link is up: on a poor signal that can take minutes.
  readFromCommand(incidentId)
  const again = () => readAgain(incidentId)
  const onVisible = () => {
    if (document.visibilityState === 'visible') again()
  }
  const timer = setInterval(again, RECORDS_REFRESH_MS)
  window.addEventListener('online', again)
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    clearInterval(timer)
    window.removeEventListener('online', again)
    document.removeEventListener('visibilitychange', onVisible)
    void supabase.removeChannel(channel)
  }
}
