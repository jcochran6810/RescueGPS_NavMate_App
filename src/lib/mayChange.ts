import { useAuth } from '@/store/useAuth'
import { useTeams } from '@/store/useTeams'

/**
 * False only when this phone knows the server will refuse the change: a
 * record, waypoint or boat of somebody else, by a crew member who is not an
 * admin of its team. When the role is not known (the team list is not kept
 * through a restart out of signal) the answer is yes, and the server decides.
 */
export function mayChange(row: { user_id: string; team_id: string | null }): boolean {
  const me = useAuth.getState().user?.id
  if (!me || row.user_id === me) return true
  if (!row.team_id) return false
  const { teams, activeTeamId, myRole } = useTeams.getState()
  if (teams.length === 0) return true
  if (!teams.some((t) => t.id === row.team_id)) return false
  return row.team_id !== activeTeamId || myRole(me) !== 'member'
}
