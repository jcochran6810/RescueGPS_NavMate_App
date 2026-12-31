/**
 * Bridges and overhead cables: will the boat fit under them?
 *
 * The chart gives each span a height above high water. A span known to be too
 * low for the boat is solid as far as a route is concerned, so it is handed to
 * the router as a hazard (`chartForHeight`) and every check made on the way,
 * the live ones included, keeps out from under it. A span nobody gave a height
 * for is NOT closed: it is named on the leg for the crew to look at. An
 * opening bridge is passable, but it has to be asked for.
 *
 * Nothing here guesses a height. "Not charted" and "too low" are kept apart.
 */

import type { ChartFeatures, LandPolygon, LineHazard, PointHazard, Ring } from './routing'
import { clearsHeight, HEIGHT_MARGIN_M, M_TO_FEET } from './vessel'

type LatLon = { lat: number; lon: number }

/** One bridge span, or one cable or pipe across the water. */
export interface OverheadSpan {
  /** `cable` is an overhead cable or pipe. */
  kind: 'bridge' | 'cable'
  /**
   * Charted height above high water, metres: when closed, for an opening
   * bridge. Null when the chart does not give one.
   */
  clearanceM: number | null
  /** Height when open, metres, where the chart gives one. */
  openM: number | null
  /** It opens for a boat (a lift, swing or bascule bridge). */
  opens: boolean
  name?: string
  /** The deck, when charted as an area. */
  rings?: Ring[]
  /** Its line, as [lon, lat]. */
  paths?: [number, number][][]
  /** Where it is, when charted as a point. */
  at?: LatLon[]
  /** As on `DepthPolygon`: higher is a more detailed chart. */
  level?: number
}

/**
 * - `clear` the boat fits, with room to spare.
 * - `low` it does not. No route goes under it.
 * - `opens` it does not fit, or may not, unless the bridge is opened.
 * - `unknown` the chart gives no height.
 * - `unchecked` the boat's own height is not set.
 */
export type SpanState = 'clear' | 'low' | 'opens' | 'unknown' | 'unchecked'

/** What a leg goes under that the crew must know about. */
export interface LegOverhead {
  kind: OverheadSpan['kind']
  state: Exclude<SpanState, 'clear'>
  clearanceM: number | null
  name?: string
}

/** Width given to a bridge or cable charted as a line, metres. */
export const SPAN_WIDTH_M = 10
/** Half the length given to a bridge charted only as a point, metres. */
export const SPAN_POINT_RADIUS_M = 30
/** A coarser chart's span this close to a finer chart's is the same bridge, metres. */
const SAME_SPAN_M = 250
/** Coarser spans are compared with finer ones in pieces no longer than this, metres. */
const PIECE_M = 100

export function spanState(
  span: Pick<OverheadSpan, 'clearanceM' | 'openM' | 'opens'>,
  heightM: number | null | undefined,
): SpanState {
  if (heightM == null || !Number.isFinite(heightM) || heightM <= 0) return 'unchecked'
  const boat = { air_draft_m: heightM }
  if (span.clearanceM != null && clearsHeight(span.clearanceM, boat)) return 'clear'
  if (span.opens) return span.openM != null && !clearsHeight(span.openM, boat) ? 'low' : 'opens'
  return span.clearanceM == null ? 'unknown' : 'low'
}

/* -------------------------------------------------------------------------
 * Geometry, in metres round the span itself
 * ---------------------------------------------------------------------- */

type Seg = [number, number, number, number] // lon, lat, lon, lat
const M_PER_DEG_LAT = 111_195

function segmentsOf(s: OverheadSpan): Seg[] {
  const out: Seg[] = []
  const walk = (pts: readonly [number, number][], close: boolean) => {
    for (let i = 0; i + 1 < pts.length; i++) out.push([...pts[i], ...pts[i + 1]])
    const [a, z] = [pts[0], pts[pts.length - 1]]
    if (close && pts.length > 2 && (a[0] !== z[0] || a[1] !== z[1])) out.push([...z, ...a])
  }
  for (const r of s.rings ?? []) walk(r, true)
  for (const p of s.paths ?? []) walk(p, false)
  for (const p of s.at ?? []) out.push([p.lon, p.lat, p.lon, p.lat])
  return out
}

const segmentMemo = new WeakMap<OverheadSpan, { segs: Seg[]; box: [number, number, number, number] }>()
function shapeOf(s: OverheadSpan) {
  let got = segmentMemo.get(s)
  if (!got) {
    const segs = segmentsOf(s)
    const box: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity]
    for (const [a, b, c, d] of segs) {
      box[0] = Math.min(box[0], a, c)
      box[1] = Math.min(box[1], b, d)
      box[2] = Math.max(box[2], a, c)
      box[3] = Math.max(box[3], b, d)
    }
    got = { segs, box }
    segmentMemo.set(s, got)
  }
  return got
}

/** Metres from a position to a segment. */
function metresTo(lon: number, lat: number, [a, b, c, d]: Seg): number {
  const kx = M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180)
  const [ax, ay] = [(a - lon) * kx, (b - lat) * M_PER_DEG_LAT]
  const [bx, by] = [(c - lon) * kx, (d - lat) * M_PER_DEG_LAT]
  const len2 = (bx - ax) ** 2 + (by - ay) ** 2
  const t = len2 > 0 ? Math.min(1, Math.max(0, -(ax * (bx - ax) + ay * (by - ay)) / len2)) : 0
  return Math.hypot(ax + t * (bx - ax), ay + t * (by - ay))
}

function cross([a, b, c, d]: Seg, [e, f, g, h]: Seg): boolean {
  const o = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) =>
    Math.sign((x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1))
  return o(a, b, c, d, e, f) !== o(a, b, c, d, g, h) && o(e, f, g, h, a, b) !== o(e, f, g, h, c, d)
}

function inside(rings: readonly Ring[], lon: number, lat: number): boolean {
  let is = false
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]
      const [xj, yj] = ring[j]
      if (yi > lat !== yj > lat && lon < xi + ((lat - yi) * (xj - xi)) / (yj - yi)) is = !is
    }
  }
  return is
}

/** Does a leg go under this span? */
function goesUnder(s: OverheadSpan, a: LatLon, b: LatLon): boolean {
  const { segs, box } = shapeOf(s)
  const pad = s.at ? SPAN_POINT_RADIUS_M / (M_PER_DEG_LAT * Math.cos((a.lat * Math.PI) / 180)) : 0
  if (
    Math.max(a.lon, b.lon) < box[0] - pad || Math.min(a.lon, b.lon) > box[2] + pad ||
    Math.max(a.lat, b.lat) < box[1] - pad || Math.min(a.lat, b.lat) > box[3] + pad
  ) {
    return false
  }
  const leg: Seg = [a.lon, a.lat, b.lon, b.lat]
  if (s.at?.some((p) => metresTo(p.lon, p.lat, leg) <= SPAN_POINT_RADIUS_M)) return true
  if (segs.some((g) => cross(leg, g))) return true
  return !!s.rings && (inside(s.rings, a.lon, a.lat) || inside(s.rings, b.lon, b.lat))
}

/* -------------------------------------------------------------------------
 * The spans of a chart
 * ---------------------------------------------------------------------- */

/**
 * What is left of a coarser chart's span once the finer charts have had their
 * say. The coarse chart draws a long bridge as one line with one height; the
 * harbour chart draws the same bridge span by span. Reading both would close
 * the high span with the low figure.
 */
function restOf(s: OverheadSpan, finer: readonly OverheadSpan[]): OverheadSpan | null {
  const { segs, box } = shapeOf(s)
  const dLat = SAME_SPAN_M / M_PER_DEG_LAT
  const dLon = dLat / Math.max(0.05, Math.cos((box[1] * Math.PI) / 180))
  const near = finer
    .map(shapeOf)
    .filter(({ box: f }) => f[0] - dLon <= box[2] && f[2] + dLon >= box[0] && f[1] - dLat <= box[3] && f[3] + dLat >= box[1])
    .flatMap((f) => f.segs)
  if (near.length === 0) return s
  const left: [number, number][][] = []
  let total = 0
  for (const g of segs) {
    const n = Math.max(1, Math.ceil(metresTo(g[0], g[1], [g[2], g[3], g[2], g[3]]) / PIECE_M))
    for (let k = 0; k < n; k++) {
      total++
      const p = (f: number): [number, number] => [g[0] + (g[2] - g[0]) * f, g[1] + (g[3] - g[1]) * f]
      const [lon, lat] = p((k + 0.5) / n)
      if (!near.some((f) => metresTo(lon, lat, f) <= SAME_SPAN_M)) left.push([p(k / n), p((k + 1) / n)])
    }
  }
  if (left.length === total) return s
  if (left.length === 0) return null
  const rest: OverheadSpan = { ...s, paths: left }
  delete rest.rings
  delete rest.at
  return rest
}

const spanMemo = new WeakMap<ChartFeatures, OverheadSpan[]>()

/** The bridges and cables of a chart, each once, as the finest chart draws it. */
export function spansOf(features: ChartFeatures): OverheadSpan[] {
  let got = spanMemo.get(features)
  if (!got) {
    const all = features.overhead ?? []
    got = all.flatMap((s) => {
      const finer = all.filter((o) => (o.level ?? 0) > (s.level ?? 0) && o.kind === s.kind)
      return finer.length === 0 ? [s] : (restOf(s, finer) ?? [])
    })
    spanMemo.set(features, got)
  }
  return got
}

const closedMemo = new WeakMap<ChartFeatures, Map<string, ChartFeatures>>()

/**
 * The chart as this boat must read it: every span known to be too low for it
 * is a hazard, exactly like a pier. With `unknownToo`, so is every span with
 * no charted height, to see whether there is a way that avoids them.
 *
 * The same object comes back when nothing is closed, and the same copy each
 * time when something is, because the chart index is kept per object.
 */
export function chartForHeight(
  features: ChartFeatures,
  heightM: number | null | undefined,
  unknownToo = false,
): ChartFeatures {
  if (!(features.overhead?.length ?? 0) || heightM == null || !(heightM > 0)) return features
  const key = `${heightM.toFixed(3)}|${unknownToo}`
  const copies = closedMemo.get(features) ?? new Map<string, ChartFeatures>()
  closedMemo.set(features, copies)
  const had = copies.get(key)
  if (had) return had

  const land: LandPolygon[] = []
  const lines: LineHazard[] = []
  const hazards: PointHazard[] = []
  for (const s of spansOf(features)) {
    const state = spanState(s, heightM)
    if (state !== 'low' && !(unknownToo && state === 'unknown')) continue
    const label = `low ${s.kind}`
    if (s.rings) land.push({ rings: s.rings, hazard: true })
    if (s.paths) lines.push({ kind: 'structure', paths: s.paths, widthM: SPAN_WIDTH_M, label })
    for (const p of s.at ?? []) hazards.push({ ...p, radiusM: SPAN_POINT_RADIUS_M, kind: 'obstruction', label })
  }
  const closed =
    land.length + lines.length + hazards.length === 0
      ? features
      : {
          ...features,
          land: [...features.land, ...land],
          lines: [...(features.lines ?? []), ...lines],
          hazards: [...features.hazards, ...hazards],
        }
  copies.set(key, closed)
  return closed
}

/** What a leg goes under, worst first. Spans the boat fits under are left out. */
export function overheadOn(
  features: ChartFeatures,
  a: LatLon,
  b: LatLon,
  heightM: number | null | undefined,
): LegOverhead[] {
  const order: SpanState[] = ['low', 'opens', 'unknown', 'unchecked']
  const out: LegOverhead[] = []
  for (const s of features.overhead?.length ? spansOf(features) : []) {
    const state = spanState(s, heightM)
    if (state === 'clear' || !goesUnder(s, a, b)) continue
    const one = { kind: s.kind, state, clearanceM: s.clearanceM, ...(s.name ? { name: s.name } : {}) }
    // The two carriageways of one bridge are one thing to look at.
    if (!out.some((o) => o.kind === one.kind && o.state === state && o.clearanceM === one.clearanceM)) out.push(one)
  }
  return out.sort(
    (x, y) => order.indexOf(x.state) - order.indexOf(y.state) || (x.clearanceM ?? 0) - (y.clearanceM ?? 0),
  )
}

/* -------------------------------------------------------------------------
 * Words
 * ---------------------------------------------------------------------- */

/** "10 ft (3.0 m)". Rounded down: a height is never said to be more than it is. */
export function overheadHeightText(m: number): string {
  return `${Math.floor(m * M_TO_FEET + 1e-6)} ft (${(Math.floor(m * 10 + 1e-6) / 10).toFixed(1)} m)`
}

/** What the boat needs, rounded up: "12 ft (3.7 m)". */
export function neededText(heightM: number): string {
  const m = heightM + HEIGHT_MARGIN_M
  return `${Math.ceil(m * M_TO_FEET - 1e-6)} ft (${(Math.ceil(m * 10 - 1e-6) / 10).toFixed(1)} m)`
}

/** "a bridge (Pelican Island Causeway)" / "an overhead cable or pipe". */
export function spanText(o: Pick<LegOverhead, 'kind' | 'name'>): string {
  return `${o.kind === 'bridge' ? 'a bridge' : 'an overhead cable or pipe'}${o.name ? ` (${o.name})` : ''}`
}

/** The same in a few words, for the leg's own line and the steering card. */
export function overheadNote(o: LegOverhead): string {
  const what = o.kind === 'bridge' ? 'Bridge' : 'Overhead cable or pipe'
  const height = o.clearanceM != null ? overheadHeightText(o.clearanceM) : null
  switch (o.state) {
    case 'low':
      return `${what} too low for your boat${height ? `: ${height}` : ''}`
    case 'opens':
      return `${what} must open for you${height ? `: ${height} when closed` : ''}`
    case 'unknown':
      return `${what}: no height on the chart. Check that you fit`
    case 'unchecked':
      return `${what}${height ? ` ${height}` : ', no height on the chart'}. Your boat’s height is not set`
  }
}

/** What the crew is told about one span on one leg. */
export function overheadText(o: LegOverhead, heightM: number | null | undefined): string {
  const height = o.clearanceM != null ? overheadHeightText(o.clearanceM) : null
  const needs = heightM != null && heightM > 0 ? ` Your boat needs ${neededText(heightM)}.` : ''
  const what = spanText(o)
  switch (o.state) {
    case 'low':
      return `goes under ${what} that is too low for your boat${height ? `: ${height} above high water` : ', even open'}.${needs}`
    case 'opens':
      return (
        `goes under ${what} that has to open for you. ` +
        `${height ? `Closed, it is ${height} above high water.` : 'The chart does not give its height when closed.'}` +
        `${needs} Ask for it to open before you get there.`
      )
    case 'unknown':
      return `goes under ${what}, and the chart does not give its height. Check that your boat fits.`
    case 'unchecked':
      return (
        `goes under ${what}${height ? `, ${height} above high water` : ', and the chart does not give its height'}. ` +
        'Your boat’s height is not set, so this was not checked.'
      )
  }
}
