/**
 * Bridges and overhead cables, from the chart service's answer to the route.
 *
 * The water: a mile either side of a north-south strip of land with a gap in
 * it straight ahead (a 330 m wide cut at 29.300 N), and a second gap a mile
 * and a bit north (29.3195 N). Straight through the first is 0.04 degrees of
 * longitude at 29.3 N: 0.04 x 60 x cos 29.3 = 2.09 NM. By the second it is
 * about 3.1 NM.
 */

import { describe, expect, it } from 'vitest'
import { ENC_BANDS, fetchChartArea } from './chart'
import { liveAhead, planAlternatives, planRoute, recheckPlan, type ChartFeatures, type RoutePlan } from './routing'

type Props = Record<string, unknown>
type Span = { layer: string; props?: Props; area?: boolean; line?: [number, number][]; point?: [number, number]; band?: string }

const FROM = { lat: 29.3, lon: -94.82 }
const TO = { lat: 29.3, lon: -94.78 }
const BOX = { minLat: 29.262, maxLat: 29.338, minLon: -94.858, maxLon: -94.742 }

const rect = (w: number, s: number, e: number, n: number) => [[[w, s], [e, s], [e, n], [w, n], [w, s]]]
const poly = (rings: number[][][], properties: Props = {}) => ({ geometry: { type: 'Polygon', coordinates: rings }, properties })
/** The deck over the first gap, ashore at both ends. */
const DECK = rect(-94.8003, 29.297, -94.7997, 29.303)
const ACROSS: [number, number][] = [[-94.8, 29.297], [-94.8, 29.303]]

const LAYERS = [
  { id: 1, name: 'Harbor.Depth_Area', geometryType: 'esriGeometryPolygon' },
  { id: 2, name: 'Harbor.Land_Area', geometryType: 'esriGeometryPolygon' },
  { id: 3, name: 'Harbor.Bridge_area', geometryType: 'esriGeometryPolygon' },
  { id: 4, name: 'Harbor.Bridge_line', geometryType: 'esriGeometryPolyline' },
  { id: 5, name: 'Harbor.Bridge_point', geometryType: 'esriGeometryPoint' },
  { id: 6, name: 'Harbor.Cable_Overhead_line', geometryType: 'esriGeometryPolyline' },
]

const WATER = rect(-94.86, 29.26, -94.74, 29.34)
/** For a search that finds no way, which looks at every bit of water: less of it. */
const LESS_WATER = rect(-94.826, 29.291, -94.774, 29.309)

/** `gaps`: the south and north edge of each opening in the strip of land. */
async function chart(spans: Span[], gaps = [[29.2985, 29.3015], [29.318, 29.321]], bands = ['harbour'], water = WATER): Promise<ChartFeatures> {
  const land: unknown[] = []
  let at = 29.25
  for (const [s, n] of [...gaps, [29.35, 29.35]]) {
    land.push(poly(rect(-94.801, at, -94.799, s)))
    at = n
  }
  const used = ENC_BANDS.filter((b) => bands.includes(b.id))
  return fetchChartArea(BOX, {
    bands: used,
    fetcher: async (url) => {
      if (url.includes('/layers?')) return { layers: LAYERS }
      const id = Number(/\/(\d+)\/query/.exec(url)?.[1])
      const layer = LAYERS.find((l) => l.id === id)!.name
      if (id === 1) return { features: [poly(water, { DRVAL1: 5 })] }
      if (id === 2) return { features: land }
      return {
        features: spans
          .filter((s) => layer.endsWith(s.layer) && (!s.band || url.includes(used.find((b) => b.id === s.band)!.service)))
          .map((s) => ({
            geometry: s.point
              ? { type: 'Point', coordinates: s.point }
              : s.line
                ? { type: 'LineString', coordinates: s.line }
                : { type: 'Polygon', coordinates: DECK },
            properties: s.props ?? {},
          })),
      }
    },
  })
}

const bridge = (props: Props): Span => ({ layer: 'Bridge_area', props })
/** 3.0 m tall: with 2 ft (0.61 m) to spare it needs 3.61 m. */
const boat = (features: ChartFeatures, heightM: number | undefined = 3) => ({
  from: FROM, to: TO, safeDepthM: 1.5, clearanceM: 30, speedKn: 20, features, heightM,
})

/** Where the line crosses the middle of the strip of land. */
function crossing(plan: RoutePlan): number {
  for (let i = 0; i + 1 < plan.points.length; i++) {
    const [a, b] = [plan.points[i], plan.points[i + 1]]
    if (a.lon < -94.8 && b.lon >= -94.8) return a.lat + ((b.lat - a.lat) * (-94.8 - a.lon)) / (b.lon - a.lon)
  }
  return NaN
}
const firstGap = (p: RoutePlan) => crossing(p) > 29.297 && crossing(p) < 29.303
const secondGap = (p: RoutePlan) => crossing(p) > 29.318 && crossing(p) < 29.321

describe('a bridge the boat does not fit under', () => {
  it('sends the route the other way', async () => {
    const plan = planRoute(boat(await chart([bridge({ VERCLR: 3 })])))
    expect(plan.source).toBe('charted')
    expect(secondGap(plan)).toBe(true)
    expect(plan.totalNM).toBeGreaterThan(3)
  })

  it('leaves the way open under one with room, and says nothing about it', async () => {
    const plan = planRoute(boat(await chart([bridge({ VERCLR: 12 })])))
    expect(firstGap(plan)).toBe(true)
    expect(plan.totalNM).toBeCloseTo(2.09, 1)
    expect(plan.overheadNotes).toBeUndefined()
    expect(plan.warnings.join(' ')).not.toMatch(/bridge/)
  })

  it('wants 2 ft to spare: 3.0 m of boat fits under 3.7 m and not under 3.6 m', async () => {
    expect(firstGap(planRoute(boat(await chart([bridge({ VERCLR: 3.7 })]))))).toBe(true)
    expect(firstGap(planRoute(boat(await chart([bridge({ VERCLR: 3.6 })]))))).toBe(false)
  })

  it('says so when it is the only way, instead of a bare "no route"', async () => {
    const plan = planRoute(boat(await chart([bridge({ VERCLR: 3, OBJNAM: 'Cut Road Bridge' })], [[29.2985, 29.3015]], undefined, LESS_WATER)))
    expect(plan.source).toBe('none')
    expect(plan.points).toHaveLength(0)
    expect(plan.failure).toBe(
      'The only way there goes under a bridge (Cut Road Bridge) that is too low for your boat: ' +
        '9 ft (3.0 m) above high water, and it needs 12 ft (3.7 m). Pick another place. If you can lower ' +
        'the mast or antenna, do that and change the height in the boat settings.',
    )
  })

  it('still gives the ordinary reason when no bridge is in the way', async () => {
    const plan = planRoute(boat(await chart([bridge({ VERCLR: 3 })], [], undefined, LESS_WATER)))
    expect(plan.source).toBe('none')
    expect(plan.failure).not.toMatch(/bridge \(|under a bridge/)
  })

  it('is read where the chart draws the bridge as a line or a point too', async () => {
    expect(secondGap(planRoute(boat(await chart([{ layer: 'Bridge_line', line: ACROSS, props: { VERCLR: 3 } }]))))).toBe(true)
    // A point stands for a small bridge: over a gap 60 m wide.
    const narrow = [[29.29973, 29.30027], [29.318, 29.321]]
    const point: Span = { layer: 'Bridge_point', point: [-94.8, 29.3], props: { VERCLR: 3 } }
    expect(firstGap(planRoute({ ...boat(await chart([], narrow)), clearanceM: 15 }))).toBe(true)
    expect(secondGap(planRoute({ ...boat(await chart([point], narrow)), clearanceM: 15 }))).toBe(true)
  })

  it('explains the long way round', async () => {
    const f = await chart([bridge({ VERCLR: 3 })])
    const main = planRoute(boat(f))
    expect(planAlternatives(boat(f), main).shorterNote).toMatch(
      /^A way 1\.\d NM shorter goes under a bridge that is too low for your boat: 9 ft \(3\.0 m\) above high water, and it needs 12 ft/,
    )
  })
})

describe('a bridge or cable the chart gives no height for', () => {
  it('is not closed, and the crew is told to look', async () => {
    const plan = planRoute(boat(await chart([bridge({})])))
    expect(plan.source).toBe('charted')
    expect(firstGap(plan)).toBe(true)
    expect(plan.overheadNotes).toEqual([
      expect.stringMatching(/^Leg \d goes under a bridge, and the chart does not give its height\. Check that your boat fits\.$/),
    ])
    expect(plan.warnings).toContain(plan.overheadNotes![0])
  })

  it('is gone round when that is no real detour', async () => {
    // A second gap 0.4 NM north instead of 1.2: about 2.2 NM.
    const plan = planRoute(boat(await chart([bridge({})], [[29.2985, 29.3015], [29.305, 29.308]])))
    expect(plan.source).toBe('charted')
    expect(crossing(plan)).toBeGreaterThan(29.305)
    expect(plan.overheadNotes).toBeUndefined()
  })

  it('a height of nought is no height', async () => {
    const plan = planRoute(boat(await chart([bridge({ VERCLR: 0 })])))
    expect(plan.overheadNotes?.[0]).toMatch(/does not give its height/)
  })
})

describe('an opening bridge', () => {
  it('is passable, and the crew is told to ask for it', async () => {
    const plan = planRoute(boat(await chart([bridge({ CATBRG: '5', VERCCL: 2.5 })])))
    expect(plan.source).toBe('charted')
    expect(firstGap(plan)).toBe(true)
    expect(plan.overheadNotes?.[0]).toMatch(
      /under a bridge that has to open for you\. Closed, it is 8 ft \(2\.5 m\) above high water\. Your boat needs 12 ft \(3\.7 m\)\. Ask for it to open/,
    )
  })

  it('is not one to ask for when the boat fits under it closed', async () => {
    expect(planRoute(boat(await chart([bridge({ VERCCL: 6, VERCOP: 30 })]))).overheadNotes).toBeUndefined()
  })

  it('is closed to a boat too tall for it when it is open', async () => {
    expect(secondGap(planRoute(boat(await chart([bridge({ VERCCL: 1.5, VERCOP: 3 })]))))).toBe(true)
  })
})

describe('overhead cables, floating bridges and boats with no height', () => {
  const cable = (props: Props): Span => ({ layer: 'Cable_Overhead_line', line: ACROSS, props })

  it('goes by the safe height under a power line, not the height of the wire', async () => {
    expect(firstGap(planRoute(boat(await chart([cable({ VERCLR: 8 })]))))).toBe(true)
    expect(secondGap(planRoute(boat(await chart([cable({ VERCLR: 8, VERCSA: 3 })]))))).toBe(true)
  })

  it('a bridge that floats on the water is closed to every boat', async () => {
    const f = await chart([bridge({ CATBRG: '6' })])
    expect(secondGap(planRoute(boat(f, 0)))).toBe(true)
  })

  it('says a bridge was not checked when the boat has no height', async () => {
    const plan = planRoute(boat(await chart([bridge({ VERCLR: 3 })]), 0))
    expect(firstGap(plan)).toBe(true)
    expect(plan.overheadNotes?.[0]).toMatch(
      /goes under a bridge, 9 ft \(3\.0 m\) above high water\. Your boat’s height is not set, so this was not checked\.$/,
    )
  })
})

describe('the same bridge on two charts', () => {
  const both = ['harbour', 'coastal']
  const coarse: Span = { layer: 'Bridge_line', line: ACROSS, props: { VERCLR: 3 }, band: 'coastal' }

  it('goes by the finer one: a high span is not closed by the coarse chart', async () => {
    const plan = planRoute(boat(await chart([{ ...bridge({ VERCLR: 12 }), band: 'harbour' }, coarse], undefined, both)))
    expect(firstGap(plan)).toBe(true)
    expect(plan.overheadNotes).toBeUndefined()
  })

  it('goes by the coarse one where the finer does not draw it', async () => {
    expect(secondGap(planRoute(boat(await chart([coarse], undefined, both))))).toBe(true)
  })
})

describe('a route already made, and the boat under way', () => {
  it('flags a saved route that goes under a bridge now too low', async () => {
    const f = await chart([bridge({ VERCLR: 6 })])
    const plan = planRoute(boat(f, 3))
    expect(firstGap(plan)).toBe(true)
    // The mast goes up: 6 m tall now.
    const again = recheckPlan(plan, boat(f, 6))!
    expect(again.source).toBe('best-effort')
    expect(again.needsConfirm).toBe(true)
    expect(again.confirmReason).toMatch(/goes under a bridge that is too low for your boat: 19 ft \(6\.0 m\)/)
    // And back down: nothing is left of it.
    const down = recheckPlan(again, boat(f, 3))!
    expect(down.source).toBe('charted')
    expect(down.overheadNotes).toBeUndefined()
    expect(down.warnings.join(' ')).not.toMatch(/bridge/)
  })

  it('the live check sees a low bridge ahead', async () => {
    const f = await chart([bridge({ VERCLR: 3 })])
    const ahead = [{ lat: 29.3, lon: -94.804 }, { lat: 29.3, lon: -94.7985 }]
    expect(liveAhead(boat(f, 3), ahead, 10)?.land).toBe(true)
    expect(liveAhead(boat(f, 1), ahead, 10)?.land).toBe(false)
  })
})
