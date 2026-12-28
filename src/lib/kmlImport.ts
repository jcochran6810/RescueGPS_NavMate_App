import { child, inside, keepLine, type GpxLines } from './gpxImport'
import { cleanLabel } from './routeShare'
import type { LatLon } from './search'
import type { NewWaypoint } from './types'

/**
 * A KML file, as Google Earth, RescueGPS and most mapping programs write it:
 * its points become waypoints and its lines saved routes. KML writes a place
 * as "longitude,latitude,height", the other way round from GPX.
 */
export interface KmlRead extends GpxLines {
  waypoints: NewWaypoint[]
  skipped: number
}

/** `position` reads a pair as strictly as every other file is read, null when it is no place. */
export function readKml(doc: Document, position: (lat: string, lon: string) => LatLon | null): KmlRead {
  const out: KmlRead = { waypoints: [], skipped: 0, lines: [], notes: [] }

  const place = (parts: string[]) => (parts.length === 2 || parts.length === 3 ? position(parts[1], parts[0]) : null)
  const places = (shape: Element) =>
    // Some programs put a space after the comma. A space alone starts the next point.
    child(shape, 'coordinates').replace(/\s*,\s*/g, ',').split(/\s+/).filter(Boolean).map((t) => place(t.split(',')))

  let areas = 0
  inside(doc, 'Placemark').forEach((mark, i) => {
    const said = child(mark, 'name')
    const name = cleanLabel(said, `Line ${i + 1}`)
    for (const point of inside(mark, 'Point')) {
      const at = places(point)
      if (at.length !== 1 || at[0] === null) out.skipped++
      // A description may be a web page: the words of it are the note.
      else out.waypoints.push({ name: said.slice(0, 200) || 'Imported', ...at[0], note: child(mark, 'description').replace(/<\/?[a-z][^<>]*>/gi, ' ').replace(/[ \t]+/g, ' ').trim() })
    }
    const lines = inside(mark, 'LineString')
    lines.forEach((l, k) => keepLine(out, 'route', lines.length > 1 ? `${name}, part ${k + 1}` : name, places(l)))
    // Recorded with times: one "longitude latitude height" a point.
    const tracks = inside(mark, 'Track')
    tracks.forEach((t, k) =>
      keepLine(out, 'track', tracks.length > 1 ? `${name}, part ${k + 1}` : name, inside(t, 'coord').map((c) => place((c.textContent ?? '').trim().split(/\s+/)))),
    )
    const shapes = inside(mark, 'Polygon').length
    areas += shapes
    if (shapes + lines.length + tracks.length + inside(mark, 'Point').length === 0) out.skipped++
  })
  if (areas > 0) out.notes.push(`${areas} area${areas === 1 ? '' : 's'} left out: NavMate reads points and lines from a file, not areas.`)
  if (inside(doc, 'NetworkLink').length > 0) out.notes.push('Part of this file is kept on the internet and was not opened.')
  return out
}
