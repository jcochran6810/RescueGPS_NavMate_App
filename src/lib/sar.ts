/**
 * SAR datum mathematics: leeway, drift, the datum position and the first
 * search radius — computed on the device, because the unit that needs a datum
 * is usually the one outside coverage.
 *
 * NavMate is the field app for RescueGPS, and this module speaks that
 * system's language on purpose: `leeway_type` keys, wind directions given as
 * where the wind blows FROM (meteorological), current directions as where the
 * water flows TOWARD (oceanographic), speeds in knots. The exported report
 * (`datumReport`) matches the parameter names of RescueGPS's drift engine so
 * a collected datum can be fed straight into a full Monte Carlo run when the
 * unit gets back into coverage.
 *
 * The worksheet itself is the single-unit method of the manuals: total water movement
 * plus leeway, applied for the time adrift, with the search radius built from
 * the root-sum-square of the position errors and a 10 % safety factor. It is
 * a first-cut planning number, not a replacement for the drift engine — the
 * UI says so.
 */

import { haversineNM, bearingDeg, NM_TO_METERS } from './geo'
import type { PublishedRow } from './search'

const RAD = Math.PI / 180
const EARTH_RADIUS_NM = 3440.065

/* -------------------------------------------------------------------------
 * Search object types (leeway)
 * ---------------------------------------------------------------------- */

export interface SearchObjectType {
  /** Canonical RescueGPS leeway_type code (Allen & Plourde 1999 category). */
  key: string
  label: string
  /** Downwind leeway: speed = slope × wind + offset, knots. */
  downwindSlope: number
  downwindOffsetKts: number
  /** Crosswind leeway component: speed = slope × wind, either side. */
  crosswindSlope: number
  /** How visible the object is to a lookout — drives sweep width. */
  visibility: 'high' | 'medium' | 'low'
  /** The row of the published sweep-width table it is read as (lib/search). */
  seenAs: PublishedRow
  /** The table has no row for it: `seenAs` is only the nearest there is. */
  noPublishedRow?: true
}

/**
 * A row of the published leeway table (Allen & Plourde 1999, Allen 2005), in
 * its own units: % of the wind, cm/s, % of the wind. `crosswindPct` is the
 * side the object goes furthest to. The same rows as RescueGPS
 * (frontend/api-lib/leewayObjects.js), so the phone and the drift engine push
 * a person equally far: a Type III or V life jacket halves it.
 */
const row = (downwindPct: number, offsetCmS: number, crosswindPct: number) => ({
  downwindSlope: downwindPct / 100,
  downwindOffsetKts: offsetCmS / 51.4444,
  crosswindSlope: crosswindPct / 100,
})

/**
 * The choices a single field unit actually picks between, keyed by the
 * canonical codes RescueGPS's drift engine accepts as `leeway_type`.
 * RescueGPS carries many more; sixteen is what fits a gloved thumb on a
 * pitching deck, so each entry here is the nearest one.
 */
export const SEARCH_OBJECT_TYPES: SearchObjectType[] = [
  { key: 'person_in_water', label: 'Person in water', ...row(0.96, 0, 0.54), visibility: 'low', seenAs: 'person_in_water' },
  { key: 'person_with_pfd', label: 'Person in a Type III or V life jacket', ...row(0.48, 0, 0.15), visibility: 'low', seenAs: 'person_in_water' },
  { key: 'person_sitting', label: 'Person in a Type I or II life jacket', ...row(1.6, -3.98, 0.13), visibility: 'low', seenAs: 'person_in_water' },
  { key: 'person_scuba', label: 'Person in drysuit / scuba', ...row(0.63, 0, 0.31), visibility: 'low', seenAs: 'person_in_water' },
  { key: 'life_raft_no_ballast_canopy_light', label: 'Life raft (no ballast)', ...row(3.39, 0, 1.49), visibility: 'medium', seenAs: 'raft_1' },
  { key: 'life_raft_shallow', label: 'Life raft (shallow ballast)', ...row(2.68, 0, 1.1), visibility: 'medium', seenAs: 'raft_1' },
  { key: 'life_raft_deep', label: 'Life raft (deep ballast)', ...row(3.52, -2.5, 0.62), visibility: 'medium', seenAs: 'raft_1' },
  { key: 'skiff_v_hull', label: 'Small vessel (< 20 ft)', ...row(2.87, 3.98, 0.62), visibility: 'medium', seenAs: 'power_boat_15' },
  { key: 'powerboat_cabin', label: 'Powerboat (20–40 ft)', ...row(6.54, 0, 2.19), visibility: 'high', seenAs: 'power_boat_20' },
  { key: 'sailboat_monohull', label: 'Sailboat', ...row(4.5, 0, 4.95), visibility: 'high', seenAs: 'sail_boat_15' },
  { key: 'kayak_sea', label: 'Kayak', ...row(1.16, 11.12, 0.41), visibility: 'medium', seenAs: 'power_boat_15', noPublishedRow: true },
  { key: 'canoe', label: 'Canoe', ...row(1.16, 11.12, 0.41), visibility: 'medium', seenAs: 'power_boat_15', noPublishedRow: true },
  { key: 'surfboard', label: 'Surfboard', ...row(1.93, 0, 0.51), visibility: 'low', seenAs: 'person_in_water', noPublishedRow: true },
  { key: 'standup_paddleboard', label: 'Paddleboard', ...row(1.93, 0, 0.51), visibility: 'low', seenAs: 'person_in_water', noPublishedRow: true },
  { key: 'wooden_plank', label: 'Debris (wood)', ...row(1.97, 0, 0.36), visibility: 'low', seenAs: 'person_in_water', noPublishedRow: true },
  { key: 'cooler_small', label: 'Cooler / ice chest', ...row(0.72, 15.18, 1.86), visibility: 'low', seenAs: 'person_in_water', noPublishedRow: true },
]

/**
 * The keys NavMate used before it adopted the canonical codes. Records saved
 * with these still resolve; without the map an old LKP would silently fall
 * back to person_in_water.
 */
const OBJECT_TYPE_ALIASES: Record<string, string> = {
  person_in_drysuit: 'person_scuba',
  life_raft_4_person: 'life_raft_shallow',
  life_raft_6_person: 'life_raft_shallow',
  life_raft_10_plus: 'life_raft_deep',
  small_vessel: 'skiff_v_hull',
  medium_vessel: 'powerboat_cabin',
  sailboat: 'sailboat_monohull',
  kayak: 'kayak_sea',
  paddleboard: 'standup_paddleboard',
  wood_debris: 'wooden_plank',
  cooler: 'cooler_small',
}

export function searchObjectType(key: string): SearchObjectType {
  const canonical = OBJECT_TYPE_ALIASES[key] ?? key
  return (
    SEARCH_OBJECT_TYPES.find((t) => t.key === canonical) ??
    SEARCH_OBJECT_TYPES[0]
  )
}

/** The canonical leeway_type code for any stored key, old or new. */
export function canonicalObjectKey(key: string): string {
  return searchObjectType(key).key
}

/** Under this wind the fixed part of the push counts in proportion, as at command: in a near calm a kayak is not pushed at a quarter knot. */
const LOW_WIND_KTS = 6

/** Downwind leeway speed in knots: slope × wind + offset, zero in a calm. */
export function leewayKts(windKts: number, type: SearchObjectType): number {
  if (!Number.isFinite(windKts) || windKts <= 0) return 0
  return Math.max(0, windKts * type.downwindSlope + type.downwindOffsetKts * Math.min(1, windKts / LOW_WIND_KTS))
}

/** Crosswind leeway component in knots, either side of downwind. */
export function crosswindKts(windKts: number, type: SearchObjectType): number {
  if (!Number.isFinite(windKts) || windKts <= 0) return 0
  return windKts * type.crosswindSlope
}

/* -------------------------------------------------------------------------
 * Vector geometry
 * ---------------------------------------------------------------------- */

/** Where a great-circle leg of `distanceNM` toward `bearing` ends up. */
export function projectPosition(
  lat: number,
  lon: number,
  bearing: number,
  distanceNM: number,
): { lat: number; lon: number } {
  const d = distanceNM / EARTH_RADIUS_NM
  const brg = bearing * RAD
  const lat1 = lat * RAD
  const lon1 = lon * RAD

  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brg),
  )
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(brg) * Math.sin(d) * Math.cos(lat1),
      Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
    )

  return {
    lat: lat2 / RAD,
    lon: ((lon2 / RAD + 540) % 360) - 180,
  }
}

interface Vector {
  /** Knots north. */
  n: number
  /** Knots east. */
  e: number
}

function toVector(towardDeg: number, kts: number): Vector {
  return {
    n: kts * Math.cos(towardDeg * RAD),
    e: kts * Math.sin(towardDeg * RAD),
  }
}

function vectorSpeed(v: Vector): number {
  return Math.hypot(v.n, v.e)
}

function vectorBearing(v: Vector): number {
  return (Math.atan2(v.e, v.n) / RAD + 360) % 360
}

/* -------------------------------------------------------------------------
 * Set and drift from an observed marker
 * ---------------------------------------------------------------------- */

export interface DriftObservation {
  /** Direction of movement, degrees true (toward). */
  setDeg: number
  /** Speed of movement, knots. */
  driftKts: number
  distanceNM: number
  hours: number
}

/**
 * Observed set and drift from a marker deployed and later retrieved — the
 * field measurement that beats any forecast, because it is the actual water
 * the search object is in.
 */
export function observedDrift(
  deploy: { lat: number; lon: number; time: number },
  retrieve: { lat: number; lon: number; time: number },
): DriftObservation | null {
  const hours = (retrieve.time - deploy.time) / 3_600_000
  if (!Number.isFinite(hours) || hours <= 0) return null
  const distanceNM = haversineNM(deploy.lat, deploy.lon, retrieve.lat, retrieve.lon)
  return {
    setDeg: bearingDeg(deploy.lat, deploy.lon, retrieve.lat, retrieve.lon),
    driftKts: distanceNM / hours,
    distanceNM,
    hours,
  }
}

/** How long between drift readings off a marker still in the water. */
export const DRIFT_SAMPLE_SECONDS = 300

/**
 * The last position a marker was fixed at — the point the next leg runs from.
 */
export function lastMarkerPoint(p: {
  deploy: { lat: number; lon: number; time: string }
  samples?: { lat: number; lon: number; time: string }[]
}): { lat: number; lon: number; time: number } {
  const last = p.samples?.length ? p.samples[p.samples.length - 1] : p.deploy
  return { lat: last.lat, lon: last.lon, time: new Date(last.time).getTime() }
}

/** A position fix older than this is not "where the reading was taken". */
export const OBSERVATION_FIX_MAX_AGE_MS = 10 * 60_000

/**
 * Where a conditions reading was taken, for the record that carries it.
 *
 * A reading off a drift marker was taken at the marker: its newest point.
 * Anything else was taken from the boat, at its latest fix — if that fix is
 * recent. Null when neither is known; the reading is still kept.
 *
 * It matters beyond the record: the command system copies a conditions
 * record into its own `environmental_data`, which needs a position, and
 * falls back to the incident's LKP. A reading with no position recorded
 * before the incident had an LKP was therefore never copied at all — every
 * condition a crew logged in the first minutes of a search stayed off
 * command's picture (found by running the flow against the live database).
 */
export function observationPosition(input: {
  fix: { lat: number; lon: number; timestamp: number } | null
  nowMs: number
  marker?: {
    deploy: { lat: number; lon: number; time: string }
    retrieve?: { lat: number; lon: number; time: string }
    samples?: { lat: number; lon: number; time: string }[]
  } | null
}): { lat: number; lon: number } | null {
  const ok = (lat: number, lon: number) =>
    Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
  if (input.marker) {
    const m = input.marker.retrieve ?? lastMarkerPoint(input.marker)
    if (ok(m.lat, m.lon)) return { lat: m.lat, lon: m.lon }
  }
  const f = input.fix
  if (f && ok(f.lat, f.lon) && input.nowMs - f.timestamp <= OBSERVATION_FIX_MAX_AGE_MS) {
    return { lat: f.lat, lon: f.lon }
  }
  return null
}

/**
 * Is this leg long enough to be a measurement rather than receiver noise?
 *
 * Two fixes a few metres apart, taken five minutes apart, produce a confident
 * set and a drift in hundredths of a knot — and both are invented. The set in
 * particular is pure noise: a 10 m error on a 15 m leg swings the bearing by
 * tens of degrees, and that number ends up in the datum through "Use as
 * current". So a leg has to clear the accuracy of the fixes that made it.
 *
 * Refusing is the right failure here, the same refusal `coords.ts` makes about
 * an ambiguous coordinate: slack water genuinely means "no usable reading
 * yet", and saying so is more use than a decorated zero.
 */
export function driftLegIsMeaningful(
  distanceNM: number,
  accuracyM: number | null,
): boolean {
  const accM = accuracyM != null && Number.isFinite(accuracyM) ? accuracyM : 10
  // Two fixes, each uncertain, so the combined uncertainty is the RSS — and a
  // leg is only believable at a couple of times that.
  const needM = 2 * Math.hypot(accM, accM)
  return distanceNM * NM_TO_METERS > needM
}

/**
 * Faster than any water moves. Above this the reading is a jumped fix or a
 * position taken somewhere other than at the marker.
 *
 * Generous on purpose: a spring tide through a narrow cut runs 6–8 kn, and
 * refusing a real reading is worse than accepting a fast one. 20 kn is past
 * anything the sea does and short of anything a bad fix produces.
 */
export const MAX_PLAUSIBLE_DRIFT_KTS = 20

/**
 * Whether a drift reading can be believed, and why not when it cannot.
 *
 * Both refusals guard the same door: a drift marker reading reaches the datum
 * through "Use as current", so a number invented here becomes a search area
 * centred in the wrong place. Saying which way it failed is what lets a crew
 * do something about it — wait longer, or take the fix at the marker.
 */
export function describeDriftLeg(
  distanceNM: number,
  driftKts: number,
  accuracyM: number | null,
): { ok: true } | { ok: false; why: string } {
  if (!driftLegIsMeaningful(distanceNM, accuracyM)) {
    const accM = Math.round(
      accuracyM != null && Number.isFinite(accuracyM) ? accuracyM : 10,
    )
    return {
      ok: false,
      why:
        `The marker has not moved further than the fix is accurate (±${accM} m), ` +
        'so the set would be receiver noise. Leave it longer.',
    }
  }
  if (!(driftKts <= MAX_PLAUSIBLE_DRIFT_KTS)) {
    return {
      ok: false,
      why:
        `${driftKts.toFixed(1)} kn is faster than any current runs. Take the ` +
        'fix alongside the marker, not under way.',
    }
  }
  return { ok: true }
}

/* -------------------------------------------------------------------------
 * The datum worksheet
 * ---------------------------------------------------------------------- */

export type LkpSource = 'gps' | 'witness' | 'estimated'

/**
 * Initial position error by how the LKP was fixed, nautical miles. GPS is the
 * figure of Table H-2 (COMDTINST 16130.2I) and generous for a phone fix. The
 * witness and estimate figures are this app's own starting numbers, in no
 * table, and the LKP card says so. All are editable there.
 */
export const LKP_ERROR_NM: Record<LkpSource, number> = {
  gps: 0.1,
  witness: 1.0,
  estimated: 2.5,
}

/**
 * A boat whose own position is vague, NM: "15 NM for boats", where nobody knows
 * how it finds its position (COMDTINST 16130.2I, H.3.3.1(c)).
 */
export const VAGUE_BOAT_ERROR_NM = 15

/**
 * Drift error as a share of the way drifted. An older planning figure, reported
 * from the joint manual of 1991 (JP 3-50.1) and not read there; the current
 * Coast Guard text gives no percentage. It is at the cautious end: other
 * manuals are reported to use an eighth to a third.
 */
export const DRIFT_ERROR_SHARE = 0.3

/** The first search reaches this many total probable errors out (COMDTINST 16130.2I, H.5.6.5). */
export const FIRST_SEARCH_FACTOR = 1.1

/** Search-unit navigation error, NM. GPS-equipped: small and flat. */
export const NAV_ERROR_NM = 0.1

export interface DatumInput {
  lkp: { lat: number; lon: number; time: number }
  /** When the datum is being computed for — normally now. */
  at: number
  objectType: SearchObjectType
  /** Where the wind blows FROM, degrees true. */
  windFromDeg: number | null
  windKts: number | null
  /** Where the current flows TOWARD, degrees true. */
  currentTowardDeg: number | null
  currentKts: number | null
  /** Initial LKP position error, NM. */
  lkpErrorNM: number
  /**
   * When the search object entered the water, epoch ms. Optional.
   *
   * See `driftStartsAt` for why this is not simply "the time drift runs from".
   */
  timeInWater?: number | null
}

/** Wind read at one moment. `fromDeg` is where it blows FROM, degrees true. */
export interface WindReading {
  atMs: number
  fromDeg: number
  kts: number
}

/** Current read at one moment. `towardDeg` is where it flows TOWARD, degrees true. */
export interface CurrentReading {
  atMs: number
  towardDeg: number
  kts: number
  /**
   * Measured with something the wind also pushes, and the crew said so: the
   * wind is already in this number and is not added to it again.
   */
  includesWind?: boolean
}

/** One stretch of the time adrift, and the readings used for it. */
export interface DatumStep {
  fromMs: number
  toMs: number
  wind: WindReading | null
  current: CurrentReading | null
  /** The reading was taken after this stretch: the first one also covers the time before it. */
  windTakenLater: boolean
  currentTakenLater: boolean
}

export interface DatumHistoryInput
  extends Pick<DatumInput, 'lkp' | 'at' | 'objectType' | 'lkpErrorNM' | 'timeInWater'> {
  /** Every usable reading, in any order. */
  wind: WindReading[]
  current: CurrentReading[]
}

export interface DatumResult {
  hoursAdrift: number
  /** Combined current + leeway movement, averaged over the time adrift. */
  driftKts: number
  driftBearingDeg: number
  /** Straight line from the LKP to the datum. */
  driftDistanceNM: number
  /** Leeway in the latest wind. */
  leewayKts: number
  /** Crosswind leeway component, knots — what makes left and right differ. */
  crosswindLeewayKts: number
  datum: { lat: number; lon: number }
  /** Leeway carries a crosswind component either side of downwind, so the
   *  object is as likely to be off to one side as dead downwind. Both sides
   *  are worth marking. */
  datumLeft: { lat: number; lon: number }
  datumRight: { lat: number; lon: number }
  /** How far apart the left and right datums are, NM. */
  divergenceNM: number
  /** The way from the left datum to the right one, degrees true. */
  divergenceAxisDeg: number
  /** Total probable position error, NM (RSS of LKP, nav and drift error). */
  totalErrorNM: number
  /** First search radius around ONE position: E × 1.1 (IAMSAR safety factor). */
  sideRadiusNM: number
  /**
   * The radius to search around the datum. It reaches past the left and the
   * right datum: `sideRadiusNM` plus half the distance between them. When
   * they are too far apart for one area (`twoAreas`) it is `sideRadiusNM`,
   * and each side is searched on its own.
   */
  searchRadiusNM: number
  /** The two datums are too far apart to search as one area. */
  twoAreas: boolean
  /** Time has passed and neither wind nor current is known: the datum has not
   *  moved from the LKP and the radius leaves the drift out. */
  driftUnknown: boolean
  /** Time has passed with no usable wind (or current) reading: not included. */
  windUnknown: boolean
  currentUnknown: boolean
  /** What was used for which part of the time adrift, oldest first. */
  steps: DatumStep[]
}

/**
 * How far apart the two leeway datums may be, in total probable errors (E),
 * and still be searched as one area centred halfway between them.
 *
 * IAMSAR Volume II, effort allocation worksheet, a separation ratio of 4: as
 * reported, not checked against the book. COMDTINST 16130.2I, H.3.7(d), uses
 * the same limit ("less than four times the total probable error of
 * position") for something else, the starting error of the next drift update.
 */
export const ONE_AREA_MAX_DIVERGENCE_E = 4

/**
 * The IAMSAR single-unit datum worksheet.
 *
 * datum = LKP + (total water current × time) + (leeway × time)
 *
 * Leeway follows the Allen & Plourde form RescueGPS's drift engine uses:
 * a downwind component (slope × wind + offset) plus a crosswind component
 * (slope × wind) that can act to either side — which is what puts the left
 * and right datums off the downwind line. Drift error is taken as 0.3 ×
 * drift distance, combined with the initial position error and the search
 * unit's navigation error as a root-sum-square, and the first search radius
 * is that total with a 10 % safety factor. With no wind or current entered
 * the datum is the LKP and the radius is just the position errors, which is
 * an answer only at the moment of the LKP: once time has passed
 * `driftUnknown` is set and the screens say the drift is missing.
 */
/**
 * The moment drift starts running, given an LKP time and a time in water.
 *
 * **The later of the two, and that is not arbitrary.** Drift is computed
 * *from the LKP position*, so the elapsed time has to be the time since the
 * object was at that position — otherwise movement the LKP already accounts
 * for gets counted twice.
 *
 * - Entered the water **before** the LKP (a witness saw them later, further
 *   down): the LKP is the newer fact and already includes the earlier drift.
 *   Run from the LKP time.
 * - Entered the water **after** the LKP (a vessel's last position is known
 *   and it sank an hour later): nothing was drifting in between. Run from
 *   the time in water.
 * - The usual case, seen going in: the two are the same and this is a no-op.
 *
 * Taking the earlier of the two instead would inflate the search radius and
 * push the datum downwind of where the object actually is, which is the
 * failure that loses a search.
 */
export function driftStartsAt(
  lkpTimeMs: number,
  timeInWaterMs?: number | null,
): number {
  if (timeInWaterMs == null || !Number.isFinite(timeInWaterMs)) return lkpTimeMs
  return Math.max(lkpTimeMs, timeInWaterMs)
}

/** One wind and one current for the whole time adrift. */
export function computeDatum(input: DatumInput): DatumResult {
  const { windFromDeg, windKts, currentTowardDeg, currentKts } = input
  const atMs = input.lkp.time
  return computeDatumFromHistory({
    ...input,
    wind:
      windKts !== null && (windKts === 0 || windFromDeg !== null)
        ? [{ atMs, fromDeg: windFromDeg ?? 0, kts: windKts }]
        : [],
    current:
      currentKts !== null && (currentKts === 0 || currentTowardDeg !== null)
        ? [{ atMs, towardDeg: currentTowardDeg ?? 0, kts: currentKts }]
        : [],
  })
}

/** The reading in force at `t`: the newest one taken by then, else the first there is. */
function inForce<R extends { atMs: number }>(sorted: R[], t: number): R | null {
  let best: R | null = sorted[0] ?? null
  for (const r of sorted) if (r.atMs <= t) best = r
  return best
}

/**
 * The same worksheet with every wind and current reading, each used for its
 * own part of the time adrift.
 *
 * A tide turns and a wind backs: the newest reading applied to the whole time
 * puts the datum where the object would be had it always been so. The time is
 * cut at each reading. Wind and current are carried forward separately, since
 * a record may hold only one of them, and the first reading of each also
 * stands for the time before it was taken (`windTakenLater`). Drift error is
 * 30 % of the way travelled, not of the straight line back to the LKP.
 */
export function computeDatumFromHistory(input: DatumHistoryInput): DatumResult {
  const start = driftStartsAt(input.lkp.time, input.timeInWater)
  const end = Math.max(start, input.at)
  const hours = (end - start) / 3_600_000
  const byTime = <R extends { atMs: number }>(list: R[]) => [...list].sort((a, b) => a.atMs - b.atMs)
  const winds = byTime(input.wind)
  const currents = byTime(input.current)

  const cuts = [
    start,
    ...new Set([...winds, ...currents].map((r) => r.atMs).filter((t) => t > start && t < end)),
    end,
  ].sort((a, b) => a - b)

  const steps: DatumStep[] = []
  // Nautical miles north and east of the LKP: dead downwind, and either side.
  const mid: Vector = { n: 0, e: 0 }
  const left: Vector = { n: 0, e: 0 }
  const right: Vector = { n: 0, e: 0 }
  const move = (to: Vector, kts: Vector, h: number) => {
    to.n += kts.n * h
    to.e += kts.e * h
  }
  let pathNM = 0
  let rate: Vector = { n: 0, e: 0 }
  let lee = 0
  let cross = 0
  for (let i = 1; i < cuts.length; i++) {
    const [from, to] = [cuts[i - 1], cuts[i]]
    const h = (to - from) / 3_600_000
    const wind = inForce(winds, from)
    const current = inForce(currents, from)
    steps.push({
      fromMs: from,
      toMs: to,
      wind,
      current,
      windTakenLater: wind !== null && wind.atMs > from,
      currentTakenLater: current !== null && current.atMs > from,
    })

    const pushed = wind !== null && !current?.includesWind
    lee = pushed ? leewayKts(wind.kts, input.objectType) : 0
    cross = pushed ? crosswindKts(wind.kts, input.objectType) : 0
    const downwind = wind ? (wind.fromDeg + 180) % 360 : 0
    const water = current ? toVector(current.towardDeg, current.kts) : { n: 0, e: 0 }
    const add = (a: Vector, b: Vector): Vector => ({ n: a.n + b.n, e: a.e + b.e })
    rate = add(water, toVector(downwind, lee))
    move(mid, rate, h)
    move(left, add(rate, toVector((downwind + 270) % 360, cross)), h)
    move(right, add(rate, toVector((downwind + 90) % 360, cross)), h)
    pathNM += vectorSpeed(rate) * h
  }

  const place = (v: Vector) => {
    const d = vectorSpeed(v)
    return d > 0
      ? projectPosition(input.lkp.lat, input.lkp.lon, vectorBearing(v), d)
      : { lat: input.lkp.lat, lon: input.lkp.lon }
  }

  const driftDistanceNM = vectorSpeed(mid)
  const spread: Vector = { n: right.n - left.n, e: right.e - left.e }
  const divergenceNM = vectorSpeed(spread)
  const totalErrorNM = Math.hypot(input.lkpErrorNM, NAV_ERROR_NM, DRIFT_ERROR_SHARE * pathNM)
  const sideRadiusNM = FIRST_SEARCH_FACTOR * totalErrorNM
  const twoAreas = divergenceNM >= ONE_AREA_MAX_DIVERGENCE_E * totalErrorNM

  return {
    hoursAdrift: hours,
    driftKts: hours > 0 ? driftDistanceNM / hours : vectorSpeed(rate),
    driftBearingDeg: vectorBearing(hours > 0 ? mid : rate),
    driftDistanceNM,
    leewayKts: lee,
    crosswindLeewayKts: cross,
    datum: place(mid),
    datumLeft: place(left),
    datumRight: place(right),
    divergenceNM,
    divergenceAxisDeg: vectorBearing(spread),
    totalErrorNM,
    sideRadiusNM,
    searchRadiusNM: twoAreas ? sideRadiusNM : sideRadiusNM + divergenceNM / 2,
    twoAreas,
    driftUnknown: hours > 0 && winds.length === 0 && currents.length === 0,
    windUnknown: hours > 0 && winds.length === 0,
    currentUnknown: hours > 0 && currents.length === 0,
    steps,
  }
}

/* -------------------------------------------------------------------------
 * The datum report — what gets handed to RescueGPS
 * ---------------------------------------------------------------------- */

export interface DatumReportInput {
  lkp: {
    lat: number
    lon: number
    /** Null: nobody said when. */
    time: number | null
    source: LkpSource
    errorNM: number
    note?: string
    /** Whose it is: the crew's own, or the incident's. */
    owner?: string
    /** Which of these nobody gave, so that the default was used. */
    assumed?: string[]
  }
  objectTypeKey: string
  windFromDeg: number | null
  windKts: number | null
  currentTowardDeg: number | null
  currentKts: number | null
  waterTempC?: number | null
  result: DatumResult
  observations?: (DriftObservation & { deployTime: number })[]
  clues?: {
    type: string
    lat: number | null
    lon: number | null
    time: number
    note: string
  }[]
}

/**
 * For the drift engine: which of the two nobody recorded, by name. A wind left
 * out because the current was measured with it in is not one of them.
 */
export function notRecorded(windKts: number | null, currentKts: number | null, windInCurrent = false) {
  return {
    wind_in_current: windInCurrent,
    missing: [
      ...(windKts === null && !windInCurrent ? ['wind'] : []),
      ...(currentKts === null ? ['current'] : []),
    ],
  }
}

/**
 * Everything a datum run needs, in RescueGPS's own field names — `lng` not
 * `lon`, wind FROM, current TOWARD, knots throughout — so the file imports
 * into the drift engine without a translation step. `simulate_drift_params`
 * is the parameter object of that engine's `simulateDrift()`, with what was
 * not recorded named beside it.
 */
export function datumReport(input: DatumReportInput): string {
  const { result } = input
  return JSON.stringify(
    {
      format: 'rescuegps-navmate/datum-report',
      version: 1,
      generated_at: new Date().toISOString(),
      lkp: {
        lat: input.lkp.lat,
        lng: input.lkp.lon,
        time: input.lkp.time === null ? null : new Date(input.lkp.time).toISOString(),
        owner: input.lkp.owner ?? null,
        assumed: input.lkp.assumed ?? [],
        source: input.lkp.source,
        position_error_nm: input.lkp.errorNM,
        note: input.lkp.note ?? '',
      },
      search_object: { leeway_type: canonicalObjectKey(input.objectTypeKey) },
      environmental: {
        wind_speed_kts: input.windKts,
        wind_direction_deg: input.windFromDeg,
        current_speed_kts: input.currentKts,
        current_direction_deg: input.currentTowardDeg,
        water_temp_c: input.waterTempC ?? null,
      },
      drift_observations: (input.observations ?? []).map((o) => ({
        deploy_time: new Date(o.deployTime).toISOString(),
        set_deg: o.setDeg,
        drift_kts: o.driftKts,
        distance_nm: o.distanceNM,
        hours: o.hours,
      })),
      clues: (input.clues ?? []).map((c) => ({
        type: c.type,
        lat: c.lat,
        lng: c.lon,
        time: new Date(c.time).toISOString(),
        note: c.note,
      })),
      datum: {
        hours_adrift: result.hoursAdrift,
        lat: result.datum.lat,
        lng: result.datum.lon,
        left: { lat: result.datumLeft.lat, lng: result.datumLeft.lon },
        right: { lat: result.datumRight.lat, lng: result.datumRight.lon },
        drift_bearing_deg: result.driftBearingDeg,
        drift_distance_nm: result.driftDistanceNM,
        total_probable_error_nm: result.totalErrorNM,
        // Not recorded is not calm: with neither, there is no radius to give.
        search_radius_nm: result.driftUnknown ? null : result.searchRadiusNM,
        divergence_nm: result.divergenceNM,
        side_radius_nm: result.driftUnknown ? null : result.sideRadiusNM,
        search_each_side_separately: result.twoAreas,
        drift_included: !result.driftUnknown,
        wind_included: !result.windUnknown,
        current_included: !result.currentUnknown,
      },
      // Which reading was used for which part of the time adrift.
      drift_steps: result.steps.map((s) => ({
        from: new Date(s.fromMs).toISOString(),
        to: new Date(s.toMs).toISOString(),
        wind_speed_kts: s.wind?.kts ?? null,
        wind_direction_deg: s.wind?.fromDeg ?? null,
        wind_read_at: s.wind ? new Date(s.wind.atMs).toISOString() : null,
        current_speed_kts: s.current?.kts ?? null,
        current_direction_deg: s.current?.towardDeg ?? null,
        current_read_at: s.current ? new Date(s.current.atMs).toISOString() : null,
        current_includes_wind: s.current?.includesWind ?? false,
      })),
      // A value nobody recorded is null, never 0: 0 would be a flat calm.
      simulate_drift_params: {
        lat: input.lkp.lat,
        lng: input.lkp.lon,
        wind_speed_kts: input.windKts,
        wind_direction_deg: input.windFromDeg,
        current_speed_kts: input.currentKts,
        current_direction_deg: input.currentTowardDeg,
        leeway_type: canonicalObjectKey(input.objectTypeKey),
        duration_hrs: Math.max(1, Math.ceil(result.hoursAdrift) + 6),
        ...notRecorded(
          input.windKts,
          input.currentKts,
          result.steps[result.steps.length - 1]?.current?.includesWind,
        ),
      },
    },
    null,
    2,
  )
}
