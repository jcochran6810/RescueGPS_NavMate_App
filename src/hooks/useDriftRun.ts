import { useMemo } from 'react'
import { useIncidentSearchPicture } from '@/hooks/useIncidentFeeds'
import { useNow } from '@/hooks/useNow'
import { driftIsOld, driftNow, readDriftRun, type DriftRun } from '@/lib/driftAreas'
import { useCommandDrift } from '@/store/useCommandDrift'

/** Command's drift run for this search, the hour that stands for now, and whether it still holds. */
export function useDriftRun(incidentId: string | null): { run: DriftRun; now: DriftRun['hours'][number] | null; old: boolean } | null {
  const value = useCommandDrift((s) => (incidentId ? s.byIncident[incidentId] : null))
  const { lkp } = useIncidentSearchPicture(incidentId)
  const nowMs = useNow(60_000).getTime()
  const run = useMemo(() => readDriftRun(value), [value])
  return useMemo(() => run && { run, now: driftNow(run, nowMs), old: driftIsOld(run, lkp) }, [run, nowMs, lkp])
}
