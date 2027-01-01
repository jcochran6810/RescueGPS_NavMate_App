import { useCommandDrift } from '@/store/useCommandDrift'
import { useIncidentSearchPicture } from '@/hooks/useIncidentFeeds'
import { runAreasFor } from '@/lib/command'
import { useDriftRun } from '@/hooks/useDriftRun'
import { Card, Label } from '@/components/ui'

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
const day = (ms: number) => new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short' })

/** What the drift areas on the map are, and whether they still hold. */
export function DriftRunCard({ incidentId }: { incidentId: string | null }) {
  const drift = useDriftRun(incidentId)
  const { areas } = useIncidentSearchPicture(incidentId)
  const sentFor = runAreasFor(areas)
  const asked = useCommandDrift((s) => incidentId !== null && incidentId in s.byIncident)
  if (!incidentId) return null
  if (!drift && sentFor) {
    return (
      <Card>
        <Label>Areas from command</Label>
        <p className="text-sm text-slate-100">Command has sent you where to search first, worked out for {sentFor}.</p>
        <p className="mt-1 text-xs text-slate-300">
          On the Chart: "Search first" in full yellow, the wide area around it with a broken line. What you work out below is your own worksheet.
        </p>
      </Card>
    )
  }
  if (!drift) {
    return (
      <Card>
        <Label>Drift areas from command</Label>
        <p className="text-xs text-slate-400">
          {asked ? 'Command has sent none for this search yet.' : 'Not read from command yet. That needs a signal.'} Yours below are your own
          worksheet.
        </p>
      </Card>
    )
  }
  const { run, now, old } = drift
  const [first, last] = [run.hours[0].atMs, run.hours[run.hours.length - 1].atMs]
  return (
    <Card>
      <Label>Drift areas from command</Label>
      <p className="tnum text-sm text-slate-100">
        Drift run {day(run.runAtMs)}, {clock(run.runAtMs)}
      </p>
      {old && (
        <p role="status" className="mt-2 rounded-xl bg-amber-500/10 px-3 py-2 text-sm font-semibold text-amber-200">
          Out of date: the last known position has been changed since this run. Ask command for a new one.
        </p>
      )}
      {now ? (
        <p className="mt-1 text-xs text-slate-300">
          On the map for {clock(now.atMs)}:{' '}
          {now.areas.map((a) => `the ${a.pct}% area holds ${a.pct} of every 100 simulated drifters`).join(', ')}. The person can be outside them.
        </p>
      ) : (
        <p role="status" className="mt-1 text-xs text-amber-200">
          It covers {day(first)}, {clock(first)} to {day(last)}, {clock(last)}, not now. Nothing is drawn.
        </p>
      )}
    </Card>
  )
}
