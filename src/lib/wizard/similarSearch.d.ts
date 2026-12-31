/**
 * Types for similarSearch.js, which is RescueGPS's file, byte for byte
 * (frontend/src/features/incident/wizardContract/), with its cases beside it.
 */

/** A search as the rule compares it. Null: not known. */
export interface ComparedSearch {
  id: string | null
  clientId: string | null
  type: string | null
  status: string
  exercise: boolean
  lat: number | null
  lng: number | null
  radiusNm: number | null
  /** Null while the start screen is open. */
  openedAt: string | null
  lastSeenAt: string | null
}
export interface SimilarFound {
  id: string
  type: string | null
  distanceNm: number | null
  openedMinutesAgo: number | null
  hasPlace: boolean
  /** How many others could be the same one too. */
  more: number
}
export const SAME_WITHIN_H: number
export const NO_PLACE_WITHIN_MIN: number
export const AFTER_START_MIN: number
export const PLACE_MARGIN_NM: number
export function similarSearch(
  mine: ComparedSearch,
  others: ComparedSearch[],
  nowMs: number,
  answered?: { notTheSame?: string[]; told?: string[] },
): SimilarFound | null
export function similarLine(found: SimilarFound | null): string
