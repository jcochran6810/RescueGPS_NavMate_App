/**
 * A drift marker one boat drops and another picks up.
 *
 * Only the crew that recorded it may change its row, so the other crew's
 * reading or pick-up is a row of its own: everything about the marker again,
 * with `of` naming the first row. Complete, because command makes its drift
 * data from one row. Read back, it is one marker.
 */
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
