/**
 * A drift marker one boat drops and another picks up.
 *
 * Only the crew that recorded it may change its row, so the other crew's
 * reading or pick-up is a row of its own: everything about the marker again,
 * with `of` naming the first row. Complete, because command makes its drift
 * data from one row. Read back, it is one marker.
 */
import { describeDriftLeg, driftLegIsMeaningful, observedDrift } from '@/lib/sar'
import type { DriftMarkerPayload, DriftSample, SarRecord } from '@/lib/types'

const payloadOf = (r: SarRecord) => r.payload as DriftMarkerPayload
const rootOf = (r: SarRecord) => payloadOf(r).of ?? r.id
const at = (iso: string) => new Date(iso).getTime()

function groups(rows: SarRecord[]): Map<string, SarRecord[]> {
  const byMarker = new Map<string, SarRecord[]>()
  for (const r of rows) byMarker.set(rootOf(r), [...(byMarker.get(rootOf(r)) ?? []), r])
  return byMarker
}

/** One entry per marker, with every crew's readings and the pick-up. */
export function currentMarkers(rows: SarRecord[]): SarRecord[] {
  return [...groups(rows).values()].map((g) => {
    if (g.length === 1) return g[0]
    const first = g.find((r) => !payloadOf(r).of) ?? g[0]
    // It leaves the water once: the first pick-up counts.
    const picked = g
      .filter((r) => payloadOf(r).retrieve)
      .sort((a, b) => at(payloadOf(a).retrieve!.time) - at(payloadOf(b).retrieve!.time))[0]
    const samples = new Map<string, DriftSample>()
    for (const r of g) for (const s of payloadOf(r).samples ?? []) samples.set(s.time, s)
    return {
      ...first,
      payload: {
        ...payloadOf(picked ?? first),
        samples: [...samples.values()].sort((a, b) => at(a.time) - at(b.time)),
      },
    }
  })
}

/** Where this crew writes about the marker: a row it may change, or a new one. */
export function ownMarkerRow(
  rows: SarRecord[],
  marker: SarRecord,
  mayChange: (r: SarRecord) => boolean,
): SarRecord | null {
  return groups(rows).get(rootOf(marker))?.find(mayChange) ?? null
}

/** A drift that can be used as the current, and which part of the marker's time it is over. */
export interface MarkerReading {
  setDeg: number
  driftKts: number
  hours: number
  /** The whole time in the water, or the last reading taken in it. */
  over: 'whole' | 'last'
  /** Where it was read, when that is not the pick-up. */
  at?: DriftSample
}

/** Why a leg says nothing, for a marker already out of the water; null when it does. */
function whyNot(distanceNM: number, driftKts: number, accuracyM: number | null): string | null {
  if (!Number.isFinite(distanceNM) || !Number.isFinite(driftKts)) return 'No drift could be worked out from it.'
  if (describeDriftLeg(distanceNM, driftKts, accuracyM).ok) return null
  return driftLegIsMeaningful(distanceNM, accuracyM)
    ? `It works out at ${driftKts.toFixed(1)} kn, faster than any current runs, so one of the two positions is wrong.`
    : `It had not moved further than the position is accurate (±${Math.round(accuracyM ?? 10)} m).`
}

/** The worse of the two fixes a leg runs between. */
function worst(...accuracies: (number | null | undefined)[]): number | null {
  const known = accuracies.filter((a): a is number => a != null && Number.isFinite(a))
  return known.length > 0 ? Math.max(...known) : null
}

/**
 * The marker picked up at this fix. Where and when is always kept; a drift
 * only when the leg can be believed, by the rule "Record drift here" has: it
 * is offered as the current for the search, so one invented from noise or
 * from a jumped fix moves the datum. Null when the fix is not after the drop.
 */
export function pickedUp(
  p: DriftMarkerPayload,
  fix: { lat: number; lon: number; accuracy: number | null; timestamp: number },
): DriftMarkerPayload | null {
  const obs = observedDrift({ lat: p.deploy.lat, lon: p.deploy.lon, time: at(p.deploy.time) }, {
    lat: fix.lat,
    lon: fix.lon,
    time: fix.timestamp,
  })
  if (!obs) return null
  const believed = whyNot(obs.distanceNM, obs.driftKts, worst(p.deploy.accuracy_m, fix.accuracy)) === null
  return {
    ...p,
    retrieve: { lat: fix.lat, lon: fix.lon, time: new Date(fix.timestamp).toISOString(), accuracy_m: fix.accuracy },
    ...(believed
      ? { set_deg: obs.setDeg, drift_kts: obs.driftKts, distance_nm: obs.distanceNM, hours: obs.hours }
      : {}),
  }
}

/**
 * What a marker that was picked up says about the water.
 *
 * The drift stored with it is judged again here, so one recorded before the
 * pick-up was checked is not used either. When the whole time says nothing,
 * `why` says so and the last reading taken in the water stands in.
 */
export function markerDrift(p: DriftMarkerPayload): { reading: MarkerReading | null; why: string | null } {
  if (!p.retrieve) return { reading: null, why: null }
  const obs = observedDrift(
    { lat: p.deploy.lat, lon: p.deploy.lon, time: at(p.deploy.time) },
    { lat: p.retrieve.lat, lon: p.retrieve.lon, time: at(p.retrieve.time) },
  )
  const distanceNM = p.distance_nm ?? obs?.distanceNM ?? Number.NaN
  const driftKts = p.drift_kts ?? obs?.driftKts ?? Number.NaN
  const why = whyNot(distanceNM, driftKts, worst(p.deploy.accuracy_m, p.retrieve.accuracy_m))
  if (why === null && p.set_deg != null && p.drift_kts != null) {
    return {
      reading: { setDeg: p.set_deg, driftKts: p.drift_kts, hours: p.hours ?? obs?.hours ?? 0, over: 'whole' },
      why: null,
    }
  }
  const last = p.samples?.at(-1)
  return {
    reading: last
      ? { setDeg: last.set_deg, driftKts: last.drift_kts, hours: last.hours, over: 'last', at: last }
      : null,
    why: why ?? 'No drift could be worked out from it.',
  }
}
