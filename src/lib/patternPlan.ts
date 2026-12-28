/**
 * Laying a search pattern over the area to be searched, and saying honestly
 * how much of that area it covers and how long it takes.
 */
import type { DatumResult } from './sar'
import {
  coverageFactor,
  creepingLine,
  expandingSquare,
  expandingSquareLegsFor,
  MAX_PATTERN_LEGS,
  parallelSweep,
  patternTimeHours,
  podForCoverage,
  SECTOR_RADIUS_NM,
  sectorSearch,
  type LatLon,
  type PatternCode,
  type SearchPatternPlan,
} from './search'

const RAD = Math.PI / 180
/** One degree of latitude on the sphere `projectPosition` uses, NM. */
const DEG_LAT_NM = 3440.065 * RAD

/**
 * What is to be searched: a circle, or a circle stretched across the wind so
 * that it takes in the left and the right datum and the radius around each.
 */
export interface SearchArea {
  centre: LatLon
  /** Around any one position. */
  radiusNM: number
  /** How far apart the two datums are; 0 for a circle. */
  spreadNM: number
  /** The direction from one datum to the other, degrees true. */
  spreadAxisDeg: number
}

/**
 * The area for a datum. With the two datums too far apart for one search
 * (`twoAreas`), the crew searches one side at a time.
 */
export function areaOfDatum(d: DatumResult, side: 'left' | 'right'): SearchArea {
  return {
    centre: d.twoAreas ? (side === 'left' ? d.datumLeft : d.datumRight) : d.datum,
    radiusNM: d.sideRadiusNM,
    spreadNM: d.twoAreas ? 0 : d.divergenceNM,
    spreadAxisDeg: d.divergenceAxisDeg,
  }
}

/** The circle that takes the whole area in. */
export const outerRadiusNM = (a: SearchArea): number => a.radiusNM + a.spreadNM / 2

/** Half the area's length in a direction: radius, plus as much of the spread as lies that way. */
function halfLengthNM(a: SearchArea, towardDeg: number): number {
  return a.radiusNM + (a.spreadNM / 2) * Math.abs(Math.cos((towardDeg - a.spreadAxisDeg) * RAD))
}

export interface PatternRequest {
  code: PatternCode
  area: SearchArea
  spacingNM: number
  /** First leg for SS and VS, along the legs for PS, the way it creeps for CL. */
  orientDeg: number
  /** Sizes the crew typed; null takes the size of the area. */
  sectorRadiusNM: number | null
  legLengthNM: number | null
}

export interface LaidPattern {
  plan: SearchPatternPlan
  /** How much of the area lies in the lanes the pattern sweeps, 0 to 1. */
  share: number
  /** The width the lanes add up to, and the width of the area, NM. */
  acrossNM: number
  neededNM: number
  /** The leg limit stopped it short of the edge. */
  cutShort: boolean
  sectorRadiusNM: number
  legLengthNM: number
}

const round2 = (n: number) => Math.round(n * 100) / 100

export function layPattern(r: PatternRequest): LaidPattern {
  const laid = layLegs(r)
  return { ...laid, share: sweptShare(laid.plan, r.area, laid.sectorRadiusNM) }
}

function layLegs(r: PatternRequest): Omit<LaidPattern, 'share'> {
  const { code, area, spacingNM, orientDeg } = r
  const outer = outerRadiusNM(area)
  const sectorRadiusNM =
    r.sectorRadiusNM ?? Math.min(SECTOR_RADIUS_NM.max, Math.max(SECTOR_RADIUS_NM.min, round2(outer)))
  // The legs run along `orient` for a parallel track and across it for a creeping line.
  const legDeg = code === 'CL' ? orientDeg + 90 : orientDeg
  const legLengthNM = r.legLengthNM ?? Math.max(0.5, round2(2 * halfLengthNM(area, legDeg)))
  const across = 2 * halfLengthNM(area, legDeg + 90)

  let plan: SearchPatternPlan
  let acrossNM: number
  let neededNM = 2 * outer
  let cutShort = false
  if (code === 'SS') {
    const legs = expandingSquareLegsFor(outer, spacingNM)
    plan = expandingSquare(area.centre, spacingNM, legs, orientDeg)
    // After 4m legs the square reaches m spacings out on every side.
    acrossNM = Math.min(neededNM, 2 * (legs / 4) * spacingNM)
    cutShort = 4 * Math.ceil(outer / spacingNM) > legs
  } else if (code === 'VS') {
    plan = sectorSearch(area.centre, sectorRadiusNM, orientDeg)
    acrossNM = Math.min(neededNM, 2 * sectorRadiusNM)
  } else {
    neededNM = across
    const wanted = Math.max(2, Math.ceil(across / spacingNM - 1e-9))
    const legs = Math.min(MAX_PATTERN_LEGS, wanted)
    cutShort = wanted > legs
    acrossNM = Math.min(neededNM, legs * spacingNM)
    plan =
      code === 'PS'
        ? parallelSweep(area.centre, legLengthNM, spacingNM, legs, orientDeg)
        : creepingLine(area.centre, legLengthNM, spacingNM, legs, orientDeg)
  }
  return {
    plan,
    acrossNM,
    neededNM,
    cutShort,
    sectorRadiusNM,
    legLengthNM,
  }
}

/** Distance from a point to a segment, all in NM on a flat local grid. */
function toSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const [dx, dy] = [bx - ax, by - ay]
  const len2 = dx * dx + dy * dy
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2))
  return Math.hypot(px - ax - t * dx, py - ay - t * dy)
}

/**
 * The share of the area within half a track spacing of a search leg, counted
 * over a grid of points. A sector search has no lanes: its share is what lies
 * inside its circle.
 */
export function sweptShare(plan: SearchPatternPlan, area: SearchArea, sectorRadiusNM: number): number {
  const c = area.centre
  const lonNM = DEG_LAT_NM * Math.cos(c.lat * RAD)
  const flat = (p: LatLon): [number, number] => [(p.lon - c.lon) * lonNM, (p.lat - c.lat) * DEG_LAT_NM]
  const ex = (Math.sin(area.spreadAxisDeg * RAD) * area.spreadNM) / 2
  const ey = (Math.cos(area.spreadAxisDeg * RAD) * area.spreadNM) / 2
  const legs = plan.legs
    .filter((l) => l.kind === 'search')
    .map((l) => [...flat(l.from), ...flat(l.to)] as const)
  // A hair over half a spacing: neighbouring lanes meet without a seam.
  const half = plan.spacingNM / 2 + 1e-3 * plan.spacingNM + 1e-4
  const outer = outerRadiusNM(area)
  const step = outer / 40
  let inside = 0
  let swept = 0
  for (let x = -outer + step / 2; x < outer; x += step) {
    for (let y = -outer + step / 2; y < outer; y += step) {
      if (toSegment(x, y, -ex, -ey, ex, ey) > area.radiusNM) continue
      inside++
      if (
        plan.code === 'VS'
          ? Math.hypot(x, y) <= sectorRadiusNM
          : legs.some(([ax, ay, bx, by]) => toSegment(x, y, ax, ay, bx, by) <= half)
      ) {
        swept++
      }
    }
  }
  return inside === 0 ? 0 : swept / inside
}

/**
 * How long a boat is taken to have for one search until the crew says: the
 * Coast Guard's figure for a reasonable search by a surface vessel, 2 hours
 * on scene (COMDTINST 16130.2I, uncorrelated distress alerts).
 */
export const BOAT_SEARCH_HOURS = 2

/** Close enough to all of it: what is missed is a sliver at the rim. */
export const WHOLE_AREA_SHARE = 0.95

/**
 * The leg length of a sector search that fits the time, NM, when that still
 * reaches the edge of the area; else null.
 */
export function sectorLegForTime(area: SearchArea, hours: number, speedKts: number): number | null {
  const plan = sectorSearch(area.centre, 1, 0)
  // Nine legs of one length, and the time lost in the turns between them.
  const turnsH = patternTimeHours(0, speedKts, plan.legs.length - 1)
  const leg = Math.floor((((hours - turnsH) * speedKts) / plan.legs.length) * 10) / 10
  return leg >= outerRadiusNM(area) && leg <= SECTOR_RADIUS_NM.max ? leg : null
}

/**
 * The closest track spacing that covers the whole area in the time there is,
 * with the chance of detection it really gives. Null when even the widest
 * lanes do not fit.
 */
export function spacingForTime(
  r: PatternRequest,
  hours: number,
  speedKts: number,
  sweepNM: number,
): { spacingNM: number; pod: number; hours: number } | null {
  if (r.code === 'VS' || !(hours > 0) || !(speedKts > 0)) return null
  const widest = 2 * outerRadiusNM(r.area)
  for (let s = Math.ceil(r.spacingNM * 100) / 100; s <= widest; s = Math.ceil(s * 104) / 100) {
    const laid = layLegs({ ...r, spacingNM: s })
    const takes = patternTimeHours(laid.plan.totalNM, speedKts, laid.plan.legs.length - 1)
    if (!laid.cutShort && takes <= hours && sweptShare(laid.plan, r.area, laid.sectorRadiusNM) >= WHOLE_AREA_SHARE) {
      return { spacingNM: s, pod: podForCoverage(coverageFactor(sweepNM, s)), hours: takes }
    }
  }
  return null
}
