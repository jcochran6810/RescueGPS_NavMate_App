import { describe, expect, it } from 'vitest'
import { chartForBox, fetchChartArea, type ChartBounds, type Fetcher } from './chart'
import { planRoute, recheckPlan, type Ring } from './routing'

/*
 * A layer that did not load is not empty water (audit finding 272).
 *
 * The harbour jetty is charted as a LINE on its own layer. Losing that one
 * layer on a marginal link used to count the harbour chart as read: the next
 * plan did not ask for it again, and once the other charts had loaded the area
 * was called fully covered. The route then went straight through the jetty
 * with no warning.
 */

const A = 'esriGeometryPolygon'
const L = 'esriGeometryPolyline'
const P = 'esriGeometryPoint'
const LAYERS = [
  { name: 'Depth_Area', type: A },
  { name: 'Land_Area', type: A },
  { name: 'Shoreline_Construction_line', type: L },
  { name: 'Wreck_point', type: P },
]

const BOX: ChartBounds = { minLat: 29.29, maxLat: 29.33, minLon: -94.72, maxLon: -94.68 }
const FROM = { lat: 29.31, lon: -94.712 }
const TO = { lat: 29.31, lon: -94.688 }

const square = (x0: number, y0: number, x1: number, y1: number): Ring => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
]
const DEPTH = {
  features: [
    { geometry: { type: 'Polygon', coordinates: [square(-95, 29, -94, 30)] }, properties: { DRVAL1: 5 } },
  ],
}
/** A jetty north to south across the passage, with open water at both ends. */
const JETTY = {
  features: [
    { geometry: { type: 'LineString', coordinates: [[-94.7, 29.295], [-94.7, 29.325]] }, properties: {} },
  ],
}

interface Service {
  fetcher: Fetcher
  /** `band:layer` of every feature query, in order. */
  asked: string[]
}

/** NOAA's services for the box, with some answers taken away by `answer`. */
function service(answer: (band: string, layer: string, url: string) => unknown = () => undefined): Service {
  const asked: string[] = []
  return {
    asked,
    fetcher: async (url) => {
      const band = /enc_(\w+)/.exec(url)![1]
      if (url.includes('/layers?')) {
        const got = answer(band, 'catalogue', url)
        if (got !== undefined) return got
        return { layers: LAYERS.map((l, id) => ({ id, name: `X.${l.name}`, geometryType: l.type })) }
      }
      const layer = LAYERS[Number(/MapServer\/(\d+)\/query/.exec(url)![1])].name
      asked.push(`${band}:${layer}`)
      const got = answer(band, layer, url)
      if (got !== undefined) return got
      if (layer === 'Depth_Area') return DEPTH
      if (layer === 'Shoreline_Construction_line' && band === 'harbour') return JETTY
      return { features: [] }
    },
  }
}

const fail = () => {
  throw new Error('timeout')
}
const route = (features: Awaited<ReturnType<typeof fetchChartArea>>) =>
  planRoute({ from: FROM, to: TO, safeDepthM: 1.5, clearanceM: 30, speedKn: 20, features })

describe('a chart layer that did not load', () => {
  it('is named, warned about on the route, and not counted as read', async () => {
    const s = service((band, layer) =>
      band === 'harbour' && layer === 'Shoreline_Construction_line' ? fail() : undefined,
    )
    const f = await fetchChartArea(BOX, { fetcher: s.fetcher })
    expect(f.coverage).toBe('partial')
    expect(f.unread).toEqual(['jetties and piers'])
    expect(f.regions[0].bands).not.toContain('harbour')
    const plan = route(f)
    expect(plan.warnings.join(' ')).toMatch(/jetties and piers/i)
    expect(plan.warnings.join(' ')).toMatch(/not checked/i)
  })

  it('is asked for again when the signal is back, and only it is', async () => {
    const first = service((band, layer) =>
      band === 'harbour' && layer === 'Shoreline_Construction_line' ? fail() : undefined,
    )
    const a = await fetchChartArea(BOX, { fetcher: first.fetcher })
    const second = service()
    const b = await fetchChartArea(BOX, {
      fetcher: second.fetcher,
      base: { features: a, regions: a.regions },
    })
    expect(second.asked).toEqual(['harbour:Shoreline_Construction_line'])
    expect(b.coverage).toBe('full')
    expect(b.unread).toBeUndefined()
    expect(b.lines).toHaveLength(1)
    expect(b.regions[0].bands).toContain('harbour')
    expect(b.regions[0].unread).toBeUndefined()
    // Nothing else was lost or doubled by reading one layer on its own.
    expect(b.depthAreas).toHaveLength(a.depthAreas.length)
  })

  it('never lets the area be called fully covered while it is still missing', async () => {
    // The audit's sequence: the harbour jetties AND the approach chart fail;
    // then the approach chart loads. That used to turn the area 'full', with
    // no jetty and no warning.
    const first = service((band, layer) => {
      if (band === 'approach') return fail()
      return band === 'harbour' && layer === 'Shoreline_Construction_line' ? fail() : undefined
    })
    const a = await fetchChartArea(BOX, { fetcher: first.fetcher })
    expect(a.failedBands).toEqual(['approach'])
    expect(a.unread).toEqual(['jetties and piers'])

    const second = service((band, layer) =>
      band === 'harbour' && layer === 'Shoreline_Construction_line' ? fail() : undefined,
    )
    const b = await fetchChartArea(BOX, {
      fetcher: second.fetcher,
      base: { features: a, regions: a.regions },
    })
    expect(second.asked).toContain('approach:Depth_Area')
    expect(b.failedBands).toEqual([])
    expect(b.coverage).toBe('partial')
    expect(b.unread).toEqual(['jetties and piers'])
    expect(route(b).warnings.join(' ')).toMatch(/jetties and piers/i)

    // And once it does load, the route goes round the jetty.
    const third = service()
    const c = await fetchChartArea(BOX, {
      fetcher: third.fetcher,
      base: { features: b, regions: b.regions },
    })
    expect(c.coverage).toBe('full')
    const plan = route(c)
    expect(plan.warnings.join(' ')).not.toMatch(/jetties/i)
    expect(plan.points.length).toBeGreaterThan(2)
  })

  it('keeps what was read when the phone is offline for the second try', async () => {
    const first = service((_, layer) => (layer === 'Land_Area' ? fail() : undefined))
    const a = await fetchChartArea(BOX, { fetcher: first.fetcher })
    const offline: Fetcher = async () => fail()
    const b = await fetchChartArea(BOX, { fetcher: offline, base: { features: a, regions: a.regions } })
    expect(b.depthAreas).toHaveLength(a.depthAreas.length)
    expect(b.lines).toHaveLength(1)
    expect(b.coverage).toBe('partial')
    expect(b.unread).toEqual(['land'])
    // Still only the one layer missing, not the whole chart.
    expect(b.failedBands).toEqual([])
    const third = service()
    await fetchChartArea(BOX, { fetcher: third.fetcher, base: { features: b, regions: b.regions } })
    expect(new Set(third.asked)).toEqual(new Set(['berthing:Land_Area', 'harbour:Land_Area', 'approach:Land_Area']))
  })

  it('is seen when only a corner of the layer failed', async () => {
    // The whole box overflows, and one quarter of it never answers.
    const s = service((band, layer, url) => {
      if (band !== 'harbour' || layer !== 'Wreck_point') return undefined
      const [x0, y0, , y1] = new URL(url).searchParams.get('geometry')!.split(',').map(Number)
      if (y1 - y0 > 0.03) return { exceededTransferLimit: true, features: [] }
      return x0 < BOX.minLon + 0.001 && y0 < BOX.minLat + 0.001 ? fail() : { features: [] }
    })
    const f = await fetchChartArea(BOX, { fetcher: s.fetcher })
    expect(f.unread).toEqual(['wrecks'])
    expect(f.regions[0].bands).not.toContain('harbour')
  })

  it('does not ask for ever about a layer the service cuts short', async () => {
    // Too many wrecks for one answer, even at the smallest pieces. Asking
    // again gets the same answer, so it is said once and not re-requested.
    const cut = (_: string, layer: string) =>
      layer === 'Wreck_point' ? { exceededTransferLimit: true, features: [] } : undefined
    const first = service(cut)
    const a = await fetchChartArea(BOX, { fetcher: first.fetcher })
    expect(a.coverage).toBe('partial')
    expect(a.unread).toBeUndefined()
    expect(a.regions[0].bands).toContain('harbour')
    expect(route(a).warnings.join(' ')).toMatch(/hit its limit/i)

    const second = service(cut)
    const b = await fetchChartArea(BOX, {
      fetcher: second.fetcher,
      base: { features: a, regions: a.regions },
    })
    expect(second.asked).toEqual([])
    expect(b.coverage).toBe('partial')
    expect(route(b).warnings.join(' ')).toMatch(/hit its limit/i)
  })

  it('counts for a chart with no depths of its own too', async () => {
    // The harbour chart here covers a pier and its land but charts no depth.
    // It used to be thrown away whole, land and all, and called read.
    const s = service((band, layer) => {
      if (band !== 'harbour') return undefined
      if (layer === 'Depth_Area') return { features: [] }
      if (layer === 'Land_Area') return fail()
      return undefined
    })
    const f = await fetchChartArea(BOX, { fetcher: s.fetcher })
    expect(f.lines).toHaveLength(1)
    expect(f.unread).toEqual(['land'])
    expect(f.regions[0].bands).not.toContain('harbour')
  })

  it('does not call water uncharted when a corner of its depths failed', async () => {
    const s = service((_, layer, url) => {
      if (layer !== 'Depth_Area') return undefined
      const [x0, y0, , y1] = new URL(url).searchParams.get('geometry')!.split(',').map(Number)
      if (y1 - y0 > 0.03) return { exceededTransferLimit: true, features: [] }
      return x0 < BOX.minLon + 0.001 && y0 < BOX.minLat + 0.001 ? fail() : { features: [] }
    })
    await expect(fetchChartArea(BOX, { fetcher: s.fetcher })).rejects.toMatchObject({
      name: 'ChartUnavailableError',
      kind: 'unreachable',
    })
  })
})

describe('re-checking a saved route', () => {
  it('says what THIS chart is missing, not what the old one was', async () => {
    const whole = await fetchChartArea(BOX, { fetcher: service((_, l) => (l === 'Shoreline_Construction_line' ? { features: [] } : undefined)).fetcher })
    const noJetties = await fetchChartArea(BOX, {
      fetcher: service((_, l) => (l === 'Shoreline_Construction_line' ? fail() : undefined)).fetcher,
    })
    const noWrecks = await fetchChartArea(BOX, {
      fetcher: service((_, l) =>
        l === 'Wreck_point' ? fail() : l === 'Shoreline_Construction_line' ? { features: [] } : undefined,
      ).fetcher,
    })
    const boat = { safeDepthM: 1.5, clearanceM: 30 }
    const plan = route(whole)
    expect(plan.chartGaps).toBeUndefined()
    const again = recheckPlan(plan, { ...boat, features: noJetties })!
    expect(again.chartGaps?.join(' ')).toMatch(/jetties and piers/)
    expect(again.warnings.join(' ')).toMatch(/jetties and piers/)
    const later = recheckPlan(again, { ...boat, features: noWrecks })!
    expect(later.warnings.join(' ')).toMatch(/wrecks/)
    expect(later.warnings.join(' ')).not.toMatch(/jetties/)
    const clean = recheckPlan(later, { ...boat, features: whole })!
    expect(clean.chartGaps).toBeUndefined()
    expect(clean.warnings.join(' ')).not.toMatch(/did not load/)
  })
})

describe('chartForBox', () => {
  it('brings a hole back for a box it lies in, and not for one it does not', async () => {
    const s = service((band, layer) =>
      band === 'harbour' && layer === 'Shoreline_Construction_line' ? fail() : undefined,
    )
    const a = await fetchChartArea(BOX, { fetcher: s.fetcher })
    const clean = { ...a, coverage: 'full' as const, unread: undefined }
    const inside = chartForBox(clean, a.regions, BOX)
    expect(inside.coverage).toBe('partial')
    expect(inside.unread).toEqual(['jetties and piers'])
    const elsewhere = chartForBox(a, a.regions, { minLat: 28, maxLat: 28.1, minLon: -94.72, maxLon: -94.68 })
    expect(elsewhere.coverage).toBe('full')
    // The same object back when nothing changes, so the chart index is reused.
    expect(chartForBox(inside, a.regions, BOX)).toBe(inside)
  })
})
