import { useEffect } from 'react'
import { useSearchPlan } from '@/store/useSearchPlan'
import { useTaskSteer } from '@/store/useTaskSteer'
import { useTracker } from '@/store/useTracker'
import { useFieldIdentity } from '@/hooks/useIncidentFeeds'

/** Is the crew's own pattern the one being steered? A task from command comes first. */
export function useSteeringOwnPattern(): boolean {
  const task = useTaskSteer((s) => s.run !== null)
  const own = useSearchPlan((s) => s.run !== null)
  return own && !task
}

/**
 * Keeps the crew's own search plan going whatever screen is open: the next
 * point as the boat reaches one, and an empty plan when the search changes.
 * Mounted once, in App.
 */
export function useOwnPattern(): void {
  const { incidentId } = useFieldIdentity()
  const fix = useTracker((s) => s.fix)
  const arrivalFt = useTracker((s) => s.arrivalFt)

  useEffect(() => {
    useSearchPlan.getState().bindSearch(incidentId)
  }, [incidentId])

  // The app was restarted in the middle of a pattern: the GPS comes back on.
  useEffect(() => {
    const { watching, start } = useTracker.getState()
    if (useSearchPlan.getState().run && !watching) start()
  }, [])

  useEffect(() => {
    // A task from command takes the place of the crew's own pattern, which waits.
    if (fix && !useTaskSteer.getState().run) useSearchPlan.getState().onFix(fix, arrivalFt)
  }, [fix, arrivalFt])
}
