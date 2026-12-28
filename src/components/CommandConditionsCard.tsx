import { useFormat } from '@/hooks/useFormat'
import { useNow } from '@/hooks/useNow'
import { Card, Label } from '@/components/ui'
import { commandConditions } from '@/lib/commandConditions'
import { compassPoint } from '@/lib/geo'
import { useCommandConditions } from '@/store/useCommandConditions'

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
const way = (d: number | null, word: string) => (d === null ? '' : ` ${word} ${compassPoint(d)} (${String(Math.round(d) % 360).padStart(3, '0')}°)`)

/** What command has for this search. Beside the crew's own readings, never mixed with them. */
export function CommandConditionsCard({ incidentId }: { incidentId: string | null }) {
  const nowMs = useNow(60_000).getTime()
  const fmt = useFormat()
  const rows = useCommandConditions((s) => (incidentId ? s.byIncident[incidentId] : undefined))
  if (!incidentId) return null
  const c = commandConditions(rows ?? [], nowMs)
  const lines: [string, string, number][] = []
  if (c?.wind)
    lines.push([
      'Wind',
      `${fmt.knots(c.wind.kts)}${c.wind.kts > 0 ? way(c.wind.fromDeg, 'from') : ''}${c.wind.gustKts !== null ? `, gusts ${fmt.knots(c.wind.gustKts)}` : ''}`,
      c.wind.atMs,
    ])
  if (c?.waves) lines.push(['Waves', `${c.waves.heightFt.toFixed(1)} ft${c.waves.periodS !== null ? `, every ${Math.round(c.waves.periodS)} s` : ''}`, c.waves.atMs])
  if (c?.current) lines.push(['Current', `${fmt.knots(c.current.kts)}${c.current.kts > 0 ? way(c.current.towardDeg, 'toward') : ''}`, c.current.atMs])
  if (c?.waterTemp) lines.push(['Water', fmt.temp(c.waterTemp.c), c.waterTemp.atMs])
  if (c?.visibility) lines.push(['Visibility', fmt.length(c.visibility.nm), c.visibility.atMs])
  return (
    <Card>
      <Label>Conditions from command</Label>
      {c === null ? (
        <p className="text-xs text-slate-400">
          {rows ? 'Command has recorded nothing for the last hours that this phone knows of.' : 'Not read from command yet. That needs a signal.'}
        </p>
      ) : (
        <>
          <ul className="tnum space-y-1 text-sm text-slate-100">
            {lines.map(([what, value, at]) => (
              <li key={what} className="flex items-baseline justify-between gap-2">
                <span>
                  <span className="text-slate-400">{what} </span>
                  {value}
                </span>
                <span className="shrink-0 text-xs text-slate-400">hour of {clock(at)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-400">
            {c.sources.length > 0 ? `${c.sources.join('; ')}. ` : ''}
            {c.typed ? 'Some of it was typed in at command. ' : ''}
            Your datum uses your own readings only. Weather warnings do not come through this app: keep a radio watch for them.
          </p>
        </>
      )}
    </Card>
  )
}
