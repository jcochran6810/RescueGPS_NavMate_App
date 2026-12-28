import { teamChangeQuestion } from '@/lib/incident'
import type { Incident, Team } from '@/lib/types'
import { useIncidents } from '@/store/useIncidents'
import { useTeams } from '@/store/useTeams'
import { toast } from '@/store/useToast'

const PRIVATE = 'your private list'

/** The search this phone would go off if the team were changed to this one; null when it stays on it. */
export function searchLostWith(teamId: string | null): Incident | null {
  const { activeIncident } = useIncidents.getState()
  const from = activeIncident(useTeams.getState().activeTeamId)
  return from && activeIncident(teamId)?.id !== from.id ? from : null
}

/**
 * The team at the top, changed by the crew. It decides which search a
 * teammate's phone is on, so on a search it is asked first: one touch on the
 * list used to take the boat off command's map without a word. False when they
 * said no. `teamName`: for a team this phone has only just joined.
 */
export function changeTeam(teamId: string | null, teamName?: string): boolean {
  const { activeTeamId, teams, setActiveTeam } = useTeams.getState()
  if (teamId === activeTeamId) return true
  const { activeIncident } = useIncidents.getState()
  const nameOf = (id: string | null) => (id ? (teams.find((t) => t.id === id)?.name ?? teamName ?? 'the other team') : PRIVATE)
  const from = activeIncident(activeTeamId)
  const to = activeIncident(teamId)
  const question = teamChangeQuestion({ from, to, fromTeam: nameOf(activeTeamId), toTeam: nameOf(teamId) })
  if (question && !window.confirm(question)) return false
  setActiveTeam(teamId)
  if (from && to?.id !== from.id) {
    const back = activeTeamId ? nameOf(activeTeamId) : '"Private, only me"'
    toast(`You are off ${from.incident_number}${to ? ` and on ${to.incident_number}` : ''}. To go back, choose ${back} at the top.`)
  } else {
    toast(teamId ? `Working with ${nameOf(teamId)}` : 'Private: what you record is for you only')
  }
  return true
}

/** After creating or joining a team: work with it, unless that would take the crew off a search they want to stay on. */
export function startWith(team: Team, done: string): void {
  const lost = searchLostWith(team.id)
  if (!changeTeam(team.id, team.name)) toast(`${done}. Choose ${team.name} at the top when you want to work with it.`, 'success')
  // Off a search: that is the news, and `changeTeam` has said it.
  else if (!lost) toast(done, 'success')
}
