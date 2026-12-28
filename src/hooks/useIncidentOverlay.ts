import { useMemo } from 'react'
import { buildIncidentLayer, type MapIncidentLayer } from '@/lib/command'
import {
  useFieldIdentity,
  useIncidentAssignments,
  useIncidentCatchPoints,
  useIncidentHazards,
  useIncidentMessages,
  useIncidentSearchPicture,
} from '@/hooks/useIncidentFeeds'
import { useDriftRun } from '@/hooks/useDriftRun'
import { useNow } from '@/hooks/useNow'
import { useFormat } from '@/hooks/useFormat'
import { unitName, useIncidentShare } from '@/store/useIncidentShare'
import { useSos } from '@/store/useSos'
import { CLUE_LABEL } from '@/lib/otherCrews'
import type { CluePayload } from '@/lib/types'
import { useSarRecords } from '@/store/useSarRecords'
import { crewSos, type SosEvent } from '@/lib/sos'

const NONE: SosEvent[] = []
const clock = (t: string) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })

/**
 * The command picture for the maps: search segments (this crew's bright,
 * everyone else's dimmed) with the tracks that came with them, search areas, active hazards and the incident's
 * current LKP, and every crew whose SOS still stands. Null off an incident, so a map draws nothing extra.
 */
export function useIncidentOverlay(): MapIncidentLayer | null {
  const { incidentId, userId, unitId } = useFieldIdentity()
  const assignments = useIncidentAssignments(incidentId)
  const hazards = useIncidentHazards(incidentId)
  const fmt = useFormat()
  const { areas, lkp } = useIncidentSearchPicture(incidentId)
  const catchPoints = useIncidentCatchPoints(incidentId)
  const messages = useIncidentMessages(incidentId)
  const events = useSos((s) => (incidentId ? s.others[incidentId] : undefined)) ?? NONE
  const units = useIncidentShare((s) => s.units)
  const records = useSarRecords((s) => s.visible())
  const drift = useDriftRun(incidentId)
  // A minute's resolution is plenty to drop an expired hazard.
  const now = useNow(60_000)
  const minute = Math.floor(now.getTime() / 60_000)
  return useMemo(
    () =>
      incidentId
        ? buildIncidentLayer({
            assignments,
            areas,
            hazards,
            lkp,
            userId,
            unitId,
            nowMs: minute * 60_000,
            catchPoints,
            fmt,
            drift: (drift?.now?.areas ?? []).map((a) => ({
              id: `drift:${a.pct}`, ring: a.ring,
              label: `Drift ${a.pct}% at ${clock(new Date(drift!.now!.atMs).toISOString())}, run ${clock(new Date(drift!.run.runAtMs).toISOString())}${drift!.old ? ' · OLD, position changed since' : ''}`,
            })),
            // Every crew's, whatever team: where something was found is the first thing the next boat needs.
            clues: records
              .filter((r) => r.kind === 'clue' && r.incident_id === incidentId && !r.deleted_at)
              .map((r) => ({
                id: r.id, lat: r.lat, lon: r.lon,
                label: `${CLUE_LABEL[(r.payload as CluePayload).clue_type] ?? 'Clue'}, ${clock(r.recorded_at)}`,
              })),
            // Still here after "I have seen it": that is when a crew sets off.
            sos: crewSos(events, messages, userId, minute * 60_000).flatMap((s) => {
              const u = units.find((x) => x.user_id === s.userId)
              return s.position
                ? [{ id: s.key, lat: s.position.lat, lon: s.position.lon, accuracyM: s.position.accuracyM, label: `SOS, ${u ? unitName(u) : 'another crew'}, ${clock(s.at)}` }]
                : []
            }),
          })
        : null,
    [incidentId, assignments, areas, hazards, lkp, userId, unitId, minute, catchPoints, fmt, drift, events, messages, units, records],
  )
}
