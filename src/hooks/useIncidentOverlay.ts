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
import { useNow } from '@/hooks/useNow'
import { useFormat } from '@/hooks/useFormat'
import { unitName, useIncidentShare } from '@/store/useIncidentShare'
import { useSos } from '@/store/useSos'
import { crewSos, type SosEvent } from '@/lib/sos'

const NONE: SosEvent[] = []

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
            // Still here after "I have seen it": that is when a crew sets off.
            sos: crewSos(events, messages, userId, minute * 60_000).flatMap((s) => {
              const u = units.find((x) => x.user_id === s.userId)
              const at = new Date(s.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              return s.position
                ? [{ id: s.key, lat: s.position.lat, lon: s.position.lon, accuracyM: s.position.accuracyM, label: `SOS, ${u ? unitName(u) : 'another crew'}, ${at}` }]
                : []
            }),
          })
        : null,
    [incidentId, assignments, areas, hazards, lkp, userId, unitId, minute, catchPoints, fmt, events, messages, units],
  )
}
