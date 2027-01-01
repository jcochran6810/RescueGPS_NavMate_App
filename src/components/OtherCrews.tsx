import { useMemo } from 'react'
import { useFormat } from '@/hooks/useFormat'
import { Card, Label } from '@/components/ui'
import { WaypointPhoto } from '@/components/WaypointPhoto'
import { KIND_LABEL, otherCrewsRecords, readsAs } from '@/lib/otherCrews'
import type { CluePayload, SarKind, SarRecord } from '@/lib/types'
import { unitName, useIncidentShare } from '@/store/useIncidentShare'
import { useAuth } from '@/store/useAuth'
import { useIncidents } from '@/store/useIncidents'
import { useSarRecords } from '@/store/useSarRecords'
import { useTeams } from '@/store/useTeams'

/** A time today is a time; an older one has its day with it. */
function when(iso: string): string {
  const d = new Date(iso)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`
}

/** What crews of other teams recorded on this search. To read: it changes nothing of this crew's. */
export function OtherCrews({ kinds }: { kinds: SarKind[] }) {
  const teamId = useTeams((s) => s.activeTeamId)
  const incidentId = useIncidents((s) => s.activeIncident(teamId)?.id ?? null)
  const all = useSarRecords((s) => s.visible())
  const units = useIncidentShare((s) => s.units)
  const rows = useMemo(
    () => otherCrewsRecords(all, teamId, incidentId).filter((r) => kinds.includes(r.kind)),
    [all, teamId, incidentId, kinds],
  )
  const me = useAuth((s) => s.user?.id)
  const nameOf = (id: string) => {
    // Kept private, or for another of this crew's teams.
    if (id === me) return 'You, outside this team'
    const u = units.find((x) => x.user_id === id)
    return u ? unitName(u) : 'Another crew'
  }
  return <OtherCrewsList rows={rows} nameOf={nameOf} />
}

export function OtherCrewsList({ rows, nameOf }: { rows: SarRecord[]; nameOf: (userId: string) => string }) {
  const fmt = useFormat()
  if (rows.length === 0) return null
  return (
    <Card>
      <Label>From other crews on this search</Label>
      <p className="mb-2 text-xs text-slate-400">
        For you to read. Your last known position, datum and survival clock do not use these.
      </p>
      <ul className="space-y-2">
        {rows.map((r) => {
          const photo = r.kind === 'clue' ? (r.payload as CluePayload).photo_path : null
          return (
            <li key={r.id} className="rounded-xl border border-white/10 px-3 py-2 text-sm">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-semibold text-slate-100">{nameOf(r.user_id)}</span>
                <span className="shrink-0 text-xs text-slate-400">{when(r.recorded_at)}</span>
              </div>
              <p className="text-xs text-slate-200">
                {r.kind === 'clue' ? '' : `${KIND_LABEL[r.kind]}. `}
                {readsAs(r, fmt)}
              </p>
              {r.lat != null && r.lon != null && (
                <div className="tnum text-xs text-slate-400">{fmt.position({ lat: r.lat, lon: r.lon })}</div>
              )}
              {photo && (
                <div className="mt-1.5">
                  <WaypointPhoto path={photo} />
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
