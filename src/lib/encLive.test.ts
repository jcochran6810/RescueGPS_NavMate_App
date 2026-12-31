/**
 * The chart reader against what NOAA's service really published: the layer
 * lists of all six chart scales (2026-12-28), the bridges and cables of
 * Galveston Channel, and one port that has a berthing chart and nothing finer
 * than coastal besides.
 */
import { describe, expect, it } from 'vitest'
import ashtabula from './__fixtures__/enc-berthing-ashtabula.json'
import names from './__fixtures__/enc-layer-names.json'
import galveston from './__fixtures__/enc-overhead-galveston.json'
import { ENC_BANDS, fetchChartArea, fetchChartFeatures, matchLayers, type ChartBounds, type Fetcher } from './chart'

const bare = (name: string) => name.replace(/^[^.]+\./, '')
type BandId = Exclude<keyof typeof names, 'about'>
const EMPTY = { type: 'FeatureCollection', features: [] }

/** The published lists, and `data` for the layers it has. Counts what is asked of each band. */
function service(data: Record<string, unknown>) {
  const asked: string[] = []
  const fetcher: Fetcher = async (url) => {
    const band = /enc_(\w+)/.exec(url)![1] as BandId
    if (url.includes('/layers?')) {
      asked.push(`${band}:list`)
      return names[band]
    }
    const id = Number(/MapServer\/(\d+)\/query/.exec(url)![1])
    const name = names[band].layers.find((l) => l.id === id)!.name
    asked.push(`${band}:${bare(name)}`)
    return data[name] ?? EMPTY
  }
  return { asked, fetcher }
}
const of = (asked: string[], band: string) => asked.filter((a) => a.startsWith(`${band}:`)).map((a) => a.split(':')[1])

describe('the names NOAA publishes', () => {
  it('asks for every chart scale NOAA has', () => {
    expect(ENC_BANDS.map((b) => b.id)).toEqual(['berthing', 'harbour', 'approach', 'coastal', 'general', 'overview'])
  })

  // Written out from the lists by eye, not taken from the matcher.
  const WANTED: [string, string][] = [
    ['Depth_Area', 'depth'],
    ['Dredged_Area', 'dredged'],
    ['Fairway', 'fairway'],
    ['Land_Area', 'land'],
    ['Shoreline_Construction_line', 'shoreline'],
    ['Wreck_point', 'wreck'],
    ['Obstruction_point', 'obstruction'],
    ['Underwater_Awash_Rock_point', 'rock'],
    ['Pile_point', 'pile'],
    ['Pylon_Bridge_Support_point', 'pylon'],
    ['Pylon_Bridge_Support_area', 'pylon'],
    ['Bridge_line', 'bridge'],
    ['Bridge_area', 'bridge'],
    ['Cable_Overhead_line', 'overhead'],
    ['Pipeline_Overhead_line', 'overhead'],
  ]
  it.each(['berthing', 'harbour', 'approach', 'coastal', 'general', 'overview'] as const)('%s: reads each layer the scale has', (band) => {
    const read = new Map(matchLayers(names[band]).map((l) => [bare(l.name), l.role as string]))
    const published = new Set(names[band].layers.map((l) => bare(l.name)))
    const found = WANTED.filter(([name]) => published.has(name))
    for (const [name, role] of found) expect([name, read.get(name)]).toEqual([name, role])
    // The two smallest scales have no overhead cables at all; the rest do.
    expect(published.has('Cable_Overhead_line')).toBe(band !== 'general' && band !== 'overview')
    expect(found.length).toBeGreaterThanOrEqual(5)
  })
})

describe('Galveston Channel, as published', () => {
  const box: ChartBounds = { minLat: 29.27, minLon: -94.92, maxLat: 29.4, maxLon: -94.7 }
  it('reads 14 bridges and 22 cables and pipes, and makes up no height', async () => {
    const f = await fetchChartFeatures(box, { band: ENC_BANDS.find((b) => b.id === 'harbour')!, fetcher: service(galveston).fetcher })
    const spans = f.overhead!
    expect(spans.filter((s) => s.kind === 'bridge')).toHaveLength(14)
    expect(spans.filter((s) => s.kind === 'cable')).toHaveLength(22)
    // The two that lift: VERCCL and VERCOP in the file.
    const lift = spans.filter((s) => s.opens && s.openM !== null)
    expect(lift.map((s) => [s.clearanceM, s.openM])).toEqual([[3.9, 22.8], [2.4, 19.8]])
    // The five overhead pipelines carry no height in the file.
    expect(galveston['Harbor.Pipeline_Overhead_line'].features.map((p) => p.properties.VERCLR ?? null)).toEqual([null, null, null, null, null])
    expect(spans.filter((s) => s.clearanceM === null).length).toBeGreaterThanOrEqual(5)
  })

  it('costs three more requests, not thirty-six, where there is no berthing chart', async () => {
    const s = service(galveston)
    await fetchChartArea(box, { fetcher: s.fetcher })
    expect(of(s.asked, 'berthing').sort()).toEqual(['Depth_Area', 'Dredged_Area', 'list'])
    expect(of(s.asked, 'harbour').length).toBeGreaterThan(30)
  })
})

describe('Ashtabula, Ohio: only a berthing chart', () => {
  const box: ChartBounds = { minLat: 41.885, minLon: -80.815, maxLat: 41.93, maxLon: -80.77 }
  it('has depths, and the bascule bridge at 3.3 m', async () => {
    const f = await fetchChartArea(box, { fetcher: service(ashtabula).fetcher })
    expect(f.coverage).toBe('full')
    expect(f.bands).toEqual(['berthing'])
    expect(f.depthAreas).toHaveLength(6)
    const bridges = f.overhead!.filter((s) => s.kind === 'bridge')
    expect(bridges).toHaveLength(3)
    expect(bridges.filter((s) => s.clearanceM !== null).map((s) => [s.clearanceM!.toFixed(1), s.opens])).toEqual([['3.3', true]])
  })

  it('has them at the end of a long passage too, and says when they did not load', async () => {
    // Most of Lake Erie: over 100 NM, too long to ask about whole.
    const long: ChartBounds = { minLat: 41.4, minLon: -82, maxLat: 43, maxLon: -79 }
    const end = [{ lat: 41.9, lon: -80.797 }]
    const f = await fetchChartArea(long, { fetcher: service(ashtabula).fetcher, detailAround: end })
    expect(f.regions[0].bands).not.toContain('berthing')
    expect(f.regions[1].bands).toContain('berthing')
    expect(f.depthAreas).toHaveLength(6)

    const s = service({ ...ashtabula })
    const down: Fetcher = async (url) => {
      if (url.includes('enc_berthing')) throw new Error('no signal')
      return s.fetcher(url)
    }
    await expect(fetchChartArea(box, { fetcher: down })).rejects.toThrow(/berthing/)
  })
})
