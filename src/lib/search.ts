/**
 * Search patterns and coverage — the aids a single unit uses to actually run
 * a search, computed on the device.
 *
 * Everything here is ported from the RescueGPS (rescuegps-navigator-pro)
 * ontology — IAMSAR Vol II Ch 5 as amended by MSC.1/Circ.1594 — and speaks
 * that system's language: pattern codes SS/VS/PS/CL, the generator ids its
 * `field_assignments.pattern_type` column carries, sweep widths in NM,
 * coverage C = W / S, POD = 1 − e^(−C).
 *
 * Deliberately light: leg geometry, spacing guidance and a time estimate.
 * The Monte Carlo drift engine, effort allocation and probability maps stay
 * on the command side — a phone plans and steers one unit's pattern, no more.
 */

import { projectPosition } from './sar'
import { bearingDeg, haversineNM } from './geo'

/* -------------------------------------------------------------------------
 * Pattern geometry
 * ---------------------------------------------------------------------- */

export type PatternCode = 'SS' | 'VS' | 'PS' | 'CL'

/** RescueGPS `field_assignments.pattern_type` values, per pattern code. */
export const PATTERN_GENERATOR_ID: Record<PatternCode, string> = {
  SS: 'expanding-square',
  VS: 'sector',
  PS: 'parallel',
  CL: 'creeping-line',
}

export const PATTERN_NAMES: Record<PatternCode, string> = {
  SS: 'Expanding square',
  VS: 'Sector search',
  PS: 'Parallel track',
  CL: 'Creeping line',
}

export interface LatLon {
  lat: number
  lon: number
}

export interface PatternLeg {
  /** 1-based leg number. */
  n: number
  from: LatLon
  to: LatLon
  /** Commanded course, degrees true. */
  courseDeg: number
  lengthNM: number
  /** Connectors are the short cross-legs between search legs. */
  kind: 'search' | 'connector'
}

export interface SearchPatternPlan {
  code: PatternCode
  /** Commence search point. For SS and VS this is always the datum. */
  csp: LatLon
  /** Every point in order, CSP first — what gets drawn and steered. */
  points: LatLon[]
  legs: PatternLeg[]
  totalNM: number
  spacingNM: number
}

/**
 * Legs from an ordered list of points: leg i is the one arriving at
 * `points[i]`. Exported because a plotted route is the same object as a
 * pattern — one definition of a leg means the steering card cannot drift
 * between the two.
 */
export function buildLegs(
  points: LatLon[],
  searchLeg: (i: number) => boolean,
): {
  legs: PatternLeg[]
  totalNM: number
} {
  const legs: PatternLeg[] = []
  let totalNM = 0
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1]
    const to = points[i]
    const lengthNM = haversineNM(from.lat, from.lon, to.lat, to.lon)
    totalNM += lengthNM
    legs.push({
      n: i,
      from,
      to,
      courseDeg: bearingDeg(from.lat, from.lon, to.lat, to.lon),
      lengthNM,
      kind: searchLeg(i) ? 'search' : 'connector',
    })
  }
  return { legs, totalNM }
}

/**
 * Expanding square (SS): CSP is always the datum — the ontology is emphatic
 * about that — first leg on `orientationDeg` (normally the drift direction),
 * every turn 90° to starboard, and leg i is `ceil(i/2) × S` long: 1S, 1S,
 * 2S, 2S, 3S, 3S… For a datum known well and a small area.
 */
export function expandingSquare(
  datum: LatLon,
  spacingNM: number,
  numLegs: number,
  orientationDeg = 0,
): SearchPatternPlan {
  const points: LatLon[] = [datum]
  let at = datum
  for (let i = 1; i <= numLegs; i++) {
    const course = (orientationDeg + 90 * (i - 1)) % 360
    const length = Math.ceil(i / 2) * spacingNM
    at = projectPosition(at.lat, at.lon, course, length)
    points.push(at)
  }
  const { legs, totalNM } = buildLegs(points, () => true)
  return { code: 'SS', csp: datum, points, legs, totalNM, spacingNM }
}

/**
 * More legs than this is not a pattern one crew can run. A plan stopped by it
 * does not reach the edge of the search area, and says so (lib/patternPlan).
 */
export const MAX_PATTERN_LEGS = 40

/**
 * How many square legs it takes to sweep out to `radiusNM` around the datum.
 * After 4m legs the square's half-width is m × S, so the whole circle of
 * radius r is inside after 4 × ceil(r / S) legs. Clamped to something a
 * single crew can actually run.
 */
export function expandingSquareLegsFor(
  radiusNM: number,
  spacingNM: number,
): number {
  if (!(radiusNM > 0) || !(spacingNM > 0)) return 8
  return Math.min(MAX_PATTERN_LEGS, Math.max(4, 4 * Math.ceil(radiusNM / spacingNM)))
}

/**
 * Sector search (VS): three equilateral triangles with bases 120° apart —
 * the three-leaf clover — 9 legs, every one of length R, every pass back
 * through the datum, which is where a drifting person most probably is.
 * First leg down-drift by convention. Every turn is 120° to the right, and
 * the boat goes straight on through the datum into the next triangle:
 * courses β, β+120, β+240, β+240, β, β+120, β+120, β+240, β. The command
 * system draws the same nine legs in the same order (its searchPatterns.js,
 * `generateSector`): change one and the other must change with it.
 */
export function sectorSearch(
  datum: LatLon,
  radiusNM: number,
  firstLegDeg = 0,
): SearchPatternPlan {
  const points: LatLon[] = [datum]
  for (let t = 0; t < 3; t++) {
    const base = (firstLegDeg + 240 * t) % 360
    // Both vertices sit R from the datum, 60° apart, so the chord between
    // them is also R — an equilateral triangle through the CSP.
    points.push(projectPosition(datum.lat, datum.lon, base, radiusNM))
    points.push(
      projectPosition(datum.lat, datum.lon, (base + 60) % 360, radiusNM),
    )
    points.push(datum)
  }
  const { legs, totalNM } = buildLegs(points, () => true)
  return { code: 'VS', csp: datum, points, legs, totalNM, spacingNM: radiusNM }
}

/**
 * The longest legs of a sector search by a boat, NM: "marine craft use a
 * maximum radius of 5 miles" (COMDTINST 16130.2I, H.7.3.5).
 */
export const SECTOR_RADIUS_MAX_NM = 5

/**
 * The leg length to suggest for a sector search, NM: "the search radius should
 * be about twice the sweep width" for a first search by a boat (the same book,
 * 3.4.2.1(c)), and out to the edge of the area when that is further. The IMO's
 * usual 2 to 5 NM is for larger searches: with 2 NM legs one pass finds a
 * person about 35 % of the time, with twice the sweep width about 76 %. For a
 * raft or a boat twice the width is longer than 2 NM, which would thin the
 * search out and take most of a day, so 2 NM stays the most it asks for there.
 */
export function suggestedSectorRadiusNM(areaRadiusNM: number, sweepNM: number): number {
  const nm = Math.max(areaRadiusNM, Math.min(2, 2 * sweepNM))
  return Math.min(SECTOR_RADIUS_MAX_NM, Math.round(nm * 100) / 100)
}

/**
 * Average coverage of a sector search of nine legs of length R: track miles
 * times width over the area of the circle, 9 R W / (pi R squared), which the
 * same book prints as 2.86 W / R (3.4.2.6 and page 3-76). Its page H-121 has
 * 2 W / R, a third less; a count along the nine legs agrees with 2.86.
 */
export function sectorCoverage(sweepNM: number, radiusNM: number): number {
  return coverageFactor(2.86 * sweepNM, radiusNM)
}

/**
 * Parallel track (PS): serpentine legs of `legLengthNM` along
 * `orientationDeg` (the area's long axis when there is one), `spacingNM`
 * apart, centred on the datum both across and along the legs so the most
 * probable position is in the middle of the swept box.
 */
export function parallelSweep(
  center: LatLon,
  legLengthNM: number,
  spacingNM: number,
  numLegs: number,
  orientationDeg = 0,
): SearchPatternPlan {
  const port = (orientationDeg + 270) % 360
  const stbd = (orientationDeg + 90) % 360
  const back = (orientationDeg + 180) % 360

  let corner = projectPosition(
    center.lat,
    center.lon,
    port,
    ((numLegs - 1) * spacingNM) / 2,
  )
  corner = projectPosition(corner.lat, corner.lon, back, legLengthNM / 2)

  const points: LatLon[] = [corner]
  let at = corner
  for (let i = 0; i < numLegs; i++) {
    const course = i % 2 === 0 ? orientationDeg : back
    at = projectPosition(at.lat, at.lon, course, legLengthNM)
    points.push(at)
    if (i < numLegs - 1) {
      at = projectPosition(at.lat, at.lon, stbd, spacingNM)
      points.push(at)
    }
  }
  const { legs, totalNM } = buildLegs(points, (i) => i % 2 === 1)
  return { code: 'PS', csp: corner, points, legs, totalNM, spacingNM }
}

/**
 * Creeping line (CL): legs perpendicular to `advanceDeg`, advancing S along
 * it after each — the drift-aligned search, run when the object is moving
 * and the area is elongated along its track. The swept box is centred on the
 * datum: the first leg lies up-drift of it and the pattern creeps down-drift
 * across it. (It used to start AT the datum, which left the up-drift half of
 * the search circle out.)
 */
export function creepingLine(
  datum: LatLon,
  legLengthNM: number,
  spacingNM: number,
  numLegs: number,
  advanceDeg = 0,
): SearchPatternPlan {
  const left = (advanceDeg + 270) % 360
  const right = (advanceDeg + 90) % 360

  const back = (advanceDeg + 180) % 360

  const first = projectPosition(datum.lat, datum.lon, back, ((numLegs - 1) * spacingNM) / 2)
  const start = projectPosition(first.lat, first.lon, left, legLengthNM / 2)
  const points: LatLon[] = [start]
  let at = start
  for (let i = 0; i < numLegs; i++) {
    const course = i % 2 === 0 ? right : left
    at = projectPosition(at.lat, at.lon, course, legLengthNM)
    points.push(at)
    if (i < numLegs - 1) {
      at = projectPosition(at.lat, at.lon, advanceDeg, spacingNM)
      points.push(at)
    }
  }
  const { legs, totalNM } = buildLegs(points, (i) => i % 2 === 1)
  return { code: 'CL', csp: start, points, legs, totalNM, spacingNM }
}

/* -------------------------------------------------------------------------
 * Sweep width, spacing and POD
 * ---------------------------------------------------------------------- */

export type ObjectVisibility = 'high' | 'medium' | 'low'
export type SeaClass = 'calm' | 'moderate' | 'rough'

export const SEA_CLASSES: { id: SeaClass; label: string }[] = [
  { id: 'calm', label: 'Calm (up to 3 ft)' },
  { id: 'moderate', label: 'Moderate (over 3 to 5 ft)' },
  { id: 'rough', label: 'Rough (over 5 ft)' },
]

/** What a lookout may be looking for, as rows of the published table. */
export type PublishedRow = 'person_in_water' | 'raft_1' | 'power_boat_15' | 'power_boat_20' | 'sail_boat_15'

/** The visibilities the published widths are printed for, NM, as far as this uses them. */
const PUBLISHED_VISIBILITY_NM = [1, 3, 5, 10] as const

/**
 * What a small boat's lookout sweeps by day, NM, at each of those: Table H-19,
 * "Uncorrected Visual Sweep Width, Vessels and Boats", small boat columns,
 * U.S. Coast Guard Addendum COMDTINST 16130.2I. The command system reads the
 * same table under the same names. Where the size is not known the smallest
 * row is the one named, so the width is not overstated.
 */
export const PUBLISHED_ROWS: Record<PublishedRow, readonly [number, number, number, number]> = {
  person_in_water: [0.2, 0.2, 0.3, 0.3],
  raft_1: [0.7, 1.3, 1.7, 2.3],
  power_boat_15: [0.4, 0.8, 1.1, 1.5],
  power_boat_20: [0.8, 1.5, 2.2, 3.3],
  sail_boat_15: [0.8, 1.5, 2.1, 3.0],
}

/** Table H-10 of the same book, for a person, a raft or a boat under 30 ft. */
const PUBLISHED_SEA_FACTOR: Record<SeaClass, number> = { calm: 1, moderate: 0.5, rough: 0.25 }

/**
 * The same table's rows by wind: up to 15 kn nothing, over 15 to 25 kn half,
 * over 25 kn a quarter. A wind nobody read takes nothing off, and 1 says so.
 */
export function windFactor(windKts: number | null | undefined): number {
  if (windKts == null || !Number.isFinite(windKts) || windKts <= 15) return 1
  return windKts <= 25 ? 0.5 : 0.25
}

/** Wind and sea are one correction, the larger of the two (H.3.5.3(d)). */
const weatherFactor = (sea: SeaClass, windKts: number | null | undefined) =>
  Math.min(PUBLISHED_SEA_FACTOR[sea], windFactor(windKts))

/** The wind takes more off the width than the sea the crew picked does. */
export const windNarrowsIt = (sea: SeaClass, windKts: number | null | undefined): boolean =>
  windFactor(windKts) < PUBLISHED_SEA_FACTOR[sea]

/**
 * What is left of the daylight width at night for a lookout without goggles,
 * at the most: "no more than ten (10) percent of their daylight values", the
 * same book, H.4.2.3(a)(4). For an object with no light on it.
 */
export const NIGHT_SHARE = 0.1

/** Clear enough that how far you can see does not narrow the strip, NM. */
export const CLEAR_VISIBILITY_NM = 10

/** The row read when nobody says what is being looked for. */
const ROW_FOR: Record<ObjectVisibility, PublishedRow> = {
  low: 'person_in_water',
  medium: 'power_boat_15',
  high: 'power_boat_20',
}

/**
 * The published width at a visibility. Between two columns in proportion, as
 * the book allows. Under 1 NM nothing is published: the 1 NM width is taken
 * down in proportion to the visibility, which is our own estimate, and the
 * screen says so.
 */
function publishedWidthNM(row: PublishedRow, visibilityNM: number): number {
  const w = PUBLISHED_ROWS[row]
  const v = PUBLISHED_VISIBILITY_NM
  if (visibilityNM <= v[0]) return w[0] * (visibilityNM / v[0])
  for (let i = 1; i < v.length; i++) {
    if (visibilityNM <= v[i]) return w[i - 1] + ((w[i] - w[i - 1]) * (visibilityNM - v[i - 1])) / (v[i] - v[i - 1])
  }
  return w[w.length - 1]
}

/**
 * Sweep width for an unaided visual search from a small vessel: the published
 * width for what is looked for and how far you can see, with the weather taken
 * off it, and a tenth of that at night. Nobody said how far you can see: the
 * width for clear weather, and the screen says that it is.
 */
export function sweepWidthNM(
  visibility: ObjectVisibility,
  opts: {
    night?: boolean
    sea?: SeaClass
    windKts?: number | null
    visibilityNM?: number | null
    seenAs?: PublishedRow
  } = {},
): number {
  const said = opts.visibilityNM
  const seeing = said == null || !Number.isFinite(said) || said <= 0 ? CLEAR_VISIBILITY_NM : said
  const byDay =
    publishedWidthNM(opts.seenAs ?? ROW_FOR[visibility], seeing) * weatherFactor(opts.sea ?? 'calm', opts.windKts)
  return opts.night ? byDay * NIGHT_SHARE : byDay
}

/**
 * The closest lanes a boat can steer by hand, NM: "a track spacing of 0.1 NM
 * is the lower practical limit for accurate surface navigation", the same
 * book, H.5.4.4.
 */
export const MIN_SPACING_NM = 0.1

/** Which rule a suggested spacing follows; the screen says which. */
export type SpacingRule = 'first_search_person' | 'sweep_width' | 'closest_lanes'

/**
 * The track spacing to suggest.
 *
 * The book has two rules, and for a person they differ. Lanes one sweep width
 * apart find about 63 % in one pass. For a person in the water, and a boat
 * that has no plan from command, it recommends 0.1 NM (H.5.4.4, Table 3-1):
 * three times as close, so it finds more. "Increased proportionally" where the
 * probable error of the position is over 0.5 NM is read here as 0.2 x E, and
 * never wider than the sweep width. The limit of what can be steered is applied
 * last: at night or in a rough sea it is wider than the strip a lookout covers.
 */
export function suggestedSpacing(o: {
  sweepNM: number
  /** A person in the water is what is looked for, not a raft, a boat or a thing. */
  person: boolean
  /** Total probable error of the position (E), NM; null where nothing gives it. */
  errorNM: number | null
}): { spacingNM: number; rule: SpacingRule } {
  const first = o.errorNM !== null && o.errorNM > 0.5 ? 0.2 * o.errorNM : MIN_SPACING_NM
  const wanted = o.person ? Math.min(first, o.sweepNM) : o.sweepNM
  const spacingNM = Math.max(MIN_SPACING_NM, Math.round(wanted * 100) / 100)
  const rule = o.sweepNM < MIN_SPACING_NM ? 'closest_lanes' : o.person && first < o.sweepNM ? 'first_search_person' : 'sweep_width'
  return { spacingNM, rule }
}

/** Coverage factor C = W / S — the ontology's convention, kept that way up. */
export function coverageFactor(sweepNM: number, spacingNM: number): number {
  if (!(sweepNM > 0) || !(spacingNM > 0)) return 0
  return sweepNM / spacingNM
}

/** POD for one uniform pass at coverage C: 1 − e^(−C). C=1 → 63 %. */
export function podForCoverage(c: number): number {
  if (!(c > 0)) return 0
  return 1 - Math.exp(-c)
}

/** Koopman: the spacing that delivers a target POD for a sweep width. */
export function spacingForPOD(sweepNM: number, targetPod: number): number {
  if (!(sweepNM > 0) || !(targetPod > 0) || targetPod >= 1) return Number.NaN
  return -sweepNM / Math.log(1 - targetPod)
}

/** Cumulative POD over repeated independent passes. */
export function cumulativePOD(pods: number[]): number {
  let miss = 1
  for (const p of pods) {
    if (Number.isFinite(p) && p > 0) miss *= 1 - Math.min(1, p)
  }
  return 1 - miss
}

/* -------------------------------------------------------------------------
 * Timing and selection
 * ---------------------------------------------------------------------- */

/**
 * Time to run a pattern: track distance at search speed plus a turnaround
 * allowance per turn (2 min, the command side's default).
 */
export function patternTimeHours(
  totalNM: number,
  speedKts: number,
  numTurns: number,
  turnaroundMin = 2,
): number {
  if (!(speedKts > 0) || !(totalNM >= 0)) return Number.NaN
  return totalNM / speedKts + (Math.max(0, numTurns) * turnaroundMin) / 60
}

export interface PatternRecommendation {
  code: PatternCode
  why: string
}

/**
 * Which pattern to run, from the search radius and whether the object is
 * moving — the ontology's selection rules cut down to what one boat crew
 * needs: a tight fresh datum gets an expanding square, a small circle gets
 * sectors, a drifting object gets a creeping line down-drift, and a big or
 * uncertain area gets parallel tracks.
 */
export function recommendPattern(input: {
  radiusNM: number
  driftKts: number
}): PatternRecommendation {
  const { radiusNM, driftKts } = input
  if (radiusNM <= 0.5) {
    return {
      code: 'SS',
      why: 'The datum is good and the area small: spiral out from the middle.',
    }
  }
  if (radiusNM <= 1) {
    return {
      code: 'VS',
      why: 'A small area around a good datum: sector passes keep crossing the middle.',
    }
  }
  if (driftKts >= 0.5) {
    return {
      code: 'CL',
      why: 'The person is drifting: work along the drift, with legs across it.',
    }
  }
  return {
    code: 'PS',
    why: 'A large area: side by side tracks cover it evenly.',
  }
}
