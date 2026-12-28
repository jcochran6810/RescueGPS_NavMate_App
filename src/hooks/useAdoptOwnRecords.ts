import { useEffect, useRef } from 'react'
import { adoptOwn } from '@/lib/adopt'
import { useIncidents } from '@/store/useIncidents'
import { useSarRecords } from '@/store/useSarRecords'
import { useTeams } from '@/store/useTeams'

/** A teammate opened the team's search: what this crew had logged goes on it. */
export function useAdoptOwnRecords(): void {
  const activeTeamId = useTeams((s) => s.activeTeamId)
  const incident = useIncidents((s) => s.activeIncident(activeTeamId))
  const records = useSarRecords((s) => s.visible())
  const busy = useRef(false)
  useEffect(() => {
    if (!incident?.team_id || incident.team_id !== activeTeamId || busy.current) return
    busy.current = true
    void adoptOwn(incident).finally(() => {
      busy.current = false
    })
  }, [incident, activeTeamId, records])
}
