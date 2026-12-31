/**
 * What a crew logged before its search was opened belongs to that search: the
 * last known position is very often recorded first. Each phone puts its own
 * crew's records on it, because only they (or a team admin) may change them.
 */
import { mayChange } from '@/lib/mayChange'
import { incidentTimeAfter } from '@/lib/searchDatum'
import type { Incident, LkpPayload, SarRecord } from '@/lib/types'
import type { Patch } from '@/lib/wizard/answers'
import { forgetPlace } from '@/lib/wizard/incidentRow'
import { useSarRecords } from '@/store/useSarRecords'

/** A previous search's records are older than this and stay out of it. */
const BEFORE_MS = 24 * 3_600_000

/** An LKP is recorded for when somebody was last seen, which may be days ago. */
const entered = (r: SarRecord) => new Date(r.kind === 'lkp' ? r.created_at : r.recorded_at).getTime()

export function untaggedFor(incident: Pick<Incident, 'team_id' | 'created_at'>, records: SarRecord[]): SarRecord[] {
  const from = new Date(incident.created_at).getTime() - BEFORE_MS
  // Not those of a search command removed: a test's position is nobody's.
  const { leftBehind } = useSarRecords.getState()
  return records.filter(
    (r) => r.incident_id === null && r.team_id === incident.team_id && entered(r) >= from && !leftBehind.includes(r.id),
  )
}

/** Put what this crew may change on the incident. How many went. */
export async function adoptOwn(incident: Pick<Incident, 'id' | 'team_id' | 'created_at'>): Promise<number> {
  const { visible, updateRecord } = useSarRecords.getState()
  const mine = untaggedFor(incident, visible()).filter(mayChange)
  for (const r of mine) await updateRecord(r.id, { incident_id: incident.id })
  return mine.length
}

function lkpSourceOf(lkp: SarRecord): string {
  const source = (lkp.payload as LkpPayload).source
  // RescueGPS marks field-originated GPS fixes as field_gps; the other two
  // source names it takes as-is.
  return source === 'gps' ? 'field_gps' : source
}

/** What a new last known position changes on the crew's own search: the row command reads always has the newest one. */
export function lkpPatch(
  incident: Pick<Incident, 'lkp_lat' | 'lkp_lng' | 'incident_time'>,
  lkp: { lat: number | null; lon: number | null; recorded_at: string; payload: LkpPayload },
): Patch {
  const { payload } = lkp
  return {
    lkp_lat: lkp.lat,
    lkp_lng: lkp.lon,
    lkp_time: lkp.recorded_at,
    lkp_source: payload.source === 'gps' ? 'field_gps' : payload.source,
    ...forgetPlace(incident, { lat: lkp.lat, lng: lkp.lon }),
    ...(payload.last_seen_alive ? { time_last_alive: payload.last_seen_alive } : {}),
    // Means "went into the water" on their side too.
    incident_time: incidentTimeAfter(incident.incident_time, { recorded_at: lkp.recorded_at, time_in_water: payload.time_in_water }),
  }
}

/**
 * The last known position logged before the search was opened, against what
 * the wizard was told: what goes on the incident, or null when the wizard
 * gave a position itself. When only the wizard says when they went in, the
 * record says it too from now on.
 */
export async function adoptLkp(
  incident: Pick<Incident, 'lkp_lat' | 'incident_time'>,
  lkp: SarRecord,
): Promise<Pick<Incident, 'lkp_lat' | 'lkp_lng' | 'lkp_time' | 'lkp_source' | 'incident_time'> | null> {
  const payload = lkp.payload as LkpPayload
  if (incident.incident_time && !payload.time_in_water && mayChange(lkp)) {
    await useSarRecords.getState().updateRecord(lkp.id, {
      payload: { ...payload, time_in_water: incident.incident_time },
    })
  }
  if (incident.lkp_lat != null) return null
  return {
    lkp_lat: lkp.lat,
    lkp_lng: lkp.lon,
    lkp_time: lkp.recorded_at,
    lkp_source: lkpSourceOf(lkp),
    incident_time: incident.incident_time ?? payload.time_in_water ?? lkp.recorded_at,
  }
}
