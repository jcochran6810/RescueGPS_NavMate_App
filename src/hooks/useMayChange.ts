import { mayChange } from '@/lib/mayChange'
import { useAuth } from '@/store/useAuth'
import { useTeams } from '@/store/useTeams'

/** `mayChange`, asked again when the sign-in or the team changes. */
export function useMayChange(): typeof mayChange {
  useAuth((s) => s.user?.id)
  useTeams((s) => s.teams)
  useTeams((s) => s.members)
  useTeams((s) => s.activeTeamId)
  return mayChange
}
