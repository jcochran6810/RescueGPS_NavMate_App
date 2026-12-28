/**
 * The track that runs by itself: on during a search, off when it is over.
 *
 * Command must have every boat's track, so on a search it starts without
 * being asked, also after the phone killed the app in a pocket. What started
 * by itself also ends by itself: left on, it keeps the GPS and the screen on
 * until the battery is empty. A track the crew started is theirs to stop.
 */
import { useAdmin } from '@/store/useAdmin'
import { useNavigation } from '@/store/useNavigation'
import { useSearchPlan } from '@/store/useSearchPlan'
import { useSupport } from '@/store/useSupport'
import { useTaskSteer } from '@/store/useTaskSteer'
import { useTeams } from '@/store/useTeams'
import { useTides } from '@/store/useTides'
import { toast } from '@/store/useToast'
import { useTracker } from '@/store/useTracker'

/** Something besides the search is steered by the position. */
export function needsPosition(incidentId: string | null): boolean {
  const { status, reconfirm } = useNavigation.getState()
  const task = useTaskSteer.getState().run
  return (
    status === 'navigating' ||
    !!reconfirm ||
    useSearchPlan.getState().run !== null ||
    (task !== null && task.incidentId === incidentId)
  )
}

export function followSearch(incidentId: string | null, needed: boolean): void {
  const { watching, autoFor, stoppedFor, start, stop } = useTracker.getState()
  if (incidentId) {
    if (!watching && stoppedFor !== incidentId) {
      start()
      useTracker.setState({ autoFor: incidentId })
    }
    return
  }
  if (!watching || !autoFor || needed) return
  stop()
  toast('You are not on a search any more. Tracking has stopped. Start it again under Track if you need it.', 'info')
}

/**
 * Signed out, or somebody else signed in on a phone that was still open for
 * the last person. Whatever way it happened, nobody is left on the screen to
 * stop the position by hand.
 */
export function signedOutHere(): void {
  // The passage (destination, route, the names of another crew's waypoints)
  // goes with the account. First, so the team reset below does not look like a
  // boat change to a route still being steered, and nothing starts the
  // position again.
  useNavigation.getState().reset()
  useTaskSteer.getState().setTarget(null)
  useSearchPlan.getState().reset()
  useTracker.getState().stop()
  useTeams.getState().reset()
  // The waypoint cache is deliberately NOT cleared here: it may hold an
  // unsynced queue, and its ownerId guard stops another account from
  // inheriting it. The tide station pin carries no such protection.
  useTides.getState().reset()
  useAdmin.getState().reset()
  useSupport.getState().reset()
}
