/**
 * The legs of a task from command, and where to go for it.
 *
 * Command's own track is run as it was drawn (lib/taskOrders). The map tool
 * there sends an outline, a pattern and a spacing but no track: for that one
 * the legs are laid here, and the screen says that they were. Another phone
 * with this app lays the same ones; a planner may draw others.
 */
import {
  buildLegs,
  expandingSquare,
  expandingSquareLegsFor,
  sectorSearch,
  type LatLon,
  type PatternLeg,
} from '@/lib/search'
import { parsePolygon, type FieldAssignment } from '@/lib/command'
import { bearingDeg, haversineNM, NM_TO_METERS } from '@/lib/geo'
import { readOrders } from '@/lib/taskOrders'

/** More legs than any boat runs: the spacing or the outline is wrong. */
const MAX_LEGS = 200

export interface TaskPlan {
  points: LatLon[]
  legs: PatternLeg[]
  totalNM: number
  /** Whose legs these are: command's track, or laid by this app from the outline. */
  from: 'command' | 'phone'
}

type Task = Pick<FieldAssignment, 'instructions' | 'segment_geom' | 'pattern_type' | 'track_spacing_m'>

/** The legs to run for a task, or null when it does not say enough to lay them. */
export function taskPlan(a: Task): TaskPlan | null {
  const orders = readOrders(a.instructions)
  // Command's track is there and cannot be read: a line of our own in its
  // place could be a different search.
  if (orders.unreadable) return null
  const points = orders.track ?? layLegs(parsePolygon(a.segment_geom), a.pattern_type, a.track_spacing_m)
  if (!points || points.length < 2) return null
  const { legs, totalNM } = buildLegs(points, () => true)
  return { points, legs, totalNM, from: orders.track ? 'command' : 'phone' }
}

/** A flat frame in nautical miles round `at`: good to a metre over a search area. */
function frame(at: LatLon) {
  const perLon = 60 * Math.cos((at.lat * Math.PI) / 180)
  return {
    to: (p: LatLon): XY => ({ x: (p.lon - at.lon) * perLon, y: (p.lat - at.lat) * 60 }),
    from: (p: XY): LatLon => ({ lat: at.lat + p.y / 60, lon: at.lon + p.x / perLon }),
  }
}
interface XY {
  x: number
  y: number
}

function layLegs(ring: LatLon[] | null, pattern: string | null, spacingM: number | null): LatLon[] | null {
  if (!ring || ring.length < 3) return null
  const spacingNM = Number(spacingM) > 0 ? Number(spacingM) / NM_TO_METERS : null
  const code = (pattern ?? '').toLowerCase().replace(/_/g, '-')
  const { to, from } = frame(ring[0])
  const poly = ring.map(to)
  if (code === 'parallel' || code === 'parallel-track' || code === 'creeping-line') {
    if (!spacingNM) return null
    // Parallel track runs along the longest side, creeping line across it.
    const side = longestSide(poly)
    const legs = sweep(poly, code === 'creeping-line' ? side + Math.PI / 2 : side, spacingNM)
    return legs && legs.map(from)
  }
  if (code === 'expanding-square' || code === 'sector') {
    const c = centroid(poly)
    if (!c || !inside(c, poly)) return null
    const reach = Math.min(...poly.map((p, i) => distanceToSide(c, p, poly[(i + 1) % poly.length])))
    if (!(reach > 0)) return null
    const centre = from(c)
    if (code === 'sector') return sectorSearch(centre, reach).points
    if (!spacingNM) return null
    // East first, as command draws its own.
    return expandingSquare(centre, spacingNM, expandingSquareLegsFor(reach, spacingNM), 90).points
  }
  return null
}

function longestSide(poly: XY[]): number {
  let best = { len: -1, angle: 0 }
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length]
    const len = Math.hypot(q.x - p.x, q.y - p.y)
    if (len > best.len) best = { len, angle: Math.atan2(q.y - p.y, q.x - p.x) }
  })
  return best.angle
}

/** Legs in the direction `angle`, one spacing apart, half a spacing in from the edge, cut to the outline. */
function sweep(poly: XY[], angle: number, spacing: number): XY[] | null {
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const turned = poly.map((p) => ({ x: p.x * cos + p.y * sin, y: -p.x * sin + p.y * cos }))
  const ys = turned.map((p) => p.y)
  const [low, high] = [Math.min(...ys), Math.max(...ys)]
  if ((high - low) / spacing > MAX_LEGS) return null
  const points: XY[] = []
  let back = false
  // Narrower than the spacing: one leg up the middle.
  const first = high - low < spacing ? (low + high) / 2 : low + spacing / 2
  for (let y = first; y < high; y += spacing) {
    const cuts: number[] = []
    turned.forEach((p, i) => {
      const q = turned[(i + 1) % turned.length]
      if (p.y > y !== q.y > y) cuts.push(p.x + ((y - p.y) / (q.y - p.y)) * (q.x - p.x))
    })
    cuts.sort((a, b) => a - b)
    if (cuts.length < 2) continue
    const run = cuts.map((x) => ({ x, y }))
    if (back) run.reverse()
    points.push(...run)
    back = !back
  }
  return points.map((p) => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }))
}

function centroid(poly: XY[]): XY | null {
  let area = 0
  let x = 0
  let y = 0
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length]
    const k = p.x * q.y - q.x * p.y
    area += k
    x += (p.x + q.x) * k
    y += (p.y + q.y) * k
  })
  return Math.abs(area) < 1e-9 ? null : { x: x / (3 * area), y: y / (3 * area) }
}

function inside(c: XY, poly: XY[]): boolean {
  let odd = false
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length]
    if (p.y > c.y !== q.y > c.y && c.x < p.x + ((c.y - p.y) / (q.y - p.y)) * (q.x - p.x)) odd = !odd
  })
  return odd
}

function distanceToSide(c: XY, p: XY, q: XY): number {
  const dx = q.x - p.x
  const dy = q.y - p.y
  const len2 = dx * dx + dy * dy
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((c.x - p.x) * dx + (c.y - p.y) * dy) / len2)) : 0
  return Math.hypot(p.x + t * dx - c.x, p.y + t * dy - c.y)
}

export interface TaskPlace extends LatLon {
  /** The start of the track, or the nearest corner of an area with no legs. */
  what: 'start' | 'area'
}

/** Where to go for a task: the start of its legs, else the corner of its area nearest to the boat. */
export function taskPlace(a: Task, from: LatLon | null): TaskPlace | null {
  const plan = taskPlan(a)
  if (plan) return { ...plan.points[0], what: 'start' }
  const ring = parsePolygon(a.segment_geom)
  if (!ring || ring.length === 0) return null
  const near = from
    ? ring.reduce((best, p) =>
        haversineNM(from.lat, from.lon, p.lat, p.lon) < haversineNM(from.lat, from.lon, best.lat, best.lon) ? p : best,
      )
    : ring[0]
  return { ...near, what: 'area' }
}

/** Distance in Nm and true bearing in Deg from the boat to a place. */
export function runTo(from: LatLon, to: LatLon): { nm: number; deg: number } {
  return {
    nm: haversineNM(from.lat, from.lon, to.lat, to.lon),
    deg: bearingDeg(from.lat, from.lon, to.lat, to.lon),
  }
}
