/**
 * Where command's drift run puts the person, hour by hour: an inner area that
 * holds half of the simulated drifters and an outer one that holds most.
 *
 * Command publishes them as `drift.areas` in `incident_shared_state`:
 *
 *   { run_id, run_at, lkp: { lat, lng, time }, hours: [{ at, areas: [{ pct, ring: [[lng, lat], ...] }] }] }
 *
 * This crew sees the hour nearest to now, and nothing outside the run: an hour
 * that was not worked out is not guessed from the one before it.
 */
import { haversineNM } from '@/lib/geo'
import type { LatLon } from '@/lib/command'

export const DRIFT_AREAS_KEY = 'drift.areas'

export interface DriftRun {
  runId: string
  runAtMs: number
  lkp: (LatLon & { timeMs: number | null }) | null
  hours: { atMs: number; areas: { pct: number; ring: LatLon[] }[] }[]
}

const HALF_HOUR_MS = 30 * 60_000
/** Further than this and command has moved the position, not rounded it. */
const MOVED_NM = 0.05

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const time = (v: unknown): number | null => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null)
const point = (lat: unknown, lon: unknown): LatLon | null => {
  const a = num(lat)
  const b = num(lon)
  return a !== null && b !== null && Math.abs(a) <= 90 && Math.abs(b) <= 180 ? { lat: a, lon: b } : null
}
type Loose = Record<string, unknown> | null | undefined
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/** Null when it is not a run this app can read. A ring with one bad corner is left out whole. */
export function readDriftRun(value: unknown): DriftRun | null {
  const v = value as Loose
  const runAtMs = time(v?.run_at)
  if (!v || runAtMs === null) return null
  const at = v.lkp as Loose
  const lkp = point(at?.lat, at?.lng)
  const hours = list(v.hours).flatMap((h) => {
    const atMs = time((h as Loose)?.at)
    if (atMs === null) return []
    const areas = list((h as Loose)?.areas).flatMap((a) => {
      const pct = num((a as Loose)?.pct)
      const ring = list((a as Loose)?.ring).map((c) => point(list(c)[1], list(c)[0]))
      return pct !== null && pct > 0 && pct <= 100 && ring.length >= 3 && !ring.includes(null) ? [{ pct, ring: ring as LatLon[] }] : []
    })
    return areas.length > 0 ? [{ atMs, areas }] : []
  })
  if (hours.length === 0) return null
  hours.sort((a, b) => a.atMs - b.atMs)
  return { runId: String(v.run_id ?? runAtMs), runAtMs, lkp: lkp && { ...lkp, timeMs: time(at?.time) }, hours }
}

/** The hour that stands for now: at most half an hour away. */
export function driftNow(run: DriftRun, nowMs: number): DriftRun['hours'][number] | null {
  let best: DriftRun['hours'][number] | null = null
  for (const h of run.hours) {
    if (Math.abs(h.atMs - nowMs) <= HALF_HOUR_MS && (!best || Math.abs(h.atMs - nowMs) < Math.abs(best.atMs - nowMs))) best = h
  }
  return best
}

/** Command has changed where or when the person was last seen since this run. */
export function driftIsOld(run: DriftRun, lkp: (LatLon & { time?: string | null }) | null): boolean {
  if (!run.lkp || !lkp) return false
  if (haversineNM(run.lkp.lat, run.lkp.lon, lkp.lat, lkp.lon) > MOVED_NM) return true
  const t = lkp.time ? Date.parse(lkp.time) : NaN
  return run.lkp.timeMs !== null && Number.isFinite(t) && Math.abs(t - run.lkp.timeMs) > 60_000
}
