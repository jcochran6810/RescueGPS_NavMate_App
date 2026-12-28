import { ChevronRight } from 'lucide-react'
import { SteerCard } from '@/components/SteerCard'
import { Button, Card, Label } from '@/components/ui'
import { useFormat } from '@/hooks/useFormat'
import { useLiveFix } from '@/hooks/useLiveFix'
import { useSteeringOwnPattern } from '@/hooks/useOwnPattern'
import { bearingDeg, formatBearing, haversineNM } from '@/lib/geo'
import { PATTERN_NAMES, type LatLon } from '@/lib/search'
import { goTo, useSection } from '@/store/useSection'
import { movedTooFarNM, useSearchPlan } from '@/store/useSearchPlan'
import { useTracker } from '@/store/useTracker'

/**
 * The pattern being steered, first on the page. It is the one that was there
 * when the crew pressed Steer: it stays where it is and keeps its place, and
 * only the crew lays it again.
 */
export function PatternSteerCard({
  centreNow,
  onReplan,
}: {
  /** Where the middle of the search would be now. Null: not known. */
  centreNow: LatLon | null
  /** Lay the same pattern around `centreNow`. Null: it cannot be laid now. */
  onReplan: (() => void) | null
}) {
  const fmt = useFormat()
  const run = useSearchPlan((s) => s.run)
  const fix = useTracker((s) => s.fix)
  if (!run) return null
  const { setTarget, keep } = useSearchPlan.getState()
  const moved = centreNow ? haversineNM(run.centre.lat, run.centre.lon, centreNow.lat, centreNow.lon) : 0
  const since = centreNow && run.keptAt ? haversineNM(run.keptAt.lat, run.keptAt.lon, centreNow.lat, centreNow.lon) : moved
  const ask = since > movedTooFarNM(run)
  const started = new Date(run.startedMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

  return (
    <>
      <SteerCard
        plan={run.plan}
        targetIdx={run.target}
        setTargetIdx={setTarget}
        fix={fix}
        lastLabel="Last point. The pattern is complete when you arrive."
      />
      {ask && (
        <Card>
          <div role="alert" className="text-sm text-amber-100">
            <p className="font-semibold">
              The datum is now {fmt.length(moved)} from the middle of this pattern.
            </p>
            <p className="mt-1 text-xs text-amber-200">
              The person is drifting and the pattern is not. Lay it again around
              the new datum, or keep it and finish it here.
            </p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <Button onClick={() => centreNow && keep(centreNow)}>Keep it</Button>
              <Button variant="primary" disabled={!onReplan} onClick={() => onReplan?.()}>
                Lay it again
              </Button>
            </div>
            {!onReplan && <p className="mt-1 text-xs">Say how far out to search, below, to lay it again.</p>}
          </div>
        </Card>
      )}
      <Card>
        <Label>{PATTERN_NAMES[run.plan.code]}</Label>
        <p className="text-xs text-slate-300">
          Around {run.centreLabel}, laid at {started}. {run.covers}
        </p>
        <Button className="mt-2 w-full" onClick={() => setTarget(null)}>
          Stop steering
        </Button>
      </Card>
    </>
  )
}

/** The same steering in one line, on the other screens. */
export function PatternSteerBanner() {
  const fmt = useFormat()
  const tab = useSection((s) => s.tab)
  const steering = useSteeringOwnPattern()
  const run = useSearchPlan((s) => s.run)
  const { fix, lost } = useLiveFix()
  if (!run || !steering || tab === 'search') return null
  const to = run.plan.points[run.target]
  return (
    <button
      type="button"
      onClick={() => goTo('search')}
      className="mx-auto mt-1.5 mb-3 flex min-h-11 w-[calc(100%-1.5rem)] max-w-3xl items-center justify-between gap-2 rounded-xl border border-sky-400/40 bg-sky-500/10 px-3 py-1.5 text-left text-slate-50"
    >
      <span className="min-w-0">
        <span className="block truncate text-xs">{PATTERN_NAMES[run.plan.code]}</span>
        <span className="tnum block text-sm font-semibold">
          {run.target === 0 ? 'Start point' : `Point ${run.target} of ${run.plan.points.length - 1}`}
          {lost
            ? ' · GPS signal lost'
            : fix
              ? ` · ${formatBearing(bearingDeg(fix.lat, fix.lon, to.lat, to.lon))} · ${fmt.length(haversineNM(fix.lat, fix.lon, to.lat, to.lon))}`
              : ' · no GPS position'}
        </span>
      </span>
      <ChevronRight className="size-5 shrink-0 opacity-70" aria-hidden />
    </button>
  )
}
