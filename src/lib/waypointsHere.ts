import type { Incident, Waypoint } from '@/lib/types'

/**
 * The waypoints of the scope chosen at the top ("Private" or a team), and with
 * them what command put on the search this phone is on. Command saves those
 * under no team, so filtering by team hid every one of them.
 */
export function waypointsHere(all: Waypoint[], teamId: string | null, incidentId: string | null, me: string | null): Waypoint[] {
  return all.filter((w) =>
    w.team_id === null && w.user_id !== me
      ? incidentId !== null && w.incident_id === incidentId
      : w.team_id === teamId,
  )
}

/** Who saved it, for a line "Saved by …". Null: this person. */
export function savedBy(
  w: Pick<Waypoint, 'user_id' | 'team_id'>,
  who: {
    me: string | null
    /** Name of a teammate, or of a unit on this search. Null when it is neither. */
    nameOf: (userId: string) => string | null
    incident: Pick<Incident, 'current_ic_id' | 'created_by'> | null
  },
): string | null {
  if (w.user_id === who.me) return null
  if (w.team_id === null && who.incident && w.user_id === (who.incident.current_ic_id ?? who.incident.created_by)) return 'command'
  return who.nameOf(w.user_id) ?? (w.team_id === null ? 'someone on this search' : 'a teammate')
}
