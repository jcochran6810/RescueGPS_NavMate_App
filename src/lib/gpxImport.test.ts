import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { MiniDomParser } from '@/test/miniDom'
import { MAX_SAVED_ROUTES, useSavedRoutes } from '@/store/useSavedRoutes'
import { thinLine } from './gpxImport'
import { gpxOf } from './routeShare'
import { importReport, parseImport, serialize, trackToGPX } from './transfer'

beforeAll(() => void vi.stubGlobal('DOMParser', MiniDomParser))
beforeEach(() => useSavedRoutes.setState({ routes: [] }))

const gpx = (inside: string) =>
  `<?xml version="1.0"?>\n<gpx version="1.1" creator="Plotter" xmlns="http://www.topografix.com/GPX/1/1">\n${inside}\n</gpx>`
const at = (tag: string, lat: string | number, lon: string | number, name = '') =>
  `<${tag} lat="${lat}" lon="${lon}">${name && `<name>${name}</name>`}</${tag}>`

describe('a GPX file with routes and tracks', () => {
  it('reads all three kinds, each under its own name', () => {
    const r = parseImport(
      gpx(
        at('wpt', 29.5, -94.8, 'Buoy') +
          `<rte><name>To the jetty</name>${at('rtept', 29.5, -94.8, 'Dock')}${at('rtept', 29.4, -94.7)}${at('rtept', 29.3, -94.7, 'Jetty')}</rte>` +
          `<trk><name>Morning &amp; noon</name><trkseg>${at('trkpt', 29.1, -94.1)}${at('trkpt', 29.2, -94.2)}</trkseg>` +
          `<trkseg>${at('trkpt', 29.5, -94.5)}${at('trkpt', 29.6, -94.6)}</trkseg></trk>`,
      ),
      'day.gpx',
    )
    expect(r.waypoints).toEqual([{ name: 'Buoy', lat: 29.5, lon: -94.8, note: '' }])
    expect(r.lines).toEqual([
      {
        kind: 'route', name: 'To the jetty', startLabel: 'Dock', destLabel: 'Jetty',
        points: [{ lat: 29.5, lon: -94.8 }, { lat: 29.4, lon: -94.7 }, { lat: 29.3, lon: -94.7 }],
      },
      // The recording had stopped between the two: never joined.
      expect.objectContaining({ kind: 'track', name: 'Morning & noon, part 1', points: [{ lat: 29.1, lon: -94.1 }, { lat: 29.2, lon: -94.2 }] }),
      expect.objectContaining({ kind: 'track', name: 'Morning & noon, part 2' }),
    ])
    expect(importReport(r, { waypoints: 1, lines: 3 })).toEqual([
      'Imported 1 waypoint, 1 route, 2 tracks.',
      expect.stringContaining('Open a saved route'),
    ])
  })

  it("reads this app's own route file and track file back", () => {
    const points = [{ lat: 29.68, lon: -94.98 }, { lat: 29.6, lon: -94.9 }, { lat: 29.55, lon: -94.92 }]
    const route = parseImport(gpxOf({ name: 'Out', startLabel: 'Dock', destLabel: 'Island', points }), 'out.gpx')
    expect(route.lines).toEqual([{ kind: 'route', name: 'Out', startLabel: 'Dock', destLabel: 'Island', points }])
    const track = parseImport(trackToGPX(points.map((p, i) => ({ ...p, timestamp: i * 1000 }))), 'track.gpx')
    expect(track.lines).toMatchObject([{ kind: 'track', name: 'NavMate track', points }])
  })

  it('a line with a point that cannot be read is left out whole, and said', () => {
    const r = parseImport(gpx(`<rte><name>Round the point</name>${at('rtept', 29.5, -94.8)}${at('rtept', '', -94.7)}${at('rtept', 29.3, -94.7)}</rte>`))
    expect(r.lines).toEqual([])
    expect(importReport(r, { waypoints: 0, lines: 0 })).toEqual([
      'Nothing was imported.',
      'Route "Round the point" left out: 1 of its 3 points cannot be read.',
    ])
  })

  it('a line that is one place, or empty, is said too', () => {
    const r = parseImport(gpx(`<rte>${at('rtept', 1, 2)}${at('rtept', 1, 2)}</rte><trk><name>T</name><trkseg></trkseg></trk>`))
    expect(r.lines).toEqual([])
    expect(r.notes).toEqual(['Route "Route 1" left out: it is one place, not a line.', 'Track "T" left out: it has no points.'])
  })

  it('an empty file, another kind of file and a broken one each say what they are', () => {
    expect(importReport(parseImport(gpx('')), { waypoints: 0, lines: 0 })).toEqual([
      'Nothing was imported.',
      'The file has no waypoints, routes or tracks in it.',
    ])
    expect(() => parseImport('<html><body></body></html>')).toThrow('That file is not GPX or KML')
    expect(() => parseImport('<gpx><rte></gpx>')).toThrow(/damaged/)
    expect(() => parseImport('PK\u0003\u0004', 'plan.kmz')).toThrow(/save it as KML first/)
  })
})

describe('a KML file', () => {
  const kml = (inside: string) => `<?xml version="1.0"?>\n<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document>${inside}</Document></kml>`
  const mark = (name: string, inside: string) => `<Placemark><name>${name}</name>${inside}</Placemark>`
  const on = (coordinates: string) => `<coordinates>${coordinates}</coordinates>`

  it('its points and lines come in, longitude first', () => {
    const r = parseImport(
      kml(
        `<Folder>${mark('Buoy 4 &amp; 5', `<description><![CDATA[<b>Red</b><br>lit at night]]></description><Point>${on('-94.7253,29.3412,0')}</Point>`)}</Folder>` +
          mark('To the jetty', `<LineString><tessellate>1</tessellate>${on('\n -94.8,29.5,0 -94.7,29.4,0\n -94.7,29.3\n')}</LineString>`) +
          mark('With spaces', `<LineString>${on('-94.8, 29.5, 0 -94.7, 29.4, 0')}</LineString>`) +
          mark('Morning', '<gx:Track><when>2026-12-28T10:00:00Z</when><gx:coord>-94.1 29.1 3</gx:coord><gx:coord>-94.2 29.2 3</gx:coord></gx:Track>'),
      ),
      'incident.kml',
    )
    expect(r.waypoints).toEqual([{ name: 'Buoy 4 & 5', lat: 29.3412, lon: -94.7253, note: 'Red lit at night' }])
    expect(r.lines!.map((l) => [l.kind, l.name, l.points])).toEqual([
      ['route', 'To the jetty', [{ lat: 29.5, lon: -94.8 }, { lat: 29.4, lon: -94.7 }, { lat: 29.3, lon: -94.7 }]],
      ['route', 'With spaces', [{ lat: 29.5, lon: -94.8 }, { lat: 29.4, lon: -94.7 }]],
      ['track', 'Morning', [{ lat: 29.1, lon: -94.1 }, { lat: 29.2, lon: -94.2 }]],
    ])
    expect(r).toMatchObject({ skipped: 0, notes: [] })
  })

  it('what is left out is said, and nothing is guessed', () => {
    const r = parseImport(
      kml(
        mark('Wrong way round', `<Point>${on('29.3,-94.8')}</Point>`) +
          mark('Half', `<Point>${on('-94.8')}</Point>`) +
          mark('Nowhere', '') +
          mark('Broken', `<LineString>${on('-94.8,29.5 -94.7,2x.4 -94.7,29.3')}</LineString>`) +
          mark('Box 1', `<Polygon><outerBoundaryIs><LinearRing>${on('-94.8,29.5 -94.7,29.5 -94.7,29.4 -94.8,29.5')}</LinearRing></outerBoundaryIs></Polygon>`) +
          '<NetworkLink><Link><href>http://example.com/x.kml</href></Link></NetworkLink>',
      ),
    )
    expect(importReport(r, { waypoints: 0, lines: 0 })).toEqual([
      'Nothing was imported.',
      '3 waypoints left out: no position that can be read.',
      'Route "Broken" left out: 1 of its 3 points cannot be read.',
      '1 area left out: NavMate reads points and lines from a file, not areas.',
      'Part of this file is kept on the internet and was not opened.',
    ])
  })

  it('what is saved as KML is what other programs expect, and reads back', () => {
    const w = {
      id: 'w', user_id: 'u', team_id: null, name: 'Hull <1> & "2"', lat: 29.3412, lon: -94.7253, note: 'wind < 5 kn, sea > 1 m\nline 2', photos: [],
      created_at: '2026-12-28T10:00:00.000Z', updated_at: '2026-12-28T10:00:00.000Z',
    }
    const { filename, mime, body } = serialize([w, { ...w, name: 'West', lat: -9e-7, note: '' }], 'kml')
    expect(filename).toMatch(/^navmate-waypoints-\d{4}-\d\d-\d\d\.kml$/)
    expect(mime).toBe('application/vnd.google-earth.kml+xml')
    expect(body).toContain('<Point><coordinates>-94.7253,29.3412</coordinates></Point>')
    expect(body).toContain('<name>Hull &lt;1&gt; &amp; &quot;2&quot;</name>')
    expect(body).toContain('<when>2026-12-28T10:00:00.000Z</when>')
    expect(parseImport(body, filename).waypoints).toEqual([
      { name: 'Hull <1> & "2"', lat: 29.3412, lon: -94.7253, note: 'wind < 5 kn, sea > 1 m\nline 2' },
      { name: 'West', lat: -9e-7, lon: -94.7253, note: '' },
    ])
  })
})

describe('a long track', () => {
  it('is shortened to what can be kept, and says by how much it moved', () => {
    // 1 000 points up a straight line, each 4 m to one side or the other.
    const lonStep = 4 / (111_320 * Math.cos((29 * Math.PI) / 180))
    const pts = Array.from({ length: 1000 }, (_, i) => at('trkpt', 29 + i * 0.0001, -94 + (i % 2 ? lonStep : -lonStep)))
    const r = parseImport(gpx(`<trk><name>Long</name><trkseg>${pts.join('')}</trkseg></trk>`))
    expect(r.lines![0].points.length).toBeLessThanOrEqual(250)
    expect(r.lines![0].points[0]).toEqual({ lat: 29, lon: -94 - lonStep })
    expect(r.notes).toEqual([expect.stringMatching(/^Track "Long" was shortened from 1000 points to \d+, all within (5|10) m/)])
  })

  it('that cannot be kept close to its own line is left out', () => {
    // 400 legs of about 1 km, each at a right angle to the last: every corner matters.
    const pts = Array.from({ length: 401 }, (_, i) => at('trkpt', 29 + Math.floor((i + 1) / 2) * 0.01, -94 + Math.floor(i / 2) * 0.01))
    const r = parseImport(gpx(`<trk><trkseg>${pts.join('')}</trkseg></trk>`))
    expect(r.lines).toEqual([])
    expect(r.notes).toEqual(['Track "Track 1" left out: it is too long to keep (401 points).'])
  })

  it('keeps every point within the distance it says, by hand', () => {
    // 0.0001 degree of latitude is 11.1 m. The middle point is that far off the line.
    const line = [{ lat: 0, lon: 0 }, { lat: 0.0001, lon: 0.001 }, { lat: 0, lon: 0.002 }]
    expect(thinLine(line, 11)).toEqual(line)
    expect(thinLine(line, 12)).toEqual([line[0], line[2]])
    // Out and back to the same place: the far end stays.
    const back = [{ lat: 0, lon: 0 }, { lat: 0.01, lon: 0 }, { lat: 0, lon: 0 }]
    expect(thinLine(back, 5)).toEqual(back)
    // Over 180 degrees the points are 222 m apart, not once round the world.
    const over = [{ lat: 0, lon: 179.999 }, { lat: 0, lon: 180 }, { lat: 0, lon: -179.999 }]
    expect(thinLine(over, 1)).toEqual([over[0], over[2]])
  })
})

describe('kept as saved routes', () => {
  const line = (name: string) => ({ name, startLabel: 'a', destLabel: 'b', points: [{ lat: 1, lon: 1 }, { lat: 1, lon: 2 }] })

  it('in the order of the file, never ready to steer', () => {
    expect(useSavedRoutes.getState().keepLines([line('One'), line('Two')], 20)).toBe(2)
    const { routes } = useSavedRoutes.getState()
    expect(routes.map((r) => r.name)).toEqual(['One', 'Two'])
    expect(routes[0].plan).toMatchObject({ needsConfirm: true, source: 'best-effort', confirmReason: 'Not yet checked for your boat.' })
    // One degree of longitude at 1 degree north: 60 x cos(1 deg) = 59.99 nautical miles, on this app's own earth.
    expect(routes[0].plan.totalNM).toBeGreaterThan(59.8)
    expect(routes[0].plan.totalNM).toBeLessThan(60.2)
  })

  it('never push out a route the crew saved', () => {
    useSavedRoutes.getState().keepLines(Array.from({ length: MAX_SAVED_ROUTES - 1 }, (_, i) => line(`Mine ${i}`)), 20)
    expect(useSavedRoutes.getState().keepLines([line('New 1'), line('New 2')], 20)).toBe(1)
    const names = useSavedRoutes.getState().routes.map((r) => r.name)
    expect(names).toHaveLength(MAX_SAVED_ROUTES)
    expect(names).toContain(`Mine ${MAX_SAVED_ROUTES - 2}`)
    const r = { waypoints: [], skipped: 0, lines: [{ ...line('New 1'), kind: 'route' as const }, { ...line('New 2'), kind: 'track' as const }] }
    expect(importReport(r, { waypoints: 0, lines: 1 })).toEqual([
      'Imported 1 route.',
      expect.stringContaining('Open a saved route'),
      '1 line left out: there is no room for more saved routes. Delete some first.',
    ])
  })
})
