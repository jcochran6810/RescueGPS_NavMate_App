import { beforeEach, expect, it, vi } from 'vitest'

/*
 * A chart layer that did not load, from the network answer to the route on
 * screen (audit finding 272). Nothing of the app is replaced but the boat and
 * `fetch`: the chart reader, the chart store, the router and the navigation
 * store run as they do on a phone.
 */

vi.hoisted(() => {
  const m = new Map<string, string>()
  ;(globalThis as { localStorage?: Storage }).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    },
  } as Storage
})

vi.mock('@/store/useVessels', async () => {
  const { create } = await import('zustand')
  const boat = {
    id: 'b', client_id: 'b', user_id: 'u', team_id: null, name: 'Rescue 1', callsign: '', draft_m: 0.9, air_draft_m: 3,
    beam_m: 2.6, length_m: 7.6, cruise_speed_kn: 20, max_speed_kn: 35, fuel_burn_gph: 0, under_keel_margin_m: 0.6,
    clearance_m: 30, created_at: '', updated_at: '',
  }
  return { useVessels: create(() => ({ active: () => boat })) }
})
vi.mock('@/store/useTeams', async () => {
  const { create } = await import('zustand')
  return { useTeams: create(() => ({ activeTeamId: null })) }
})

import type { LatLon } from '@/lib/search'
import type { Fix } from '@/lib/types'
import { useChartData } from './useChartData'
import { useNavigation } from './useNavigation'
import { useTracker } from './useTracker'

const LAYERS = [
  { name: 'Depth_Area', type: 'esriGeometryPolygon' },
  { name: 'Land_Area', type: 'esriGeometryPolygon' },
  { name: 'Shoreline_Construction_line', type: 'esriGeometryPolyline' },
]
/** Open water 6 m deep, with a jetty north to south across the way, on the harbour chart only. */
const JETTY = { lon: -94.7, south: 29.295, north: 29.325 }
const WATER = [[-95, 29], [-94, 29], [-94, 30], [-95, 30], [-95, 29]]
const FROM = { lat: 29.31, lon: -94.712 }
const DEST = { lat: 29.31, lon: -94.688, label: 'Dock' }

/** Charts (`approach`) and layers (`harbour:Land_Area`) that do not answer. */
let down: string[] = []
let asked: string[] = []

beforeEach(() => {
  down = []
  asked = []
  vi.stubGlobal('fetch', async (url: string) => {
    const chart = /enc_(\w+)/.exec(url)![1]
    const id = /MapServer\/(\d+)\/query/.exec(url)?.[1]
    const layer = id === undefined ? null : LAYERS[Number(id)].name
    if (layer) asked.push(`${chart}:${layer}`)
    if (down.includes(chart) || down.includes(`${chart}:${layer}`)) return new Response('', { status: 504 })
    const say = (body: unknown) => new Response(JSON.stringify(body))
    if (!layer) return say({ layers: LAYERS.map((l, i) => ({ id: i, name: `X.${l.name}`, geometryType: l.type })) })
    const one = (geometry: unknown, properties = {}) => say({ features: [{ geometry, properties }] })
    if (layer === 'Depth_Area') return one({ type: 'Polygon', coordinates: [WATER] }, { DRVAL1: 6 })
    if (layer === 'Shoreline_Construction_line' && chart === 'harbour') {
      return one({ type: 'LineString', coordinates: [[JETTY.lon, JETTY.south], [JETTY.lon, JETTY.north]] })
    }
    return say({ features: [] })
  })
  useChartData.getState().clear()
  useNavigation.getState().clear()
  const fix: Fix = { ...FROM, speed: 0, heading: null, accuracy: 5, altitude: null, timestamp: Date.now() }
  useTracker.setState({ fix, watching: true, error: null, arrivalFt: 200, start: vi.fn(), once: vi.fn(async () => fix) })
})

const nav = () => useNavigation.getState()
const goThere = () => nav().setDestination(DEST, null)
/** Does the line cross the jetty? */
function throughJetty(points: LatLon[]): boolean {
  return points.slice(1).some((b, i) => {
    const a = points[i]
    if ((a.lon - JETTY.lon) * (b.lon - JETTY.lon) > 0) return false
    const lat = a.lat + ((JETTY.lon - a.lon) / (b.lon - a.lon)) * (b.lat - a.lat)
    return lat > JETTY.south && lat < JETTY.north
  })
}

it('the jetties fail, then the other chart loads: still said, and asked again until they are read', async () => {
  down = ['harbour:Shoreline_Construction_line', 'approach']
  await goThere()
  expect(nav().plan!.chartGaps!.join(' ')).toMatch(/jetties and piers/)
  // The approach chart answers now. That used to make the area complete.
  down = ['harbour:Shoreline_Construction_line']
  await goThere()
  expect(useChartData.getState().features.coverage).toBe('partial')
  expect(nav().plan!.chartGaps!.join(' ')).toMatch(/jetties and piers/)
  expect(throughJetty(nav().plan!.points)).toBe(true)

  // Under way when the signal is back: the re-route reads it, and goes round.
  expect(nav().start()).toBe(true)
  down = []
  asked = []
  await nav().replan('reroute')
  expect(asked).toEqual(['harbour:Shoreline_Construction_line'])
  expect(nav().status).toBe('navigating')
  expect(nav().plan!.chartGaps).toBeUndefined()
  expect(throughJetty(nav().plan!.points)).toBe(false)
})

it('no signal under way: the route goes on, and still says what is missing', async () => {
  down = ['harbour:Shoreline_Construction_line']
  await goThere()
  expect(nav().start()).toBe(true)
  down = ['harbour', 'approach', 'coastal', 'general', 'overview']
  await nav().replan('reroute')
  expect(nav().status).toBe('navigating')
  expect(nav().plan!.points.length).toBeGreaterThan(1)
  expect(nav().plan!.chartGaps!.join(' ')).toMatch(/jetties and piers/)
})
