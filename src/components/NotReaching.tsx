import { isNotReaching, useIncidentShare } from '@/store/useIncidentShare'
import { useNow } from '@/hooks/useNow'

/** Said when this boat's newest positions are not getting to command. */
export function NotReaching({ incidentId }: { incidentId: string }) {
  const now = useNow(15_000)
  const share = useIncidentShare()
  if (!isNotReaching(share, incidentId, now.getTime())) return null
  const seen = share.sentUpTo[incidentId]
  return (
    <p role="status" className="mt-2 rounded-xl bg-amber-500/10 px-3 py-2 text-sm font-semibold text-amber-200">
      Your position is not reaching command.
      {seen ? ` Last received ${new Date(seen).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : ''}
    </p>
  )
}
