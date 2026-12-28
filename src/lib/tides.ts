/**
 * Tide predictions from NOAA CO-OPS, for the station nearest a position.
 *
 * Two calls sit behind this: a one-off download of the tide-prediction station
 * list, which is near-static and gets cached so nearest-station lookups work
 * with no signal afterwards, and a per-station request for high and low water
 * predictions.
 *
 * Everything is requested in GMT and converted for display. The API will
 * happily return station-local times with no offset attached, which is fine
 * until the crew's phone is in a different zone from the station — a two-hour
 * error in a tide time is the kind of thing that strands a boat.
 *
 * Coverage is US waters and territories only; that is the whole extent of the
 * service, and `nearestStations` returning something 800 NM away is a real
 * answer to "nothing near me", not a bug.
 */

import { haversineNM, bearingDeg as bearingTo } from './geo'

const MDAPI = 'https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations.json'
const DATAGETTER = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter'

export interface TideStation {
  id: string
  name: string
  /** Two-letter state or territory code, blank when the feed omits it. */
  state: string
  lat: number
  lon: number
}

export interface TideStationDistance extends TideStation {
  distanceNM: number
  bearingDeg: number
}

export interface TideExtreme {
  at: Date
  /** Height above the datum, in feet. */
  heightFt: number
  type: 'H' | 'L'
}

export type TideTrend = 'rising' | 'falling' | 'unknown'

export interface TideNow {
  trend: TideTrend
  /** The extreme just passed, if it is within the predictions we hold. */
  previous: TideExtreme | null
  next: TideExtreme | null
  nextHigh: TideExtreme | null
  nextLow: TideExtreme | null
}

/* -------------------------------------------------------------------------
 * Parsing
 * ---------------------------------------------------------------------- */

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value)
    return Number.isFinite(n) ? n : null
  }
  return null
}

/**
 * Read the station list.
 *
 * The feed names longitude `lng`; older and neighbouring CO-OPS endpoints use
 * `lon`. Both are accepted rather than silently producing a station on the
 * prime meridian. A station missing either coordinate is dropped — a tide
 * station at a wrong position would be picked as "nearest" from anywhere.
 */
export function parseStationList(payload: unknown): TideStation[] {
  const stations = (payload as { stations?: unknown })?.stations
  if (!Array.isArray(stations)) {
    throw new Error('Unexpected station list from NOAA')
  }

  const out: TideStation[] = []
  for (const raw of stations) {
    if (!raw || typeof raw !== 'object') continue
    const s = raw as Record<string, unknown>
    const lat = finiteNumber(s.lat)
    const lon = finiteNumber(s.lng ?? s.lon ?? s.longitude)
    const id = typeof s.id === 'string' ? s.id : String(s.id ?? '')
    if (lat === null || lon === null || !id) continue
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue

    out.push({
      id,
      name: typeof s.name === 'string' ? s.name : id,
      state: typeof s.state === 'string' ? s.state : '',
      lat,
      lon,
    })
  }

  if (out.length === 0) throw new Error('NOAA returned no usable tide stations')
  return out
}

/**
 * A CO-OPS timestamp, `YYYY-MM-DD HH:MM`, read as GMT.
 *
 * The string carries no offset, so this only holds because every request this
 * module makes sets `time_zone=gmt`.
 */
export function parseNoaaTime(text: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(text.trim())
  if (!m) return null
  const at = new Date(
    Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]),
  )
  return Number.isNaN(at.getTime()) ? null : at
}

/** Read a high/low prediction response, oldest first. */
export function parsePredictions(payload: unknown): TideExtreme[] {
  const body = payload as {
    error?: { message?: string }
    predictions?: unknown
  }
  if (body?.error) {
    throw new Error(body.error.message?.trim() || 'NOAA rejected the request')
  }
  if (!Array.isArray(body?.predictions)) {
    throw new Error('Unexpected tide predictions from NOAA')
  }

  const out: TideExtreme[] = []
  for (const raw of body.predictions) {
    if (!raw || typeof raw !== 'object') continue
    const p = raw as Record<string, unknown>
    const at = typeof p.t === 'string' ? parseNoaaTime(p.t) : null
    const heightFt = finiteNumber(p.v)
    const type = p.type === 'H' || p.type === 'L' ? p.type : null
    if (!at || heightFt === null || !type) continue
    out.push({ at, heightFt, type })
  }

  return out.sort((a, b) => a.at.getTime() - b.at.getTime())
}

/* -------------------------------------------------------------------------
 * Selection
 * ---------------------------------------------------------------------- */

/** The `limit` closest stations to a position, nearest first. */
export function nearestStations(
  lat: number,
  lon: number,
  stations: TideStation[],
  limit = 5,
): TideStationDistance[] {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return []
  return stations
    .map((s) => ({
      ...s,
      distanceNM: haversineNM(lat, lon, s.lat, s.lon),
      bearingDeg: bearingTo(lat, lon, s.lat, s.lon),
    }))
    .sort((a, b) => a.distanceNM - b.distanceNM)
    .slice(0, Math.max(0, limit))
}

/**
 * How far off a tide station may be and still be read for a place, NM.
 *
 * Our own limit, not NOAA's: past it the height is another water's. Even
 * inside it a station up a bay is not the tide on the open side, so a screen
 * that shows one says which station it is and how far off.
 */
export const TIDE_STATION_MAX_NM = 25

/** Whether every one of these places is near enough to the station to have its tide. */
export function stationReaches(
  station: { lat: number; lon: number },
  places: ({ lat: number; lon: number } | undefined)[],
): boolean {
  return places.every((p) => p != null && haversineNM(p.lat, p.lon, station.lat, station.lon) <= TIDE_STATION_MAX_NM)
}

/** A downloaded table and the station it belongs to. */
export interface TideTable {
  stationId: string
  extremes: TideExtreme[]
  fetchedAt: number
}

/**
 * The tide at a place that is not where the boat is.
 *
 * Only ever the table of the station nearest that place: a table pinned or
 * loaded for somewhere else, or kept from the last destination because the
 * download failed, is not the tide there however recent it is.
 *
 * - `ok`: the table, its station and how far off that is.
 * - `far`: the nearest station is further than `TIDE_STATION_MAX_NM`.
 * - `missing`: that station's table is not on the phone, or has run out.
 * - `unknown`: the station list has never been downloaded.
 */
export type TideAtPlace =
  | { state: 'ok'; station: TideStationDistance; extremes: TideExtreme[] }
  | { state: 'far' | 'missing'; station: TideStationDistance }
  | { state: 'unknown' }

export function tideAtPlace(
  place: { lat: number; lon: number },
  stations: TideStation[],
  tables: (TideTable | null)[],
  now: Date,
): TideAtPlace {
  const [station] = nearestStations(place.lat, place.lon, stations, 1)
  if (!station) return { state: 'unknown' }
  if (station.distanceNM > TIDE_STATION_MAX_NM) return { state: 'far', station }
  const table = tables
    .filter((t): t is TideTable => t?.stationId === station.id && tideNow(now, t.extremes).next !== null)
    .sort((a, b) => b.fetchedAt - a.fetchedAt)[0]
  return table ? { state: 'ok', station, extremes: table.extremes } : { state: 'missing', station }
}

/**
 * Where the tide is now, from the surrounding predictions.
 *
 * The trend comes from the bracketing extremes rather than from a water-level
 * reading: predictions cover every station, observations do not, and a crew
 * asking "is it coming in" wants the next hour, not the last six minutes.
 */
export function tideNow(now: Date, extremes: TideExtreme[]): TideNow {
  const t = now.getTime()
  const sorted = [...extremes].sort((a, b) => a.at.getTime() - b.at.getTime())

  const future = sorted.filter((e) => e.at.getTime() > t)
  const past = sorted.filter((e) => e.at.getTime() <= t)
  const previous = past.length ? past[past.length - 1] : null
  const next = future.length ? future[0] : null

  // Heading for a high means the water is rising. With nothing ahead of us,
  // the last extreme still settles it; with nothing at all, say so.
  const trend: TideTrend = next
    ? next.type === 'H'
      ? 'rising'
      : 'falling'
    : previous
      ? previous.type === 'H'
        ? 'falling'
        : 'rising'
      : 'unknown'

  return {
    trend,
    previous,
    next,
    nextHigh: future.find((e) => e.type === 'H') ?? null,
    nextLow: future.find((e) => e.type === 'L') ?? null,
  }
}

/**
 * How much water there is over chart datum right now, in feet.
 *
 * NOAA publishes the extremes, not a curve, so the level between them is
 * interpolated the way a tide table is read: a half-cosine from one extreme to
 * the next, which is the standard approximation for a semidiurnal tide and is
 * what the rule of twelfths is a rounded version of. Exact at both ends and
 * within a few inches in between on a regular coast.
 *
 * **Null unless it is bracketed by a real extreme on each side.** Off the end
 * of the predictions the curve would be extrapolation, and a made-up number
 * here is under the boat rather than on a table — the whole point of this
 * figure is that a crew adds it to a charted depth.
 *
 * This never touches routing. `routing.ts` plans at chart datum on purpose,
 * because a shortcut that depends on the tide being in is a grounding waiting
 * for a delay or a northerly. This is for the screen: the depth under the boat
 * now, clearly labelled as a prediction.
 */
export function tideHeightNow(
  now: Date,
  extremes: TideExtreme[],
): number | null {
  const t = now.getTime()
  const sorted = [...extremes].sort((a, b) => a.at.getTime() - b.at.getTime())
  let before: TideExtreme | null = null
  let after: TideExtreme | null = null
  for (const e of sorted) {
    if (e.at.getTime() <= t) before = e
    else {
      after = e
      break
    }
  }
  if (!before || !after) return null

  const span = after.at.getTime() - before.at.getTime()
  if (span <= 0) return before.heightFt
  const phase = (t - before.at.getTime()) / span
  const mid = (before.heightFt + after.heightFt) / 2
  const half = (before.heightFt - after.heightFt) / 2
  return mid + half * Math.cos(Math.PI * phase)
}

/* -------------------------------------------------------------------------
 * Fetching
 * ---------------------------------------------------------------------- */

const REQUEST_TIMEOUT_MS = 15_000

async function getJSON(url: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<unknown> {
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: abort.signal })
    if (!res.ok) throw new Error(`NOAA returned ${res.status}`)
    return await res.json()
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('NOAA timed out')
    }
    throw err instanceof Error ? err : new Error('NOAA request failed')
  } finally {
    clearTimeout(timer)
  }
}

/** Every station that publishes tide predictions. Roughly 3,000 entries. */
export async function fetchStations(): Promise<TideStation[]> {
  const url = `${MDAPI}?type=tidepredictions&units=english`
  return parseStationList(await getJSON(url, 30_000))
}

/** `YYYYMMDD` for an instant, in GMT. */
function gmtDate(at: Date): string {
  return at.toISOString().slice(0, 10).replace(/-/g, '')
}

/**
 * High and low water for a station, covering yesterday through two days out.
 *
 * Yesterday is included so the tide just past is known even at 00:30 local,
 * which is what makes the rising/falling call reliable rather than a guess.
 */
export async function fetchPredictions(
  stationId: string,
  now = new Date(),
): Promise<TideExtreme[]> {
  const begin = new Date(now.getTime() - 24 * 3_600_000)
  const end = new Date(now.getTime() + 48 * 3_600_000)

  const params = new URLSearchParams({
    station: stationId,
    product: 'predictions',
    interval: 'hilo',
    datum: 'MLLW',
    units: 'english',
    time_zone: 'gmt',
    format: 'json',
    application: 'RescueGPS-NavMate',
    begin_date: gmtDate(begin),
    end_date: gmtDate(end),
  })

  return parsePredictions(await getJSON(`${DATAGETTER}?${params}`))
}

/* -------------------------------------------------------------------------
 * Formatting
 * ---------------------------------------------------------------------- */

export function formatTideHeight(ft: number): string {
  if (!Number.isFinite(ft)) return '—'
  return `${ft >= 0 ? '' : '−'}${Math.abs(ft).toFixed(1)} ft`
}

export function formatTideClock(at: Date | null): string {
  if (!at) return '—'
  return at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}
