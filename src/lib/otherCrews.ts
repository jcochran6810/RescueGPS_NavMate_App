/**
 * What crews of other teams recorded on the same search.
 *
 * Shown to read, never worked with: `recordsForSearch` leaves these out on
 * purpose, because the datum, the pattern and the survival clock take the
 * newest position and conditions from it, and another crew's would come in
 * without anybody saying so.
 */
import { compassPoint } from '@/lib/geo'
import { recordsForSearch } from '@/lib/incident'
import { currentMarkers, markerDrift } from '@/lib/markers'
import { latestConditions } from '@/lib/searchDatum'
import type { CluePayload, DriftMarkerPayload, SarKind, SarRecord } from '@/lib/types'

export const CLUE_LABEL: Record<CluePayload['clue_type'], string> = {
  debris: 'Debris',
  clothing: 'Clothing',
  vessel: 'Vessel',
  life_jacket: 'Life jacket',
  personal_item: 'Personal item',
  fuel_sheen: 'Fuel sheen',
  other: 'Other',
}

/** Newest first. Empty off a search. */
export function otherCrewsRecords(all: SarRecord[], teamId: string | null, incidentId: string | null): SarRecord[] {
  if (!incidentId) return []
  const ours = new Set(recordsForSearch(all, teamId, incidentId).map((r) => r.id))
  const theirs = all.filter((r) => r.incident_id === incidentId && !r.deleted_at && !ours.has(r.id))
  return [...theirs.filter((r) => r.kind !== 'drift_marker'), ...currentMarkers(theirs.filter((r) => r.kind === 'drift_marker'))]
    .sort((a, b) => Date.parse(b.recorded_at) - Date.parse(a.recorded_at))
}

export const KIND_LABEL: Record<SarKind, string> = {
  lkp: 'Last known position',
  clue: 'Clue',
  drift_marker: 'Drift marker',
  environment: 'Conditions',
}

const deg = (d: number) => `${compassPoint(d)} (${String(Math.round(d) % 360).padStart(3, '0')}°)`

/** What it says, in one line. Only what is on the record. */
export function readsAs(r: SarRecord, fmt: { knots: (kn: number) => string; temp: (c: number) => string }): string {
  if (r.kind === 'clue') {
    const p = r.payload as CluePayload
    const words = p.description?.trim() || r.note.trim()
    return [CLUE_LABEL[p.clue_type] ?? p.clue_type, words].filter(Boolean).join(': ')
  }
  if (r.kind === 'environment') {
    const { wind, current, waterTemp } = latestConditions([r])
    return [
      wind && (wind.kts === 0 ? 'no wind' : `wind ${fmt.knots(wind.kts)} from ${deg(wind.fromDeg)}`),
      current && (current.kts === 0 ? 'no current' : `current ${fmt.knots(current.kts)} toward ${deg(current.towardDeg)}`),
      waterTemp && `water ${fmt.temp(waterTemp.c)}`,
      r.note.trim(),
    ].filter(Boolean).join(', ')
  }
  if (r.kind === 'drift_marker') {
    const p = r.payload as DriftMarkerPayload
    const last = p.samples?.at(-1)
    const read = p.retrieve ? markerDrift(p).reading : last ? { driftKts: last.drift_kts, setDeg: last.set_deg } : null
    const way = read ? `drifted ${fmt.knots(read.driftKts)} toward ${deg(read.setDeg)}` : ''
    return [p.retrieve ? 'picked up' : 'in the water', way, r.note.trim()].filter(Boolean).join(', ')
  }
  return r.note.trim()
}
