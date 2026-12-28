import { hemispheresAt, type Hemispheres } from '@/lib/coordBoxes'
import { formatAxis, type Axis } from '@/lib/coords'
import { haversineNM, NM_TO_METERS } from '@/lib/geo'
import { useCoordFormat, type CoordFormat } from '@/store/useCoordFormat'

/**
 * Two checks on a position before anything is searched around it: can it be
 * where this boat works, and how good was the GPS fix it came from.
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

/**
 * What is odd about a position, in words, or null.
 *
 * With a fix it is the distance. Without one it is the side of the world: the
 * other one from where this phone last was, or, for a phone that has never
 * known, decimal degrees with no minus sign at all. "94.81" is a valid East
 * longitude, and a forgotten minus puts a Gulf Coast search in Asia.
 */
export function oddPosition(
  p: Point,
  here: Point | null | undefined,
  side: Hemispheres | null,
  format: CoordFormat,
): string | null {
  const is = hemispheresAt(p)
  if (!is) return null
  if (here) {
    const nm = farAwayNM(p, here)
    return nm === null ? null : farAwayText(nm)
  }
  // The letter spelled out: it is what this asks about.
  const half = (dd: number, axis: Axis) =>
    format === 'dd' ? Math.abs(dd).toFixed(5) : formatAxis(Math.abs(dd), axis, format).replace(/ [NE]$/, '')
  const reads = `This is ${half(p.lat, 'lat')} ${is.lat === 'N' ? 'North' : 'South'}, ${half(p.lon, 'lon')} ${is.lon === 'E' ? 'East' : 'West'}.`
  const minus = format === 'dd' ? ' In decimal degrees, South and West need a minus sign.' : ''
  if (side) {
    return side.lat === is.lat && side.lon === is.lon
      ? null
      : `${reads} This phone was last ${side.lat === 'N' ? 'North' : 'South'} and ${side.lon === 'E' ? 'East' : 'West'}.${minus}`
  }
  return format === 'dd' && is.lat === 'N' && is.lon === 'E' ? `${reads}${minus} This phone does not know where it is, so it cannot check.` : null
}

/** True to go on. Asks only when something about the position is odd. */
export function confirmFar(p: Point, here: Point | null | undefined): boolean {
  const { side, format } = useCoordFormat.getState()
  const odd = oddPosition(p, here, side, format)
  return odd === null || window.confirm(`${odd}\n\nUse it anyway?`)
}

/** Some receivers say 0 or -1 for "not known". */
const isAccuracy = (m: number | null | undefined): m is number => m != null && Number.isFinite(m) && m > 0

/** A phone fix is taken as no better than this, whatever it claims. */
const BEST_FIX_ERROR_NM = 0.1

/**
 * The position error to search with, nautical miles, from the accuracy the
 * phone reported in metres: rounded UP to the next hundredth, never below 0.1.
 * Null when the phone did not say how good the fix is: nobody knows then.
 */
export function fixErrorNM(accuracyM: number | null | undefined): number | null {
  if (!isAccuracy(accuracyM)) return null
  return Math.max(BEST_FIX_ERROR_NM, Math.ceil((accuracyM / NM_TO_METERS) * 100 - 1e-9) / 100)
}

/** Worst accuracy still treated as an ordinary fix when the crew set no limit of their own. */
const ROUGH_M = 100

export type FixQuality = 'good' | 'rough' | 'unknown'

/** How far to trust a fix. `limitM` is the crew's accuracy limit; 0 means they take any. */
export function fixQuality(accuracyM: number | null | undefined, limitM = 0): FixQuality {
  if (!isAccuracy(accuracyM)) return 'unknown'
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
