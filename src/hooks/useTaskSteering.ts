import { useEffect } from 'react'
import { useTracker } from '@/store/useTracker'
import { useTaskSteer } from '@/store/useTaskSteer'

/** Moves on to the next point as the boat reaches one, whatever screen is open. Mounted once, in App. */
export function useTaskSteering(): void {
  const fix = useTracker((s) => s.fix)
  const arrivalFt = useTracker((s) => s.arrivalFt)
  useEffect(() => {
    if (fix) useTaskSteer.getState().onFix(fix, arrivalFt)
  }, [fix, arrivalFt])
}
