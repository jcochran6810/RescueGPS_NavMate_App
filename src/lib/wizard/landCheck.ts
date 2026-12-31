/**
 * Does the chart draw land at this place? Only ever a question to the crew:
 * people do go in from a beach, a pier or a ramp. Read from the same charts,
 * through the same relay, as the plotter, so an area saved for offline
 * answers with no signal too. Anything else is null, and then nothing is said.
 */
import { defaultFetcher, ENC_BANDS, layersUrl, matchLayers, queryLayer, ringsOf, type Fetcher } from '@/lib/chart'
import type { ChartBounds } from '@/lib/chart'

/** The scales that know a shoreline well enough to ask about it, finest first. */
const BANDS = ENC_BANDS.filter((b) => ['harbour', 'approach', 'coastal'].includes(b.id))
const WATER = ['depth', 'dredged']
/** About 20 m round the point: enough for the service to find what covers it. */
const HALF_DEG = 0.0002

/** Even-odd over all the rings together, so a hole in a polygon is outside it. */
function covers(rings: number[][][], lat: number, lon: number): boolean {
  let inside = false
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i]
      const [xj, yj] = ring[j]
      if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
    }
  }
  return inside
}

async function ask(p: { lat: number; lon: number }, fetcher: Fetcher): Promise<boolean | null> {
  const box: ChartBounds = {
    minLat: p.lat - HALF_DEG, maxLat: p.lat + HALF_DEG, minLon: p.lon - HALF_DEG, maxLon: p.lon + HALF_DEG,
  }
  for (const band of BANDS) {
    const layers = matchLayers(await fetcher(layersUrl(band.service))).filter(
      (l) => l.geometry === 'polygon' && (l.role === 'land' || WATER.includes(l.role)),
    )
    const drawn = await Promise.all(
      layers.map(async (l) => {
        const { features, complete } = await queryLayer(band.service, l.id, box, fetcher)
        return { land: l.role === 'land', complete, here: features.some((f) => covers(ringsOf(f.geometry) as number[][][], p.lat, p.lon)) }
      }),
    )
    const [land, water] = [drawn.some((d) => d.land && d.here), drawn.some((d) => !d.land && d.here)]
    if (land !== water) return land
    // Part of this chart did not load: a coarser one must not answer for it.
    if (land || drawn.some((d) => !d.complete)) return null
  }
  return null
}

export async function landAt(p: { lat: number; lon: number }, fetcher: Fetcher = defaultFetcher, limitMs = 10_000): Promise<boolean | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), limitMs) })
  try {
    return await Promise.race([ask(p, fetcher), late])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
