import { haversineNM, NM_TO_METERS } from '@/lib/geo'

/**
 * Two checks on a position before anything is searched around it: is it
 * anywhere near this boat, and how good was the GPS fix it came from.
 *
 * Neither ever refuses a position. They say what is odd and let the crew
 * decide, because the odd one is sometimes right.
 */

type Point = { lat: number; lon: number }

/** Beyond this from the phone, a typed position is far more often a slip than a job. */
export const FAR_NM = 200

/** Miles from here, when that is far enough to ask about. Null when near, or not known. */
export function farAwayNM(p: Point, here: Point | null | undefined): number | null {
  if (!here || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return null
  const nm = haversineNM(here.lat, here.lon, p.lat, p.lon)
  return Number.isFinite(nm) && nm > FAR_NM ? nm : null
}

export function farAwayText(nm: number): string {
  return `This is ${Math.round(nm).toLocaleString('en-US')} NM from this phone. Check N or S, and E or W (a minus sign in decimal degrees).`
}

/** True to go on. Asks only when the position is a long way from the phone. */
export function confirmFar(p: Point, here: Point | null | undefined): boolean {
  const nm = farAwayNM(p, here)
  return nm === null || window.confirm(`${farAwayText(nm)}\n\nUse it anyway?`)
}

/** A phone fix is taken as no better than this, whatever it claims. */
const BEST_FIX_ERROR_NM = 0.1

/**
 * The position error to search with, nautical miles, from the accuracy the
 * phone reported in metres: rounded UP to the next hundredth, never below 0.1.
 */
export function fixErrorNM(accuracyM: number | null | undefined): number {
  if (accuracyM == null || !Number.isFinite(accuracyM) || accuracyM <= 0) return BEST_FIX_ERROR_NM
  return Math.max(BEST_FIX_ERROR_NM, Math.ceil((accuracyM / NM_TO_METERS) * 100 - 1e-9) / 100)
}

/** Worst accuracy still treated as an ordinary fix when the crew set no limit of their own. */
const ROUGH_M = 100

export type FixQuality = 'good' | 'rough' | 'unknown'

/** How far to trust a fix. `limitM` is the crew's accuracy limit; 0 means they take any. */
export function fixQuality(accuracyM: number | null | undefined, limitM = 0): FixQuality {
  if (accuracyM == null || !Number.isFinite(accuracyM)) return 'unknown'
  return accuracyM > (limitM > 0 ? limitM : ROUGH_M) ? 'rough' : 'good'
}

/**
 * The accuracy as words for a record whose table has no column for it
 * ("GPS within 1800 m"). Empty for a good fix, where it would only be noise.
 */
export function accuracyNote(accuracyM: number | null | undefined, limitM = 0): string {
  const q = fixQuality(accuracyM, limitM)
  if (q === 'good') return ''
  return q === 'unknown' ? 'GPS accuracy not known' : `Rough GPS: within ${Math.round(accuracyM as number)} m`
}

/** A crew's own words with the accuracy after them. */
export function withAccuracy(text: string, accuracyM: number | null | undefined, limitM = 0): string {
  return [text.trim(), accuracyNote(accuracyM, limitM)].filter(Boolean).join('. ')
}
