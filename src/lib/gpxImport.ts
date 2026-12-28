import { metersPerDegree } from './geo'
import type { LatLon } from './search'
import { cleanLabel, MAX_LINK_POINTS } from './routeShare'

/**
 * The lines of a GPX or KML file, each to be kept as a saved route. A line is kept whole or not at all. Joining the
 * points on either side of one that cannot be read would draw a leg nobody
 * planned, perhaps over land.
 */
export interface GpxLine {
  kind: 'route' | 'track'
  name: string
  startLabel: string
  destLabel: string
  points: LatLon[]
}

export interface GpxLines {
  lines: GpxLine[]
  /** What was left out or changed, and why, in words. */
  notes: string[]
}

export const child = (el: Element, name: string): string =>
  Array.from(el.children).find((c) => c.localName === name)?.textContent?.trim() ?? ''
export const inside = (el: Element | Document, name: string): Element[] => Array.from(el.getElementsByTagNameNS('*', name))

/** Most a thinned line may lie from the line in the file, metres. */
const MAX_THIN_M = 100

/** Each piece of the line lies within `toleranceM` of the points it replaces (Douglas-Peucker). */
export function thinLine(points: LatLon[], toleranceM: number): LatLon[] {
  if (points.length < 3) return points
  const per = metersPerDegree(points[0].lat)
  // Measured from the first point, the short way round, so 180 degrees is no gap.
  const xy = points.map((p) => ({
    x: ((((p.lon - points[0].lon + 540) % 360) + 360) % 360 - 180) * per.lon,
    y: (p.lat - points[0].lat) * per.lat,
  }))
  const keep = new Set([0, points.length - 1])
  const todo: [number, number][] = [[0, points.length - 1]]
  while (todo.length > 0) {
    const [a, b] = todo.pop()!
    const dx = xy[b].x - xy[a].x
    const dy = xy[b].y - xy[a].y
    const len2 = dx * dx + dy * dy
    let far = -1
    let most = toleranceM
    for (let i = a + 1; i < b; i++) {
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((xy[i].x - xy[a].x) * dx + (xy[i].y - xy[a].y) * dy) / len2))
      const d = Math.hypot(xy[i].x - xy[a].x - t * dx, xy[i].y - xy[a].y - t * dy)
      if (d > most) [far, most] = [i, d]
    }
    if (far !== -1) {
      keep.add(far)
      todo.push([a, far], [far, b])
    }
  }
  return points.filter((_, i) => keep.has(i))
}

/** Adds one line to `out`, or why it was left out. A point that cannot be read is null. */
export function keepLine(out: GpxLines, kind: GpxLine['kind'], name: string, read: (LatLon | null)[], ends: [string, string] = ['', '']): void {
  const called = `${kind === 'route' ? 'Route' : 'Track'} "${name}"`
  const leftOut = (why: string) => void out.notes.push(`${called} left out: ${why}.`)
  if (read.length === 0) return leftOut('it has no points')
  const bad = read.filter((p) => p === null).length
  if (bad > 0) return leftOut(`${bad} of its ${read.length} points cannot be read`)
  let points = (read as LatLon[]).filter((p, i, all) => i === 0 || p.lat !== all[i - 1].lat || p.lon !== all[i - 1].lon)
  if (points.length < 2) return leftOut('it is one place, not a line')
  const before = points.length
  let withinM = 0
  for (let m = 5; points.length > MAX_LINK_POINTS && m <= MAX_THIN_M; m += 5) {
    withinM = m
    points = thinLine(read as LatLon[], m)
  }
  if (points.length > MAX_LINK_POINTS) return leftOut(`it is too long to keep (${before} points)`)
  if (withinM > 0) {
    out.notes.push(`${called} was shortened from ${before} points to ${points.length}, all within ${withinM} m of the line in the file.`)
  }
  out.lines.push({
    kind,
    name,
    startLabel: cleanLabel(ends[0], `Start of ${name}`),
    destLabel: cleanLabel(ends[1], `End of ${name}`),
    points,
  })
}

/** `position` reads one point's place, null when it has none that can be read. */
export function gpxLines(doc: Document, position: (el: Element) => LatLon | null): GpxLines {
  const out: GpxLines = { lines: [], notes: [] }
  const add = (kind: GpxLine['kind'], name: string, els: Element[]) =>
    keepLine(out, kind, name, els.map(position), els.length > 0 ? [child(els[0], 'name'), child(els[els.length - 1], 'name')] : undefined)

  inside(doc, 'rte').forEach((r, i) => add('route', cleanLabel(child(r, 'name'), `Route ${i + 1}`), inside(r, 'rtept')))
  inside(doc, 'trk').forEach((t, i) => {
    const name = cleanLabel(child(t, 'name'), `Track ${i + 1}`)
    // Each stretch on its own: between two of them the recording had stopped.
    const pieces = inside(t, 'trkseg')
    pieces.forEach((s, k) => add('track', pieces.length > 1 ? `${name}, part ${k + 1}` : name, inside(s, 'trkpt')))
  })
  return out
}
