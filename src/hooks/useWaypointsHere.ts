import { useMemo } from 'react'
import type { Waypoint } from '@/lib/types'
import { savedBy, waypointsHere } from '@/lib/waypointsHere'
import { useAuth } from '@/store/useAuth'
import { useIncidents } from '@/store/useIncidents'
import { unitName, useIncidentShare } from '@/store/useIncidentShare'
import { useTeams } from '@/store/useTeams'
import { useWaypoints } from '@/store/useWaypoints'

/** The waypoints every list, map and picker shows: one rule, so they never disagree. */
export function useWaypointsHere(): Waypoint[] {
  const all = useWaypoints((s) => s.visible())
  const teamId = useTeams((s) => s.activeTeamId)
  const incidentId = useIncidents((s) => s.activeIncident(teamId)?.id ?? null)
  const me = useAuth((s) => s.user?.id ?? null)
  return useMemo(() => waypointsHere(all, teamId, incidentId, me), [all, teamId, incidentId, me])
}

/** Says who saved a waypoint, or null for this person's own. */
export function useSavedBy(): (w: Waypoint) => string | null {
  const members = useTeams((s) => s.members)
  const teamId = useTeams((s) => s.activeTeamId)
  const incident = useIncidents((s) => s.activeIncident(teamId))
  const units = useIncidentShare((s) => s.units)
  const me = useAuth((s) => s.user?.id ?? null)
  return (w) =>
    savedBy(w, {
      me,
      incident,
      nameOf: (id) => {
        const p = members.find((m) => m.user_id === id)?.profile
        const unit = units.find((u) => u.user_id === id)
        return p?.call_sign || p?.full_name || (unit ? unitName(unit) : null)
      },
    })
}
