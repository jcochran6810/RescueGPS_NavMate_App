/**
 * Where a clue was found. Most are at the boat; one seen ashore, passed on by
 * radio, or logged with no GPS gets its position from the map or typed in, and
 * that is an estimate: command drifts a clue back from its position, so it is
 * never passed on as if the phone had measured it.
 */
import { CLUE_LABEL } from '@/lib/otherCrews'
import type { CluePayload } from '@/lib/types'

export interface Place {
  lat: number
  lon: number
  source: 'gps' | 'map' | 'typed'
  /** Metres. Null: not a GPS fix, or the phone did not say. */
  accuracy_m: number | null
}

export const NO_PLACE: Place = { lat: Number.NaN, lon: Number.NaN, source: 'typed', accuracy_m: null }

const ESTIMATE = { map: 'Position is an estimate, chosen on the map', typed: 'Position is an estimate, typed in' } as const

/** "Position is an estimate, typed in", or null for one the phone measured. */
export const estimateWords = (p: Pick<CluePayload, 'position_source'>): string | null =>
  p.position_source === 'map' || p.position_source === 'typed' ? ESTIMATE[p.position_source] : null

/**
 * The columns of a clue at this place. Command's list shows the description
 * and the position only, so an estimate is said in the description too; the
 * crew's own words stay as they are in `note`.
 */
export function clueAt(
  clue: { clue_type: CluePayload['clue_type']; note: string; photo_path?: string | null },
  place: Place | null,
): { lat: number | null; lon: number | null; payload: CluePayload } {
  const estimate = place && estimateWords({ position_source: place.source })
  const note = clue.note.trim()
  const description = estimate ? [note || CLUE_LABEL[clue.clue_type], estimate].join('. ') : note
  return {
    lat: place?.lat ?? null,
    lon: place?.lon ?? null,
    payload: {
      clue_type: clue.clue_type,
      ...(description ? { description } : {}),
      ...(clue.photo_path ? { photo_path: clue.photo_path } : {}),
      ...(place ? { position_source: place.source } : {}),
      ...(place?.source === 'gps' ? { accuracy_m: place.accuracy_m } : {}),
    },
  }
}
